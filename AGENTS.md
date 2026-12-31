# AGENTS.md — Trajan-Orbit

Trajan-Orbit is a Stellar Testnet-only pay-per-call seller, buyer, MCP, and receipt-verification demo using the official Stellar MPP **Charge** flow with Testnet USDC (SAC). It runs locally on Node.js with SQLite/libSQL and deploys to Vercel with Turso/libSQL for full feature parity.

## Quick start for judges / new clones (local)

Requirements: Node.js 22.12 or later.

```sh
npm install
npm run setup:testnet
npm run init -- --recipient G_YOUR_SELLER_PUBLIC_KEY --price 0.01
# Edit .env: set STELLAR_SECRET to the BUYER S... secret. Never put the seller secret in .env.
npm run doctor
npm run dev
```

**One command that starts the local seller and demo:**

```sh
npm run dev
```

Open `http://127.0.0.1:3001`. Use `/setup` to create/connect the seller, `/demo` to run the paid agent call, and `/orbit` to inspect receipts, verify transactions, and test cash-out.

## Vercel deployment (full feature parity)

The repo includes everything needed for Vercel:

- `vercel.json` — `npm run build`, output `public/`, Fluid compute, `api/index.js` `maxDuration: "max"`, rewrites `/api/*`, `/orbit/api/*`, `/mcp` to the single function.
- `api/index.js` + `src/vercel-handler.ts` — Web Standard `{ fetch }` entrypoint with lazy runtime singleton and original-path restoration after rewrites.
- `src/app.ts` — shared async runtime used by both local Node and Vercel (HTTP + hosted MCP, setup/auth, console, relayer proxy, demo buyer, receipt persistence).
- `src/database.ts`, `src/mpp-store.ts` — Turso/libSQL persistence and durable atomic MPP replay state; refuses local-file SQLite when `VERCEL=1`.
- `scripts/build-public.mjs` — compiles/copies static pages and browser bundles to `public/`, `dist/` for local built server.

Steps:

1. Create a Turso database and get `TURSO_DATABASE_URL` (`libsql://...`) and `TURSO_AUTH_TOKEN`.
2. Import this repo in Vercel (or `vercel link`), set the server-side env vars below for Production/Preview, then deploy (`vercel --prod`). Vercel runs `npm run build`; do not set `PORT`, `HOST`, or local `RECEIPT_DB` there.
3. Open `https://YOUR-PROJECT.vercel.app/setup`. If using `ORBIT_ADMIN_TOKEN`, enter it there first, then create/save the seller and copy the API key once. Run `/demo` and `/orbit` to verify full parity. A saved seller profile persists in Turso; use **Start fresh** on `/setup` (`POST /api/setup/reset`, admin-token gated when configured) to remove it and issue a fresh API key. Existing receipts are kept.
4. Hosted MCP is at `https://YOUR-PROJECT.vercel.app/mcp` (Streamable HTTP `POST`). Local CLI buyers can target it with `MCP_SERVER_URL`, `SELLER_URL`, `BUYER_ALLOWED_URLS`, and `BUYER_ALLOWED_RECIPIENT`.

Required Vercel env vars: `STELLAR_NETWORK=testnet`, `MPP_SECRET_KEY`, `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `STELLAR_RECIPIENT` (fallback/seller), `STELLAR_SECRET` (buyer Testnet secret for embedded demo, server-side only), `PRICE_PER_CALL`.

Recommended/optional Vercel env vars: `ORBIT_ADMIN_TOKEN` (protects `/api/setup`, `/api/demo/pay`, `/api/passkey/send` when set; generate with `openssl rand -hex 32`), `MPP_REALM`, `PRIVATE_RELAYER_BASE_URL` + `PRIVATE_RELAYER_API_KEY` (passkey deploy/cash-out), `FEE_PAYER_SECRET`, buyer policy overrides, `GROQ_*`.

The experimental MPP session demo (`src/channel-server.ts`, `npm run session`, `CHANNEL_*`) remains memory-backed and local-only; it is not part of the Vercel function.

## Testnet accounts and funding

- `npm run setup:testnet` generates separate buyer and seller Stellar Testnet keys and funds them with Testnet XLM via Friendbot. It does not fund USDC.
- Fund the **buyer** `G...` address with Testnet USDC from the Circle faucet: https://faucet.circle.com/ (select **Stellar Testnet**).
- A classic seller wallet needs a Testnet USDC trustline; add it in `/setup` or Stellar Lab. Passkey smart-account sellers hold USDC directly as an SAC balance.
- Passkey seller deployment and cash-out require server-only relayer credentials:
  - `PRIVATE_RELAYER_BASE_URL=https://channels.openzeppelin.com/testnet`
  - `PRIVATE_RELAYER_API_KEY=<Testnet relayer key>`
- Never reuse Testnet keys on mainnet and never commit `.env`.

## Environment variables

All configuration lives in local `.env` (gitignored) or Vercel server-side environment variables. `.env.example` contains placeholders only.

