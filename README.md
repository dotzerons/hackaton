# DotZero — Decentralized DNS on Cardano (Preprod)

`DotZero` is a decentralized DNS platform built on the Cardano **Preprod** testnet. It resolves domain records and delegations for decentralized domains while supporting domain registration (`mint`) and record updates (`update`) with low-latency local resolution and external provider fallback.

---

## Architecture Overview

The project is organized into four components:

1. **On-Chain (Aiken):** Two Aiken smart contract validators governing domain registration/minting and DNS record/delegation state transitions on Preprod.
2. **Off-Chain (TypeScript / MeshJS Backend):** Backend TypeScript tooling including the utility token deployment script, domain registration logic, and standalone domain registration tests.
3. **Web Frontend (TypeScript):** Browser client running against Preprod (hosted at `http://23.152.40.109:5173/`).
4. **DNS & Backend Server (PHP + BIND9):** PHP backend services that resolve DNS zones directly from the Cardano blockchain, and synchronize zones via `php /root/hackaton/dnsserver/zones.php`.

It Accepta an external Preprod provider key (such as Blockfrost, Koios, or Demeter-backed endpoints) and configured via `.env.example`.

---

## Prerequisites

Before running tests, builds, or services on **Preprod**, ensure the following are ready:

* **System Services:** `mysql-server` (MySQL) and `bind9` installed, running, and configured for your DNS zone workflow.
* **Tooling:** Aiken (`aiken`), Cardano-Init, Node.js / npm / `just` (for `just test`, `just build`, and `just frontend`), and PHP with MySQL/HTTP extensions.
* **Provider Keys & Endpoints:** A valid Cardano Preprod provider API key/URL (such as Blockfrost, Koios, or Demeter—which provides free-tier access to Blockfrost and Kupo endpoints configurable in `.env`).
* **Funding & Wallet:** A Preprod wallet with test ADA for transaction fees and collateral.

---

## Setup & Deployment Flow (Preprod)

Follow these steps in order before starting the application:

1. **Configure Environment Variables:**
   Copy `.env.example` to `.env` (and configure any component-specific `.env` files) with your Preprod provider credentials (Blockfrost, Koios, or Demeter), wallet settings, and MySQL credentials:
   ```bash
   cp .env.example .env

2. **Deploy and get policy ID:**
   Configure your nmenomics and deploy utility token:
   ```bash
   just deploy

   Grab policyID and update validators, then run:
   ```bash
   just build

   Register domains, set DNS zones and grab policyID for each zone, update zones.php

3. **Configure PHP Zone update cron:**
   Run crontab -e  and configure cronjob:
   ```bash
   0 0 * * * php -q /root/hackaton/dnsserver/zones.php

4. **Configure PHP Zone update cron:**
   Run crontab -e  and configure cronjob:
   ```bash
   0 0 * * * php -q /root/hackaton/dnsserver/zones.php

## Supported TLDs

| TLD | Mode | TLD Policy ID | Nameserver Object Policy ID |
| :--- | :--- | :--- | :--- |
| `d0.to` | On/Off Chain | `d4f30cb059901b0166b04d993f93e7138cc70b5790407960536f8c69` | `342e44193b390ae940bc46cdfd610af666b34261a2a9f3fa07edd95f` |
| `ezz.to` | On/Off Chain | `7c16be9a1876082046c686542a54b68771ef11e0ccaceb1aceaf853d` | `2d1633f766cff303632dcf4b35e40a23cf634ef1693e16041d44da9e` |
| `ada.lat` | On/Off Chain | `7b0632b5bb304541506ca80edde0f260b30fae37c5e384b98ef86f82` | `d2efcb5918b8cf08d2b466044bc4f1c0080c8c94b127ea7c458d3cf6` |
| `crypto` | On Chain Only | `0d61679c7004fc706391e4d5902620652689988fa1074dd63fb9d6cb` | `92b4148be74825a3cbef0bb1dd33fb870a793907546d01ac28e25ce4` |

## Utility Token

* **Asset / Unit:** `03c99508b65505f6b3fb61cafe9f7002e6708192b7380f377ab803a7445a`
* **Name:** `DZ`

## Quick Policy ID Reference

### TLD Policies
* **`d0.to`:** `d4f30cb059901b0166b04d993f93e7138cc70b5790407960536f8c69`
* **`ezz.to`:** `7c16be9a1876082046c686542a54b68771ef11e0ccaceb1aceaf853d`
* **`ada.lat`:** `7b0632b5bb304541506ca80edde0f260b30fae37c5e384b98ef86f82`
* **`crypto`:** `0d61679c7004fc706391e4d5902620652689988fa1074dd63fb9d6cb`

### Nameserver Object Policies
* **`d0.to`:** `342e44193b390ae940bc46cdfd610af666b34261a2a9f3fa07edd95f`
* **`ezz.to`:** `2d1633f766cff303632dcf4b35e40a23cf634ef1693e16041d44da9e`
* **`ada.lat`:** `d2efcb5918b8cf08d2b466044bc4f1c0080c8c94b127ea7c458d3cf6`
* **`crypto`:** `92b4148be74825a3cbef0bb1dd33fb870a793907546d01ac28e25ce4`
