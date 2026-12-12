import { useState, type FormEvent } from "react";

type SupportedTld = "d0.to" | "ezz.to" | "ada.lat" | "crypto";

interface KupoMatch {
  transaction_id: string;
  output_index: number;
  address: string;
  datum_hash?: string | null;
  datum?: string | null;
}

interface DnsAnswer {
  name: string;
  type: number;
  TTL: number;
  data: string;
}

interface DnsQueryResult {
  recordType: "A" | "AAAA" | "NS" | "TXT";
  status: number;
  answers: DnsAnswer[];
  error?: string;
}

interface DecodedDelegation {
  mode: "self" | "ns";
  label: string;
  tld: SupportedTld;
  nsTargets: string[];
  ipv4?: [string, string];
  ipv6?: [string, string];
  zonePreview: string;
  kupoUrl: string;
  txRef: string;
}

const DEFAULT_KUPO_URL = "http://23.152.40.109:1442";

const TLD_NS_POLICIES: Record<SupportedTld, string> = {
  "ezz.to": "2d1633f766cff303632dcf4b35e40a23cf634ef1693e16041d44da9e",
  "ada.lat": "d2efcb5918b8cf08d2b466044bc4f1c0080c8c94b127ea7c458d3cf6",
  "d0.to": "342e44193b390ae940bc46cdfd610af666b34261a2a9f3fa07edd95f",
  crypto: "92b4148be74825a3cbef0bb1dd33fb870a793907546d01ac28e25ce4",
};

function utf8ToHex(input: string): string {
  const bytes = new TextEncoder().encode(input);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex: string): Uint8Array | null {
  const clean = hex.trim().toLowerCase();
  if (!clean || clean.length % 2 !== 0 || !/^[0-9a-f]+$/.test(clean)) {
    return null;
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToUtf8(bytes: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset] << 8) | bytes[offset + 1]) >>> 0;
}

