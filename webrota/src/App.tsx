import { useState } from "react";
import RegisterView from "./register";
import SetDnsView from "./setdns";
import type { ConnectedWalletSession } from "./wallet";

import {
  connectWalletByKey,
  formatError,
  getAvailableWallets,
} from "./wallet";

export function App() {
  const wallets = getAvailableWallets();
  const [selectedKey, setSelectedKey] = useState<string>(wallets[0]?.key ?? "");
  const [session, setSession] = useState<ConnectedWalletSession | null>(null);
  const [activeTab, setActiveTab] = useState<"register" | "setdns">("register");
  const [walletStatus, setWalletStatus] = useState<string | null>(null);

  async function handleConnect() {
    try {
      setWalletStatus(null);
      const nextSession = await connectWalletByKey(selectedKey);
      setSession(nextSession);
      setWalletStatus(`Connected to ${nextSession.name}`);
    } catch (err) {
      setWalletStatus(formatError(err));
    }
  }

  return (
    <div style={{ maxWidth: 560, margin: "40px auto", fontFamily: "sans-serif" }}>
      <nav style={{ display: "flex", gap: 8, marginBottom: 20 }}>
        <button
          type="button"
          onClick={() => setActiveTab("register")}
          style={{
            padding: "8px 16px",
            fontWeight: activeTab === "register" ? "bold" : "normal",
          }}
        >
          Register
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("setdns")}
          style={{
            padding: "8px 16px",
            fontWeight: activeTab === "setdns" ? "bold" : "normal",
          }}
        >
          Set DNS
        </button>
      </nav>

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

      {walletStatus && (
        <p style={{ fontSize: 13, marginTop: 8 }}>{walletStatus}</p>
      )}

      {session && (
        <p style={{ fontSize: 12, wordBreak: "break-all" }}>
          Address: {session.changeAddress}
        </p>
      )}

      <hr style={{ margin: "20px 0" }} />

      {activeTab === "register" ? (
        <RegisterView session={session} />
      ) : (
        <SetDnsView session={session} />
      )}
    </div>
  );
}

export default App;
