import test from 'node:test'
import assert from 'node:assert/strict'
import { Keypair } from '@stellar/stellar-sdk'
import {
  decimalToStroops,
  formatStroops,
  formatUsdcAmount,
  parsePositiveUsdc,
} from '../src/amounts.ts'
import {
  BuyerPolicy,
  BuyerPolicyError,
  amountFromStroops,
  createBuyerPolicy,
} from '../src/policy.ts'
import {
  STELLAR_TESTNET_NETWORK,
  TESTNET_USDC_CODE,
  TESTNET_USDC_ISSUER,
  TESTNET_USDC_SAC,
  TESTNET_XLM_SAC,
} from '../src/testnet-constants.ts'

const seller = Keypair.random().publicKey()
const otherRecipient = Keypair.random().publicKey()
const contractRecipient = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4'

type ChallengeOverrides = {
  method?: unknown
  intent?: unknown
  id?: unknown
  request?: Record<string, unknown> | undefined
}

const makeChallenge = (overrides: ChallengeOverrides = {}) => ({
  id: 'challenge-1',
  realm: 'localhost',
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
    ...(overrides.request ?? {}),
  },
  ...(overrides.method !== undefined ? { method: overrides.method } : {}),
  ...(overrides.intent !== undefined ? { intent: overrides.intent } : {}),
  ...(overrides.id !== undefined ? { id: overrides.id } : {}),
  ...(overrides.request === undefined && 'request' in overrides ? { request: undefined } : {}),
})

const defaultOptions = {
  recipient: seller,
  maxPerCall: '0.05',
  taskBudget: '0.10',
  allowedUrls: ['http://127.0.0.1:3001/api/premium'],
  allowedTools: ['word_count'],
}

test('amount helpers parse and format exact 7-decimal USDC values', () => {
  assert.equal(decimalToStroops('0'), 0n)
  assert.equal(decimalToStroops('0.01'), 100_000n)
  assert.equal(decimalToStroops('0.0000001'), 1n)
  assert.equal(decimalToStroops('123.4567891'), 1_234_567_891n)
  assert.equal(parsePositiveUsdc('0.1'), 1_000_000n)
  assert.equal(formatStroops(100_000n), '0.01')
  assert.equal(formatStroops(10_000_000n), '1')
  assert.equal(formatStroops(12_345_678n), '1.2345678')
  assert.equal(formatUsdcAmount('100000'), '0.01')
  assert.equal(formatUsdcAmount('0.01'), '0.01')
  for (const invalid of ['', '-1', '.5', '1.', '0.12345678', '1e-2', ' 1 ']) {
    // Trimming is allowed, so use inputs that stay invalid after trim.
    if (invalid === ' 1 ') {
      assert.equal(decimalToStroops(invalid), 10_000_000n)
      continue
    }
    assert.throws(() => decimalToStroops(invalid))
  }
  assert.throws(() => parsePositiveUsdc('0'), /greater than zero/)
  assert.throws(() => parsePositiveUsdc('0.0000000'), /greater than zero/)
  assert.equal(amountFromStroops(250_000n), '0.025')
})

test('policy configuration rejects unsupported network, asset, recipients, and limits', () => {
  assert.throws(
    () => createBuyerPolicy({ ...defaultOptions, network: 'stellar:pubnet' }),
    /Network "stellar:pubnet" is not allowed/
  )
  assert.throws(
    () => createBuyerPolicy({
      ...defaultOptions,
      asset: { code: TESTNET_USDC_CODE, issuer: TESTNET_USDC_ISSUER, contract: TESTNET_XLM_SAC },
    }),
    /is not allowed/
  )
  assert.throws(
    () => createBuyerPolicy({
      ...defaultOptions,
      asset: { code: 'USDC', issuer: otherRecipient, contract: TESTNET_USDC_SAC },
    }),
    /is not allowed/
  )
  assert.throws(() => createBuyerPolicy({ ...defaultOptions, allowedRecipients: [] }), /Configure BUYER_ALLOWED_RECIPIENT/)
  assert.throws(
    () => createBuyerPolicy({ ...defaultOptions, recipient: 'not-an-address' }),
    /valid Stellar G- or C-address/
  )
  assert.throws(() => createBuyerPolicy({ ...defaultOptions, maxPerCall: '0' }), /greater than zero/)
  assert.throws(() => createBuyerPolicy({ ...defaultOptions, taskBudget: 'abc' }), /non-negative decimal/)
  assert.equal(new BuyerPolicy(defaultOptions).network, STELLAR_TESTNET_NETWORK)
})

