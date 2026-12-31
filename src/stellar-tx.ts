import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  Networks,
  StrKey,
  TransactionBuilder,
  rpc,
  scValToBigInt,
  xdr,
} from '@stellar/stellar-sdk'
import { decimalToStroops, formatStroops } from './amounts.js'
import {
  STELLAR_TESTNET_NETWORK,
  TESTNET_HORIZON_URL,
  TESTNET_RPC_URL,
  TESTNET_USDC_CODE,
  TESTNET_USDC_ISSUER,
  TESTNET_USDC_SAC,
} from './testnet-constants.js'

export type InspectedTransaction = {
  txHash: string
  status: string
  ledger?: number
  createdAt?: number
  successful: boolean
  feeBump: boolean
  sourceAccount?: string
  feePayer?: string
  functionName?: string
  currency?: string
  from?: string
  to?: string
  amountStroops?: bigint
}

export type ReceiptForVerification = {
  tx_hash: string
  recipient: string
  amount: string
  currency: string
  payer?: string | null
  asset_issuer?: string | null
  asset_contract?: string | null
}

export type TransferVerification = {
  status: string
  verified: boolean
  ledger?: number
  reason?: string
}

export const isValidStellarAddress = (value: unknown): value is string =>
  typeof value === 'string' && (StrKey.isValidEd25519PublicKey(value) || StrKey.isValidContract(value))

export function addressFromCredentialSource(source: unknown): string | null {
  if (typeof source !== 'string') return null
  // MPP emits DIDs such as did:pkh:stellar:testnet:G...
  const candidate = source.split(':').filter(Boolean).pop()
  return isValidStellarAddress(candidate) ? candidate : null
}

const withTimeout = async <T>(promise: Promise<T>, ms: number, label: string): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

const muxedAccountToString = (account: any): string | undefined => {
  try {
    const kind = account.switch().name
    if (kind === 'keyTypeEd25519') return StrKey.encodeEd25519PublicKey(account.ed25519())
    if (kind === 'keyTypeMuxedEd25519') return StrKey.encodeEd25519PublicKey(account.med25519().ed25519())
  } catch {}
  return undefined
}

const scAddressToString = (value: any): string | undefined => {
  try {
    if (value?.switch?.().name !== 'scvAddress') return undefined
    return Address.fromScAddress(value.address()).toString()
  } catch {
    return undefined
  }
}

