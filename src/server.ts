import { serve } from '@hono/node-server'
import { stellar } from '@stellar/mpp/charge/server'
import { Hono } from 'hono'
import { Mppx, Store } from 'mppx/server'
import { createConsole } from './console.js'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { Mppx as MppxClient } from 'mppx/client'
import { stellar as stellarClient } from '@stellar/mpp/charge/client'
import { createReceiptLog } from './receipt-log.js'
import { createSellerStore } from './seller.js'
import { readFileSync } from 'node:fs'
import {
  STELLAR_TESTNET_NETWORK,
  TESTNET_EXPLORER_BASE,
  TESTNET_USDC_CODE,
  TESTNET_USDC_ISSUER,
  TESTNET_USDC_SAC,
} from './testnet-constants.js'
import { formatStroops, parsePositiveUsdc } from './amounts.js'
import {
  BuyerPolicy,
  BuyerPolicyError,
  createBuyerPolicy,
  type AuthorizedPayment,
} from './policy.js'
import { checkTestnetUsdcAccount, inspectStellarTransaction, readSacBalance, verifyReceiptTransaction } from './stellar-tx.js'
import { recordPaymentReceipt } from './receipt-recording.js'
import { isValidRelayerBaseUrl, normalizeRelayerResponse, validateRelayerPayload } from './relayer.js'

if (process.env.STELLAR_NETWORK && process.env.STELLAR_NETWORK !== 'testnet') {
  throw new Error('Trajan-Orbit supports Stellar Testnet only.')
}
if (process.env.MPP_MODE && process.env.MPP_MODE !== 'pull' && process.env.MPP_MODE !== 'push') {
  throw new Error('MPP_MODE must be either "pull" or "push".')
}

const mppSecretKey = process.env.MPP_SECRET_KEY
const port = Number(process.env.PORT ?? 3001)
const price = process.env.PRICE_PER_CALL ?? '0.01'
const currency = TESTNET_USDC_SAC
const networkId = STELLAR_TESTNET_NETWORK
const explorerBase = TESTNET_EXPLORER_BASE
const receiptDb = process.env.RECEIPT_DB ?? '.trajan-orbit/receipts.db'
const receiptLog = createReceiptLog(receiptDb)
const sellerStore = createSellerStore(receiptDb)
const mppMode = process.env.MPP_MODE === 'push' ? 'push' : 'pull'

const LANDING_PAGE = readFileSync(new URL('./landing.html', import.meta.url), 'utf8')
const SETUP_PAGE = readFileSync(new URL('./setup.html', import.meta.url), 'utf8')
const DEMO_PAGE = readFileSync(new URL('./demo.html', import.meta.url), 'utf8')

let recipient = sellerStore.get()?.address || process.env.STELLAR_RECIPIENT || ''

if (!mppSecretKey || mppSecretKey.length < 32 || mppSecretKey === 'replace_with_a_long_random_secret') {
  throw new Error('Set MPP_SECRET_KEY to a real random secret at least 32 characters long (for example: openssl rand -hex 32).')
}
if (price && (!/^(0|[1-9]\d*)(\.\d{1,7})?$/.test(price) || Number(price) <= 0)) {
  throw new Error('PRICE_PER_CALL must be a positive USDC amount with up to 7 decimal places.')
}

const feePayerSecret = process.env.FEE_PAYER_SECRET
const feePayer = feePayerSecret
  ? { envelopeSigner: Keypair.fromSecret(feePayerSecret) }
  : undefined

const relayerSettings = () => {
  const baseUrl = process.env.PRIVATE_RELAYER_BASE_URL?.trim()
  const apiKey = process.env.PRIVATE_RELAYER_API_KEY?.trim()
  if (!baseUrl || !apiKey) {
    return {
      configured: false as const,
      error: 'Set PRIVATE_RELAYER_BASE_URL and PRIVATE_RELAYER_API_KEY for passkey wallet deployment and fees.',
    }
  }
  if (!isValidRelayerBaseUrl(baseUrl)) {
    return {
      configured: false as const,
      error: 'PRIVATE_RELAYER_BASE_URL must be an HTTPS URL (localhost HTTP is allowed for local testing).',
    }
  }
  return { configured: true as const, baseUrl, apiKey }
}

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

const attachPaymentListener = (paymentInstance: NonNullable<typeof payments>) => {
  paymentInstance.on('payment.success', async (context) => {
    try {
      await recordPaymentReceipt(receiptLog, context, {
        defaultRoute: '/api/premium',
        defaultRecipient: recipient,
        fallbackPrice: sellerStore.get()?.price ?? price,
        network: networkId,
      })
    } catch (error) {
      console.error('Failed to record payment receipt:', (error as Error).message)
    }
  })
}
if (payments) attachPaymentListener(payments)

