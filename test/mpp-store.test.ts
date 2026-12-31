import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createMppStore } from '../src/mpp-store.ts'

test('durable MPP store supports get/put/delete and compare-and-set transitions', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'trajan-orbit-mpp-store-'))
  const dbPath = join(directory, 'receipts.db')
  const store = await createMppStore(dbPath)

  assert.equal(await store.get('missing'), null)
  await store.put('challenge:alpha', { state: 'pending', attempts: 1 })
  assert.deepEqual(await store.get('challenge:alpha'), { state: 'pending', attempts: 1 })

  const updated = await store.update<string>('challenge:alpha', (current) => {
    assert.deepEqual(current, { state: 'pending', attempts: 1 })
    return { op: 'set', value: { state: 'used' }, result: 'claimed' }
  })
  assert.equal(updated, 'claimed')
  assert.deepEqual(await store.get('challenge:alpha'), { state: 'used' })

  const noop = await store.update<string>('challenge:alpha', (current) => {
    assert.deepEqual(current, { state: 'used' })
    return { op: 'noop', result: 'already-used' }
  })
  assert.equal(noop, 'already-used')

  const deleted = await store.update<string>('challenge:alpha', () => ({ op: 'delete', result: 'deleted' }))
  assert.equal(deleted, 'deleted')
  assert.equal(await store.get('challenge:alpha'), null)
  store.close()
  rmSync(directory, { recursive: true, force: true })
})

test('durable MPP store atomic claim allows exactly one concurrent winner and survives reopen', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'trajan-orbit-mpp-cas-'))
  const dbPath = join(directory, 'receipts.db')
  const store = await createMppStore(dbPath)

  const claims = await Promise.all(
    Array.from({ length: 12 }, (_, index) =>
      store.update<boolean>('challenge:replay', (current) => current
        ? { op: 'noop', result: false }
        : { op: 'set', value: { used: true, winner: index }, result: true }),
    ),
  )
  assert.equal(claims.filter(Boolean).length, 1)
  assert.deepEqual(await store.get('challenge:replay'), {
    used: true,
    winner: claims.indexOf(true),
  })
  store.close()

  // A fresh store/client (another serverless instance) still sees the claimed challenge.
  const reopened = await createMppStore(dbPath)
  const secondClaim = await reopened.update<boolean>('challenge:replay', (current) => current
    ? { op: 'noop', result: false }
    : { op: 'set', value: { used: true }, result: true })
  assert.equal(secondClaim, false)
  reopened.close()
  rmSync(directory, { recursive: true, force: true })
})
