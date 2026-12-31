import type { Client } from '@libsql/client'
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export type DatabaseTarget = {
  /** libSQL connection URL (file: for local SQLite, libsql:/https: for Turso). */
  url: string
  authToken?: string
  remote: boolean
  /** Non-secret cache key used to run schema initialization once per process. */
  key: string
}

const isUrlLike = (value: string) => /^(file|libsql|https?):/i.test(value)
const isRemoteLike = (value: string) => /^(libsql|https?):/i.test(value)

const ephemeralOnVercelError = () =>
  new Error(
    'Connect a Turso database to this Vercel project and set TURSO_DATABASE_URL and TURSO_AUTH_TOKEN. ' +
    'Local SQLite files do not persist in Vercel Functions.',
  )

const localFileUrl = (path: string) => {
  if (path === ':memory:') return 'file::memory:?cache=shared'
  const absolute = resolve(path)
  mkdirSync(dirname(absolute), { recursive: true })
  return pathToFileURL(absolute).href
}

export function resolveDatabaseTarget(
  input?: string,
  env: NodeJS.ProcessEnv = process.env,
): DatabaseTarget {
  const onVercel = env.VERCEL === '1'

  if (input?.trim()) {
    const value = input.trim()
    if (isUrlLike(value)) {
      const remote = isRemoteLike(value)
      if (onVercel && !remote) throw ephemeralOnVercelError()
      return {
        url: value,
        ...(remote && env.TURSO_AUTH_TOKEN?.trim() ? { authToken: env.TURSO_AUTH_TOKEN.trim() } : {}),
        remote,
        key: value,
      }
    }
    if (onVercel) throw ephemeralOnVercelError()
    const url = localFileUrl(value)
    return { url, remote: false, key: url }
  }

  const tursoUrl = env.TURSO_DATABASE_URL?.trim()
  if (tursoUrl) {
    if (!isRemoteLike(tursoUrl)) {
      throw new Error('TURSO_DATABASE_URL must be a libsql://, https://, or http:// database URL.')
    }
    const authToken = env.TURSO_AUTH_TOKEN?.trim() || undefined
    return { url: tursoUrl, ...(authToken ? { authToken } : {}), remote: true, key: tursoUrl }
  }

  const configuredDb = env.RECEIPT_DB?.trim()
  if (configuredDb && isUrlLike(configuredDb)) {
    const remote = isRemoteLike(configuredDb)
    if (onVercel && !remote) throw ephemeralOnVercelError()
    const authToken = remote ? env.TURSO_AUTH_TOKEN?.trim() || undefined : undefined
    return { url: configuredDb, ...(authToken ? { authToken } : {}), remote, key: configuredDb }
  }

  if (onVercel) throw ephemeralOnVercelError()

  const localPath = configuredDb || '.trajan-orbit/receipts.db'
  const url = localFileUrl(localPath)
  return { url, remote: false, key: url }
}

export async function openDatabaseClient(
  input?: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{
  client: Client
  target: DatabaseTarget
}> {
  const target = resolveDatabaseTarget(input, env)
  const module = target.remote ? await import('@libsql/client/web') : await import('@libsql/client/node')
  const config = {
    url: target.url,
    ...(target.authToken ? { authToken: target.authToken } : {}),
    ...(target.remote ? {} : { timeout: 5000 }),
  }
  return { client: module.createClient(config), target }
}

const initializationCache = new Map<string, Promise<void>>()

/** Run schema setup once per database/scope in this process, retrying after failures. */
export function initializeOnce(scope: string, target: DatabaseTarget, run: () => Promise<void>): Promise<void> {
  const key = `${scope}:${target.key}`
  const existing = initializationCache.get(key)
  if (existing) return existing
  const pending = run().catch((error) => {
    initializationCache.delete(key)
    throw error
  })
  initializationCache.set(key, pending)
  return pending
}

export function isDuplicateColumnError(error: unknown): boolean {
  return /duplicate column name/i.test(error instanceof Error ? error.message : String(error))
}

export function isAlreadyExistsError(error: unknown): boolean {
  return /already exists/i.test(error instanceof Error ? error.message : String(error))
}
