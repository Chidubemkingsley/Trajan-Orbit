import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Keypair } from '@stellar/stellar-sdk'
import { buyerRecipientPolicyOption } from '../src/buyer-config.ts'
import { BuyerPolicy } from '../src/policy.ts'
import { createSellerStore } from '../src/seller.ts'

test('buyer recipient defaults follow the saved seller address unless env explicitly overrides it', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'trajan-orbit-buyer-config-'))
  const dbPath = join(directory, 'receipts.db')
  const sellerAddress = Keypair.random().publicKey()
  const envRecipient = Keypair.random().publicKey()
  const previous = {
    BUYER_ALLOWED_RECIPIENT: process.env.BUYER_ALLOWED_RECIPIENT,
    BUYER_ALLOWED_RECIPIENTS: process.env.BUYER_ALLOWED_RECIPIENTS,
    STELLAR_RECIPIENT: process.env.STELLAR_RECIPIENT,
  }
  try {
    delete process.env.BUYER_ALLOWED_RECIPIENT
    delete process.env.BUYER_ALLOWED_RECIPIENTS
    delete process.env.STELLAR_RECIPIENT

    assert.deepEqual(await buyerRecipientPolicyOption(dbPath), {})

    const store = await createSellerStore(dbPath)
    await store.create({ name: 'Saved Seller', address: sellerAddress, price: '0.01' })
    store.close()

    const option = await buyerRecipientPolicyOption(dbPath)
    assert.deepEqual(option, { recipient: sellerAddress })
    const policy = new BuyerPolicy({
      ...option,
      maxPerCall: '0.05',
      taskBudget: '0.1',
      allowedUrls: ['http://127.0.0.1:3001/api/premium'],
      allowedTools: ['word_count'],
    })
    assert.deepEqual(policy.allowedRecipients, [sellerAddress])

    process.env.BUYER_ALLOWED_RECIPIENT = envRecipient
    assert.deepEqual(await buyerRecipientPolicyOption(dbPath), {})

    delete process.env.BUYER_ALLOWED_RECIPIENT
    process.env.BUYER_ALLOWED_RECIPIENTS = `${sellerAddress},${envRecipient}`
    assert.deepEqual(await buyerRecipientPolicyOption(dbPath), {})
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    rmSync(directory, { recursive: true, force: true })
  }
})
