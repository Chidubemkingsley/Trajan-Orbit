import test from 'node:test'
import assert from 'node:assert/strict'
import { Keypair } from '@stellar/stellar-sdk'
import { Credential, Mcp } from 'mppx'
import { BuyerPolicy, BuyerPolicyError } from '../src/policy.ts'
import { wrapMcpClientWithPolicy, type McpChargeMethod } from '../src/mcp-policy.ts'
import {
  STELLAR_TESTNET_NETWORK,
  TESTNET_USDC_SAC,
  TESTNET_XLM_SAC,
} from '../src/testnet-constants.ts'

const seller = Keypair.random().publicKey()
const buyer = Keypair.random()
const hash = 'c'.repeat(64)

const makeChallenge = (overrides: Record<string, unknown> = {}) => ({
  id: 'mcp-challenge-1',
  realm: 'mcp',
  method: 'stellar',
  intent: 'charge',
  request: {
    amount: '100000',
    currency: TESTNET_USDC_SAC,
    recipient: seller,
    methodDetails: {
      network: STELLAR_TESTNET_NETWORK,
      credentialTypes: ['transaction'],
    },
  },
  ...overrides,
})

const policyOptions = {
  recipient: seller,
  maxPerCall: '0.05',
  taskBudget: '0.10',
  allowedTools: ['word_count'],
}

const makeMethod = (challenges: unknown[]) => {
  let created = 0
  const method: McpChargeMethod = {
    name: 'stellar',
    intent: 'charge',
    async createCredential({ challenge }) {
      created++
      return Credential.serialize({
        challenge: challenge as never,
        payload: { type: 'transaction', transaction: 'signed-xdr' },
      })
    },
  }
  return {
    method,
    get created() {
      return created
    },
  }
}

const makeClient = (options: {
  challenge?: unknown
  resultWithoutChallenge?: Record<string, unknown>
  retryResult?: Record<string, unknown>
  retryError?: Error
  createError?: Error
}) => {
  let calls = 0
  let attempts = 0
  let sawCredential = false
  const client = {
    async callTool(params: Record<string, any>) {
      calls++
      attempts++
      if (options.createError && attempts === 1) throw options.createError
      if (params._meta?.[Mcp.credentialMetaKey]) {
        sawCredential = true
        if (options.retryError) throw options.retryError
        return options.retryResult ?? {
          content: [{ type: 'text', text: 'paid result' }],
          _meta: {
            [Mcp.receiptMetaKey]: {
              method: 'stellar',
              status: 'success',
              timestamp: '2026-12-29T12:00:00.000Z',
              reference: hash,
            },
          },
        }
      }
      if (options.resultWithoutChallenge) return options.resultWithoutChallenge
      throw Object.assign(new Error('Payment Required'), {
        code: Mcp.paymentRequiredCode,
        data: { challenges: [options.challenge ?? makeChallenge()] },
      })
    },
  }
  return {
    client,
    get calls() {
      return calls
    },
    get attempts() {
      return attempts
    },
    get sawCredential() {
      return sawCredential
    },
  }
}

test('MCP policy wrapper authorizes before credential creation and records spend after receipt', async () => {
  const policy = new BuyerPolicy(policyOptions)
  const challenge = makeChallenge()
  const method = makeMethod([challenge])
  const mock = makeClient({ challenge })
  const paid = wrapMcpClientWithPolicy(mock.client, policy, buyer, 'pull', { method: method.method })

  const result = await paid.callTool({ name: 'word_count', arguments: { text: 'hello world' } })
  assert.equal(result.receipt?.reference, hash)
  assert.deepEqual(result.content, [{ type: 'text', text: 'paid result' }])
  assert.equal(method.created, 1)
  assert.equal(mock.calls, 2)
  assert.equal(mock.sawCredential, true)
  assert.equal(policy.spent, 100_000n)
  assert.equal(policy.snapshot().spent, '0.01')
  assert.equal(policy.snapshot().remaining, '0.09')
})

test('MCP policy wrapper rejects disallowed tools before contacting the server', async () => {
  const policy = new BuyerPolicy(policyOptions)
  const method = makeMethod([makeChallenge()])
  const mock = makeClient({})
  const paid = wrapMcpClientWithPolicy(mock.client, policy, buyer, 'pull', { method: method.method })
  await assert.rejects(
    () => paid.callTool({ name: 'transfer_funds', arguments: {} }),
    (error: unknown) => error instanceof BuyerPolicyError && /not in the buyer allowlist/.test(error.message),
  )
  assert.equal(mock.calls, 0)
  assert.equal(method.created, 0)
  assert.equal(policy.spent, 0n)
})

