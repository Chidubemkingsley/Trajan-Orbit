import { existsSync } from 'node:fs'
import { Horizon, Keypair } from '@stellar/stellar-sdk'
import { parsePositiveUsdc } from './amounts.js'
import { createSellerStore } from './seller.js'
import { checkTestnetUsdcAccount } from './stellar-tx.js'
import { TESTNET_HORIZON_URL } from './testnet-constants.js'

const network = process.env.STELLAR_NETWORK ?? 'testnet'
const horizon = new Horizon.Server(TESTNET_HORIZON_URL)
const dbPath = process.env.RECEIPT_DB
const remoteDb = Boolean(process.env.TURSO_DATABASE_URL?.trim())
  || Boolean(dbPath?.trim() && /^(libsql|https?):/i.test(dbPath.trim()))
const localDbPath = dbPath?.trim() || '.trajan-orbit/receipts.db'
const sellerStore = remoteDb || existsSync(localDbPath) ? await createSellerStore(dbPath) : null
const seller = sellerStore ? await sellerStore.get() : undefined
sellerStore?.close()
const recipient = seller?.address ?? process.env.STELLAR_RECIPIENT
const price = seller?.price ?? process.env.PRICE_PER_CALL ?? '0.01'
const secret = process.env.STELLAR_SECRET

let failed = false

const check = (condition: boolean, passText: string, failText: string) => {
  if (condition) console.log(`PASS  ${passText}`)
  else {
    failed = true
    console.log(`FAIL  ${failText}`)
  }
}

check(network === 'testnet', 'network is Stellar Testnet', 'Trajan-Orbit supports Stellar Testnet only')
check(Boolean(recipient), 'seller recipient is configured', 'Configure a seller in /setup or set STELLAR_RECIPIENT')
check(Boolean(secret?.startsWith('S')), 'buyer secret key is configured', 'STELLAR_SECRET must be an S... secret key')
const mppSecret = process.env.MPP_SECRET_KEY
check(
  Boolean(mppSecret && mppSecret.length >= 32 && mppSecret !== 'replace_with_a_long_random_secret'),
  'MPP_SECRET_KEY is configured',
  'Set MPP_SECRET_KEY to a random secret at least 32 characters long',
)
let priceStroops = 0n
try {
  priceStroops = parsePositiveUsdc(price)
} catch {
  check(false, '', `price "${price}" must be a positive USDC amount with up to 7 decimals`)
}

if (recipient && (recipient.startsWith('G') || recipient.startsWith('C'))) {
  try {
    const account = await checkTestnetUsdcAccount(recipient, 'seller')
    if (account.kind === 'contract') {
      check(true, `seller passkey smart account ${recipient} is deployed on Stellar Testnet`, '')
      check(
        account.balanceStroops !== undefined,
        `seller smart account USDC balance: ${account.balance ?? 'unavailable'}`,
        'seller smart account USDC balance could not be read',
      )
    } else {
      const loaded = await horizon.loadAccount(recipient)
      const xlm = loaded.balances.find((balance) => balance.asset_type === 'native')
      check(Boolean(xlm), 'seller account has XLM', 'seller account has no XLM balance')
      check(true, `seller account has a USDC trustline (balance ${account.balance ?? '0'})`, '')
    }
    console.log(`INFO  seller recipient: ${recipient}${seller ? ` (${seller.account_type})` : ''}`)
  } catch (error) {
    check(false, '', `seller account check failed: ${(error as Error).message}`)
  }
} else if (recipient) {
  check(false, '', 'seller recipient must be a valid Stellar G-address or C-address')
}

if (secret?.startsWith('S')) {
  try {
    const buyer = Keypair.fromSecret(secret)
    const account = await checkTestnetUsdcAccount(buyer.publicKey(), 'buyer')
    const loaded = await horizon.loadAccount(buyer.publicKey())
    const xlm = loaded.balances.find((balance) => balance.asset_type === 'native')
    check(Boolean(xlm), 'buyer account has XLM', 'buyer account has no XLM balance')
    check(true, `buyer account has a USDC trustline (balance ${account.balance ?? '0'})`, '')
    check(
      account.balanceStroops !== undefined && account.balanceStroops >= priceStroops,
      `buyer account has at least ${price} testnet USDC`,
      `buyer account needs at least ${price} testnet USDC`,
    )
  } catch (error) {
    check(false, '', `buyer account check failed: ${(error as Error).message}`)
  }
}

if (seller?.account_type === 'passkey') {
  const relayerConfigured = Boolean(process.env.PRIVATE_RELAYER_BASE_URL && process.env.PRIVATE_RELAYER_API_KEY)
  console.log(`INFO  passkey relayer configured: ${relayerConfigured ? 'yes' : 'no (needed for passkey cash-out)'}`)
}

if (failed) process.exitCode = 1
else console.log('\nAccount checks passed. Run npm run test:e2e for the real payment transaction.')
