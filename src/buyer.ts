import { stellar } from '@stellar/mpp/charge/client'
import { Keypair } from '@stellar/stellar-sdk'
import { Mppx } from 'mppx/client'
import { createBuyerPolicy, type AuthorizedPayment } from './policy.js'
import { buyerRecipientPolicyOption } from './buyer-config.js'

const secret = process.env.STELLAR_SECRET
const sellerUrl = process.env.SELLER_URL ?? 'http://127.0.0.1:3001/api/premium'
const mode = process.env.MPP_MODE === 'push' ? 'push' : 'pull'

if (!secret || !secret.startsWith('S')) {
  throw new Error('Set STELLAR_SECRET to a funded Stellar testnet secret key (S...).')
}

const keypair = Keypair.fromSecret(secret)
const policy = createBuyerPolicy({
  ...(await buyerRecipientPolicyOption()),
  allowedUrls: process.env.BUYER_ALLOWED_URLS
    ? process.env.BUYER_ALLOWED_URLS.split(',').map((entry) => entry.trim()).filter(Boolean)
    : [sellerUrl],
})
const targetUrl = policy.assertUrlAllowed(sellerUrl).toString()

console.log(`Buyer account: ${keypair.publicKey()}`)
console.log(`Requesting paid resource: ${targetUrl}`)
console.log(`Buyer policy: ${JSON.stringify(policy.snapshot())}`)

try {
  let authorized: AuthorizedPayment | null = null
  const payments = Mppx.create({
    methods: [
      stellar.charge({
        keypair,
        mode,
        onProgress(event) {
          console.log(`[MPP] ${event.type}`)
        },
      }),
    ],
    polyfill: false,
    onChallenge: async (challenge) => {
      authorized = policy.authorizeChallenge(challenge)
      return undefined
    },
  })

  const response = await payments.fetch(targetUrl)
  const body = await response.text()

  console.log(`\nResponse status: ${response.status}`)
  console.log('Response body:', body)

  const receipt = response.headers.get('payment-receipt')
  if (receipt) console.log('Payment receipt:', receipt)
  if (response.ok) {
    if (!receipt) throw new Error('Paid response did not include a payment-receipt header.')
    if (!authorized) throw new Error('Payment succeeded without a buyer-policy authorization.')
    const payment: AuthorizedPayment = authorized
    policy.recordSpend(payment.amountStroops, receipt, payment.recipient)
    console.log(`Buyer policy after payment: ${JSON.stringify(policy.snapshot())}`)
  }
  if (!response.ok) process.exitCode = 1
} catch (error) {
  console.error(`Buyer refused or failed the payment: ${(error as Error).message}`)
  process.exitCode = 1
}
