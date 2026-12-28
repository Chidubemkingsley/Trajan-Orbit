import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { USDC_SAC_MAINNET, USDC_SAC_TESTNET } from '@stellar/mpp'
import { stellar } from '@stellar/mpp/charge/server'
import { Mppx, Store, Transport } from 'mppx/server'
import { z } from 'zod'
import { Keypair } from '@stellar/stellar-sdk'

const recipient = process.env.STELLAR_RECIPIENT
const mppSecretKey = process.env.MPP_SECRET_KEY
const network = process.env.STELLAR_NETWORK === 'mainnet' ? 'mainnet' : 'testnet'
const networkId = network === 'mainnet' ? 'stellar:pubnet' : 'stellar:testnet'
const currency = network === 'mainnet' ? USDC_SAC_MAINNET : USDC_SAC_TESTNET
const price = process.env.PRICE_PER_CALL ?? '0.01'

if (!recipient || !recipient.startsWith('G')) {
  throw new Error('Set STELLAR_RECIPIENT to a Stellar public key (G...).')
}
if (!mppSecretKey || mppSecretKey.length < 32) {
  throw new Error('Set MPP_SECRET_KEY to a random secret at least 32 characters long.')
}

const feePayerSecret = process.env.FEE_PAYER_SECRET
const feePayer = feePayerSecret
  ? { envelopeSigner: Keypair.fromSecret(feePayerSecret) }
  : undefined

const payments = Mppx.create({
  secretKey: mppSecretKey,
  transport: Transport.mcpSdk(),
  methods: [
    stellar.charge({
      recipient,
      currency,
      network: networkId,
      store: Store.memory(),
      ...(feePayer ? { feePayer } : {}),
    }),
  ],
})

const server = new McpServer({ name: 'trajan-orbit-mcp', version: '0.1.0' })

server.registerTool(
  'word_count',
  {
    description: `Counts words, characters and sentences. Costs ${price} USDC per paid call on Stellar ${network}.`,
    inputSchema: { text: z.string().min(1).max(20_000) },
  },
  async (args, extra) => {
    const payment = await payments.charge({
      amount: price,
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
        'trajan-orbit/charge': { amount: price, currency: 'USDC', network: networkId, tool: 'word_count' },
      },
    })
  },
)

await server.connect(new StdioServerTransport())
console.error(`Trajan-Orbit MCP server ready on stdio (${network}, ${price} USDC)`)
