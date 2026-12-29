import { serve } from '@hono/node-server'
import { USDC_SAC_TESTNET } from '@stellar/mpp'
import { stellar } from '@stellar/mpp/charge/server'
import { Hono } from 'hono'
import { Mppx, Store } from 'mppx/server'
import { createConsole } from './console.js'
import { Keypair, rpc, StrKey } from '@stellar/stellar-sdk'
import { Mppx as MppxClient } from 'mppx/client'
import { stellar as stellarClient } from '@stellar/mpp/charge/client'
import { createReceiptLog } from './receipt-log.js'
import { createSellerStore } from './seller.js'
import { readFileSync } from 'node:fs'

const mppSecretKey = process.env.MPP_SECRET_KEY
const port = Number(process.env.PORT ?? 3001)
const price = process.env.PRICE_PER_CALL ?? '0.01'
const currency = USDC_SAC_TESTNET
const networkId = 'stellar:testnet'
const explorerBase = 'https://stellar.expert/explorer/testnet/tx/'
const receiptDb = process.env.RECEIPT_DB ?? '.trajan-orbit/receipts.db'
const receiptLog = createReceiptLog(receiptDb)
const sellerStore = createSellerStore(receiptDb)

const LANDING_PAGE = readFileSync(new URL('./landing.html', import.meta.url), 'utf8')
const SETUP_PAGE = readFileSync(new URL('./setup.html', import.meta.url), 'utf8')
const DEMO_PAGE = readFileSync(new URL('./demo.html', import.meta.url), 'utf8')

let recipient = process.env.STELLAR_RECIPIENT || sellerStore.get()?.address || ''

if (!mppSecretKey || mppSecretKey.length < 32) {
  throw new Error('Set MPP_SECRET_KEY to a random secret at least 32 characters long.')
}

const feePayerSecret = process.env.FEE_PAYER_SECRET
const feePayer = feePayerSecret
  ? { envelopeSigner: Keypair.fromSecret(feePayerSecret) }
  : undefined

const createPayments = (paymentRecipient: string) => Mppx.create({
  secretKey: mppSecretKey,
  methods: [
    stellar.charge({
      recipient: paymentRecipient,
      currency,
      network: networkId,
      store: Store.memory(),
      ...(feePayer ? { feePayer } : {}),
    }),
  ],
})
let payments = recipient ? createPayments(recipient) : null

const app = new Hono()

app.get('/api/setup/status', async (context) => {
  const seller = sellerStore.get()
  if (!seller) return context.json({ configured: false })
  try {
    await checkTestnetUsdcAccount(recipient, 'seller')
    return context.json({
      configured: true,
      name: seller.name,
      address: seller.address,
      price: seller.price,
      network: seller.network,
      apiKeyPrefix: seller.api_key_prefix,
      accountType: seller.account_type,
      credentialId: seller.credential_id,
      ready: true,
    })
  } catch (error) {
    return context.json({
      configured: true,
      name: seller.name,
      address: seller.address,
      price: seller.price,
      network: seller.network,
      apiKeyPrefix: seller.api_key_prefix,
      accountType: seller.account_type,
      credentialId: seller.credential_id,
      ready: false,
      readinessError: (error as Error).message,
    })
  }
})

