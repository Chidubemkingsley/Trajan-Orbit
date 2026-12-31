import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Keypair } from '@stellar/stellar-sdk'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { Mcp } from 'mppx'
import { createOrbitRuntime, getPublicOrigin, type OrbitRuntime } from '../src/app.ts'
import { createVercelHandler, restoreVercelRequest } from '../src/vercel-handler.ts'
import { createMcpClientTransport } from '../src/mcp-transport.ts'
import {
  STELLAR_TESTNET_NETWORK,
  TESTNET_USDC_SAC,
} from '../src/testnet-constants.ts'

const mppSecret = 'test-secret-key-for-vercel-handler-integration-0123456789'

test('restoreVercelRequest recovers rewritten paths, strips internal query, and preserves bodies', async () => {
  const queryRestored = restoreVercelRequest(new Request(
    'https://preview.vercel.app/api/index?__orbit_path=%2Fapi%2Fsetup%2Fstatus&keep=1',
  ))
  assert.equal(new URL(queryRestored.url).pathname, '/api/setup/status')
  assert.equal(new URL(queryRestored.url).searchParams.get('keep'), '1')
  assert.equal(new URL(queryRestored.url).searchParams.has('__orbit_path'), false)

  const headerRestored = restoreVercelRequest(new Request(
    'https://preview.vercel.app/api/index?keep=1',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-matched-path': '/orbit/api/meta' },
      body: '{"hello":"world"}',
    },
  ))
  assert.equal(new URL(headerRestored.url).pathname, '/orbit/api/meta')
  assert.equal(headerRestored.method, 'POST')
  assert.equal(await headerRestored.text(), '{"hello":"world"}')

  const mcpRestored = restoreVercelRequest(new Request(
    'https://preview.vercel.app/api/index?__orbit_path=%2Fmcp',
    { method: 'POST', body: '{}' },
  ))
  assert.equal(new URL(mcpRestored.url).pathname, '/mcp')

  const direct = new Request('https://preview.vercel.app/api/premium?x=1')
  assert.equal(restoreVercelRequest(direct), direct)

  const alreadyOriginal = restoreVercelRequest(new Request(
    'https://preview.vercel.app/api/setup/status?__orbit_path=%2Fapi%2Fsetup%2Fstatus&x=1',
  ))
  assert.equal(new URL(alreadyOriginal.url).pathname, '/api/setup/status')
  assert.equal(new URL(alreadyOriginal.url).searchParams.has('__orbit_path'), false)
})

test('getPublicOrigin honors Vercel forwarded host and protocol headers', () => {
  const request = new Request('http://internal:3000/api/demo/pay', {
    headers: {
      'x-forwarded-host': 'orbit.example.com, proxy.internal',
      'x-forwarded-proto': 'https,http',
    },
  })
  assert.equal(getPublicOrigin(request), 'https://orbit.example.com')
})

test('Vercel handler initializes lazily, retries failed init, and reuses the runtime', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'trajan-orbit-vercel-retry-'))
  const env = {
    MPP_SECRET_KEY: mppSecret,
    RECEIPT_DB: join(directory, 'receipts.db'),
    STELLAR_NETWORK: 'testnet',
  }
  let calls = 0
  const errors: unknown[] = []
  const handler = createVercelHandler({
    env,
    onError: (error) => errors.push(error),
    createRuntime: async (): Promise<OrbitRuntime> => {
      calls++
      if (calls === 1) throw new Error('database unavailable')
      return {
        app: {} as OrbitRuntime['app'],
        fetch: async (request: Request) => Response.json({
          url: request.url,
          method: request.method,
          body: request.method === 'GET' ? null : await request.text(),
        }),
        sellerStore: {} as OrbitRuntime['sellerStore'],
        receiptLog: {} as OrbitRuntime['receiptLog'],
        mppStore: {} as OrbitRuntime['mppStore'],
        close() {},
      }
    },
  })

  const failed = await handler.fetch(new Request('https://preview.vercel.app/api/index?__orbit_path=%2Fapi%2Fsetup%2Fstatus'))
  assert.equal(failed.status, 500)
  assert.deepEqual(await failed.json(), { error: 'database unavailable' })
  assert.equal(errors.length, 1)

  const first = await handler.fetch(new Request(
    'https://preview.vercel.app/api/index?__orbit_path=%2Fapi%2Fsetup&keep=1',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"name":"test"}',
    },
  ))
  assert.equal(first.status, 200)
  assert.deepEqual(await first.json(), {
    url: 'https://preview.vercel.app/api/setup?keep=1',
    method: 'POST',
    body: '{"name":"test"}',
  })

  const second = await handler.fetch(new Request('https://preview.vercel.app/api/premium'))
  assert.equal(second.status, 200)
  assert.equal(calls, 2)
  await handler.close()
  await handler.close()
  rmSync(directory, { recursive: true, force: true })
})

