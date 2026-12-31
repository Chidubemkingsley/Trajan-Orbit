import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { DatabaseSync } from 'node:sqlite'
import { createSellerStore } from '../src/seller.ts'

test('seller setup generates a one-time API key and stores only its hash', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'trajan-orbit-seller-'))
  const store = await createSellerStore(join(directory, 'receipts.db'))
  const address = Keypair.random().publicKey()
  const created = await store.create({ name: 'Example API', address, price: '0.01' })

  assert.match(created.apiKey, /^orbit_[A-Za-z0-9_-]{32}$/)
  assert.equal(created.seller.address, address)
  assert.equal(created.seller.network, 'testnet')
  assert.equal(await store.verifyKey(created.apiKey), true)
  assert.equal(await store.verifyKey('orbit_wrong'), false)
  assert.equal('api_key_hash' in created.seller, true)

  await assert.rejects(() => store.create({ name: 'Overwritten', address, price: '1' }), /already configured/)
  const updated = await store.updateProfile({ name: 'Renamed API', address, price: '0.02' })
  assert.equal(updated.name, 'Renamed API')
  assert.equal(await store.verifyKey(created.apiKey), true)

  const passkeyAddress = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAE2OXI'
  const passkey = await store.updateProfile({ name: 'Passkey Seller', address: passkeyAddress, price: '0.02', accountType: 'passkey', credentialId: 'credential-123' })
  assert.equal(passkey.account_type, 'passkey')
  assert.equal(passkey.credential_id, 'credential-123')

  const rotated = await store.rotateKey()
  assert.notEqual(rotated, created.apiKey)
  assert.equal(await store.verifyKey(created.apiKey), false)
  assert.equal(await store.verifyKey(rotated), true)
  store.close()
  rmSync(directory, { recursive: true, force: true })
})
test('seller store reset removes the saved seller and allows a fresh key to be created', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'trajan-orbit-seller-reset-'))
  const store = await createSellerStore(join(directory, 'receipts.db'))
  const address = Keypair.random().publicKey()
  const created = await store.create({ name: 'Seller', address, price: '0.01' })

  assert.equal(await store.reset(), true)
  assert.equal(await store.get(), undefined)
  assert.equal(await store.verifyKey(created.apiKey), false)
  assert.equal(await store.reset(), false)

  const fresh = await store.create({ name: 'Fresh Seller', address, price: '0.01' })
  assert.notEqual(fresh.apiKey, created.apiKey)
  assert.equal(await store.verifyKey(created.apiKey), false)
  assert.equal(await store.verifyKey(fresh.apiKey), true)

  store.close()
  rmSync(directory, { recursive: true, force: true })
})

test('seller passkey credentials are kept only for the same address and cleared for classic wallets', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'trajan-orbit-seller-cred-'))
  const store = await createSellerStore(join(directory, 'receipts.db'))
  const passkeyA = StrKey.encodeContract(Buffer.alloc(32, 1))
  const passkeyB = StrKey.encodeContract(Buffer.alloc(32, 2))
  const classic = Keypair.random().publicKey()

  const created = await store.create({
    name: 'Passkey Seller',
    address: passkeyA,
    price: '0.01',
    accountType: 'passkey',
    credentialId: '  credential-a  ',
  })
  assert.equal(created.seller.account_type, 'passkey')
  assert.equal(created.seller.credential_id, 'credential-a')

  // Omitting the credential for the same address preserves the stored one.
  const sameAddress = await store.updateProfile({ name: 'Renamed', address: passkeyA, price: '0.02', accountType: 'passkey' })
  assert.equal(sameAddress.credential_id, 'credential-a')

  // Changing passkey address without a new credential clears it.
  const changedWithoutCredential = await store.updateProfile({ name: 'Changed', address: passkeyB, price: '0.02', accountType: 'passkey' })
  assert.equal(changedWithoutCredential.credential_id, null)

  // Supplying a new credential for the new address stores it.
  const changedWithCredential = await store.updateProfile({ name: 'Changed', address: passkeyB, price: '0.02', accountType: 'passkey', credentialId: 'credential-b' })
  assert.equal(changedWithCredential.credential_id, 'credential-b')

  // Switching to a classic wallet clears the passkey credential.
  const classicSeller = await store.updateProfile({ name: 'Classic', address: classic, price: '0.02', accountType: 'stellar_wallet', credentialId: 'ignored' })
  assert.equal(classicSeller.account_type, 'stellar_wallet')
  assert.equal(classicSeller.credential_id, null)

  // Blank credential values normalize to null.
  const blankCredential = await store.updateProfile({ name: 'Passkey Blank', address: passkeyA, price: '0.02', accountType: 'passkey', credentialId: '   ' })
  assert.equal(blankCredential.credential_id, null)

  store.close()
  rmSync(directory, { recursive: true, force: true })
})

test('seller key rotation requires an existing seller and rejects blank keys', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'trajan-orbit-seller-rotate-'))
  const store = await createSellerStore(join(directory, 'receipts.db'))
  await assert.rejects(() => store.rotateKey(), /Create the seller before rotating/)
  assert.equal(await store.verifyKey(''), false)

  const created = await store.create({ name: 'Seller', address: Keypair.random().publicKey(), price: '0.01' })
  const rotated = await store.rotateKey()
  assert.match(rotated, /^orbit_/)
  assert.notEqual(rotated, created.apiKey)
  assert.equal(await store.verifyKey(created.apiKey), false)
  assert.equal(await store.verifyKey(rotated), true)
  assert.equal(await store.verifyKey(''), false)
  assert.equal(await store.verifyKey('orbit_wrong'), false)
  store.close()
  rmSync(directory, { recursive: true, force: true })
})

test('seller store migrates legacy rows to Testnet and removes blank credential IDs', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'trajan-orbit-seller-migrate-'))
  const dbPath = join(directory, 'receipts.db')
  const legacy = new DatabaseSync(dbPath)
  legacy.exec(`
    CREATE TABLE seller (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      name TEXT NOT NULL,
      address TEXT NOT NULL,
      price TEXT NOT NULL,
      network TEXT NOT NULL,
      api_key_prefix TEXT NOT NULL,
      api_key_hash TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    INSERT INTO seller (id, name, address, price, network, api_key_prefix, api_key_hash, updated_at)
    VALUES (1, 'Legacy', 'GD6JJH6KH7Z52KHNKZP6CIICHNVSYYJHYFSRQ7C535IFO32TFSMZAQFQ', '0.01', 'public', 'orbit_legacy', 'not-a-valid-hash', '2026-01-01T00:00:00.000Z');
  `)
  legacy.close()

  const store = await createSellerStore(dbPath)
  const seller = (await store.get())!
  assert.equal(seller.network, 'testnet')
  assert.equal(seller.account_type, 'stellar_wallet')
  assert.equal(seller.credential_id, null)
  store.close()
  rmSync(directory, { recursive: true, force: true })
})
