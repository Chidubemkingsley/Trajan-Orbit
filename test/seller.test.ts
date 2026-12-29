import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Keypair } from '@stellar/stellar-sdk'
import { createSellerStore } from '../src/seller.ts'

test('seller setup generates a one-time API key and stores only its hash', () => {
  const directory = mkdtempSync(join(tmpdir(), 'trajan-orbit-seller-'))
  const store = createSellerStore(join(directory, 'receipts.db'))
  const address = Keypair.random().publicKey()
  const created = store.create({ name: 'Example API', address, price: '0.01' })

  assert.match(created.apiKey, /^orbit_[A-Za-z0-9_-]{32}$/)
  assert.equal(created.seller.address, address)
  assert.equal(created.seller.network, 'testnet')
  assert.equal(store.verifyKey(created.apiKey), true)
  assert.equal(store.verifyKey('orbit_wrong'), false)
  assert.equal('api_key_hash' in created.seller, true)

  assert.throws(() => store.create({ name: 'Overwritten', address, price: '1' }), /already configured/)
  const updated = store.updateProfile({ name: 'Renamed API', address, price: '0.02' })
  assert.equal(updated.name, 'Renamed API')
  assert.equal(store.verifyKey(created.apiKey), true)

  const passkeyAddress = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAE2OXI'
  const passkey = store.updateProfile({ name: 'Passkey Seller', address: passkeyAddress, price: '0.02', accountType: 'passkey', credentialId: 'credential-123' })
  assert.equal(passkey.account_type, 'passkey')
  assert.equal(passkey.credential_id, 'credential-123')

  const rotated = store.rotateKey()
  assert.notEqual(rotated, created.apiKey)
  assert.equal(store.verifyKey(created.apiKey), false)
  assert.equal(store.verifyKey(rotated), true)
  store.close()
  rmSync(directory, { recursive: true, force: true })
})