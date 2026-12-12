import { existsSync } from "node:fs";
import { config as loadDotenv } from "dotenv";
import {
  applyParamsToScript,
  BlockfrostProvider,
  mConStr0,
  MeshTxBuilder,
  MeshWallet,
  outputReference,
  resolveScriptHash,
  stringToHex,
} from "@meshsdk/core";
import * as blueprint from "./blueprint.generated.js";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));

function findDotenvPath(): string | undefined {
  const candidates = [
    process.cwd(),
    __dirname,
    resolve(__dirname, ".."),
    resolve(__dirname, "../.."),
    resolve(__dirname, "../../.."),
  ];

  const seen = new Set<string>();
  for (const dir of candidates) {
    const normalized = resolve(dir);
    if (seen.has(normalized)) continue;
    seen.add(normalized);

    const envFile = resolve(normalized, ".env");
    if (existsSync(envFile)) {
      return envFile;
    }
  }

  return undefined;
}

const envPath = findDotenvPath();
if (envPath) {
  loadDotenv({ path: envPath, override: false });
}
type BlueprintValidator = {
  title?: unknown;
  compiledCode?: unknown;
};

function getDeployTokenMintCode(): string {
  const seen = new Set<object>();

  function search(node: unknown): string | undefined {
    if (!node || typeof node !== "object") {
      return undefined;
    }
    if (seen.has(node)) {
      return undefined;
    }
    seen.add(node);

    if (Array.isArray(node)) {
      for (const item of node) {
        if (item && typeof item === "object") {
          const rec = item as BlueprintValidator;
          if (
            rec.title === "deploy.token.mint" &&
            typeof rec.compiledCode === "string" &&
            rec.compiledCode.length > 0
          ) {
            return rec.compiledCode;
          }
        }
        const nested = search(item);
        if (nested) {
          return nested;
        }
      }
      return undefined;
    }

    for (const value of Object.values(node)) {
      const nested = search(value);
      if (nested) {
        return nested;
      }
    }

    return undefined;
  }

  const code = search(blueprint);
  if (!code) {
    throw new Error(
      'No se encontró "deploy.token.mint" (o su compiledCode) en blueprint.generated.ts',
    );
  }

  return code;
}

function createProvider(): BlockfrostProvider {
  const apiKey = (process.env.DEMETER_API_KEY ?? "").trim();
  const network = (process.env.CARDANO_NETWORK ?? "preprod").trim();

  if (apiKey) {
    const url = apiKey.startsWith("http")
      ? apiKey
      : `https://${apiKey}.cardano-${network}.blockfrost-m1.dmtr.host/api/v0`;
    return new BlockfrostProvider(url);
  }

  const fallbackKey = (
    process.env.BLOCKFROST_PROJECT_ID ??
    "preprodKuj8qUlJZk22ZQP9ap6kuQUpMhYBIUPf"
  ).trim();
  return new BlockfrostProvider(fallbackKey);
}

function getMnemonicWords(): string[] {
  const raw = (process.env.MNEMONIC ?? "").trim();
  if (!raw) {
    throw new Error("Define MNEMONIC en .env");
  }
  const words = raw.split(/\s+/).filter(Boolean);
  if (words.length < 12) {
    throw new Error("MNEMONIC en .env no parece contener una frase semilla válida.");
  }
  return words;
}

async function main(): Promise<void> {
  const [amountArg, assetNameArg] = process.argv.slice(2);

  const mintQuantity = (amountArg ?? "100000000").trim();
  const assetName = (assetNameArg ?? "DZ").trim();
  const tokenNameHex = stringToHex(assetName);

  const networkId: 0 | 1 =
    (process.env.CARDANO_NETWORK ?? "preprod").trim() === "mainnet" ? 1 : 0;

  const compiledCode = getDeployTokenMintCode();
  const provider = createProvider();

  const wallet = new MeshWallet({
    networkId,
    fetcher: provider,
    submitter: provider,
    key: {
      type: "mnemonic",
      words: getMnemonicWords(),
    },
  });
  await wallet.init();

  const selfAddress = await wallet.getChangeAddress();
  if (!selfAddress) {
    throw new Error("No se pudo obtener la dirección de la wallet desde MNEMONIC.");
  }

  const utxos = await wallet.getUtxos();
  if (!utxos || utxos.length === 0) {
    throw new Error("La wallet no tiene UTxOs disponibles.");
  }

  const collateralList = await wallet.getCollateral();
  const collateral = collateralList[0];
  if (!collateral) {
    throw new Error(
      "La wallet no tiene colateral configurado/disponible.",
    );
  }

  const collateralKey = `${collateral.input.txHash}#${collateral.input.outputIndex}`;
  const spendableUtxos = utxos.filter(
    (u) => `${u.input.txHash}#${u.input.outputIndex}` !== collateralKey,
  );

  if (spendableUtxos.length === 0) {
    throw new Error(
      "No hay UTxOs disponibles para gastar aparte del UTxO de colateral.",
    );
  }

  const firstUtxo = spendableUtxos[0]!;
  const remainingUtxos = spendableUtxos.slice(1);

  const scriptCode = applyParamsToScript(
    compiledCode,
    [outputReference(firstUtxo.input.txHash, firstUtxo.input.outputIndex)],
    "JSON",
  );
  const policyId = resolveScriptHash(scriptCode, "V3");
  const unit = `${policyId}${tokenNameHex}`;

  const txBuilder = new MeshTxBuilder({
    fetcher: provider,
    submitter: provider,
  });

  const unsignedTx = await txBuilder
    .txIn(
      firstUtxo.input.txHash,
      firstUtxo.input.outputIndex,
      firstUtxo.output.amount,
      firstUtxo.output.address,
    )
    .mintPlutusScript("V3")
    .mint(mintQuantity, policyId, tokenNameHex)
    .mintingScript(scriptCode)
    .mintRedeemerValue(mConStr0([]))
    .txOut(selfAddress, [
      {
        unit,
        quantity: mintQuantity,
      },
    ])
    .changeAddress(selfAddress)
    .txInCollateral(
      collateral.input.txHash,
      collateral.input.outputIndex,
      collateral.output.amount,
      collateral.output.address,
    )
    .selectUtxosFrom(remainingUtxos)
    .complete();

  const signedTx = await wallet.signTx(unsignedTx);
  const txHash = await wallet.submitTx(signedTx);

  console.log("=== MINT RESULT ===");
  console.log(`POLICY_ID=${policyId}`);
  console.log(`TX_HASH=${txHash}`);
  console.log(`ASSET=${assetName} (${tokenNameHex})`);
  console.log(`UNIT=${unit}`);
  console.log(`QUANTITY=${mintQuantity}`);
  console.log(`WALLET=${selfAddress}`);
  console.log(`UTXO_REF=${firstUtxo.input.txHash}#${firstUtxo.input.outputIndex}`);
}

main().catch((err) => {
  console.error("ERROR:", err instanceof Error ? err.message : err);
  process.exit(1);
});
