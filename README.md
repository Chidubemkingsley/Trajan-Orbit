# Trajan-Orbit

Trajan-Orbit is a Stellar-only pay-per-call seller and agent demo. The supported network is **Stellar Testnet** and the payment rail is the official Stellar MPP **Charge** flow using the testnet USDC Soroban Asset Contract (SAC). Mainnet is intentionally disabled.

## Independent pages

- `/` — product landing page; no setup form or agent execution controls.
- `/setup` — Varial wallet connection, seller profile, API-key creation and rotation.
- `/demo` — embedded one-click agent payment and live seller-console view.
- `/orbit` — seller console with Get paid, Cash out, and Verify steps.

## Wallet model

- Seller setup uses a Stellar Testnet Varial browser wallet. The seller address comes from Varial, and cash-out/trustline operations remain non-custodial.
- MPP does not require a passkey. The official Charge flow accepts a signer controlled by a Stellar wallet/account; passkey smart accounts are a possible follow-on integration.
- The embedded agent demo is deterministic and uses the server's local testnet buyer secret from `.env`. It does not expose that secret to the browser. It is the default judge/demo path; Varial buyer signing can be added as a later browser-wallet path.
- Seller setup supports a passkey-backed Stellar smart account (C-address) or a classic Varial browser wallet (G-address). Passkey setup uses Smart Account Kit and a server-side Testnet relayer proxy.

## Seller journey

1. **Set up:** configure the seller server, open the landing page, connect the seller's Varial Stellar Testnet wallet, enter a seller name and price, and create an Orbit profile. Orbit creates a random `orbit_…` API key. The full key is shown once; only its SHA-256 hash is stored in SQLite. Use **Rotate key** to revoke it and issue a replacement.
2. **Get paid:** use the embedded **Run live demo** button or `npm run buyer`. The client handles the MPP `402 Payment Required` challenge, signs a Soroban SAC transfer, and retries the paid API request. Successful charges are recorded in the console.
3. **Cash out:** in the console, connect Varial and use **Add USDC trustline** if the seller does not already hold the Testnet USDC trustline. Then enter a destination and amount, review/approve the classic USDC `payment`, and optionally add a Stellar text memo. The browser preflights both accounts and trustlines and asks Varial to sign. Trajan-Orbit never receives the seller secret key. Stellar would return `HostError: Error(Contract, #13)` for a missing SAC trustline; Orbit now detects this and offers the non-custodial trustline action.
4. **Verify:** the console checks the receipt’s transaction status against Stellar Testnet RPC and links to Stellar Expert. Receipts are only logged after MPP settlement succeeds.

The console and seller setup endpoints are intended for a **trusted local development machine**, not a public hosted multi-tenant deployment. The HTTP server binds to `127.0.0.1` by default. Do not expose it publicly without adding authentication, CSRF protection, rate limits, and production operations.

## Requirements

- Node.js 22.12 or later.
- Varial wallet browser extension configured for Stellar Testnet for cash-out.
- Separate Stellar Testnet seller and buyer accounts. Both need testnet XLM for fees; the buyer needs testnet USDC for the demo charge, and the seller needs testnet USDC to cash out.
- For the embedded demo button, a funded buyer secret in local `.env`. It stays on the local seller process and is never sent to the browser. The Varial seller cash-out key is never stored in `.env`.

## Run the full flow

1. Install dependencies:

   ```sh
   npm install
   ```

