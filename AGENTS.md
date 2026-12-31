# AGENTS.md — Trajan-Orbit

Trajan-Orbit is a Stellar Testnet-only pay-per-call seller, buyer, MCP, and receipt-verification demo using the official Stellar MPP **Charge** flow with Testnet USDC (SAC).

## Quick start for judges / new clones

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

## Testnet accounts and funding

- `npm run setup:testnet` generates separate buyer and seller Stellar Testnet keys and funds them with Testnet XLM via Friendbot. It does not fund USDC.
- Fund the **buyer** `G...` address with Testnet USDC from the Circle faucet: https://faucet.circle.com/ (select **Stellar Testnet**).
- A classic seller wallet needs a Testnet USDC trustline; add it in `/setup` or Stellar Lab. Passkey smart-account sellers hold USDC directly as an SAC balance.
- Passkey seller deployment and cash-out require server-only relayer credentials:
  - `PRIVATE_RELAYER_BASE_URL=https://channels.openzeppelin.com/testnet`
  - `PRIVATE_RELAYER_API_KEY=<Testnet relayer key>`
- Never reuse Testnet keys on mainnet and never commit `.env`.

## Environment variables

All configuration lives in local `.env` (gitignored). `.env.example` contains placeholders only.

| Variable | Purpose |
|---|---|
| `STELLAR_NETWORK` | Must be `testnet`; mainnet values are rejected. |
| `STELLAR_RECIPIENT` | Seller Testnet `G...` address (fallback/legacy if a seller profile is saved in `/setup`). |
| `STELLAR_SECRET` | **Buyer** Testnet secret (`S...`) for the deterministic buyer and embedded demo; keep local. |
| `MPP_SECRET_KEY` | Random MPP server secret, at least 32 characters. Generate with `openssl rand -hex 32`. |
| `PORT` | HTTP port, defaults to `3001`. |
| `HOST` | Bind address, defaults to `127.0.0.1`. Keep loopback for local demo. |
| `PRICE_PER_CALL` | Default Testnet USDC price, defaults to `0.01`; seller profile price overrides it. |
| `RECEIPT_DB` | SQLite seller profile and receipt database, defaults to `.trajan-orbit/receipts.db`. |
| `SELLER_URL` | Buyer target URL, defaults to `http://127.0.0.1:3001/api/premium`. |
| `BUYER_ALLOWED_URLS` | Comma-separated buyer URL allowlist; defaults to `SELLER_URL`. |
| `BUYER_ALLOWED_RECIPIENT` / `BUYER_ALLOWED_RECIPIENTS` | Allowed seller recipient(s). Explicit values override the saved seller profile; otherwise buyers default to `RECEIPT_DB` seller address, then `STELLAR_RECIPIENT`. |
| `BUYER_ALLOWED_NETWORK` | Must be `stellar:testnet` (default). |
| `BUYER_ALLOWED_ASSET_CODE` / `BUYER_ALLOWED_ASSET_ISSUER` / `BUYER_ALLOWED_ASSET_CONTRACT` | Buyer asset pinning; defaults to Testnet USDC. Other assets are rejected. |
| `BUYER_ALLOWED_TOOLS` | Comma-separated MCP tool allowlist; MCP buyers default to `word_count`. |
| `BUYER_MAX_PER_CALL` | Per-call USDC cap, defaults to `0.05`. |
| `BUYER_TASK_BUDGET` | Total task USDC budget, defaults to `0.10`. |
| `MPP_MODE` | Buyer mode: `pull` (default) or `push`. |
| `FEE_PAYER_SECRET` | Optional Testnet server fee payer for sponsored MPP pull payments. |
| `PRIVATE_RELAYER_BASE_URL` / `PRIVATE_RELAYER_API_KEY` | Server-only OpenZeppelin Testnet Channels relayer config for passkey deployment and cash-out. |
| `GROQ_API_KEY` / `GROQ_MODEL` | Optional Groq MCP-agent mode; not needed for the deterministic demo. |
| `CHANNEL_CONTRACT`, `COMMITMENT_PUBKEY`, `COMMITMENT_SECRET`, `SIGNER_SECRET`, `SESSION_PRICE_PER_CALL`, `SESSION_SELLER_URL` | Optional experimental Testnet MPP session demo. Keep secrets local. |

## Commands

