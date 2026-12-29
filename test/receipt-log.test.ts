import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createReceiptLog } from '../src/receipt-log.ts'
import { createConsole } from '../src/console.ts'

const tempDb = () => {
  const directory = mkdtempSync(join(tmpdir(), 'trajan-orbit-'))
  return { directory, dbPath: join(directory, 'receipts.db') }
}

test('receipt log inserts and de-duplicates challenge IDs', () => {
  const temp = tempDb()
  const log = createReceiptLog(temp.dbPath)
  const row = {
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
    created_at: new Date().toISOString(),
  }
  log.insert(row)
  log.insert(row)

  assert.equal(log.list().length, 1)
  assert.equal(log.get('tx-1')?.challenge_id, 'challenge-1')
  log.close()
  rmSync(temp.directory, { recursive: true, force: true })
})

test('console serves metadata, receipts and CSV', async () => {
  const temp = tempDb()
  const log = createReceiptLog(temp.dbPath)
  log.insert({
    challenge_id: 'challenge-2',
    tx_hash: 'tx-2',
    payer: 'G-PAYER',
    amount: '0.01',
    currency: 'USDC',
    recipient: 'G-SELLER',
    route: '/api/premium',
    http_method: 'GET',
    network: 'stellar:testnet',
    ledger: 123,
    fee_payer: null,
    created_at: new Date().toISOString(),
  })

  const app = createConsole(log, {
    network: 'stellar:testnet',
    recipient: 'G-SELLER',
    currency: 'USDC',
    explorerBase: 'https://stellar.expert/explorer/testnet/tx/',
    getPrice: () => '0.01',
    accountType: () => 'stellar_wallet',
    credentialId: () => null,
    verify: async () => ({ status: 'SUCCESS', verified: true, ledger: 123 }),
  })

  const meta = await app.request('/api/meta')
  assert.equal(meta.status, 200)
  assert.equal((await meta.json()).network, 'stellar:testnet')

  const csv = await app.request('/api/receipts.csv')
  assert.equal(csv.status, 200)
  assert.match(await csv.text(), /tx-2/)

  const verification = await app.request('/api/verify/tx-2')
  assert.deepEqual(await verification.json(), { txHash: 'tx-2', status: 'SUCCESS', verified: true, ledger: 123 })

  log.close()
  rmSync(temp.directory, { recursive: true, force: true })
})
