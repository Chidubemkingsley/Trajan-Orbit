import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { StrKey } from '@stellar/stellar-sdk'
import { createReceiptLog } from './receipt-log.js'
import { createSellerStore } from './seller.js'
import { createMppStore } from './mpp-store.js'
import { createOrbitMcpPaymentHandler } from './payments.js'
import { createOrbitMcpServer } from './mcp-tools.js'
import { validateOrbitConfig } from './app.js'
import { parsePositiveUsdc } from './amounts.js'
import { STELLAR_TESTNET_NETWORK } from './testnet-constants.js'

const { mppSecretKey, configuredPrice, configuredRecipient, feePayerSecret, realm } = validateOrbitConfig()

const sellerStore = await createSellerStore()
const receiptLog = await createReceiptLog()
const mppStore = await createMppStore()

try {
  const seller = await sellerStore.get()
  const recipient = (seller?.address || configuredRecipient || '').trim()
  const price = seller?.price ?? configuredPrice
  if (!recipient || !(StrKey.isValidEd25519PublicKey(recipient) || StrKey.isValidContract(recipient))) {
    throw new Error('Configure a Stellar Testnet seller recipient (G-address or passkey C-address) or run seller setup first.')
  }
  try {
    parsePositiveUsdc(price)
  } catch {
    throw new Error('Set PRICE_PER_CALL to a positive USDC amount with up to 7 decimal places.')
  }

  const payments = createOrbitMcpPaymentHandler({
    recipient,
    secretKey: mppSecretKey,
    store: mppStore,
    ...(feePayerSecret ? { feePayerSecret } : {}),
    ...(realm ? { realm } : {}),
    receiptLog,
    getFallbackPrice: async () => (await sellerStore.get())?.price ?? price,
  })

  const server = createOrbitMcpServer({ recipient, price, payments })
  await server.connect(new StdioServerTransport())
  console.error(`Trajan-Orbit MCP server ready on stdio (${STELLAR_TESTNET_NETWORK}, ${price} USDC)`)
} catch (error) {
  mppStore.close()
  sellerStore.close()
  receiptLog.close()
  throw error
}

const close = () => {
  mppStore.close()
  sellerStore.close()
  receiptLog.close()
}
process.once('SIGTERM', close)
process.once('SIGINT', close)
