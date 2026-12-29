import { Keypair } from '@stellar/stellar-sdk'
import { stellar } from '@stellar/mpp/channel/client'
import { Mppx } from 'mppx/client'

const commitmentSecret = process.env.COMMITMENT_SECRET
const channelContract = process.env.CHANNEL_CONTRACT
const sellerUrl = process.env.SESSION_SELLER_URL ?? 'http://localhost:3002/api/session'
if (process.env.STELLAR_NETWORK && process.env.STELLAR_NETWORK !== 'testnet') throw new Error('Trajan-Orbit supports Stellar Testnet only.')
const networkId = 'stellar:testnet'

if (!/^[0-9a-fA-F]{128}$/.test(commitmentSecret ?? '')) {
  throw new Error('Set COMMITMENT_SECRET to a 64-byte hex ed25519 seed.')
}
if (!channelContract?.startsWith('C')) {
  throw new Error('Set CHANNEL_CONTRACT to the deployed C... channel contract address.')
}

const commitmentKey = Keypair.fromRawEd25519Seed(Buffer.from(commitmentSecret!, 'hex'))
console.log(`Commitment public key: ${commitmentKey.publicKey()}`)

const payments = Mppx.create({
  methods: [
    stellar.channel({
      commitmentKey,
      network: networkId,
      allowedChannels: [channelContract],
      onProgress(event) {
        console.log(`[MPP session] ${event.type}${event.type === 'challenge' ? ` · channel ${event.channel} · amount ${event.amount}` : event.type === 'signed' ? ` · cumulative ${event.cumulativeAmount}` : ''}`)
      },
    }),
  ],
  polyfill: false,
})

for (let requestNumber = 1; requestNumber <= 2; requestNumber++) {
  const response = await payments.fetch(sellerUrl)
  const body = await response.text()
  console.log(`\nRequest ${requestNumber}: ${response.status}`)
  console.log(body)
  if (!response.ok) process.exitCode = 1
}
