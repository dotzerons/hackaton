import { createServer, IncomingMessage, ServerResponse } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Asset, UTxO } from "@meshsdk/core";
import {
  Address,
  HexBlob,
  Transaction,
  TransactionUnspentOutput,
  TransactionWitnessSet,
} from "@meshsdk/core-cst";

import { bundledBlueprint } from "./blueprint.generated.js";
import {
  createProvider,
  loadEnv,
  resolveNetwork,
} from "./node.js";

function loadDotEnvLocal(): void {
  const candidates = [
    resolve(process.cwd(), "../.env.local"),
    resolve(process.cwd(), ".env.local"),
    resolve(process.cwd(), "../.env"),
    resolve(process.cwd(), ".env"),
  ];

  for (const filePath of candidates) {
    if (!existsSync(filePath)) continue;
    const content = readFileSync(filePath, "utf8");
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eqIdx = line.indexOf("=");
      if (eqIdx === -1) continue;
      const key = line.slice(0, eqIdx).trim();
      let val = line.slice(eqIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (!(key in process.env)) {
        process.env[key] = val;
      }
    }
    break;
  }
}

loadDotEnvLocal();

const PORT = Number(process.env.DNS_API_PORT ?? process.env.API_PORTNS ?? 3002);
const MIN_COLLATERAL_LOVELACE = 5_000_000n;
const KUPO_URL = process.env.KUPO_URL ?? "http://23.152.40.109:1442";

function requireEnvVar(name: string): string {
  const val = process.env[name]?.trim();
  if (!val) {
    throw new Error(`Missing required environment variable in ../.env.local: ${name}`);
  }
  return val;
}

const UTILITY_TOKEN_UNIT = requireEnvVar("UTILITY_TOKEN_UNIT");
const PAYMENT_ADDRESS = requireEnvVar("PAYMENT_ADDRESS");
const UTILITY_FEE_AMOUNT = "5";

type DelegationMode = "ns" | "self";

interface DnsDelegatePayload {
  mode: DelegationMode;
  domain: string;
  tld: string;
  ns1?: string;
  ns2?: string;
  ipv4Primary?: string;
  ipv4Secondary?: string;
  ipv6Primary?: string;
  ipv6Secondary?: string;
  changeAddress: string;
  usedAddresses?: string[];
  utxosCbor?: string[];
  collateralCbor?: string;
}

type KupoUtxo = {
  transaction_id: string;
  output_index: number;
  value: Asset[];
};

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

function toHexUtf8(value: string): string {
  return Buffer.from(value, "utf8").toString("hex");
}

function getBlueprintCompiledCodes(): {
  delegatorCompiledCode: string;
  registerCompiledCode: string;
} {
  if (!bundledBlueprint?.validators?.length) {
    throw new Error("bundledBlueprint in blueprint.generated.ts is empty or null.");
  }

  const delegateValidator = bundledBlueprint.validators.find(
    (v) =>
      v.title === "delegate.delegatens.mint" ||
      v.title === "delegate.delegatens.spend",
  );
  const registerValidator = bundledBlueprint.validators.find(
    (v) => v.title === "register.registertld.mint",
  );

  if (!delegateValidator?.compiledCode) {
    throw new Error('Validator "delegate.delegatens" not found in bundledBlueprint.');
  }
  if (!registerValidator?.compiledCode) {
    throw new Error('Validator "register.registertld.mint" not found in bundledBlueprint.');
  }

  return {
    delegatorCompiledCode: delegateValidator.compiledCode,
    registerCompiledCode: registerValidator.compiledCode,
  };
}

function parseIpv4ToHex(ip: string): string {
  const parts = ip.trim().split(".");
  if (parts.length !== 4) {
    throw new Error(`Invalid IPv4 address: "${ip}"`);
  }
  const hexParts = parts.map((part) => {
    if (!/^\d{1,3}$/.test(part)) {
      throw new Error(`Invalid IPv4 octet: "${part}"`);
    }
    const num = Number(part);
    if (num < 0 || num > 255) {
      throw new Error(`IPv4 octet out of range (0-255): "${part}"`);
    }
    return num.toString(16).padStart(2, "0");
  });
  return hexParts.join("");
}

