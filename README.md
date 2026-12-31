# Trajan-Orbit

Trajan-Orbit is a Stellar-only pay-per-call seller and agent demo. The supported network is **Stellar Testnet** and the payment rail is the official Stellar MPP **Charge** flow using the testnet USDC Soroban Asset Contract (SAC). Mainnet is intentionally disabled.

## Independent pages

- `/` — product landing page; no setup form or agent execution controls.
- `/setup` — passkey smart-account creation or connection, classic Varial wallet fallback, seller profile, API-key creation and rotation.
- `/demo` — embedded one-click agent payment and live seller-console view.
- `/orbit` — seller console with Get paid, Cash out, and Verify steps.

## Wallet model

- Seller setup supports a passkey-backed Stellar smart account (C-address) through Smart Account Kit, or a classic Varial browser wallet (G-address) as a fallback. Both can receive Testnet USDC MPP charges.
- Passkey deployment and passkey cash-out transfers use a server-side Testnet relayer proxy (`/api/passkey/send`). `PRIVATE_RELAYER_BASE_URL` and `PRIVATE_RELAYER_API_KEY` stay server-side and are required for passkey seller creation and passkey cash-out; they never go to the browser.
- MPP does not require a passkey. It accepts a signer controlled by a Stellar wallet/account.
- The embedded agent demo is deterministic and uses the server's local testnet buyer secret from `.env`. It does not expose that secret to the browser. The same buyer policy checks apply in the CLI buyers and demo.

## Seller journey

1. **Set up:** open `/setup`, choose **Create passkey seller** or **Sign in with passkey**. You may instead connect a classic Varial G-address. Enter a seller name and price, then create the Orbit profile. Orbit creates a random `orbit_…` API key. The full key is shown once; only its SHA-256 hash is stored in SQLite. Use **Rotate key** (authorized by the current API key) to revoke it and issue a replacement. The API key authenticates seller-only endpoints: `GET /api/seller/me`, `GET /api/seller/receipts`, and `POST /api/setup/rotate-key` using `Authorization: Bearer <key>` or `x-api-key`.
2. **Get paid:** open `/demo` and run the live agent demo, or run `npm run buyer`. The demo displays request, `402`, policy, signing, and delivery states reported by the actual payment. The client handles the MPP `402 Payment Required` challenge, checks the buyer spend policy before signing (network, Testnet USDC asset, recipient allowlist, per-call cap, task budget, URL allowlist), signs a Soroban SAC transfer, and retries the paid API request. Successful charges are recorded with payer, ledger, fee payer, USDC asset issuer/contract, recipient, and route, and highlighted live in `/orbit`. Paid calls are recorded for both HTTP and MCP.
3. **Cash out:** in the console, connect Varial and use **Add USDC trustline** if the seller does not already hold the Testnet USDC trustline. The connected wallet must match the seller receiving address. Then enter a destination and amount, review/approve the classic USDC `payment`, and optionally add a Stellar text memo. For a passkey seller, connect the passkey and approve the SAC transfer with Touch ID or Face ID (passkey SAC cash-out currently does not attach Stellar text memos). The browser preflights accounts and trustlines and asks the wallet to sign. Trajan-Orbit never receives the seller secret key.
4. **Verify:** the console verifies the receipt against Stellar Testnet RPC for transaction status, function, USDC contract, recipient, and amount, then backfills ledger, payer, and fee payer metadata and links to Stellar Expert. Receipts are only logged after MPP settlement succeeds. Historical receipts are preserved in SQLite; the console shows receipts for the current seller recipient by default, and `?all=1` / `/api/receipts.csv?all=1` exposes all rows.

The console and seller setup endpoints are intended for a **trusted local development machine**, not a public hosted multi-tenant deployment. The HTTP server binds to `127.0.0.1` by default. State-changing local endpoints (`POST /api/setup`, `/api/setup/rotate-key`, `/api/passkey/send`, and `/api/demo/pay`) reject browser requests whose `Origin` header does not match the server origin; requests without an `Origin` header (local scripts/tests) are allowed. That check is defense-in-depth, not a substitute for authentication and CSRF tokens on a public deployment. Do not expose it publicly without adding authentication, CSRF protection, rate limits, and production operations.

## Requirements

- Node.js 22.12 or later.
- Varial wallet browser extension configured for Stellar Testnet for classic-wallet cash-out.
- Optional passkey seller setup: a supported browser/OS passkey and server-side `PRIVATE_RELAYER_*` credentials for Testnet wallet deployment and fee sponsorship.
- Separate Stellar Testnet seller and buyer accounts. Both need testnet XLM for fees; the buyer needs testnet USDC for the demo charge, and the seller needs testnet USDC to cash out.
- For the embedded demo button, a funded buyer secret in local `.env`. It stays on the local seller process and is never sent to the browser. The Varial seller cash-out key is never stored in `.env`.