```sh
npm run dev          # start server + bundle browser client (the demo command)
npm run build        # compile TypeScript, bundle browser JS, copy HTML assets to dist/
npm start            # run built server from dist/ (after npm run build)
npm test             # unit/integration tests
npm run typecheck    # tsc --noEmit
npm run doctor       # validate local config and Testnet account funding/trustlines
npm run buyer        # deterministic HTTP buyer
npm run mcp-buyer    # deterministic MCP buyer
npm run groq-agent   # optional Groq tool-calling buyer
npm run test:e2e     # live Testnet HTTP payment + receipt verification
npm run init -- --recipient G... --price 0.01
```

`npm run test:e2e` requires a funded buyer with Testnet USDC and a live seller recipient. Stellar RPC can be transiently slow; retry the command if verification times out.

## Verification evidence

Stellar Testnet only. No custom Soroban contract is deployed; the payment asset is the official Testnet USDC SAC:

- Testnet USDC SAC: `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`
- USDC issuer: `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`

Real verified Testnet payments (0.01 USDC each):

- HTTP `/api/premium`: `8147e1f7018beba94e403674b2ef03911ae299b0e9943ac0d2e3d83897b0ec5a` (ledger `6535906`)
- MCP `/mcp/word_count`: `754c192f1a1ad00c9645fc21ec4b2bcbf83327b66051c3ba7119a1c89067c895` (ledger `6535912`)
- Earlier HTTP payment: `8ed9c25be3c367d1eac2a6e8d05cc196bd9b61045cf7fc033f1bf1d70951644e` (ledger `6535675`)
- Earlier MCP payment: `1a1da943c334414ea3faab181f3b2bc86ff4c100072cdb54b57a28045061f45f` (ledger `6535718`)

Explorer base: `https://stellar.expert/explorer/testnet/tx/<hash>`.

## Product and security constraints for code changes

- **Stellar Testnet only.** Never enable mainnet or store mainnet secrets.
- **Never commit secrets or print `.env` contents.** `.env` is gitignored; keep `.env.example` as placeholders.
- **Use the official Stellar MPP Charge flow.** Do not invent a competing payment protocol or trust client-submitted transaction hashes without on-chain verification.
- **Buyer policy must fail closed before signing:** exact `stellar:testnet`, Testnet USDC code/issuer/SAC, recipient allowlist, URL/tool allowlist, per-call cap, and task budget.
- **Receipts are recorded only after successful settlement** and should be verified against Stellar Testnet RPC for status, contract, recipient, and exact amount.
- **Seller API keys** are stored as hashes; `/api/seller/me`, `/api/seller/receipts`, and `/api/setup/rotate-key` require authentication. Never expose credential IDs in unauthenticated APIs.
- **Local state-changing endpoints** (`/api/setup`, `/api/setup/rotate-key`, `/api/passkey/send`, `/api/demo/pay`) reject mismatched browser `Origin` headers. The app binds to loopback by default and is not a public multi-tenant deployment.
- **Relayer API keys stay server-side** behind `/api/passkey/send`; the browser sends only `{func, auth}` or `{xdr}`.
- Keep README/UI claims honest about what is tested, Testnet-only behavior, and remaining limitations.

## Key files

- `src/server.ts` — Hono seller, MPP charge endpoint, setup/auth/relayer/console endpoints, receipt recording.
- `src/policy.ts` — buyer spend policy and challenge authorization.
- `src/buyer.ts`, `src/mcp-buyer.ts`, `src/groq-agent.ts` — paid HTTP/MCP buyers.
- `src/mcp-policy.ts` — policy enforcement and MCP receipt validation.
- `src/mcp-server.ts` — paid MCP tool server sharing seller profile/receipt DB.
- `src/seller.ts`, `src/receipt-log.ts`, `src/receipt-recording.ts`, `src/stellar-tx.ts` — seller profile, API-key hashing, receipt persistence/verification.
- `src/console.ts`, `src/console-client.ts`, `src/setup-client.ts`, `src/stellar-helper.ts` — seller console, passkey/Varial setup and cash-out.
- `src/testnet-constants.ts`, `src/amounts.ts` — pinned Testnet USDC constants and exact amount handling.
- `test/` — unit and integration tests covering policy, malformed/wrong-network/duplicate failures, receipts, relayer proxy, and server auth.

See `README.md` for the full product walkthrough and security limitations.