test('policy accepts a valid Testnet USDC charge for G and C recipients', () => {
  const policy = new BuyerPolicy({ ...defaultOptions, allowedRecipients: [seller, contractRecipient] })
  const authorized = policy.authorizeChallenge(makeChallenge())
  assert.deepEqual(authorized, {
    amountStroops: 100_000n,
    recipient: seller,
    currency: TESTNET_USDC_SAC,
    network: STELLAR_TESTNET_NETWORK,
    asset: { code: TESTNET_USDC_CODE, issuer: TESTNET_USDC_ISSUER, contract: TESTNET_USDC_SAC },
    challengeId: 'challenge-1',
  })
  const contractAuthorized = policy.authorizeChallenge(makeChallenge({ request: { recipient: contractRecipient } }))
  assert.equal(contractAuthorized.recipient, contractRecipient)
  assert.deepEqual(policy.snapshot(), {
    network: STELLAR_TESTNET_NETWORK,
    asset: { code: TESTNET_USDC_CODE, issuer: TESTNET_USDC_ISSUER, contract: TESTNET_USDC_SAC },
    allowedRecipients: [seller, contractRecipient],
    maxPerCall: '0.05',
    taskBudget: '0.1',
    spent: '0',
    remaining: '0.1',
    allowedUrls: ['http://127.0.0.1:3001/api/premium'],
    allowedTools: ['word_count'],
  })
})

test('policy rejects malformed challenges and wrong network/asset/recipient/amount/budget', () => {
  const policy = new BuyerPolicy(defaultOptions)
  const expectReject = (challenge: unknown, pattern: RegExp) => {
    assert.throws(() => policy.authorizeChallenge(challenge), (error: unknown) => {
      assert.ok(error instanceof BuyerPolicyError)
      assert.match(error.message, pattern)
      return true
    })
  }

  expectReject(null, /Malformed payment challenge: expected an object/)
  expectReject([], /Malformed payment challenge: expected an object/)
  expectReject(makeChallenge({ method: 'tempo' }), /only Stellar MPP charge/)
  expectReject(makeChallenge({ intent: 'session' }), /only Stellar MPP charge/)
  expectReject(makeChallenge({ id: '' }), /missing challenge id/)
  expectReject(makeChallenge({ request: undefined }), /missing payment request/)
  expectReject(makeChallenge({ request: { methodDetails: undefined } }), /network "undefined" is not allowed/)
  expectReject(makeChallenge({ request: { methodDetails: { network: 'stellar:pubnet' } } }), /network "stellar:pubnet" is not allowed/)
  expectReject(makeChallenge({ request: { currency: TESTNET_XLM_SAC } }), /asset contract .* is not allowed/)
  expectReject(makeChallenge({ request: { currency: undefined } }), /asset contract .* is not allowed/)
  expectReject(makeChallenge({ request: { recipient: otherRecipient } }), /not in the allowed recipient list/)
  expectReject(makeChallenge({ request: { amount: undefined } }), /atomic base-unit string/)
  expectReject(makeChallenge({ request: { amount: '0.01' } }), /atomic base-unit string/)
  expectReject(makeChallenge({ request: { amount: '-100' } }), /atomic base-unit string/)
  expectReject(makeChallenge({ request: { amount: '0' } }), /greater than zero/)
  expectReject(makeChallenge({ request: { amount: '500001' } }), /exceeds the per-call limit/)

  const budgeted = new BuyerPolicy({ ...defaultOptions, maxPerCall: '0.05', taskBudget: '0.06' })
  assert.equal(budgeted.authorizeChallenge(makeChallenge({ request: { amount: '400000' } })).amountStroops, 400_000n)
  budgeted.recordSpend(400_000n, 'tx-1')
  assert.throws(
    () => budgeted.authorizeChallenge(makeChallenge({ request: { amount: '200001' } })),
    /exceeds the remaining task budget/
  )
  assert.equal(budgeted.snapshot().remaining, '0.02')
})

test('policy records spend and enforces the task budget', () => {
  const policy = new BuyerPolicy({ ...defaultOptions, taskBudget: '0.03' })
  policy.recordSpend(100_000n, 'tx-1')
  policy.recordSpend(200_000n, 'tx-2')
  assert.equal(policy.spent, 300_000n)
  assert.equal(policy.snapshot().spent, '0.03')
  assert.equal(policy.snapshot().remaining, '0')
  assert.throws(() => policy.recordSpend(1n), /exceed the task budget/)
  assert.throws(() => policy.recordSpend(0n), /non-positive/)
  assert.throws(() => policy.recordSpend(-5n), /non-positive/)
})

