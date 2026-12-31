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

## How to run

**One command starts the local seller and live demo after setup:**

```sh
npm run dev
```

It serves the app at `http://127.0.0.1:3001` (landing page, `/setup`, `/demo`, and `/orbit`).

### Setup steps (fresh clone)

1. **Install dependencies** (Node.js 22.12 or later):

   ```sh
   npm install
   ```

2. **Create and fund Stellar Testnet accounts.**
   - Run `npm run setup:testnet` to generate separate buyer and seller `G...`/`S...` keys funded with testnet XLM via Friendbot, or create accounts with [Stellar Lab](https://lab.stellar.org/account/create) and [Friendbot](https://lab.stellar.org/account/fund).
   - Fund the **buyer** `G...` address with Testnet USDC from the [Circle faucet](https://faucet.circle.com/) using **Stellar Testnet**.
   - For a classic seller wallet, add the Testnet USDC trustline in `/setup` or Stellar Lab. Passkey smart-account sellers hold USDC directly as an SAC balance.

3. **Initialize local config:**

   ```sh
   npm run init -- --recipient G_YOUR_SELLER_PUBLIC_KEY --price 0.01
   ```

   This writes `trajan-orbit.config.json` and scaffolds `.env` if it does not already exist, including a generated `MPP_SECRET_KEY`. Then edit `.env` and set:
   - `STELLAR_SECRET` = the **buyer** Testnet secret (`S...`). Never put the seller secret in `.env`.
   - `STELLAR_RECIPIENT` = the seller `G...` address (passkey/classic setup in `/setup` can set the live recipient later).
   - Optional passkey deployment/cash-out: `PRIVATE_RELAYER_BASE_URL` and `PRIVATE_RELAYER_API_KEY` (server-only).
   - Optional MCP/LLM agent: `GROQ_API_KEY` (not needed for the deterministic demo).

   Alternatively, copy `.env.example` to `.env` and fill in the placeholders. `.env` is gitignored; never commit real keys.

4. **Check configuration:**

   ```sh
   npm run doctor
   ```

   All checks should pass: Stellar Testnet, seller recipient, buyer secret, `MPP_SECRET_KEY`, seller XLM/USDC, and buyer XLM/USDC.

5. **Start the demo:**

   ```sh
   npm run dev
   ```

6. **Use the demo:**
   - Open `http://127.0.0.1:3001/setup`. Choose **Create passkey seller**, **Sign in with passkey**, or **Connect Varial wallet**; save the seller profile and copy the API key shown once.
   - Open `http://127.0.0.1:3001/demo` and click **Run live payment**. The agent receives a `402` challenge, checks its spend policy, signs the Testnet USDC transfer, and receives the paid response and receipt.
   - Open `http://127.0.0.1:3001/orbit` to inspect live receipts, verify the transaction on Stellar Testnet RPC in **Step 4 · Verify**, and test **Step 3 · Cash out**.
   - Optional CLI/MCP demos in another terminal: `npm run buyer`, `npm run mcp-buyer`, or `npm run test:e2e`.

To run the built server instead of dev mode: `npm run build && npm start`. Never reuse Testnet secrets on mainnet.

### Environment variables

All variables live in local `.env`; only placeholder names are shown in `.env.example`.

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
| `BUYER_ALLOWED_NETWORK` | Buyer policy network; must be `stellar:testnet` (default). Any other value is rejected. |
| `BUYER_ALLOWED_ASSET_CODE` / `BUYER_ALLOWED_ASSET_ISSUER` / `BUYER_ALLOWED_ASSET_CONTRACT` | Buyer policy asset pinning; defaults to Testnet USDC (`USDC`, issuer `GBBD47IF…`, SAC `CBIELTK6…`). Other assets are rejected. |
| `BUYER_ALLOWED_TOOLS` | Comma-separated MCP tool allowlist; MCP buyers default to `word_count`. |
| `BUYER_MAX_PER_CALL` | Buyer per-call USDC cap; defaults to `0.05`. |
| `BUYER_TASK_BUDGET` | Buyer total task USDC budget; defaults to `0.10`. |
| `MPP_MODE` | Buyer mode: `pull` (default) or `push`. |
| `FEE_PAYER_SECRET` | Optional Testnet server fee payer for sponsored MPP pull payments. Keep local. |
| `PRIVATE_RELAYER_BASE_URL` | Server-only OpenZeppelin Testnet Channels base URL for passkey wallet deployment and fee-sponsored submissions. |
| `PRIVATE_RELAYER_API_KEY` | Server-only relayer API key. Generate a Testnet key and never expose it in browser code or Git. |
| `GROQ_API_KEY`, `GROQ_MODEL` | Optional Groq MCP-agent demo configuration; no LLM key is required for MPP. |
| `CHANNEL_CONTRACT`, `COMMITMENT_PUBKEY`, `COMMITMENT_SECRET`, `SIGNER_SECRET`, `SESSION_PRICE_PER_CALL` | Optional experimental Testnet MPP session demo configuration. Keep all secrets local. |

## Verification evidence

Network: **Stellar Testnet** (`stellar:testnet`).

- **Payment asset contract:** Testnet USDC SAC [`CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`](https://stellar.expert/explorer/testnet/contract/CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA)
- **USDC issuer:** `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`
- No custom Soroban contract is deployed; Trajan-Orbit uses the official Testnet USDC SAC and Stellar MPP Charge.

Verified Testnet transactions (0.01 USDC each; seller recipient `GDBEBQM24U2SJU62PNFYSI63IMF26FWXAUU5LMSQ5U5WG46DJ53ASRAC`, payer `GD6JJH6KH7Z52KHNKZP6CIICHNVSYYJHYFSRQ7C535IFO32TFSMZAQFQ`):

| Flow | Transaction hash | Ledger | Explorer |
|---|---|---|---|
| HTTP paid endpoint (`GET /api/premium`) | `8147e1f7018beba94e403674b2ef03911ae299b0e9943ac0d2e3d83897b0ec5a` | `6535906` | [Stellar Expert](https://stellar.expert/explorer/testnet/tx/8147e1f7018beba94e403674b2ef03911ae299b0e9943ac0d2e3d83897b0ec5a) |
| MCP paid tool (`/mcp/word_count`) | `754c192f1a1ad00c9645fc21ec4b2bcbf83327b66051c3ba7119a1c89067c895` | `6535912` | [Stellar Expert](https://stellar.expert/explorer/testnet/tx/754c192f1a1ad00c9645fc21ec4b2bcbf83327b66051c3ba7119a1c89067c895) |
| Earlier HTTP e2e payment | `8ed9c25be3c367d1eac2a6e8d05cc196bd9b61045cf7fc033f1bf1d70951644e` | `6535675` | [Stellar Expert](https://stellar.expert/explorer/testnet/tx/8ed9c25be3c367d1eac2a6e8d05cc196bd9b61045cf7fc033f1bf1d70951644e) |
| Earlier MCP payment | `1a1da943c334414ea3faab181f3b2bc86ff4c100072cdb54b57a28045061f45f` | `6535718` | [Stellar Expert](https://stellar.expert/explorer/testnet/tx/1a1da943c334414ea3faab181f3b2bc86ff4c100072cdb54b57a28045061f45f) |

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
