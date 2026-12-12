import { useState } from "react";
import type{
  ConnectedWalletSession,
  formatError,
  getTariff,
  TLD_OPTIONS,
} from "./wallet";

interface RegisterViewProps {
  session: ConnectedWalletSession | null;
}

export function RegisterView({ session }: RegisterViewProps) {
  const [domain, setDomain] = useState<string>("");
  const [tld, setTld] = useState<string>(TLD_OPTIONS[0]);
  const [loading, setLoading] = useState<boolean>(false);
  const [status, setStatus] = useState<string | null>(null);

  async function handleRegister() {
    if (!session || !domain.trim()) return;

    setLoading(true);
    setStatus(null);

    try {
      const cleanDomain = domain.trim().toLowerCase();
      const fqdn = `${cleanDomain}${tld}`;

      const utxosCbor = (await session.api.getUtxos()) ?? [];
      const collateralList = (await session.api.getCollateral()) ?? [];

      const buildRes = await fetch("/api/register/build", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          domain: cleanDomain,
          tld,
          changeAddress: session.changeAddress,
          usedAddresses: session.usedAddresses,
          utxosCbor,
          collateralCbor: collateralList[0] ?? undefined,
        }),
      });

      const buildData = await buildRes.json();
      if (!buildRes.ok) {
        if (buildData.code === "reserved") {
          const expiresText = buildData.expiresAt
            ? ` (vence aprox. a las ${new Date(buildData.expiresAt).toLocaleTimeString()})`
            : "";
          throw new Error(
            `El dominio ${fqdn} está reservado por 20 minutos${expiresText}.`,
          );
        }
        if (buildData.code === "registered") {
          throw new Error(`El dominio ${fqdn} ya está registrado.`);
        }
        throw new Error(buildData.error || "Failed to build transaction.");
      }

      const userWitness = await session.api.signTx(buildData.partialTx, true);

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

      const txHash = await session.api.submitTx(assembleData.fullSignedTx);
      setStatus(`Registered ${fqdn} — txHash: ${txHash}`);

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
    } catch (err) {
      setStatus(formatError(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div>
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
          {TLD_OPTIONS.map((opt) => (
            <option key={opt} value={opt}>
              {opt}
            </option>
          ))}
        </select>
      </div>

      {domain.trim().length > 0 && (
        <p>
          Tariff for{" "}
          <strong>
            {domain.trim()}
            {tld}
          </strong>
          : {getTariff(domain.trim().length)} utility tokens
        </p>
      )}

      {!session ? (
        <p>Connect a wallet above to register a domain.</p>
      ) : (
        <div style={{ marginTop: 12 }}>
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

export default RegisterView;
