import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Keypair } from '@stellar/stellar-sdk'
import {
  buildReceiptFromPaymentContext,
  recordPaymentReceipt,
} from '../src/receipt-recording.ts'
import { createReceiptLog } from '../src/receipt-log.ts'
import {
  TESTNET_USDC_ISSUER,
  TESTNET_USDC_SAC,
} from '../src/testnet-constants.ts'

const hash = 'b'.repeat(64)
const payer = Keypair.random().publicKey()
const seller = Keypair.random().publicKey()
const feePayer = Keypair.random().publicKey()
const onchainRecipient = Keypair.random().publicKey()

const options = {
  defaultRoute: '/api/premium',
  defaultRecipient: seller,
  fallbackPrice: '0.01',
  network: 'stellar:testnet',
}

const context = (overrides: Record<string, unknown> = {}) => ({
  challenge: {
    id: 'challenge-1',
    request: {
      amount: '100000',
      currency: TESTNET_USDC_SAC,
      recipient: seller,
    },
  },
  credential: { source: `did:pkh:stellar:testnet:${payer}` },
  receipt: {
    reference: hash,
    timestamp: '2026-12-29T12:00:00.000Z',
  },
  request: {
    amount: '100000',
    currency: TESTNET_USDC_SAC,
    recipient: seller,
  },
  ...overrides,
})

test('buildReceiptFromPaymentContext enriches receipts with verified on-chain metadata', async () => {
  let inspectedHash = ''
  const row = await buildReceiptFromPaymentContext(
    context({ input: new Request('https://seller.example/api/premium?x=1', { method: 'GET' }) }),
    {
      ...options,
      inspectTransaction: async (txHash) => {
        inspectedHash = txHash
        return {
          txHash,
          status: 'SUCCESS',
          successful: true,
          ledger: 4242,
          feeBump: true,
          feePayer,
          functionName: 'transfer',
          currency: TESTNET_USDC_SAC,
          from: payer,
          to: onchainRecipient,
          amountStroops: 250_000n,
        }
      },
    },
  )
  assert.equal(inspectedHash, hash)
  assert.deepEqual(row, {
    challenge_id: 'challenge-1',
    tx_hash: hash,
    payer,
    amount: '0.025',
    currency: 'USDC',
    asset_issuer: TESTNET_USDC_ISSUER,
    asset_contract: TESTNET_USDC_SAC,
    recipient: onchainRecipient,
    route: '/api/premium',
    http_method: 'GET',
    network: 'stellar:testnet',
    ledger: 4242,
    fee_payer: feePayer,
    created_at: '2026-12-29T12:00:00.000Z',
  })
})

test('buildReceiptFromPaymentContext keeps MCP fallback route for synthetic mcp:// requests', async () => {
  const row = await buildReceiptFromPaymentContext(
    context({
      input: new Request('mcp://request/sdk', { method: 'POST' }),
      request: { amount: '100000', currency: TESTNET_USDC_SAC, recipient: seller },
    }),
    {
      defaultRoute: '/mcp/word_count',
      httpMethod: 'MCP',
      defaultRecipient: seller,
      fallbackPrice: '0.01',
      inspectTransaction: async (txHash) => ({
        txHash,
        status: 'SUCCESS',
        successful: true,
        ledger: 7,
        feeBump: false,
        feePayer: payer,
        functionName: 'transfer',
        currency: TESTNET_USDC_SAC,
        from: payer,
        to: seller,
        amountStroops: 100_000n,
      }),
    },
  )
  assert.equal(row?.route, '/mcp/word_count')
  assert.equal(row?.http_method, 'MCP')
  assert.equal(row?.ledger, 7)
  assert.equal(row?.recipient, seller)
})

