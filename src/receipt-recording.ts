import { formatStroops } from './amounts.js'
import type { ReceiptInsert, createReceiptLog } from './receipt-log.js'
import {
  addressFromCredentialSource,
  inspectStellarTransaction,
  isValidStellarAddress,
  type InspectedTransaction,
} from './stellar-tx.js'
import {
  STELLAR_TESTNET_NETWORK,
  TESTNET_USDC_CODE,
  TESTNET_USDC_ISSUER,
  TESTNET_USDC_SAC,
} from './testnet-constants.js'

type PaymentSuccessContextLike = {
  challenge?: { id?: unknown; request?: Record<string, unknown> }
  credential?: { source?: unknown }
  receipt?: { reference?: unknown; timestamp?: unknown }
  request?: Record<string, unknown>
  input?: unknown
  capturedRequest?: unknown
}

export type RecordPaymentReceiptOptions = {
  defaultRoute: string
  httpMethod?: string
  network?: string
  defaultRecipient: string
  fallbackPrice: string
  /** Test seam for deterministic unit tests. */
  inspectTransaction?: (txHash: string) => Promise<InspectedTransaction>
}

const parseRequestAmount = (value: unknown): string | null => {
  if (typeof value === 'bigint') return formatStroops(value)
  const text = String(value ?? '').trim()
  if (!/^\d+$/.test(text)) return null
  return formatStroops(BigInt(text))
}

/**
 * Convert an MPP payment.success context plus on-chain transaction metadata
 * into the local receipt record. MPP has already settled the charge at this
 * point; RPC enrichment is best-effort so a temporary RPC issue cannot drop
 * receipt history, but verified rows always prefer on-chain values.
 */
export async function buildReceiptFromPaymentContext(
  context: PaymentSuccessContextLike,
  options: RecordPaymentReceiptOptions,
): Promise<ReceiptInsert | null> {
  const txHash = typeof context.receipt?.reference === 'string' ? context.receipt.reference.trim() : ''
  if (!txHash) return null
  const request = context.request ?? context.challenge?.request ?? {}
  const rawCurrency = typeof request.currency === 'string' ? request.currency : TESTNET_USDC_SAC
  const assetContract = rawCurrency === TESTNET_USDC_SAC
    ? TESTNET_USDC_SAC
    : isValidStellarAddress(rawCurrency) && rawCurrency.startsWith('C')
      ? rawCurrency
      : null
  const currency = rawCurrency === TESTNET_USDC_SAC ? TESTNET_USDC_CODE : rawCurrency
  const recipient = typeof request.recipient === 'string' && request.recipient.trim()
    ? request.recipient.trim()
    : options.defaultRecipient
  // Only HTTP requests carry a meaningful route. The MCP SDK transport uses a
  // synthetic Request with an `mcp://` URL; keep the configured MCP fallback
  // route instead of recording that synthetic path.
  const requestInput = [context.input, context.capturedRequest]
    .find((candidate): candidate is Request => candidate instanceof Request)
  let route = options.defaultRoute
  let httpMethod = options.httpMethod ?? 'MCP'
  if (requestInput) {
    try {
      const url = new URL(requestInput.url)
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        route = url.pathname
        httpMethod = requestInput.method || httpMethod
      }
    } catch {}
  }

  let payer = addressFromCredentialSource(context.credential?.source)
  let ledger: number | null = null
  let feePayer: string | null = null
  let amount = request.amount !== undefined
    ? parseRequestAmount(request.amount) ?? options.fallbackPrice
    : options.fallbackPrice
  let recordedRecipient = recipient
  let recordedContract = assetContract
  let recordedCurrency = currency

  try {
    const inspect = options.inspectTransaction ?? inspectStellarTransaction
    const inspected = await inspect(txHash)
    if (inspected.successful) {
      ledger = inspected.ledger ?? null
      feePayer = inspected.feePayer ?? null
      if (inspected.from) payer = inspected.from
      if (inspected.to) recordedRecipient = inspected.to
      if (inspected.amountStroops !== undefined) amount = formatStroops(inspected.amountStroops)
      if (inspected.currency) {
        recordedContract = inspected.currency
        recordedCurrency = inspected.currency === TESTNET_USDC_SAC ? TESTNET_USDC_CODE : inspected.currency
      }
    }
  } catch {
    // Keep the MPP-verified receipt with nullable on-chain enrichment fields.
  }

  const isUsdc = recordedContract === TESTNET_USDC_SAC || recordedCurrency === TESTNET_USDC_CODE
  return {
    challenge_id: String(context.challenge?.id ?? txHash),
    tx_hash: txHash,
    payer,
    amount,
    currency: isUsdc ? TESTNET_USDC_CODE : recordedCurrency,
    asset_issuer: isUsdc ? TESTNET_USDC_ISSUER : null,
    asset_contract: recordedContract,
    recipient: recordedRecipient,
    route,
    http_method: httpMethod,
    network: options.network ?? STELLAR_TESTNET_NETWORK,
    ledger,
    fee_payer: feePayer,
    created_at: typeof context.receipt?.timestamp === 'string'
      ? context.receipt.timestamp
      : new Date().toISOString(),
  }
}

export async function recordPaymentReceipt(
  log: Awaited<ReturnType<typeof createReceiptLog>>,
  context: PaymentSuccessContextLike,
  options: RecordPaymentReceiptOptions,
): Promise<ReceiptInsert | null> {
  const row = await buildReceiptFromPaymentContext(context, options)
  if (!row) return null
  await log.insert(row)
  return row
}
