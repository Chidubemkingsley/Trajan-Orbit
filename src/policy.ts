import { StrKey } from '@stellar/stellar-sdk'
import { decimalToStroops, formatStroops, parsePositiveUsdc } from './amounts.js'
import {
  STELLAR_TESTNET_NETWORK,
  TESTNET_USDC_CODE,
  TESTNET_USDC_ISSUER,
  TESTNET_USDC_SAC,
} from './testnet-constants.js'

export class BuyerPolicyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BuyerPolicyError'
  }
}

export type PolicyAsset = {
  code: string
  issuer: string
  contract: string
}

export type BuyerPolicyOptions = {
  /** Expected seller recipient(s). Accepts G- or C-addresses. */
  recipient?: string
  allowedRecipients?: string[]
  /** Maximum USDC per paid call. Defaults to BUYER_MAX_PER_CALL or 0.05. */
  maxPerCall?: string
  /** Maximum USDC spend for the whole task. Defaults to BUYER_TASK_BUDGET or 0.10. */
  taskBudget?: string
  /** Exact URLs (or origins) the buyer may request. */
  allowedUrls?: string[]
  /** MCP tool names the buyer may call. */
  allowedTools?: string[]
  network?: string
  asset?: PolicyAsset
}

export type AuthorizedPayment = {
  amountStroops: bigint
  recipient: string
  currency: string
  network: string
  asset: PolicyAsset
  challengeId: string
}

export type PolicySnapshot = {
  network: string
  asset: PolicyAsset
  allowedRecipients: string[]
  maxPerCall: string
  taskBudget: string
  spent: string
  remaining: string
  allowedUrls: string[]
  allowedTools: string[]
}

