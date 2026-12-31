import { McpClient } from 'mppx/mcp-sdk/client'
import { stellar } from '@stellar/mpp/charge/client'
import type { Keypair } from '@stellar/stellar-sdk'
import { BuyerPolicyError, type BuyerPolicy } from './policy.js'

type McpReceipt = {
  reference?: string
  timestamp?: string
  [key: string]: unknown
}

export type PaidMcpResult = {
  content?: Array<{ type?: string; text?: string }>
  receipt?: McpReceipt
  _meta?: Record<string, unknown>
  [key: string]: unknown
}

type PendingCharge = { amountStroops: bigint; recipient: string }

const isValidPaidReceipt = (receipt: unknown): receipt is McpReceipt => {
  if (typeof receipt !== 'object' || receipt === null) return false
  const candidate = receipt as Record<string, unknown>
  return candidate.method === 'stellar' &&
    candidate.status === 'success' &&
    typeof candidate.reference === 'string' &&
    candidate.reference.trim().length > 0
}

export type McpChargeMethod = {
  name: string
  intent: string
  context?: unknown
  createCredential: (input: { challenge: unknown; context?: unknown }) => Promise<string>
}

export type WrapMcpOptions = {
  /** Test seam for deterministic policy tests; defaults to Stellar MPP Charge. */
  method?: McpChargeMethod
}

/**
 * Wrap an MCP SDK client with MPP payment handling and enforce the same
 * BuyerPolicy used by the HTTP buyer before any credential is created.
 */
export function wrapMcpClientWithPolicy<T extends object>(
  client: T,
  policy: BuyerPolicy,
  keypair: Keypair,
  mode: 'pull' | 'push',
  options: WrapMcpOptions = {},
) {
  let pending: PendingCharge | null = null
  const getPending = (): PendingCharge | null => pending
  const baseMethod = (options.method ?? stellar.charge({ keypair, mode })) as unknown as McpChargeMethod
  const policyMethod: McpChargeMethod = {
    ...baseMethod,
    async createCredential(input: { challenge: unknown; context?: unknown }) {
      const authorized = policy.authorizeChallenge(input.challenge)
      const credential = await baseMethod.createCredential(input)
      pending = { amountStroops: authorized.amountStroops, recipient: authorized.recipient }
      return credential
    },
  }

  const paid = McpClient.wrap(client as never, { methods: [policyMethod as never] }) as unknown as {
    callTool: (params: { name: string; arguments?: Record<string, unknown> }) => Promise<PaidMcpResult>
  }

  const callOne = async (params: { name: string; arguments?: Record<string, unknown> }): Promise<PaidMcpResult> => {
    pending = null
    try {
      const result = await paid.callTool(params)
      if (result.receipt !== undefined) {
        if (!isValidPaidReceipt(result.receipt)) {
          throw new BuyerPolicyError('MCP server returned a malformed or unsuccessful payment receipt.')
        }
        const charged = getPending()
        if (!charged) {
          throw new BuyerPolicyError('Server returned a payment receipt without a buyer-policy authorization.')
        }
        policy.recordSpend(charged.amountStroops, result.receipt.reference, charged.recipient)
        return result
      }
      if (getPending()) {
        throw new BuyerPolicyError('MCP server returned a paid result without a payment receipt.')
      }
      return result
    } finally {
      pending = null
    }
  }

  // Serialize tool calls so one call's pending policy authorization cannot be
  // attributed to another concurrent call.
  let queue: Promise<unknown> = Promise.resolve()
  return {
    async callTool(params: { name: string; arguments?: Record<string, unknown> }): Promise<PaidMcpResult> {
      policy.assertToolAllowed(params.name)
      const next = queue.then(() => callOne(params))
      queue = next.then(() => undefined, () => undefined)
      return next
    },
  }
}