const app = new Hono()

const extractApiKey = (context: { req: { header: (name: string) => string | undefined } }) => {
  const authorization = context.req.header('authorization') ?? ''
  const bearer = authorization.match(/^Bearer\s+(.+)$/i)
  if (bearer?.[1]) return bearer[1].trim()
  return context.req.header('x-api-key')?.trim() ?? ''
}

const requireSellerKey = (context: { req: { header: (name: string) => string | undefined } }) => {
  const key = extractApiKey(context)
  return Boolean(key && sellerStore.verifyKey(key))
}

/** Reject cross-origin browser requests to local state-changing endpoints. */
const hasValidOrigin = (context: { req: { header: (name: string) => string | undefined; url: string } }) => {
  const origin = context.req.header('origin')
  if (!origin) return true
  try {
    return origin === new URL(context.req.url).origin
  } catch {
    return false
  }
}

app.get('/api/setup/status', async (context) => {
  const relayer = relayerSettings()
  const seller = sellerStore.get()
  const passkeyRelayerConfigured = relayer.configured
  if (!seller) {
    return context.json({
      configured: false,
      network: networkId,
      asset: `${TESTNET_USDC_CODE}:${TESTNET_USDC_ISSUER}`,
      passkeyRelayerConfigured,
    })
  }
  const activeRecipient = seller.address || recipient
  try {
    const account = await checkTestnetUsdcAccount(activeRecipient, 'seller')
    return context.json({
      configured: true,
      name: seller.name,
      address: seller.address,
      price: seller.price,
      network: seller.network,
      apiKeyPrefix: seller.api_key_prefix,
      accountType: seller.account_type,
      ready: true,
      balance: account.balance ?? null,
      passkeyRelayerConfigured,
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
      ready: false,
      readinessError: (error as Error).message,
      passkeyRelayerConfigured,
    })
  }
})

app.post('/api/setup', async (context) => {
  if (!hasValidOrigin(context)) return context.json({ error: 'origin mismatch' }, 403)
  const body = await context.req.json().catch(() => ({})) as {
    name?: string
    address?: string
    price?: string
    network?: string
    accountType?: string
    credentialId?: string
  }
  const name = body.name?.trim()
  const address = body.address?.trim()
  const setupPrice = body.price?.trim() ?? '0.01'
  if (!name) return context.json({ error: 'name: give your seller a name' }, 400)
  if (body.network && body.network !== 'testnet') return context.json({ error: 'network: Trajan-Orbit supports Stellar Testnet only' }, 400)
  const validAddress = Boolean(address && (StrKey.isValidEd25519PublicKey(address) || StrKey.isValidContract(address)))
  if (!validAddress) return context.json({ error: 'address: enter a valid Stellar G-address or C-address' }, 400)
  try {
    parsePositiveUsdc(setupPrice)
  } catch {
    return context.json({ error: 'price: positive number, up to 7 decimals' }, 400)
  }
  if (body.accountType && body.accountType !== 'stellar_wallet' && body.accountType !== 'passkey') {
    return context.json({ error: 'accountType: must be "stellar_wallet" or "passkey"' }, 400)
  }
  const existing = sellerStore.get()
  const accountType: 'stellar_wallet' | 'passkey' = body.accountType
    ? body.accountType as 'stellar_wallet' | 'passkey'
    : (StrKey.isValidContract(address!) ? 'passkey' : 'stellar_wallet')
  const rawCredentialId = body.credentialId?.trim() || undefined
  const existingCredentialId = existing?.account_type === 'passkey' && existing.credential_id?.trim()
    ? existing.credential_id.trim()
    : undefined
  if (accountType === 'passkey') {
    if (!StrKey.isValidContract(address!)) {
      return context.json({ error: 'address: passkey sellers must use a Stellar C-address smart account' }, 400)
    }
    const reusingSameAddress = existing?.account_type === 'passkey' && existing.address === address
    if (!rawCredentialId && (!existingCredentialId || !reusingSameAddress)) {
      return context.json({ error: 'credentialId: create or connect a passkey seller before saving' }, 400)
    }
  } else if (!StrKey.isValidEd25519PublicKey(address!)) {
    return context.json({ error: 'address: classic wallet sellers must use a Stellar G-address' }, 400)
  }

  try {
    if (existing) {
      const seller = sellerStore.updateProfile({
        name,
        address: address!,
        price: setupPrice,
        accountType,
        ...(rawCredentialId ? { credentialId: rawCredentialId } : {}),
      })
      recipient = address!
      payments = createPayments(recipient)
      attachPaymentListener(payments)
      return context.json({
        seller: {
          name: seller.name,
          address: seller.address,
          price: seller.price,
          network: seller.network,
          apiKeyPrefix: seller.api_key_prefix,
          accountType: seller.account_type,
        },
        updated: true,
        restartRequired: false,
      })
    }
    const created = sellerStore.create({
      name,
      address: address!,
      price: setupPrice,
      accountType,
      ...(rawCredentialId ? { credentialId: rawCredentialId } : {}),
    })
    recipient = address!
    payments = createPayments(recipient)
    attachPaymentListener(payments)
    return context.json({
      seller: {
        name: created.seller.name,
        address: created.seller.address,
        price: created.seller.price,
        network: created.seller.network,
        accountType: created.seller.account_type,
      },
      apiKey: created.apiKey,
      updated: false,
      restartRequired: false,
    }, 201)
  } catch (error) {
    return context.json({ error: (error as Error).message }, 409)
  }
})

