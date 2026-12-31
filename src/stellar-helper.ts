/**
 * Stellar Helper - blockchain logic with Stellar Wallets Kit.
 * Lazy wallet-kit imports keep this module SSR-safe.
 * Wallet module names retain legacy Freighter compatibility; Varial is the current wallet name.
 */

export class StellarHelper {
  private networkPassphrase: string
  private horizonUrl: string
  private networkEnum: string
  private publicKey: string | null = null
  private initialized = false

  constructor(network: 'testnet' | 'mainnet' = 'testnet') {
    this.horizonUrl = network === 'testnet' ? 'https://horizon-testnet.stellar.org' : 'https://horizon.stellar.org'
    this.networkPassphrase = network === 'testnet' ? 'Test SDF Network ; September 2015' : 'Public Global Stellar Network ; September 2015'
    this.networkEnum = network === 'testnet' ? 'TESTNET' : 'PUBLIC'
  }

  private async getServer() {
    const mod = await import('@stellar/stellar-sdk')
    const sdk: any = (mod as any).default ?? mod
    return new sdk.Horizon.Server(this.horizonUrl)
  }

  private async ensureInit(): Promise<void> {
    if (this.initialized) return

    const [
      { StellarWalletsKit, Networks },
      { FreighterModule, FREIGHTER_ID },
      { AlbedoModule },
      { xBullModule },
      { RabetModule },
      { LobstrModule },
      { HanaModule },
    ] = await Promise.all([
      import('@creit.tech/stellar-wallets-kit'),
      import('@creit.tech/stellar-wallets-kit/modules/freighter'),
      import('@creit.tech/stellar-wallets-kit/modules/albedo'),
      import('@creit.tech/stellar-wallets-kit/modules/xbull'),
      import('@creit.tech/stellar-wallets-kit/modules/rabet'),
      import('@creit.tech/stellar-wallets-kit/modules/lobstr'),
      import('@creit.tech/stellar-wallets-kit/modules/hana'),
    ])

    const network = this.networkEnum === 'TESTNET' ? Networks.TESTNET : Networks.PUBLIC
    StellarWalletsKit.init({
      network,
      selectedWalletId: FREIGHTER_ID,
      modules: [new FreighterModule(), new AlbedoModule(), new xBullModule(), new RabetModule(), new LobstrModule(), new HanaModule()],
    })
    this.initialized = true
  }

  async connectWallet(): Promise<string> {
    await this.ensureInit()
    const { StellarWalletsKit } = await import('@creit.tech/stellar-wallets-kit')
    try {
      const { address } = await StellarWalletsKit.authModal()
      if (!address) throw new Error('No address returned from wallet')
      this.publicKey = address
      return address
    } catch (error: any) {
      throw new Error(`Wallet connection failed: ${error.message}`)
    }
  }

  async addTrustline(code: string, issuer: string, expectedAddress?: string): Promise<{ hash: string; alreadyAdded: boolean; address: string }> {
    if (!this.publicKey || (expectedAddress && this.publicKey !== expectedAddress)) {
      if (!expectedAddress) throw new Error('Connect a Stellar wallet before adding a trustline.')
      await this.connectWallet()
    }
    if (!this.publicKey) throw new Error('Connect a Stellar wallet before adding a trustline.')
    if (expectedAddress && this.publicKey !== expectedAddress) {
      throw new Error(`Connected wallet ${this.publicKey.slice(0, 6)}…${this.publicKey.slice(-4)} does not match the seller address ${expectedAddress.slice(0, 6)}…${expectedAddress.slice(-4)}. Connect the matching seller wallet.`)
    }
    const mod = await import('@stellar/stellar-sdk')
    const sdk: any = (mod as any).default ?? mod
    const server = await this.getServer()
    const account = await server.loadAccount(this.publicKey)
    const existing = account.balances.find((balance: any) =>
      balance.asset_type !== 'native' &&
      balance.asset_code === code &&
      balance.asset_issuer === issuer,
    )
    if (existing) return { hash: '', alreadyAdded: true, address: this.publicKey }

    const asset = new sdk.Asset(code, issuer)
    const transaction = new sdk.TransactionBuilder(account, {
      fee: sdk.BASE_FEE,
      networkPassphrase: this.networkPassphrase,
    }).addOperation(sdk.Operation.changeTrust({ asset }))
      .setTimeout(180)
      .build()

    const signedXdr = await this.signTransaction(transaction.toXDR())
    const signed = sdk.TransactionBuilder.fromXDR(signedXdr, this.networkPassphrase)
    const result = await server.submitTransaction(signed)
    return { hash: result.hash, alreadyAdded: false, address: this.publicKey }
  }

  async getBalance(publicKey: string): Promise<{ xlm: string; assets: Array<{ code: string; issuer: string; balance: string }> }> {
    const server = await this.getServer()
    const account = await server.loadAccount(publicKey)
    const xlmBalance = account.balances.find((balance: any) => balance.asset_type === 'native')
    const assets = account.balances.filter((balance: any) => balance.asset_type !== 'native').map((balance: any) => ({ code: balance.asset_code, issuer: balance.asset_issuer, balance: balance.balance }))
    return { xlm: xlmBalance && 'balance' in xlmBalance ? xlmBalance.balance : '0', assets }
  }

  async signTransaction(txXdr: string): Promise<string> {
    await this.ensureInit()
    const { StellarWalletsKit } = await import('@creit.tech/stellar-wallets-kit')
    const { signedTxXdr } = await StellarWalletsKit.signTransaction(txXdr, { networkPassphrase: this.networkPassphrase })
    return signedTxXdr
  }

  async getRecentTransactions(publicKey: string, limit = 10): Promise<Array<{ id: string; type: string; amount?: string; asset?: string; from?: string; to?: string; createdAt: string; hash: string }>> {
    const server = await this.getServer()
    const payments = await server.payments().forAccount(publicKey).order('desc').limit(limit).call()
    return payments.records.map((payment: any) => ({ id: payment.id, type: payment.type, amount: payment.amount, asset: payment.asset_type === 'native' ? 'XLM' : payment.asset_code, from: payment.from, to: payment.to, createdAt: payment.created_at, hash: payment.transaction_hash }))
  }

  getExplorerLink(hash: string, type: 'tx' | 'account' = 'tx'): string {
    const network = this.networkPassphrase.includes('Test') ? 'testnet' : 'public'
    return `https://stellar.expert/explorer/${network}/${type}/${hash}`
  }

  formatAddress(address: string, startChars = 4, endChars = 4): string {
    if (address.length <= startChars + endChars) return address
    return `${address.slice(0, startChars)}...${address.slice(-endChars)}`
  }

  disconnect() {
    this.publicKey = null
    import('@creit.tech/stellar-wallets-kit').then(({ StellarWalletsKit }) => StellarWalletsKit.disconnect()).catch(() => {})
    return true
  }
}

export const stellar = new StellarHelper('testnet')