const parseEnvelope = (raw: unknown): {
  feeBump: boolean
  sourceAccount?: string
  outerFeePayer?: string
  innerTx?: any
} => {
  try {
    let envelope: any
    if (typeof raw === 'string') envelope = xdr.TransactionEnvelope.fromXDR(raw, 'base64')
    else if (raw && typeof (raw as any).switch === 'function') envelope = raw
    else return { feeBump: false }
    const kind = envelope.switch?.().name
    if (kind === 'envelopeTypeTxFeeBump') {
      const feeBump = envelope.feeBump().tx()
      const outerSource = muxedAccountToString(feeBump.feeSource())
      const innerTx = feeBump.innerTx().v1().tx()
      return {
        feeBump: true,
        outerFeePayer: outerSource,
        sourceAccount: muxedAccountToString(innerTx.sourceAccount()),
        innerTx,
      }
    }
    if (kind === 'envelopeTypeTx') {
      const innerTx = envelope.v1().tx()
      return {
        feeBump: false,
        sourceAccount: muxedAccountToString(innerTx.sourceAccount()),
        innerTx,
      }
    }
  } catch {}
  return { feeBump: false }
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

export async function inspectStellarTransaction(
  txHash: string,
  options: {
    server?: rpc.Server
    timeoutMs?: number
    /** Maximum RPC attempts for transient errors/NOT_FOUND (1-5). */
    maxAttempts?: number
    /** Delay between retry attempts. */
    retryDelayMs?: number
  } = {},
): Promise<InspectedTransaction> {
  const normalized = txHash.trim()
  if (!/^[0-9a-fA-F]{64}$/.test(normalized)) {
    throw new Error('Transaction hash must be 64 hex characters.')
  }
  const server = options.server ?? new rpc.Server(TESTNET_RPC_URL)
  const timeoutMs = options.timeoutMs ?? 10_000
  const maxAttempts = Math.max(1, Math.min(5, Math.floor(options.maxAttempts ?? 3)))
  const retryDelayMs = Math.max(0, options.retryDelayMs ?? 500)
  let tx: any
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      tx = await withTimeout(server.getTransaction(normalized), timeoutMs, 'Stellar Testnet RPC')
      const status = String(tx?.status ?? 'UNKNOWN').toUpperCase()
      if (status === 'NOT_FOUND' && attempt < maxAttempts) {
        await delay(retryDelayMs)
        continue
      }
      break
    } catch (error) {
      if (attempt >= maxAttempts) throw error
      await delay(retryDelayMs)
    }
  }
  const status = String(tx?.status ?? 'UNKNOWN').toUpperCase()
  const ledger = typeof (tx as any).ledger === 'number' ? (tx as any).ledger : undefined
  const createdAt = typeof (tx as any).createdAt === 'number' ? (tx as any).createdAt : undefined
  const inspected: InspectedTransaction = {
    txHash: normalized,
    status,
    ...(ledger !== undefined ? { ledger } : {}),
    ...(createdAt !== undefined ? { createdAt } : {}),
    successful: status === 'SUCCESS',
    feeBump: false,
  }

  const envelope = parseEnvelope((tx as any).envelopeXdr)
  inspected.feeBump = envelope.feeBump
  if (envelope.sourceAccount) inspected.sourceAccount = envelope.sourceAccount
  if (!envelope.innerTx) return inspected

  try {
    for (const operation of envelope.innerTx.operations()) {
      const body = operation.body()
      if (body.switch().name !== 'invokeHostFunction') continue
      const hostFunction = body.invokeHostFunctionOp().hostFunction()
      if (hostFunction.switch().name !== 'hostFunctionTypeInvokeContract') continue
      const invocation = hostFunction.invokeContract()
      const functionName = invocation.functionName().toString()
      const args = invocation.args()
      if (functionName !== 'transfer' || args.length < 3) continue
      const amount = (() => {
        try {
          return scValToBigInt(args[2])
        } catch {
          return undefined
        }
      })()
      inspected.functionName = functionName
      inspected.currency = Address.fromScAddress(invocation.contractAddress()).toString()
      inspected.from = scAddressToString(args[0])
      inspected.to = scAddressToString(args[1])
      inspected.amountStroops = amount
      break
    }
  } catch {}

  if (envelope.feeBump) {
    inspected.feePayer = envelope.outerFeePayer ?? envelope.sourceAccount
  } else if (inspected.sourceAccount) {
    // The envelope source is always the account that pays the transaction fee.
    inspected.feePayer = inspected.sourceAccount
  }
  return inspected
}

export function verifyReceiptTransaction(
  inspected: InspectedTransaction,
  receipt: ReceiptForVerification,
): TransferVerification {
  const status = inspected.status
  if (!inspected.successful) {
    return {
      status,
      verified: false,
      ...(inspected.ledger !== undefined ? { ledger: inspected.ledger } : {}),
      reason: `Transaction status is ${status}, not SUCCESS.`,
    }
  }
  const ledger = inspected.ledger
  const fail = (reason: string): TransferVerification => ({
    status,
    verified: false,
    ...(ledger !== undefined ? { ledger } : {}),
    reason,
  })

  if (inspected.functionName !== 'transfer' || !inspected.currency || !inspected.to || inspected.amountStroops === undefined) {
    return fail('Transaction does not contain a SEP-41 transfer invocation.')
  }
  const expectedContract = receipt.asset_contract ||
    (receipt.currency === TESTNET_USDC_CODE
      ? TESTNET_USDC_SAC
      : StrKey.isValidContract(receipt.currency)
        ? receipt.currency
        : undefined)
  if (!expectedContract) return fail(`Receipt asset "${receipt.currency}" is not a valid testnet asset.`)
  if (expectedContract !== TESTNET_USDC_SAC) {
    return fail(`Receipt asset contract ${expectedContract} is not Testnet USDC (${TESTNET_USDC_SAC}).`)
  }
  if (receipt.asset_issuer && receipt.asset_issuer !== TESTNET_USDC_ISSUER) {
    return fail(`Receipt asset issuer ${receipt.asset_issuer} is not Testnet USDC issuer ${TESTNET_USDC_ISSUER}.`)
  }
  if (inspected.currency !== expectedContract) {
    return fail(`Transaction asset ${inspected.currency} does not match receipt asset ${expectedContract}.`)
  }
  if (inspected.to !== receipt.recipient) {
    return fail(`Transaction recipient ${inspected.to} does not match receipt recipient ${receipt.recipient}.`)
  }
  let expectedAmount: bigint
  try {
    expectedAmount = decimalToStroops(receipt.amount)
  } catch {
    return fail(`Receipt amount "${receipt.amount}" is malformed.`)
  }
  if (inspected.amountStroops !== expectedAmount) {
    return fail(
      `Transaction amount ${formatStroops(inspected.amountStroops)} USDC does not match receipt amount ${receipt.amount} USDC.`,
    )
  }
  return {
    status,
    verified: true,
    ...(ledger !== undefined ? { ledger } : {}),
  }
}

