import { serve } from '@hono/node-server'
import { USDC_SAC_MAINNET, USDC_SAC_TESTNET } from '@stellar/mpp'
import { close, stellar } from '@stellar/mpp/channel/server'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { Hono } from 'hono'
import { Mppx, Store } from 'mppx/server'

const port = Number(process.env.PORT ?? 3002)
const network = process.env.STELLAR_NETWORK === 'mainnet' ? 'mainnet' : 'testnet'
const networkId = network === 'mainnet' ? 'stellar:pubnet' : 'stellar:testnet'
const channelContract = process.env.CHANNEL_CONTRACT
const commitmentPublicHex = process.env.COMMITMENT_PUBKEY
const mppSecretKey = process.env.MPP_SECRET_KEY
const signerSecret = process.env.SIGNER_SECRET
const recipient = process.env.STELLAR_RECIPIENT

if (!channelContract?.startsWith('C')) throw new Error('Set CHANNEL_CONTRACT to a deployed C... channel contract address.')
if (!/^([0-9a-fA-F]{128})$/.test(commitmentPublicHex ?? '')) {
  throw new Error('Set COMMITMENT_PUBKEY to the 64-byte hex ed25519 public key.')
}
if (!recipient?.startsWith('G')) throw new Error('Set STELLAR_RECIPIENT to the channel payout G... account.')
if (!mppSecretKey || mppSecretKey.length < 32) throw new Error('Set MPP_SECRET_KEY to a strong shared secret.')

const commitmentPublicG = StrKey.encodeEd25519PublicKey(Buffer.from(commitmentPublicHex!, 'hex'))
const currency = network === 'mainnet' ? USDC_SAC_MAINNET : USDC_SAC_TESTNET

const channelStore = Store.memory({ keyPrefix: 'trajan-orbit-channel' })
const payments = Mppx.create({
  secretKey: mppSecretKey,
  methods: [
    stellar.channel({
      channel: channelContract,
      commitmentKey: commitmentPublicG,
      store: channelStore,
      network: networkId,
      recipient,
      currency,
      checkOnChainState: true,
      feePayer: signerSecret
        ? { envelopeSigner: Keypair.fromSecret(signerSecret) }
        : undefined,
    }),
  ],
})

let lastCommitment = { amount: 0n, signature: new Uint8Array() }

payments.on('payment.success', (context) => {
  const payload = context.credential?.payload as { amount?: string; signature?: string } | undefined
  if (payload?.amount && payload?.signature) {
    const amount = BigInt(payload.amount)
    if (amount >= lastCommitment.amount) {
      lastCommitment = {
        amount,
        signature: Uint8Array.from(Buffer.from(payload.signature, 'hex')),
      }
    }
  }
})

const app = new Hono()

app.get('/', (context) => context.json({
  name: 'Trajan-Orbit MPP session seller',
  network: networkId,
  channel: channelContract,
  status: 'running',
}))

app.get('/api/session', async (context) => {
  const request = context.req.raw
  const result = await payments.channel({
    amount: process.env.SESSION_PRICE_PER_CALL ?? '0.1',
    channel: channelContract,
    description: 'Trajan-Orbit paid session call',
  })(request)

  if (result.status === 402) {
    return new Response(await result.challenge.text(), {
      status: result.challenge.status,
      headers: result.challenge.headers,
    })
  }

  return result.withReceipt(Response.json({
    service: 'Trajan-Orbit session API',
    message: 'Off-chain channel commitment accepted.',
    network: networkId,
  }))
})

app.post('/api/session/close', async (context) => {
  if (!signerSecret) return context.json({ error: 'Set SIGNER_SECRET to close the channel.' }, 400)
  if (lastCommitment.amount === 0n || lastCommitment.signature.length === 0) {
    return context.json({ error: 'No commitment has been seen yet.' }, 409)
  }

  try {
    const txHash = await close({
      channel: channelContract,
      amount: lastCommitment.amount,
      signature: lastCommitment.signature,
      feePayer: { envelopeSigner: Keypair.fromSecret(signerSecret) },
      network: networkId,
    })
    return context.json({ status: 'closed', txHash })
  } catch (error) {
    return context.json({ error: (error as Error).message }, 502)
  }
})

serve({ fetch: app.fetch, port })
console.log(`Trajan-Orbit channel seller listening at http://localhost:${port}`)
console.log(`Channel contract: ${channelContract}`)
console.log(`Session endpoint: http://localhost:${port}/api/session`)