function parseIpv6ToHex(ip: string): string {
  const clean = ip.trim().toLowerCase();
  if (!clean) {
    throw new Error("Empty IPv6 address.");
  }

  const parts = clean.split("::");
  if (parts.length > 2) {
    throw new Error(`Invalid IPv6 address (multiple '::'): "${ip}"`);
  }

  let fullGroups: string[];
  if (parts.length === 2) {
    const left = parts[0] ? parts[0].split(":") : [];
    const right = parts[1] ? parts[1].split(":") : [];
    const missing = 8 - (left.length + right.length);
    if (missing < 0) {
      throw new Error(`Invalid IPv6 group count: "${ip}"`);
    }
    fullGroups = [...left, ...Array(missing).fill("0"), ...right];
  } else {
    fullGroups = clean.split(":");
  }

  if (fullGroups.length !== 8) {
    throw new Error(`IPv6 must expand to 8 groups: "${ip}"`);
  }

  const normalized = fullGroups.map((group) => {
    if (!/^[0-9a-f]{1,4}$/.test(group)) {
      throw new Error(`Invalid IPv6 hextet: "${group}"`);
    }
    return group.padStart(4, "0");
  });

  return normalized.join("");
}

function validateHostname(hostname: string, label: string): string {
  const clean = hostname.trim().toLowerCase().replace(/\.+$/, "");
  if (!clean || clean.includes(" ")) {
    throw new Error(`Invalid ${label}: "${hostname}"`);
  }
  const labels = clean.split(".");
  for (const part of labels) {
    if (part.length === 0 || part.length > 63) {
      throw new Error(`Invalid label length in ${label}: "${part}"`);
    }
    if (!/^[a-z0-9-]+$/.test(part) || part.startsWith("-") || part.endsWith("-")) {
      throw new Error(`Invalid characters or hyphen placement in ${label}: "${part}"`);
    }
  }
  return clean;
}

function buildDatumHex(payload: DnsDelegatePayload): string {
  if (payload.mode === "ns") {
    const ns1 = validateHostname(payload.ns1 ?? "", "NS1");
    const ns2 = validateHostname(payload.ns2 ?? "", "NS2");
    const combined = `${ns1} ${ns2}`;
    const hex = toHexUtf8(combined);
    const byteLen = hex.length / 2;
    if (byteLen >= 509) {
      throw new Error(`NS datum exceeds max allowed length (< 509 bytes), got ${byteLen}.`);
    }
    return hex;
  }

  if (payload.mode === "self") {
    const v4_1 = parseIpv4ToHex(payload.ipv4Primary ?? "");
    const v4_2 = parseIpv4ToHex(payload.ipv4Secondary ?? "");

    const hasV6_1 = Boolean(payload.ipv6Primary?.trim());
    const hasV6_2 = Boolean(payload.ipv6Secondary?.trim());

    if (hasV6_1 !== hasV6_2) {
      throw new Error("Provide both primary and secondary IPv6 addresses, or leave both empty.");
    }

    if (!hasV6_1 && !hasV6_2) {
      const datumHex = `00${v4_1}${v4_2}`;
      if (datumHex.length / 2 !== 9) {
        throw new Error(`Expected 9-byte self-delegation datum, got ${datumHex.length / 2}`);
      }
      return datumHex;
    }

    const v6_1 = parseIpv6ToHex(payload.ipv6Primary!);
    const v6_2 = parseIpv6ToHex(payload.ipv6Secondary!);
    const datumHex = `00${v4_1}${v4_2}${v6_1}${v6_2}`;
    if (datumHex.length / 2 !== 41) {
      throw new Error(`Expected 41-byte self-delegation datum, got ${datumHex.length / 2}`);
    }
    return datumHex;
  }

  throw new Error(`Unsupported delegation mode: ${String((payload as any).mode)}`);
}