type ChallengeLike = {
  id?: unknown
  method?: unknown
  intent?: unknown
  request?: unknown
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isValidStellarAddress = (value: unknown): value is string =>
  typeof value === 'string' && (StrKey.isValidEd25519PublicKey(value) || StrKey.isValidContract(value))

const parseList = (value: string | undefined): string[] | undefined => {
  if (!value) return undefined
  const entries = value.split(',').map((entry) => entry.trim()).filter(Boolean)
  return entries.length ? entries : undefined
}

const normalizeUrl = (value: string): URL => {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new BuyerPolicyError(`Invalid URL: ${value}`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new BuyerPolicyError(`URL protocol is not allowed: ${url.protocol}`)
  }
  if (url.username || url.password) {
    throw new BuyerPolicyError('URLs with embedded credentials are not allowed.')
  }
  return url
}

const urlAllowed = (target: URL, allowedEntries: string[]): boolean => {
  for (const entry of allowedEntries) {
    let allowed: URL
    try {
      allowed = new URL(entry)
    } catch {
      continue
    }
    const entryHasPath = allowed.pathname !== '/' && allowed.pathname !== ''
    const sameOrigin = target.origin === allowed.origin
    if (!sameOrigin) continue
    if (!entryHasPath) return true
    const targetPath = target.pathname.replace(/\/+$/, '') || '/'
    const allowedPath = allowed.pathname.replace(/\/+$/, '') || '/'
    if (targetPath === allowedPath) return true
  }
  return false
}

export class BuyerPolicy {
  readonly network: string
  readonly asset: PolicyAsset
  readonly allowedRecipients: string[]
  readonly maxPerCallStroops: bigint
  readonly taskBudgetStroops: bigint
  readonly allowedUrls: string[]
  readonly allowedTools: string[]
  private spentStroops = 0n
  private payments: Array<{ amountStroops: bigint; recipient: string; reference?: string }> = []

  constructor(options: BuyerPolicyOptions = {}) {
    const network = options.network ?? process.env.BUYER_ALLOWED_NETWORK ?? STELLAR_TESTNET_NETWORK
    if (network !== STELLAR_TESTNET_NETWORK) {
      throw new BuyerPolicyError(`Network "${network}" is not allowed; Trajan-Orbit supports ${STELLAR_TESTNET_NETWORK} only.`)
    }
    const asset = options.asset ?? {
      code: process.env.BUYER_ALLOWED_ASSET_CODE ?? TESTNET_USDC_CODE,
      issuer: process.env.BUYER_ALLOWED_ASSET_ISSUER ?? TESTNET_USDC_ISSUER,
      contract: process.env.BUYER_ALLOWED_ASSET_CONTRACT ?? TESTNET_USDC_SAC,
    }
    if (
      asset.code !== TESTNET_USDC_CODE ||
      asset.issuer !== TESTNET_USDC_ISSUER ||
      asset.contract !== TESTNET_USDC_SAC
    ) {
      throw new BuyerPolicyError(
        `Asset ${asset.code}:${asset.issuer} (${asset.contract}) is not allowed; use testnet USDC ${TESTNET_USDC_CODE}:${TESTNET_USDC_ISSUER} (${TESTNET_USDC_SAC}).`,
      )
    }

    const recipientCandidates = options.allowedRecipients ??
      (options.recipient ? [options.recipient] : undefined) ??
      parseList(process.env.BUYER_ALLOWED_RECIPIENTS) ??
      (process.env.BUYER_ALLOWED_RECIPIENT ? [process.env.BUYER_ALLOWED_RECIPIENT] : undefined) ??
      (process.env.STELLAR_RECIPIENT ? [process.env.STELLAR_RECIPIENT] : undefined) ??
      []
    const allowedRecipients = [...new Set(recipientCandidates.map((entry) => entry.trim()).filter(Boolean))]
    if (!allowedRecipients.length) {
      throw new BuyerPolicyError('Configure BUYER_ALLOWED_RECIPIENT or STELLAR_RECIPIENT to pin the allowed seller recipient.')
    }
    for (const recipient of allowedRecipients) {
      if (!isValidStellarAddress(recipient)) {
        throw new BuyerPolicyError(`Allowed recipient is not a valid Stellar G- or C-address: ${recipient}`)
      }
    }

    const maxPerCall = options.maxPerCall ?? process.env.BUYER_MAX_PER_CALL ?? '0.05'
    const taskBudget = options.taskBudget ?? process.env.BUYER_TASK_BUDGET ?? '0.10'
    let maxPerCallStroops: bigint
    let taskBudgetStroops: bigint
    try {
      maxPerCallStroops = parsePositiveUsdc(maxPerCall)
      taskBudgetStroops = parsePositiveUsdc(taskBudget)
    } catch (error) {
      throw new BuyerPolicyError(error instanceof Error ? error.message : 'Invalid spend limits.')
    }
    const urlCandidates = options.allowedUrls ??
      parseList(process.env.BUYER_ALLOWED_URLS) ??
      (process.env.SELLER_URL ? [process.env.SELLER_URL] : [])
    const allowedUrls = [...new Set(urlCandidates.map((entry) => entry.trim()).filter(Boolean))]
    for (const entry of allowedUrls) normalizeUrl(entry)

    const toolCandidates = options.allowedTools ??
      parseList(process.env.BUYER_ALLOWED_TOOLS) ??
      []
    const allowedTools = [...new Set(toolCandidates)]

    this.network = network
    this.asset = { ...asset }
    this.allowedRecipients = allowedRecipients
    this.maxPerCallStroops = maxPerCallStroops
    this.taskBudgetStroops = taskBudgetStroops
    this.allowedUrls = allowedUrls
    this.allowedTools = allowedTools
  }

  get spent(): bigint {
    return this.spentStroops
  }

  get remainingStroops(): bigint {
    return this.taskBudgetStroops - this.spentStroops
  }

  assertUrlAllowed(value: string): URL {
    const url = normalizeUrl(value)
    if (!this.allowedUrls.length) {
      throw new BuyerPolicyError('No URL allowlist is configured for this buyer policy.')
    }
    if (!urlAllowed(url, this.allowedUrls)) {
      throw new BuyerPolicyError(`URL is not in the buyer allowlist: ${url.origin}${url.pathname}`)
    }
    return url
  }

  assertToolAllowed(toolName: string): void {
    if (!this.allowedTools.length) {
      throw new BuyerPolicyError('No MCP tool allowlist is configured for this buyer policy.')
    }
    if (!this.allowedTools.includes(toolName)) {
      throw new BuyerPolicyError(`Tool "${toolName}" is not in the buyer allowlist (${this.allowedTools.join(', ')}).`)
    }
  }

  authorizeChallenge(challenge: unknown): AuthorizedPayment {
    if (!isRecord(challenge)) throw new BuyerPolicyError('Malformed payment challenge: expected an object.')
    const candidate = challenge as ChallengeLike
    if (candidate.method !== 'stellar' || candidate.intent !== 'charge') {
      throw new BuyerPolicyError('Malformed payment challenge: only Stellar MPP charge is allowed.')
    }
    if (typeof candidate.id !== 'string' || !candidate.id.trim()) {
      throw new BuyerPolicyError('Malformed payment challenge: missing challenge id.')
    }
    if (!isRecord(candidate.request)) {
      throw new BuyerPolicyError('Malformed payment challenge: missing payment request.')
    }
    const request = candidate.request
    const methodDetails = isRecord(request.methodDetails) ? request.methodDetails : undefined
    const network = methodDetails?.network
    if (typeof network !== 'string' || network !== this.network) {
      throw new BuyerPolicyError(
        `Payment challenge network "${String(network)}" is not allowed (expected ${this.network}).`,
      )
    }
    if (typeof request.currency !== 'string' || request.currency !== this.asset.contract) {
      throw new BuyerPolicyError(
        `Payment challenge asset contract "${String(request.currency)}" is not allowed (expected ${this.asset.code}:${this.asset.issuer} / ${this.asset.contract}).`,
      )
    }
    if (typeof request.recipient !== 'string' || !this.allowedRecipients.includes(request.recipient)) {
      throw new BuyerPolicyError(
        `Payment challenge recipient "${String(request.recipient)}" is not in the allowed recipient list.`,
      )
    }
    if (typeof request.amount !== 'string' || !/^\d+$/.test(request.amount)) {
      throw new BuyerPolicyError('Malformed payment challenge: amount must be an atomic base-unit string.')
    }
    const amountStroops = BigInt(request.amount)
    if (amountStroops <= 0n) {
      throw new BuyerPolicyError('Malformed payment challenge: amount must be greater than zero.')
    }
    if (amountStroops > this.maxPerCallStroops) {
      throw new BuyerPolicyError(
        `Price ${formatStroops(amountStroops)} USDC exceeds the per-call limit of ${formatStroops(this.maxPerCallStroops)} USDC.`,
      )
    }
    if (this.spentStroops + amountStroops > this.taskBudgetStroops) {
      throw new BuyerPolicyError(
        `Price ${formatStroops(amountStroops)} USDC exceeds the remaining task budget of ${formatStroops(this.remainingStroops)} USDC.`,
      )
    }
    return {
      amountStroops,
      recipient: request.recipient,
      currency: request.currency,
      network,
      asset: { ...this.asset },
      challengeId: candidate.id,
    }
  }

  recordSpend(amountStroops: bigint, reference?: string, recipient?: string): void {
    if (amountStroops <= 0n) throw new BuyerPolicyError('Cannot record a non-positive payment amount.')
    if (this.spentStroops + amountStroops > this.taskBudgetStroops) {
      throw new BuyerPolicyError('Recorded payment would exceed the task budget.')
    }
    this.spentStroops += amountStroops
    this.payments.push({
      amountStroops,
      recipient: recipient ?? this.allowedRecipients[0]!,
      ...(reference ? { reference } : {}),
    })
  }

  snapshot(): PolicySnapshot {
    return {
      network: this.network,
      asset: { ...this.asset },
      allowedRecipients: [...this.allowedRecipients],
      maxPerCall: formatStroops(this.maxPerCallStroops),
      taskBudget: formatStroops(this.taskBudgetStroops),
      spent: formatStroops(this.spentStroops),
      remaining: formatStroops(this.remainingStroops < 0n ? 0n : this.remainingStroops),
      allowedUrls: [...this.allowedUrls],
      allowedTools: [...this.allowedTools],
    }
  }
}

export function createBuyerPolicy(options: BuyerPolicyOptions = {}): BuyerPolicy {
  return new BuyerPolicy(options)
}

/** Read a positive decimal amount from a challenge helper (used for tests/diagnostics). */
export function amountFromStroops(stroops: bigint): string {
  return formatStroops(stroops)
}

/** Parse a decimal price for convenience in callers that configure policy limits. */
export { decimalToStroops }
