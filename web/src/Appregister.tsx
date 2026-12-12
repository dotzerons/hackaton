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

function getTariff(n: number): string {
  if (n === 1) return "1000";
  if (n === 2) return "100";
  if (n === 3) return "20";
  return "10";
}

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

  async function handleRegister() {
    if (!api || !domain.trim()) return;

    setLoading(true);
    setStatus(null);

    try {
      const cleanDomain = domain.trim().toLowerCase();
      const fqdn = `${cleanDomain}${tld}`;

      const utxosCbor = (await api.getUtxos()) ?? [];
      const collateralList = (await api.getCollateral()) ?? [];

      const buildRes = await fetch("/api/register/build", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          domain: cleanDomain,
          tld,
          changeAddress,
          usedAddresses,
          utxosCbor,
          collateralCbor: collateralList[0] ?? undefined,
        }),
      });

      const buildData = await buildRes.json();
      if (!buildRes.ok) {
        throw new Error(buildData.error || "Failed to build transaction.");
      }

      const userWitness = await api.signTx(buildData.partialTx, true);

      const assembleRes = await fetch("/api/register/assemble", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          partialTx: buildData.partialTx,
          userWitness,
        }),
      });

      const assembleData = await assembleRes.json();
      if (!assembleRes.ok) {
        throw new Error(assembleData.error || "Failed to assemble transaction.");
      }

      const txHash = await api.submitTx(assembleData.fullSignedTx);

    await fetch("/api/register/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fqdn: buildData.fqdn ?? fqdn,
          domain: cleanDomain,
          tld,
          txHash,
        }),
      }).catch(() => {});
      setStatus(`Registered ${fqdn} — txHash: ${txHash}`);
    } catch (err) {
      setStatus(formatError(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div style={{ maxWidth: 520, margin: "40px auto", fontFamily: "sans-serif" }}>
      <h1>Register Domain</h1>

      <div style={{ display: "flex", gap: 8, marginBottom: 16 }}>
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

      {domain.trim().length > 0 && (
        <p>
          Tariff for <strong>{domain.trim()}{tld}</strong>:{" "}
          {getTariff(domain.trim().length)} utility tokens
        </p>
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
          <button type="button" onClick={handleConnect} style={{ padding: "8px 16px" }}>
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
            onClick={handleRegister}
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
            {loading ? "Processing..." : "Register Domain"}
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
