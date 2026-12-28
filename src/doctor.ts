import { Horizon, Keypair } from '@stellar/stellar-sdk'

const network = process.env.STELLAR_NETWORK ?? 'testnet'
const serverUrl = network === 'mainnet'
  ? 'https://horizon.stellar.org'
  : 'https://horizon-testnet.stellar.org'
const server = new Horizon.Server(serverUrl)

const recipient = process.env.STELLAR_RECIPIENT
const secret = process.env.STELLAR_SECRET

let failed = false

const check = (condition: boolean, passText: string, failText: string) => {
  if (condition) console.log(`PASS  ${passText}`)
  else {
    failed = true
    console.log(`FAIL  ${failText}`)
  }
}

check(Boolean(recipient?.startsWith('G')), 'seller public key is configured', 'STELLAR_RECIPIENT must be a G... public key')
check(Boolean(secret?.startsWith('S')), 'buyer secret key is configured', 'STELLAR_SECRET must be an S... secret key')
check(network === 'testnet' || network === 'mainnet', 'network is testnet or mainnet', 'STELLAR_NETWORK must be testnet or mainnet')

if (recipient?.startsWith('G')) {
  try {
    await server.loadAccount(recipient)
    const account = await server.loadAccount(recipient)
    const xlm = account.balances.find((balance) => balance.asset_type === 'native')
    const usdc = account.balances.find((balance) => 'asset_code' in balance && balance.asset_code === 'USDC')
    check(Boolean(xlm), 'seller account has XLM', 'seller account has no XLM balance')
    check(Boolean(usdc), 'seller account has a USDC trustline', 'seller account has no USDC trustline')
  } catch (error) {
    check(false, '', `seller account could not be loaded: ${(error as Error).message}`)
  }
}

if (secret?.startsWith('S')) {
  try {
    const buyer = Keypair.fromSecret(secret)
    const account = await server.loadAccount(buyer.publicKey())
    const xlm = account.balances.find((balance) => balance.asset_type === 'native')
    const usdc = account.balances.find((balance) => 'asset_code' in balance && balance.asset_code === 'USDC')
    check(Boolean(xlm), 'buyer account has XLM', 'buyer account has no XLM balance')
    check(Boolean(usdc), 'buyer account has a USDC trustline', 'buyer account has no USDC trustline')
    check(Boolean(usdc && 'balance' in usdc && Number(usdc.balance) >= 0.01), 'buyer account has at least 0.01 USDC', 'buyer account needs at least 0.01 testnet USDC')
  } catch (error) {
    check(false, '', `buyer account could not be loaded: ${(error as Error).message}`)
  }
}

if (failed) process.exitCode = 1
else console.log('\nAccount checks passed. Run npm run test:e2e for the real payment transaction.')
