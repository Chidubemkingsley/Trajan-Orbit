import test from 'node:test'
import assert from 'node:assert/strict'
import {
  isValidRelayerBaseUrl,
  normalizeRelayerResponse,
  validateRelayerPayload,
} from '../src/relayer.ts'

const hash = 'ab'.repeat(32)
const validFunc = 'AAAAAgAAAAB'
const validAuth = 'AAAAAQAAAAA'

test('validateRelayerPayload accepts func/auth or xdr payloads without mixing them', () => {
  assert.deepEqual(
    validateRelayerPayload({ func: validFunc, auth: [validAuth] }),
    { ok: true, params: { func: validFunc, auth: [validAuth] } },
  )
  assert.deepEqual(
    validateRelayerPayload({ func: validFunc, auth: [] }),
    { ok: true, params: { func: validFunc, auth: [] } },
  )
  assert.deepEqual(
    validateRelayerPayload({ xdr: 'AAAAAgAAAAB' }),
    { ok: true, params: { xdr: 'AAAAAgAAAAB' } },
  )
  assert.deepEqual(validateRelayerPayload({ xdr: 'AAAAAA==' }), { ok: true, params: { xdr: 'AAAAAA==' } })
})

test('validateRelayerPayload rejects malformed and ambiguous payloads', () => {
  const invalid: Array<[unknown, RegExp]> = [
    [null, /invalid relayer payload/],
    [[], /invalid relayer payload/],
    ['xdr', /invalid relayer payload/],
    [{}, /missing relayer transaction payload/],
    [{ func: validFunc }, /auth must be an array/],
    [{ auth: [validAuth] }, /func must be a base64/],
    [{ func: '', auth: [] }, /func must be a base64/],
    [{ func: 'not base64!', auth: [] }, /func must be a base64/],
    [{ func: validFunc, auth: 'not-array' }, /auth must be an array/],
    [{ func: validFunc, auth: ['bad!'] }, /each auth entry must be a base64/],
    [{ func: validFunc, auth: Array.from({ length: 65 }, () => validAuth) }, /auth must be an array/],
    [{ xdr: '' }, /xdr must be a base64/],
    [{ xdr: 'not base64!' }, /xdr must be a base64/],
    [{ xdr: 'A'.repeat(200_001) }, /xdr must be a base64/],
    [{ func: validFunc, auth: [], xdr: 'AAAA' }, /either func\/auth or xdr, not both/],
  ]
  for (const [payload, pattern] of invalid) {
    const result = validateRelayerPayload(payload)
    assert.equal(result.ok, false)
    if (!result.ok) assert.match(result.error, pattern)
  }
})

test('normalizeRelayerResponse flattens OpenZeppelin Channels responses', () => {
  assert.deepEqual(normalizeRelayerResponse(200, { success: true, hash }), {
    status: 200,
    body: { success: true, hash },
  })
  assert.deepEqual(
    normalizeRelayerResponse(200, { success: true, data: { hash, status: 'PENDING', transactionId: 'tx-1' } }),
    { status: 200, body: { success: true, hash, status: 'PENDING', transactionId: 'tx-1' } },
  )
  assert.deepEqual(
    normalizeRelayerResponse(200, { data: { result: { hash, status: 'confirmed' } } }),
    { status: 200, body: { success: true, hash, status: 'confirmed' } },
  )
  assert.deepEqual(
    normalizeRelayerResponse(201, { response: { txHash: hash } }),
    { status: 200, body: { success: true, hash } },
  )
  assert.deepEqual(
    normalizeRelayerResponse(200, { transactionHash: hash }),
    { status: 200, body: { success: true, hash } },
  )
})

test('normalizeRelayerResponse reports upstream failures and invalid hashes', () => {
  assert.deepEqual(
    normalizeRelayerResponse(400, { error: { message: 'invalid auth', code: 'BAD_AUTH' } }),
    {
      status: 400,
      body: { success: false, error: 'invalid auth', errorCode: 'BAD_AUTH' },
    },
  )
  assert.deepEqual(
    normalizeRelayerResponse(500, { data: { message: 'relayer exploded' } }),
    { status: 500, body: { success: false, error: 'relayer exploded' } },
  )
  assert.deepEqual(
    normalizeRelayerResponse(200, { success: false, error: 'REJECTED' }),
    { status: 502, body: { success: false, error: 'Relayer rejected the request (REJECTED)', errorCode: 'REJECTED' } },
  )
  assert.deepEqual(
    normalizeRelayerResponse(502, null),
    { status: 502, body: { success: false, error: 'Relayer returned HTTP 502.' } },
  )
  assert.deepEqual(
    normalizeRelayerResponse(200, { hash: 'not-a-hash' }),
    { status: 502, body: { success: false, error: 'Relayer response did not include a valid Stellar transaction hash.' } },
  )
  assert.deepEqual(
    normalizeRelayerResponse(200, {}),
    { status: 502, body: { success: false, error: 'Relayer response did not include a valid Stellar transaction hash.' } },
  )
  // Hash nested more than a few layers still fails closed.
  assert.equal(normalizeRelayerResponse(200, { data: { data: { data: {} } } }).body.success, false)
})

test('isValidRelayerBaseUrl restricts plaintext HTTP to loopback', () => {
  assert.equal(isValidRelayerBaseUrl('https://channels.openzeppelin.com/testnet'), true)
  assert.equal(isValidRelayerBaseUrl('http://127.0.0.1:8080'), true)
  assert.equal(isValidRelayerBaseUrl('http://localhost:8080/api'), true)
  assert.equal(isValidRelayerBaseUrl('http://example.com'), false)
  assert.equal(isValidRelayerBaseUrl('ftp://example.com'), false)
  assert.equal(isValidRelayerBaseUrl('not a url'), false)
  assert.equal(isValidRelayerBaseUrl(undefined), false)
})
