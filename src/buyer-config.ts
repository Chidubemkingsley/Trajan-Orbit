import { existsSync } from 'node:fs'
import { createSellerStore } from './seller.js'

/**
 * Default buyer recipient pinning to the seller address stored by /setup.
 * Explicit BUYER_ALLOWED_RECIPIENT(S) overrides always win.
 */
export function buyerRecipientPolicyOption(
  dbPath = process.env.RECEIPT_DB ?? '.trajan-orbit/receipts.db',
): { recipient?: string } {
  const hasExplicitOverride = Boolean(
    process.env.BUYER_ALLOWED_RECIPIENTS?.trim() || process.env.BUYER_ALLOWED_RECIPIENT?.trim(),
  )
  if (hasExplicitOverride || !existsSync(dbPath)) return {}

  const store = createSellerStore(dbPath)
  try {
    const address = store.get()?.address?.trim()
    return address ? { recipient: address } : {}
  } finally {
    store.close()
  }
}
