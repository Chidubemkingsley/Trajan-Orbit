# Trajan-Orbit

Trajan-Orbit is a Stellar-only pay-per-call seller and agent demo. The supported network is **Stellar Testnet** and the payment rail is the official Stellar MPP **Charge** flow using the testnet USDC Soroban Asset Contract (SAC). Mainnet is intentionally disabled.

It runs locally on Node.js with SQLite/libSQL, and deploys to Vercel with the same seller setup, buyer policy, HTTP and MCP paid calls, receipt verification/CSV, passkey relayer/cash-out, and durable replay protection. Hosted persistence and replay state use a Turso/libSQL database.

## What problem it solves

Trajan-Orbit solves the problem of **getting paid for API/tool usage when the buyer is an AI agent, not a human**.

- **For sellers / builders:** no subscriptions, invoices, signup accounts, or manual checkout. Turn an API or MCP tool into a paid endpoint priced in USDC. The agent pays automatically when it hits a `402 Payment Required` challenge. Sellers get receipts, on-chain verification, CSV export, and cash-out.
- **For AI agents / buyers:** agents can buy API responses programmatically instead of needing a human with a credit card. Built-in spend policy checks the allowed network, USDC asset, recipient, tool/URL, per-call cap, and task budget before signing. Works for HTTP APIs (`/api/premium`) and MCP tools (`/mcp`).
- **In plain terms:** an AI agent can say *“I need this result now”*, pay a tiny USDC charge automatically, and receive the result — while the seller has proof of payment and the agent stays within its budget.

Current scope: **Stellar Testnet demo** using the official Stellar MPP Charge flow and Testnet USDC. Mainnet is not enabled yet.

## Independent pages

- `/` — product landing page; no setup form or agent execution controls.
- `/setup` — passkey smart-account creation or connection, classic Varial wallet fallback, seller profile, API-key creation and rotation.
- `/demo` — embedded one-click agent payment and live seller-console view.
- `/orbit` — seller console with Get paid, Cash out, and Verify steps.
- `/mcp` — hosted Streamable HTTP MCP endpoint (on Vercel and local Node via the shared app; local `npm run mcp` also exposes stdio).

## Wallet model

- Seller setup supports a passkey-backed Stellar smart account (C-address) through Smart Account Kit, or a classic Varial browser wallet (G-address) as a fallback. Both can receive Testnet USDC MPP charges.
- Passkey deployment and passkey cash-out transfers use a server-side Testnet relayer proxy (`/api/passkey/send`). `PRIVATE_RELAYER_BASE_URL` and `PRIVATE_RELAYER_API_KEY` stay server-side and are required for passkey seller creation and passkey cash-out; they never go to the browser. The proxy works on both local Node and Vercel Functions.
- MPP does not require a passkey. It accepts a signer controlled by a Stellar wallet/account.
- The embedded agent demo is deterministic and uses the server's testnet buyer secret from the server environment (`.env` locally, server-side environment variables on Vercel). It does not expose that secret to the browser. The same buyer policy checks apply in the CLI buyers and demo.

## Seller journey

