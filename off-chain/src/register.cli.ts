import { getBundledValidators, hasBundledBlueprint } from "./contract.js";
import {
  createRegisterTldContractFromEnv,
  loadEnv,
  topupOnDevnet,
} from "./node.js";

function printStatus(): void {
  if (!hasBundledBlueprint()) {
    console.log("No blueprint bundled.");
    console.log(
      "Build the on-chain component first:  just -f ../on-chain/Justfile build",
    );
    return;
  }

  const validators = getBundledValidators();
  console.log("Bundled on-chain blueprint:");
  console.log(
    `  register.registertld.mint: ${validators.registerTldMint.length} hex chars`,
  );
  console.log(
    `  delegate.delegatens.mint:  ${validators.delegateNsMint.length} hex chars`,
  );
  console.log(
    `  delegate.delegatens.spend: ${validators.delegateNsSpend.length} hex chars`,
  );
  console.log("");

  const env = loadEnv();
  if (env.ok) {
    console.log("Environment ready.");
    console.log("Run a transaction:");
    console.log("  npx tsx src/register.cli.ts register <domain.tld>");
    console.log("  npx tsx src/register.cli.ts register <domain> <tld>");
  } else {
    console.log("To submit transactions, set the following (see .env.example):");
    for (const key of env.missing) console.log(`  - ${key}`);
  }
}

function requireEnv() {
  if (!hasBundledBlueprint()) {
    throw new Error(
      "No blueprint bundled. Build on-chain first: " +
        "just -f ../on-chain/Justfile build",
    );
  }
  const env = loadEnv();
  if (!env.ok) {
    throw new Error(
      `Missing required configuration: ${env.missing.join(", ")}. ` +
        "See .env.example.",
    );
  }
  return env.env;
}

function parseDomainAndTld(args: string[]): { domain: string; tld: string } {
  if (args.length >= 2) {
    const domain = args[0]!.trim();
    const rawTld = args[1]!.trim();
    const tld = rawTld.startsWith(".") ? rawTld : `.${rawTld}`;
    if (!domain || tld === ".") {
      throw new Error("Invalid domain or TLD.");
    }
    return { domain, tld };
  }

  const fqdn = args[0]!.trim();
  const dotIndex = fqdn.indexOf(".");
  if (dotIndex <= 0 || dotIndex === fqdn.length - 1) {
    throw new Error(
      `Invalid domain "${fqdn}". Pass "<domain.tld>" (e.g. "pepe.d0.to") or "<domain> <tld>".`,
    );
  }

  return {
    domain: fqdn.slice(0, dotIndex),
    tld: fqdn.slice(dotIndex),
  };
}

async function register(args: string[]): Promise<void> {
  const env = requireEnv();
  const { domain, tld } = parseDomainAndTld(args);

  const { contract, wallet, coSignerWallet, provider } =
    await createRegisterTldContractFromEnv({ env });

  const address = await wallet.getChangeAddress();
  const topped = await topupOnDevnet(provider, address, "10000");
  if (topped) {
    console.log(`Funded ${address.slice(0, 20)}… from the devnet faucet.`);
  }

  const built = await contract.registerDomain(domain, tld, address);

  try {
    console.log("=== BEFORE SIGN (toJSON) ===");
    console.log(JSON.stringify(built.toJSON(), null, 2));
    console.log("=== BEFORE SIGN (partialTx) ===");
    console.log(built.partialTx);
  } catch (e) {
    console.log("Error reading before sign:", e);
  }

  await built.sign({ signers: [wallet, coSignerWallet] });

  try {
    console.log("=== AFTER SIGN (toJSON) ===");
    console.log(JSON.stringify(built.toJSON(), null, 2));
    console.log("=== AFTER SIGN (signedTx) ===");
    console.log(built.signedTx);
  } catch (e) {
    console.log("Error reading after sign:", e);
  }

  await built.submit();

  console.log(`Domain "${domain}${tld}" registered.`);
  console.log(`  tx: ${built.txHash}`);
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);

  switch (command) {
    case undefined:
    case "status":
      printStatus();
      break;
    case "register":
      if (args.length < 1) {
        throw new Error(
          "usage: register <domain.tld> | register <domain> <tld>",
        );
      }
      await register(args);
      break;
    default:
      throw new Error(`Unknown command "${command}". Use: status | register`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
