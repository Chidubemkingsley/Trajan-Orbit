import { Keypair } from '@stellar/stellar-sdk'

const args = process.argv.slice(2)
const pairCount = args.includes('--both') || args.length === 0 ? 2 : 1

const createAndFund = async (label: 'buyer' | 'seller') => {
  const keypair = Keypair.random()
  const publicKey = keypair.publicKey()
  const secretKey = keypair.secret()

  const response = await fetch(`https://friendbot.stellar.org?addr=${publicKey}`)
  if (!response.ok) {
    const text = await response.text()
    throw new Error(`Friendbot could not fund ${label}: ${response.status} ${text}`)
  }

  console.log(`\n${label.toUpperCase()} TESTNET ACCOUNT`)
  console.log(`STELLAR_${label.toUpperCase()}_PUBLIC=${publicKey}`)
  console.log(`STELLAR_${label === 'seller' ? 'RECIPIENT' : 'SECRET'}=${label === 'seller' ? publicKey : secretKey}`)
  console.log(`STELLAR_${label.toUpperCase()}_SECRET=${secretKey}`)
}

if (pairCount === 2) {
  await createAndFund('buyer')
  await createAndFund('seller')
} else {
  await createAndFund(args.includes('--seller') ? 'seller' : 'buyer')
}

console.log('\nNext:')
console.log('1. Open https://lab.stellar.org/account/fund to confirm testnet XLM.')
console.log('2. Create a USDC trustline for the seller account in Stellar Lab.')
console.log('3. Get testnet USDC at https://faucet.circle.com by selecting Stellar Testnet.')
console.log('4. Put the buyer S... secret in STELLAR_SECRET and the seller G... public key in STELLAR_RECIPIENT in .env.')
