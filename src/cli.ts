import { existsSync, writeFileSync, mkdirSync } from 'node:fs'
import { randomBytes } from 'node:crypto'

const args = process.argv.slice(2)
const readArg = (name: string) => {
  const index = args.indexOf(`--${name}`)
  return index >= 0 ? args[index + 1] : undefined
}

if (!args.includes('init')) {
  console.log('Usage: npm run init -- --recipient G... [--network testnet|mainnet] [--price 0.01]')
  process.exit(1)
}

const recipient = readArg('recipient')
const network = readArg('network') ?? 'testnet'
const price = readArg('price') ?? '0.01'

if (!recipient?.startsWith('G')) throw new Error('--recipient must be a Stellar public key (G...).')
if (!['testnet', 'mainnet'].includes(network)) throw new Error('--network must be testnet or mainnet.')
if (!/^\d+(\.\d{1,7})?$/.test(price) || Number(price) <= 0) throw new Error('--price must be a positive USDC amount.')

mkdirSync('.trajan-orbit', { recursive: true })
const mppSecret = existsSync('.env')
  ? null
  : randomBytes(32).toString('hex')

writeFileSync('trajan-orbit.config.json', JSON.stringify({
  network,
  recipient,
  currency: 'USDC',
  price,
  receiptDb: '.trajan-orbit/receipts.db',
}, null, 2) + '\n')

if (!existsSync('.env')) {
  writeFileSync('.env', `STELLAR_NETWORK=${network}\nSTELLAR_RECIPIENT=${recipient}\nSTELLAR_SECRET=\nMPP_SECRET_KEY=${mppSecret}\nPRICE_PER_CALL=${price}\nPORT=3001\nSELLER_URL=http://localhost:3001/api/premium\nRECEIPT_DB=.trajan-orbit/receipts.db\nGROQ_API_KEY=\nGROQ_MODEL=llama-3.3-70b-versatile\n`)
}

console.log('Created trajan-orbit.config.json')
console.log('.env is ready; set STELLAR_SECRET locally before running the buyer.')
console.log('Start the seller with: npm run dev')
console.log(`Open: http://localhost:3001/orbit (${network})`)