1. **Set up:** open `/setup`, choose **Create passkey seller** or **Sign in with passkey**. You may instead connect a classic Varial G-address. Enter a seller name and price, then create the Orbit profile. Orbit creates a random `orbit_…` API key. The full key is shown once; only its SHA-256 hash is stored in libSQL (local SQLite or Turso). Use **Rotate key** (authorized by the current API key, or by `ORBIT_ADMIN_TOKEN` when it is configured on a hosted deployment) to revoke it and issue a replacement. The single-seller profile persists in libSQL/Turso, so refreshing `/setup` shows the saved profile and hides the one-time key. Use **Start fresh** on `/setup` (protected by `ORBIT_ADMIN_TOKEN` when configured; sends `POST /api/setup/reset` with `{"confirm":"reset-seller"}`) to remove the saved seller and create a new profile with a fresh key; existing receipts are kept. The API key authenticates seller-only endpoints: `GET /api/seller/me`, `GET /api/seller/receipts`, and `POST /api/setup/rotate-key` using `Authorization: Bearer <key>` or `x-api-key`.
2. **Get paid:** open `/demo` and run the live agent demo, or run `npm run buyer`. The demo displays request, `402`, policy, signing, and delivery states reported by the actual payment. The client handles the MPP `402 Payment Required` challenge, checks the buyer spend policy before signing (network, Testnet USDC asset, recipient allowlist, per-call cap, task budget, URL allowlist), signs a Soroban SAC transfer, and retries the paid API request. Successful charges are recorded with payer, ledger, fee payer, USDC asset issuer/contract, recipient, and route, and highlighted live in `/orbit`. Paid calls are recorded for both HTTP and MCP. MPP Charge replay state is persisted in libSQL with compare-and-set updates, so it survives restarts and is shared across Vercel Function instances.
3. **Cash out:** in the console, connect Varial and use **Add USDC trustline** if the seller does not already hold the Testnet USDC trustline. The connected wallet must match the seller receiving address. Then enter a destination and amount, review/approve the classic USDC `payment`, and optionally add a Stellar text memo. For a passkey seller, connect the passkey and approve the SAC transfer with Touch ID or Face ID (passkey SAC cash-out currently does not attach Stellar text memos). The browser preflights accounts and trustlines and asks the wallet to sign. Trajan-Orbit never receives the seller secret key.
4. **Verify:** the console verifies the receipt against Stellar Testnet RPC for transaction status, function, USDC contract, recipient, and amount, then backfills ledger, payer, and fee payer metadata and links to Stellar Expert. Receipts are only logged after MPP settlement succeeds. Historical receipts are preserved in libSQL; the console shows receipts for the current seller recipient by default, and `?all=1` / `/api/receipts.csv?all=1` exposes all rows.

The app has one shared runtime (`src/app.ts`). Locally, `src/server.ts` serves the pages and API from one Node process bound to `127.0.0.1` by default. On Vercel, `npm run build` compiles the function code to `dist/` and static pages/scripts to `public/`, while a single Node Function (`api/index.js`) handles `/api/*`, `/orbit/api/*`, and `/mcp`.

The console and setup flow are a **single-seller demo**, not a multi-tenant account system. State-changing endpoints (`POST /api/setup`, `/api/setup/reset`, `/api/passkey/send`, and `/api/demo/pay`) reject browser requests whose `Origin` header does not match the public origin; requests without an `Origin` header (local scripts/tests) are allowed. For a public hosted deployment, set `ORBIT_ADMIN_TOKEN` and enter the same token on `/setup`: the browser stores it only in that browser and sends it as `x-orbit-admin-token` or the `orbit_admin` same-site cookie for setup, reset, the live demo, and the passkey relayer proxy. The browser intentionally keeps the token across refreshes until you clear site data or use a different browser. If `ORBIT_ADMIN_TOKEN` is unset, those endpoints rely on the Origin check alone. Add Vercel Deployment Protection, rate limits, and proper account auth before treating this as a public multi-tenant service.

## Requirements

- Node.js 22.12 or later.
- Varial wallet browser extension configured for Stellar Testnet for classic-wallet cash-out.
- Optional passkey seller setup: a supported browser/OS passkey and server-side `PRIVATE_RELAYER_*` credentials for Testnet wallet deployment and fee sponsorship.
- Separate Stellar Testnet seller and buyer accounts. Both need testnet XLM for fees; the buyer needs testnet USDC for the demo charge, and the seller needs testnet USDC to cash out.
- For the embedded demo button, a funded buyer secret in the server environment (`.env` locally, Vercel environment variables when hosted). It is never sent to the browser. The Varial seller cash-out key is never stored in `.env`.
- For a hosted Vercel deployment: a Vercel account (Pro/paid plan recommended for `maxDuration: "max"` and relayer requests) and a Turso/libSQL database (free tier works for a demo; paid tier for heavier use).

## How to run locally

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

## Deploy on Vercel (full feature parity)

The repository contains `vercel.json`, the `api/index.js` Web Standard fetch function, the shared `src/app.ts` runtime, and `scripts/build-public.mjs`.

