import { createServer, IncomingMessage, ServerResponse } from "node:http";
import type { TxWallet, UTxO } from "@meshsdk/core";
import {
  Address,
  HexBlob,
  Transaction,
  TransactionUnspentOutput,
  TransactionWitnessSet,
} from "@meshsdk/core-cst";
import mysql from "mysql2/promise";

import { RegisterTldContract } from "./contract.js";
import {
  createCoSignerWallet,
  createProvider,
  loadEnv,
  requireRegisterTldConfig,
  resolveNetwork,
} from "./node.js";

const PORT = Number(process.env.API_PORT ?? 3001);
const MIN_COLLATERAL_LOVELACE = 5_000_000n;

const db = mysql.createPool({
  host: process.env.DB_HOST ?? "23.131.184.84",
  port: Number(process.env.DB_PORT ?? 7999),
  user: process.env.DB_USER ?? "d0_registrar",
  password: process.env.DB_PASSWORD ?? "Jd74jDJd47dhsf",
  database: process.env.DB_NAME ?? "d0",
  waitForConnections: true,
  connectionLimit: 10,
});

type DomainAvailabilityStatus =
  | { state: "available" }
  | { state: "reserved"; expiresAt: number }
  | { state: "registered" };

function sendJson(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  });
  res.end(JSON.stringify(data));
}

