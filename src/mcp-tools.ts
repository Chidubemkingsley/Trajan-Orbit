import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import type { OrbitMcpPaymentHandler } from './payments.js'
import {
  STELLAR_TESTNET_NETWORK,
  TESTNET_USDC_CODE,
  TESTNET_USDC_ISSUER,
  TESTNET_USDC_SAC,
} from './testnet-constants.js'

export type OrbitMcpServerOptions = {
  recipient: string
  price: string
  payments: OrbitMcpPaymentHandler
}

/** Shared MCP tool server used by local stdio and hosted Streamable HTTP transports. */
export function createOrbitMcpServer(options: OrbitMcpServerOptions) {
  const server = new McpServer({ name: 'trajan-orbit-mcp', version: '0.1.0' })

  server.registerTool(
    'word_count',
    {
      description: `Counts words, characters and sentences. Costs ${options.price} USDC per paid call on Stellar Testnet.`,
      inputSchema: { text: z.string().min(1).max(20_000) },
    },
    async (args, extra) => {
      const payment = await options.payments.charge({
        amount: options.price,
        description: 'word_count MCP tool',
      })(extra)

      if (payment.status === 402) throw payment.challenge

      const text = args.text
      const words = text.trim().split(/\s+/).filter(Boolean).length
      const characters = text.length
      const sentences = (text.match(/[.!?]+(\s|$)/g) ?? []).length

      return payment.withReceipt({
        content: [{ type: 'text', text: JSON.stringify({ words, characters, sentences }) }],
        _meta: {
          'trajan-orbit/charge': {
            amount: options.price,
            currency: TESTNET_USDC_CODE,
            assetIssuer: TESTNET_USDC_ISSUER,
            assetContract: TESTNET_USDC_SAC,
            network: STELLAR_TESTNET_NETWORK,
            recipient: options.recipient,
            tool: 'word_count',
          },
        },
      })
    },
  )

  return server
}
