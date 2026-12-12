<?php
declare(strict_types=1);

function unwrap_cbor_datum_bytes(string $hex): string
{
    $hex = strtolower(trim($hex));
    if ($hex === '' || strlen($hex) % 2 !== 0 || !ctype_xdigit($hex)) {
        return '';
    }

    $bin = hex2bin($hex);
    if ($bin === false || $bin === '') {
        return '';
    }

    $pos = 0;
    $len = strlen($bin);

    // CBOR Tag 24 (0xd8 0x18) wrapping byte string
    if ($pos + 2 <= $len && ord($bin[$pos]) === 0xd8 && ord($bin[$pos + 1]) === 0x18) {
        $pos += 2;
        if ($pos >= $len) {
            return '';
        }
        $tagHead = ord($bin[$pos]);
        $pos += 1;

        if ($tagHead >= 0x40 && $tagHead <= 0x57) {
            $outerLen = $tagHead - 0x40;
        } elseif ($tagHead === 0x58 && $pos + 1 <= $len) {
            $outerLen = ord($bin[$pos]);
            $pos += 1;
        } elseif ($tagHead === 0x59 && $pos + 2 <= $len) {
            $outerLen = unpack('n', substr($bin, $pos, 2))[1];
            $pos += 2;
        } else {
            return '';
        }

        $bin = substr($bin, $pos, $outerLen);
        $pos = 0;
        $len = strlen($bin);
    }

    if ($pos >= $len) {
        return '';
    }

    $head = ord($bin[$pos]);
    $pos += 1;

    if ($head >= 0x40 && $head <= 0x57) {
        return substr($bin, $pos, $head - 0x40);
    }

    if ($head === 0x58 && $pos + 1 <= $len) {
        $payloadLen = ord($bin[$pos]);
        $pos += 1;
        return substr($bin, $pos, $payloadLen);
    }

    if ($head === 0x59 && $pos + 2 <= $len) {
        $payloadLen = unpack('n', substr($bin, $pos, 2))[1];
        $pos += 2;
        return substr($bin, $pos, $payloadLen);
    }

    return $bin;
}

function env_clean_value(string $raw): string
{
    $val = trim($raw);
    if ($val === '') {
        return '';
    }

    $first = $val[0];
    if ($first === '"' || $first === "'") {
        $endPos = strpos($val, $first, 1);
        if ($endPos !== false) {
            $inner = substr($val, 1, $endPos - 1);
            if ($first === '"') {
                $inner = str_replace(['\\n', '\\r', '\\t', '\\"'], ["\n", "\r", "\t", '"'], $inner);
            }
            return $inner;
        }
    }

    $val = preg_replace('/\s*[;#].*$/', '', $val) ?? $val;
    return trim($val, " \t\n\r\0\x0B\"';");
}

function env_load_all(string $path, bool $override = true): void
{
    if (!is_file($path) || !is_readable($path)) {
        return;
    }

    $content = file_get_contents($path);
    if ($content === false) {
        return;
    }

    if (str_starts_with($content, "\xEF\xBB\xBF")) {
        $content = substr($content, 3);
    }

    $lines = preg_split('/\r\n|\r|\n/', $content) ?: [];

    foreach ($lines as $line) {
        $trimmed = trim($line);
        if ($trimmed === '' || str_starts_with($trimmed, '#')) {
            continue;
        }

        if (str_starts_with($trimmed, 'export ')) {
            $trimmed = trim(substr($trimmed, 7));
        }

        $eqPos = strpos($trimmed, '=');
        if ($eqPos === false) {
            continue;
        }

        $key = trim(substr($trimmed, 0, $eqPos));
        if ($key === '' || !preg_match('/^[A-Za-z_][A-Za-z0-9_]*$/', $key)) {
            continue;
        }

        $val = env_clean_value(substr($trimmed, $eqPos + 1));

        $currentEnv = getenv($key);
        $existsInEnv = ($currentEnv !== false && $currentEnv !== '')
            || (isset($_ENV[$key]) && $_ENV[$key] !== '');

        if ($override || !$existsInEnv) {
            if (function_exists('putenv')) {
                @putenv("{$key}={$val}");
            }
            $_ENV[$key] = $val;
            $_SERVER[$key] = $val;
        }
    }
}

function is_validns(string $domain_name): bool
{
    return (bool)(
        preg_match("/^([a-z\d](-*[a-z\d])*)(\.([a-z\d](-*[a-z\d])*))*$/i", $domain_name)
        && preg_match("/^.{1,253}$/", $domain_name)
        && preg_match("/^[^\.]{1,63}(\.[^\.]{1,63})*$/", $domain_name)
    );
}

function format_ipv6_from_bytes(string $bytes16): string
{
    $groups = [];
    for ($i = 0; $i < 16; $i += 2) {
        $groups[] = bin2hex($bytes16[$i] . $bytes16[$i + 1]);
    }
    return implode(':', $groups);
}

env_load_all(__DIR__ . '/../.env');

$kupoBase = rtrim($_ENV['KUPO_URL'] ?? 'http://23.152.40.109:1442', '/');