app.post('/api/setup/rotate-key', (context) => {
  if (!hasValidOrigin(context)) return context.json({ error: 'origin mismatch' }, 403)
  if (!sellerStore.get()) return context.json({ error: 'Create the seller before rotating its API key.' }, 400)
  if (!requireSellerKey(context)) {
    return context.json({ error: 'Provide the current seller API key in Authorization: Bearer <key> or x-api-key.' }, 401)
  }
  try {
    return context.json({ apiKey: sellerStore.rotateKey() })
  } catch (error) {
    return context.json({ error: (error as Error).message }, 400)
  }
})

app.get('/api/seller/me', (context) => {
  if (!requireSellerKey(context)) return context.json({ error: 'Invalid or missing seller API key.' }, 401)
  const seller = sellerStore.get()
  if (!seller) return context.json({ error: 'No seller configured.' }, 404)
  return context.json({
    name: seller.name,
    address: seller.address,
    price: seller.price,
    network: seller.network,
    accountType: seller.account_type,
    apiKeyPrefix: seller.api_key_prefix,
    updatedAt: seller.updated_at,
  })
})

app.get('/api/seller/receipts', (context) => {
  if (!requireSellerKey(context)) return context.json({ error: 'Invalid or missing seller API key.' }, 401)
  const seller = sellerStore.get()
  if (!seller) return context.json({ error: 'No seller configured.' }, 404)
  const all = context.req.query('all') === '1' || context.req.query('all') === 'true'
  const limitRaw = Number(context.req.query('limit') ?? 50)
  const offsetRaw = Number(context.req.query('offset') ?? 0)
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.trunc(limitRaw), 1), 200) : 50
  const offset = Number.isFinite(offsetRaw) ? Math.max(Math.trunc(offsetRaw), 0) : 0
  return context.json(receiptLog.list(limit, offset, all ? null : seller.address))
})

