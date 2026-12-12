export interface Cip30WalletApi {
  getChangeAddress: () => Promise<string>;
  getUsedAddresses?: () => Promise<string[]>;
  getUtxos: () => Promise<string[] | undefined>;
  getCollateral: () => Promise<string[] | undefined>;
  signTx: (tx: string, partialSign?: boolean) => Promise<string>;
  submitTx: (tx: string) => Promise<string>;
}

export interface Cip30Provider {
  name: string;
  icon: string;
  apiVersion: string;
  enable: () => Promise<Cip30WalletApi>;
}
export type ConnectedWalletSession = {
  key: string;
  name: string;
  api: Cip30WalletApi;
  changeAddress: string;
  usedAddresses: string[];
}

declare global {
  interface Window {
    cardano?: Record<string, Cip30Provider | undefined>;
  }
}

export const TLD_OPTIONS = [
  ".d0.to",
  ".ezz.to",
  ".ada.lat",
  ".crypto",
] as const;

export function getTariff(n: number): string {
  if (n === 1) return "1000";
  if (n === 2) return "100";
  if (n === 3) return "20";
  return "10";
}

export function getAvailableWallets(): Array<{
  key: string;
  provider: Cip30Provider;
}> {
  const cardano = window.cardano;
  if (!cardano) return [];
  return Object.entries(cardano)
    .filter(([, v]) => Boolean(v && typeof v.enable === "function"))
    .map(([key, provider]) => ({ key, provider: provider! }));
}

export async function connectWalletByKey(
  selectedKey?: string,
): Promise<ConnectedWalletSession> {
  const wallets = getAvailableWallets();
  const chosen = wallets.find((w) => w.key === selectedKey) ?? wallets[0];
  if (!chosen) {
    throw new Error("No CIP-30 wallet extension found in browser.");
  }
  const api = await chosen.provider.enable();
  const changeAddress = await api.getChangeAddress();
  const usedAddresses = (await api.getUsedAddresses?.()) ?? [];
  return {
    key: chosen.key,
    name: chosen.provider.name,
    api,
    changeAddress,
    usedAddresses,
  };
}

export function formatError(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}
