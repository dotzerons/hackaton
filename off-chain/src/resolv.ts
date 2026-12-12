import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { fileURLToPath } from "node:url";

type SupportedTld = "d0.to" | "ezz.to" | "ada.lat" | "crypto";

interface KupoMatch {
  transaction_id: string;
  output_index: number;
  address: string;
  datum_hash?: string | null;
  datum?: string | null;
}

const scriptDir =
  typeof __dirname !== "undefined"
    ? __dirname
    : dirname(fileURLToPath(import.meta.url));

const TLD_NS_POLICIES: Record<SupportedTld, string> = {
  "ezz.to": "2d1633f766cff303632dcf4b35e40a23cf634ef1693e16041d44da9e",
  "ada.lat": "d2efcb5918b8cf08d2b466044bc4f1c0080c8c94b127ea7c458d3cf6",
  "d0.to": "342e44193b390ae940bc46cdfd610af666b34261a2a9f3fa07edd95f",
  crypto: "92b4148be74825a3cbef0bb1dd33fb870a793907546d01ac28e25ce4",
};

function cleanEnvValue(raw: string): string {
  const val = raw.trim();
  if (!val) return "";

  const quote = val[0];
  if (quote === '"' || quote === "'") {
    const endIdx = val.indexOf(quote, 1);
    if (endIdx !== -1) {
      let inner = val.slice(1, endIdx);
      if (quote === '"') {
        inner = inner
          .replace(/\\n/g, "\n")
          .replace(/\\r/g, "\r")
          .replace(/\\t/g, "\t")
          .replace(/\\"/g, '"');
      }
      return inner;
    }
  }

  return val.replace(/\s*[;#].*$/, "").trim().replace(/^["';]+|["';]+$/g, "");
}

function loadEnvLocal(): Record<string, string> {
  const candidates = [
    resolve(process.cwd(), ".env.local"),
    resolve(process.cwd(), "../.env.local"),
    resolve(process.cwd(), "../../.env.local"),
    resolve(scriptDir, ".env.local"),
    resolve(scriptDir, "../.env.local"),
    resolve(scriptDir, "../../.env.local"),
  ];

  const loaded: Record<string, string> = {};

  for (const envPath of candidates) {
    if (!existsSync(envPath)) continue;

    let content = readFileSync(envPath, "utf8");
    if (content.charCodeAt(0) === 0xfeff) {
      content = content.slice(1);
    }

    for (const rawLine of content.split(/\r?\n/)) {
      let line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      if (line.startsWith("export ")) {
        line = line.slice(7).trim();
      }
      const eqIdx = line.indexOf("=");
      if (eqIdx === -1) continue;

      const key = line.slice(0, eqIdx).trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;

      const value = cleanEnvValue(line.slice(eqIdx + 1));
      loaded[key] = value;
      if (!(key in process.env) || process.env[key] === "") {
        process.env[key] = value;
      }
    }

    return loaded;
  }

  return loaded;
}

function utf8ToHex(str: string): string {
  return Buffer.from(str, "utf8").toString("hex");
}

function hexToBytes(hex: string): Uint8Array | null {
  const clean = hex.trim().toLowerCase();
  if (!clean || clean.length % 2 !== 0 || !/^[0-9a-f]+$/.test(clean)) {
    return null;
  }
  return new Uint8Array(Buffer.from(clean, "hex"));
}

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] << 8) | bytes[offset + 1]) >>> 0;
}

function unwrapCborDatumBytes(hex: string): Uint8Array | null {
  let bin = hexToBytes(hex);
  if (!bin || bin.length === 0) return null;

  let pos = 0;

  // CBOR Tag 24 (0xd8 0x18) wrapping byte string
  if (pos + 2 <= bin.length && bin[pos] === 0xd8 && bin[pos + 1] === 0x18) {
    pos += 2;
    if (pos >= bin.length) return null;

    const tagHead = bin[pos++];
    let outerLen = 0;

    if (tagHead >= 0x40 && tagHead <= 0x57) {
      outerLen = tagHead - 0x40;
    } else if (tagHead === 0x58 && pos + 1 <= bin.length) {
      outerLen = bin[pos++];
    } else if (tagHead === 0x59 && pos + 2 <= bin.length) {
      outerLen = readUint16BE(bin, pos);
      pos += 2;
    } else {
      return null;
    }

    if (pos + outerLen > bin.length) return null;
    bin = bin.slice(pos, pos + outerLen);
    pos = 0;
  }

  if (pos >= bin.length) return null;

  const head = bin[pos++];
  if (head >= 0x40 && head <= 0x57) {
    return bin.slice(pos, pos + (head - 0x40));
  }
  if (head === 0x58 && pos + 1 <= bin.length) {
    const payloadLen = bin[pos++];
    if (pos + payloadLen > bin.length) return null;
    return bin.slice(pos, pos + payloadLen);
  }
  if (head === 0x59 && pos + 2 <= bin.length) {
    const payloadLen = readUint16BE(bin, pos);
    pos += 2;
    if (pos + payloadLen > bin.length) return null;
    return bin.slice(pos, pos + payloadLen);
  }

  return bin.slice(pos - 1);
}

function isValidNs(hostname: string): boolean {
  return (
    hostname.length >= 1 &&
    hostname.length <= 253 &&
    hostname.split(".").every(
      (part) =>
        part.length >= 1 &&
        part.length <= 63 &&
        /^[a-z\d](-*[a-z\d])*$/i.test(part),
    )
  );
}

