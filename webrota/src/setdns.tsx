import { useState } from "react";
import { BlockfrostProvider, stringToHex } from "@meshsdk/core";
import type{TxWallet} from "@meshsdk/core";
import { DelegateNsContract } from "../../off-chain/src/contract";
import type{
  ConnectedWalletSession,
  formatError,
  TLD_OPTIONS,
} from "./wallet";

interface SetDnsProps {
  session: ConnectedWalletSession | null;
}

function ipv4ToHex(ip: string): string {
  return ip
    .trim()
    .split(".")
    .map((octet) => Number(octet).toString(16).padStart(2, "0"))
    .join("");
}

function ipv6ToHex(ip: string): string {
  let cleanIp = ip.trim();
  if (cleanIp.includes("::")) {
    const [left, right] = cleanIp.split("::");
    const leftBlocks = left ? left.split(":") : [];
    const rightBlocks = right ? right.split(":") : [];
    const missingBlocksCount = 8 - (leftBlocks.length + rightBlocks.length);
    const missingBlocks = Array(missingBlocksCount).fill("0000");
    cleanIp = [...leftBlocks, ...missingBlocks, ...rightBlocks].join(":");
  }
  return cleanIp
    .split(":")
    .map((block) => block.padStart(4, "0"))
    .join("");
}

export function SetDnsView({ session }: SetDnsProps) {
  const [domain, setDomain] = useState<string>("");
  const [tld, setTld] = useState<string>(TLD_OPTIONS[0]);
  const [tldPolicyId, setTldPolicyId] = useState<string>(
    import.meta.env.VITE_TLD_POLICY_ID ?? "",
  );
  const [mode, setMode] = useState<"ns" | "self">("ns");
  const [nameservers, setNameservers] = useState<string>(
    "ns1.afraid.org ns2.afraid.org",
  );
  const [ipv4List, setIpv4List] = useState<string>("255.0.255.254, 128.0.64.60");
  const [ipv6List, setIpv6List] = useState<string>("fe80::1, ff80::2");
  const [loading, setLoading] = useState<boolean>(false);
  const [status, setStatus] = useState<string | null>(null);

  function buildDelegationHex(): string {
    if (mode === "ns") {
      return stringToHex(nameservers.trim());
    }
    const v4Hex = ipv4List
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map(ipv4ToHex)
      .join("");
    const v6Hex = ipv6List
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map(ipv6ToHex)
      .join("");
    return `00${v4Hex}${v6Hex}`;
  }

  async function handleSetDns() {
    if (!session || !domain.trim() || !tldPolicyId.trim()) return;

    setLoading(true);
    setStatus(null);

    try {
      const apiKey = import.meta.env.VITE_BLOCKFROST_API_KEY ?? "";
      if (!apiKey) {
        throw new Error("Missing VITE_BLOCKFROST_API_KEY in frontend env.");
      }

      const cleanDomain = domain.trim().toLowerCase();
      const fqdn = `${cleanDomain}${tld}`;
      const assetNameHex = stringToHex(fqdn);
      const delegationHex = buildDelegationHex();

      const provider = new BlockfrostProvider(apiKey);
      const proxyWallet = {
        getChangeAddress: async () => session.changeAddress,
        getUsedAddresses: async () =>
          session.usedAddresses.length > 0
            ? session.usedAddresses
            : [session.changeAddress],
        getUtxos: async () => [],
        getCollateral: async () => [],
        signTx: async (tx: string) => tx,
      } as unknown as TxWallet;

      const contract = new DelegateNsContract({
        provider,
        network: "preprod",
        wallet: proxyWallet,
        env: {
          PAYMENT_ADDRESS: import.meta.env.VITE_PAYMENT_ADDRESS,
          UTILITY_TOKEN_UNIT: import.meta.env.VITE_UTILITY_TOKEN_UNIT,
          DELEGATE_FEE_AMOUNT: import.meta.env.VITE_DELEGATE_FEE_AMOUNT,
          DELEGATE_TTL_MS: import.meta.env.VITE_DELEGATE_TTL_MS,
          DELEGATE_SLOT_NETWORK:
            import.meta.env.VITE_DELEGATE_SLOT_NETWORK ?? "preprod",
        },
      });

      const scripts = contract.getScripts(tldPolicyId.trim());
      const delegateAssetUnit = `${scripts.policyId}${assetNameHex}`;

      const scriptUtxos = await provider.fetchAddressUTxOs(
        scripts.spendAddress,
      );
      const oracleUtxo = scriptUtxos.find((u) => {
        const asset = u.output.amount.find((a) => a.unit === delegateAssetUnit);
        return asset ? BigInt(asset.quantity) >= 1n : false;
      });

      const builtTx = !oracleUtxo
        ? await contract.delegateMint({
            tldPolicyId: tldPolicyId.trim(),
            fqdn,
            domainOwnerAddress: session.changeAddress,
            delegationHex,
          })
        : await contract.delegateUpdate({
            tldPolicyId: tldPolicyId.trim(),
            fqdn,
            domainOwnerAddress: session.changeAddress,
            delegationHex,
            oracleUtxo,
          });

      const signedTx = await session.api.signTx(builtTx.tx, true);
      const txHash = await session.api.submitTx(signedTx);
      const action = !oracleUtxo ? "minted" : "updated";

      setStatus(`Delegation ${action} for ${fqdn} — txHash: ${txHash}`);
    } catch (err) {
      setStatus(formatError(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div>
      <h1>Set DNS / Delegate</h1>

      <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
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

      <div style={{ marginBottom: 12 }}>
        <input
          type="text"
          value={tldPolicyId}
          onChange={(e) => setTldPolicyId(e.target.value)}
          placeholder="TLD Policy ID (hex)"
          style={{ padding: 8, width: "100%", boxSizing: "border-box" }}
        />
      </div>

      <div style={{ display: "flex", gap: 12, marginBottom: 12 }}>
        <label>
          <input
            type="radio"
            checked={mode === "ns"}
            onChange={() => setMode("ns")}
          />{" "}
          Nameservers
        </label>
        <label>
          <input
            type="radio"
            checked={mode === "self"}
            onChange={() => setMode("self")}
          />{" "}
          Self-delegated (IPv4 / IPv6)
        </label>
      </div>

      {mode === "ns" ? (
        <div style={{ marginBottom: 16 }}>
          <input
            type="text"
            value={nameservers}
            onChange={(e) => setNameservers(e.target.value)}
            placeholder="ns1.ejemplo.com ns2.ejemplo.com"
            style={{ padding: 8, width: "100%", boxSizing: "border-box" }}
          />
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 16 }}>
          <input
            type="text"
            value={ipv4List}
            onChange={(e) => setIpv4List(e.target.value)}
            placeholder="IPv4 comma-separated"
            style={{ padding: 8 }}
          />
          <input
            type="text"
            value={ipv6List}
            onChange={(e) => setIpv6List(e.target.value)}
            placeholder="IPv6 comma-separated (optional)"
            style={{ padding: 8 }}
          />
        </div>
      )}

      {!session ? (
        <p>Connect a wallet above to set DNS records.</p>
      ) : (
        <button
          type="button"
          onClick={handleSetDns}
          disabled={loading || !domain.trim() || !tldPolicyId.trim()}
          style={{
            padding: "10px 20px",
            backgroundColor: loading ? "orange" : "#0f9d58",
            color: "white",
            border: "none",
            borderRadius: 6,
            cursor: loading ? "not-allowed" : "pointer",
          }}
        >
          {loading ? "Processing..." : "Set DNS"}
        </button>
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

export default SetDnsView;