export async function readSacBalance(
  address: string,
  tokenContract: string = TESTNET_USDC_SAC,
  server: rpc.Server = new rpc.Server(TESTNET_RPC_URL),
): Promise<bigint> {
  if (!isValidStellarAddress(address)) throw new Error('Enter a valid Stellar G- or C-address.')
  if (!StrKey.isValidContract(tokenContract)) throw new Error('Token contract must be a Stellar C-address.')
  const account = new Account('GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF', '0')
  const contract = new Contract(tokenContract)
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(contract.call('balance', new Address(address).toScVal()))
    .setTimeout(30)
    .build()
  const simulation = await withTimeout(server.simulateTransaction(tx), 10_000, 'Stellar Testnet RPC simulation') as any
  if (simulation?.error) throw new Error(`Token balance simulation failed: ${simulation.error}`)
  const retval = simulation?.result?.retval
  if (!retval) throw new Error('Token balance simulation returned no result.')
  return scValToBigInt(retval)
}

export type TestnetAccountCheck = {
  address: string
  kind: 'classic' | 'contract'
  balance?: string
  balanceStroops?: bigint
}

export async function checkTestnetUsdcAccount(
  address: string,
  role: 'seller' | 'buyer',
  options: { server?: rpc.Server } = {},
): Promise<TestnetAccountCheck> {
  if (StrKey.isValidContract(address)) {
    const server = options.server ?? new rpc.Server(TESTNET_RPC_URL)
    try {
      await withTimeout(
        server.getContractData(address, xdr.ScVal.scvLedgerKeyContractInstance(), rpc.Durability.Persistent),
        10_000,
        'Stellar Testnet RPC contract lookup',
      )
    } catch (error) {
      throw new Error(
        `${role} passkey smart account ${address} is not deployed on Stellar Testnet (${(error as Error).message}).`,
      )
    }
    let balanceStroops: bigint | undefined
    try {
      balanceStroops = await readSacBalance(address, TESTNET_USDC_SAC, server)
    } catch {
      // A deployed smart account can still receive USDC; balance reporting is best-effort readiness info.
    }
    return {
      address,
      kind: 'contract',
      ...(balanceStroops !== undefined
        ? { balance: formatStroops(balanceStroops), balanceStroops }
        : {}),
    }
  }
  if (!StrKey.isValidEd25519PublicKey(address)) {
    throw new Error(`${role} address must be a valid Stellar G-address or C-address.`)
  }
  const response = await fetch(`${TESTNET_HORIZON_URL}/accounts/${address}`, {
    signal: AbortSignal.timeout(10_000),
  })
  if (response.status === 404) {
    throw new Error(`${role} account ${address} does not exist on Stellar Testnet. Fund it with testnet XLM first.`)
  }
  if (!response.ok) {
    throw new Error(`Could not check ${role} account on Stellar Testnet (Horizon ${response.status}).`)
  }
  const account = await response.json() as { balances?: Array<Record<string, unknown>> }
  const usdc = (account.balances ?? []).find((balance) =>
    balance.asset_type === 'credit_alphanum4' &&
    balance.asset_code === TESTNET_USDC_CODE &&
    balance.asset_issuer === TESTNET_USDC_ISSUER,
  )
  if (!usdc) {
    throw new Error(
      `${role} account ${address} is missing the USDC trustline for ${TESTNET_USDC_CODE}:${TESTNET_USDC_ISSUER}. Add it in Stellar Testnet before running the live demo.`,
    )
  }
  const balance = typeof usdc.balance === 'string' ? usdc.balance : '0'
  let balanceStroops: bigint | undefined
  try {
    balanceStroops = decimalToStroops(balance)
  } catch {}
  return {
    address,
    kind: 'classic',
    balance,
    ...(balanceStroops !== undefined ? { balanceStroops } : {}),
  }
}

export const TESTNET = {
  network: STELLAR_TESTNET_NETWORK,
  rpcUrl: TESTNET_RPC_URL,
  horizonUrl: TESTNET_HORIZON_URL,
  usdcCode: TESTNET_USDC_CODE,
  usdcIssuer: TESTNET_USDC_ISSUER,
  usdcSac: TESTNET_USDC_SAC,
} as const
