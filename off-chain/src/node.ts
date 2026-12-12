import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import {
  BlockfrostProvider,
  customNetwork,
  MeshWallet,
  NetworkInput,
  SLOT_CONFIG_NETWORK,
  YaciProvider,
} from "@meshsdk/core";

import {
  DelegateNsContract,
  RegisterTldContract,
} from "./contract.js";

const NETWORK_IDS = { preview: 0, preprod: 0, mainnet: 1 } as const;
export type Network = keyof typeof NETWORK_IDS;

const DEFAULT_COSIGNER_MNEMONIC =
  "gaze citizen raven modify shop antique swear frozen power lava thank you dial giggle advance behind radio poet girl float ketchup marble uniform filter";

const demeterUrl = (network: Network, apiKey: string) =>
  `https://${apiKey}.cardano-${network}.blockfrost-m1.dmtr.host/api/v0`;

export type ChainProvider = BlockfrostProvider | YaciProvider;

export type ProviderConfig =
  | { kind: "yaci"; url: string; adminUrl?: string }
  | { kind: "blockfrost"; url: string };

export type RegisterTldEnvConfig = {
  utilityTokenUnit: string;
  paymentAddress: string;
  coSignerMnemonic: string[];
  ttlMs?: number;
  slotNetwork?: keyof typeof SLOT_CONFIG_NETWORK;
};

export type ProjectEnv = {
  network: Network;
  networkId: 0 | 1;
  provider: ProviderConfig;
  mnemonic: string[];
  registerTld?: RegisterTldEnvConfig;
};

export type EnvResult =
  | { ok: true; env: ProjectEnv }
  | { ok: false; missing: string[] };

export function loadEnv(
  envFiles = ["../.env", ".env.local", ".env"],
): EnvResult {
  for (const path of envFiles) {
    if (existsSync(path)) loadDotenv({ path, override: false });
  }

  const network = (process.env.CARDANO_NETWORK ?? "preprod") as Network;
  const mnemonicRaw = process.env.MNEMONIC ?? "";
  const indexerUrl = (process.env.INDEXER_URL ?? "").trim();

  const missing: string[] = [];
  if (!(network in NETWORK_IDS))
    missing.push("CARDANO_NETWORK (one of preview|preprod|mainnet)");

  let provider: ProviderConfig;
  if (indexerUrl) {
    const adminUrl = (process.env.YACI_ADMIN_URL ?? "").trim();
    provider = { kind: "yaci", url: indexerUrl, adminUrl: adminUrl || undefined };
  } else {
    const apiKey = (process.env.DEMETER_API_KEY ?? "").trim();
    if (!apiKey)
      missing.push("DEMETER_API_KEY (or start a local devnet: INDEXER_URL)");
    provider = {
      kind: "blockfrost",
      url: demeterUrl(network in NETWORK_IDS ? network : "preprod", apiKey),
    };
  }

  if (!mnemonicRaw.trim()) missing.push("MNEMONIC");
  if (missing.length > 0) return { ok: false, missing };

  const utilityTokenUnit = (process.env.UTILITY_TOKEN_UNIT ?? "").trim();
  const paymentAddress = (process.env.PAYMENT_ADDRESS ?? "").trim();
  const coSignerMnemonicRaw =
    (process.env.COSIGNER_MNEMONIC ?? "").trim() || DEFAULT_COSIGNER_MNEMONIC;

  const registerTld: RegisterTldEnvConfig | undefined =
    utilityTokenUnit && paymentAddress
      ? {
          utilityTokenUnit,
          paymentAddress,
          coSignerMnemonic: coSignerMnemonicRaw.split(/\s+/),
          slotNetwork: (network in SLOT_CONFIG_NETWORK
            ? network
            : "preprod") as keyof typeof SLOT_CONFIG_NETWORK,
        }
      : undefined;

  return {
    ok: true,
    env: {
      network,
      networkId: NETWORK_IDS[network],
      provider,
      mnemonic: mnemonicRaw.trim().split(/\s+/),
      registerTld,
    },
  };
}

