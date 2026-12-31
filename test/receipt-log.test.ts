import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createReceiptLog } from '../src/receipt-log.ts'
import { createConsole } from '../src/console.ts'
import {
  TESTNET_USDC_CODE,
  TESTNET_USDC_ISSUER,
  TESTNET_USDC_SAC,
} from '../src/testnet-constants.ts'

const tempDb = () => {
  const directory = mkdtempSync(join(tmpdir(), 'trajan-orbit-'))
  return { directory, dbPath: join(directory, 'receipts.db') }
}

const baseRow = {
  challenge_id: 'challenge-1',
  tx_hash: 'tx-1',
  payer: 'G-PAYER',
  amount: '0.01',
  currency: 'USDC',
  recipient: 'G-SELLER',
  route: '/api/premium',
  http_method: 'GET',
  network: 'stellar:testnet',
  ledger: null,
  fee_payer: null,
  created_at: '2026-12-29T12:00:00.000Z',
}

test('receipt log inserts and de-duplicates challenge and transaction IDs', async () => {
  const temp = tempDb()
  const log = await createReceiptLog(temp.dbPath)
  await log.insert(baseRow)
  await log.insert(baseRow)
  await log.insert({ ...baseRow, challenge_id: 'challenge-2', tx_hash: 'tx-2' })
  await log.insert({ ...baseRow, challenge_id: 'challenge-3', tx_hash: 'tx-1' })
  assert.equal((await log.list()).length, 2)
  assert.equal((await log.get('tx-1'))?.challenge_id, 'challenge-1')
  assert.equal((await log.get('tx-2'))?.challenge_id, 'challenge-2')
  log.close()
  rmSync(temp.directory, { recursive: true, force: true })
})

