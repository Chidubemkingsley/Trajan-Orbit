import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export type ReceiptRow = {
  id: number
  challenge_id: string
  tx_hash: string
  payer: string | null
  amount: string
  currency: string
  recipient: string
  route: string
  http_method: string
  network: string
  ledger: number | null
  fee_payer: string | null
  created_at: string
}

export function createReceiptLog(dbPath = '.trajan-orbit/receipts.db') {
  mkdirSync(dirname(dbPath), { recursive: true })
  const db = new DatabaseSync(dbPath)
  db.exec(`
    CREATE TABLE IF NOT EXISTS receipts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      challenge_id TEXT NOT NULL,
      tx_hash TEXT NOT NULL,
      payer TEXT,
      amount TEXT NOT NULL,
      currency TEXT NOT NULL,
      recipient TEXT NOT NULL,
      route TEXT NOT NULL,
      http_method TEXT NOT NULL,
      network TEXT NOT NULL,
      ledger INTEGER,
      fee_payer TEXT,
      created_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS receipts_challenge_id ON receipts(challenge_id);
    CREATE INDEX IF NOT EXISTS receipts_created_at ON receipts(created_at);
    CREATE INDEX IF NOT EXISTS receipts_payer ON receipts(payer);
  `)

  const insert = db.prepare(`
    INSERT OR IGNORE INTO receipts
      (challenge_id, tx_hash, payer, amount, currency, recipient, route, http_method, network, ledger, fee_payer, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  const list = db.prepare(`SELECT * FROM receipts ORDER BY id DESC LIMIT ? OFFSET ?`)
  const byHash = db.prepare(`SELECT * FROM receipts WHERE tx_hash = ?`)

  const formatAmount = (value: string) => {
    if (!/^\d+$/.test(value)) return value
    const atomic = BigInt(value)
    const whole = atomic / 10_000_000n
    const fraction = (atomic % 10_000_000n).toString().padStart(7, '0').replace(/0+$/, '')
    return fraction ? `${whole}.${fraction}` : whole.toString()
  }

  return {
    insert(row: Omit<ReceiptRow, 'id'>) {
      insert.run(
        row.challenge_id,
        row.tx_hash,
        row.payer,
        row.amount,
        row.currency,
        row.recipient,
        row.route,
        row.http_method,
        row.network,
        row.ledger,
        row.fee_payer,
        row.created_at,
      )
    },
    list(limit = 50, offset = 0) {
      const rows = list.all(limit, offset) as ReceiptRow[]
      return rows.map((row) => ({ ...row, amount: formatAmount(row.amount) }))
    },
    get(txHash: string) {
      const row = byHash.get(txHash) as ReceiptRow | undefined
      return row ? { ...row, amount: formatAmount(row.amount) } : undefined
    },
    stats() {
      const now = new Date()
      const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
      const today = dayStart.toISOString()
      const all = db.prepare(`SELECT COUNT(*) AS calls, COUNT(DISTINCT payer) AS payers FROM receipts`).get() as { calls: number; payers: number }
      const todayRow = db.prepare(`SELECT COUNT(*) AS calls FROM receipts WHERE created_at >= ?`).get(today) as { calls: number }
      return { ...all, calls_today: todayRow.calls }
    },
    close() {
      db.close()
    },
  }
}
