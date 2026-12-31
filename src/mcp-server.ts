import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { stellar } from '@stellar/mpp/charge/server'
import { Mppx, Store, Transport } from 'mppx/server'
import { z } from 'zod'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { createReceiptLog } from './receipt-log.js'
import { createSellerStore } from './seller.js'
import { recordPaymentReceipt } from './receipt-recording.js'
import { parsePositiveUsdc } from './amounts.js'
import {
  STELLAR_TESTNET_NETWORK,
  TESTNET_USDC_CODE,
  TESTNET_USDC_ISSUER,
  TESTNET_USDC_SAC,
} from './testnet-constants.js'

if (process.env.STELLAR_NETWORK && process.env.STELLAR_NETWORK !== 'testnet') {
  throw new Error('Trajan-Orbit MCP supports Stellar Testnet only.')
}
if (process.env.MPP_MODE && process.env.MPP_MODE !== 'pull' && process.env.MPP_MODE !== 'push') {
  throw new Error('MPP_MODE must be "pull" or "push".')
}

const receiptDb = process.env.RECEIPT_DB ?? '.trajan-orbit/receipts.db'
const receiptLog = createReceiptLog(receiptDb)
const sellerStore = createSellerStore(receiptDb)
const seller = sellerStore.get()
const recipient = (seller?.address || process.env.STELLAR_RECIPIENT || '').trim()
const mppSecretKey = process.env.MPP_SECRET_KEY
const networkId = STELLAR_TESTNET_NETWORK
const currency = TESTNET_USDC_SAC
const price = seller?.price ?? process.env.PRICE_PER_CALL ?? '0.01'

if (!recipient || !(StrKey.isValidEd25519PublicKey(recipient) || StrKey.isValidContract(recipient))) {
  throw new Error('Configure a Stellar Testnet seller recipient (G-address or passkey C-address) or run seller setup first.')
}
if (!mppSecretKey || mppSecretKey.length < 32 || mppSecretKey === 'replace_with_a_long_random_secret') {
  throw new Error('Set MPP_SECRET_KEY to a real random secret at least 32 characters long.')
}
try {
  parsePositiveUsdc(price)
} catch {
  throw new Error('Set PRICE_PER_CALL to a positive USDC amount with up to 7 decimal places.')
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

payments.on('payment.success', async (context) => {
  try {
    await recordPaymentReceipt(receiptLog, context, {
      defaultRoute: '/mcp/word_count',
      httpMethod: 'MCP',
      defaultRecipient: recipient,
      fallbackPrice: price,
      network: networkId,
    })
  } catch (error) {
    console.error('Failed to record MCP payment receipt:', (error as Error).message)
  }
})

const server = new McpServer({ name: 'trajan-orbit-mcp', version: '0.1.0' })

server.registerTool(
  'word_count',
  {
    description: `Counts words, characters and sentences. Costs ${price} USDC per paid call on Stellar Testnet.`,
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
        'trajan-orbit/charge': {
          amount: price,
          currency: TESTNET_USDC_CODE,
          assetIssuer: TESTNET_USDC_ISSUER,
          assetContract: TESTNET_USDC_SAC,
          network: networkId,
          recipient,
          tool: 'word_count',
        },
      },
    })
  },
)

await server.connect(new StdioServerTransport())
console.error(`Trajan-Orbit MCP server ready on stdio (${networkId}, ${price} USDC)`)
