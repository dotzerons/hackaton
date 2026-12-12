import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type {
  BuiltTx,
  IFetcher,
  ISubmitter,
  NetworkInput,
  TxWallet,
  UTxO,
} from "@meshsdk/core";
import {
  applyParamsToScript,
  builtinByteString,
  deserializeAddress,
  guard,
  metadata,
  mint,
  output,
  resolveScriptHash,
  SLOT_CONFIG_NETWORK,
  spend,
  stringToHex,
  TxBuilder,
  unixTimeToEnclosingSlot,
} from "@meshsdk/core";

import { bundledBlueprint } from "./blueprint.generated.js";
function readDotEnvFile(): Record<string, string> {
  if (typeof process === "undefined" || typeof process.cwd !== "function") {
    return {};
  }

  const candidates = [
    resolve(process.cwd(), ".env.local"),
    resolve(process.cwd(), ".env"),
    resolve(process.cwd(), "../.env.local"),
    resolve(process.cwd(), "../.env"),
  ];

  for (const envPath of candidates) {
    if (!existsSync(envPath)) continue;

    const parsed: Record<string, string> = {};
    const lines = readFileSync(envPath, "utf8").split(/\r?\n/);

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;

      const eqIndex = line.indexOf("=");
      if (eqIndex === -1) continue;

      const key = line.slice(0, eqIndex).trim();
      let value = line.slice(eqIndex + 1).trim();

      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }

      parsed[key] = value;
      if (!(key in process.env)) {
        process.env[key] = value;
      }
    }

    return parsed;
  }

  return {};
}
/** Plutus language version the on-chain validators are compiled to. */
export const LANGUAGE_VERSION = "V3" as const;

export const DEFAULT_PAYMENT_ADDRESS =
  "21133e28f9f9db50ab91126fc4163c79152851a041f021952c53da35";
export const DEFAULT_UTILITY_TOKEN_UNIT =
  "03c99508b65505f6b3fb61cafe9f7002e6708192b7380f377ab803a7445a";
export const DEFAULT_DELEGATE_FEE_AMOUNT = 5n;
export const DEFAULT_DELEGATE_TTL_MS = 60_000 * 15;
export const DEFAULT_DELEGATE_SLOT_NETWORK: keyof typeof SLOT_CONFIG_NETWORK =
  "preprod";

export function addressOrHexToPubKeyHashHex(addressOrHex: string): string {
  const trimmed = addressOrHex.trim();
  if (trimmed.startsWith("addr")) {
    return deserializeAddress(trimmed).pubKeyHash;
  }
  return trimmed;
}

export type Blueprint = {
  validators: { title: string; compiledCode: string; [key: string]: unknown }[];
  [key: string]: unknown;
};

export type ProjectValidators = {
  registerTldMint: string;
  registerTldElse?: string;
  delegateNsMint: string;
  delegateNsSpend: string;
  delegateNsElse?: string;
};

export function findValidator(blueprint: Blueprint, suffix: string): string {
  const validator = blueprint.validators.find(
    (v) => v.title === suffix || v.title.endsWith(`.${suffix}`),
  );
  if (!validator) {
    const known = blueprint.validators.map((v) => v.title).join(", ");
    throw new Error(
      `Validator "${suffix}" not found in blueprint. Available: ${known}`,
    );
  }
  return validator.compiledCode;
}

export function findOptionalValidator(
  blueprint: Blueprint,
  suffix: string,
): string | undefined {
  return blueprint.validators.find(
    (v) => v.title === suffix || v.title.endsWith(`.${suffix}`),
  )?.compiledCode;
}

export function getProjectValidators(blueprint: Blueprint): ProjectValidators {
  return {
    registerTldMint: findValidator(blueprint, "registertld.mint"),
    registerTldElse: findOptionalValidator(blueprint, "registertld.else"),
    delegateNsMint: findValidator(blueprint, "delegatens.mint"),
    delegateNsSpend: findValidator(blueprint, "delegatens.spend"),
    delegateNsElse: findOptionalValidator(blueprint, "delegatens.else"),
  };
}

export { bundledBlueprint };

export function hasBundledBlueprint(): boolean {
  return bundledBlueprint !== null;
}

export function getBundledValidators(): ProjectValidators {
  if (bundledBlueprint === null) {
    throw new Error(
      "No blueprint was bundled into this build. Build the on-chain component " +
        "(its `just build` writes ../blueprint/plutus.json), then run the " +
        "off-chain `just build`.",
    );
  }
  return getProjectValidators(bundledBlueprint);
}