| Variable | Purpose |
|---|---|
| `STELLAR_NETWORK` | Must be `testnet`; mainnet values are rejected. |
| `STELLAR_RECIPIENT` | Seller Testnet `G...`/`C...` address (fallback/legacy if a seller profile is saved in `/setup`). |
| `STELLAR_SECRET` | **Buyer** Testnet secret (`S...`) for the deterministic buyer and embedded demo; keep server-side. |
| `MPP_SECRET_KEY` | Random MPP server secret, at least 32 characters. Generate with `openssl rand -hex 32`. |
| `PORT` / `HOST` | Local HTTP port (`3001`) / bind address (`127.0.0.1`). Do not set on Vercel. |
| `PRICE_PER_CALL` | Default Testnet USDC price, defaults to `0.01`; seller profile price overrides it. |
| `RECEIPT_DB` | Local SQLite/libSQL file, defaults to `.trajan-orbit/receipts.db`. Use Turso env vars on Vercel. |
| `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN` | Hosted libSQL/Turso database URL and token. Required on Vercel. |
| `ORBIT_ADMIN_TOKEN` | Optional hosted admin token for setup, live demo, and passkey relayer endpoints; enter on `/setup`. Recommended for public deployments. |
| `MPP_REALM` | Optional stable MPP realm/host; Vercel falls back to `VERCEL_URL`. |
| `SELLER_URL` | Buyer target URL, defaults to `http://127.0.0.1:3001/api/premium`. |
| `BUYER_ALLOWED_URLS` | Comma-separated buyer URL allowlist; defaults to `SELLER_URL`. |
| `BUYER_ALLOWED_RECIPIENT` / `BUYER_ALLOWED_RECIPIENTS` | Allowed seller recipient(s). Explicit values override the saved seller profile; otherwise buyers default to the database seller address, then `STELLAR_RECIPIENT`. |
| `BUYER_ALLOWED_NETWORK` | Must be `stellar:testnet` (default). |
| `BUYER_ALLOWED_ASSET_CODE` / `BUYER_ALLOWED_ASSET_ISSUER` / `BUYER_ALLOWED_ASSET_CONTRACT` | Buyer asset pinning; defaults to Testnet USDC. Other assets are rejected. |
| `BUYER_ALLOWED_TOOLS` | Comma-separated MCP tool allowlist; MCP buyers default to `word_count`. |
| `BUYER_MAX_PER_CALL` | Per-call USDC cap, defaults to `0.05`. |
| `BUYER_TASK_BUDGET` | Total task USDC budget, defaults to `0.10`. |
| `MPP_MODE` | Buyer mode: `pull` (default) or `push`. |
| `FEE_PAYER_SECRET` | Optional Testnet server fee payer for sponsored MPP pull payments. |
| `PRIVATE_RELAYER_BASE_URL` / `PRIVATE_RELAYER_API_KEY` | Server-only OpenZeppelin Testnet Channels relayer config for passkey deployment and cash-out (works on Vercel Functions). |
| `MCP_SERVER_URL` | Optional hosted Streamable HTTP MCP URL for `npm run mcp-buyer`/`groq-agent`; otherwise those use local stdio. |
| `GROQ_API_KEY` / `GROQ_MODEL` | Optional Groq MCP-agent mode; not needed for the deterministic demo. |
| `CHANNEL_CONTRACT`, `COMMITMENT_PUBKEY`, `COMMITMENT_SECRET`, `SIGNER_SECRET`, `SESSION_PRICE_PER_CALL`, `SESSION_SELLER_URL` | Optional experimental Testnet MPP session demo. Local-only; keep secrets local. |

## Commands

```sh
npm run dev          # start local server + build static/browser assets (the demo command)
npm run build        # compile TypeScript, bundle browser JS, build public/ + dist/ assets
npm start            # run built local server from dist/ (after npm run build)
npm test             # unit/integration tests
npm run typecheck    # tsc --noEmit
npm run doctor       # validate local config and Testnet account funding/trustlines
npm run buyer        # deterministic HTTP buyer
npm run mcp-buyer    # deterministic MCP buyer (stdio locally, Streamable HTTP with MCP_SERVER_URL)
npm run groq-agent   # optional Groq tool-calling buyer
npm run test:e2e     # live Testnet HTTP payment + receipt verification
npm run init -- --recipient G... --price 0.01
```

`npm run test:e2e` requires a funded buyer with Testnet USDC and a live seller recipient. Stellar RPC can be transiently slow; retry the command if verification times out.

## Verification evidence

Stellar Testnet only. No custom Soroban contract is deployed; the payment asset is the official Testnet USDC SAC:

- Testnet USDC SAC: `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`
- USDC issuer: `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`

Real verified Testnet payments (0.01 USDC each; seller `GDBEBQM24U2SJU62PNFYSI63IMF26FWXAUU5LMSQ5U5WG46DJ53ASRAC`):