test('Vercel runtime serves setup, console metadata, dynamic pricing, challenges, and origin checks through rewrites', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'trajan-orbit-vercel-app-'))
  const dbPath = join(directory, 'receipts.db')
  const env = {
    STELLAR_NETWORK: 'testnet',
    MPP_SECRET_KEY: mppSecret,
    MPP_REALM: 'orbit.example',
    RECEIPT_DB: dbPath,
    PRICE_PER_CALL: '0.01',
    BUYER_MAX_PER_CALL: '0.05',
    BUYER_TASK_BUDGET: '0.10',
  }
  const handler = createVercelHandler({ env, onError: (error) => { throw error } })
  const originHeaders = {
    origin: 'https://orbit.example',
    'x-forwarded-host': 'orbit.example',
    'x-forwarded-proto': 'https',
  }
  const rewritten = (pathname: string, init?: RequestInit) =>
    new Request(`https://orbit.example/api/index?__orbit_path=${encodeURIComponent(pathname)}`, init)

  try {
    const statusBefore = await handler.fetch(rewritten('/api/setup/status'))
    assert.equal(statusBefore.status, 200)
    assert.equal((await statusBefore.json() as { configured: boolean }).configured, false)

    const classic = Keypair.random().publicKey()
    const createResponse = await handler.fetch(rewritten('/api/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...originHeaders },
      body: JSON.stringify({
        name: 'Vercel Seller',
        address: classic,
        price: '0.01',
        network: 'testnet',
        accountType: 'stellar_wallet',
      }),
    }))
    assert.equal(createResponse.status, 201)
    const created = await createResponse.json() as { apiKey: string; seller: { address: string } }
    assert.match(created.apiKey, /^orbit_/)
    assert.equal(created.seller.address, classic)

    const meta = await handler.fetch(rewritten('/orbit/api/meta'))
    assert.equal(meta.status, 200)
    const metaBody = await meta.json() as { recipient: string; price: string; accountType: string }
    assert.equal(metaBody.recipient, classic)
    assert.equal(metaBody.price, '0.01')
    assert.equal(metaBody.accountType, 'stellar_wallet')

    const update = await handler.fetch(rewritten('/api/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...originHeaders },
      body: JSON.stringify({
        name: 'Vercel Seller Updated',
        address: classic,
        price: '0.02',
        network: 'testnet',
        accountType: 'stellar_wallet',
      }),
    }))
    assert.equal(update.status, 200)
    const metaUpdated = await handler.fetch(rewritten('/orbit/api/meta'))
    assert.equal((await metaUpdated.json() as { price: string }).price, '0.02')

    const challengeResponse = await handler.fetch(rewritten('/api/premium'))
    assert.equal(challengeResponse.status, 402)
    const header = challengeResponse.headers.get('www-authenticate') ?? ''
    assert.match(header, /Payment id=/)
    const encodedRequest = /request="([^"]+)"/.exec(header)?.[1]
    assert.ok(encodedRequest)
    const challengeRequest = JSON.parse(Buffer.from(encodedRequest, 'base64url').toString('utf8')) as {
      amount: string
      currency: string
      recipient: string
      methodDetails: { network: string }
    }
    assert.equal(challengeRequest.amount, '200000')
    assert.equal(challengeRequest.currency, TESTNET_USDC_SAC)
    assert.equal(challengeRequest.recipient, classic)
    assert.equal(challengeRequest.methodDetails.network, STELLAR_TESTNET_NETWORK)

    const badOrigin = await handler.fetch(rewritten('/api/demo/pay', {
      method: 'POST',
      headers: { origin: 'https://evil.example', 'x-forwarded-host': 'orbit.example', 'x-forwarded-proto': 'https' },
    }))
    assert.equal(badOrigin.status, 403)

    const goodOriginNoSecret = await handler.fetch(rewritten('/api/demo/pay', {
      method: 'POST',
      headers: originHeaders,
    }))
    assert.equal(goodOriginNoSecret.status, 400)
    assert.match((await goodOriginNoSecret.json() as { error: string }).error, /STELLAR_SECRET/)
  } finally {
    await handler.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('optional ORBIT_ADMIN_TOKEN protects setup, demo, and passkey proxy endpoints', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'trajan-orbit-vercel-admin-'))
  const adminToken = 'orbit-admin-token-for-tests-0123456789'
  const env = {
    STELLAR_NETWORK: 'testnet',
    MPP_SECRET_KEY: mppSecret,
    RECEIPT_DB: join(directory, 'receipts.db'),
    ORBIT_ADMIN_TOKEN: adminToken,
  }
  const handler = createVercelHandler({ env, onError: (error) => { throw error } })
  const originHeaders = {
    origin: 'https://orbit.example',
    'x-forwarded-host': 'orbit.example',
    'x-forwarded-proto': 'https',
  }
  const rewritten = (pathname: string, init?: RequestInit) =>
    new Request(`https://orbit.example/api/index?__orbit_path=${encodeURIComponent(pathname)}`, init)

  try {
    const status = await handler.fetch(rewritten('/api/setup/status'))
    assert.equal(status.status, 200)
    assert.equal((await status.json() as { adminTokenRequired: boolean }).adminTokenRequired, true)

    const meta = await handler.fetch(rewritten('/orbit/api/meta'))
    assert.equal(meta.status, 200)
    assert.equal((await meta.json() as { adminTokenRequired: boolean }).adminTokenRequired, true)

    const classic = Keypair.random().publicKey()
    const setupBody = JSON.stringify({
      name: 'Protected Seller',
      address: classic,
      price: '0.01',
      network: 'testnet',
      accountType: 'stellar_wallet',
    })
    const missing = await handler.fetch(rewritten('/api/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...originHeaders },
      body: setupBody,
    }))
    assert.equal(missing.status, 401)
    assert.match((await missing.json() as { error: string }).error, /ORBIT_ADMIN_TOKEN/)

    const wrong = await handler.fetch(rewritten('/api/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...originHeaders, 'x-orbit-admin-token': 'wrong-token' },
      body: setupBody,
    }))
    assert.equal(wrong.status, 401)

    const created = await handler.fetch(rewritten('/api/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...originHeaders, 'x-orbit-admin-token': adminToken },
      body: setupBody,
    }))
    assert.equal(created.status, 201)
    const firstKey = (await created.json() as { apiKey: string }).apiKey

    const updated = await handler.fetch(rewritten('/api/setup', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...originHeaders,
        cookie: `orbit_admin=${encodeURIComponent(adminToken)}`,
      },
      body: JSON.stringify({
        name: 'Cookie Protected Seller',
        address: classic,
        price: '0.02',
        network: 'testnet',
        accountType: 'stellar_wallet',
      }),
    }))
    assert.equal(updated.status, 200)

    const rotatedWithAdminToken = await handler.fetch(rewritten('/api/setup/rotate-key', {
      method: 'POST',
      headers: { ...originHeaders, 'x-orbit-admin-token': adminToken },
    }))
    assert.equal(rotatedWithAdminToken.status, 200)
    const rotatedKey = (await rotatedWithAdminToken.json() as { apiKey: string }).apiKey
    assert.match(rotatedKey, /^orbit_/)
    assert.notEqual(rotatedKey, firstKey)
    assert.equal((await handler.fetch(rewritten('/api/seller/me', {
      headers: { authorization: `Bearer ${firstKey}` },
    }))).status, 401)
    assert.equal((await handler.fetch(rewritten('/api/seller/me', {
      headers: { authorization: `Bearer ${rotatedKey}` },
    }))).status, 200)

    const rotateWithoutAuth = await handler.fetch(rewritten('/api/setup/rotate-key', {
      method: 'POST',
      headers: originHeaders,
    }))
    assert.equal(rotateWithoutAuth.status, 401)

    const resetMissing = await handler.fetch(rewritten('/api/setup/reset', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...originHeaders },
      body: JSON.stringify({ confirm: 'reset-seller' }),
    }))
    assert.equal(resetMissing.status, 401)

    const resetWrongToken = await handler.fetch(rewritten('/api/setup/reset', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...originHeaders, 'x-orbit-admin-token': 'wrong-token' },
      body: JSON.stringify({ confirm: 'reset-seller' }),
    }))
    assert.equal(resetWrongToken.status, 401)

    const resetUnconfirmed = await handler.fetch(rewritten('/api/setup/reset', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...originHeaders, 'x-orbit-admin-token': adminToken },
      body: JSON.stringify({}),
    }))
    assert.equal(resetUnconfirmed.status, 400)

    const resetResponse = await handler.fetch(rewritten('/api/setup/reset', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...originHeaders, 'x-orbit-admin-token': adminToken },
      body: JSON.stringify({ confirm: 'reset-seller' }),
    }))
    assert.equal(resetResponse.status, 200)
    assert.equal((await resetResponse.json() as { reset: boolean; hadSeller: boolean }).hadSeller, true)

    const statusAfterReset = await handler.fetch(rewritten('/api/setup/status'))
    assert.equal(statusAfterReset.status, 200)
    assert.equal((await statusAfterReset.json() as { configured: boolean }).configured, false)

    const oldKeyAfterReset = await handler.fetch(rewritten('/api/seller/me', {
      headers: { authorization: `Bearer ${rotatedKey}` },
    }))
    assert.equal(oldKeyAfterReset.status, 401)

    const fresh = await handler.fetch(rewritten('/api/setup', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...originHeaders, 'x-orbit-admin-token': adminToken },
      body: setupBody,
    }))
    assert.equal(fresh.status, 201)
    const freshKey = (await fresh.json() as { apiKey: string }).apiKey
    assert.notEqual(freshKey, firstKey)
    assert.notEqual(freshKey, rotatedKey)

    const demoMissing = await handler.fetch(rewritten('/api/demo/pay', {
      method: 'POST',
      headers: originHeaders,
    }))
    assert.equal(demoMissing.status, 401)

    const demoWithToken = await handler.fetch(rewritten('/api/demo/pay', {
      method: 'POST',
      headers: { ...originHeaders, 'x-orbit-admin-token': adminToken },
    }))
    assert.equal(demoWithToken.status, 400)
    assert.match((await demoWithToken.json() as { error: string }).error, /STELLAR_SECRET/)

    const relayerMissing = await handler.fetch(rewritten('/api/passkey/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...originHeaders },
      body: '{}',
    }))
    assert.equal(relayerMissing.status, 401)

    const relayerWithToken = await handler.fetch(rewritten('/api/passkey/send', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...originHeaders, 'x-orbit-admin-token': adminToken },
      body: '{}',
    }))
    assert.equal(relayerWithToken.status, 503)
  } finally {
    await handler.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('hosted MCP works through the Vercel rewrite and returns a Testnet USDC payment challenge', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'trajan-orbit-vercel-mcp-'))
  const dbPath = join(directory, 'receipts.db')
  const recipient = Keypair.random().publicKey()
  const env = {
    STELLAR_NETWORK: 'testnet',
    MPP_SECRET_KEY: mppSecret,
    MPP_REALM: 'orbit.example',
    RECEIPT_DB: dbPath,
    PRICE_PER_CALL: '0.01',
    STELLAR_RECIPIENT: recipient,
  }
  const handler = createVercelHandler({ env, onError: (error) => { throw error } })
  const client = new Client({ name: 'vercel-mcp-test', version: '1.0.0' })
  let rewrittenRequests = 0
  const transport = new StreamableHTTPClientTransport(new URL('https://orbit.example/mcp'), {
    fetch: async (input, init) => {
      const url = input instanceof URL ? input : new URL(typeof input === 'string' ? input : input.url)
      const rewrittenUrl = new URL('https://orbit.example/api/index')
      rewrittenUrl.searchParams.set('__orbit_path', url.pathname)
      for (const [key, value] of url.searchParams) rewrittenUrl.searchParams.set(key, value)
      rewrittenRequests++
      return handler.fetch(new Request(rewrittenUrl, init))
    },
  })

  try {
    await client.connect(transport)
    const tools = await client.listTools()
    assert.deepEqual(tools.tools.map((tool) => tool.name), ['word_count'])
    assert.match(tools.tools[0]?.description ?? '', /0\.01 USDC/)

    await assert.rejects(
      () => client.callTool({ name: 'word_count', arguments: { text: 'hello hosted mcp' } }),
      (error: unknown) => {
        const sdkError = error as { code?: number; data?: Record<string, unknown> }
        assert.equal(sdkError.code, Mcp.paymentRequiredCode)
        const challenges = sdkError.data?.challenges as Array<Record<string, any>>
        assert.equal(challenges[0]?.method, 'stellar')
        assert.equal(challenges[0]?.intent, 'charge')
        assert.equal(challenges[0]?.realm, 'orbit.example')
        assert.equal(challenges[0]?.request?.amount, '100000')
        assert.equal(challenges[0]?.request?.currency, TESTNET_USDC_SAC)
        assert.equal(challenges[0]?.request?.recipient, recipient)
        assert.equal(challenges[0]?.request?.methodDetails?.network, STELLAR_TESTNET_NETWORK)
        return true
      },
    )
    assert.ok(rewrittenRequests >= 3)
  } finally {
    await client.close().catch(() => {})
    await handler.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('MCP buyer transport selects Streamable HTTP for MCP_SERVER_URL and stdio locally', () => {
  const remote = createMcpClientTransport({ MCP_SERVER_URL: 'https://orbit.example/mcp' })
  assert.ok(remote instanceof StreamableHTTPClientTransport)
  assert.throws(
    () => createMcpClientTransport({ MCP_SERVER_URL: 'not-a-url' }),
    /MCP_SERVER_URL must be a valid/,
  )
  assert.throws(
    () => createMcpClientTransport({ MCP_SERVER_URL: 'ftp://orbit.example/mcp' }),
    /must use http or https/,
  )
  const local = createMcpClientTransport({})
  assert.ok(local instanceof StdioClientTransport)
})

test('local runtime serves UI page routes and redirects /orbit/ to /orbit', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'trajan-orbit-local-pages-'))
  const runtime = await createOrbitRuntime({
    dbInput: join(directory, 'receipts.db'),
    servePages: true,
    env: {
      MPP_SECRET_KEY: mppSecret,
      STELLAR_RECIPIENT: Keypair.random().publicKey(),
    },
  })
  try {
    for (const path of ['/', '/setup', '/demo', '/orbit']) {
      const response = await runtime.fetch(new Request(`http://127.0.0.1:3001${path}`))
      assert.equal(response.status, 200, path)
      assert.match(response.headers.get('content-type') ?? '', /text\/html/)
      assert.match(await response.text(), /TRAJAN-ORBIT/)
    }
    const slash = await runtime.fetch(new Request('http://127.0.0.1:3001/orbit/'))
    assert.equal(slash.status, 302)
    assert.equal(slash.headers.get('location'), '/orbit')
  } finally {
    runtime.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
