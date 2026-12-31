import type { Client } from '@libsql/client'
import { initializeOnce, isDuplicateColumnError, openDatabaseClient } from './database.js'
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

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' ? value as Record<string, unknown> : undefined

const nullableString = (value: unknown): string | null => value == null ? null : String(value)

const nullableNumber = (value: unknown): number | null => {
  if (value == null) return null
  const numeric = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(numeric) ? numeric : null
}

const parseRow = (row: unknown): ReceiptRow => {
  const record = asRecord(row) ?? {}
  return {
    id: Number(record.id ?? 0),
    challenge_id: String(record.challenge_id ?? ''),
    tx_hash: String(record.tx_hash ?? ''),
    payer: nullableString(record.payer),
    amount: String(record.amount ?? ''),
    currency: String(record.currency ?? ''),
    asset_issuer: nullableString(record.asset_issuer),
    asset_contract: nullableString(record.asset_contract),
    recipient: String(record.recipient ?? ''),
    route: String(record.route ?? ''),
    http_method: String(record.http_method ?? ''),
    network: String(record.network ?? ''),
    ledger: nullableNumber(record.ledger),
    fee_payer: nullableString(record.fee_payer),
    created_at: String(record.created_at ?? ''),
  }
}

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

export async function createReceiptLog(
  dbPath?: string,
  env: NodeJS.ProcessEnv = process.env,
) {
  const { client, target } = await openDatabaseClient(dbPath, env)

  await initializeOnce('receipt-log', target, async () => {
    await client.execute(`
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
      )
    `)
    await client.execute('CREATE UNIQUE INDEX IF NOT EXISTS receipts_challenge_id ON receipts(challenge_id)')
    await client.execute('CREATE INDEX IF NOT EXISTS receipts_created_at ON receipts(created_at)')
    await client.execute('CREATE INDEX IF NOT EXISTS receipts_payer ON receipts(payer)')

    const columnsResult = await client.execute('PRAGMA table_info(receipts)')
    const columnNames = new Set(
      columnsResult.rows.map((row) => String(asRecord(row)?.name ?? '')),
    )
    if (!columnNames.has('asset_issuer')) {
      try {
        await client.execute('ALTER TABLE receipts ADD COLUMN asset_issuer TEXT')
      } catch (error) {
        if (!isDuplicateColumnError(error)) throw error
      }
    }
    if (!columnNames.has('asset_contract')) {
      try {
        await client.execute('ALTER TABLE receipts ADD COLUMN asset_contract TEXT')
      } catch (error) {
        if (!isDuplicateColumnError(error)) throw error
      }
    }
    try {
      await client.execute('CREATE UNIQUE INDEX IF NOT EXISTS receipts_tx_hash ON receipts(tx_hash)')
    } catch {
      // Preserve legacy databases that predate transaction-hash uniqueness.
    }
    await client.execute('CREATE INDEX IF NOT EXISTS receipts_recipient ON receipts(recipient)')

    // Migrate legacy cards created by older Orbit builds: they stored the SAC
    // contract ID as `currency` and the amount in atomic base units.
    const legacyRows = await client.execute({
      sql: 'SELECT id, amount, currency FROM receipts WHERE currency = ?',
      args: [TESTNET_USDC_SAC],
    })
    for (const rawRow of legacyRows.rows) {
      const row = asRecord(rawRow)
      if (!row) continue
      await client.execute({
        sql: `
          UPDATE receipts SET
            amount = ?,
            currency = ?,
            asset_issuer = COALESCE(asset_issuer, ?),
            asset_contract = COALESCE(asset_contract, ?)
          WHERE id = ?
        `,
        args: [
          formatAtomicUsdc(String(row.amount ?? '')),
          TESTNET_USDC_CODE,
          TESTNET_USDC_ISSUER,
          TESTNET_USDC_SAC,
          Number(row.id),
        ],
      })
    }
  })

  const listRows = async (
    db: Client,
    limit: number,
    offset: number,
    recipient?: string | null,
  ): Promise<ReceiptRow[]> => {
    const result = recipient
      ? await db.execute({
          sql: 'SELECT * FROM receipts WHERE recipient = ? ORDER BY id DESC LIMIT ? OFFSET ?',
          args: [recipient, limit, offset],
        })
      : await db.execute({
          sql: 'SELECT * FROM receipts ORDER BY id DESC LIMIT ? OFFSET ?',
          args: [limit, offset],
        })
    return result.rows.map((row) => normalizeRow(parseRow(row)))
  }

  const getRow = async (db: Client, txHash: string): Promise<ReceiptRow | undefined> => {
    const result = await db.execute({
      sql: 'SELECT * FROM receipts WHERE tx_hash = ?',
      args: [txHash],
    })
    return result.rows[0] ? normalizeRow(parseRow(result.rows[0])) : undefined
  }

  const statsQuery = async (db: Client, recipient: string | null) => {
    const allSql = recipient
      ? 'SELECT COUNT(*) AS calls, COUNT(DISTINCT payer) AS payers FROM receipts WHERE recipient = ?'
      : 'SELECT COUNT(*) AS calls, COUNT(DISTINCT payer) AS payers FROM receipts'
    const todaySql = recipient
      ? 'SELECT COUNT(*) AS calls FROM receipts WHERE recipient = ? AND created_at >= ?'
      : 'SELECT COUNT(*) AS calls FROM receipts WHERE created_at >= ?'
    const all = await db.execute({ sql: allSql, args: recipient ? [recipient] : [] })
    const today = await db.execute({
      sql: todaySql,
      args: recipient ? [recipient, todayStart()] : [todayStart()],
    })
    const allRow = asRecord(all.rows[0]) ?? {}
    const todayRow = asRecord(today.rows[0]) ?? {}
    return {
      calls: Number(allRow.calls ?? 0),
      payers: Number(allRow.payers ?? 0),
      calls_today: Number(todayRow.calls ?? 0),
    }
  }

  return {
    async insert(row: ReceiptInsert): Promise<void> {
      const isUsdc = row.currency === TESTNET_USDC_CODE || row.currency === TESTNET_USDC_SAC
      await client.execute({
        sql: `
          INSERT OR IGNORE INTO receipts
            (challenge_id, tx_hash, payer, amount, currency, asset_issuer, asset_contract, recipient, route, http_method, network, ledger, fee_payer, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
        args: [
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
        ],
      })
    },

    /** Backfill transaction metadata discovered during verification. */
    async updateVerification(txHash: string, patch: {
      ledger?: number | null
      fee_payer?: string | null
      payer?: string | null
      asset_issuer?: string | null
      asset_contract?: string | null
    }): Promise<void> {
      await client.execute({
        sql: `
          UPDATE receipts SET
            ledger = COALESCE(?, ledger),
            fee_payer = COALESCE(?, fee_payer),
            payer = COALESCE(?, payer),
            asset_issuer = COALESCE(?, asset_issuer),
            asset_contract = COALESCE(?, asset_contract)
          WHERE tx_hash = ?
        `,
        args: [
          patch.ledger ?? null,
          patch.fee_payer ?? null,
          patch.payer ?? null,
          patch.asset_issuer ?? null,
          patch.asset_contract ?? null,
          txHash,
        ],
      })
    },

    async list(limit = 50, offset = 0, recipient?: string | null): Promise<ReceiptRow[]> {
      return listRows(client, limit, offset, recipient)
    },

    async get(txHash: string): Promise<ReceiptRow | undefined> {
      return getRow(client, txHash)
    },

    async stats(recipient?: string | null): Promise<{ calls: number; payers: number; calls_today: number }> {
      return statsQuery(client, recipient ?? null)
    },

    close() {
      client.close()
    },
  }
}
