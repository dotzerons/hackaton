<?php
declare(strict_types=1);
function unwrap_cbor_datum_bytes(string $hex): string{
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

    // Si viene envuelto en CBOR Tag 24 (0xd8 0x18), descender al byte string interno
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

    // Major type 2 (byte string): 0x40..0x57 => longitud directa de 0..23 bytes
    if ($head >= 0x40 && $head <= 0x57) {
        $payloadLen = $head - 0x40;
        return substr($bin, $pos, $payloadLen);
    }

    // Major type 2 (byte string): 0x58 => longitud en 1 byte (24..255 bytes)
    if ($head === 0x58 && $pos + 1 <= $len) {
        $payloadLen = ord($bin[$pos]);
        $pos += 1;
        return substr($bin, $pos, $payloadLen);
    }

    // Major type 2 (byte string): 0x59 => longitud en 2 bytes (256..65535 bytes)
    if ($head === 0x59 && $pos + 2 <= $len) {
        $payloadLen = unpack('n', substr($bin, $pos, 2))[1];
        $pos += 2;
        return substr($bin, $pos, $payloadLen);
    }

    // Si ya llegó sin cabecera CBOR de byte string
    return $bin;
}
function env_load_all(string $path, bool $override = true): void
{
    if (!is_file($path) || !is_readable($path)) {
        throw new RuntimeException("No se puede leer el archivo .env en: {$path}");
    }

    $content = file_get_contents($path);
    if ($content === false) {
        throw new RuntimeException("Error al leer el archivo .env en: {$path}");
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
error_reporting(E_ALL & ~E_WARNING);
ini_set('display_errors', '0');
env_load_all(__DIR__ . '/../.env');
//Usa la DB para hacelerar la busqueda y consulta solo las delegaciones en blockchain
function is_validns($domain_name){
return (preg_match("/^([a-z\d](-*[a-z\d])*)(\.([a-z\d](-*[a-z\d])*))*$/i", $domain_name) && preg_match("/^.{1,253}$/", $domain_name) && preg_match("/^[^\.]{1,63}(\.[^\.]{1,63})*$/", $domain_name));
}

$dbHost = $_ENV['DB_HOST'] ?? '23.131.184.84';
$dbPort = (int)($_ENV['DB_PORT'] ?? 7999);
$dbUser = $_ENV['DB_USER'] ?? 'd0_registrar';
$dbPass = $_ENV['DB_PASS'] ?? 'Jd74jDJd47dhsf';
$dbName = $_ENV['DB_NAME'] ?? 'd0';
$kupoBase  = rtrim($_ENV['KUPO_URL'] ?? 'http://23.152.40.109:1442', '/');

$adalat = fopen('/etc/bind/d0/ada.lat', 'w');
$ezzto = fopen('/etc/bind/d0/ezz.to', 'w');
$d0to = fopen('/etc/bind/d0/d0.to', 'w');
$crypto = fopen('/etc/bind/d0/crypto', 'w');

$fp=mysqli_connect($dbHost.':'.$dbPort,$dbUser,$dbPass,$dbName);
if(!$fp)die("SQL fail: " . mysqli_connect_error());
$r=mysqli_query($fp,'SELECT * FROM registrar');
while($row=mysqli_fetch_assoc($r)){

$TLD=explode('.',$row['domain'],2);
if($TLD[1]=='ezz.to')$POL='2d1633f766cff303632dcf4b35e40a23cf634ef1693e16041d44da9e';
if($TLD[1]=='ada.lat')$POL='d2efcb5918b8cf08d2b466044bc4f1c0080c8c94b127ea7c458d3cf6';
if($TLD[1]=='d0.to')$POL='342e44193b390ae940bc46cdfd610af666b34261a2a9f3fa07edd95f';
if($TLD[1]=='crypto')$POL='92b4148be74825a3cbef0bb1dd33fb870a793907546d01ac28e25ce4';
$url = $kupoBase.'/matches/'.$POL.'.'.bin2hex($row['domain']).'?resolve_hashes&unspent';
echo $url.'
';
echo $row['domain'].'
';
$json = file_get_contents($url);
if ($json === FALSE) {
    echo 'Error al obtener el JSON desde la URL '.$url.'
';
}
$data = json_decode($json,true);
echo $data[0]['datum'].'
';

if($data[0]['datum']!=''){
//$datum=hex2bin(substr($data[0]['datum'],2));
$datum=unwrap_cbor_datum_bytes($data[0]['datum']);
  if($datum[0]==chr(0)){
echo 'entrando a v4';
   $L=strlen($datum);
   if($L==41||$L==9){
     $ip1=ord($datum[1]).'.'.ord($datum[2]).'.'.ord($datum[3]).'.'.ord($datum[4]);
     $ip2=ord($datum[5]).'.'.ord($datum[6]).'.'.ord($datum[7]).'.'.ord($datum[8]);
     $BUF='ns1.'.$TLD[0].' IN A '.$ip1."\n".'ns2.'.$TLD[0].' IN A '.$ip2."\n";
    if(strlen($datum)==41){
     $ip1=
bin2hex($datum[9].$datum[10]).':'.
bin2hex($datum[11].$datum[12]).':'.
bin2hex($datum[13].$datum[14]).':'.
bin2hex($datum[15].$datum[16]).':'.
bin2hex($datum[17].$datum[18]).':'.
bin2hex($datum[19].$datum[20]).':'.
bin2hex($datum[21].$datum[22]).':'.
bin2hex($datum[23].$datum[24]);
                        $ip2=
bin2hex($datum[25].$datum[26]).':'.
bin2hex($datum[27].$datum[28]).':'.
bin2hex($datum[29].$datum[30]).':'.
bin2hex($datum[31].$datum[32]).':'.
bin2hex($datum[33].$datum[34]).':'.
bin2hex($datum[35].$datum[36]).':'.
bin2hex($datum[37].$datum[38]).':'.
bin2hex($datum[39].$datum[40]);
     $BUF.='ns1.'.$TLD[0].' IN AAAA '.$ip1."\n".'ns2.'.$TLD[0].' IN AAAA '.$ip2."\n";
    }
    $BUF.=$TLD[0].' IN NS ns1.'.$row['domain'].".\n".$TLD[0].' IN NS ns2.'.$row['domain'].".\n";
   }
  }else{
   $ns=explode(' ',$datum);
   if(is_validns($ns[0])&&is_validns($ns[1]))
    $BUF=$TLD[0].' IN NS '.$ns[0].".\n".$TLD[0].' IN NS '.$ns[1].".\n";
  }
echo $BUF.'
';
if($BUF!=''){
if($TLD[1]=='ada.lat')fwrite($adalat, $BUF);
else if($TLD[1]=='ezz.to')fwrite($ezzto, $BUF);
else if($TLD[1]=='d0.to')fwrite($d0to, $BUF);
else if($TLD[1]=='crypto')fwrite($crypto, $BUF);
unset($BUF);
}}}
fclose($adalat);
fclose($ezzto);
fclose($d0to);
fclose($crypto);
mysqli_close($fp);
exec('service bind0 restart');