- HTTP `/api/premium`: `8147e1f7018beba94e403674b2ef03911ae299b0e9943ac0d2e3d83897b0ec5a` (ledger `6535906`)
- MCP `/mcp/word_count`: `754c192f1a1ad00c9645fc21ec4b2bcbf83327b66051c3ba7119a1c89067c895` (ledger `6535912`)
- Earlier HTTP payment: `8ed9c25be3c367d1eac2a6e8d05cc196bd9b61045cf7fc033f1bf1d70951644e` (ledger `6535675`)
- Earlier MCP payment: `1a1da943c334414ea3faab181f3b2bc86ff4c100072cdb54b57a28045061f45f` (ledger `6535718`)

Explorer base: `https://stellar.expert/explorer/testnet/tx/<hash>`.

## Product and security constraints for code changes

- **Stellar Testnet only.** Never enable mainnet or store mainnet secrets.
- **Never commit secrets or print `.env` contents.** `.env` is gitignored; keep `.env.example` as placeholders. On Vercel, secrets stay server-side; never expose them via public/browser env prefixes.
- **Use the official Stellar MPP Charge flow.** Do not invent a competing payment protocol or trust client-submitted transaction hashes without on-chain verification.
- **Buyer policy must fail closed before signing:** exact `stellar:testnet`, Testnet USDC code/issuer/SAC, recipient allowlist, URL/tool allowlist, per-call cap, and task budget.
- **Receipts are recorded only after successful settlement** and should be verified against Stellar Testnet RPC for status, contract, recipient, and exact amount.
- **Replay protection must stay durable and atomic:** HTTP/MCP Charge uses the libSQL compare-and-set `mpp_store` in `src/mpp-store.ts`; do not replace it with memory state on Vercel. The experimental channel path remains local-only until it has durable atomic state.
- **Seller API keys** are stored as hashes and shown only once; `/api/seller/me`, `/api/seller/receipts`, and `/api/setup/rotate-key` require authentication (rotation also accepts `ORBIT_ADMIN_TOKEN` when configured). Never expose credential IDs in unauthenticated APIs. The saved single-seller profile can be removed via **Start fresh** / `POST /api/setup/reset` (requires `{"confirm":"reset-seller"}` and admin auth when configured) to issue a fresh key; receipts are retained.
- **State-changing endpoints** (`/api/setup`, `/api/setup/reset`, `/api/passkey/send`, `/api/demo/pay`) reject mismatched browser `Origin` headers. On public Vercel deployments, use `ORBIT_ADMIN_TOKEN` (entered on `/setup`) and/or Vercel Deployment Protection; the app is a single-seller demo, not a multi-tenant service. `ORBIT_ADMIN_TOKEN` gates setup, reset, demo/pay, and the relayer proxy via header or same-site cookie.
- **Relayer API keys stay server-side** behind `/api/passkey/send`; the browser sends only `{func, auth}` or `{xdr}`.
- **No local-file DB on Vercel.** `VERCEL=1` fails closed unless `TURSO_DATABASE_URL` or a remote `RECEIPT_DB` URL is configured.
- Keep README/UI claims honest about what is tested, Testnet-only behavior, and remaining limitations. Live production deployment requires the user's Vercel/Turso credentials; local `vercel dev` routing emulation and automated tests are the verification in this workspace.

## Key files

- `src/app.ts` — shared async Hono runtime: HTTP `/api/premium`, hosted `/mcp`, setup/auth, console, relayer proxy, demo buyer, receipt recording.
- `src/server.ts` — local Node server wrapper.
- `src/vercel-handler.ts` / `api/index.js` / `vercel.json` — Vercel entrypoint, rewrite path restoration, build/routing config.
- `src/database.ts` / `src/mpp-store.ts` — libSQL/Turso resolution, Vercel guard, durable MPP CAS store.
- `src/payments.ts` / `src/mcp-tools.ts` / `src/mcp-transport.ts` — shared MPP HTTP/MCP handlers, MCP tool server, remote/local client transport.
- `src/policy.ts` — buyer spend policy and challenge authorization.
- `src/buyer.ts`, `src/mcp-buyer.ts`, `src/groq-agent.ts` — paid HTTP/MCP buyers.
- `src/mcp-policy.ts` — policy enforcement and MCP receipt validation.
- `src/mcp-server.ts` — local stdio MCP server.
- `src/seller.ts`, `src/receipt-log.ts`, `src/receipt-recording.ts`, `src/stellar-tx.ts` — seller profile, API-key hashing, receipt persistence/verification.
- `src/console.ts`, `src/console-client.ts`, `src/setup-client.ts`, `src/stellar-helper.ts`, `src/admin-token.ts` — console API, passkey/Varial setup, cash-out, optional admin token.
- `src/testnet-constants.ts`, `src/amounts.ts` — pinned Testnet USDC constants and exact amount handling.
- `scripts/build-public.mjs` — static `public/` and `dist/` asset build.
- `test/` — unit/integration tests covering policy, malformed/wrong-network/duplicate failures, receipts, relayer proxy, server auth, libSQL persistence, durable MPP CAS, Vercel rewritten paths, hosted MCP, and admin protection.

See `README.md` for the full product walkthrough, Vercel deployment steps, and security limitations.
