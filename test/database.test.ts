import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveDatabaseTarget } from '../src/database.ts'
import { createSellerStore } from '../src/seller.ts'
import { createReceiptLog } from '../src/receipt-log.ts'

test('database target resolution uses Turso in serverless deployments and refuses ephemeral local files', () => {
  const remote = resolveDatabaseTarget(undefined, {
    TURSO_DATABASE_URL: 'libsql://trajan-orbit-test.turso.io',
    TURSO_AUTH_TOKEN: 'test-token',
  })
  assert.equal(remote.remote, true)
  assert.equal(remote.url, 'libsql://trajan-orbit-test.turso.io')
  assert.equal(remote.authToken, 'test-token')

  const https = resolveDatabaseTarget(undefined, {
    VERCEL: '1',
    TURSO_DATABASE_URL: 'https://trajan-orbit-test.turso.io',
  })
  assert.equal(https.remote, true)
  assert.equal(https.authToken, undefined)

  assert.throws(
    () => resolveDatabaseTarget(undefined, { VERCEL: '1' }),
    /TURSO_DATABASE_URL and TURSO_AUTH_TOKEN/,
  )
  assert.throws(
    () => resolveDatabaseTarget(undefined, { VERCEL: '1', RECEIPT_DB: '.trajan-orbit/receipts.db' }),
    /TURSO_DATABASE_URL and TURSO_AUTH_TOKEN/,
  )
  assert.throws(
    () => resolveDatabaseTarget(undefined, { VERCEL: '1', RECEIPT_DB: 'file:./local.db' }),
    /TURSO_DATABASE_URL and TURSO_AUTH_TOKEN/,
  )
  assert.throws(
    () => resolveDatabaseTarget('/tmp/local.db', { VERCEL: '1' }),
    /TURSO_DATABASE_URL and TURSO_AUTH_TOKEN/,
  )
  assert.throws(
    () => resolveDatabaseTarget(undefined, { TURSO_DATABASE_URL: 'file:./local.db' }),
    /must be a libsql/,
  )

  const remoteReceiptDb = resolveDatabaseTarget(undefined, {
    VERCEL: '1',
    RECEIPT_DB: 'libsql://receipts.turso.io',
    TURSO_AUTH_TOKEN: 'receipts-token',
  })
  assert.equal(remoteReceiptDb.remote, true)
  assert.equal(remoteReceiptDb.authToken, 'receipts-token')

  const local = resolveDatabaseTarget(undefined, { RECEIPT_DB: '.trajan-orbit/receipts.db' })
  assert.equal(local.remote, false)
  assert.match(local.url, /^file:/)
  assert.equal(local.authToken, undefined)

  const explicitRemote = resolveDatabaseTarget('https://custom.turso.io', { TURSO_AUTH_TOKEN: 'scoped-token' })
  assert.equal(explicitRemote.remote, true)
  assert.equal(explicitRemote.authToken, 'scoped-token')
})

test('seller profile and receipts persist across libSQL close/reopen', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'trajan-orbit-libsql-'))
  const dbPath = join(directory, 'receipts.db')
  const address = 'GD6JJH6KH7Z52KHNKZP6CIICHNVSYYJHYFSRQ7C535IFO32TFSMZAQFQ'

  const sellerStore = await createSellerStore(dbPath)
  const created = await sellerStore.create({ name: 'Persistent Seller', address, price: '0.01' })
  sellerStore.close()

  const reopenedSeller = await createSellerStore(dbPath)
  const seller = await reopenedSeller.get()
  assert.equal(seller?.name, 'Persistent Seller')
  assert.equal(seller?.address, address)
  assert.equal(await reopenedSeller.verifyKey(created.apiKey), true)
  reopenedSeller.close()

  const receiptLog = await createReceiptLog(dbPath)
  await receiptLog.insert({
    challenge_id: 'persist-challenge',
    tx_hash: 'e'.repeat(64),
    payer: 'G-PAYER',
    amount: '100000',
    currency: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
    recipient: address,
    route: '/api/premium',
    http_method: 'GET',
    network: 'stellar:testnet',
    ledger: 123,
    fee_payer: null,
    created_at: '2026-12-31T00:00:00.000Z',
  })
  receiptLog.close()

  const reopenedLog = await createReceiptLog(dbPath)
  const rows = await reopenedLog.list()
  assert.equal(rows.length, 1)
  assert.equal(rows[0]?.amount, '0.01')
  assert.equal(rows[0]?.currency, 'USDC')
  assert.equal(rows[0]?.recipient, address)
  reopenedLog.close()
  rmSync(directory, { recursive: true, force: true })
})
