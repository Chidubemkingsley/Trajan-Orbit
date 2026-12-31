import { spawn } from 'node:child_process'
import { TESTNET_USDC_ISSUER, TESTNET_USDC_SAC } from './testnet-constants.js'

const network = process.env.STELLAR_NETWORK ?? 'testnet'
if (network !== 'testnet') throw new Error('The automated end-to-end transaction is restricted to Stellar testnet.')

for (const name of ['STELLAR_RECIPIENT', 'STELLAR_SECRET', 'MPP_SECRET_KEY']) {
  if (!process.env[name]) throw new Error(`Set ${name} before running the testnet end-to-end verification.`)
}

const port = Number(process.env.PORT ?? 3001)
const baseUrl = `http://127.0.0.1:${port}`
const server = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: process.cwd(),
  env: process.env,
  stdio: ['ignore', 'pipe', 'pipe'],
})

server.stdout?.on('data', (chunk) => process.stdout.write(chunk))
server.stderr?.on('data', (chunk) => process.stderr.write(chunk))

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
let ready = false
for (let attempt = 0; attempt < 60; attempt++) {
  try {
    const response = await fetch(`${baseUrl}/`)
    if (response.ok) {
      ready = true
      break
    }
  } catch {}
  await delay(500)
}
if (!ready) {
  server.kill('SIGTERM')
  throw new Error('Trajan-Orbit seller did not start.')
}

try {
  const beforeResponse = await fetch(`${baseUrl}/orbit/api/receipts?all=1&limit=200`)
  const beforeReceipts = await beforeResponse.json() as Array<{ tx_hash: string }>
  const beforeHashes = new Set(beforeReceipts.map((receipt) => receipt.tx_hash))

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
  if (exitCode !== 0) throw new Error('Buyer did not complete the paid request.')

  let newReceipt: {
    tx_hash: string
    payer: string | null
    amount: string
    currency: string
    asset_issuer: string | null
    asset_contract: string | null
    recipient: string
    ledger: number | null
    fee_payer: string | null
  } | undefined
  for (let attempt = 0; attempt < 30; attempt++) {
    const receiptsResponse = await fetch(`${baseUrl}/orbit/api/receipts?limit=50`)
    const receipts = await receiptsResponse.json() as Array<{
      tx_hash: string
      payer: string | null
      amount: string
      currency: string
      asset_issuer: string | null
      asset_contract: string | null
      recipient: string
      ledger: number | null
      fee_payer: string | null
    }>
    newReceipt = receipts.find((receipt) => !beforeHashes.has(receipt.tx_hash))
    if (newReceipt) break
    await delay(500)
  }

  let verified = false
  if (newReceipt?.tx_hash) {
    const verifyResponse = await fetch(`${baseUrl}/orbit/api/verify/${newReceipt.tx_hash}`)
    const verification = await verifyResponse.json() as { verified?: boolean; status?: string; reason?: string; ledger?: number }
    verified = Boolean(verification.verified)
    console.log(`Receipt verification: ${verification.status ?? 'unknown'} · verified=${verified}${verification.reason ? ` · ${verification.reason}` : ''}`)
    if (!verified) console.error('Receipt did not pass on-chain recipient/amount/asset verification.')
  }

  const receiptReady = Boolean(
    newReceipt &&
    newReceipt.currency === 'USDC' &&
    newReceipt.asset_issuer === TESTNET_USDC_ISSUER &&
    newReceipt.asset_contract === TESTNET_USDC_SAC &&
    newReceipt.payer &&
    newReceipt.ledger !== null &&
    newReceipt.fee_payer,
  )

  console.log(`\nEnd-to-end status: ${buyerOutput.includes('Response status: 200') ? 'paid and delivered' : 'buyer output did not confirm HTTP 200'}`)
  console.log(`New local receipt: ${newReceipt?.tx_hash ?? 'none'}`)
  if (newReceipt) {
    console.log(`Receipt metadata: payer=${newReceipt.payer ?? 'missing'} ledger=${newReceipt.ledger ?? 'missing'} feePayer=${newReceipt.fee_payer ?? 'missing'} amount=${newReceipt.amount} ${newReceipt.currency}`)
  }
  if (!buyerOutput.includes('Response status: 200') || !newReceipt || !verified || !receiptReady) process.exitCode = 1
} finally {
  server.kill('SIGTERM')
}