test('buildReceiptFromPaymentContext uses MPP fallback data when RPC enrichment fails', async () => {
  const row = await buildReceiptFromPaymentContext(
    context({
      request: { amount: '100000', currency: TESTNET_USDC_SAC, recipient: seller },
    }),
    {
      ...options,
      inspectTransaction: async () => {
        throw new Error('RPC unavailable')
      },
    },
  )
  assert.equal(row?.payer, payer)
  assert.equal(row?.amount, '0.01')
  assert.equal(row?.currency, 'USDC')
  assert.equal(row?.asset_issuer, TESTNET_USDC_ISSUER)
  assert.equal(row?.asset_contract, TESTNET_USDC_SAC)
  assert.equal(row?.recipient, seller)
  assert.equal(row?.ledger, null)
  assert.equal(row?.fee_payer, null)
  assert.equal(row?.route, '/api/premium')
  assert.equal(row?.http_method, 'MCP')
})

test('buildReceiptFromPaymentContext falls back to challenge request and ignores failed RPC status', async () => {
  const row = await buildReceiptFromPaymentContext(
    {
      challenge: {
        id: 'challenge-no-request',
        request: { amount: '150000', currency: TESTNET_USDC_SAC, recipient: seller },
      },
      receipt: { reference: hash },
    },
    {
      ...options,
      inspectTransaction: async (txHash) => ({
        txHash,
        status: 'FAILED',
        successful: false,
        feeBump: false,
      }),
    },
  )
  assert.equal(row?.challenge_id, 'challenge-no-request')
  assert.equal(row?.amount, '0.015')
  assert.equal(row?.currency, 'USDC')
  assert.equal(row?.recipient, seller)
  assert.equal(row?.ledger, null)
  assert.equal(row?.payer, null)
  assert.equal(row?.network, 'stellar:testnet')
})

test('buildReceiptFromPaymentContext preserves non-USDC asset contracts and skips missing hashes', async () => {
  const otherContract = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
  const row = await buildReceiptFromPaymentContext(
    context({
      request: { amount: '500000', currency: otherContract, recipient: seller },
      challenge: { id: 'xlm', request: { amount: '500000', currency: otherContract, recipient: seller } },
    }),
    {
      ...options,
      inspectTransaction: async (txHash) => ({
        txHash,
        status: 'SUCCESS',
        successful: true,
        ledger: 8,
        feeBump: false,
        feePayer: payer,
        functionName: 'transfer',
        currency: otherContract,
        from: payer,
        to: seller,
        amountStroops: 500_000n,
      }),
    },
  )
  assert.equal(row?.currency, otherContract)
  assert.equal(row?.asset_contract, otherContract)
  assert.equal(row?.asset_issuer, null)
  assert.equal(row?.amount, '0.05')

  assert.equal(await buildReceiptFromPaymentContext({ receipt: {} }, options), null)
  assert.equal(await buildReceiptFromPaymentContext({ receipt: { reference: '   ' } }, options), null)
})

test('recordPaymentReceipt persists idempotently through the receipt log', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'trajan-orbit-recording-'))
  const log = await createReceiptLog(join(directory, 'receipts.db'))
  const inspectTransaction = async (txHash: string) => ({
    txHash,
    status: 'SUCCESS',
    successful: true,
    ledger: 99,
    feeBump: false,
    feePayer,
    functionName: 'transfer',
    currency: TESTNET_USDC_SAC,
    from: payer,
    to: seller,
    amountStroops: 100_000n,
  })
  const ctx = context({ input: new Request('http://127.0.0.1:3001/api/premium', { method: 'GET' }) })
  const first = await recordPaymentReceipt(log, ctx, { ...options, inspectTransaction })
  await recordPaymentReceipt(log, ctx, { ...options, inspectTransaction })
  assert.equal(first?.tx_hash, hash)
  assert.equal((await log.list()).length, 1)
  assert.equal((await log.list())[0]!.amount, '0.01')
  assert.equal((await log.list())[0]!.ledger, 99)
  log.close()
  rmSync(directory, { recursive: true, force: true })
})