app.post('/api/setup', async (context) => {
  const body = await context.req.json().catch(() => ({})) as { name?: string; address?: string; price?: string; network?: string; accountType?: 'stellar_wallet' | 'passkey'; credentialId?: string }
  const name = body.name?.trim()
  const address = body.address?.trim()
  const setupPrice = body.price?.trim() ?? '0.01'
  if (!name) return context.json({ error: 'name: give your seller a name' }, 400)
  if (body.network && body.network !== 'testnet') return context.json({ error: 'network: Trajan-Orbit supports Stellar Testnet only' }, 400)
  const validAddress = Boolean(address && (StrKey.isValidEd25519PublicKey(address) || StrKey.isValidContract(address)))
  if (!validAddress) return context.json({ error: 'address: enter a valid Stellar G-address or C-address' }, 400)
  if (!/^\d+(\.\d{1,7})?$/.test(setupPrice) || Number(setupPrice) <= 0) return context.json({ error: 'price: positive number, up to 7 decimals' }, 400)

  try {
    const existing = sellerStore.get()
    if (existing) {
      const seller = sellerStore.updateProfile({ name, address: address!, price: setupPrice, accountType: body.accountType, credentialId: body.credentialId })
      recipient = address!
      payments = createPayments(recipient)
      attachPaymentListener(payments)
      return context.json({ seller: { name: seller.name, address: seller.address, price: seller.price, network: seller.network, apiKeyPrefix: seller.api_key_prefix, accountType: seller.account_type, credentialId: seller.credential_id }, updated: true, restartRequired: false })
    }
    const created = sellerStore.create({ name, address: address!, price: setupPrice, accountType: body.accountType, credentialId: body.credentialId })
    recipient = address!
    payments = createPayments(recipient)
    attachPaymentListener(payments)
    return context.json({ seller: { name: created.seller.name, address: created.seller.address, price: created.seller.price, network: created.seller.network, accountType: created.seller.account_type, credentialId: created.seller.credential_id }, apiKey: created.apiKey, updated: false, restartRequired: false }, 201)
  } catch (error) {
    return context.json({ error: (error as Error).message }, 409)
  }
})

app.post('/api/setup/rotate-key', (context) => {
  try {
    return context.json({ apiKey: sellerStore.rotateKey() })
  } catch (error) {
    return context.json({ error: (error as Error).message }, 400)
  }
})

app.post('/api/passkey/send', async (context) => {
  const baseUrl = process.env.PRIVATE_RELAYER_BASE_URL?.replace(/\/$/, '')
  const apiKey = process.env.PRIVATE_RELAYER_API_KEY
  if (!baseUrl || !apiKey) return context.json({ error: 'Set PRIVATE_RELAYER_BASE_URL and PRIVATE_RELAYER_API_KEY for passkey wallet deployment and fees.' }, 503)
  const body = await context.req.json().catch(() => null) as { func?: string; auth?: string[]; xdr?: string } | null
  if (!body || typeof body !== 'object') return context.json({ error: 'invalid relayer payload' }, 400)
  if (body.func && body.xdr) return context.json({ error: 'payload must contain either func/auth or xdr, not both' }, 400)
  if (!body.func && !body.xdr) return context.json({ error: 'missing relayer transaction payload' }, 400)
  const origin = context.req.header('origin')
  const host = new URL(context.req.url).origin
  if (origin && origin !== host) return context.json({ error: 'origin mismatch' }, 403)
  try {
    const params = body.func ? { func: body.func, auth: body.auth } : { xdr: body.xdr }
    const response = await fetch(`${baseUrl}/`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ params }),
      signal: AbortSignal.timeout(30_000),
    })
    const result = await response.json().catch(() => ({ error: 'invalid relayer response' }))
    return context.json(result, response.status as any)
  } catch (error) {
    return context.json({ error: (error as Error).message }, 502)
  }
})

app.post('/api/demo/pay', async (context) => {
  const secret = process.env.STELLAR_SECRET
  if (!secret?.startsWith('S')) return context.json({ error: 'Set STELLAR_SECRET to the funded testnet buyer secret in .env.' }, 400)
  try {
    await checkTestnetUsdcAccount(recipient, 'seller')
    const keypair = Keypair.fromSecret(secret)
    await checkTestnetUsdcAccount(keypair.publicKey(), 'buyer')
    const demo = MppxClient.create({
      methods: [stellarClient.charge({ keypair, mode: 'pull', onProgress() {} })],
      polyfill: false,
    })
    const response = await demo.fetch(`http://127.0.0.1:${port}/api/premium`)
    const body = await response.text()
    const receipt = response.headers.get('payment-receipt')
    return context.json({ status: response.status, body: (() => { try { return JSON.parse(body) } catch { return body } })(), receipt }, response.ok ? 200 : 502)
  } catch (error) {
    return context.json({ error: (error as Error).message }, 502)
  }
})

