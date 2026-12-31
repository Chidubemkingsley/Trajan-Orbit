import test from 'node:test'
import assert from 'node:assert/strict'
import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
} from '@stellar/stellar-sdk'
import {
  addressFromCredentialSource,
  inspectStellarTransaction,
  verifyReceiptTransaction,
  type InspectedTransaction,
  type ReceiptForVerification,
} from '../src/stellar-tx.ts'
import {
  TESTNET_USDC_ISSUER,
  TESTNET_USDC_SAC,
  TESTNET_XLM_SAC,
} from '../src/testnet-constants.ts'

const txHash = 'a'.repeat(64)
const from = Keypair.random().publicKey()
const to = Keypair.random().publicKey()
const sourceKp = Keypair.random()
const feeKp = Keypair.random()

const buildTransferTx = (options: {
  source?: Keypair
  contractId?: string
  fn?: string
  from?: string
  to?: string
  amount?: bigint
} = {}) => {
  const contract = new Contract(options.contractId ?? TESTNET_USDC_SAC)
  const tx = new TransactionBuilder(new Account((options.source ?? sourceKp).publicKey(), '1'), {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(contract.call(
      options.fn ?? 'transfer',
      new Address(options.from ?? from).toScVal(),
      new Address(options.to ?? to).toScVal(),
      nativeToScVal(options.amount ?? 100_000n, { type: 'i128' }),
    ))
    .setTimeout(30)
    .build()
  return tx
}

const fakeRpc = (response: Record<string, unknown>) => ({
  async getTransaction() {
    return response
  },
}) as never

const receipt = (overrides: Partial<ReceiptForVerification> = {}): ReceiptForVerification => ({
  tx_hash: txHash,
  recipient: to,
  amount: '0.01',
  currency: 'USDC',
  payer: from,
  asset_issuer: TESTNET_USDC_ISSUER,
  asset_contract: TESTNET_USDC_SAC,
  ...overrides,
})

const inspected = (overrides: Partial<InspectedTransaction> = {}): InspectedTransaction => ({
  txHash,
  status: 'SUCCESS',
  ledger: 55,
  successful: true,
  feeBump: false,
  sourceAccount: sourceKp.publicKey(),
  feePayer: sourceKp.publicKey(),
  functionName: 'transfer',
  currency: TESTNET_USDC_SAC,
  from,
  to,
  amountStroops: 100_000n,
  ...overrides,
})

test('inspectStellarTransaction extracts USDC transfer metadata from RPC envelopes', async () => {
  const tx = buildTransferTx()
  const result = await inspectStellarTransaction(txHash, {
    server: fakeRpc({
      status: 'SUCCESS',
      ledger: 55,
      envelopeXdr: tx.toEnvelope().toXDR('base64'),
    }),
  })
  assert.equal(result.txHash, txHash)
  assert.equal(result.status, 'SUCCESS')
  assert.equal(result.successful, true)
  assert.equal(result.ledger, 55)
  assert.equal(result.feeBump, false)
  assert.equal(result.sourceAccount, sourceKp.publicKey())
  assert.equal(result.feePayer, sourceKp.publicKey())
  assert.equal(result.functionName, 'transfer')
  assert.equal(result.currency, TESTNET_USDC_SAC)
  assert.equal(result.from, from)
  assert.equal(result.to, to)
  assert.equal(result.amountStroops, 100_000n)
})

test('inspectStellarTransaction reads fee-bump fee payer from the outer envelope', async () => {
  const inner = buildTransferTx()
  const feeBump = TransactionBuilder.buildFeeBumpTransaction(
    feeKp,
    '200',
    inner,
    Networks.TESTNET,
  )
  const result = await inspectStellarTransaction(txHash, {
    server: fakeRpc({
      status: 'SUCCESS',
      ledger: 77,
      envelopeXdr: feeBump.toEnvelope().toXDR('base64'),
    }),
  })
  assert.equal(result.feeBump, true)
  assert.equal(result.feePayer, feeKp.publicKey())
  assert.equal(result.sourceAccount, sourceKp.publicKey())
  assert.equal(result.functionName, 'transfer')
  assert.equal(result.from, from)
  assert.equal(result.to, to)
  assert.equal(result.amountStroops, 100_000n)
  assert.equal(verifyReceiptTransaction(result, receipt()).verified, true)
})

test('inspectStellarTransaction ignores non-transfer host functions and handles failed status', async () => {
  const approveTx = buildTransferTx({ fn: 'approve' })
  const ignored = await inspectStellarTransaction(txHash, {
    server: fakeRpc({ status: 'SUCCESS', ledger: 8, envelopeXdr: approveTx.toEnvelope().toXDR('base64') }),
  })
  assert.equal(ignored.successful, true)
  assert.equal(ignored.functionName, undefined)
  assert.equal(ignored.currency, undefined)
  assert.equal(verifyReceiptTransaction(ignored, receipt()).verified, false)
  assert.match(verifyReceiptTransaction(ignored, receipt()).reason ?? '', /SEP-41 transfer/)

  const failed = await inspectStellarTransaction(txHash, {
    server: fakeRpc({ status: 'FAILED', ledger: 9, envelopeXdr: buildTransferTx().toEnvelope().toXDR('base64') }),
  })
  assert.equal(failed.successful, false)
  const verification = verifyReceiptTransaction(failed, receipt())
  assert.equal(verification.verified, false)
  assert.match(verification.reason ?? '', /status is FAILED/)

  const nativePayment = new TransactionBuilder(new Account(sourceKp.publicKey(), '1'), {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(Operation.payment({ destination: to, asset: (await import('@stellar/stellar-sdk')).Asset.native(), amount: '1' }))
    .setTimeout(30)
    .build()
  const noInvoke = await inspectStellarTransaction(txHash, {
    server: fakeRpc({ status: 'SUCCESS', ledger: 10, envelopeXdr: nativePayment.toEnvelope().toXDR('base64') }),
  })
  assert.equal(noInvoke.successful, true)
  assert.equal(noInvoke.functionName, undefined)
})

test('inspectStellarTransaction rejects malformed hashes and times out hung RPC', async () => {
  await assert.rejects(() => inspectStellarTransaction('not-a-hash'), /64 hex characters/)
  let calls = 0
  await assert.rejects(
    () => inspectStellarTransaction(txHash, {
      server: { getTransaction: () => { calls++; return new Promise(() => {}) } } as never,
      timeoutMs: 20,
      maxAttempts: 2,
      retryDelayMs: 1,
    }),
    /timed out/,
  )
  assert.equal(calls, 2)
})

test('inspectStellarTransaction retries bounded transient RPC errors and NOT_FOUND', async () => {
  const tx = buildTransferTx()
  const successResponse = {
    status: 'SUCCESS',
    ledger: 55,
    envelopeXdr: tx.toEnvelope().toXDR('base64'),
  }

  let notFoundCalls = 0
  const afterNotFound = await inspectStellarTransaction(txHash, {
    server: {
      async getTransaction() {
        notFoundCalls++
        if (notFoundCalls < 3) return { status: 'NOT_FOUND' }
        return successResponse
      },
    } as never,
    retryDelayMs: 1,
  })
  assert.equal(notFoundCalls, 3)
  assert.equal(afterNotFound.successful, true)
  assert.equal(afterNotFound.ledger, 55)

  let errorCalls = 0
  const afterError = await inspectStellarTransaction(txHash, {
    server: {
      async getTransaction() {
        errorCalls++
        if (errorCalls === 1) throw new Error('temporary RPC failure')
        return successResponse
      },
    } as never,
    retryDelayMs: 1,
  })
  assert.equal(errorCalls, 2)
  assert.equal(afterError.successful, true)

  let exhaustedCalls = 0
  await assert.rejects(
    () => inspectStellarTransaction(txHash, {
      server: {
        async getTransaction() {
          exhaustedCalls++
          throw new Error('RPC still down')
        },
      } as never,
      maxAttempts: 2,
      retryDelayMs: 1,
    }),
    /RPC still down/,
  )
  assert.equal(exhaustedCalls, 2)

  let notFoundExhaustedCalls = 0
  const notFoundResult = await inspectStellarTransaction(txHash, {
    server: {
      async getTransaction() {
        notFoundExhaustedCalls++
        return { status: 'NOT_FOUND' }
      },
    } as never,
    maxAttempts: 2,
    retryDelayMs: 1,
  })
  assert.equal(notFoundExhaustedCalls, 2)
  assert.equal(notFoundResult.status, 'NOT_FOUND')
  assert.equal(notFoundResult.successful, false)
})

test('verifyReceiptTransaction enforces status, function, asset, recipient, and exact amount', () => {
  const valid = verifyReceiptTransaction(inspected(), receipt())
  assert.deepEqual(valid, { status: 'SUCCESS', verified: true, ledger: 55 })

  const failures: Array<[string, Partial<InspectedTransaction>, Partial<ReceiptForVerification>]> = [
    ['status', { status: 'NOT_FOUND', successful: false }, {}],
    ['recipient', { to: Keypair.random().publicKey() }, {}],
    ['amount', { amountStroops: 100_001n }, {}],
    ['transaction asset', { currency: TESTNET_XLM_SAC }, {}],
    ['receipt non-USDC contract', {}, { asset_contract: TESTNET_XLM_SAC }],
    ['receipt issuer', {}, { asset_issuer: Keypair.random().publicKey() }],
    ['receipt malformed amount', {}, { amount: 'NaN' }],
    ['receipt no asset', {}, { currency: 'EURC', asset_contract: null, asset_issuer: null }],
    ['receipt invalid contract', {}, { currency: 'EURC', asset_contract: 'not-a-contract', asset_issuer: null }],
    ['missing transfer', { functionName: undefined }, {}],
  ]
  for (const [label, txPatch, receiptPatch] of failures) {
    const result = verifyReceiptTransaction(inspected(txPatch), receipt(receiptPatch))
    assert.equal(result.verified, false, `${label} should fail verification`)
    assert.ok(result.reason, `${label} should include a failure reason`)
  }

  // Receipts without an explicit contract/issuer still default to USDC SAC.
  const legacy = verifyReceiptTransaction(inspected(), receipt({ asset_contract: null, asset_issuer: null }))
  assert.equal(legacy.verified, true)
  // Verified success with a ledger preserves it; failure preserves observed ledger.
  const failed = verifyReceiptTransaction(inspected({ successful: false }), receipt())
  assert.equal(failed.ledger, 55)
})

test('addressFromCredentialSource extracts Stellar addresses from DIDs', () => {
  assert.equal(addressFromCredentialSource(`did:pkh:stellar:testnet:${from}`), from)
  assert.equal(addressFromCredentialSource(from), from)
  assert.equal(addressFromCredentialSource('did:pkh:stellar:testnet:not-an-address'), null)
  assert.equal(addressFromCredentialSource(undefined), null)
  assert.equal(addressFromCredentialSource(123), null)
})