function formatIpv4(bytes: Uint8Array, offset: number): string {
  return `${bytes[offset]}.${bytes[offset + 1]}.${bytes[offset + 2]}.${bytes[offset + 3]}`;
}

function formatIpv6(bytes: Uint8Array, offset: number): string {
  const groups: string[] = [];
  for (let i = 0; i < 16; i += 2) {
    const h1 = bytes[offset + i].toString(16).padStart(2, "0");
    const h2 = bytes[offset + i + 1].toString(16).padStart(2, "0");
    groups.push(`${h1}${h2}`);
  }
  return groups.join(":");
}

async function promptDomain(): Promise<string> {
  const argDomain = process.argv[2]?.trim();
  if (argDomain) return argDomain;

  const rl = createInterface({ input, output });
  try {
    const answer = await rl.question("Dominio a resolver (ej. ejemplo.d0.to): ");
    return answer.trim();
  } finally {
    rl.close();
  }
}

async function main(): Promise<void> {
  const envFromFile = loadEnvLocal();
  const kupoBase = (process.env.KUPO_URL ?? envFromFile.KUPO_URL ?? "")
    .trim()
    .replace(/\/+$/, "");

  if (!kupoBase) {
    console.error("Error: KUPO_URL no esta definido en .env.local");
    process.exit(1);
  }

  const rawDomain = (await promptDomain()).toLowerCase().replace(/\.+$/, "");
  const dotIdx = rawDomain.indexOf(".");
  if (!rawDomain || dotIdx <= 0) {
    console.error(`Error: dominio invalido '${rawDomain}'`);
    process.exit(1);
  }

  const label = rawDomain.slice(0, dotIdx);
  const tld = rawDomain.slice(dotIdx + 1) as SupportedTld;
  if (!(tld in TLD_NS_POLICIES)) {
    console.error(
      `Error: TLD '${tld}' no soportado. TLDs validos: ${Object.keys(TLD_NS_POLICIES).join(", ")}`,
    );
    process.exit(1);
  }

  const policyId = TLD_NS_POLICIES[tld];
  const url = `${kupoBase}/matches/${policyId}.${utf8ToHex(rawDomain)}?unspent&resolve_hashes`;

  console.log(`Dominio  : ${rawDomain}`);
  console.log(`TLD      : ${tld} (label: ${label})`);
  console.log(`KUPO_URL : ${kupoBase}`);
  console.log(`Kupo URL : ${url}\n`);

  const res = await fetch(url);
  if (!res.ok) {
    console.error(`Error al consultar Kupo: HTTP ${res.status} ${res.statusText}`);
    process.exit(1);
  }

  const matches = (await res.json()) as KupoMatch[];
  if (!Array.isArray(matches) || matches.length === 0) {
    console.error(`No se encontraron UTxOs no gastados en Kupo para ${rawDomain}`);
    process.exit(1);
  }

  const latest = matches[matches.length - 1];
  if (!latest.datum) {
    console.error(`El UTxO ${latest.transaction_id}#${latest.output_index} no tiene datum.`);
    process.exit(1);
  }

  const datum = unwrapCborDatumBytes(latest.datum);
  if (!datum || datum.length === 0) {
    console.error(`No se pudo decodificar el datum CBOR: ${latest.datum}`);
    process.exit(1);
  }

  console.log("--- DELEGACION ---");
  console.log(`UTxO     : ${latest.transaction_id}#${latest.output_index}`);

  let nsTargets: string[] = [];

  if (datum[0] === 0x00) {
    if (datum.length !== 9 && datum.length !== 41) {
      console.error(`Longitud de self-delegation invalida (${datum.length} bytes).`);
      process.exit(1);
    }

    const v4_1 = formatIpv4(datum, 1);
    const v4_2 = formatIpv4(datum, 5);
    const ns1 = `ns1.${rawDomain}`;
    const ns2 = `ns2.${rawDomain}`;
    nsTargets = [ns1, ns2];

    console.log(`Modo     : Self-delegation (IPv4${datum.length === 41 ? " + IPv6" : ""})`);
    console.log(`NS 1     : ${ns1} -> A ${v4_1}`);
    console.log(`NS 2     : ${ns2} -> A ${v4_2}`);

    if (datum.length === 41) {
      console.log(`NS 1 v6  : ${ns1} -> AAAA ${formatIpv6(datum, 9)}`);
      console.log(`NS 2 v6  : ${ns2} -> AAAA ${formatIpv6(datum, 25)}`);
    }
  } else {
    const text = Buffer.from(datum).toString("utf8").trim();
    const parts = text.split(/\s+/).filter(Boolean);
    if (parts.length < 2 || !isValidNs(parts[0]) || !isValidNs(parts[1])) {
      console.error(`Nameservers invalidos en datum: '${text}'`);
      process.exit(1);
    }

    nsTargets = [parts[0], parts[1]];
    console.log("Modo     : Nameservers externos");
    console.log(`NS 1     : ${nsTargets[0]}`);
    console.log(`NS 2     : ${nsTargets[1]}`);
  }

  for (let i = 0; i < nsTargets.length; i++) {
    const nsServer = nsTargets[i];
    console.log(`\n--- NSLOOKUP #${i + 1} (${rawDomain} @ ${nsServer}) ---`);
    try {
      const out = execFileSync("nslookup", [rawDomain, nsServer], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      console.log(out.trimEnd());
    } catch (err) {
      const e = err as { stdout?: string; stderr?: string; message?: string };
      const combined = `${e.stdout ?? ""}${e.stderr ?? ""}`.trim();
      console.log(combined || e.message || "(error ejecutando nslookup)");
    }
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