- Build command: `npm run build` (TypeScript to `dist/`, browser bundles, and static pages/scripts to `public/`).
- Output directory: `public/` — `/`, `/setup`, `/demo`, and `/orbit` are static pages; `/orbit/client.js`, `/setup-client.js`, and `/demo-client.js` are static bundles.
- Single Node Function: `api/index.js` with `maxDuration: "max"` and Fluid compute enabled; rewrites route `/api/*`, `/orbit/api/*`, and `/mcp` to it.
- Database: `TURSO_DATABASE_URL` + `TURSO_AUTH_TOKEN`. When `VERCEL=1`, Trajan-Orbit refuses local-file SQLite databases so data and replay state cannot silently disappear across function instances.

### 1. Create a Turso/libSQL database

```sh
turso auth login
turso db create trajan-orbit
turso db show trajan-orbit --url
turso db tokens create trajan-orbit
```

Use the printed `libsql://...` URL as `TURSO_DATABASE_URL` and the token as `TURSO_AUTH_TOKEN`. Keep the token server-side.

### 2. Link and deploy

Using the Vercel dashboard: import this Git repository, keep the detected build command `npm run build` and output directory `public` (also in `vercel.json`), and add environment variables for Production and Preview.

Or using the CLI:

```sh
npm install -g vercel
vercel link
# Add each variable below for Production (and Preview if desired), then:
vercel --prod
```

Minimum variables to set in Vercel Project Settings → Environment Variables:

| Variable | Value / purpose |
|---|---|
| `STELLAR_NETWORK` | `testnet` |
| `MPP_SECRET_KEY` | Random secret at least 32 characters (`openssl rand -hex 32`) |
| `TURSO_DATABASE_URL` | `libsql://...` database URL from Turso |
| `TURSO_AUTH_TOKEN` | Turso database token |
| `STELLAR_RECIPIENT` | Seller Testnet `G...`/`C...` fallback recipient (or create the seller in `/setup` after deploy) |
| `STELLAR_SECRET` | **Buyer** Testnet `S...` secret for the embedded demo; server-side only |
| `PRICE_PER_CALL` | Default Testnet USDC price, e.g. `0.01` |

Recommended/optional hosted variables:

- `ORBIT_ADMIN_TOKEN` — random secret (`openssl rand -hex 32`). When set, `/api/setup`, `/api/demo/pay`, and `/api/passkey/send` require the token; enter it on `/setup` in the browser (stored in that browser and sent automatically).
- `MPP_REALM` — stable host such as `your-project.vercel.app` (Vercel falls back to `VERCEL_URL`).
- `PRIVATE_RELAYER_BASE_URL=https://channels.openzeppelin.com/testnet` and `PRIVATE_RELAYER_API_KEY` — required for passkey seller deployment and cash-out on the hosted site.
- `FEE_PAYER_SECRET` — optional server fee payer for sponsored pull payments.
- `BUYER_MAX_PER_CALL`, `BUYER_TASK_BUDGET`, `BUYER_ALLOWED_RECIPIENT`/`BUYER_ALLOWED_RECIPIENTS`, `BUYER_ALLOWED_URLS`, `BUYER_ALLOWED_TOOLS` — buyer policy overrides used by the embedded demo/CLI buyers.
- `GROQ_API_KEY`, `GROQ_MODEL` — optional Groq agent mode.

Do **not** set `PORT`, `HOST`, or a local `RECEIPT_DB` path in Vercel. Vercel sets `VERCEL=1` and the app rejects local-file databases there. Secrets are server-side variables only; never expose them through browser-prefixed/public env vars or the setup form.

### 3. Verify the deployment

After deploying to `https://YOUR-PROJECT.vercel.app`:

1. Open `https://YOUR-PROJECT.vercel.app/setup`. If you set `ORBIT_ADMIN_TOKEN`, enter it in the **Admin token** field first. Create or save the seller profile, then copy the API key shown once. To let a judge start clean, click **Start fresh** (requires the admin token when `ORBIT_ADMIN_TOKEN` is set), then create a new seller and copy the fresh key.
2. Open `/demo` and click **Run live payment**. The buyer policy signs a Testnet USDC MPP charge and the receipt appears in `/orbit`.
3. Open `/orbit` to verify receipts against Stellar Testnet RPC, export CSV, and test passkey/classic cash-out.
4. Check API health:

   ```sh
   curl -s https://YOUR-PROJECT.vercel.app/api/setup/status
   curl -i https://YOUR-PROJECT.vercel.app/api/premium   # expects HTTP 402 Payment Required
   curl -s https://YOUR-PROJECT.vercel.app/orbit/api/meta
   ```