export type ChainTxProvider = IFetcher & ISubmitter;

// ============================================================================
// 1. FLUJO: register.registertld.mint
// ============================================================================

export type TldScripts = {
  scriptCode: string;
  policyId: string;
};

export type DomainMetadata = {
  image?: string;
  mediaType?: string;
  description?: string;
  author?: string;
};

export type RegisterTldConfig = {
  /** Unidad completa del token de utilidad (policyId + assetNameHex). */
  utilityTokenUnit: string;
  /** Dirección destino que recibe el pago de tarifa. */
  paymentAddress: string;
  /** Dirección bech32 o pubKeyHash del aprobador (calculado automáticamente en TypeScript). */
  requiredSigner: string;
  /** Ventana de validez en ms desde ahora (por defecto 15 minutos). */
  ttlMs?: number;
  /** Red para calcular el slot de expiración (por defecto "preprod"). */
  slotNetwork?: keyof typeof SLOT_CONFIG_NETWORK;
  /** Metadata CIP-721 por defecto. */
  defaultMetadata?: DomainMetadata;
};

export type RegisterTldContractInput = {
  provider: ChainTxProvider;
  network: NetworkInput;
  wallet: TxWallet;
  config: RegisterTldConfig;
  blueprint?: Blueprint;
};

export function getDomainTariff(domainLength: number): bigint {
  if (domainLength === 1) return 1000n;
  if (domainLength === 2) return 100n;
  if (domainLength === 3) return 20n;
  return 10n;
}

export class RegisterTldContract {
  private readonly wallet: TxWallet;
  private readonly builder: TxBuilder;
  private readonly mintCompiledCode: string;
  private readonly config: Required<Omit<RegisterTldConfig, "defaultMetadata">> & {
    defaultMetadata: Required<DomainMetadata>;
  };

  constructor(input: RegisterTldContractInput) {
    this.wallet = input.wallet;
    this.builder = new TxBuilder({
      network: input.network,
      provider: input.provider,
      evaluator: null,
    });

    const validators = input.blueprint
      ? getProjectValidators(input.blueprint)
      : getBundledValidators();
    this.mintCompiledCode = validators.registerTldMint;

    this.config = {
      utilityTokenUnit: input.config.utilityTokenUnit,
      paymentAddress: input.config.paymentAddress,
      requiredSigner: input.config.requiredSigner,
      ttlMs: input.config.ttlMs ?? 60_000 * 15,
      slotNetwork: input.config.slotNetwork ?? "preprod",
      defaultMetadata: {
        image: input.config.defaultMetadata?.image ?? "https://dot.d0.to/nft.png",
        mediaType: input.config.defaultMetadata?.mediaType ?? "image/png",
        description: input.config.defaultMetadata?.description ?? "Domain name",
        author: input.config.defaultMetadata?.author ?? "https://dot.d0.to",
      },
    };
  }

  getScripts(tld: string): TldScripts {
    const scriptCode = applyParamsToScript(
      this.mintCompiledCode,
      [builtinByteString(stringToHex(tld))],
      "JSON",
    );
    const policyId = resolveScriptHash(scriptCode, LANGUAGE_VERSION);
    return { scriptCode, policyId };
  }

  registerDomain = async (
    domain: string,
    tld: string,
    recipientAddress?: string,
    metadataOverrides?: DomainMetadata,
  ): Promise<BuiltTx> => {
    const fqdn = `${domain}${tld}`;
    const tokenNameHex = stringToHex(fqdn);
    const { scriptCode, policyId } = this.getScripts(tld);
    const domainUnit = `${policyId}${tokenNameHex}`;
    const tariff = getDomainTariff(domain.length);
    const outAddress = recipientAddress ?? (await this.wallet.getChangeAddress());

    const requiredSignerHash = addressOrHexToPubKeyHashHex(
      this.config.requiredSigner,
    );

    const invalidHereafter =
      unixTimeToEnclosingSlot(
        Date.now() + this.config.ttlMs,
        SLOT_CONFIG_NETWORK[this.config.slotNetwork],
      ) + 1;

    const nftMetadata = {
      [policyId]: {
        [fqdn]: {
          name: fqdn,
          ...this.config.defaultMetadata,
          ...metadataOverrides,
        },
      },
    };

    return this.builder.build(
      [
        guard.pubKey({ keyHash: requiredSignerHash }),
        mint.plutus({
          script: { code: scriptCode, version: LANGUAGE_VERSION },
          redeemer: {
            data: stringToHex(""),
            exUnits: { mem: 500_000, steps: 200_000_000 },
          },
          assets: { [tokenNameHex]: 1n },
        }),
        metadata({
          metadataLabel: 721n,
          value: nftMetadata,
        }),
        output({
          address: outAddress,
          value: { [domainUnit]: 1n },
        }),
        output({
          address: this.config.paymentAddress,
          value: { [this.config.utilityTokenUnit]: tariff },
        }),
      ],
      {
        payer: this.wallet,
        invalidHereafter,
      } as Parameters<TxBuilder["build"]>[1],
    );
  };
}

