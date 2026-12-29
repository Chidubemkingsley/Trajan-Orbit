import { stellar } from '@stellar/mpp/charge/client'
import { Keypair } from '@stellar/stellar-sdk'
import { Mppx } from 'mppx/client'

const secret = process.env.STELLAR_SECRET
const sellerUrl = process.env.SELLER_URL ?? 'http://127.0.0.1:3001/api/premium'
const mode = process.env.MPP_MODE === 'push' ? 'push' : 'pull'

if (!secret || !secret.startsWith('S')) {
  throw new Error('Set STELLAR_SECRET to a funded Stellar testnet secret key (S...).')
}

const keypair = Keypair.fromSecret(secret)
console.log(`Buyer account: ${keypair.publicKey()}`)
console.log(`Requesting paid resource: ${sellerUrl}`)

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
})

const response = await payments.fetch(sellerUrl)
const body = await response.text()

console.log(`\nResponse status: ${response.status}`)
console.log('Response body:', body)

const receipt = response.headers.get('payment-receipt')
if (receipt) console.log('Payment receipt:', receipt)

if (!response.ok) process.exitCode = 1
