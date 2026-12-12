import { useState } from "react";

interface Cip30WalletApi {
  getChangeAddress: () => Promise<string>;
  getUsedAddresses?: () => Promise<string[]>;
  getUtxos: () => Promise<string[] | undefined>;
  getCollateral: () => Promise<string[] | undefined>;
  signTx: (tx: string, partialSign?: boolean) => Promise<string>;
  submitTx: (tx: string) => Promise<string>;
}

interface Cip30Provider {
  name: string;
  icon: string;
  apiVersion: string;
  enable: () => Promise<Cip30WalletApi>;
}

declare global {
  interface Window {
    cardano?: Record<string, Cip30Provider | undefined>;
  }
}

type DelegationMode = "ns" | "self";

function getAvailableWallets(): Array<{ key: string; provider: Cip30Provider }> {
  const cardano = window.cardano;
  if (!cardano) return [];
  return Object.entries(cardano)
    .filter(([, v]) => Boolean(v && typeof v.enable === "function"))
    .map(([key, provider]) => ({ key, provider: provider! }));
}

function formatError(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

export function App() {
  const wallets = getAvailableWallets();
  const [selectedKey, setSelectedKey] = useState<string>(wallets[0]?.key ?? "");
  const [api, setApi] = useState<Cip30WalletApi | null>(null);
  const [changeAddress, setChangeAddress] = useState<string>("");
  const [usedAddresses, setUsedAddresses] = useState<string[]>([]);

  const [domain, setDomain] = useState<string>("");
  const [tld, setTld] = useState<string>(".d0.to");
  const [mode, setMode] = useState<DelegationMode>("ns");

  // Modo 2 nameservers
  const [ns1, setNs1] = useState<string>("ns1.afraid.org");
  const [ns2, setNs2] = useState<string>("ns2.afraid.org");

  // Modo autodelegación (IPv4 obligatorio x2; IPv6 opcional x2)
  const [ipv4Primary, setIpv4Primary] = useState<string>("");
  const [ipv4Secondary, setIpv4Secondary] = useState<string>("");
  const [ipv6Primary, setIpv6Primary] = useState<string>("");
  const [ipv6Secondary, setIpv6Secondary] = useState<string>("");

  const [loading, setLoading] = useState<boolean>(false);
  const [status, setStatus] = useState<string | null>(null);

  async function handleConnect() {
    try {
      setStatus(null);
      const chosen = wallets.find((w) => w.key === selectedKey) ?? wallets[0];
      if (!chosen) {
        throw new Error("No CIP-30 wallet extension found in browser.");
      }
      const enabled = await chosen.provider.enable();
      const addr = await enabled.getChangeAddress();
      const used = (await enabled.getUsedAddresses?.()) ?? [];
      setApi(enabled);
      setChangeAddress(addr);
      setUsedAddresses(used);
      setStatus(`Connected to ${chosen.provider.name}`);
    } catch (err) {
      setStatus(formatError(err));
    }
  }

  async function handleSubmitDelegation() {
    if (!api || !domain.trim()) return;

    setLoading(true);
    setStatus(null);

    try {
      const cleanDomain = domain.trim().toLowerCase();
      const utxosCbor = (await api.getUtxos()) ?? [];
      const collateralList = (await api.getCollateral()) ?? [];

      const buildRes = await fetch("/api/dns/build", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode,
          domain: cleanDomain,
          tld,
          ns1: ns1.trim().toLowerCase(),
          ns2: ns2.trim().toLowerCase(),
          ipv4Primary: ipv4Primary.trim(),
          ipv4Secondary: ipv4Secondary.trim(),
          ipv6Primary: ipv6Primary.trim(),
          ipv6Secondary: ipv6Secondary.trim(),
          changeAddress,
          usedAddresses,
          utxosCbor,
          collateralCbor: collateralList[0] ?? undefined,
        }),
      });

      const buildData = await buildRes.json();
      if (!buildRes.ok) {
        throw new Error(buildData.error || "Failed to build delegation transaction.");
      }

      const signedOrWitness = await api.signTx(buildData.partialTx, true);

      let txToSubmit = signedOrWitness;
      if (!signedOrWitness.toLowerCase().startsWith("84")) {
        const assembleRes = await fetch("/api/dns/assemble", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            partialTx: buildData.partialTx,
            userWitness: signedOrWitness,
          }),
        });
        const assembleData = await assembleRes.json();
        if (!assembleRes.ok) {
          throw new Error(assembleData.error || "Failed to assemble transaction.");
        }
        txToSubmit = assembleData.fullSignedTx;
      }

      const txHash = await api.submitTx(txToSubmit);
      setStatus(
        [
          `FQDN: ${buildData.fqdn}`,
          `Delegation Mode: ${buildData.delegationMode === "self" ? "Self-Delegation (IP)" : "2 Nameservers"}`,
          `Tx Operation: ${buildData.mode === "update" ? "Spend & Update Datum" : "Mint & Send to Script"}`,
          `Script Address: ${buildData.scriptaddr}`,
          `policyIdNS: ${buildData.policyIdNS}`,
          `txHash: ${txHash}`,
        ].join("\n"),
      );
    } catch (err) {
      setStatus(formatError(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div style={{ maxWidth: 560, margin: "40px auto", fontFamily: "sans-serif" }}>
      <h1>Domain Delegation</h1>

      <div style={{ display: "flex", gap: 8, marginBottom: 14 }}>
        <input
          type="text"
          value={domain}
          onChange={(e) => setDomain(e.target.value)}
          placeholder="yourdomain"
          style={{ padding: 8, flex: 1 }}
        />
        <select
          value={tld}
          onChange={(e) => setTld(e.target.value)}
          style={{ padding: 8 }}
        >
          <option value=".d0.to">.d0.to</option>
          <option value=".ezz.to">.ezz.to</option>
          <option value=".ada.lat">.ada.lat</option>
          <option value=".crypto">.crypto</option>
        </select>
      </div>

      <div style={{ display: "flex", gap: 8, marginBottom: 16 }}>
        <button
          type="button"
          onClick={() => setMode("ns")}
          style={{
            padding: "8px 14px",
            fontWeight: mode === "ns" ? "bold" : "normal",
            backgroundColor: mode === "ns" ? "#1a73e8" : "#eee",
            color: mode === "ns" ? "#fff" : "#111",
            border: "none",
            borderRadius: 6,
            cursor: "pointer",
          }}
        >
          2 Nameservers
        </button>
        <button
          type="button"
          onClick={() => setMode("self")}
          style={{
            padding: "8px 14px",
            fontWeight: mode === "self" ? "bold" : "normal",
            backgroundColor: mode === "self" ? "#1a73e8" : "#eee",
            color: mode === "self" ? "#fff" : "#111",
            border: "none",
            borderRadius: 6,
            cursor: "pointer",
          }}
        >
          Self-Delegation (IPv4 / IPv4+IPv6)
        </button>
      </div>

      {mode === "ns" ? (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "1fr 1fr",
            gap: 8,
            marginBottom: 16,
          }}
        >
          <input
            type="text"
            value={ns1}
            onChange={(e) => setNs1(e.target.value)}
            placeholder="ns1.example.com"
            style={{ padding: 8 }}
          />
          <input
            type="text"
            value={ns2}
            onChange={(e) => setNs2(e.target.value)}
            placeholder="ns2.example.com"
            style={{ padding: 8 }}
          />
        </div>
      ) : (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "1fr 1fr",
            gap: 8,
            marginBottom: 16,
          }}
        >
          <input
            type="text"
            value={ipv4Primary}
            onChange={(e) => setIpv4Primary(e.target.value)}
            placeholder="IPv4 #1 (required)"
            style={{ padding: 8 }}
          />
          <input
            type="text"
            value={ipv4Secondary}
            onChange={(e) => setIpv4Secondary(e.target.value)}
            placeholder="IPv4 #2 (required)"
            style={{ padding: 8 }}
          />
          <input
            type="text"
            value={ipv6Primary}
            onChange={(e) => setIpv6Primary(e.target.value)}
            placeholder="IPv6 #1 (optional)"
            style={{ padding: 8 }}
          />
          <input
            type="text"
            value={ipv6Secondary}
            onChange={(e) => setIpv6Secondary(e.target.value)}
            placeholder="IPv6 #2 (optional)"
            style={{ padding: 8 }}
          />
        </div>
      )}

      <h2>Connect Wallet</h2>
      {wallets.length === 0 ? (
        <p>No CIP-30 wallet detected (install Lace, Eternl, Nami, etc.).</p>
      ) : (
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <select
            value={selectedKey}
            onChange={(e) => setSelectedKey(e.target.value)}
            style={{ padding: 8 }}
          >
            {wallets.map((w) => (
              <option key={w.key} value={w.key}>
                {w.provider.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={handleConnect}
            style={{ padding: "8px 16px" }}
          >
            Connect
          </button>
        </div>
      )}

      {changeAddress && (
        <p style={{ fontSize: 12, wordBreak: "break-all" }}>
          Address: {changeAddress}
        </p>
      )}

      {api && (
        <div style={{ marginTop: 20 }}>
          <button
            type="button"
            onClick={handleSubmitDelegation}
            disabled={loading || !domain.trim()}
            style={{
              padding: "10px 20px",
              backgroundColor: loading ? "orange" : "#1a73e8",
              color: "white",
              border: "none",
              borderRadius: 6,
              cursor: loading ? "not-allowed" : "pointer",
            }}
          >
            {loading ? "Processing..." : "Sign & Submit"}
          </button>
        </div>
      )}

      {status && (
        <pre
          style={{
            marginTop: 20,
            padding: 12,
            background: "#f4f4f4",
            borderRadius: 6,
            whiteSpace: "pre-wrap",
            wordBreak: "break-all",
          }}
        >
          {status}
        </pre>
      )}
    </div>
  );
}

export default App;