// ============================================================================
// 2. FLUJO: delegate.delegatens.{mint, spend}
// ============================================================================

export type DelegateNsConfig = {
  paymentAddress: string;
  paymentPubKeyHash: string;
  utilityTokenUnit: string;
  feeAmount: bigint;
  ttlMs: number;
  slotNetwork: keyof typeof SLOT_CONFIG_NETWORK;
};

export function loadDelegateNsConfigFromEnv(
  env: Record<string, string | undefined> = typeof process !== "undefined"
    ? process.env
    : {},
): DelegateNsConfig {
  const rawSlotNetwork = (
    env.DELEGATE_SLOT_NETWORK ??
    env.SLOT_NETWORK ??
    DEFAULT_DELEGATE_SLOT_NETWORK
  ).trim() as keyof typeof SLOT_CONFIG_NETWORK;

  const slotNetwork: keyof typeof SLOT_CONFIG_NETWORK =
    rawSlotNetwork in SLOT_CONFIG_NETWORK
      ? rawSlotNetwork
      : DEFAULT_DELEGATE_SLOT_NETWORK;

  const rawFeeAmount = env.DELEGATE_FEE_AMOUNT?.trim();
  const feeAmount =
    rawFeeAmount && /^\d+$/.test(rawFeeAmount)
      ? BigInt(rawFeeAmount)
      : DEFAULT_DELEGATE_FEE_AMOUNT;

  const rawTtlMs = env.DELEGATE_TTL_MS?.trim();
  const ttlMs =
    rawTtlMs && /^\d+$/.test(rawTtlMs)
      ? Number(rawTtlMs)
      : DEFAULT_DELEGATE_TTL_MS;

  const paymentAddress = (
    env.PAYMENT_ADDRESS ?? DEFAULT_PAYMENT_ADDRESS
  ).trim();

  const utilityTokenUnit = (
    env.UTILITY_TOKEN_UNIT ?? DEFAULT_UTILITY_TOKEN_UNIT
  ).trim();

  return {
    paymentAddress,
    paymentPubKeyHash: addressOrHexToPubKeyHashHex(paymentAddress),
    utilityTokenUnit,
    feeAmount,
    ttlMs,
    slotNetwork,
  };
}

export type DelegateNsScripts = {
  mintScript: string;
  policyId: string;
  spendScript: string;
  spendAddress: string;
};

export type DelegateNsContractInput = {
  provider: ChainTxProvider;
  network: NetworkInput;
  wallet: TxWallet;
  config?: Partial<DelegateNsConfig>;
  env?: Record<string, string | undefined>;
  blueprint?: Blueprint;
};

export type DelegateMintParams = {
  tldPolicyId: string;
  fqdn: string;
  domainOwnerAddress: string;
  delegationHex: string;
  feeAddress?: string;
  redeemerHex?: string;
};

export type DelegateUpdateParams = {
  tldPolicyId: string;
  fqdn: string;
  domainOwnerAddress: string;
  delegationHex: string;
  oracleUtxo: UTxO;
  feeAddress?: string;
  redeemerHex?: string;
};

export class DelegateNsContract {
  private readonly wallet: TxWallet;
  private readonly builder: TxBuilder;
  private readonly mintCompiledCode: string;
  private readonly spendCompiledCode: string;
  private readonly config: DelegateNsConfig;

  constructor(input: DelegateNsContractInput) {
    this.wallet = input.wallet;
    this.builder = new TxBuilder({
      network: input.network,
      provider: input.provider,
      evaluator: null,
    });

    const validators = input.blueprint
      ? getProjectValidators(input.blueprint)
      : getBundledValidators();
    this.mintCompiledCode = validators.delegateNsMint;
    this.spendCompiledCode = validators.delegateNsSpend;

    const envConfig = loadDelegateNsConfigFromEnv(input.env);
    const mergedPaymentAddress =
      input.config?.paymentAddress ?? envConfig.paymentAddress;
    this.config = {
      ...envConfig,
      ...input.config,
      paymentAddress: mergedPaymentAddress,
      paymentPubKeyHash:
        input.config?.paymentPubKeyHash ??
        addressOrHexToPubKeyHashHex(mergedPaymentAddress),
    };
  }