test('receipt log migrates legacy SAC rows without double-converting decimals', async () => {
  const temp = tempDb()
  const legacy = new DatabaseSync(temp.dbPath)
  legacy.exec(`
    CREATE TABLE receipts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      challenge_id TEXT NOT NULL,
      tx_hash TEXT NOT NULL,
      payer TEXT,
      amount TEXT NOT NULL,
      currency TEXT NOT NULL,
      recipient TEXT NOT NULL,
      route TEXT NOT NULL,
      http_method TEXT NOT NULL,
      network TEXT NOT NULL,
      ledger INTEGER,
      fee_payer TEXT,
      created_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX receipts_challenge_id ON receipts(challenge_id);
  `)
  const insert = legacy.prepare(`
    INSERT INTO receipts (challenge_id, tx_hash, payer, amount, currency, recipient, route, http_method, network, ledger, fee_payer, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  insert.run('legacy-atomic', 'a'.repeat(64), null, '100000', TESTNET_USDC_SAC, 'G-OLD', '/api/premium', 'GET', 'stellar:testnet', null, null, '2026-12-28T17:39:03.428Z')
  insert.run('legacy-decimal', 'b'.repeat(64), null, '0.01', TESTNET_USDC_SAC, 'G-OLD', '/api/premium', 'GET', 'stellar:testnet', null, null, '2026-12-28T18:44:07.737Z')
  insert.run('legacy-usdc', 'c'.repeat(64), 'G-PAYER', '12.5', 'USDC', 'G-OLD', '/api/premium', 'GET', 'stellar:testnet', 10, null, '2026-12-28T19:00:00.000Z')
  insert.run('legacy-other', 'd'.repeat(64), 'G-PAYER', '2', 'EURC', 'G-OLD', '/api/premium', 'GET', 'stellar:testnet', 11, null, '2026-12-28T20:00:00.000Z')
  legacy.close()

  const log = await createReceiptLog(temp.dbPath)
  const atomic = (await log.get('a'.repeat(64)))!
  assert.equal(atomic.amount, '0.01')
  assert.equal(atomic.currency, TESTNET_USDC_CODE)
  assert.equal(atomic.asset_issuer, TESTNET_USDC_ISSUER)
  assert.equal(atomic.asset_contract, TESTNET_USDC_SAC)
  assert.equal(atomic.recipient, 'G-OLD')

  const decimal = (await log.get('b'.repeat(64)))!
  assert.equal(decimal.amount, '0.01')
  assert.equal(decimal.currency, TESTNET_USDC_CODE)
  assert.equal(decimal.asset_issuer, TESTNET_USDC_ISSUER)
  assert.equal(decimal.asset_contract, TESTNET_USDC_SAC)

  const usdc = (await log.get('c'.repeat(64)))!
  assert.equal(usdc.amount, '12.5')
  assert.equal(usdc.currency, TESTNET_USDC_CODE)
  assert.equal(usdc.asset_issuer, TESTNET_USDC_ISSUER)
  assert.equal(usdc.asset_contract, TESTNET_USDC_SAC)

  const other = (await log.get('d'.repeat(64)))!
  assert.equal(other.amount, '2')
  assert.equal(other.currency, 'EURC')
  assert.equal(other.asset_issuer, null)
  assert.equal(other.asset_contract, null)
  log.close()

  // Re-opening must be idempotent and keep already-migrated amounts.
  const reopened = await createReceiptLog(temp.dbPath)
  assert.equal((await reopened.get('a'.repeat(64)))!.amount, '0.01')
  assert.equal((await reopened.get('b'.repeat(64)))!.amount, '0.01')
  assert.equal((await reopened.list()).length, 4)
  reopened.close()
  rmSync(temp.directory, { recursive: true, force: true })
})

test('receipt log normalizes inserted SAC amounts and backfills verification metadata', async () => {
  const temp = tempDb()
  const log = await createReceiptLog(temp.dbPath)
  await log.insert({
    ...baseRow,
    challenge_id: 'sac',
    tx_hash: 'e'.repeat(64),
    amount: '250000',
    currency: TESTNET_USDC_SAC,
    asset_issuer: undefined as never,
    asset_contract: undefined as never,
  })
  const stored = (await log.get('e'.repeat(64)))!
  assert.equal(stored.amount, '0.025')
  assert.equal(stored.currency, TESTNET_USDC_CODE)
  assert.equal(stored.asset_issuer, TESTNET_USDC_ISSUER)
  assert.equal(stored.asset_contract, TESTNET_USDC_SAC)

  await log.updateVerification('e'.repeat(64), {
    ledger: 12345,
    fee_payer: 'G-FEE',
    payer: 'G-PAYER',
    asset_issuer: TESTNET_USDC_ISSUER,
    asset_contract: TESTNET_USDC_SAC,
  })
  let updated = (await log.get('e'.repeat(64)))!
  assert.equal(updated.ledger, 12345)
  assert.equal(updated.fee_payer, 'G-FEE')
  assert.equal(updated.payer, 'G-PAYER')

  // Null patch fields must not erase previously backfilled metadata.
  await log.updateVerification('e'.repeat(64), { ledger: 22222 })
  updated = (await log.get('e'.repeat(64)))!
  assert.equal(updated.ledger, 22222)
  assert.equal(updated.fee_payer, 'G-FEE')
  assert.equal(updated.payer, 'G-PAYER')
  log.close()
  rmSync(temp.directory, { recursive: true, force: true })
})

test('receipt log filters and stats by recipient', async () => {
  const temp = tempDb()
  const log = await createReceiptLog(temp.dbPath)
  const now = new Date().toISOString()
  await log.insert({ ...baseRow, challenge_id: 'a1', tx_hash: '1'.repeat(64), recipient: 'G-A', payer: 'G-P1', created_at: now })
  await log.insert({ ...baseRow, challenge_id: 'a2', tx_hash: '2'.repeat(64), recipient: 'G-A', payer: 'G-P2', created_at: now })
  await log.insert({ ...baseRow, challenge_id: 'b1', tx_hash: '3'.repeat(64), recipient: 'G-B', payer: 'G-P1', created_at: '2020-01-01T00:00:00.000Z' })
  await log.insert({ ...baseRow, challenge_id: 'b2', tx_hash: '4'.repeat(64), recipient: 'G-B', payer: null, created_at: '2020-01-01T00:00:00.000Z' })

  assert.equal((await log.list()).length, 4)
  assert.deepEqual((await log.list(10, 0, 'G-A')).map((row) => row.challenge_id), ['a2', 'a1'])
  assert.equal((await log.list(1, 1, 'G-B')).length, 1)
  assert.deepEqual(await log.stats('G-A'), { calls: 2, payers: 2, calls_today: 2 })
  assert.deepEqual(await log.stats('G-B'), { calls: 2, payers: 1, calls_today: 0 })
  assert.deepEqual(await log.stats(), { calls: 4, payers: 2, calls_today: 2 })
  log.close()
  rmSync(temp.directory, { recursive: true, force: true })
})

test('console serves recipient-filtered metadata, receipts, stats, CSV, verification, and balance', async () => {
  const temp = tempDb()
  const log = await createReceiptLog(temp.dbPath)
  await log.insert({ ...baseRow, challenge_id: 'challenge-a', tx_hash: 'a'.repeat(64), recipient: 'G-SELLER', payer: 'G-P1', created_at: new Date().toISOString() })
  await log.insert({ ...baseRow, challenge_id: 'challenge-old', tx_hash: 'b'.repeat(64), recipient: 'G-OLD', payer: 'G-P2', created_at: '2020-01-01T00:00:00.000Z' })

  let verifyCalls = 0
  let verifyShouldFail = false
  const app = createConsole(log, {
    network: 'stellar:testnet',
    recipient: 'G-DEFAULT',
    getRecipient: () => 'G-SELLER',
    currency: 'USDC',
    assetIssuer: TESTNET_USDC_ISSUER,
    assetContract: TESTNET_USDC_SAC,
    explorerBase: 'https://stellar.expert/explorer/testnet/tx/',
    getPrice: () => '0.01',
    accountType: () => 'stellar_wallet',
    credentialId: () => 'secret-credential-id',
    verify: async (txHash) => {
      verifyCalls++
      if (verifyShouldFail) throw new Error('rpc down')
      return { status: 'SUCCESS', verified: true, ledger: txHash.startsWith('a') ? 123 : 456 }
    },
    getUsdcBalance: async (address) => ({ balance: address === 'G-SELLER' ? '1.5' : '0' }),
  })

  const metaResponse = await app.request('/api/meta')
  assert.equal(metaResponse.status, 200)
  const meta = await metaResponse.json()
  assert.equal(meta.network, 'stellar:testnet')
  assert.equal(meta.recipient, 'G-SELLER')
  assert.equal(meta.assetIssuer, TESTNET_USDC_ISSUER)
  assert.equal(meta.assetContract, TESTNET_USDC_SAC)
  assert.equal('credentialId' in meta, false)
  assert.doesNotMatch(JSON.stringify(meta), /secret-credential-id/)

  const defaultReceipts = await (await app.request('/api/receipts')).json() as Array<{ challenge_id: string }>
  assert.deepEqual(defaultReceipts.map((row) => row.challenge_id), ['challenge-a'])
  const allReceipts = await (await app.request('/api/receipts?all=1')).json() as Array<{ challenge_id: string }>
  assert.deepEqual(allReceipts.map((row) => row.challenge_id).sort(), ['challenge-a', 'challenge-old'])
  const explicitReceipts = await (await app.request('/api/receipts?recipient=G-OLD')).json() as Array<{ challenge_id: string }>
  assert.deepEqual(explicitReceipts.map((row) => row.challenge_id), ['challenge-old'])

  const defaultStats = await (await app.request('/api/stats')).json()
  assert.equal(defaultStats.calls, 1)
  const allStats = await (await app.request('/api/stats?all=1')).json()
  assert.equal(allStats.calls, 2)

  const csv = await app.request('/api/receipts.csv')
  assert.equal(csv.status, 200)
  const csvText = await csv.text()
  assert.match(csvText, /challenge-a/)
  assert.doesNotMatch(csvText, /challenge-old/)
  assert.match(csvText, new RegExp(TESTNET_USDC_ISSUER))
  assert.match(csvText, /asset_contract/)
  assert.match(await (await app.request('/api/receipts.csv?all=1')).text(), /challenge-old/)

  const verification = await app.request(`/api/verify/${'a'.repeat(64)}`)
  assert.deepEqual(await verification.json(), { txHash: 'a'.repeat(64), status: 'SUCCESS', verified: true, ledger: 123 })
  assert.equal(verifyCalls, 1)
  assert.equal((await log.get('a'.repeat(64)))!.ledger, 123)

  verifyShouldFail = true
  const failedVerification = await app.request(`/api/verify/${'a'.repeat(64)}`)
  assert.equal(failedVerification.status, 502)
  const failedBody = await failedVerification.json()
  assert.equal(failedBody.verified, false)
  assert.match(failedBody.error, /rpc down/)

  const missing = await app.request('/api/verify/nope')
  assert.equal(missing.status, 404)

  const balance = await app.request('/api/balance')
  assert.deepEqual(await balance.json(), { address: 'G-SELLER', asset: 'USDC', balance: '1.5' })

  log.close()
  rmSync(temp.directory, { recursive: true, force: true })
})