2. Create/fund Testnet accounts and get buyer testnet USDC. Use [Stellar Lab](https://lab.stellar.org/account/create) and [Friendbot](https://lab.stellar.org/account/fund) for accounts/XLM; fund the buyer with testnet USDC from the [Circle faucet](https://faucet.circle.com/) using **Stellar Testnet**. Configure the seller USDC trustline if required by your wallet/account.

3. Initialize local configuration with the seller's public key:

   ```sh
   npm run init -- --recipient G... --price 0.01
   ```

   If `.env` already exists, the command does not overwrite it. Set `STELLAR_RECIPIENT`, `STELLAR_SECRET` (the **buyer** testnet secret, for CLI and embedded buyer demos), and `MPP_SECRET_KEY` in `.env`. Generate a missing MPP secret with `openssl rand -hex 32`. Never put the seller secret in `.env`.

4. Start Orbit:

   ```sh
   npm run dev
   ```

5. Open `http://127.0.0.1:3001/`, choose **Create seller**, and set up the profile. The address must match `STELLAR_RECIPIENT`. Copy the API key shown after creation. The profile price takes effect immediately; seller address/network changes require configuring the server again. API key rotation invalidates the old key at once.

6. Select **Run live demo** to make a real Testnet charge with the configured local buyer, or run `npm run buyer` in another terminal. View the receipt in `/orbit` → **Step 2 · Get paid**.

7. For seller readiness and cash-out, open `/orbit` → **Step 3 · Cash out**, connect Varial using the seller address, and select **Add USDC trustline** if it is missing. Then enter a destination and USDC amount and approve the transaction. Both accounts need Testnet XLM for fees and the destination needs the USDC trustline.

8. Open **Step 4 · Verify** and select **Verify** beside a receipt. Confirm the transaction on Stellar Expert.

To create buyer/seller keypairs funded with testnet XLM automatically, run `npm run setup:testnet`; it does not fund USDC or store the generated keypairs in the account UI. Never reuse Testnet secrets on mainnet.

## Environment variables

| Name | Purpose |
|---|---|
| `STELLAR_NETWORK` | Must be `testnet`; mainnet values are rejected. Defaults to Testnet. |
| `STELLAR_RECIPIENT` | Seller Stellar public key (`G…`) configured before starting the seller. |
| `STELLAR_SECRET` | Buyer Testnet secret (`S…`) for the deterministic buyer and embedded demo; keep local. |
| `MPP_SECRET_KEY` | Random server secret used by MPP to authenticate payment credentials. |
| `PORT` | HTTP port, defaults to `3001`. |
| `HOST` | Bind address, defaults to `127.0.0.1`; avoid public interfaces. |
| `PRICE_PER_CALL` | Default Testnet USDC price, defaults to `0.01`; seller profile price overrides it. |
| `RECEIPT_DB` | SQLite seller profile and receipt database, defaults to `.trajan-orbit/receipts.db`. |
| `SELLER_URL` | Buyer URL, defaults to `http://127.0.0.1:3001/api/premium`. |
| `MPP_MODE` | Buyer mode: `pull` (default) or `push`. |
| `FEE_PAYER_SECRET` | Optional Testnet server fee payer for sponsored MPP pull payments. Keep local. |
| `GROQ_API_KEY`, `GROQ_MODEL` | Optional Groq MCP-agent demo configuration; no LLM key is required for MPP. |
| `CHANNEL_CONTRACT`, `COMMITMENT_PUBKEY`, `COMMITMENT_SECRET`, `SIGNER_SECRET`, `SESSION_PRICE_PER_CALL` | Optional experimental Testnet MPP session demo configuration. Keep all secrets local. |

## Architecture and commands

- `src/server.ts`: Hono paid endpoint, embedded deterministic buyer endpoint, setup/rotation API, MPP charge settlement, and receipt recording.
- `src/seller.ts`: SQLite seller profile and one-way API-key hashing/rotation.
- `src/console.ts`: console API, CSV, and Stellar Testnet RPC receipt verification.
- `src/console-client.ts`: Varial signing for Testnet classic-USDC cash-out, with account/trustline/balance preflight and Horizon submission.
- `src/receipt-log.ts`: local SQLite receipt history.
- `src/cli.ts`: Testnet-only seller config initializer.
- `src/mcp-server.ts` / `src/mcp-buyer.ts`: paid MCP tool example.
- `src/groq-agent.ts`: optional Groq tool-calling buyer with local policy checks.
- `src/channel-server.ts` / `src/channel-buyer.ts`: experimental Testnet MPP session example.

Commands: `npm run dev`, `npm run buyer`, `npm run mcp-buyer`, `npm run groq-agent -- "Count these words"`, `npm run session`, `npm run session-buyer`, `npm test`, `npm run typecheck`, `npm run build`, `npm run test:e2e`, and `npm run doctor`.

## Security and limitations

- `.env` is ignored by Git; `.env.example` contains placeholders only. Never paste a seed phrase or secret key into the setup form.
- The `/setup` page can add the seller's USDC trustline through the connected Stellar wallet. The private key remains inside Varial or another configured wallet module; Trajan-Orbit receives only the address and signed transaction.
- Cash-out is non-custodial: the seller secret remains in the wallet extension. Testnet USDC and XLM have no real-world value.
- Seller setup/rotation and console APIs currently have no account login; the server binds to loopback by default. Seller API keys are generated and rotated and stored as hashes, but are not an authentication boundary for public hosting in this MVP.
- Charge replay state is memory-backed and resets on server restart. The experimental channel path also needs durable atomic state before production use.
- This project has not been audited. Do not use it to move real funds.

## References

- [MPP on Stellar](https://developers.stellar.org/docs/build/agentic-payments/mpp)
- [Stellar MPP Charge Guide](https://developers.stellar.org/docs/build/agentic-payments/mpp/charge-guide)
- [Varial wallet SDK](https://docs.varialwallet.com/)
- [Stellar Testnet RPC](https://developers.stellar.org/docs/data/apis/rpc)
