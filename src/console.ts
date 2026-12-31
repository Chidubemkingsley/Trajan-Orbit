import { Hono } from 'hono'
import type { createReceiptLog, ReceiptRow } from './receipt-log.js'
import { readFileSync } from 'node:fs'

const CONSOLE_PAGE = readFileSync(new URL('./console.html', import.meta.url), 'utf8')

export function createConsole(log: ReturnType<typeof createReceiptLog>, options: {
  network: string
  recipient: string
  currency: string
  assetIssuer?: string
  assetContract?: string
  explorerBase: string
  getPrice: () => string
  accountType?: () => 'stellar_wallet' | 'passkey'
  /** Accepted for backwards compatibility; credential IDs are no longer exposed by unauthenticated APIs. */
  credentialId?: () => string | null
  verify: (txHash: string, receipt: ReceiptRow) => Promise<{ status: string; verified: boolean; ledger?: number; reason?: string }>
  getRecipient?: () => string
  getUsdcBalance?: (address: string) => Promise<{ balance: string }>
  passkeyRelayerConfigured?: () => boolean
}) {
  const app = new Hono()

  const currentRecipient = () => options.getRecipient?.() ?? options.recipient
  const filterRecipient = (query: Record<string, string | undefined>) => {
    if (query.all === '1' || query.all === 'true') return null
    if (query.recipient?.trim()) return query.recipient.trim()
    return currentRecipient()
  }

  app.get('/', (context) => context.html(CONSOLE_PAGE))

  app.get('/api/meta', (context) => context.json({
    network: options.network,
    recipient: currentRecipient(),
    currency: options.currency,
    ...(options.assetIssuer ? { assetIssuer: options.assetIssuer } : {}),
    ...(options.assetContract ? { assetContract: options.assetContract } : {}),
    price: options.getPrice(),
    accountType: options.accountType?.() ?? 'stellar_wallet',
    explorerBase: options.explorerBase,
    ...(options.passkeyRelayerConfigured ? { passkeyRelayerConfigured: options.passkeyRelayerConfigured() } : {}),
  }))
  app.get('/api/stats', (context) => {
    const recipient = filterRecipient({ all: context.req.query('all'), recipient: context.req.query('recipient') })
    return context.json(log.stats(recipient))
  })
  app.get('/api/receipts', (context) => {
    const parsedLimit = Number(context.req.query('limit') ?? 50)
    const parsedOffset = Number(context.req.query('offset') ?? 0)
    const limit = Number.isFinite(parsedLimit) ? Math.min(Math.max(Math.trunc(parsedLimit), 1), 200) : 50
    const offset = Number.isFinite(parsedOffset) ? Math.max(Math.trunc(parsedOffset), 0) : 0
    const recipient = filterRecipient({
      all: context.req.query('all'),
      recipient: context.req.query('recipient'),
    })
    return context.json(log.list(limit, offset, recipient))
  })
  app.get('/api/receipts/:txHash', (context) => {
    const row = log.get(context.req.param('txHash'))
    return row ? context.json(row) : context.json({ error: 'receipt not found' }, 404)
  })
  app.get('/api/verify/:txHash', async (context) => {
    const txHash = context.req.param('txHash')
    const row = log.get(txHash)
    if (!row) return context.json({ error: 'receipt not found' }, 404)
    try {
      const result = await options.verify(txHash, row)
      if (result.ledger !== undefined && row.ledger === null) {
        log.updateVerification(txHash, { ledger: result.ledger })
      }
      return context.json({ txHash, ...result })
    } catch (error) {
      return context.json({ error: `Stellar Testnet RPC unavailable: ${(error as Error).message}`, verified: false }, 502)
    }
  })
  app.get('/api/balance', async (context) => {
    if (!options.getUsdcBalance) return context.json({ error: 'Balance lookup is unavailable.' }, 503)
    const address = currentRecipient()
    try {
      const result = await options.getUsdcBalance(address)
      return context.json({ address, asset: options.currency, ...result })
    } catch (error) {
      return context.json({ error: (error as Error).message }, 502)
    }
  })
  app.get('/api/receipts.csv', (context) => {
    const recipient = filterRecipient({ all: context.req.query('all'), recipient: context.req.query('recipient') })
    const rows = log.list(200, 0, recipient)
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