## Run the full flow

1. Install dependencies:

   ```sh
   npm install
   ```

2. Create/fund Testnet accounts and get buyer testnet USDC. Use [Stellar Lab](https://lab.stellar.org/account/create) and [Friendbot](https://lab.stellar.org/account/fund) for accounts/XLM; fund the buyer with testnet USDC from the [Circle faucet](https://faucet.circle.com/) using **Stellar Testnet**. Configure the seller USDC trustline if required by your wallet/account.

3. Initialize local configuration:

   ```sh
   npm run init -- --recipient G... --price 0.01
   ```

   The CLI recipient is an optional legacy/fallback value. Passkey or Varial setup can select the live seller recipient in `/setup`. If `.env` already exists, the command does not overwrite it. Set `STELLAR_SECRET` (the **buyer** testnet secret for CLI and embedded demos) and `MPP_SECRET_KEY`; set `PRIVATE_RELAYER_*` for passkey deployment and cash-out. Generate an MPP secret with `openssl rand -hex 32`. Never put the seller secret in `.env`.

4. Start Orbit:

   ```sh
   npm run dev
   ```

5. Open `http://127.0.0.1:3001/setup`. Choose **Create passkey seller**, sign in with an existing passkey wallet, or connect a classic Varial G-address. Save the seller profile and copy the API key shown after creation. API key rotation invalidates the old key at once.

6. Select **Run live demo** to make a real Testnet charge with the configured local buyer, or run `npm run buyer` in another terminal. View the receipt in `/orbit` → **Step 2 · Get paid**.

7. For cash-out, open `/orbit` → **Step 3 · Cash out**. For a classic wallet, connect the matching Varial G-address and add the USDC trustline if missing. For a passkey seller, connect the passkey and approve the SAC transfer with Touch ID or Face ID. Both account types support USDC amounts; passkey SAC cash-out does not yet attach Stellar text memos.
8. Open **Step 4 · Verify** and select **Verify** beside a receipt. Confirm the transaction on Stellar Expert.

To create buyer/seller keypairs funded with testnet XLM automatically, run `npm run setup:testnet`; it does not fund USDC or store the generated keypairs in the account UI. Never reuse Testnet secrets on mainnet.

## Environment variables

| Name | Purpose |
|---|---|
| `STELLAR_NETWORK` | Must be `testnet`; mainnet values are rejected. Defaults to Testnet. |
| `STELLAR_RECIPIENT` | Optional legacy/fallback Stellar seller recipient (`G…`). A passkey C-address or Varial G-address selected in `/setup` can become the live recipient. |
| `STELLAR_SECRET` | Buyer Testnet secret (`S…`) for the deterministic buyer and embedded demo; keep local. |
| `MPP_SECRET_KEY` | Random server secret used by MPP to authenticate payment credentials. |
| `PORT` | HTTP port, defaults to `3001`. |
| `HOST` | Bind address, defaults to `127.0.0.1`; avoid public interfaces. |
| `PRICE_PER_CALL` | Default Testnet USDC price, defaults to `0.01`; seller profile price overrides it. |
| `RECEIPT_DB` | SQLite seller profile and receipt database, defaults to `.trajan-orbit/receipts.db`. |
| `SELLER_URL` | Buyer URL, defaults to `http://127.0.0.1:3001/api/premium`. |
| `BUYER_ALLOWED_URLS` | Comma-separated buyer URL allowlist; defaults to `SELLER_URL`. |
| `BUYER_ALLOWED_RECIPIENT` / `BUYER_ALLOWED_RECIPIENTS` | Comma-separated allowed seller recipients (G- or C-addresses); explicit values override the saved seller profile. Otherwise buyers default to the seller address in `RECEIPT_DB`, then `STELLAR_RECIPIENT`. |
| `BUYER_ALLOWED_TOOLS` | Comma-separated MCP tool allowlist; MCP buyers default to `word_count`. |
| `BUYER_MAX_PER_CALL` | Buyer per-call USDC cap; defaults to `0.05`. |
| `BUYER_TASK_BUDGET` | Buyer total task USDC budget; defaults to `0.10`. |
| `MPP_MODE` | Buyer mode: `pull` (default) or `push`. |
| `FEE_PAYER_SECRET` | Optional Testnet server fee payer for sponsored MPP pull payments. Keep local. |
| `PRIVATE_RELAYER_BASE_URL` | Server-only OpenZeppelin Testnet Channels base URL for passkey wallet deployment and fee-sponsored submissions. |
| `PRIVATE_RELAYER_API_KEY` | Server-only relayer API key. Generate a Testnet key and never expose it in browser code or Git. |
| `GROQ_API_KEY`, `GROQ_MODEL` | Optional Groq MCP-agent demo configuration; no LLM key is required for MPP. |
| `CHANNEL_CONTRACT`, `COMMITMENT_PUBKEY`, `COMMITMENT_SECRET`, `SIGNER_SECRET`, `SESSION_PRICE_PER_CALL` | Optional experimental Testnet MPP session demo configuration. Keep all secrets local. |

## Architecture and commands

- `src/server.ts`: Hono paid endpoint, embedded deterministic buyer endpoint with policy checks, setup/rotation API, seller API-key endpoints, passkey relayer proxy, MPP charge settlement, and receipt recording.
- `src/policy.ts`: buyer spend policy (network/asset validation, recipient and tool/URL allowlists, per-call and task budget) and challenge authorization.
- `src/buyer-config.ts`: resolves the default buyer recipient from the saved seller profile unless env explicitly pins one.
- `src/stellar-tx.ts`: Stellar Testnet RPC transaction inspection, SEP-41 transfer verification, and account/contract readiness checks.
- `src/receipt-recording.ts`: builds receipts from MPP payment events and enriches them with on-chain payer/ledger/fee payer/asset metadata.
- `src/relayer.ts`: validates passkey relayer payloads and normalizes OpenZeppelin Channels responses for Smart Account Kit.
- `src/amounts.ts`: exact 7-decimal USDC parsing and formatting.
- `src/seller.ts`: SQLite seller profile and one-way API-key hashing/rotation.
- `src/console.ts`: console API, CSV, and Stellar Testnet RPC receipt verification.
- `src/setup-client.ts`: passkey create/connect and classic Varial seller setup.
- `src/demo-client.ts`: sequenced agent action states and live-console refresh.
- `src/console-client.ts`: passkey SAC transfer via Smart Account Kit and Varial/G-address classic-USDC cash-out, trustline preflight, and Horizon submission.
- `src/stellar-helper.ts`: lazy Stellar wallet-kit integration, account lookup, signing, and explorer helpers.
- `src/receipt-log.ts`: local SQLite receipt history with recipient filtering, metadata backfill, and legacy row migration.
- `src/cli.ts`: Testnet-only seller config initializer.
- `src/mcp-server.ts` / `src/mcp-buyer.ts`: paid MCP tool example.
- `src/groq-agent.ts`: optional Groq tool-calling buyer with local policy checks.
- `src/channel-server.ts` / `src/channel-buyer.ts`: experimental Testnet MPP session example.

Commands: `npm run dev`, `npm run buyer`, `npm run mcp-buyer`, `npm run groq-agent -- "Count these words"`, `npm run session`, `npm run session-buyer`, `npm test`, `npm run typecheck`, `npm run build`, `npm run test:e2e`, and `npm run doctor`.

## Security and limitations

- `.env` is ignored by Git; `.env.example` contains placeholders only. Never paste a seed phrase or secret key into the setup form.
- The `/setup` page can add the seller's USDC trustline through the connected Stellar wallet. The private key remains inside Varial or another configured wallet module; Trajan-Orbit receives only the address and signed transaction.
- Cash-out is non-custodial: the seller secret remains in the wallet extension. Testnet USDC and XLM have no real-world value.
- Seller API keys are generated and rotated and stored as hashes; they authenticate `/api/seller/*` and `/api/setup/rotate-key` endpoints. The setup and console APIs do not implement full multi-user account login; the server binds to loopback by default and must not be exposed publicly without adding authentication, CSRF protection, and rate limits. State-changing local endpoints also reject mismatched browser `Origin` headers.
- Buyer policy is enforced client-side before signing (network, Testnet USDC asset contract/issuer, recipient allowlist, per-call limit, task budget, URL allowlist, and MCP tool allowlist). MCP server and buyers reject non-Testnet networks; the MCP server shares the seller profile and receipt database with the HTTP server.
- Charge replay state is memory-backed and resets on server restart. The experimental channel path also needs durable atomic state before production use.
- The Smart Account Kit integration is unaudited; use it only with Testnet balances and small values. The relayer API key remains server-side; passkey private credentials remain in the browser authenticator.
- This project has not been audited. Do not use it to move real funds.

## References

- [MPP on Stellar](https://developers.stellar.org/docs/build/agentic-payments/mpp)
- [Stellar MPP Charge Guide](https://developers.stellar.org/docs/build/agentic-payments/mpp/charge-guide)
- [Varial wallet SDK](https://docs.varialwallet.com/)
- [Stellar Testnet RPC](https://developers.stellar.org/docs/data/apis/rpc)
