import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export type SellerConfig = {
  name: string
  address: string
  price: string
  network: 'testnet'
  api_key_prefix: string
  api_key_hash: string
  updated_at: string
  account_type: 'stellar_wallet' | 'passkey'
  credential_id: string | null
}

export function createSellerStore(dbPath = '.trajan-orbit/receipts.db') {
  mkdirSync(dirname(dbPath), { recursive: true })
  const db = new DatabaseSync(dbPath)
  db.exec(`
    CREATE TABLE IF NOT EXISTS seller (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      name TEXT NOT NULL,
      address TEXT NOT NULL,
      price TEXT NOT NULL,
      network TEXT NOT NULL,
      api_key_prefix TEXT NOT NULL,
      api_key_hash TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      account_type TEXT NOT NULL,
      credential_id TEXT
    );
  `)

  const columns = db.prepare("PRAGMA table_info(seller)").all() as Array<{ name: string }>
  const columnNames = new Set(columns.map((column) => column.name))
  if (!columnNames.has('account_type')) db.exec("ALTER TABLE seller ADD COLUMN account_type TEXT NOT NULL DEFAULT 'stellar_wallet'")
  if (!columnNames.has('credential_id')) db.exec('ALTER TABLE seller ADD COLUMN credential_id TEXT')
  db.exec("UPDATE seller SET network = 'testnet' WHERE network != 'testnet'")

  const get = db.prepare('SELECT name, address, price, network, api_key_prefix, api_key_hash, updated_at, account_type, credential_id FROM seller WHERE id = 1')
  const insert = db.prepare(`
    INSERT INTO seller (id, name, address, price, network, api_key_prefix, api_key_hash, updated_at, account_type, credential_id)
    VALUES (1, ?, ?, ?, 'testnet', ?, ?, ?, ?, ?)
  `)
  const update = db.prepare('UPDATE seller SET name = ?, address = ?, price = ?, account_type = ?, credential_id = ?, updated_at = ? WHERE id = 1')
  const updateKey = db.prepare('UPDATE seller SET api_key_prefix = ?, api_key_hash = ?, updated_at = ? WHERE id = 1')

  const hashKey = (key: string) => createHash('sha256').update(key).digest('hex')

  return {
    get(): SellerConfig | undefined {
      return get.get() as SellerConfig | undefined
    },
    create(input: { name: string; address: string; price: string; accountType?: 'stellar_wallet' | 'passkey'; credentialId?: string }) {
      if (this.get()) throw new Error('A seller is already configured; update its profile instead.')
      const apiKey = 'orbit_' + randomBytes(24).toString('base64url')
      insert.run(
        input.name,
        input.address,
        input.price,
        apiKey.slice(0, 12),
        hashKey(apiKey),
        new Date().toISOString(),
        input.accountType ?? 'stellar_wallet',
        input.credentialId ?? null
      )
      return { seller: this.get()!, apiKey }
    },
    updateProfile(input: { name: string; address: string; price: string; accountType?: 'stellar_wallet' | 'passkey'; credentialId?: string }) {
      if (!this.get()) throw new Error('Create the seller before updating its profile.')
      const existing = this.get()!
      update.run(input.name, input.address, input.price, input.accountType ?? existing.account_type, input.credentialId ?? existing.credential_id, new Date().toISOString())
      return this.get()!
    },
    updatePasskey(input: { name: string; address: string; price: string; credential_id: string }) {
      if (!this.get()) throw new Error('Create the seller before updating its profile.')
      update.run(input.name, input.address, input.price, 'passkey', input.credential_id, new Date().toISOString())
      return this.get()!
    },
    rotateKey() {
      const existing = get.get() as SellerConfig | undefined
      if (!existing) throw new Error('Create the seller before rotating the API key')
      const apiKey = 'orbit_' + randomBytes(24).toString('base64url')
      updateKey.run(
        apiKey.slice(0, 12),
        hashKey(apiKey),
        new Date().toISOString(),
      )
      return apiKey
    },
    verifyKey(key: string) {
      const existing = get.get() as SellerConfig | undefined
      if (!existing) return false
      const expected = Buffer.from(existing.api_key_hash, 'hex')
      const actual = Buffer.from(hashKey(key), 'hex')
      return expected.length === actual.length && timingSafeEqual(expected, actual)
    },
    close() { db.close() },
  }
}