5. Hosted MCP is served at `https://YOUR-PROJECT.vercel.app/mcp` via Streamable HTTP `POST`. To point the local MCP buyer at the hosted server, set in `.env`:

   ```sh
   MCP_SERVER_URL=https://YOUR-PROJECT.vercel.app/mcp
   STELLAR_SECRET=S_YOUR_FUNDED_BUYER_TESTNET_SECRET
   BUYER_ALLOWED_RECIPIENT=G_OR_C_YOUR_SELLER_ADDRESS
   BUYER_ALLOWED_TOOLS=word_count
   ```

   Then run `npm run mcp-buyer`. The buyer still refuses non-Testnet networks, non-USDC assets, unapproved recipients/tools, and prices above its spend policy.

For the HTTP buyer against the hosted API, set `SELLER_URL=https://YOUR-PROJECT.vercel.app/api/premium`, `BUYER_ALLOWED_URLS=https://YOUR-PROJECT.vercel.app/api/premium`, and `BUYER_ALLOWED_RECIPIENT=...`, then run `npm run buyer`.

The experimental MPP session scripts (`npm run session`, `npm run session-buyer`, and `CHANNEL_*` variables) remain local-only and are not wired into the Vercel function.

### Hosted architecture notes

- One shared Hono app (`src/app.ts`) builds the HTTP, MCP, setup, console, and relayer routes for both local Node and Vercel. `src/vercel-handler.ts` restores the original request path after Vercel rewrites (from the `__orbit_path` query parameter, or fallback headers) and cleans the internal query parameter before dispatch.
- `src/database.ts` opens local SQLite/libSQL files in Node and remote libSQL over HTTP (`@libsql/client/web`) on Vercel. `src/mpp-store.ts` implements the MPP atomic store contract with libSQL compare-and-set updates.
- Seller profile, receipts, and MPP replay state all use the same libSQL database. Seller profile/payment-handler construction resolves the current seller per request, so warm Vercel Function instances see `/setup` changes without a restart.
- `src/mcp-tools.ts` defines the shared `word_count` MCP tool; `/mcp` creates a stateless Streamable HTTP transport per request using `mppx` MCP transport.
- Local `npm run dev` still serves pages from `src/server.ts`; Vercel serves `public/` statically and never relies on function filesystem files.

### Environment variables

All variables live in local `.env` for local runs, or Vercel Project Settings for hosted runs; only placeholder names are shown in `.env.example`.

