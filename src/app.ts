import { timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { Hono } from 'hono'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { Mppx as MppxClient } from 'mppx/client'
import { stellar as stellarClient } from '@stellar/mpp/charge/client'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { createConsole } from './console.js'
import { createReceiptLog } from './receipt-log.js'
import { createSellerStore } from './seller.js'
import { createMppStore } from './mpp-store.js'
import { createOrbitHttpPaymentHandler, createOrbitMcpPaymentHandler } from './payments.js'
import { createOrbitMcpServer } from './mcp-tools.js'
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
import { isValidRelayerBaseUrl, normalizeRelayerResponse, validateRelayerPayload } from './relayer.js'

export type OrbitRuntimeOptions = {
  /** Explicit libSQL file path/URL for tests; otherwise resolve Turso/RECEIPT_DB env. */
  dbInput?: string
  env?: NodeJS.ProcessEnv
  /** Serve HTML/client assets from the function process (local Node server only). */
  servePages?: boolean
}

export type OrbitRuntime = {
  app: Hono
  fetch: (request: Request) => Promise<Response>
  sellerStore: Awaited<ReturnType<typeof createSellerStore>>
  receiptLog: Awaited<ReturnType<typeof createReceiptLog>>
  mppStore: Awaited<ReturnType<typeof createMppStore>>
  close: () => void
}

const firstHeaderValue = (value: string | null | undefined) =>
  value?.split(',')[0]?.trim() ?? ''

/**
 * Resolve the public origin seen by the browser, including Vercel's forwarded
 * host/proto headers, so the demo buyer calls the deployed `/api/premium`.
 */
export function getPublicOrigin(request: Request, env: NodeJS.ProcessEnv = process.env): string {
  const url = new URL(request.url)
  const forwardedHost = firstHeaderValue(request.headers.get('x-forwarded-host'))
  const host = forwardedHost || firstHeaderValue(request.headers.get('host')) || url.host
  const forwardedProto = firstHeaderValue(request.headers.get('x-forwarded-proto'))
  const proto = forwardedProto === 'http' || forwardedProto === 'https'
    ? forwardedProto
    : url.protocol.replace(/:$/, '')
  return `${proto}://${host}`
}

export function validateOrbitConfig(env: NodeJS.ProcessEnv = process.env) {
  if (env.STELLAR_NETWORK && env.STELLAR_NETWORK !== 'testnet') {
    throw new Error('Trajan-Orbit supports Stellar Testnet only.')
  }
  if (env.MPP_MODE && env.MPP_MODE !== 'pull' && env.MPP_MODE !== 'push') {
    throw new Error('MPP_MODE must be either "pull" or "push".')
  }
  const mppSecretKey = env.MPP_SECRET_KEY
  if (!mppSecretKey || mppSecretKey.length < 32 || mppSecretKey === 'replace_with_a_long_random_secret') {
    throw new Error('Set MPP_SECRET_KEY to a real random secret at least 32 characters long (for example: openssl rand -hex 32).')
  }
  const configuredPrice = env.PRICE_PER_CALL ?? '0.01'
  try {
    parsePositiveUsdc(configuredPrice)
  } catch {
    throw new Error('PRICE_PER_CALL must be a positive USDC amount with up to 7 decimal places.')
  }
  return {
    mppSecretKey,
    configuredPrice,
    configuredRecipient: env.STELLAR_RECIPIENT?.trim() ?? '',
    mppMode: env.MPP_MODE === 'push' ? 'push' as const : 'pull' as const,
    feePayerSecret: env.FEE_PAYER_SECRET?.trim() || undefined,
    realm: env.MPP_REALM?.trim() || env.VERCEL_URL?.trim() || undefined,
  }
}

const relayerSettings = (env: NodeJS.ProcessEnv) => {
  const baseUrl = env.PRIVATE_RELAYER_BASE_URL?.trim()
  const apiKey = env.PRIVATE_RELAYER_API_KEY?.trim()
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

const isStellarAddress = (value: string) =>
  StrKey.isValidEd25519PublicKey(value) || StrKey.isValidContract(value)

const tokensMatch = (actual: string, expected: string) => {
  if (!actual) return false
  const left = Buffer.from(actual)
  const right = Buffer.from(expected)
  return left.length === right.length && timingSafeEqual(left, right)
}

const readCookie = (header: string | undefined, name: string): string => {
  if (!header) return ''
  for (const part of header.split(';')) {
    const separator = part.indexOf('=')
    if (separator === -1 || part.slice(0, separator).trim() !== name) continue
    const raw = part.slice(separator + 1).trim()
    try {
      return decodeURIComponent(raw)
    } catch {
      return raw
    }
  }
  return ''
}

export async function createOrbitRuntime(options: OrbitRuntimeOptions = {}): Promise<OrbitRuntime> {
  const env = options.env ?? process.env
  const {
    mppSecretKey,
    configuredPrice,
    configuredRecipient,
    mppMode,
    feePayerSecret,
    realm,
  } = validateOrbitConfig(env)
  const networkId = STELLAR_TESTNET_NETWORK
  const currency = TESTNET_USDC_SAC
  const explorerBase = TESTNET_EXPLORER_BASE

  const sellerStore = await createSellerStore(options.dbInput, env)
  const receiptLog = await createReceiptLog(options.dbInput, env)
  const mppStore = await createMppStore(options.dbInput, env)

  const resolveCurrentSeller = async () => {
    const seller = await sellerStore.get()
    return {
      seller,
      recipient: seller?.address?.trim() || configuredRecipient,
      price: seller?.price || configuredPrice,
    }
  }

  const httpPaymentHandlers = new Map<string, ReturnType<typeof createOrbitHttpPaymentHandler>>()
  const mcpPaymentHandlers = new Map<string, ReturnType<typeof createOrbitMcpPaymentHandler>>()
  const paymentOptions = (recipient: string) => ({
    recipient,
    secretKey: mppSecretKey,
    store: mppStore,
    ...(feePayerSecret ? { feePayerSecret } : {}),
    ...(realm ? { realm } : {}),
    receiptLog,
    getFallbackPrice: async () => (await sellerStore.get())?.price || configuredPrice,
  })
  const getHttpPaymentHandler = (recipient: string) => {
    let handler = httpPaymentHandlers.get(recipient)
    if (!handler) {
      handler = createOrbitHttpPaymentHandler(paymentOptions(recipient))
      httpPaymentHandlers.set(recipient, handler)
    }
    return handler
  }
  const getMcpPaymentHandler = (recipient: string) => {
    let handler = mcpPaymentHandlers.get(recipient)
    if (!handler) {
      handler = createOrbitMcpPaymentHandler(paymentOptions(recipient))
      mcpPaymentHandlers.set(recipient, handler)
    }
    return handler
  }

  const app = new Hono()
  const adminToken = env.ORBIT_ADMIN_TOKEN?.trim() || ''
  const adminTokenRequired = Boolean(adminToken)
  if (env.VERCEL === '1' && !adminTokenRequired) {
    console.warn('[trajan-orbit] ORBIT_ADMIN_TOKEN is not set; state-changing setup, demo, and relayer endpoints are protected only by Origin checks.')
  }

  const hasMatchingAdminToken = (context: { req: { header: (name: string) => string | undefined } }) => {
    if (!adminToken) return false
    const headerToken = context.req.header('x-orbit-admin-token')?.trim() ?? ''
    if (tokensMatch(headerToken, adminToken)) return true
    return tokensMatch(readCookie(context.req.header('cookie'), 'orbit_admin'), adminToken)
  }

  const hasAdminAccess = (context: { req: { header: (name: string) => string | undefined } }) =>
    !adminToken || hasMatchingAdminToken(context)

  const adminRequiredResponse = (context: { json: (body: unknown, status?: number) => Response }) =>
    context.json({
      error: 'Admin token required. Enter ORBIT_ADMIN_TOKEN on /setup (sent as x-orbit-admin-token or the orbit_admin same-site cookie).',
    }, 401)

  const extractApiKey = (context: { req: { header: (name: string) => string | undefined } }) => {
    const authorization = context.req.header('authorization') ?? ''
    const bearer = authorization.match(/^Bearer\s+(.+)$/i)
    if (bearer?.[1]) return bearer[1].trim()
    return context.req.header('x-api-key')?.trim() ?? ''
  }

  const requireSellerKey = async (context: { req: { header: (name: string) => string | undefined } }) => {
    const key = extractApiKey(context)
    return Boolean(key && await sellerStore.verifyKey(key))
  }

  /** Reject cross-origin browser requests to local state-changing endpoints. */
  const hasValidOrigin = (context: { req: { header: (name: string) => string | undefined; raw: Request } }) => {
    const origin = context.req.header('origin')
    if (!origin) return true
    try {
      return new URL(origin).origin === getPublicOrigin(context.req.raw, env)
    } catch {
      return false
    }
  }

  app.get('/api/setup/status', async (context) => {
    const relayer = relayerSettings(env)
    const seller = await sellerStore.get()
    const passkeyRelayerConfigured = relayer.configured
    if (!seller) {
      return context.json({
        configured: false,
        network: networkId,
        asset: `${TESTNET_USDC_CODE}:${TESTNET_USDC_ISSUER}`,
        passkeyRelayerConfigured,
        adminTokenRequired,
      })
    }
    const activeRecipient = seller.address || configuredRecipient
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
        adminTokenRequired,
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
        adminTokenRequired,
      })
    }
  })

  app.post('/api/setup', async (context) => {
    if (!hasValidOrigin(context)) return context.json({ error: 'origin mismatch' }, 403)
    if (!hasAdminAccess(context)) return adminRequiredResponse(context)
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
    const validAddress = Boolean(address && isStellarAddress(address))
    if (!validAddress) return context.json({ error: 'address: enter a valid Stellar G-address or C-address' }, 400)
    try {
      parsePositiveUsdc(setupPrice)
    } catch {
      return context.json({ error: 'price: positive number, up to 7 decimals' }, 400)
    }
    if (body.accountType && body.accountType !== 'stellar_wallet' && body.accountType !== 'passkey') {
      return context.json({ error: 'accountType: must be "stellar_wallet" or "passkey"' }, 400)
    }
    const existing = await sellerStore.get()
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
        const seller = await sellerStore.updateProfile({
          name,
          address: address!,
          price: setupPrice,
          accountType,
          ...(rawCredentialId ? { credentialId: rawCredentialId } : {}),
        })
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
      const created = await sellerStore.create({
        name,
        address: address!,
        price: setupPrice,
        accountType,
        ...(rawCredentialId ? { credentialId: rawCredentialId } : {}),
      })
      return context.json({
        seller: {
          name: created.seller.name,
          address: created.seller.address,
          price: created.seller.price,
          network: created.seller.network,
          apiKeyPrefix: created.seller.api_key_prefix,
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

  app.post('/api/setup/reset', async (context) => {
    if (!hasValidOrigin(context)) return context.json({ error: 'origin mismatch' }, 403)
    if (!hasAdminAccess(context)) return adminRequiredResponse(context)
    const body = await context.req.json().catch(() => null) as { confirm?: string } | null
    if (body?.confirm !== 'reset-seller') {
      return context.json({ error: 'confirm: send {"confirm":"reset-seller"} to reset the saved seller profile.' }, 400)
    }
    const hadSeller = Boolean(await sellerStore.get())
    if (hadSeller) await sellerStore.reset()
    return context.json({ reset: true, hadSeller })
  })

  app.post('/api/setup/rotate-key', async (context) => {
    if (!hasValidOrigin(context)) return context.json({ error: 'origin mismatch' }, 403)
    if (!(await sellerStore.get())) return context.json({ error: 'Create the seller before rotating its API key.' }, 400)
    const authorized = hasMatchingAdminToken(context) || await requireSellerKey(context)
    if (!authorized) {
      return context.json({
        error: 'Provide the current seller API key in Authorization: Bearer <key> or x-api-key, or the hosted admin token.',
      }, 401)
    }
    try {
      return context.json({ apiKey: await sellerStore.rotateKey() })
    } catch (error) {
      return context.json({ error: (error as Error).message }, 400)
    }
  })

  app.get('/api/seller/me', async (context) => {
    if (!(await requireSellerKey(context))) return context.json({ error: 'Invalid or missing seller API key.' }, 401)
    const seller = await sellerStore.get()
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

  app.get('/api/seller/receipts', async (context) => {
    if (!(await requireSellerKey(context))) return context.json({ error: 'Invalid or missing seller API key.' }, 401)
    const seller = await sellerStore.get()
    if (!seller) return context.json({ error: 'No seller configured.' }, 404)
    const all = context.req.query('all') === '1' || context.req.query('all') === 'true'
    const limitRaw = Number(context.req.query('limit') ?? 50)
    const offsetRaw = Number(context.req.query('offset') ?? 0)
    const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.trunc(limitRaw), 1), 200) : 50
    const offset = Number.isFinite(offsetRaw) ? Math.max(Math.trunc(offsetRaw), 0) : 0
    return context.json(await receiptLog.list(limit, offset, all ? null : seller.address))
  })

  app.post('/api/passkey/send', async (context) => {
    if (!hasValidOrigin(context)) return context.json({ success: false, error: 'origin mismatch' }, 403)
    if (!hasAdminAccess(context)) return context.json({ success: false, error: 'Admin token required. Enter ORBIT_ADMIN_TOKEN on /setup.' }, 401)
    const relayer = relayerSettings(env)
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
    if (!hasAdminAccess(context)) return adminRequiredResponse(context)
    const secret = env.STELLAR_SECRET
    if (!secret?.startsWith('S')) return context.json({ error: 'Set STELLAR_SECRET to the funded testnet buyer secret in .env.' }, 400)
    const { recipient, price: currentPrice } = await resolveCurrentSeller()
    if (!recipient) return context.json({ error: 'Create a seller and configure a Stellar receiving address first.' }, 503)
    const demoUrl = `${getPublicOrigin(context.req.raw, env)}/api/premium`
    let demoPolicy: BuyerPolicy | undefined
    try {
      demoPolicy = createBuyerPolicy({
        recipient,
        allowedUrls: [demoUrl],
        maxPerCall: env.BUYER_MAX_PER_CALL,
        taskBudget: env.BUYER_TASK_BUDGET,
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

  if (options.servePages) {
    const readAsset = (name: string) => readFile(new URL(`./${name}`, import.meta.url), 'utf8')
    const readDistAsset = (name: string) => readFile(new URL(`../dist/${name}`, import.meta.url), 'utf8')
    const scriptHeaders = { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'no-store' }
    app.get('/', async (context) => context.html(await readAsset('landing.html')))
    app.get('/setup', async (context) => context.html(await readAsset('setup.html')))
    app.get('/demo', async (context) => context.html(await readAsset('demo.html')))
    app.get('/setup-client.js', async (context) => context.body(await readDistAsset('setup-client.js'), 200, scriptHeaders))
    app.get('/demo-client.js', async (context) => context.body(await readDistAsset('demo-client.js'), 200, scriptHeaders))
    app.get('/orbit/client.js', async (context) => context.body(await readDistAsset('console-client.js'), 200, scriptHeaders))
  }

  app.get('/api/premium', async (context) => {
    const { recipient, price: currentPrice } = await resolveCurrentSeller()
    if (!recipient || !isStellarAddress(recipient)) {
      return context.json({ error: 'Create a seller and configure a Stellar receiving address first.' }, 503)
    }
    const payments = getHttpPaymentHandler(recipient)
    const result = await payments.charge({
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

  app.all('/mcp', async (context) => {
    if (context.req.method !== 'POST') {
      return new Response(JSON.stringify({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Method not allowed.' },
        id: null,
      }), {
        status: 405,
        headers: { Allow: 'POST', 'Content-Type': 'application/json' },
      })
    }
    const { recipient, price: currentPrice } = await resolveCurrentSeller()
    if (!recipient || !isStellarAddress(recipient)) {
      return new Response(JSON.stringify({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Create a seller and configure a Stellar receiving address first.' },
        id: null,
      }), {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    const server = createOrbitMcpServer({
      recipient,
      price: currentPrice,
      payments: getMcpPaymentHandler(recipient),
    })
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    })
    await server.connect(transport)
    try {
      return await transport.handleRequest(context.req.raw)
    } finally {
      await server.close().catch(() => {})
    }
  })

  if (options.servePages) {
    app.get('/orbit/', (context) => context.redirect('/orbit'))
  }

  app.route('/orbit', createConsole(receiptLog, {
    network: networkId,
    recipient: configuredRecipient,
    getRecipient: async () => (await resolveCurrentSeller()).recipient,
    accountType: async () => (await sellerStore.get())?.account_type ?? 'stellar_wallet',
    currency: TESTNET_USDC_CODE,
    assetIssuer: TESTNET_USDC_ISSUER,
    assetContract: TESTNET_USDC_SAC,
    explorerBase,
    getPrice: async () => (await resolveCurrentSeller()).price,
    getUsdcBalance: async (address: string) => ({
      balance: formatStroops(await readSacBalance(address, TESTNET_USDC_SAC)),
    }),
    passkeyRelayerConfigured: () => relayerSettings(env).configured,
    adminTokenRequired: () => adminTokenRequired,
    verify: async (txHash: string, receipt) => {
      const inspected = await inspectStellarTransaction(txHash)
      const verified = verifyReceiptTransaction(inspected, receipt)
      if (verified.verified) {
        await receiptLog.updateVerification(txHash, {
          ledger: inspected.ledger ?? null,
          fee_payer: inspected.feePayer ?? null,
          payer: inspected.from ?? null,
          asset_issuer: TESTNET_USDC_ISSUER,
          asset_contract: TESTNET_USDC_SAC,
        })
      } else if (inspected.ledger !== undefined) {
        await receiptLog.updateVerification(txHash, { ledger: inspected.ledger })
      }
      return verified
    },
    ...(options.servePages ? {
      pageHtml: () => readFile(new URL('./console.html', import.meta.url), 'utf8'),
    } : {}),
  }))

  return {
    app,
    fetch: async (request: Request) => app.fetch(request),
    sellerStore,
    receiptLog,
    mppStore,
    close() {
      mppStore.close()
      sellerStore.close()
      receiptLog.close()
    },
  }
}
