import { Keypair } from '@stellar/stellar-sdk'
import { stellar } from '@stellar/mpp/charge/server'
import { Mppx, Transport } from 'mppx/server'
import type { createReceiptLog } from './receipt-log.js'
import type { DurableMppStore } from './mpp-store.js'
import { recordPaymentReceipt } from './receipt-recording.js'
import { STELLAR_TESTNET_NETWORK, TESTNET_USDC_SAC } from './testnet-constants.js'

export type PaymentTransport = 'http' | 'mcp'

type OrbitPaymentBaseOptions = {
  recipient: string
  secretKey: string
  store: DurableMppStore
  feePayerSecret?: string
  realm?: string
  receiptLog: Awaited<ReturnType<typeof createReceiptLog>>
  getFallbackPrice: () => string | Promise<string>
}

const feePayerOption = (secret?: string) => {
  if (!secret) return {}
  return { feePayer: { envelopeSigner: Keypair.fromSecret(secret) } }
}

const attachReceiptListener = (
  payments: { on: (event: 'payment.success', handler: (context: any) => Promise<void>) => unknown },
  options: OrbitPaymentBaseOptions,
  transport: PaymentTransport,
) => {
  payments.on('payment.success', async (context) => {
    try {
      const fallbackPrice = await options.getFallbackPrice()
      await recordPaymentReceipt(options.receiptLog, context, {
        defaultRoute: transport === 'mcp' ? '/mcp/word_count' : '/api/premium',
        ...(transport === 'mcp' ? { httpMethod: 'MCP' } : {}),
        defaultRecipient: options.recipient,
        fallbackPrice,
        network: STELLAR_TESTNET_NETWORK,
      })
    } catch (error) {
      const label = transport === 'mcp' ? 'MCP payment receipt' : 'payment receipt'
      console.error(`Failed to record ${label}:`, (error as Error).message)
    }
  })
}

export function createOrbitHttpPaymentHandler(options: OrbitPaymentBaseOptions) {
  const payments = Mppx.create({
    secretKey: options.secretKey,
    ...(options.realm ? { realm: options.realm } : {}),
    methods: [
      stellar.charge({
        recipient: options.recipient,
        currency: TESTNET_USDC_SAC,
        network: STELLAR_TESTNET_NETWORK,
        store: options.store,
        ...feePayerOption(options.feePayerSecret),
      }),
    ],
  })
  attachReceiptListener(payments, options, 'http')
  return payments
}

export function createOrbitMcpPaymentHandler(options: OrbitPaymentBaseOptions) {
  const payments = Mppx.create({
    secretKey: options.secretKey,
    ...(options.realm ? { realm: options.realm } : {}),
    transport: Transport.mcpSdk(),
    methods: [
      stellar.charge({
        recipient: options.recipient,
        currency: TESTNET_USDC_SAC,
        network: STELLAR_TESTNET_NETWORK,
        store: options.store,
        ...feePayerOption(options.feePayerSecret),
      }),
    ],
  })
  attachReceiptListener(payments, options, 'mcp')
  return payments
}

export type OrbitMcpPaymentHandler = ReturnType<typeof createOrbitMcpPaymentHandler>
