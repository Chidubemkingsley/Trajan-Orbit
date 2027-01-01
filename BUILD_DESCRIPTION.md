# Trajan-Orbit — Build Description

**Hosted demo:** https://trajan-orbit.vercel.app  
**Source:** https://github.com/Chidubekingsley/Trajan-Orbit  
**Network:** Stellar Testnet only (`stellar:testnet`)  
**Payment rail:** Official Stellar MPP Charge flow with Testnet USDC (SAC)

---

## 1. The problem

AI agents can call APIs and tools, but paying for those calls still depends on human-oriented billing: subscriptions, invoices, signup accounts, API-key provisioning, and credit cards. That breaks down when an autonomous agent just needs one result and needs to pay for it programmatically.

Trajan-Orbit makes paid API and MCP tool calls work for agents:

- **Sellers/builders** can turn an API or MCP tool into a paid endpoint without building billing infrastructure.
- **Agents/buyers** can automatically handle a `402 Payment Required` challenge, verify the seller and price against a local spend policy, pay in Testnet USDC, and receive the result.
- **Sellers** get proof of settlement, verifiable receipts, CSV export, and non-custodial cash-out.

On Stellar, MPP Charge gives agents a machine-readable payment request; Trajan-Orbit wraps that into an end-to-end seller and buyer experience.

---

## 2. How it works

1. A seller opens `/setup`, creates or connects a Stellar Testnet wallet (passkey smart account or classic Varial G-address), sets a price, and creates a seller profile.
2. Orbit creates a one-time seller API key. Only its hash is stored in libSQL/Turso.
3. An agent requests `GET /api/premium` or calls the MCP tool `word_count` at `/mcp`.
4. The server responds with a Stellar MPP `402 Payment Required` challenge priced in Testnet USDC.
5. The buyer checks a fail-closed spend policy before signing:
   - exact `stellar:testnet` network
   - Testnet USDC code, issuer, and SAC contract
   - allowed seller recipient(s)
   - allowed URL or MCP tool
   - per-call cap and total task budget
6. The buyer signs a Soroban USDC SAC transfer and retries the request with the MPP payment credential.
7. The server validates settlement and returns the paid response plus a receipt.
8. Receipts are persisted and visible in `/orbit`, where anyone can verify the transaction against Stellar Testnet RPC and inspect status, recipient, amount, ledger, payer, and fee payer.
9. MPP Charge replay state is persisted in libSQL using atomic compare-and-set updates, so replay protection survives restarts and works across Vercel Function instances.
10. Sellers can cash out Testnet USDC to another Stellar address using their connected wallet or passkey; the seller's secret never reaches the server.

The same runtime (`src/app.ts`) serves both local Node and Vercel. On Vercel, static pages are served from `public/`, and a single Node Function handles `/api/*`, `/orbit/api/*`, and `/mcp`.

---

## 3. Key features

- **Pay-per-call HTTP endpoint:** `/api/premium` returns an MPP Charge challenge and paid result.
- **Hosted MCP endpoint:** `/mcp` uses Streamable HTTP and exposes a paid `word_count` tool using the MPP MCP transport.
- **Seller setup:** `/setup` supports passkey smart accounts (WebAuthn) and classic Varial wallets, plus API-key creation, rotation, and a **Start fresh** reset flow.
- **One-click live agent demo:** `/demo` runs the real payment flow end-to-end, showing request, `402`, policy check, signing, and delivery.
- **Seller console:** `/orbit` shows live payments, receipts, CSV export, verification, and cash-out.
- **On-chain verification:** `/orbit` verifies receipts against Stellar Testnet RPC for status, function, USDC contract, recipient, and exact amount.
- **Non-custodial cash-out:** classic wallet or passkey-signed SAC transfers; relayer credentials remain server-side.
- **Buyer spend policy:** network, asset, recipient, URL/tool allowlist, per-call cap, and task budget are enforced before signing.
- **Durable replay protection:** libSQL/Turso compare-and-set store for MPP atomic state.
- **Full local and hosted parity:** local Node with SQLite/libSQL, or Vercel with Turso/libSQL.
- **Automated test coverage:** 58 tests covering policy, receipts, verification, relayer proxy, auth, libSQL persistence, replay CAS, Vercel rewrites, hosted MCP, and seller reset/rotation.

### Try the hosted demo

1. Open https://trajan-orbit.vercel.app/setup.
2. Choose **Create passkey seller**, **Sign in with passkey**, or **Connect Varial wallet**, set a price, and create the seller. Copy the API key shown once.
3. To start a fresh seller/key, use **Start fresh** on `/setup`.
4. Open `/demo` and click **Run live payment**.
5. Open `/orbit` to inspect the live receipt, verify the transaction on Stellar Testnet RPC, export CSV, and test cash-out.
6. Hosted MCP is available at `https://trajan-orbit.vercel.app/mcp`. Local CLI buyers can target it with `MCP_SERVER_URL`.

---

## 4. Tech stack