| Name | Purpose |
|---|---|
| `STELLAR_NETWORK` | Must be `testnet`; mainnet values are rejected. Defaults to Testnet. |
| `STELLAR_RECIPIENT` | Optional legacy/fallback Stellar seller recipient (`G…` or `C…`). A passkey C-address or Varial G-address selected in `/setup` can become the live recipient. |
| `STELLAR_SECRET` | Buyer Testnet secret (`S…`) for the deterministic buyer and embedded demo; keep server-side. |
| `MPP_SECRET_KEY` | Random server secret used by MPP to authenticate payment credentials. |
| `PORT` | Local HTTP port, defaults to `3001`. Do not set on Vercel. |
| `HOST` | Local bind address, defaults to `127.0.0.1`; avoid public interfaces. Do not set on Vercel. |
| `PRICE_PER_CALL` | Default Testnet USDC price, defaults to `0.01`; seller profile price overrides it. |
| `RECEIPT_DB` | Local SQLite/libSQL file path, defaults to `.trajan-orbit/receipts.db`. On Vercel use `TURSO_DATABASE_URL` + `TURSO_AUTH_TOKEN` instead. |
| `TURSO_DATABASE_URL` | Hosted libSQL/Turso database URL (`libsql://...`). Required on Vercel. |
| `TURSO_AUTH_TOKEN` | Turso database auth token; keep server-side. |
| `ORBIT_ADMIN_TOKEN` | Optional hosted admin token protecting `/api/setup`, `/api/demo/pay`, and `/api/passkey/send`; enter it on `/setup`. Recommended for public deployments. |
| `MPP_REALM` | Optional stable MPP realm/host; Vercel falls back to `VERCEL_URL`. |
| `SELLER_URL` | Buyer URL, defaults to `http://127.0.0.1:3001/api/premium`. |
| `BUYER_ALLOWED_URLS` | Comma-separated buyer URL allowlist; defaults to `SELLER_URL`. |
| `BUYER_ALLOWED_RECIPIENT` / `BUYER_ALLOWED_RECIPIENTS` | Comma-separated allowed seller recipients (G- or C-addresses); explicit values override the saved seller profile. Otherwise buyers default to the seller address in the database, then `STELLAR_RECIPIENT`. |
| `BUYER_ALLOWED_NETWORK` | Buyer policy network; must be `stellar:testnet` (default). Any other value is rejected. |
| `BUYER_ALLOWED_ASSET_CODE` / `BUYER_ALLOWED_ASSET_ISSUER` / `BUYER_ALLOWED_ASSET_CONTRACT` | Buyer policy asset pinning; defaults to Testnet USDC (`USDC`, issuer `GBBD47IF…`, SAC `CBIELTK6…`). Other assets are rejected. |
| `BUYER_ALLOWED_TOOLS` | Comma-separated MCP tool allowlist; MCP buyers default to `word_count`. |
| `BUYER_MAX_PER_CALL` | Buyer per-call USDC cap; defaults to `0.05`. |
| `BUYER_TASK_BUDGET` | Buyer total task USDC budget; defaults to `0.10`. |
| `MPP_MODE` | Buyer mode: `pull` (default) or `push`. |
| `FEE_PAYER_SECRET` | Optional Testnet server fee payer for sponsored MPP pull payments. Keep server-side. |
| `PRIVATE_RELAYER_BASE_URL` | Server-only OpenZeppelin Testnet Channels base URL for passkey wallet deployment and fee-sponsored submissions. |
| `PRIVATE_RELAYER_API_KEY` | Server-only relayer API key. Generate a Testnet key and never expose it in browser code or Git. |
| `MCP_SERVER_URL` | Optional hosted Streamable HTTP MCP URL (for example `https://your-project.vercel.app/mcp`) for `npm run mcp-buyer`/`groq-agent`; otherwise those use local stdio. |
| `GROQ_API_KEY`, `GROQ_MODEL` | Optional Groq MCP-agent demo configuration; no LLM key is required for MPP. |
| `CHANNEL_CONTRACT`, `COMMITMENT_PUBKEY`, `COMMITMENT_SECRET`, `SIGNER_SECRET`, `SESSION_PRICE_PER_CALL`, `SESSION_SELLER_URL` | Optional experimental Testnet MPP session demo configuration. Local-only; keep all secrets local. |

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

- `src/app.ts`: shared async Hono runtime factory for HTTP/MCP payments, setup/auth, console, relayer proxy, demo buyer, and local page serving.
- `src/server.ts`: thin local Node wrapper around the shared runtime.
- `src/vercel-handler.ts`, `api/index.js`, `vercel.json`: Vercel fetch handler, request-path restoration, and routing/build config.
- `src/database.ts`: libSQL target resolution (local file or Turso URL), Vercel local-file guard, lazy schema initialization.
- `src/mpp-store.ts`: durable MPP atomic store backed by libSQL compare-and-set updates.
- `src/payments.ts`: shared HTTP and MCP MPP Charge handlers with receipt listeners.
- `src/mcp-tools.ts`, `src/mcp-transport.ts`: shared MCP tool server and hosted Streamable HTTP vs local stdio client selection.
- `src/policy.ts`: buyer spend policy (network/asset validation, recipient and tool/URL allowlists, per-call and task budget) and challenge authorization.
- `src/buyer-config.ts`: resolves the default buyer recipient from the saved seller profile unless env explicitly pins one.
- `src/stellar-tx.ts`: Stellar Testnet RPC transaction inspection, SEP-41 transfer verification, and account/contract readiness checks.
- `src/receipt-recording.ts`: builds receipts from MPP payment events and enriches them with on-chain payer/ledger/fee payer/asset metadata.
- `src/relayer.ts`: validates passkey relayer payloads and normalizes OpenZeppelin Channels responses for Smart Account Kit.
- `src/amounts.ts`: exact 7-decimal USDC parsing and formatting.
- `src/seller.ts`: libSQL seller profile and one-way API-key hashing/rotation.
- `src/console.ts`: console API, CSV, and Stellar Testnet RPC receipt verification.
- `src/admin-token.ts`, `src/setup-client.ts`, `src/demo-client.ts`, `src/console-client.ts`: browser setup, demo, console, and optional admin-token handling.
- `src/stellar-helper.ts`: lazy Stellar wallet-kit integration, account lookup, signing, and explorer helpers.
- `src/receipt-log.ts`: libSQL receipt history with recipient filtering, metadata backfill, and legacy row migration.
- `src/cli.ts`: Testnet-only seller config initializer.
- `src/mcp-server.ts` / `src/mcp-buyer.ts`: local stdio MCP server and paid MCP buyer.
- `src/groq-agent.ts`: optional Groq tool-calling buyer with local policy checks.
- `src/channel-server.ts` / `src/channel-buyer.ts`: experimental local-only Testnet MPP session example.
- `scripts/build-public.mjs`: builds static pages and copies browser bundles to `public/` for Vercel.

