import { Hono } from 'hono'
import type { createReceiptLog, ReceiptRow } from './receipt-log.js'

type MaybePromise<T> = T | Promise<T>

export function createConsole(log: Awaited<ReturnType<typeof createReceiptLog>>, options: {
  network: string
  recipient: string
  currency: string
  assetIssuer?: string
  assetContract?: string
  explorerBase: string
  getPrice: () => MaybePromise<string>
  accountType?: () => MaybePromise<'stellar_wallet' | 'passkey'>
  /** Accepted for backwards compatibility; credential IDs are no longer exposed by unauthenticated APIs. */
  credentialId?: () => MaybePromise<string | null>
  verify: (txHash: string, receipt: ReceiptRow) => Promise<{ status: string; verified: boolean; ledger?: number; reason?: string }>
  getRecipient?: () => MaybePromise<string>
  getUsdcBalance?: (address: string) => Promise<{ balance: string }>
  passkeyRelayerConfigured?: () => MaybePromise<boolean>
  adminTokenRequired?: () => MaybePromise<boolean>
  /** Local Node mode serves the console HTML here; on Vercel it is a static asset. */
  pageHtml?: () => MaybePromise<string>
}) {
  const app = new Hono()

  const currentRecipient = async () => (await options.getRecipient?.()) ?? options.recipient
  const filterRecipient = async (query: Record<string, string | undefined>) => {
    if (query.all === '1' || query.all === 'true') return null
    if (query.recipient?.trim()) return query.recipient.trim()
    return currentRecipient()
  }

  if (options.pageHtml) {
    app.get('/', async (context) => context.html(await options.pageHtml!()))
  }

  app.get('/api/meta', async (context) => {
    const [price, accountType, passkeyRelayerConfigured, adminTokenRequired] = await Promise.all([
      options.getPrice(),
      options.accountType?.(),
      options.passkeyRelayerConfigured?.(),
      options.adminTokenRequired?.(),
    ])
    return context.json({
      network: options.network,
      recipient: await currentRecipient(),
      currency: options.currency,
      ...(options.assetIssuer ? { assetIssuer: options.assetIssuer } : {}),
      ...(options.assetContract ? { assetContract: options.assetContract } : {}),
      price,
      accountType: accountType ?? 'stellar_wallet',
      explorerBase: options.explorerBase,
      ...(options.passkeyRelayerConfigured ? { passkeyRelayerConfigured: Boolean(passkeyRelayerConfigured) } : {}),
      adminTokenRequired: Boolean(adminTokenRequired),
    })
  })
  app.get('/api/stats', async (context) => {
    const recipient = await filterRecipient({ all: context.req.query('all'), recipient: context.req.query('recipient') })
    return context.json(await log.stats(recipient))
  })
  app.get('/api/receipts', async (context) => {
    const parsedLimit = Number(context.req.query('limit') ?? 50)
    const parsedOffset = Number(context.req.query('offset') ?? 0)
    const limit = Number.isFinite(parsedLimit) ? Math.min(Math.max(Math.trunc(parsedLimit), 1), 200) : 50
    const offset = Number.isFinite(parsedOffset) ? Math.max(Math.trunc(parsedOffset), 0) : 0
    const recipient = await filterRecipient({
      all: context.req.query('all'),
      recipient: context.req.query('recipient'),
    })
    return context.json(await log.list(limit, offset, recipient))
  })
  app.get('/api/receipts/:txHash', async (context) => {
    const row = await log.get(context.req.param('txHash'))
    return row ? context.json(row) : context.json({ error: 'receipt not found' }, 404)
  })
  app.get('/api/verify/:txHash', async (context) => {
    const txHash = context.req.param('txHash')
    const row = await log.get(txHash)
    if (!row) return context.json({ error: 'receipt not found' }, 404)
    try {
      const result = await options.verify(txHash, row)
      if (result.ledger !== undefined && row.ledger === null) {
        await log.updateVerification(txHash, { ledger: result.ledger })
      }
      return context.json({ txHash, ...result })
    } catch (error) {
      return context.json({ error: `Stellar Testnet RPC unavailable: ${(error as Error).message}`, verified: false }, 502)
    }
  })
  app.get('/api/balance', async (context) => {
    if (!options.getUsdcBalance) return context.json({ error: 'Balance lookup is unavailable.' }, 503)
    const address = await currentRecipient()
    try {
      const result = await options.getUsdcBalance(address)
      return context.json({ address, asset: options.currency, ...result })
    } catch (error) {
      return context.json({ error: (error as Error).message }, 502)
    }
  })
  app.get('/api/receipts.csv', async (context) => {
    const recipient = await filterRecipient({ all: context.req.query('all'), recipient: context.req.query('recipient') })
    const rows = await log.list(200, 0, recipient)
    const columns = [
      'id', 'challenge_id', 'tx_hash', 'payer', 'amount', 'currency', 'asset_issuer', 'asset_contract',
      'recipient', 'route', 'http_method', 'network', 'ledger', 'fee_payer', 'created_at',
    ] as const
    const escape = (value: unknown) => {
      const text = value == null ? '' : String(value)
      return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
    }
    const csv = [columns.join(','), ...rows.map((row) => columns.map((column) => escape(row[column])).join(','))].join('\n') + '\n'
    return context.body(csv, 200, {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': 'attachment; filename="trajan-orbit-receipts.csv"',
    })
  })

  return app
}
