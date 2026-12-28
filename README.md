# Trajan-Orbit

A standalone Stellar-native project for pay-per-call APIs and agent payments. This first vertical slice is a paid HTTP endpoint and deterministic buyer using Stellar MPP **Charge** on testnet.

## Current status

- Implemented: Hono seller endpoint, MPP 402 challenge/charge flow, deterministic HTTP buyer, paid MCP tool server/buyer, optional Groq agent mode, SQLite receipt logging, seller console/CSV export, setup CLI, mainnet/testnet configuration, automated tests, and testnet end-to-end script.
- No LLM key is needed for this payment demo. The buyer needs a funded Stellar testnet account and its secret key locally.
- Testnet demo only. Never put mainnet keys or meaningful funds in this project.

## Requirements

- Node.js 22.12 or later.
- Stellar Testnet accounts for the buyer and seller.
- Testnet XLM for network fees and testnet USDC; the seller account needs a USDC trustline.

## How to run

1. Install dependencies and make a local env file:

   ```sh
   npm install
   cp .env.example .env
   ```

2. Create separate buyer and seller accounts at [Stellar Lab](https://lab.stellar.org/account/create). Fund them with testnet XLM using the [Stellar Lab testnet fund page](https://lab.stellar.org/account/fund). Add a USDC trustline to the seller account; fund the buyer with testnet USDC from the [Circle faucet](https://faucet.circle.com/) by selecting **Stellar Testnet**. The buyer needs enough USDC for the displayed per-call price.

3. Set these values in `.env`:
   - `STELLAR_RECIPIENT`: seller public key (`G...`).
   - `STELLAR_SECRET`: buyer secret key (`S...`).
   - `MPP_SECRET_KEY`: a long random server secret. Generate one locally, for example with `openssl rand -hex 32`.
   - `PORT` and `SELLER_URL` can keep their example values.

4. Start the seller in one terminal:

   ```sh
   npm run dev
   ```

5. In a second terminal, make the paid request:

   ```sh
   npm run buyer
   ```

The buyer handles the MPP `402 Payment Required` challenge, signs the Stellar Soroban asset transfer, and retries the request. In default **pull** mode, the server broadcasts the signed transaction. On success, the buyer prints the paid response and payment progress; the server charges 0.01 testnet USDC per request.

To create funded testnet accounts automatically, run:

```sh
npm run setup:testnet
```

This uses Friendbot for testnet XLM. It does not receive or store USDC; add a USDC trustline for the seller and fund the buyer through Stellar Lab/Circle as described below. Never use the generated secrets on mainnet.

## Environment variables

| Name | Used by | Purpose |
|---|---|---|
| `STELLAR_RECIPIENT` | Seller | Stellar public key receiving testnet USDC. |
| `MPP_SECRET_KEY` | Seller | Secret used by the MPP server to authenticate payment credentials. |
| `PORT` | Seller | HTTP port; defaults to `3001`. |
| `PRICE_PER_CALL` | Seller | Testnet USDC price; defaults to `0.01`. |
| `STELLAR_SECRET` | Buyer | Testnet buyer secret key. Keep it local and never commit it. |
| `SELLER_URL` | Buyer | Paid endpoint URL; defaults to `http://localhost:3001/api/premium`. |
| `STELLAR_NETWORK` | Seller and buyer | `testnet` or `mainnet`; defaults to testnet. |
| `RECEIPT_DB` | Seller | SQLite receipt database path. |
| `GROQ_API_KEY` | Groq agent | Optional Groq API key; never commit it. |
| `GROQ_MODEL` | Groq agent | Optional tool-calling model name. |
| `MPP_MODE` | Seller/buyer | `pull` (default) or `push`. |
| `FEE_PAYER_SECRET` | Seller | Optional Stellar secret that pays network fees for sponsored pull payments. |
| `CHANNEL_CONTRACT` | Session seller/buyer | Deployed C... one-way-channel contract. |
| `COMMITMENT_PUBKEY` | Session seller | 64-byte hex ed25519 public key. |
| `COMMITMENT_SECRET` | Session buyer | 64-byte hex ed25519 commitment seed; never commit it. |
| `SIGNER_SECRET` | Session seller | S... key paying close-transaction fees. |
| `SESSION_PRICE_PER_CALL` | Session seller | Cumulative USDC amount per request. |

## Architecture

- `src/server.ts` exposes `/api/premium`, returns an MPP payment challenge when unpaid, validates/settles the charge through the official Stellar MPP SDK, then returns the protected result with a receipt.
- `src/buyer.ts` is deterministic: it makes one configured request and lets the official MPP client handle the challenge and payment. It does not call Claude, Groq, or any LLM API.
- `src/mcp-server.ts` exposes a paid `word_count` MCP tool over stdio.
- `src/mcp-buyer.ts` deterministically discovers and pays for the MCP tool.
- `src/groq-agent.ts` optionally uses Groq tool calling with local payment limits and a Stellar wallet.
- `src/receipt-log.ts` stores verifiable payment results in SQLite.
- `src/console.ts` serves `/orbit` and `/orbit/api/receipts(.csv)`.
- `src/cli.ts` initializes testnet or explicitly selected mainnet configuration.
- `src/e2e.ts` starts the seller and runs a real testnet buyer for verification.
- `src/channel-server.ts` exposes an optional MPP session endpoint and server-side close operation.
- `src/channel-buyer.ts` signs two cumulative off-chain commitments for an already deployed channel.
- `@stellar/mpp` supplies Stellar Charge support; `mppx` handles the MPP client/server flow; `@stellar/stellar-sdk` supplies Stellar key handling.

## Commands

- `npm run init -- --recipient G... --network testnet --price 0.01` — create `.env` and local configuration.
- `npm run dev` — start the HTTP seller and console.
- `npm run buyer` — pay for one HTTP resource.
- `npm run mcp-buyer` — discover and call the paid MCP tool.
- `npm run groq-agent -- "Count the words in this sentence"` — optional Groq-driven paid MCP demo.
- `npm run session` — start the optional MPP session/channel server (requires a deployed channel contract).
- `npm run session-buyer` — make two off-chain voucher payments through a pinned testnet channel.
- `npm run test` — run automated unit tests.
- `npm run test:e2e` — run a real testnet HTTP payment against two local processes (requires funded testnet accounts).
- `npm run typecheck` — type-check the source.
- `npm run build` — compile to `dist/`.
- `npm run setup:testnet` — create and fund testnet buyer/seller keypairs with Friendbot.
- `npm run doctor` — check account, XLM, USDC trustline and balance configuration.

## Security and limitations

- `.env` is Git-ignored; `.env.example` contains placeholders only.
- Testnet mode is the default and recommended demo mode. Mainnet mode is implemented, but requires explicit opt-in and real USDC risk.
- The buyer and seller secrets are separate from `GROQ_API_KEY`.
- Charge and session replay/state stores are memory-backed and reset on restart. Session mode requires persistent atomic state and retained highest commitment/signature before public or mainnet use.
- Receipt storage is SQLite local data. The console is local and not authenticated; expose it only on trusted networks.
- This project has not been audited. Follow the [Stellar MPP Charge Guide](https://developers.stellar.org/docs/build/agentic-payments/mpp/charge-guide) before real-value use.

## References

- [Stellar MPP overview](https://developers.stellar.org/docs/build/agentic-payments/mpp)
- [Stellar MPP Charge Guide](https://developers.stellar.org/docs/build/agentic-payments/mpp/charge-guide)
- [Stellar software versions](https://developers.stellar.org/docs/networks/software-versions)