  getScripts(tldPolicyId: string): DelegateNsScripts {
    const params = [builtinByteString(tldPolicyId)];
    const mintScript = applyParamsToScript(this.mintCompiledCode, params, "JSON");
    const spendScript = applyParamsToScript(this.spendCompiledCode, params, "JSON");
    const policyId = resolveScriptHash(mintScript, LANGUAGE_VERSION);

    return {
      mintScript,
      policyId,
      spendScript,
      spendAddress: this.builder.scriptAddress({
        code: spendScript,
        version: LANGUAGE_VERSION,
      }),
    };
  }

  private resolveFeeAddress(explicitFeeAddress?: string): string {
    if (explicitFeeAddress) return explicitFeeAddress;
    if (this.config.paymentAddress.startsWith("addr")) {
      return this.config.paymentAddress;
    }
    return (
      this.builder as unknown as {
        pubKeyAddress: (paymentKeyHash: string, stakeKeyHash: string) => string;
      }
    ).pubKeyAddress(this.config.paymentPubKeyHash, "");
  }

  private getInvalidHereafter(): number {
    return (
      unixTimeToEnclosingSlot(
        Date.now() + this.config.ttlMs,
        SLOT_CONFIG_NETWORK[this.config.slotNetwork],
      ) + 1
    );
  }

  delegateMint = async (params: DelegateMintParams): Promise<BuiltTx> => {
    const scripts = this.getScripts(params.tldPolicyId);
    const assetNameHex = stringToHex(params.fqdn);
    const tldAssetUnit = `${params.tldPolicyId}${assetNameHex}`;
    const delegateAssetUnit = `${scripts.policyId}${assetNameHex}`;
    const feeAddress = this.resolveFeeAddress(params.feeAddress);

    return this.builder.build(
      [
        mint.plutus({
          script: { code: scripts.mintScript, version: LANGUAGE_VERSION },
          redeemer: {
            data: params.redeemerHex ?? stringToHex(""),
            exUnits: { mem: 500_000, steps: 200_000_000 },
          },
          assets: { [assetNameHex]: 1n },
        }),
        output({
          address: params.domainOwnerAddress,
          value: { [tldAssetUnit]: 1n },
        }),
        output({
          address: feeAddress,
          value: { [this.config.utilityTokenUnit]: this.config.feeAmount },
        }),
        output({
          address: scripts.spendAddress,
          value: { [delegateAssetUnit]: 1n },
          datum: { bytes: params.delegationHex } as never,
        }),
      ],
      {
        payer: this.wallet,
        invalidHereafter: this.getInvalidHereafter(),
      } as Parameters<TxBuilder["build"]>[1],
    );
  };

  delegateUpdate = async (params: DelegateUpdateParams): Promise<BuiltTx> => {
    const scripts = this.getScripts(params.tldPolicyId);
    const assetNameHex = stringToHex(params.fqdn);
    const tldAssetUnit = `${params.tldPolicyId}${assetNameHex}`;
    const delegateAssetUnit = `${scripts.policyId}${assetNameHex}`;
    const feeAddress = this.resolveFeeAddress(params.feeAddress);

    return this.builder.build(
      [
        spend.plutus({
          utxo: params.oracleUtxo,
          script: { code: scripts.spendScript, version: LANGUAGE_VERSION },
          redeemer: {
            data: params.redeemerHex ?? stringToHex(""),
            exUnits: { mem: 500_000, steps: 200_000_000 },
          },
        }),
        output({
          address: params.domainOwnerAddress,
          value: { [tldAssetUnit]: 1n },
        }),
        output({
          address: feeAddress,
          value: { [this.config.utilityTokenUnit]: this.config.feeAmount },
        }),
        output({
          address: params.oracleUtxo.output.address,
          value: { [delegateAssetUnit]: 1n },
          datum: { bytes: params.delegationHex } as never,
        }),
      ],
      {
        payer: this.wallet,
        invalidHereafter: this.getInvalidHereafter(),
      } as Parameters<TxBuilder["build"]>[1],
    );
  };
}