test('MCP policy wrapper rejects malformed or policy-violating challenges before signing', async () => {
  const cases: Array<[Record<string, unknown>, RegExp]> = [
    [{ request: { amount: '100000', currency: TESTNET_XLM_SAC, recipient: seller, methodDetails: { network: STELLAR_TESTNET_NETWORK } } }, /asset contract/],
    [{ request: { amount: '100000', currency: TESTNET_USDC_SAC, recipient: seller, methodDetails: { network: 'stellar:pubnet' } } }, /network "stellar:pubnet"/],
    [{ request: { amount: '100000', currency: TESTNET_USDC_SAC, recipient: Keypair.random().publicKey(), methodDetails: { network: STELLAR_TESTNET_NETWORK } } }, /recipient/],
    [{ request: { amount: '999999', currency: TESTNET_USDC_SAC, recipient: seller, methodDetails: { network: STELLAR_TESTNET_NETWORK } } }, /per-call limit/],
    [{ request: { amount: 'not-atomic', currency: TESTNET_USDC_SAC, recipient: seller, methodDetails: { network: STELLAR_TESTNET_NETWORK } } }, /atomic base-unit/],
  ]
  for (const [overrides, pattern] of cases) {
    const policy = new BuyerPolicy(policyOptions)
    const challenge = makeChallenge(overrides)
    const method = makeMethod([challenge])
    const mock = makeClient({ challenge })
    const paid = wrapMcpClientWithPolicy(mock.client, policy, buyer, 'pull', { method: method.method })
    await assert.rejects(
      () => paid.callTool({ name: 'word_count', arguments: {} }),
      (error: unknown) => error instanceof BuyerPolicyError && pattern.test(error.message),
    )
    assert.equal(method.created, 0)
    assert.equal(mock.calls, 1)
    assert.equal(mock.sawCredential, false)
    assert.equal(policy.spent, 0n)
  }

  // A server that only offers a non-Stellar payment method is rejected before
  // any credential can be created, without invoking the signing method.
  const tempoPolicy = new BuyerPolicy(policyOptions)
  const tempoChallenge = makeChallenge({ method: 'tempo' })
  const tempoMethod = makeMethod([tempoChallenge])
  const tempoMock = makeClient({ challenge: tempoChallenge })
  const tempoPaid = wrapMcpClientWithPolicy(tempoMock.client, tempoPolicy, buyer, 'pull', { method: tempoMethod.method })
  await assert.rejects(
    () => tempoPaid.callTool({ name: 'word_count', arguments: {} }),
    /No compatible payment method/,
  )
  assert.equal(tempoMethod.created, 0)
  assert.equal(tempoMock.sawCredential, false)
  assert.equal(tempoPolicy.spent, 0n)
})

test('MCP policy wrapper enforces the cumulative task budget across calls', async () => {
  const policy = new BuyerPolicy({ ...policyOptions, maxPerCall: '0.01', taskBudget: '0.01' })
  const challenge = makeChallenge({ request: { amount: '100000', currency: TESTNET_USDC_SAC, recipient: seller, methodDetails: { network: STELLAR_TESTNET_NETWORK } } })
  const method = makeMethod([challenge])
  const mock = makeClient({ challenge })
  const paid = wrapMcpClientWithPolicy(mock.client, policy, buyer, 'pull', { method: method.method })

  await paid.callTool({ name: 'word_count', arguments: {} })
  assert.equal(policy.spent, 100_000n)
  assert.equal(policy.snapshot().remaining, '0')
  await assert.rejects(
    () => paid.callTool({ name: 'word_count', arguments: {} }),
    (error: unknown) => error instanceof BuyerPolicyError && /remaining task budget/.test(error.message),
  )
  assert.equal(method.created, 1)
  assert.equal(policy.spent, 100_000n)
})