function normalizeCip30Address(rawAddress: string): string {
  const trimmed = rawAddress.trim();
  if (trimmed.startsWith("addr")) return trimmed;
  return Address.fromBytes(HexBlob(trimmed)).toBech32();
}

function normalizeFqdn(domain: string, tld: string): string {
  const cleanDomain = domain.trim().toLowerCase().replace(/\.+$/, "");
  const cleanTld = tld.trim().toLowerCase();
  const normalizedTld = cleanTld.startsWith(".") ? cleanTld : `.${cleanTld}`;
  return cleanDomain.endsWith(normalizedTld)
    ? cleanDomain
    : `${cleanDomain}${normalizedTld}`;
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
        { unit: "lovelace", quantity: output.amount().coin().toString() },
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
        output: { address, amount },
      });
    } catch {
      // Ignore unparseable CBOR entries
    }
  }
  return parsed;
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
    tx.setWitnessSet(
      TransactionWitnessSet.fromCore({
        ...currentCore,
        signatures: mergedSignatures,
      } as any),
    );
  }

  const assembledHex = String(tx.toCbor()).trim();
  if (!isHexString(assembledHex) || !assembledHex.toLowerCase().startsWith("84")) {
    throw new Error("Assembled transaction is not valid 84-prefixed CBOR hex.");
  }
  return assembledHex;
}

async function deriveDelegationContext(params: {
  tld: string;
  network: any;
}): Promise<{
  domainPolicyId: string;
  scriptCodeNS: string;
  policyIdNS: string;
  scriptaddr: string;
}> {
  const {
    applyParamsToScript,
    resolveScriptHash,
    serializePlutusScript,
    builtinByteString,
  } = await import("@meshsdk/core");

  const { delegatorCompiledCode, registerCompiledCode } = getBlueprintCompiledCodes();

  const domainScriptCode = applyParamsToScript(
    registerCompiledCode,
    [builtinByteString(toHexUtf8(params.tld))],
    "JSON",
  );
  const domainPolicyId = resolveScriptHash(domainScriptCode, "V3");

  const scriptCodeNS = applyParamsToScript(
    delegatorCompiledCode,
    [builtinByteString(domainPolicyId)],
    "JSON",
  );
  const policyIdNS = resolveScriptHash(scriptCodeNS, "V3");

  const networkId =
    params.network === "mainnet" || params.network === 1 ? 1 : 0;

  const scriptaddr = serializePlutusScript(
    { code: scriptCodeNS, version: "V3" },
    undefined,
    networkId,
  ).address;

  return { domainPolicyId, scriptCodeNS, policyIdNS, scriptaddr };
}

async function findExistingDelegationNft(params: {
  provider: any;
  scriptaddr: string;
  policyIdNS: string;
  tokenNameHex: string;
}): Promise<
  | { source: "provider"; utxo: UTxO }
  | { source: "kupo"; kupoUtxo: KupoUtxo }
  | null
> {
  const { provider, scriptaddr, policyIdNS, tokenNameHex } = params;
  const nftUnit = `${policyIdNS}${tokenNameHex}`;

  try {
    const scriptUtxos: UTxO[] = await provider.fetchAddressUTxOs(scriptaddr);
    const match = scriptUtxos.find((u) =>
      u.output.amount.some((a) => a.unit === nftUnit && BigInt(a.quantity) >= 1n),
    );
    if (match) {
      return { source: "provider", utxo: match };
    }
  } catch {
    // Fallback to Kupo
  }

  try {
    const res = await fetch(`${KUPO_URL}/matches/${policyIdNS}.${tokenNameHex}`);
    if (res.ok) {
const kupoList = (await res.json()) as KupoUtxo[];
//      const kupoList: KupoUtxo[] = await res.json();
      if (Array.isArray(kupoList) && kupoList.length > 0) {
        return { source: "kupo", kupoUtxo: kupoList[0] };
      }
    }
  } catch {
    // Ignore Kupo error if unreachable
  }

  return null;
}