function unwrapCborDatumBytes(hex: string): Uint8Array | null {
  let bin = hexToBytes(hex);
  if (!bin || bin.length === 0) return null;

  let pos = 0;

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

function isValidHostname(hostname: string): boolean {
  if (!hostname || hostname.length > 253) return false;
  const labels = hostname.split(".");
  return labels.every(
    (part) =>
      part.length >= 1 &&
      part.length <= 63 &&
      /^[a-z\d](-*[a-z\d])*$/i.test(part),
  );
}

function formatIpv4FromBytes(bytes: Uint8Array, offset: number): string {
  return `${bytes[offset]}.${bytes[offset + 1]}.${bytes[offset + 2]}.${bytes[offset + 3]}`;
}

function formatIpv6FromBytes(bytes: Uint8Array, offset: number): string {
  const groups: string[] = [];
  for (let i = 0; i < 16; i += 2) {
    const h1 = bytes[offset + i].toString(16).padStart(2, "0");
    const h2 = bytes[offset + i + 1].toString(16).padStart(2, "0");
    groups.push(`${h1}${h2}`);
  }
  return groups.join(":");
}

function parseDomainAndTld(raw: string): {
  fqdn: string;
  label: string;
  tld: SupportedTld;
} {
  const fqdn = raw.trim().toLowerCase().replace(/\.+$/, "");
  const dotIdx = fqdn.indexOf(".");
  if (!fqdn || dotIdx <= 0) {
    throw new Error("Enter a valid domain name (e.g., example.d0.to).");
  }

  const label = fqdn.slice(0, dotIdx);
  const tld = fqdn.slice(dotIdx + 1) as SupportedTld;

  if (!(tld in TLD_NS_POLICIES)) {
    throw new Error(
      `Unsupported TLD "${tld}". Supported TLDs: ${Object.keys(TLD_NS_POLICIES).join(", ")}.`,
    );
  }

  return { fqdn, label, tld };
}

async function queryDohRecords(
  fqdn: string,
  recordTypes: Array<"A" | "AAAA" | "NS" | "TXT">,
): Promise<DnsQueryResult[]> {
  return Promise.all(
    recordTypes.map(async (recordType) => {
      try {
        const endpoint = `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(fqdn)}&type=${recordType}`;
        const res = await fetch(endpoint, {
          headers: { Accept: "application/dns-json" },
        });
        if (!res.ok) {
          return {
            recordType,
            status: res.status,
            answers: [],
            error: `DoH HTTP ${res.status}`,
          };
        }
        const json = await res.json();
        return {
          recordType,
          status: Number(json.Status ?? 0),
          answers: Array.isArray(json.Answer) ? json.Answer : [],
        };
      } catch (err) {
        return {
          recordType,
          status: -1,
          answers: [],
          error: err instanceof Error ? err.message : "DoH lookup failed",
        };
      }
    }),
  );
}

export function DomainResolver() {
  const [domainInput, setDomainInput] = useState("");
  const [kupoUrl, setKupoUrl] = useState(DEFAULT_KUPO_URL);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [delegation, setDelegation] = useState<DecodedDelegation | null>(null);
  const [dnsResults, setDnsResults] = useState<DnsQueryResult[]>([]);

  async function handleResolve(e: FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setDelegation(null);
    setDnsResults([]);
    setLoading(true);

    try {
      const { fqdn, label, tld } = parseDomainAndTld(domainInput);
      const policyId = TLD_NS_POLICIES[tld];
      const base = (kupoUrl.trim() || DEFAULT_KUPO_URL).replace(/\/+$/, "");
      const matchUrl = `${base}/matches/${policyId}.${utf8ToHex(fqdn)}?unspent&resolve_hashes`;

      const kupoRes = await fetch(matchUrl);
      if (!kupoRes.ok) {
        throw new Error(`Kupo request failed with HTTP ${kupoRes.status}.`);
      }

      const matches: KupoMatch[] = await kupoRes.json();
      if (!Array.isArray(matches) || matches.length === 0) {
        throw new Error(`No unspent delegation UTxO found in Kupo for "${fqdn}".`);
      }

      const latestMatch = matches[matches.length - 1];
      if (!latestMatch.datum) {
        throw new Error(
          `UTxO ${latestMatch.transaction_id}#${latestMatch.output_index} has no inline/resolved datum.`,
        );
      }

      const rawDatum = unwrapCborDatumBytes(latestMatch.datum);
      if (!rawDatum || rawDatum.length === 0) {
        throw new Error(`Failed to unwrap CBOR datum bytes: ${latestMatch.datum}`);
      }

      let mode: "self" | "ns";
      let nsTargets: string[] = [];
      let ipv4: [string, string] | undefined;
      let ipv6: [string, string] | undefined;
      let zonePreview = "";

      if (rawDatum[0] === 0x00) {
        mode = "self";
        if (rawDatum.length !== 9 && rawDatum.length !== 41) {
          throw new Error(
            `Invalid self-delegation byte length (${rawDatum.length}). Expected 9 or 41 bytes.`,
          );
        }

        const v4_1 = formatIpv4FromBytes(rawDatum, 1);
        const v4_2 = formatIpv4FromBytes(rawDatum, 5);
        ipv4 = [v4_1, v4_2];

        const ns1Host = `ns1.${fqdn}`;
        const ns2Host = `ns2.${fqdn}`;
        nsTargets = [ns1Host, ns2Host];

        let records = `ns1.${label} IN A ${v4_1}\nns2.${label} IN A ${v4_2}\n`;

        if (rawDatum.length === 41) {
          const v6_1 = formatIpv6FromBytes(rawDatum, 9);
          const v6_2 = formatIpv6FromBytes(rawDatum, 25);
          ipv6 = [v6_1, v6_2];
          records += `ns1.${label} IN AAAA ${v6_1}\nns2.${label} IN AAAA ${v6_2}\n`;
        }

        records += `${label} IN NS ${ns1Host}.\n${label} IN NS ${ns2Host}.`;
        zonePreview = records;
      } else {
        mode = "ns";
        const text = bytesToUtf8(rawDatum).trim();
        const parts = text.split(/\s+/).filter(Boolean);
        if (parts.length < 2 || !isValidHostname(parts[0]) || !isValidHostname(parts[1])) {
          throw new Error(`Invalid nameservers in datum: "${text}"`);
        }
        nsTargets = [parts[0], parts[1]];
        zonePreview = `${label} IN NS ${parts[0]}.\n${label} IN NS ${parts[1]}.`;
      }

      const decoded: DecodedDelegation = {
        mode,
        label,
        tld,
        nsTargets,
        ipv4,
        ipv6,
        zonePreview,
        kupoUrl: matchUrl,
        txRef: `${latestMatch.transaction_id}#${latestMatch.output_index}`,
      };

      setDelegation(decoded);

      const lookups = await queryDohRecords(fqdn, ["A", "AAAA", "NS", "TXT"]);
      setDnsResults(lookups);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div style={{ maxWidth: 520, margin: "40px auto", fontFamily: "sans-serif" }}>
      <h1>Resolve Domain</h1>

      <form onSubmit={handleResolve}>
        <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
          <input
            type="text"
            value={domainInput}
            onChange={(e) => setDomainInput(e.target.value)}
            placeholder="yourdomain.d0.to"
            required
            style={{ padding: 8, flex: 1 }}
          />
        </div>

        <div style={{ marginBottom: 16 }}>
          <div style={{ display: "flex", gap: 8 }}>
            <input
              type="text"
              value={kupoUrl}
              onChange={(e) => setKupoUrl(e.target.value)}
              placeholder={DEFAULT_KUPO_URL}
              style={{ padding: 8, flex: 1 }}
            />
            {kupoUrl.trim() !== DEFAULT_KUPO_URL && (
              <button
                type="button"
                onClick={() => setKupoUrl(DEFAULT_KUPO_URL)}
                style={{ padding: "8px 12px", cursor: "pointer" }}
              >
                Reset default
              </button>
            )}
          </div>
          <p style={{ fontSize: 12, color: "#555", marginTop: 6, marginBottom: 0 }}>
            Default Kupo node: <code>{DEFAULT_KUPO_URL}</code> — enter any custom Kupo endpoint to verify independently.
          </p>
        </div>

        <button
          type="submit"
          disabled={loading || !domainInput.trim()}
          style={{
            padding: "10px 20px",
            backgroundColor: loading ? "orange" : "#1a73e8",
            color: "white",
            border: "none",
            borderRadius: 6,
            cursor: loading ? "not-allowed" : "pointer",
          }}
        >
          {loading ? "Resolving..." : "Resolve Domain"}
        </button>
      </form>

      {errorMsg && (
        <pre
          style={{
            marginTop: 20,
            padding: 12,
            background: "#fee2e2",
            color: "#991b1b",
            borderRadius: 6,
            whiteSpace: "pre-wrap",
            wordBreak: "break-all",
          }}
        >
          {errorMsg}
        </pre>
      )}

      {delegation && (
        <div style={{ marginTop: 24 }}>
          <h2>Delegation ({delegation.mode === "self" ? "Self-Delegation" : "Nameservers"})</h2>
          <p style={{ fontSize: 12, wordBreak: "break-all" }}>
            UTxO: {delegation.txRef}
          </p>
          <p style={{ fontSize: 12, wordBreak: "break-all" }}>
            Kupo: {delegation.kupoUrl}
          </p>

          <p>
            <strong>NS 1:</strong> {delegation.nsTargets[0]}
            <br />
            <strong>NS 2:</strong> {delegation.nsTargets[1]}
          </p>

          {delegation.ipv4 && (
            <p>
              <strong>IPv4 Primary:</strong> {delegation.ipv4[0]}
              <br />
              <strong>IPv4 Secondary:</strong> {delegation.ipv4[1]}
            </p>
          )}

          {delegation.ipv6 && (
            <p style={{ fontSize: 12, wordBreak: "break-all" }}>
              <strong>IPv6 Primary:</strong> {delegation.ipv6[0]}
              <br />
              <strong>IPv6 Secondary:</strong> {delegation.ipv6[1]}
            </p>
          )}

          <h3>Zone Records</h3>
          <pre
            style={{
              padding: 12,
              background: "#f4f4f4",
              borderRadius: 6,
              whiteSpace: "pre-wrap",
              wordBreak: "break-all",
            }}
          >
            {delegation.zonePreview}
          </pre>

          <h3>nslookup Commands</h3>
          <pre
            style={{
              padding: 12,
              background: "#f4f4f4",
              borderRadius: 6,
              whiteSpace: "pre-wrap",
              wordBreak: "break-all",
            }}
          >
            {delegation.nsTargets
              .map((ns) => `nslookup ${domainInput.trim().toLowerCase()} ${ns}`)
              .join("\n")}
          </pre>

          <h3>DNS Lookup (DoH)</h3>
          <pre
            style={{
              padding: 12,
              background: "#f4f4f4",
              borderRadius: 6,
              whiteSpace: "pre-wrap",
              wordBreak: "break-all",
            }}
          >
            {dnsResults
              .map((item) => {
                if (item.error) return `[${item.recordType}] Error: ${item.error}`;
                if (item.answers.length === 0) return `[${item.recordType}] No records`;
                return item.answers
                  .map((ans) => `[${item.recordType}] ${ans.name} (TTL ${ans.TTL}) -> ${ans.data}`)
                  .join("\n");
              })
              .join("\n")}
          </pre>
        </div>
      )}
    </div>
  );
}

export default DomainResolver;
