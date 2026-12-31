import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer as createNetServer } from 'node:net'
import { createServer as createHttpServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Keypair, StrKey } from '@stellar/stellar-sdk'

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)))

const getFreePort = () => new Promise<number>((resolve, reject) => {
  const server = createNetServer()
  server.once('error', reject)
  server.listen(0, '127.0.0.1', () => {
    const address = server.address()
    const port = typeof address === 'object' && address ? address.port : 0
    server.close(() => resolve(port))
  })
})

const waitForServer = async (baseUrl: string, child: ReturnType<typeof spawn>) => {
  let stderr = ''
  child.stderr?.on('data', (chunk) => { stderr += chunk.toString() })
  for (let attempt = 0; attempt < 80; attempt++) {
    if (child.exitCode !== null) throw new Error(`Server exited early (${child.exitCode}): ${stderr}`)
    try {
      const response = await fetch(`${baseUrl}/`)
      if (response.ok) return
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`Server did not become ready: ${stderr}`)
}

test('seller auth, key rotation, passkey credential rules, and unauthenticated response hygiene', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'trajan-orbit-server-'))
  const dbPath = join(directory, 'receipts.db')
  const port = await getFreePort()
  const baseUrl = `http://127.0.0.1:${port}`
  const env = { ...process.env }
  delete env.STELLAR_SECRET
  delete env.PRIVATE_RELAYER_BASE_URL
  delete env.PRIVATE_RELAYER_API_KEY
  delete env.ORBIT_ADMIN_TOKEN
  delete env.MPP_MODE
  delete env.STELLAR_RECIPIENT
  Object.assign(env, {
    STELLAR_NETWORK: 'testnet',
    MPP_SECRET_KEY: 'test-secret-key-for-server-integration-tests-0123456789',
    RECEIPT_DB: dbPath,
    PORT: String(port),
    HOST: '127.0.0.1',
    PRICE_PER_CALL: '0.01',
  })

  const child = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
    cwd: repoRoot,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  try {
    await waitForServer(baseUrl, child)

    const statusBefore = await fetch(`${baseUrl}/api/setup/status`).then((r) => r.json()) as Record<string, unknown>
    assert.equal(statusBefore.configured, false)
    assert.equal(statusBefore.network, 'stellar:testnet')
    assert.equal(statusBefore.passkeyRelayerConfigured, false)
    assert.equal('credentialId' in statusBefore, false)

    const classic = Keypair.random().publicKey()
    const createResponse = await fetch(`${baseUrl}/api/setup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Integration Seller',
        address: classic,
        price: '0.01',
        network: 'testnet',
        accountType: 'stellar_wallet',
      }),
    })
    assert.equal(createResponse.status, 201)
    const created = await createResponse.json() as {
      apiKey: string
      seller: Record<string, unknown>
    }
    assert.match(created.apiKey, /^orbit_/)
    assert.equal(created.seller.address, classic)
    assert.equal('apiKeyHash' in created.seller, false)
    assert.equal('api_key_hash' in created.seller, false)
    assert.equal('credentialId' in created.seller, false)

    const badNetwork = await fetch(`${baseUrl}/api/setup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Mainnet', address: classic, price: '0.01', network: 'public' }),
    })
    assert.equal(badNetwork.status, 400)

    const crossOriginSetup = await fetch(`${baseUrl}/api/setup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
      body: JSON.stringify({ name: 'Evil', address: classic, price: '0.01', network: 'testnet' }),
    })
    assert.equal(crossOriginSetup.status, 403)
    const crossOriginDemo = await fetch(`${baseUrl}/api/demo/pay`, {
      method: 'POST',
      headers: { origin: 'https://evil.example' },
    })
    assert.equal(crossOriginDemo.status, 403)

    assert.equal((await fetch(`${baseUrl}/api/seller/me`)).status, 401)
    assert.equal((await fetch(`${baseUrl}/api/seller/me`, { headers: { authorization: 'Bearer orbit_wrong' } })).status, 401)
    assert.equal((await fetch(`${baseUrl}/api/seller/receipts`)).status, 401)

    const meBearer = await fetch(`${baseUrl}/api/seller/me`, {
      headers: { authorization: `Bearer ${created.apiKey}` },
    })
    assert.equal(meBearer.status, 200)
    const me = await meBearer.json() as Record<string, unknown>
    assert.equal(me.address, classic)
    const meHeader = await fetch(`${baseUrl}/api/seller/me`, {
      headers: { 'x-api-key': created.apiKey },
    })
    assert.equal(meHeader.status, 200)
    const receipts = await fetch(`${baseUrl}/api/seller/receipts`, {
      headers: { authorization: `Bearer ${created.apiKey}` },
    })
    assert.equal(receipts.status, 200)
    assert.deepEqual(await receipts.json(), [])

    assert.equal((await fetch(`${baseUrl}/api/setup/rotate-key`, { method: 'POST' })).status, 401)
    assert.equal((await fetch(`${baseUrl}/api/setup/rotate-key`, {
      method: 'POST',
      headers: { authorization: 'Bearer orbit_wrong' },
    })).status, 401)
    const rotating = await fetch(`${baseUrl}/api/setup/rotate-key`, {
      method: 'POST',
      headers: { authorization: `Bearer ${created.apiKey}` },
    })
    assert.equal(rotating.status, 200)
    const rotated = await rotating.json() as { apiKey: string }
    assert.match(rotated.apiKey, /^orbit_/)
    assert.notEqual(rotated.apiKey, created.apiKey)
    assert.equal((await fetch(`${baseUrl}/api/seller/me`, {
      headers: { authorization: `Bearer ${created.apiKey}` },
    })).status, 401)
    assert.equal((await fetch(`${baseUrl}/api/seller/me`, {
      headers: { authorization: `Bearer ${rotated.apiKey}` },
    })).status, 200)

    const passkeyA = StrKey.encodeContract(Buffer.alloc(32, 1))
    const passkeyB = StrKey.encodeContract(Buffer.alloc(32, 2))
    const missingCredential = await fetch(`${baseUrl}/api/setup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Passkey Seller',
        address: passkeyA,
        price: '0.01',
        network: 'testnet',
        accountType: 'passkey',
      }),
    })
    assert.equal(missingCredential.status, 400)
    const missingCredentialBody = await missingCredential.json() as { error: string }
    assert.match(missingCredentialBody.error, /credentialId/)

    const credentialId = 'credential-secret-value'
    const passkeySaved = await fetch(`${baseUrl}/api/setup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Passkey Seller',
        address: passkeyA,
        price: '0.01',
        network: 'testnet',
        accountType: 'passkey',
        credentialId,
      }),
    })
    assert.equal(passkeySaved.status, 200)
    const passkeyBody = await passkeySaved.json() as { seller: Record<string, unknown> }
    assert.equal(passkeyBody.seller.accountType, 'passkey')
    assert.doesNotMatch(JSON.stringify(passkeyBody), /credential-secret-value/)
    assert.equal('credentialId' in passkeyBody.seller, false)

    // Saving the same passkey address without re-sending the credential keeps the stored credential.
    const sameAddress = await fetch(`${baseUrl}/api/setup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Passkey Seller Renamed',
        address: passkeyA,
        price: '0.02',
        network: 'testnet',
        accountType: 'passkey',
      }),
    })
    assert.equal(sameAddress.status, 200)

    // Changing to a different passkey C-address requires a fresh credential.
    const differentAddressWithoutCredential = await fetch(`${baseUrl}/api/setup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Passkey Seller B',
        address: passkeyB,
        price: '0.02',
        network: 'testnet',
        accountType: 'passkey',
      }),
    })
    assert.equal(differentAddressWithoutCredential.status, 400)
    const differentAddressWithCredential = await fetch(`${baseUrl}/api/setup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Passkey Seller B',
        address: passkeyB,
        price: '0.02',
        network: 'testnet',
        accountType: 'passkey',
        credentialId: 'credential-b',
      }),
    })
    assert.equal(differentAddressWithCredential.status, 200)

    const meta = await fetch(`${baseUrl}/orbit/api/meta`).then((r) => r.json()) as Record<string, unknown>
    assert.equal(meta.recipient, passkeyB)
    assert.equal(meta.accountType, 'passkey')
    assert.equal(meta.passkeyRelayerConfigured, false)
    assert.equal(meta.assetIssuer, 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5')
    assert.equal(meta.assetContract, 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA')
    assert.doesNotMatch(JSON.stringify(meta), /credential-b|credential-secret-value/)

    const crossOriginPasskeySend = await fetch(`${baseUrl}/api/passkey/send`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
      body: JSON.stringify({ xdr: 'AAAA' }),
    })
    assert.equal(crossOriginPasskeySend.status, 403)
    const passkeySend = await fetch(`${baseUrl}/api/passkey/send`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ xdr: 'AAAA' }),
    })
    assert.equal(passkeySend.status, 503)
    const passkeySendBody = await passkeySend.json() as { success: boolean; error: string }
    assert.equal(passkeySendBody.success, false)
    assert.match(passkeySendBody.error, /PRIVATE_RELAYER_BASE_URL/)

    const demoSend = await fetch(`${baseUrl}/api/demo/pay`, { method: 'POST' })
    assert.equal(demoSend.status, 400)
    const demoBody = await demoSend.json() as { error: string }
    assert.match(demoBody.error, /STELLAR_SECRET/)
  } finally {
    child.kill('SIGTERM')
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve(undefined)
      child.once('exit', () => resolve(undefined))
      setTimeout(() => {
        child.kill('SIGKILL')
        resolve(undefined)
      }, 2000).unref()
    })
    rmSync(directory, { recursive: true, force: true })
  }
})