async function buildDelegationTx(params: {
  provider: any;
  network: any;
  payload: DnsDelegatePayload;
}): Promise<{
  partialTx: string;
  mode: "update" | "mint";
  delegationMode: DelegationMode;
  scriptaddr: string;
  domainPolicyId: string;
  policyIdNS: string;
  datumHex: string;
}> {
  const { provider, network, payload } = params;
  const { MeshTxBuilder } = await import("@meshsdk/core");

  const fqdn = normalizeFqdn(payload.domain, payload.tld);
  const tokenNameHex = toHexUtf8(fqdn);
  const datumHex = buildDatumHex(payload);

  const changeAddress = normalizeCip30Address(payload.changeAddress);
  const usedAddresses = Array.from(
    new Set([
      changeAddress,
      ...(payload.usedAddresses ?? []).map(normalizeCip30Address),
    ]),
  );

  const { domainPolicyId, scriptCodeNS, policyIdNS, scriptaddr } =
    await deriveDelegationContext({
      tld: payload.tld,
      network,
    });

  const nftUnit = `${policyIdNS}${tokenNameHex}`;
  const domainNftUnit = `${domainPolicyId}${tokenNameHex}`;

  const userUtxoLists = await Promise.all(
    usedAddresses.map((addr) => provider.fetchAddressUTxOs(addr)),
  );
  const userUtxoMap = new Map<string, UTxO>();
  for (const list of userUtxoLists) {
    for (const u of list) {
      userUtxoMap.set(`${u.input.txHash}#${u.input.outputIndex}`, u);
    }
  }
  if (userUtxoMap.size === 0 && payload.utxosCbor?.length) {
    for (const u of parseCborUtxos(payload.utxosCbor)) {
      userUtxoMap.set(`${u.input.txHash}#${u.input.outputIndex}`, u);
    }
  }

  const utxos = Array.from(userUtxoMap.values());
  if (utxos.length === 0) {
    throw new Error(`No UTxOs found for addresses (${usedAddresses.join(", ")}).`);
  }

  let collateral = pickCollateralUtxo(utxos);
  if (!collateral && payload.collateralCbor) {
    collateral = parseCborUtxos([payload.collateralCbor])[0];
  }
  if (!collateral) {
    throw new Error("No pure-ADA UTxO available for collateral.");
  }

  const domainOwnerUtxo = utxos.find((u) =>
    u.output.amount.some((a) => a.unit === domainNftUnit && BigInt(a.quantity) >= 1n),
  );
  if (!domainOwnerUtxo) {
    throw new Error(
      `Domain NFT (${domainNftUnit}) for "${fqdn}" not found in connected wallet UTxOs.`,
    );
  }

  const existingNft = await findExistingDelegationNft({
    provider,
    scriptaddr,
    policyIdNS,
    tokenNameHex,
  });

  const remainingUtxos = utxos.filter(
    (u) =>
      !(
        u.input.txHash === domainOwnerUtxo.input.txHash &&
        u.input.outputIndex === domainOwnerUtxo.input.outputIndex
      ),
  );

  const txBuilder = new MeshTxBuilder({
    fetcher: provider,
    verbose: false,
  });

  txBuilder.txIn(
    domainOwnerUtxo.input.txHash,
    domainOwnerUtxo.input.outputIndex,
    domainOwnerUtxo.output.amount,
    domainOwnerUtxo.output.address,
  );

  let mode: "update" | "mint";

  if (existingNft) {
    mode = "update";
    if (existingNft.source === "provider") {
      txBuilder
        .spendingPlutusScriptV3()
        .txIn(
          existingNft.utxo.input.txHash,
          existingNft.utxo.input.outputIndex,
          existingNft.utxo.output.amount,
          existingNft.utxo.output.address,
        )
        .spendingReferenceTxInInlineDatumPresent()
        .spendingReferenceTxInRedeemerValue("")
        .txInScript(scriptCodeNS)
        .metadataValue(777, "");
    } else {
      txBuilder
        .spendingPlutusScriptV3()
        .txIn(
          existingNft.kupoUtxo.transaction_id,
          existingNft.kupoUtxo.output_index,
          existingNft.kupoUtxo.value,
          scriptaddr,
        )
        .spendingReferenceTxInInlineDatumPresent()
        .spendingReferenceTxInRedeemerValue("")
        .txInScript(scriptCodeNS)
        .metadataValue(777, "");
    }
  } else {
    mode = "mint";
    txBuilder
      .mintPlutusScript("V3")
      .mint("1", policyIdNS, tokenNameHex)
      .mintingScript(scriptCodeNS)
      .metadataValue(777, "")
      .mintRedeemerValue("");
  }

  txBuilder
    .txOut(scriptaddr, [
      {
        unit: nftUnit,
        quantity: "1",
      },
    ])
    .txOutInlineDatumValue(datumHex)
    .txOut(PAYMENT_ADDRESS, [
      {
        unit: UTILITY_TOKEN_UNIT,
        quantity: UTILITY_FEE_AMOUNT,
      },
    ])
    .txOut(changeAddress, [
      {
        unit: domainNftUnit,
        quantity: "1",
      },
    ])
    .changeAddress(changeAddress)
    .txInCollateral(
      collateral.input.txHash,
      collateral.input.outputIndex,
      collateral.output.amount,
      collateral.output.address,
    )
    .selectUtxosFrom(remainingUtxos);

  const unsignedTx = await txBuilder.complete();

  return {
    partialTx: unsignedTx,
    mode,
    delegationMode: payload.mode,
    scriptaddr,
    domainPolicyId,
    policyIdNS,
    datumHex,
  };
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

    if (req.method === "POST" && url.pathname === "/api/dns/build") {
      const envResult = loadEnv(["../.env.local", ".env.local", "../.env", ".env"]);
      if (!envResult.ok) {
        return sendJson(res, 500, {
          error: `Missing env vars: ${envResult.missing.join(", ")}`,
        });
      }

      const body = (await readBody(req)) as Partial<DnsDelegatePayload>;
      if (!body.domain?.trim() || !body.tld?.trim() || !body.changeAddress?.trim()) {
        return sendJson(res, 400, {
          error: "Missing parameters: domain, tld, or changeAddress.",
        });
      }

      const mode: DelegationMode = body.mode === "self" ? "self" : "ns";
      const env = envResult.env;
      const provider = createProvider(env.provider);
      const network = await resolveNetwork(env, provider);

      const built = await buildDelegationTx({
        provider,
        network,
        payload: {
          mode,
          domain: body.domain,
          tld: body.tld,
          ns1: body.ns1,
          ns2: body.ns2,
          ipv4Primary: body.ipv4Primary,
          ipv4Secondary: body.ipv4Secondary,
          ipv6Primary: body.ipv6Primary,
          ipv6Secondary: body.ipv6Secondary,
          changeAddress: body.changeAddress,
          usedAddresses: body.usedAddresses,
          utxosCbor: body.utxosCbor,
          collateralCbor: body.collateralCbor,
        },
      });

      return sendJson(res, 200, {
        fqdn: normalizeFqdn(body.domain, body.tld),
        mode: built.mode,
        delegationMode: built.delegationMode,
        scriptaddr: built.scriptaddr,
        domainPolicyId: built.domainPolicyId,
        policyIdNS: built.policyIdNS,
        datumHex: built.datumHex,
        partialTx: built.partialTx,
      });
    }

    if (req.method === "POST" && url.pathname === "/api/dns/assemble") {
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

    sendJson(res, 404, { error: "Not found" });
  } catch (err) {
    console.error("[serverns error]", err);
    sendJson(res, 500, {
      error: err instanceof Error ? err.message : String(err),
    });
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Delegation & DNS API listening on http://0.0.0.0:${PORT}`);
});
