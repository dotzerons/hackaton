import { stringToHex } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import {
  DelegateNsContract,
  getBundledValidators,
  hasBundledBlueprint,
  RegisterTldContract,
} from "./contract.js";

const bundled = hasBundledBlueprint();

describe("Domain TLD & DelegateNS off-chain", () => {
  it.runIf(bundled)("bundles validators from the blueprint", () => {
    const validators = getBundledValidators();
    expect(validators.registerTldMint.length).toBeGreaterThan(0);
    expect(validators.delegateNsMint.length).toBeGreaterThan(0);
    expect(validators.delegateNsSpend.length).toBeGreaterThan(0);
  });

  it.runIf(bundled)(
    "derives TLD policyId and DelegateNS policyId + spendAddress offline",
    () => {
      const registerContract = new RegisterTldContract({
        provider: undefined as never,
        wallet: undefined as never,
        network: "preview",
        config: {
          utilityTokenUnit:
            "03c99508b65505f6b3fb61cafe9f7002e6708192b7380f377ab803a7445a",
          paymentAddress:
            "addr_test1qqs3x03gl8uak59tjyfxl3qk83u322z35pqlqgv493fa5dt8y0pjhhc3hqj9cza9jw3cnd0nrxeuaul52hk95m94auhs2h5uku",
          requiredSigner:
            "addr_test1qq5jkhvvl87kkpuxex97wy9f3h3z6q28a02tlq309nyr9caztw6yydltxhcyt287yw27ddc7kh9jhm3tvsgpq9fnan2q8enxmm",
        },
      });

      const tld = ".d0.to";
      const domain = "pepe";
      const fqdn = `${domain}${tld}`;
      const tldScripts = registerContract.getScripts(tld);

      expect(tldScripts.policyId).toMatch(/^[0-9a-f]{56}$/);
      expect(tldScripts.scriptCode.length).toBeGreaterThan(0);

      const expectedDomainUnit = tldScripts.policyId + stringToHex(fqdn);
      expect(expectedDomainUnit).toBe(
        tldScripts.policyId + "706570652e64302e746f",
      );

      const delegateContract = new DelegateNsContract({
        provider: undefined as never,
        wallet: undefined as never,
        network: "preview",
      });

      const nsScripts = delegateContract.getScripts(tldScripts.policyId);

      expect(nsScripts.policyId).toMatch(/^[0-9a-f]{56}$/);
      expect(nsScripts.spendAddress.startsWith("addr_test")).toBe(true);
    },
  );
});