app.post('/api/passkey/send', async (context) => {
  if (!hasValidOrigin(context)) return context.json({ success: false, error: 'origin mismatch' }, 403)
  const relayer = relayerSettings()
  if (!relayer.configured) return context.json({ success: false, error: relayer.error }, 503)
  const body = await context.req.json().catch(() => null)
  const validated = validateRelayerPayload(body)
  if (!validated.ok) return context.json({ success: false, error: validated.error }, 400)
  try {
    const response = await fetch(`${relayer.baseUrl.replace(/\/$/, '')}/`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${relayer.apiKey}`,
      },
      body: JSON.stringify({ params: validated.params }),
      redirect: 'error',
      signal: AbortSignal.timeout(90_000),
    })
    const payload = await response.json().catch(() => null)
    const normalized = normalizeRelayerResponse(response.status, payload)
    return context.json(normalized.body, normalized.status as any)
  } catch (error) {
    return context.json({ success: false, error: (error as Error).message }, 502)
  }
})

app.post('/api/demo/pay', async (context) => {
  if (!hasValidOrigin(context)) return context.json({ error: 'origin mismatch' }, 403)
  const secret = process.env.STELLAR_SECRET
  if (!secret?.startsWith('S')) return context.json({ error: 'Set STELLAR_SECRET to the funded testnet buyer secret in .env.' }, 400)
  if (!recipient) return context.json({ error: 'Create a seller and configure a Stellar receiving address first.' }, 503)
  const currentPrice = sellerStore.get()?.price ?? price
  const demoUrl = `http://127.0.0.1:${port}/api/premium`
  let demoPolicy: BuyerPolicy | undefined
  try {
    demoPolicy = createBuyerPolicy({
      recipient,
      allowedUrls: [demoUrl],
      maxPerCall: process.env.BUYER_MAX_PER_CALL,
      taskBudget: process.env.BUYER_TASK_BUDGET,
    })
    const keypair = Keypair.fromSecret(secret)
    const priceStroops = parsePositiveUsdc(currentPrice)
    const [sellerAccount, buyerAccount] = await Promise.all([
      checkTestnetUsdcAccount(recipient, 'seller'),
      checkTestnetUsdcAccount(keypair.publicKey(), 'buyer'),
    ])
    if (buyerAccount.balanceStroops === undefined || buyerAccount.balanceStroops < priceStroops) {
      throw new Error(
        `Buyer account ${keypair.publicKey()} has ${buyerAccount.balance ?? '0'} testnet USDC but needs ${currentPrice} USDC for this call.`,
      )
    }
    demoPolicy.assertUrlAllowed(demoUrl)
    let authorized: AuthorizedPayment | null = null
    const demo = MppxClient.create({
      methods: [stellarClient.charge({ keypair, mode: mppMode, onProgress() {} })],
      polyfill: false,
      onChallenge: async (challenge) => {
        authorized = demoPolicy!.authorizeChallenge(challenge)
        return undefined
      },
    })
    const response = await demo.fetch(demoUrl)
    const body = await response.text()
    const receipt = response.headers.get('payment-receipt')
    let parsedBody: unknown = body
    try {
      parsedBody = JSON.parse(body)
    } catch {}
    const paidAuth = authorized as AuthorizedPayment | null
    if (response.ok) {
      if (!receipt) throw new Error('Paid response did not include a payment-receipt header.')
      if (!paidAuth) throw new Error('Payment succeeded without a buyer-policy authorization.')
      demoPolicy.recordSpend(paidAuth.amountStroops, receipt, paidAuth.recipient)
    }
    const paidAmount = paidAuth ? formatStroops(paidAuth.amountStroops) : currentPrice
    const steps = [
      { name: 'request', status: 'done', detail: 'GET /api/premium' },
      { name: 'challenge', status: 'done', detail: `${paidAmount} USDC` },
      {
        name: 'policy',
        status: 'done',
        detail: `≤ ${formatStroops(demoPolicy.maxPerCallStroops)} / call · ${formatStroops(demoPolicy.remainingStroops)} left`,
      },
      {
        name: 'sign',
        status: receipt ? 'done' : 'failed',
        detail: receipt ? `receipt ${String(receipt).slice(0, 18)}…` : 'no payment receipt',
      },
      { name: 'deliver', status: response.ok ? 'done' : 'failed', detail: String(response.status) },
    ]
    return context.json({
      status: response.status,
      body: parsedBody,
      receipt: receipt ?? null,
      policy: demoPolicy.snapshot(),
      steps,
      seller: { recipient, price: currentPrice, accountType: sellerAccount.kind === 'contract' ? 'passkey' : 'stellar_wallet' },
    }, response.ok ? 200 : 502)
  } catch (error) {
    if (error instanceof BuyerPolicyError) {
      return context.json({
        error: `Buyer policy refused payment: ${error.message}`,
        policy: demoPolicy?.snapshot(),
      }, 422)
    }
    return context.json({
      error: (error as Error).message,
      policy: demoPolicy?.snapshot(),
    }, 502)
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

app.route('/orbit', createConsole(receiptLog, {
  network: networkId,
  recipient,
  getRecipient: () => recipient,
  accountType: () => sellerStore.get()?.account_type ?? 'stellar_wallet',
  currency: TESTNET_USDC_CODE,
  assetIssuer: TESTNET_USDC_ISSUER,
  assetContract: TESTNET_USDC_SAC,
  explorerBase,
  getPrice: () => sellerStore.get()?.price ?? price,
  getUsdcBalance: async (address: string) => ({
    balance: formatStroops(await readSacBalance(address, TESTNET_USDC_SAC)),
  }),
  passkeyRelayerConfigured: () => relayerSettings().configured,
  verify: async (txHash: string, receipt) => {
    const inspected = await inspectStellarTransaction(txHash)
    const verified = verifyReceiptTransaction(inspected, receipt)
    if (verified.verified) {
      receiptLog.updateVerification(txHash, {
        ledger: inspected.ledger ?? null,
        fee_payer: inspected.feePayer ?? null,
        payer: inspected.from ?? null,
        asset_issuer: TESTNET_USDC_ISSUER,
        asset_contract: TESTNET_USDC_SAC,
      })
    } else if (inspected.ledger !== undefined) {
      receiptLog.updateVerification(txHash, { ledger: inspected.ledger })
    }
    return verified
  },
}))

const server = serve({ fetch: app.fetch, port, hostname: process.env.HOST ?? '127.0.0.1' })
console.log(`Trajan-Orbit seller listening at http://${process.env.HOST ?? '127.0.0.1'}:${port}`)
console.log(`Paid endpoint: http://127.0.0.1:${port}/api/premium (${sellerStore.get()?.price ?? price} testnet USDC per call)`)
console.log(`Active network: ${networkId}`)

server.on('error', (error) => {
  console.error('Seller server error:', error)
  process.exitCode = 1
})
