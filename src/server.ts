import { serve } from '@hono/node-server'
import { createOrbitRuntime } from './app.js'
import { STELLAR_TESTNET_NETWORK, TESTNET_USDC_SAC } from './testnet-constants.js'

const port = Number(process.env.PORT ?? 3001)
const hostname = process.env.HOST ?? '127.0.0.1'
const runtime = await createOrbitRuntime({ servePages: true })
const seller = await runtime.sellerStore.get()
const recipient = seller?.address || process.env.STELLAR_RECIPIENT || ''
const price = seller?.price ?? process.env.PRICE_PER_CALL ?? '0.01'

const server = serve({ fetch: runtime.fetch, port, hostname })
console.log(`Trajan-Orbit seller listening at http://${hostname}:${port}`)
console.log(`Paid endpoint: http://${hostname}:${port}/api/premium (${price} testnet USDC per call)`)
console.log(`Active network: ${STELLAR_TESTNET_NETWORK}`)
void recipient
void TESTNET_USDC_SAC

server.on('error', (error) => {
  console.error('Seller server error:', error)
  process.exitCode = 1
})

const shutdown = () => {
  server.close(() => {
    runtime.close()
    process.exit(0)
  })
}
process.once('SIGTERM', shutdown)
process.once('SIGINT', shutdown)
