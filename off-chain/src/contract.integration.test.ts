import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { MeshWallet, stringToHex, YaciProvider } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import {
  DelegateNsContract,
  hasBundledBlueprint,
  RegisterTldContract,
} from "./contract.js";
import { resolveNetwork } from "./node.js";

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();
const requireDevnet = (process.env.CARDANO_INIT_REQUIRE_DEVNET ?? "").trim() !== "";

if (requireDevnet && indexerUrl !== "" && !hasBundledBlueprint()) {
  describe("Domain TLD round-trip on a Yaci devnet", () => {
    it("must run under CARDANO_INIT_REQUIRE_DEVNET (devnet is live)", () => {
      throw new Error(
        "Devnet is live but no bundled blueprint — build the on-chain component first.",
      );
    });
  });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function poll<T>(
  fn: () => Promise<T>,
  ok: (v: T) => boolean,
  tries = 60,
  ms = 1000,
): Promise<T> {
  let last!: T;
  for (let i = 0; i < tries; i++) {
    last = await fn();
    if (ok(last)) return last;
    await wait(ms);
  }
  throw new Error("timed out waiting for the devnet to reach the expected state");
}

async function confirmed(
  provider: YaciProvider,
  txHash: string,
  tries = 60,
  ms = 1000,
): Promise<void> {
  for (let i = 0; i < tries; i++) {
    try {
      const utxos = await provider.fetchUTxOs(txHash);
      if (utxos.length > 0) return;
    } catch {
      // not indexed yet — keep waiting
    }
    await wait(ms);
  }
  throw new Error(`tx ${txHash} was not confirmed on the devnet in time`);
}

(canRun ? describe : describe.skip)(
  "Domain TLD & DelegateNS on a Yaci devnet",
  () => {
    it("funds a wallet and derives TLD + DelegateNS scripts against devnet", async () => {
      const provider = new YaciProvider(indexerUrl, adminUrl);

      const brewed = MeshWallet.brew();
      const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
      const wallet = new MeshWallet({
        networkId: 0,
        fetcher: provider,
        submitter: provider,
        key: { type: "mnemonic", words },
      });
      await wallet.init();
      const address = await wallet.getChangeAddress();

      await provider.addressTopup(address, "10");
      await provider.addressTopup(address, "10000");
      await poll(
        () => provider.fetchAddressUTxOs(address),
        (utxos) => utxos.length >= 2,
      );

      const network = await resolveNetwork(
        {
          network: "preview",
          networkId: 0,
          provider: { kind: "yaci", url: indexerUrl, adminUrl },
          mnemonic: words,
        },
        provider,
      );

      const utilityTokenUnit =
        (process.env.UTILITY_TOKEN_UNIT ?? "").trim() ||
        "03c99508b65505f6b3fb61cafe9f7002e6708192b7380f377ab803a7445a";
      const paymentAddress =
        (process.env.PAYMENT_ADDRESS ?? "").trim() || address;
      const requiredSigner =
        (process.env.REQUIRED_SIGNER ?? "").trim() || address;

      const registerContract = new RegisterTldContract({
        provider,
        network,
        wallet,
        config: {
          utilityTokenUnit,
          paymentAddress,
          requiredSigner,
        },
      });

      const tld = ".d0.to";
      const domain = "pepe";
      const fqdn = `${domain}${tld}`;
      const tldScripts = registerContract.getScripts(tld);

      expect(tldScripts.policyId).toMatch(/^[0-9a-f]{56}$/);

      const delegateContract = new DelegateNsContract({
        provider,
        network,
        wallet,
      });
      const nsScripts = delegateContract.getScripts(tldScripts.policyId);
      expect(nsScripts.policyId).toMatch(/^[0-9a-f]{56}$/);
      expect(nsScripts.spendAddress.startsWith("addr_test")).toBe(true);

      // Si tu wallet en la devnet ya tiene saldo de `utilityTokenUnit` y
      // `requiredSigner` corresponde a una wallet firmante disponible, puedes
      // descomentar y completar el envío real:
      //
      // const built = await registerContract.registerDomain(domain, tld);
      // await built.sign({ signers: [wallet, coSignerWallet] });
      // await built.submit();
      // await confirmed(provider, built.txHash);
      // const expectedUnit = tldScripts.policyId + stringToHex(fqdn);
      // const utxos = await provider.fetchAddressUTxOs(address, expectedUnit);
      // expect(utxos.length).toBeGreaterThan(0);
      void fqdn;
      void stringToHex;
    }, 180_000);
  },
);
