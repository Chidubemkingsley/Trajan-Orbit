import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Client } from '@libsql/client'
import { initializeOnce, isDuplicateColumnError, openDatabaseClient } from './database.js'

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

const normalizeCredentialId = (value: string | null | undefined): string | null => {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === 'object' ? value as Record<string, unknown> : undefined

const parseSeller = (row: unknown): SellerConfig | undefined => {
  const record = asRecord(row)
  if (!record) return undefined
  return {
    name: String(record.name ?? ''),
    address: String(record.address ?? ''),
    price: String(record.price ?? ''),
    network: (record.network === 'testnet' ? 'testnet' : 'testnet') as 'testnet',
    api_key_prefix: String(record.api_key_prefix ?? ''),
    api_key_hash: String(record.api_key_hash ?? ''),
    updated_at: String(record.updated_at ?? ''),
    account_type: record.account_type === 'passkey' ? 'passkey' : 'stellar_wallet',
    credential_id: record.credential_id == null ? null : String(record.credential_id),
  }
}

const hashKey = (key: string) => createHash('sha256').update(key).digest('hex')

const SELLER_COLUMNS = 'name, address, price, network, api_key_prefix, api_key_hash, updated_at, account_type, credential_id'

export async function createSellerStore(
  dbPath?: string,
  env: NodeJS.ProcessEnv = process.env,
) {
  const { client, target } = await openDatabaseClient(dbPath, env)

  await initializeOnce('seller', target, async () => {
    await client.execute(`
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
      )
    `)

    const columnsResult = await client.execute('PRAGMA table_info(seller)')
    const columnNames = new Set(
      columnsResult.rows.map((row) => String(asRecord(row)?.name ?? '')),
    )
    if (!columnNames.has('account_type')) {
      try {
        await client.execute("ALTER TABLE seller ADD COLUMN account_type TEXT NOT NULL DEFAULT 'stellar_wallet'")
      } catch (error) {
        if (!isDuplicateColumnError(error)) throw error
      }
    }
    if (!columnNames.has('credential_id')) {
      try {
        await client.execute('ALTER TABLE seller ADD COLUMN credential_id TEXT')
      } catch (error) {
        if (!isDuplicateColumnError(error)) throw error
      }
    }
    await client.execute("UPDATE seller SET network = 'testnet' WHERE network != 'testnet'")
    await client.execute("UPDATE seller SET credential_id = NULL WHERE credential_id IS NOT NULL AND TRIM(credential_id) = ''")
  })

  const getSeller = async (db: Client = client): Promise<SellerConfig | undefined> => {
    const result = await db.execute(`SELECT ${SELLER_COLUMNS} FROM seller WHERE id = 1`)
    return parseSeller(result.rows[0])
  }

  return {
    async get(): Promise<SellerConfig | undefined> {
      return getSeller()
    },

    async create(input: {
      name: string
      address: string
      price: string
      accountType?: 'stellar_wallet' | 'passkey'
      credentialId?: string
    }): Promise<{ seller: SellerConfig; apiKey: string }> {
      if (await getSeller()) throw new Error('A seller is already configured; update its profile instead.')
      const apiKey = 'orbit_' + randomBytes(24).toString('base64url')
      const accountType = input.accountType ?? 'stellar_wallet'
      const credentialId = accountType === 'passkey' ? normalizeCredentialId(input.credentialId) : null
      try {
        await client.execute({
          sql: `
            INSERT INTO seller (id, name, address, price, network, api_key_prefix, api_key_hash, updated_at, account_type, credential_id)
            VALUES (1, ?, ?, ?, 'testnet', ?, ?, ?, ?, ?)
          `,
          args: [
            input.name,
            input.address,
            input.price,
            apiKey.slice(0, 12),
            hashKey(apiKey),
            new Date().toISOString(),
            accountType,
            credentialId,
          ],
        })
      } catch (error) {
        if (/UNIQUE constraint failed|PRIMARY KEY/i.test(String((error as Error)?.message))) {
          throw new Error('A seller is already configured; update its profile instead.')
        }
        throw error
      }
      return { seller: (await getSeller())!, apiKey }
    },

    async updateProfile(input: {
      name: string
      address: string
      price: string
      accountType?: 'stellar_wallet' | 'passkey'
      credentialId?: string
    }): Promise<SellerConfig> {
      const existing = await getSeller()
      if (!existing) throw new Error('Create the seller before updating its profile.')
      const accountType = input.accountType ?? existing.account_type
      let credentialId = input.credentialId === undefined
        ? existing.credential_id
        : normalizeCredentialId(input.credentialId)
      if (accountType === 'stellar_wallet') {
        credentialId = null
      } else if (input.credentialId === undefined) {
        // Keep the stored passkey credential only when the setup form omits it
        // for the same passkey address. Changing address requires a new credential.
        credentialId = existing.account_type === 'passkey' && existing.address === input.address
          ? normalizeCredentialId(existing.credential_id)
          : null
      }
      await client.execute({
        sql: `
          UPDATE seller
          SET name = ?, address = ?, price = ?, account_type = ?, credential_id = ?, updated_at = ?
          WHERE id = 1
        `,
        args: [
          input.name,
          input.address,
          input.price,
          accountType,
          credentialId,
          new Date().toISOString(),
        ],
      })
      return (await getSeller())!
    },

    async updatePasskey(input: { name: string; address: string; price: string; credential_id: string }): Promise<SellerConfig> {
      if (!(await getSeller())) throw new Error('Create the seller before updating its profile.')
      await client.execute({
        sql: `
          UPDATE seller
          SET name = ?, address = ?, price = ?, account_type = 'passkey', credential_id = ?, updated_at = ?
          WHERE id = 1
        `,
        args: [
          input.name,
          input.address,
          input.price,
          normalizeCredentialId(input.credential_id),
          new Date().toISOString(),
        ],
      })
      return (await getSeller())!
    },

    async rotateKey(): Promise<string> {
      const existing = await getSeller()
      if (!existing) throw new Error('Create the seller before rotating the API key')
      const apiKey = 'orbit_' + randomBytes(24).toString('base64url')
      await client.execute({
        sql: 'UPDATE seller SET api_key_prefix = ?, api_key_hash = ?, updated_at = ? WHERE id = 1',
        args: [apiKey.slice(0, 12), hashKey(apiKey), new Date().toISOString()],
      })
      return apiKey
    },

    async verifyKey(key: string): Promise<boolean> {
      const existing = await getSeller()
      if (!existing || !key) return false
      const expected = Buffer.from(existing.api_key_hash, 'hex')
      const actual = Buffer.from(hashKey(key), 'hex')
      return expected.length === actual.length && timingSafeEqual(expected, actual)
    },

    async reset(): Promise<boolean> {
      const result = await client.execute('DELETE FROM seller WHERE id = 1')
      return Number(result.rowsAffected) > 0
    },

    close() {
      client.close()
    },
  }
}