async function readBody(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

function isHexString(value: string): boolean {
  return /^[0-9a-fA-F]+$/.test(value) && value.length % 2 === 0;
}

function normalizeCip30Address(rawAddress: string): string {
  const trimmed = rawAddress.trim();
  if (trimmed.startsWith("addr")) return trimmed;
  return Address.fromBytes(HexBlob(trimmed)).toBech32();
}

function normalizeFqdn(domain: string, tld: string): string {
  const cleanDomain = domain.trim().toLowerCase();
  const cleanTld = tld.trim().toLowerCase().replace(/^\.+/, "");
  return cleanDomain.endsWith(`.${cleanTld}`)
    ? cleanDomain
    : `${cleanDomain}.${cleanTld}`;
}

async function checkAndReserveDomainInSql(
  fqdn: string,
): Promise<DomainAvailabilityStatus> {
  const now = Date.now();

  await db.query(
    "DELETE FROM registrar WHERE domain = ? AND chain = 1 AND exp < ?",
    [fqdn, now],
  );

  const [rows] = await db.query(
    "SELECT chain, exp FROM registrar WHERE domain = ? ORDER BY chain DESC LIMIT 1",
    [fqdn],
  );

  const existing = (rows as Array<{ chain: number; exp: number }>)[0];

  if (existing) {
    if (Number(existing.chain) === 2) {
      return { state: "registered" };
    }
    if (Number(existing.chain) === 1 && Number(existing.exp) >= now) {
      return { state: "reserved", expiresAt: Number(existing.exp) };
    }
  }

  const exp = now + 60 * 20000;
  await db.query(
    "INSERT INTO registrar (domain, exp, chain) VALUES (?, ?, 1)",
    [fqdn, exp],
  );
  return { state: "available" };
}

async function releaseDomainReservation(fqdn: string): Promise<void> {
  await db.query(
    "DELETE FROM registrar WHERE domain = ? AND chain = 1",
    [fqdn],
  );
}

async function confirmDomainInSql(fqdn: string): Promise<void> {
  const exp = Date.now() + 24 * 3600000;
  await db.query(
    "UPDATE registrar SET exp = ?, chain = 2 WHERE domain = ? AND chain = 1",
    [exp, fqdn],
  );
}

function getLovelace(utxo: UTxO): bigint {
  const asset = utxo.output.amount.find((a) => a.unit === "lovelace");
  return asset ? BigInt(asset.quantity) : 0n;
}

function isPureAdaUtxo(utxo: UTxO): boolean {
  return (
    utxo.output.amount.length > 0 &&
    utxo.output.amount.every((a) => a.unit === "lovelace")
  );
}

function pickCollateralUtxo(utxos: UTxO[]): UTxO | undefined {
  const pureAda = utxos
    .filter((u) => isPureAdaUtxo(u) && getLovelace(u) >= MIN_COLLATERAL_LOVELACE)
    .sort((a, b) => Number(getLovelace(a) - getLovelace(b)));

  if (pureAda.length > 0) return pureAda[0];

  return utxos.find((u) => isPureAdaUtxo(u) && getLovelace(u) > 0n);
}

function parseCborUtxos(cborList: string[]): UTxO[] {
  const parsed: UTxO[] = [];
  for (const hex of cborList) {
    try {
const unspent = (TransactionUnspentOutput as unknown as {
  fromHex: (hex: unknown) => any;
}).fromHex(HexBlob(hex.trim()));
//      const unspent = TransactionUnspentOutput.fromHex(HexBlob(hex.trim()));
      const input = unspent.input();
      const output = unspent.output();
      const address = output.address().toBech32();
      const multiAsset = output.amount().multiasset();
      const amount: Array<{ unit: string; quantity: string }> = [
        {
          unit: "lovelace",
          quantity: output.amount().coin().toString(),
        },
      ];

      if (multiAsset) {
        for (const [policyId, assets] of multiAsset.entries()) {
          for (const [assetName, qty] of assets.entries()) {
            amount.push({
              unit: `${policyId}${assetName}`,
              quantity: qty.toString(),
            });
          }
        }
      }

      parsed.push({
        input: {
          txHash: input.transactionId(),
          outputIndex: Number(input.index()),
        },
        output: {
          address,
          amount,
        },
      });
    } catch {
      // Ignore unparseable CBOR entries
    }
  }
  return parsed;
}

function createBrowserProxyWallet(params: {
  changeAddress: string;
  usedAddresses: string[];
  utxos: UTxO[];
  collateral: UTxO;
}): TxWallet {
  return {
    getChangeAddress: async () => params.changeAddress,
    getUsedAddresses: async () => params.usedAddresses,
    getUtxos: async () => params.utxos,
    getCollateral: async () => [params.collateral],
    signTx: async (tx: string) => tx,
  } as unknown as TxWallet;
}

function mergeWitnessIntoTx(baseTxHex: string, witnessOrSignedHex: string): string {
  const cleanBase = baseTxHex.trim();
  const cleanExtra = witnessOrSignedHex.trim();

  if (!isHexString(cleanBase)) {
    throw new Error("Base transaction is not valid hex.");
  }
  if (!isHexString(cleanExtra)) {
    throw new Error("Witness/signed data is not valid hex.");
  }

  const baseTx = Transaction.fromCbor(HexBlob(cleanBase) as any);
  const baseWs = baseTx.witnessSet();
  const baseCore = baseWs.toCore() as Record<string, unknown>;

  let extraCore: Record<string, unknown>;
  if (cleanExtra.toLowerCase().startsWith("84")) {
    const extraTx = Transaction.fromCbor(HexBlob(cleanExtra) as any);
    extraCore = extraTx.witnessSet().toCore() as Record<string, unknown>;
  } else {
    const extraWs = TransactionWitnessSet.fromCbor(HexBlob(cleanExtra) as any);
    extraCore = extraWs.toCore() as Record<string, unknown>;
  }

  const mergedSignatures = new Map<string, string>();
  if (baseCore.signatures instanceof Map) {
    for (const [k, v] of baseCore.signatures.entries()) {
      mergedSignatures.set(String(k), String(v));
    }
  }
  if (extraCore.signatures instanceof Map) {
    for (const [k, v] of extraCore.signatures.entries()) {
      mergedSignatures.set(String(k), String(v));
    }
  }

  const mergedCore = {
    ...baseCore,
    signatures: mergedSignatures,
  };
  const mergedWs = TransactionWitnessSet.fromCore(mergedCore as any);
  baseTx.setWitnessSet(mergedWs);

  const outHex = String(baseTx.toCbor()).trim();
  if (!isHexString(outHex) || !outHex.toLowerCase().startsWith("84")) {
    throw new Error(
      `Resulting transaction is not valid 84-prefixed CBOR hex (prefix: ${outHex.slice(0, 12)})`,
    );
  }
  return outHex;
}

function extractSigKeysFromTxHex(txHex: string): string[] {
  try {
    const parsedTx = Transaction.fromCbor(HexBlob(txHex.trim()) as any);
    const core = parsedTx.witnessSet().toCore() as Record<string, unknown>;
    return core.signatures instanceof Map
      ? Array.from(core.signatures.keys()).map(String)
      : [];
  } catch (err) {
    console.warn("[debug] extractSigKeysFromTxHex error:", err);
    return [];
  }
}

async function signWithCoSignerFallback(
  built: any,
  coSignerWallet: any,
  txBeforeSign: string,
): Promise<string> {
  if (typeof built.sign === "function") {
    try {
      await built.sign({ signers: [coSignerWallet] });
    } catch (err) {
      console.warn("[sign] built.sign({ signers }) threw, trying fallback:", err);
    }
  }

  let currentTx = typeof built.tx === "string" ? built.tx.trim() : txBeforeSign;
  if (extractSigKeysFromTxHex(currentTx).length > 0) {
    return currentTx;
  }

  if (typeof coSignerWallet.signTx === "function") {
    try {
      const signedByWallet = await coSignerWallet.signTx(txBeforeSign, true);
      if (typeof signedByWallet === "string" && isHexString(signedByWallet.trim())) {
        currentTx = mergeWitnessIntoTx(txBeforeSign, signedByWallet.trim());
        if (extractSigKeysFromTxHex(currentTx).length > 0) {
          return currentTx;
        }
      }
    } catch (err) {
      console.warn("[sign] coSignerWallet.signTx fallback failed:", err);
    }
  }

  if (typeof coSignerWallet.signTxWitnesses === "function") {
    try {
      const witnessHex = await coSignerWallet.signTxWitnesses(txBeforeSign);
      if (typeof witnessHex === "string" && isHexString(witnessHex.trim())) {
        currentTx = mergeWitnessIntoTx(txBeforeSign, witnessHex.trim());
        if (extractSigKeysFromTxHex(currentTx).length > 0) {
          return currentTx;
        }
      }
    } catch (err) {
      console.warn("[sign] coSignerWallet.signTxWitnesses fallback failed:", err);
    }
  }

  return currentTx;
}

function attachUserWitness(partialTxHex: string, userWitnessHex: string): string {
  const cleanPartial = partialTxHex.trim();
  const cleanUser = userWitnessHex.trim();

  if (!isHexString(cleanPartial)) {
    throw new Error("partialTx is not a valid hex string.");
  }
  if (!isHexString(cleanUser)) {
    throw new Error("userWitness is not a valid hex string.");
  }

  if (cleanUser.toLowerCase().startsWith("84")) {
    return cleanUser;
  }

  const tx = Transaction.fromCbor(HexBlob(cleanPartial) as any);
  const userWs = TransactionWitnessSet.fromCbor(HexBlob(cleanUser) as any);
  const currentWs = tx.witnessSet();

  const currentCore = currentWs.toCore() as Record<string, unknown>;
  const userCore = userWs.toCore() as Record<string, unknown>;

  const mergedSignatures = new Map<string, string>();
  if (currentCore.signatures instanceof Map) {
    for (const [k, v] of currentCore.signatures.entries()) {
      mergedSignatures.set(String(k), String(v));
    }
  }
  if (userCore.signatures instanceof Map) {
    for (const [k, v] of userCore.signatures.entries()) {
      mergedSignatures.set(String(k), String(v));
    }
  }

  if (mergedSignatures.size > 0) {
    const mergedCore = {
      ...currentCore,
      signatures: mergedSignatures,
    };
    const mergedWs = TransactionWitnessSet.fromCore(mergedCore as any);
    tx.setWitnessSet(mergedWs);
  }

  const assembledHex = String(tx.toCbor()).trim();
  if (
    !isHexString(assembledHex) ||
    !assembledHex.toLowerCase().startsWith("84")
  ) {
    throw new Error(
      `Assembled transaction is not valid 84-prefixed CBOR hex (prefix: ${assembledHex.slice(0, 12)})`,
    );
  }

  return assembledHex;
}

const server = createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    });
    res.end();
    return;
  }

  try {
    const url = new URL(req.url ?? "/", `http://${req.headers.host}`);

    if (req.method === "POST" && url.pathname === "/api/register/build") {
      const envResult = loadEnv(["../../.env","../.env", ".env.local", ".env"]);
      if (!envResult.ok) {
        return sendJson(res, 500, {
          error: `Missing env vars: ${envResult.missing.join(", ")}`,
        });
      }

      const env = envResult.env;
      const registerConfig = requireRegisterTldConfig(env);
      const body = await readBody(req);

      const {
        domain,
        tld,
        changeAddress: rawChangeAddress,
        usedAddresses: rawUsedAddresses = [],
        utxosCbor = [],
        collateralCbor,
      } = body as {
        domain?: string;
        tld?: string;
        changeAddress?: string;
        usedAddresses?: string[];
        utxosCbor?: string[];
        collateralCbor?: string;
      };

      if (!domain || !tld || !rawChangeAddress) {
        return sendJson(res, 400, {
          error: "Missing parameters: domain, tld, or changeAddress.",
        });
      }

      const fqdn = normalizeFqdn(domain, tld);
      const availability = await checkAndReserveDomainInSql(fqdn);

      if (availability.state === "registered") {
        return sendJson(res, 409, {
          code: "registered",
          fqdn,
          error: `Domain "${fqdn}" is already registered.`,
        });
      }

      if (availability.state === "reserved") {
        return sendJson(res, 409, {
          code: "reserved",
          fqdn,
          expiresAt: availability.expiresAt,
          error: `Domain "${fqdn}" is currently reserved (20-minute hold).`,
        });
      }

      let txCbor: string | undefined;
      let txHash: string | undefined;

      try {
        const changeAddress = normalizeCip30Address(rawChangeAddress);
        const usedAddresses = Array.from(
          new Set([
            changeAddress,
            ...rawUsedAddresses.map(normalizeCip30Address),
          ]),
        );

        const provider = createProvider(env.provider);
        const network = await resolveNetwork(env, provider);

        const utxoLists = await Promise.all(
          usedAddresses.map((addr) => provider.fetchAddressUTxOs(addr)),
        );

        const utxoMap = new Map<string, UTxO>();
        for (const list of utxoLists) {
          for (const u of list) {
            utxoMap.set(`${u.input.txHash}#${u.input.outputIndex}`, u);
          }
        }

        if (utxoMap.size === 0 && utxosCbor.length > 0) {
          for (const u of parseCborUtxos(utxosCbor)) {
            utxoMap.set(`${u.input.txHash}#${u.input.outputIndex}`, u);
          }
        }

        const utxos = Array.from(utxoMap.values());
        if (utxos.length === 0) {
          return sendJson(res, 400, {
            error: `No UTxOs found for addresses (${usedAddresses.join(", ")}).`,
          });
        }

        let collateral = pickCollateralUtxo(utxos);
        if (!collateral && collateralCbor) {
          const parsedCollateral = parseCborUtxos([collateralCbor]);
          if (parsedCollateral.length > 0) {
            collateral = parsedCollateral[0];
          }
        }

        if (!collateral) {
          return sendJson(res, 400, {
            error: "No pure-ADA UTxO available for collateral on this address.",
          });
        }

        const coSignerWallet = await createCoSignerWallet(
          env.networkId,
          provider,
          registerConfig.coSignerMnemonic,
        );
        const requiredSigner = await coSignerWallet.getChangeAddress();

        const browserPayerWallet = createBrowserProxyWallet({
          changeAddress,
          usedAddresses,
          utxos,
          collateral,
        });

        const contract = new RegisterTldContract({
          provider,
          network,
          wallet: browserPayerWallet,
          config: {
            utilityTokenUnit: registerConfig.utilityTokenUnit,
            paymentAddress: registerConfig.paymentAddress,
            requiredSigner,
            ttlMs: registerConfig.ttlMs,
            slotNetwork: registerConfig.slotNetwork,
          },
        });

        const built = await contract.registerDomain(domain, tld, changeAddress);
        const txBeforeSign = String(built.tx ?? "").trim();

        txCbor = await signWithCoSignerFallback(
          built,
          coSignerWallet,
          txBeforeSign,
        );
        txHash = built.txHash;
      } catch (buildErr) {
        await releaseDomainReservation(fqdn).catch(() => {});
        throw buildErr;
      }

      if (!txCbor || typeof txCbor !== "string") {
        await releaseDomainReservation(fqdn).catch(() => {});
        return sendJson(res, 500, {
          error: "Builder produced empty transaction CBOR (built.tx).",
        });
      }

      return sendJson(res, 200, {
        fqdn,
        txHash,
        partialTx: txCbor,
      });
    }

    if (req.method === "POST" && url.pathname === "/api/register/assemble") {
      const body = await readBody(req);
      const { partialTx, userWitness } = body as {
        partialTx?: string;
        userWitness?: string;
      };

      if (!partialTx || !userWitness) {
        return sendJson(res, 400, {
          error: "Missing parameters: partialTx or userWitness.",
        });
      }

      const fullSignedTx = attachUserWitness(partialTx, userWitness);
      return sendJson(res, 200, { fullSignedTx });
    }

    if (req.method === "POST" && url.pathname === "/api/register/confirm") {
      const body = await readBody(req);
      const { domain, tld, fqdn: rawFqdn } = body as {
        domain?: string;
        tld?: string;
        fqdn?: string;
      };

      const fqdn =
        rawFqdn?.trim().toLowerCase() ||
        (domain && tld ? normalizeFqdn(domain, tld) : "");

      if (!fqdn) {
        return sendJson(res, 400, {
          error: "Missing domain/tld or fqdn.",
        });
      }

      await confirmDomainInSql(fqdn);
      return sendJson(res, 200, { status: "Ok(())", fqdn });
    }

    sendJson(res, 404, { error: "Not found" });
  } catch (err) {
    console.error("[server error]", err);
    sendJson(res, 500, {
      error: err instanceof Error ? err.message : String(err),
    });
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Register API listening on http://0.0.0.0:${PORT}`);
});
