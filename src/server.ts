import { serve } from '@hono/node-server'
import { USDC_SAC_MAINNET, USDC_SAC_TESTNET } from '@stellar/mpp'
import { stellar } from '@stellar/mpp/charge/server'
import { Hono } from 'hono'
import { Mppx, Store } from 'mppx/server'
import { createReceiptLog } from './receipt-log.js'
import { createConsole } from './console.js'
import { Keypair } from '@stellar/stellar-sdk'
import { readFileSync } from 'node:fs'

const recipient = process.env.STELLAR_RECIPIENT
const mppSecretKey = process.env.MPP_SECRET_KEY
const port = Number(process.env.PORT ?? 3001)
const price = process.env.PRICE_PER_CALL ?? '0.01'
const network = process.env.STELLAR_NETWORK === 'mainnet' ? 'mainnet' : 'testnet'
const currency = network === 'mainnet' ? USDC_SAC_MAINNET : USDC_SAC_TESTNET
const networkId = network === 'mainnet' ? 'stellar:pubnet' : 'stellar:testnet'
const explorerBase = network === 'mainnet' ? 'https://stellar.expert/explorer/public/tx/' : 'https://stellar.expert/explorer/testnet/tx/'
const receiptLog = createReceiptLog(process.env.RECEIPT_DB ?? '.trajan-orbit/receipts.db')

const LANDING_PAGE = readFileSync(new URL('./landing.html', import.meta.url), 'utf8')

if (!recipient || !recipient.startsWith('G')) {
  throw new Error('Set STELLAR_RECIPIENT to a Stellar testnet public key (G...).')
}

if (!mppSecretKey || mppSecretKey.length < 32) {
  throw new Error('Set MPP_SECRET_KEY to a random secret at least 32 characters long.')
}

const feePayerSecret = process.env.FEE_PAYER_SECRET
const feePayer = feePayerSecret
  ? { envelopeSigner: Keypair.fromSecret(feePayerSecret) }
  : undefined

const payments = Mppx.create({
  secretKey: mppSecretKey,
  methods: [
    stellar.charge({
      recipient,
      currency,
      network: networkId,
      store: Store.memory(),
      ...(feePayer ? { feePayer } : {}),
    }),
  ],
})

const app = new Hono()

app.get('/', (context) => context.html(LANDING_PAGE))

app.get('/api/premium', async (context) => {
  const result = await payments.charge({
    amount: price,
    description: 'Trajan-Orbit premium API demo',
  })(context.req.raw)

  if (result.status === 402) {
    const challenge = result.challenge
    return new Response(await challenge.text(), {
      status: challenge.status,
      headers: challenge.headers,
    })
  }

  return result.withReceipt(
    Response.json({
      service: 'Trajan-Orbit premium API',
      message: 'Payment verified. Here is the paid response.',
      network: networkId,
      deliveredAt: new Date().toISOString(),
    }),
  )
})

payments.on('payment.success', (context) => {
  const input = context.input
  let route = '/api/premium'
  if (input instanceof Request) {
    route = new URL(input.url).pathname
  }
  receiptLog.insert({
    challenge_id: String(context.challenge.id),
    tx_hash: context.receipt.reference,
    amount: String(context.request.amount ?? price),
    currency: String(context.request.currency ?? 'USDC'),
    recipient,
    route,
    http_method: input instanceof Request ? input.method : 'MCP',
    network: networkId,
    ledger: null,
    fee_payer: null,
    payer: null,
    created_at: context.receipt.timestamp ?? new Date().toISOString(),
  })
})

app.route('/orbit', createConsole(receiptLog, {
  network: networkId,
  recipient,
  currency: 'USDC',
  price,
  explorerBase,
}))

const server = serve({ fetch: app.fetch, port })
console.log(`Trajan-Orbit seller listening at http://localhost:${port}`)
console.log(`Paid endpoint: http://localhost:${port}/api/premium (${price} testnet USDC per call)`)
console.log(`Active network: ${networkId}`)

server.on('error', (error) => {
  console.error('Seller server error:', error)
  process.exitCode = 1
})