export function requireRegisterTldConfig(env: ProjectEnv): RegisterTldEnvConfig {
  if (env.registerTld) return env.registerTld;

  const missing: string[] = [];
  if (!(process.env.UTILITY_TOKEN_UNIT ?? "").trim())
    missing.push("UTILITY_TOKEN_UNIT");
  if (!(process.env.PAYMENT_ADDRESS ?? "").trim())
    missing.push("PAYMENT_ADDRESS");

  throw new Error(
    `Missing required configuration for registertld: ${missing.join(", ")}`,
  );
}

export function createProvider(config: ProviderConfig): ChainProvider {
  if (config.kind === "yaci") {
    return config.adminUrl
      ? new YaciProvider(config.url, config.adminUrl)
      : new YaciProvider(config.url);
  }
  return new BlockfrostProvider(config.url);
}

export async function resolveNetwork(
  env: ProjectEnv,
  provider: ChainProvider,
): Promise<NetworkInput> {
  if (env.provider.kind !== "yaci") return env.network;

  let slotLengthMs = 1000;
  let epochLength = 432000;
  let magic: number | undefined;
  try {
    const genesis = await provider.get("genesis");
    if (Number(genesis?.slot_length) > 0)
      slotLengthMs = Number(genesis.slot_length) * 1000;
    if (Number(genesis?.epoch_length) > 0)
      epochLength = Number(genesis.epoch_length);
    if (Number.isSafeInteger(genesis?.network_magic))
      magic = genesis.network_magic;
  } catch {
    // No genesis endpoint (Yaci Store)
  }
  const block = await provider.get("blocks/latest");
  const slot = Number(block?.slot);
  const time = Number(block?.time);
  if (!Number.isFinite(slot) || !Number.isFinite(time)) {
    throw new Error(
      "The devnet returned no latest block to derive its slot timing",
    );
  }
  return customNetwork({
    name: "devnet",
    magic,
    systemStart: time * 1000 - slot * slotLengthMs,
    slotLengthMs,
    epochLength,
  });
}

export async function createCoSignerWallet(
  networkId: 0 | 1,
  provider: ChainProvider,
  mnemonicWords: string[] = DEFAULT_COSIGNER_MNEMONIC.split(/\s+/),
): Promise<MeshWallet> {
  const coSignerWallet = new MeshWallet({
    networkId,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: mnemonicWords },
  });
  await coSignerWallet.init();
  return coSignerWallet;
}

export async function createRegisterTldContractFromEnv(options: {
  env: ProjectEnv;
}): Promise<{
  contract: RegisterTldContract;
  wallet: MeshWallet;
  coSignerWallet: MeshWallet;
  provider: ChainProvider;
}> {
  const { env } = options;
  const registerConfig = requireRegisterTldConfig(env);

  const provider = createProvider(env.provider);

  const wallet = new MeshWallet({
    networkId: env.networkId,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: env.mnemonic },
  });
  await wallet.init();

  const coSignerWallet = await createCoSignerWallet(
    env.networkId,
    provider,
    registerConfig.coSignerMnemonic,
  );

  const derivedSigner = await coSignerWallet.getChangeAddress();

  const contract = new RegisterTldContract({
    provider,
    network: await resolveNetwork(env, provider),
    wallet,
    config: {
      utilityTokenUnit: registerConfig.utilityTokenUnit,
      paymentAddress: registerConfig.paymentAddress,
      requiredSigner: derivedSigner,
      ttlMs: registerConfig.ttlMs,
      slotNetwork: registerConfig.slotNetwork,
    },
  });

  return { contract, wallet, coSignerWallet, provider };
}

export async function createDelegateNsContractFromEnv(options: {
  env: ProjectEnv;
}): Promise<{
  contract: DelegateNsContract;
  wallet: MeshWallet;
  provider: ChainProvider;
}> {
  const { env } = options;
  const provider = createProvider(env.provider);
  const wallet = new MeshWallet({
    networkId: env.networkId,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: env.mnemonic },
  });
  await wallet.init();

  const contract = new DelegateNsContract({
    provider,
    network: await resolveNetwork(env, provider),
    wallet,
  });

  return { contract, wallet, provider };
}

export async function topupOnDevnet(
  provider: ChainProvider,
  address: string,
  ada: string,
): Promise<boolean> {
  if (provider instanceof YaciProvider) {
    await provider.addressTopup(address, ada);
    return true;
  }
  return false;
}