| Layer | Tools / frameworks / APIs |
|---|---|
| Runtime | Node.js 22.12+, TypeScript, ESM |
| Web server | Hono, `@hono/node-server` |
| Stellar payments | Official Stellar MPP Charge (`@stellar/mpp`, `mppx`), Stellar Testnet USDC SAC |
| Stellar SDK | `@stellar/stellar-sdk`, Stellar Testnet RPC (`https://soroban-testnet.stellar.org`) |
| Passkey smart accounts | Smart Account Kit (`smart-account-kit`), WebAuthn credentials, IndexedDB storage |
| Classic wallet | Varial wallet browser integration (`@creit.tech/stellar-wallets-kit`) |
| Relayer | OpenZeppelin Testnet Channels relayer via server-side `/api/passkey/send` proxy |
| Database | `@libsql/client` — local SQLite/libSQL and hosted Turso/libSQL |
| Replay protection | Durable MPP atomic compare-and-set store in `src/mpp-store.ts` |
| Hosted MCP | `@modelcontextprotocol/sdk` Streamable HTTP transport + `mppx` MCP transport |
| Hosting | Vercel Functions (Fluid compute, `api/index.js`, `maxDuration: "max"`), static output in `public/` |
| Browser UI | Static HTML/CSS/JS, esbuild-bundled TypeScript modules |
| Optional agent | Groq SDK tool-calling buyer (`npm run groq-agent`) |
| Testing | Node.js test runner (`node --test`), 58 tests, TypeScript typecheck, build verification |

### Architecture summary

- `src/app.ts` — shared async Hono runtime for HTTP, MCP, setup, console, relayer proxy, and demo.
- `src/server.ts` — local Node wrapper.
- `src/vercel-handler.ts` + `api/index.js` + `vercel.json` — Vercel fetch entrypoint, rewritten-path restoration, build and routing config.
- `src/database.ts`, `src/mpp-store.ts`, `src/seller.ts`, `src/receipt-log.ts` — libSQL persistence, schema initialization, seller keys, receipts, and durable MPP CAS state.
- `src/payments.ts`, `src/mcp-tools.ts`, `src/mcp-transport.ts` — shared MPP HTTP/MCP handlers and MCP transport selection.
- `src/policy.ts`, `src/mcp-policy.ts` — buyer policy enforcement and challenge authorization.
- `src/console.ts`, `src/console-client.ts`, `src/setup-client.ts`, `src/demo-client.ts`, `src/admin-token.ts` — seller console and browser flows.
- `scripts/build-public.mjs` — builds static pages and browser bundles for Vercel.

---

## 5. Hackathon requirements and evidence

### Network and asset

- **Network:** Stellar Testnet only (`stellar:testnet`); mainnet is intentionally rejected.
- **Payment asset:** official Testnet USDC Soroban Asset Contract (SAC):
  - SAC contract: `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`
  - USDC issuer: `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`
- **MPP:** uses the official Stellar MPP Charge flow — no custom competing payment protocol and no custom Soroban contract deployed.

### Verified Testnet payments

Each verified payment was 0.01 Testnet USDC. Seller recipient: `GDBEBQM24U2SJU62PNFYSI63IMF26FWXAUU5LMSQ5U5WG46DJ53ASRAC`.

| Flow | Transaction hash | Ledger | Explorer |
|---|---|---|---|
| HTTP paid endpoint (`GET /api/premium`) | `8147e1f7018beba94e403674b2ef03911ae299b0e9943ac0d2e3d83897b0ec5a` | `6535906` | https://stellar.expert/explorer/testnet/tx/8147e1f7018beba94e403674b2ef03911ae299b0e9943ac0d2e3d83897b0ec5a |
| MCP paid tool (`/mcp/word_count`) | `754c192f1a1ad00c9645fc21ec4b2bcbf83327b66051c3ba7119a1c89067c895` | `6535912` | https://stellar.expert/explorer/testnet/tx/754c192f1a1ad00c9645fc21ec4b2bcbf83327b66051c3ba7119a1c89067c895 |
| Earlier HTTP e2e payment | `8ed9c25be3c367d1eac2a6e8d05cc196bd9b61045cf7fc033f1bf1d70951644e` | `6535675` | https://stellar.expert/explorer/testnet/tx/8ed9c25be3c367d1eac2a6e8d05cc196bd9b61045cf7fc033f1bf1d70951644e |
| Earlier MCP payment | `1a1da943c334414ea3faab181f3b2bc86ff4c100072cdb54b57a28045061f45f` | `6535718` | https://stellar.expert/explorer/testnet/tx/1a1da943c334414ea3faab181f3b2bc86ff4c100072cdb54b57a28045061f45f |

### Judge testing

- Hosted URL: https://trajan-orbit.vercel.app
- No private admin token is required for judging on the hosted Testnet deployment.
- Use `/setup` to create/connect a seller (or **Start fresh**), `/demo` to run the live payment, and `/orbit` to inspect, verify, and test cash-out.
- Hosted MCP endpoint: `https://trajan-orbit.vercel.app/mcp`.

### Honest scope and limitations

- Stellar Testnet only; mainnet is not enabled yet.
- Single-seller demo, not a multi-tenant account system; no full user login.
- Testnet USDC and XLM have no real-world value; do not use with real funds.
- The experimental MPP session/channel scripts (`CHANNEL_*`) remain local-only and memory-backed; the production HTTP/MCP Charge path uses durable libSQL state.
- The project has not been independently audited.
- Live Vercel testing covered automated tests and local `vercel dev` routing emulation; deployed production verification requires the project's Vercel and Turso environment.
