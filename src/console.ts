import { Hono } from 'hono'
import type { createReceiptLog } from './receipt-log.js'
import { readFileSync } from 'node:fs'

const CONSOLE_PAGE = readFileSync(new URL('./console.html', import.meta.url), 'utf8')

export function createConsole(log: ReturnType<typeof createReceiptLog>, options: {
  network: string
  recipient: string
  currency: string
  explorerBase: string
  getPrice: () => string
  accountType?: () => 'stellar_wallet' | 'passkey'
  credentialId?: () => string | null
  verify: (txHash: string) => Promise<{ status: string; verified: boolean; ledger?: number }>
  getRecipient?: () => string
}) {
  const app = new Hono()

  app.get('/', (context) => context.html(CONSOLE_PAGE))

  app.get('/api/meta', (context) => context.json({
    network: options.network,
    recipient: options.getRecipient?.() ?? options.recipient,
    currency: options.currency,
    price: options.getPrice(),
    accountType: options.accountType?.() ?? 'stellar_wallet',
    credentialId: options.credentialId?.() ?? null,
    explorerBase: options.explorerBase,
  }))
  app.get('/api/stats', (context) => context.json(log.stats()))
  app.get('/api/receipts', (context) => {
    const limit = Math.min(Number(context.req.query('limit') ?? 50), 200)
    const offset = Number(context.req.query('offset') ?? 0)
    return context.json(log.list(limit, offset))
  })
  app.get('/api/receipts/:txHash', (context) => {
    const row = log.get(context.req.param('txHash'))
    return row ? context.json(row) : context.json({ error: 'receipt not found' }, 404)
  })
  app.get('/api/verify/:txHash', async (context) => {
    const txHash = context.req.param('txHash')
    if (!log.get(txHash)) return context.json({ error: 'receipt not found' }, 404)
    try {
      return context.json({ txHash, ...await options.verify(txHash) })
    } catch (error) {
      return context.json({ error: `Stellar Testnet RPC unavailable: ${(error as Error).message}`, verified: false }, 502)
    }
  })
  app.get('/api/receipts.csv', (context) => {
    const rows = log.list(200, 0)
    const columns = ['id','challenge_id','tx_hash','payer','amount','currency','recipient','route','http_method','network','ledger','fee_payer','created_at'] as const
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