test('passkey relayer proxy forwards only validated same-origin payloads and normalizes responses', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'trajan-orbit-relayer-'))
  const dbPath = join(directory, 'receipts.db')
  const relayerPort = await getFreePort()
  const serverPort = await getFreePort()
  const serverBase = `http://127.0.0.1:${serverPort}`
  const relayed: Array<{ authorization?: string; body: unknown; url?: string }> = []
  let relayerMode: 'success' | 'redirect' | 'failure' = 'success'
  const hash = 'd'.repeat(64)
  const validFunc = 'AAAAAgAAAAB'
  const validAuth = 'AAAAAQAAAAA'

  const mockRelayer = createHttpServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => { body += chunk })
    request.on('end', () => {
      let parsed: unknown = null
      try { parsed = JSON.parse(body) } catch {}
      relayed.push({ authorization: request.headers.authorization, body: parsed, url: request.url })
      if (request.url !== '/') {
        response.writeHead(404, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ error: 'wrong path' }))
        return
      }
      if (relayerMode === 'redirect') {
        response.writeHead(302, { location: `http://127.0.0.1:${relayerPort}/other` })
        response.end()
        return
      }
      if (relayerMode === 'failure') {
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(JSON.stringify({ success: true, data: { message: 'relayer rejected' } }))
        return
      }
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ success: true, data: { hash, status: 'PENDING', transactionId: 'tx-123' } }))
    })
  })
  await new Promise<void>((resolve, reject) => {
    mockRelayer.once('error', reject)
    mockRelayer.listen(relayerPort, '127.0.0.1', () => resolve())
  })

  const env = { ...process.env }
  delete env.STELLAR_SECRET
  delete env.STELLAR_RECIPIENT
  Object.assign(env, {
    STELLAR_NETWORK: 'testnet',
    MPP_SECRET_KEY: 'test-secret-key-for-relayer-integration-tests-0123456789',
    RECEIPT_DB: dbPath,
    PORT: String(serverPort),
    HOST: '127.0.0.1',
    PRIVATE_RELAYER_BASE_URL: `http://127.0.0.1:${relayerPort}`,
    PRIVATE_RELAYER_API_KEY: 'relayer-secret-key',
  })
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
    cwd: repoRoot,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  try {
    await waitForServer(serverBase, child)

    const mismatch = await fetch(`${serverBase}/api/passkey/send`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
      body: JSON.stringify({ func: validFunc, auth: [validAuth] }),
    })
    assert.equal(mismatch.status, 403)
    assert.equal(relayed.length, 0)

    const invalid = await fetch(`${serverBase}/api/passkey/send`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: serverBase },
      body: JSON.stringify({ func: validFunc, auth: 'not-an-array' }),
    })
    assert.equal(invalid.status, 400)
    assert.equal(relayed.length, 0)

    const success = await fetch(`${serverBase}/api/passkey/send`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: serverBase },
      body: JSON.stringify({ func: validFunc, auth: [validAuth] }),
    })
    assert.equal(success.status, 200)
    assert.deepEqual(await success.json(), {
      success: true,
      hash,
      status: 'PENDING',
      transactionId: 'tx-123',
    })
    assert.equal(relayed.length, 1)
    assert.equal(relayed[0]!.authorization, 'Bearer relayer-secret-key')
    assert.deepEqual(relayed[0]!.body, { params: { func: validFunc, auth: [validAuth] } })

    relayerMode = 'redirect'
    const redirect = await fetch(`${serverBase}/api/passkey/send`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: serverBase },
      body: JSON.stringify({ xdr: 'AAAAAA==' }),
    })
    assert.equal(redirect.status, 502)
    const redirectBody = await redirect.json() as { success: boolean }
    assert.equal(redirectBody.success, false)
    assert.equal(relayed.length, 2)

    relayerMode = 'failure'
    const failure = await fetch(`${serverBase}/api/passkey/send`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: serverBase },
      body: JSON.stringify({ xdr: 'AAAAAA==' }),
    })
    assert.equal(failure.status, 502)
    const failureBody = await failure.json() as { success: boolean; error: string }
    assert.equal(failureBody.success, false)
    assert.match(failureBody.error, /relayer rejected/)
  } finally {
    child.kill('SIGTERM')
    await new Promise((resolve) => {
      if (child.exitCode !== null) return resolve(undefined)
      child.once('exit', () => resolve(undefined))
      setTimeout(() => {
        child.kill('SIGKILL')
        resolve(undefined)
      }, 2000).unref()
    })
    await new Promise<void>((resolve) => mockRelayer.close(() => resolve()))
    rmSync(directory, { recursive: true, force: true })
  }
})
