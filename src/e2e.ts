import { spawn } from 'node:child_process'

const network = process.env.STELLAR_NETWORK ?? 'testnet'
if (network !== 'testnet') throw new Error('The automated end-to-end transaction is restricted to Stellar testnet.')

for (const name of ['STELLAR_RECIPIENT', 'STELLAR_SECRET', 'MPP_SECRET_KEY']) {
  if (!process.env[name]) throw new Error(`Set ${name} before running the testnet end-to-end verification.`)
}

const port = Number(process.env.PORT ?? 3001)
const server = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: process.cwd(),
  env: process.env,
  stdio: ['ignore', 'pipe', 'pipe'],
})

server.stdout?.on('data', (chunk) => process.stdout.write(chunk))
server.stderr?.on('data', (chunk) => process.stderr.write(chunk))

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
let ready = false
for (let attempt = 0; attempt < 30; attempt++) {
  try {
    const response = await fetch(`http://localhost:${port}/`)
    if (response.ok) {
      ready = true
      break
    }
  } catch {}
  await delay(250)
}
if (!ready) {
  server.kill('SIGTERM')
  throw new Error('Trajan-Orbit seller did not start.')
}

const buyer = spawn(process.execPath, ['--import', 'tsx', 'src/buyer.ts'], {
  cwd: process.cwd(),
  env: process.env,
  stdio: ['ignore', 'pipe', 'pipe'],
})

let buyerOutput = ''
buyer.stdout?.on('data', (chunk) => {
  const text = chunk.toString()
  buyerOutput += text
  process.stdout.write(text)
})
buyer.stderr?.on('data', (chunk) => process.stderr.write(chunk))

const exitCode = await new Promise<number>((resolve) => buyer.on('exit', (code) => resolve(code ?? 1)))
if (exitCode !== 0) {
  server.kill('SIGTERM')
  throw new Error('Buyer did not complete the paid request.')
}

await delay(500)
const receiptsResponse = await fetch(`http://localhost:${port}/orbit/api/receipts`)
const receipts = await receiptsResponse.json() as Array<{ tx_hash: string }>

console.log(`\nEnd-to-end status: ${buyerOutput.includes('Response status: 200') ? 'paid and delivered' : 'buyer output did not confirm HTTP 200'}`)
console.log(`Verified local receipts: ${receipts.length}`)
if (receipts[0]?.tx_hash) console.log(`Transaction reference: ${receipts[0].tx_hash}`)

server.kill('SIGTERM')
if (!buyerOutput.includes('Response status: 200') || receipts.length === 0) process.exitCode = 1