test('MCP policy wrapper fails closed on receipts without authorization or missing receipts', async () => {
  const policy = new BuyerPolicy(policyOptions)
  const method = makeMethod([makeChallenge()])
  const unsolicited = makeClient({
    resultWithoutChallenge: {
      content: [{ type: 'text', text: 'free?' }],
      _meta: {
        [Mcp.receiptMetaKey]: {
          method: 'stellar',
          status: 'success',
          timestamp: '2026-12-29T12:00:00.000Z',
          reference: hash,
        },
      },
    },
  })
  const unsolicitedPaid = wrapMcpClientWithPolicy(unsolicited.client, policy, buyer, 'pull', { method: method.method })
  await assert.rejects(
    () => unsolicitedPaid.callTool({ name: 'word_count', arguments: {} }),
    /without a buyer-policy authorization/,
  )
  assert.equal(policy.spent, 0n)

  const missingReceipt = makeClient({
    retryResult: { content: [{ type: 'text', text: 'no receipt' }] },
  })
  const missingReceiptPaid = wrapMcpClientWithPolicy(missingReceipt.client, policy, buyer, 'pull', { method: method.method })
  await assert.rejects(
    () => missingReceiptPaid.callTool({ name: 'word_count', arguments: {} }),
    /without a payment receipt/,
  )
  assert.equal(policy.spent, 0n)

  // The failed call must not leave a stale authorization that poisons a later free call.
  missingReceipt.client.callTool = async () => ({ content: [{ type: 'text', text: 'free result' }] })
  const freeResult = await missingReceiptPaid.callTool({ name: 'word_count', arguments: {} })
  assert.equal(freeResult.receipt, undefined)
  assert.equal(policy.spent, 0n)
})

test('MCP policy wrapper rejects malformed or unsuccessful receipts without recording spend', async () => {
  const invalidReceipts = [
    { method: 'stellar', status: 'failed', timestamp: '2026-12-29T12:00:00.000Z', reference: hash },
    { method: 'stellar', status: 'success', timestamp: '2026-12-29T12:00:00.000Z' },
    { method: 'stellar', status: 'success', timestamp: '2026-12-29T12:00:00.000Z', reference: '   ' },
    { method: 'tempo', status: 'success', timestamp: '2026-12-29T12:00:00.000Z', reference: hash },
  ]
  for (const receipt of invalidReceipts) {
    const policy = new BuyerPolicy(policyOptions)
    const challenge = makeChallenge()
    const method = makeMethod([challenge])
    const mock = makeClient({
      challenge,
      retryResult: {
        content: [{ type: 'text', text: 'paid result' }],
        _meta: { [Mcp.receiptMetaKey]: receipt },
      },
    })
    const paid = wrapMcpClientWithPolicy(mock.client, policy, buyer, 'pull', { method: method.method })
    await assert.rejects(
      () => paid.callTool({ name: 'word_count', arguments: {} }),
      (error: unknown) => error instanceof BuyerPolicyError && /malformed or unsuccessful payment receipt/.test(error.message),
    )
    assert.equal(policy.spent, 0n)
  }
})

test('MCP policy wrapper leaves budget untouched when credential creation or retry fails', async () => {
  const policy = new BuyerPolicy(policyOptions)
  const challenge = makeChallenge()
  const creationFailureMethod: McpChargeMethod = {
    name: 'stellar',
    intent: 'charge',
    async createCredential() {
      throw new Error('signer rejected')
    },
  }
  const creationFailure = makeClient({ challenge })
  const paidCreation = wrapMcpClientWithPolicy(
    creationFailure.client,
    policy,
    buyer,
    'pull',
    { method: creationFailureMethod },
  )
  await assert.rejects(() => paidCreation.callTool({ name: 'word_count', arguments: {} }), /signer rejected/)
  assert.equal(policy.spent, 0n)

  const method = makeMethod([challenge])
  const retryFailure = makeClient({ challenge, retryError: new Error('handler failed') })
  const paidRetry = wrapMcpClientWithPolicy(retryFailure.client, policy, buyer, 'pull', { method: method.method })
  await assert.rejects(() => paidRetry.callTool({ name: 'word_count', arguments: {} }), /handler failed/)
  assert.equal(policy.spent, 0n)

  // The same wrapper can still complete a later call after earlier failures.
  retryFailure.client.callTool = (async (params: Record<string, any>) => {
    if (params._meta?.[Mcp.credentialMetaKey]) {
      return {
        content: [{ type: 'text', text: 'ok' }],
        _meta: {
          [Mcp.receiptMetaKey]: {
            method: 'stellar',
            status: 'success',
            timestamp: '2026-12-29T12:00:00.000Z',
            reference: hash,
          },
        },
      }
    }
    throw Object.assign(new Error('Payment Required'), {
      code: Mcp.paymentRequiredCode,
      data: { challenges: [challenge] },
    })
  })
  const retry = await paidRetry.callTool({ name: 'word_count', arguments: {} })
  assert.equal(retry.receipt?.reference, hash)
  assert.equal(policy.spent, 100_000n)
})