app.get('/', (context) => context.html(LANDING_PAGE))
app.get('/setup', (context) => context.html(SETUP_PAGE))
app.get('/demo', (context) => context.html(DEMO_PAGE))
app.get('/setup-client.js', (context) => context.body(
  readFileSync(new URL('../dist/setup-client.js', import.meta.url), 'utf8'),
  200,
  { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store' },
))
app.get('/demo-client.js', (context) => context.body(
  readFileSync(new URL('../dist/demo-client.js', import.meta.url), 'utf8'),
  200,
  { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store' },
))
app.get('/orbit/client.js', (context) => context.body(
  readFileSync(new URL('../dist/console-client.js', import.meta.url), 'utf8'),
  200,
  { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store' },
))

app.get('/api/premium', async (context) => {
  if (!recipient || !payments) return context.json({ error: 'Create a seller and configure a Stellar receiving address first.' }, 503)
  const currentPaymentInstance = payments
  const currentPrice = sellerStore.get()?.price ?? price
  const result = await currentPaymentInstance.charge({
    amount: currentPrice,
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

const attachPaymentListener = (paymentInstance: NonNullable<typeof payments>) => {
  paymentInstance.on('payment.success', (context) => {
    const input = context.input
    let route = '/api/premium'
    if (input instanceof Request) {
      route = new URL(input.url).pathname
    }
    receiptLog.insert({
      challenge_id: String(context.challenge.id),
      tx_hash: context.receipt.reference,
      amount: formatUsdcAmount(context.request.amount ?? sellerStore.get()?.price ?? price),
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
}
if (payments) attachPaymentListener(payments)

app.route('/orbit', createConsole(receiptLog, {
  network: networkId,
  recipient,
  getRecipient: () => recipient,
  accountType: () => sellerStore.get()?.account_type ?? 'stellar_wallet',
  credentialId: () => sellerStore.get()?.credential_id ?? null,
  currency: 'USDC',
  explorerBase,
  getPrice: () => sellerStore.get()?.price ?? price,
  verify: async (txHash: string) => {
    const networkRpc = new rpc.Server('https://soroban-testnet.stellar.org')
    const tx = await networkRpc.getTransaction(txHash)
    return { status: tx.status, verified: tx.status === 'SUCCESS', ledger: tx.status === 'SUCCESS' ? tx.ledger : undefined }
  },
}))

const formatUsdcAmount = (value: unknown) => {
  const raw = String(value ?? price)
  if (/^\d+$/.test(raw)) {
    const atomic = BigInt(raw)
    const whole = atomic / 10_000_000n
    const fraction = (atomic % 10_000_000n).toString().padStart(7, '0').replace(/0+$/, '')
    return fraction ? `${whole}.${fraction}` : whole.toString()
  }
  return raw
}

const TESTNET_USDC_ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'
const TESTNET_HORIZON = 'https://horizon-testnet.stellar.org'

async function checkTestnetUsdcAccount(address: string, role: 'seller' | 'buyer') {
  if (role === 'seller' && StrKey.isValidContract(address)) return { contract: address, balance: 'unknown' }
  const response = await fetch(`${TESTNET_HORIZON}/accounts/${address}`, { signal: AbortSignal.timeout(10_000) })
  if (response.status === 404) throw new Error(`${role} account ${address} does not exist on Stellar Testnet. Fund it with testnet XLM first.`)
  if (!response.ok) throw new Error(`Could not check ${role} account on Stellar Testnet (Horizon ${response.status}).`)
  const account = await response.json() as { balances?: Array<Record<string, unknown>> }
  const usdc = (account.balances ?? []).find((balance) =>
    balance.asset_type === 'credit_alphanum4' &&
    balance.asset_code === 'USDC' &&
    balance.asset_issuer === TESTNET_USDC_ISSUER,
  )
  if (!usdc) throw new Error(`${role} account ${address} is missing the USDC trustline for USDC:${TESTNET_USDC_ISSUER}. Add it in Stellar Testnet before running the live demo.`)
  return usdc
}

const server = serve({ fetch: app.fetch, port, hostname: process.env.HOST ?? '127.0.0.1' })
console.log(`Trajan-Orbit seller listening at http://${process.env.HOST ?? '127.0.0.1'}:${port}`)
console.log(`Paid endpoint: http://127.0.0.1:${port}/api/premium (${sellerStore.get()?.price ?? price} testnet USDC per call)`)
console.log(`Active network: ${networkId}`)

server.on('error', (error) => {
  console.error('Seller server error:', error)
  process.exitCode = 1
})
