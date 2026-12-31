import { initializeOnce, openDatabaseClient } from './database.js'
import type { Store } from 'mppx/server'
import type { Client } from '@libsql/client'

type Change<value, result> =
  | { op: 'noop'; result: result }
  | { op: 'set'; value: value; result: result }
  | { op: 'delete'; result: result }

export type DurableMppStore = Store.AtomicStore & {
  close(): void
}

type StoredRow = {
  value_json: string
  version: number
}

const MAX_CAS_ATTEMPTS = 100

const parseStoredRow = (row: Record<string, unknown> | undefined): StoredRow | undefined => {
  if (!row) return undefined
  const value = row.value_json
  const version = Number(row.version)
  if (typeof value !== 'string' || !Number.isFinite(version)) return undefined
  return { value_json: value, version }
}

const readRow = async (client: Client, key: string): Promise<StoredRow | undefined> => {
  const result = await client.execute({
    sql: 'SELECT value_json, version FROM mpp_store WHERE store_key = ?',
    args: [key],
  })
  return parseStoredRow(result.rows[0] as Record<string, unknown> | undefined)
}

/**
 * Durable MPP Store backed by libSQL/SQLite.
 *
 * `update()` is implemented as an optimistic compare-and-swap loop: reads carry
 * the row version and writes only apply while that version is unchanged. The
 * callback stays synchronous, matching the mppx Store contract, and concurrent
 * callers are retried until one atomic claim wins.
 */
export async function createMppStore(
  dbInput?: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<DurableMppStore> {
  const { client, target } = await openDatabaseClient(dbInput, env)
  await initializeOnce('mpp-store', target, async () => {
    await client.execute(`
      CREATE TABLE IF NOT EXISTS mpp_store (
        store_key TEXT PRIMARY KEY NOT NULL,
        value_json TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1
      )
    `)
  })

  const store = {
    async get(key: string): Promise<unknown | null> {
      const row = await readRow(client, key)
      if (!row) return null
      return JSON.parse(row.value_json)
    },

    async put(key: string, value: unknown): Promise<void> {
      const serialized = JSON.stringify(value)
      await client.execute({
        sql: `
          INSERT INTO mpp_store (store_key, value_json, version)
          VALUES (?, ?, 1)
          ON CONFLICT(store_key) DO UPDATE SET
            value_json = excluded.value_json,
            version = mpp_store.version + 1
        `,
        args: [key, serialized],
      })
    },

    async delete(key: string): Promise<void> {
      await client.execute({
        sql: 'DELETE FROM mpp_store WHERE store_key = ?',
        args: [key],
      })
    },

    async update<result>(
      key: string,
      fn: (current: unknown | null) => Change<unknown, result>,
    ): Promise<result> {
      for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
        const row = await readRow(client, key)
        const current = row ? JSON.parse(row.value_json) : null
        const change = fn(current)

        if (change.op === 'noop') return change.result

        if (change.op === 'set') {
          const serialized = JSON.stringify(change.value)
          if (!row) {
            const insert = await client.execute({
              sql: 'INSERT INTO mpp_store (store_key, value_json, version) VALUES (?, ?, 1) ON CONFLICT(store_key) DO NOTHING',
              args: [key, serialized],
            })
            if (insert.rowsAffected === 1) return change.result
            continue
          }
          const update = await client.execute({
            sql: 'UPDATE mpp_store SET value_json = ?, version = version + 1 WHERE store_key = ? AND version = ?',
            args: [serialized, key, row.version],
          })
          if (update.rowsAffected === 1) return change.result
          continue
        }

        // delete
        if (row) {
          const deleted = await client.execute({
            sql: 'DELETE FROM mpp_store WHERE store_key = ? AND version = ?',
            args: [key, row.version],
          })
          if (deleted.rowsAffected === 1) return change.result
          continue
        }
        return change.result
      }
      throw new Error(`MPP store compare-and-set for ${JSON.stringify(key)} did not complete after ${MAX_CAS_ATTEMPTS} attempts.`)
    },

    close() {
      client.close()
    },
  }

  return store as unknown as DurableMppStore
}
