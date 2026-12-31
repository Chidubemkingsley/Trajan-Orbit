import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import {
  TESTNET_USDC_CODE,
  TESTNET_USDC_DECIMALS,
  TESTNET_USDC_ISSUER,
  TESTNET_USDC_SAC,
} from './testnet-constants.js'

export type ReceiptRow = {
  id: number
  challenge_id: string
  tx_hash: string
  payer: string | null
  amount: string
  currency: string
  asset_issuer: string | null
  asset_contract: string | null
  recipient: string
  route: string
  http_method: string
  network: string
  ledger: number | null
  fee_payer: string | null
  created_at: string
}

export type ReceiptInsert = Omit<ReceiptRow, 'id' | 'asset_issuer' | 'asset_contract'> & {
  asset_issuer?: string | null
  asset_contract?: string | null
}

const formatAtomicUsdc = (value: string): string => {
  if (!/^\d+$/.test(value)) return value
  const atomic = BigInt(value)
  const scale = 10n ** BigInt(TESTNET_USDC_DECIMALS)
  const whole = atomic / scale
  const fraction = (atomic % scale).toString().padStart(TESTNET_USDC_DECIMALS, '0').replace(/0+$/, '')
  return fraction ? `${whole}.${fraction}` : whole.toString()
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
      asset_issuer TEXT,
      asset_contract TEXT,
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

  const columns = db.prepare('PRAGMA table_info(receipts)').all() as Array<{ name: string }>
  const columnNames = new Set(columns.map((column) => column.name))
  if (!columnNames.has('asset_issuer')) db.exec('ALTER TABLE receipts ADD COLUMN asset_issuer TEXT')
  if (!columnNames.has('asset_contract')) db.exec('ALTER TABLE receipts ADD COLUMN asset_contract TEXT')
  try {
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS receipts_tx_hash ON receipts(tx_hash)')
  } catch {
    // Preserve legacy databases that predate transaction-hash uniqueness.
  }
  db.exec('CREATE INDEX IF NOT EXISTS receipts_recipient ON receipts(recipient)')

  // Migrate legacy cards created by older Orbit builds: they stored the SAC
  // contract ID as `currency` and the amount in atomic base units.
  const legacyRows = db.prepare(
    'SELECT id, amount, currency FROM receipts WHERE currency = ?',
  ).all(TESTNET_USDC_SAC) as Array<{ id: number; amount: string; currency: string }>
  if (legacyRows.length) {
    const updateLegacy = db.prepare(`
      UPDATE receipts SET
        amount = ?,
        currency = ?,
        asset_issuer = COALESCE(asset_issuer, ?),
        asset_contract = COALESCE(asset_contract, ?)
      WHERE id = ?
    `)
    for (const row of legacyRows) {
      updateLegacy.run(
        formatAtomicUsdc(row.amount),
        TESTNET_USDC_CODE,
        TESTNET_USDC_ISSUER,
        TESTNET_USDC_SAC,
        row.id,
      )
    }
  }

  const insert = db.prepare(`
    INSERT OR IGNORE INTO receipts
      (challenge_id, tx_hash, payer, amount, currency, asset_issuer, asset_contract, recipient, route, http_method, network, ledger, fee_payer, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  const listAll = db.prepare(`SELECT * FROM receipts ORDER BY id DESC LIMIT ? OFFSET ?`)
  const listByRecipient = db.prepare(`SELECT * FROM receipts WHERE recipient = ? ORDER BY id DESC LIMIT ? OFFSET ?`)
  const byHash = db.prepare(`SELECT * FROM receipts WHERE tx_hash = ?`)
  const updateMeta = db.prepare(`
    UPDATE receipts SET
      ledger = COALESCE(?, ledger),
      fee_payer = COALESCE(?, fee_payer),
      payer = COALESCE(?, payer),
      asset_issuer = COALESCE(?, asset_issuer),
      asset_contract = COALESCE(?, asset_contract)
    WHERE tx_hash = ?
  `)

  const normalizeRow = (row: ReceiptRow): ReceiptRow => {
    const isUsdc = row.currency === TESTNET_USDC_CODE || row.currency === TESTNET_USDC_SAC
    return {
      ...row,
      amount: row.currency === TESTNET_USDC_SAC ? formatAtomicUsdc(row.amount) : row.amount,
      currency: isUsdc ? TESTNET_USDC_CODE : row.currency,
      asset_issuer: row.asset_issuer ?? (isUsdc ? TESTNET_USDC_ISSUER : null),
      asset_contract: row.asset_contract ?? (isUsdc ? TESTNET_USDC_SAC : null),
    }
  }

  const todayStart = () => {
    const now = new Date()
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString()
  }

  const statsQuery = (recipient: string | null) => {
    if (recipient) {
      const all = db.prepare(
        `SELECT COUNT(*) AS calls, COUNT(DISTINCT payer) AS payers FROM receipts WHERE recipient = ?`,
      ).get(recipient) as { calls: number; payers: number }
      const todayRow = db.prepare(
        `SELECT COUNT(*) AS calls FROM receipts WHERE recipient = ? AND created_at >= ?`,
      ).get(recipient, todayStart()) as { calls: number }
      return { ...all, calls_today: todayRow.calls }
    }
    const all = db.prepare(
      `SELECT COUNT(*) AS calls, COUNT(DISTINCT payer) AS payers FROM receipts`,
    ).get() as { calls: number; payers: number }
    const todayRow = db.prepare(
      `SELECT COUNT(*) AS calls FROM receipts WHERE created_at >= ?`,
    ).get(todayStart()) as { calls: number }
    return { ...all, calls_today: todayRow.calls }
  }

  return {
    insert(row: ReceiptInsert) {
      const isUsdc = row.currency === TESTNET_USDC_CODE || row.currency === TESTNET_USDC_SAC
      insert.run(
        row.challenge_id,
        row.tx_hash,
        row.payer,
        row.currency === TESTNET_USDC_SAC ? formatAtomicUsdc(row.amount) : row.amount,
        isUsdc ? TESTNET_USDC_CODE : row.currency,
        row.asset_issuer ?? (isUsdc ? TESTNET_USDC_ISSUER : null),
        row.asset_contract ?? (isUsdc ? TESTNET_USDC_SAC : null),
        row.recipient,
        row.route,
        row.http_method,
        row.network,
        row.ledger,
        row.fee_payer,
        row.created_at,
      )
    },
    /** Backfill transaction metadata discovered during verification. */
    updateVerification(txHash: string, patch: {
      ledger?: number | null
      fee_payer?: string | null
      payer?: string | null
      asset_issuer?: string | null
      asset_contract?: string | null
    }) {
      updateMeta.run(
        patch.ledger ?? null,
        patch.fee_payer ?? null,
        patch.payer ?? null,
        patch.asset_issuer ?? null,
        patch.asset_contract ?? null,
        txHash,
      )
    },
    list(limit = 50, offset = 0, recipient?: string | null) {
      const rows = (recipient
        ? listByRecipient.all(recipient, limit, offset)
        : listAll.all(limit, offset)) as ReceiptRow[]
      return rows.map(normalizeRow)
    },
    get(txHash: string) {
      const row = byHash.get(txHash) as ReceiptRow | undefined
      return row ? normalizeRow(row) : undefined
    },
    stats(recipient?: string | null) {
      return statsQuery(recipient ?? null)
    },
    close() {
      db.close()
    },
  }
}
