import { existsSync } from 'node:fs'
import { createSellerStore } from './seller.js'

const remoteInput = (value?: string) => Boolean(value?.trim() && /^(libsql|https?):/i.test(value.trim()))

/**
 * Default buyer recipient pinning to the seller address stored by /setup.
 * Explicit BUYER_ALLOWED_RECIPIENT(S) overrides always win. Works with local
 * libSQL files and hosted Turso databases; skips creating an absent local DB.
 */
export async function buyerRecipientPolicyOption(
  dbPath?: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ recipient?: string }> {
  const hasExplicitOverride = Boolean(
    env.BUYER_ALLOWED_RECIPIENTS?.trim() || env.BUYER_ALLOWED_RECIPIENT?.trim(),
  )
  if (hasExplicitOverride) return {}

  const explicitInput = dbPath?.trim() || env.RECEIPT_DB?.trim()
  const usesRemote = Boolean(env.TURSO_DATABASE_URL?.trim()) || remoteInput(explicitInput)
  if (!usesRemote) {
    const localPath = explicitInput || '.trajan-orbit/receipts.db'
    if (!existsSync(localPath)) return {}
  }

  const store = await createSellerStore(dbPath, env)
  try {
    const address = (await store.get())?.address?.trim()
    return address ? { recipient: address } : {}
  } finally {
    store.close()
  }
}