test('policy URL allowlist enforces origin and exact paths', () => {
  const policy = new BuyerPolicy(defaultOptions)
  assert.equal(policy.assertUrlAllowed('http://127.0.0.1:3001/api/premium').pathname, '/api/premium')
  assert.equal(policy.assertUrlAllowed('http://127.0.0.1:3001/api/premium?x=1').pathname, '/api/premium')
  assert.throws(() => policy.assertUrlAllowed('http://127.0.0.1:3001/api/other'), /not in the buyer allowlist/)
  assert.throws(() => policy.assertUrlAllowed('http://localhost:3001/api/premium'), /not in the buyer allowlist/)
  assert.equal(policy.assertUrlAllowed('http://127.0.0.1:3001/api/premium/').pathname, '/api/premium/')
  assert.throws(() => policy.assertUrlAllowed('http://user:pass@127.0.0.1:3001/api/premium'), /embedded credentials/)
  assert.throws(() => policy.assertUrlAllowed('file:///etc/passwd'), /protocol is not allowed/)
  assert.throws(() => policy.assertUrlAllowed('not a url'), /Invalid URL/)

  const originOnly = new BuyerPolicy({ ...defaultOptions, allowedUrls: ['http://127.0.0.1:3001'] })
  assert.equal(originOnly.assertUrlAllowed('http://127.0.0.1:3001/api/premium').pathname, '/api/premium')
  const originSlash = new BuyerPolicy({ ...defaultOptions, allowedUrls: ['http://127.0.0.1:3001/'] })
  assert.equal(originSlash.assertUrlAllowed('http://127.0.0.1:3001/api/premium').pathname, '/api/premium')
  assert.equal(originSlash.assertUrlAllowed('http://127.0.0.1:3001/other').pathname, '/other')

  const noUrls = new BuyerPolicy({ recipient: seller })
  assert.throws(() => noUrls.assertUrlAllowed('https://example.com'), /No URL allowlist/)
})

test('policy MCP tool allowlist fails closed', () => {
  const policy = new BuyerPolicy(defaultOptions)
  assert.doesNotThrow(() => policy.assertToolAllowed('word_count'))
  assert.throws(() => policy.assertToolAllowed('other_tool'), /not in the buyer allowlist/)
  const noTools = new BuyerPolicy({ recipient: seller })
  assert.throws(() => noTools.assertToolAllowed('word_count'), /No MCP tool allowlist/)
})

test('policy defaults come from buyer environment variables', () => {
  const previous = {
    BUYER_ALLOWED_NETWORK: process.env.BUYER_ALLOWED_NETWORK,
    BUYER_ALLOWED_RECIPIENTS: process.env.BUYER_ALLOWED_RECIPIENTS,
    BUYER_MAX_PER_CALL: process.env.BUYER_MAX_PER_CALL,
    BUYER_TASK_BUDGET: process.env.BUYER_TASK_BUDGET,
    BUYER_ALLOWED_URLS: process.env.BUYER_ALLOWED_URLS,
    BUYER_ALLOWED_TOOLS: process.env.BUYER_ALLOWED_TOOLS,
  }
  try {
    process.env.BUYER_ALLOWED_NETWORK = 'stellar:testnet'
    process.env.BUYER_ALLOWED_RECIPIENTS = `${seller}, ${contractRecipient}`
    process.env.BUYER_MAX_PER_CALL = '0.02'
    process.env.BUYER_TASK_BUDGET = '0.04'
    process.env.BUYER_ALLOWED_URLS = 'https://api.example.com, https://other.example.com/'
    process.env.BUYER_ALLOWED_TOOLS = 'word_count, echo'
    const policy = new BuyerPolicy()
    assert.deepEqual(policy.allowedRecipients, [seller, contractRecipient])
    assert.deepEqual(policy.allowedTools, ['word_count', 'echo'])
    assert.equal(policy.snapshot().maxPerCall, '0.02')
    assert.equal(policy.snapshot().taskBudget, '0.04')
    assert.equal(policy.assertUrlAllowed('https://other.example.com/path').href, 'https://other.example.com/path')
    assert.doesNotThrow(() => policy.assertToolAllowed('echo'))
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})