Commands: `npm run dev`, `npm run build`, `npm start`, `npm run buyer`, `npm run mcp-buyer`, `npm run groq-agent -- "Count these words"`, `npm run session`, `npm run session-buyer`, `npm test`, `npm run typecheck`, `npm run test:e2e`, and `npm run doctor`.

## Security and limitations

- `.env` is ignored by Git; `.env.example` contains placeholders only. Never paste a seed phrase or secret key into the setup form.
- The `/setup` page can add the seller's USDC trustline through the connected Stellar wallet. The private key remains inside Varial or another configured wallet module; Trajan-Orbit receives only the address and signed transaction.
- Cash-out is non-custodial: the seller secret remains in the wallet extension. Testnet USDC and XLM have no real-world value.
- Seller API keys are generated and rotated and stored as hashes; they authenticate `/api/seller/*` and `/api/setup/rotate-key` endpoints. The full key is intentionally shown only once and cannot be recovered from the database; a saved seller can be removed with **Start fresh** / `POST /api/setup/reset` to issue a new key. The setup and console APIs do not implement full multi-user account login; local mode binds to loopback by default. For public Vercel hosting, set `ORBIT_ADMIN_TOKEN`, enable Vercel Deployment Protection where appropriate, and add rate limits before treating it as a public service. State-changing endpoints also reject mismatched browser `Origin` headers.
- Buyer policy is enforced client-side before signing (network, Testnet USDC asset contract/issuer, recipient allowlist, per-call limit, task budget, URL allowlist, and MCP tool allowlist). MCP server and buyers reject non-Testnet networks; the MCP server shares the seller profile and receipt database with the HTTP server.
- HTTP and MCP MPP Charge replay state is durable in libSQL/Turso using compare-and-set updates, so it survives restarts and is shared across Vercel Function instances. The experimental channel session path remains memory-backed and local-only; it needs a durable atomic store before production use.
- The Smart Account Kit integration is unaudited; use it only with Testnet balances and small values. The relayer API key remains server-side; passkey private credentials remain in the browser authenticator.
- Hosted validation in this repository covers automated tests and local Vercel routing emulation (`vercel dev` with the built function/static layout); a live production deployment requires your Vercel and Turso credentials and should be checked with the steps in **Deploy on Vercel**.
- This project has not been audited. Do not use it to move real funds.

## References

- [MPP on Stellar](https://developers.stellar.org/docs/build/agentic-payments/mpp)
- [Stellar MPP Charge Guide](https://developers.stellar.org/docs/build/agentic-payments/mpp/charge-guide)
- [Varial wallet SDK](https://docs.varialwallet.com/)
- [Stellar Testnet RPC](https://developers.stellar.org/docs/data/apis/rpc)
- [Vercel Functions](https://vercel.com/docs/functions)
- [Vercel project configuration](https://vercel.com/docs/project-configuration/vercel-json)
- [Turso libSQL](https://docs.turso.tech/)