$policies = [
    'ezz.to'  => '2d1633f766cff303632dcf4b35e40a23cf634ef1693e16041d44da9e',
    'ada.lat' => 'd2efcb5918b8cf08d2b466044bc4f1c0080c8c94b127ea7c458d3cf6',
    'd0.to'   => '342e44193b390ae940bc46cdfd610af666b34261a2a9f3fa07edd95f',
    'crypto'  => '92b4148be74825a3cbef0bb1dd33fb870a793907546d01ac28e25ce4',
];

$domain = '';
if ($argc >= 2 && trim($argv[1]) !== '') {
    $domain = strtolower(trim($argv[1], " \t\n\r\0\x0B."));
} else {
    fwrite(STDOUT, "Ingrese el dominio a resolver (ej. ejemplo.d0.to): ");
    $line = fgets(STDIN);
    $domain = strtolower(trim((string)$line, " \t\n\r\0\x0B."));
}

if ($domain === '' || !str_contains($domain, '.')) {
    fwrite(STDERR, "Dominio invalido: '{$domain}'\n");
    exit(1);
}

[$label, $tld] = explode('.', $domain, 2);
if (!isset($policies[$tld])) {
    fwrite(STDERR, "TLD no soportado: '{$tld}'. Soportados: " . implode(', ', array_keys($policies)) . "\n");
    exit(1);
}

$pol = $policies[$tld];
$url = $kupoBase . '/matches/' . $pol . '.' . bin2hex($domain) . '?unspent&resolve_hashes';

echo "Dominio : {$domain}\n";
echo "TLD     : {$tld} (label: {$label})\n";
echo "Kupo URL: {$url}\n\n";

$rawJson = @file_get_contents($url);
if ($rawJson === false) {
    fwrite(STDERR, "Error al consultar Kupo en: {$url}\n");
    exit(1);
}

$matches = json_decode($rawJson, true);
if (!is_array($matches) || count($matches) === 0) {
    fwrite(STDERR, "No se encontraron UTxOs en Kupo para {$domain}\n");
    exit(1);
}

$selected = $matches[0];
$datumHex = (string)($selected['datum'] ?? '');
if ($datumHex === '') {
    fwrite(STDERR, "El UTxO encontrado no contiene datum.\n");
    exit(1);
}

$datum = unwrap_cbor_datum_bytes($datumHex);
if ($datum === '') {
    fwrite(STDERR, "No se pudo decodificar el datum CBOR ({$datumHex}).\n");
    exit(1);
}

echo "--- DELEGACION ---\n";

$nsTargets = [];
$glueRecords = [];

if (ord($datum[0]) === 0) {
    $dLen = strlen($datum);
    if ($dLen !== 9 && $dLen !== 41) {
        fwrite(STDERR, "Longitud de self-delegation invalida ({$dLen} bytes).\n");
        exit(1);
    }

    $ipv4_1 = ord($datum[1]) . '.' . ord($datum[2]) . '.' . ord($datum[3]) . '.' . ord($datum[4]);
    $ipv4_2 = ord($datum[5]) . '.' . ord($datum[6]) . '.' . ord($datum[7]) . '.' . ord($datum[8]);
    $ns1Host = "ns1.{$domain}";
    $ns2Host = "ns2.{$domain}";

    echo "Modo    : Self-delegation (IPv4" . ($dLen === 41 ? " + IPv6" : "") . ")\n";
    echo "NS 1    : {$ns1Host} -> A {$ipv4_1}\n";
    echo "NS 2    : {$ns2Host} -> A {$ipv4_2}\n";

    $glueRecords[] = "{$ns1Host} IN A {$ipv4_1}";
    $glueRecords[] = "{$ns2Host} IN A {$ipv4_2}";

    if ($dLen === 41) {
        $ipv6_1 = format_ipv6_from_bytes(substr($datum, 9, 16));
        $ipv6_2 = format_ipv6_from_bytes(substr($datum, 25, 16));
        echo "NS 1 v6 : {$ns1Host} -> AAAA {$ipv6_1}\n";
        echo "NS 2 v6 : {$ns2Host} -> AAAA {$ipv6_2}\n";
        $glueRecords[] = "{$ns1Host} IN AAAA {$ipv6_1}";
        $glueRecords[] = "{$ns2Host} IN AAAA {$ipv6_2}";
    }

    $nsTargets = [$ns1Host, $ns2Host];
} else {
    $parts = preg_split('/\s+/', trim($datum)) ?: [];
    if (count($parts) < 2 || !is_validns($parts[0]) || !is_validns($parts[1])) {
        fwrite(STDERR, "Nameservers invalidos en datum: '{$datum}'\n");
        exit(1);
    }

    $nsTargets = [$parts[0], $parts[1]];
    echo "Modo    : Nameservers externos\n";
    echo "NS 1    : {$nsTargets[0]}\n";
    echo "NS 2    : {$nsTargets[1]}\n";
}

if ($glueRecords !== []) {
    echo "\n--- GLUE / REGISTROS DERIVADOS ---\n";
    foreach ($glueRecords as $rec) {
        echo $rec . "\n";
    }
}

foreach ($nsTargets as $idx => $nsServer) {
    $num = $idx + 1;
    echo "\n--- NSLOOKUP #{$num} ({$domain} @ {$nsServer}) ---\n";
    $cmd = 'nslookup ' . escapeshellarg($domain) . ' ' . escapeshellarg($nsServer) . ' 2>&1';
    $output = shell_exec($cmd);
    echo $output !== null && $output !== '' ? $output : "(sin salida de nslookup)\n";
}
