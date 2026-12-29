import { stellar } from './stellar-helper.js'
import { IndexedDBStorage, SmartAccountKit } from 'smart-account-kit'
import {
  Asset,
  Horizon,
  Memo,
  Networks,
  Operation,
  StrKey,
  TransactionBuilder,
} from '@stellar/stellar-sdk'

const PASSKEY_USDC_SAC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA'
const PASSKEY_ACCOUNT_WASM_HASH = 'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1'
const PASSKEY_WEBAUTHN_VERIFIER = 'CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F'
const passkeyKit = new SmartAccountKit({
  rpcUrl: 'https://soroban-testnet.stellar.org',
  networkPassphrase: Networks.TESTNET,
  accountWasmHash: PASSKEY_ACCOUNT_WASM_HASH,
  webauthnVerifierAddress: PASSKEY_WEBAUTHN_VERIFIER,
  relayerUrl: '/api/passkey/send',
  storage: new IndexedDBStorage(),
  rpName: 'Trajan-Orbit',
  timeoutInSeconds: 30,
})

const TESTNET_HORIZON = 'https://horizon-testnet.stellar.org'
const USDC_TESTNET_ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'
const USDC_TESTNET = new Asset('USDC', USDC_TESTNET_ISSUER)
const horizon = new Horizon.Server(TESTNET_HORIZON)

type Meta = { network: string; recipient: string; currency: string; price: string; accountType: 'stellar_wallet' | 'passkey'; credentialId: string | null; explorerBase: string }
type Receipt = { tx_hash: string; amount: string; currency: string; route: string; payer: string | null; recipient: string; created_at: string }
const TESTNET_RPC = 'https://soroban-testnet.stellar.org'
const $ = (id: string) => document.getElementById(id)!
const short = (value: string | null | undefined) => value ? `${value.slice(0, 6)}…${value.slice(-4)}` : '—'
const esc = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!)
const when = (value: string) => new Date(value).toLocaleString()
const api = async <T>(path: string): Promise<T> => {
  const response = await fetch(`/orbit/api${path}`)
  const body = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(body.error || response.statusText)
  return body as T
}

let meta: Meta
let connectedAddress = ''
let latestReceipts: Receipt[] = []
const seenReceipts = new Set<string>()

function show(tab: string) {
  if (!['setup', 'paid', 'cashout', 'verify'].includes(tab)) tab = 'setup'
  document.querySelectorAll<HTMLButtonElement>('nav button[data-tab]').forEach((button) => {
    button.setAttribute('aria-selected', String(button.dataset.tab === tab))
  })
  for (const step of ['setup', 'paid', 'cashout', 'verify']) {
    const section = document.getElementById(`tab-${step}`)
    if (section) section.classList.toggle('hidden', step !== tab)
  }
  try { history.replaceState(null, '', `#${tab}`) } catch {}
}

async function verifyReceipt(hash: string, statusNode: HTMLElement) {
  statusNode.textContent = 'Checking Stellar Testnet RPC…'
  try {
    const result = await api<{ status: string; verified: boolean }>(`/verify/${encodeURIComponent(hash)}`)
    statusNode.textContent = result.verified ? `Verified · ${result.status}` : `Not finalized · ${result.status}`
  } catch (error) {
    statusNode.textContent = (error as Error).message
  }
}

function renderVerifyRows(receipts: Receipt[]) {
  const body = $('verifyRows')
  if (!receipts.length) {
    body.innerHTML = '<tr><td colspan="4" class="empty">No receipts to verify yet.</td></tr>'
    return
  }
  body.innerHTML = receipts.map((receipt, index) => `<tr>
    <td class="mono"><a href="${esc(meta.explorerBase + receipt.tx_hash)}" target="_blank" rel="noreferrer">${esc(short(receipt.tx_hash))}</a></td>
    <td>${esc(receipt.amount)} ${esc(receipt.currency)}</td>
    <td id="verify-status-${index}">Not checked</td>
    <td><button class="btn" type="button" data-verify="${index}">Verify</button></td>
  </tr>`).join('')
  body.querySelectorAll<HTMLButtonElement>('[data-verify]').forEach((button) => {
    button.addEventListener('click', () => {
      const index = Number(button.dataset.verify)
      const status = $(`verify-status-${index}`)
      button.disabled = true
      void verifyReceipt(receipts[index]!.tx_hash, status).finally(() => { button.disabled = false })
    })
  })
}

async function loadConsole() {
  try {
    meta = await api<Meta>('/meta')
    const addressLink = $('recipient') as HTMLAnchorElement
    addressLink.textContent = short(meta.recipient)
    addressLink.href = meta.explorerBase.replace(/tx\/$/, 'account/') + meta.recipient
    addressLink.title = meta.recipient
    $('network').textContent = 'Stellar Testnet'
    $('networkSub').textContent = 'Stellar Testnet'
    $('addressVal').textContent = short(meta.recipient)
    $('metaRecipient').textContent = meta.recipient
    $('metaNetwork').textContent = meta.network
    $('metaPrice').textContent = `${meta.price} USDC`
    $('priceVal').textContent = `${meta.price} USDC`
    $('cashoutSellerAddress').textContent = meta.recipient
    if (meta.accountType === 'passkey') {
      $('connectWallet').textContent = 'Connect passkey seller'
      $('addTrustline').textContent = 'Passkey USDC balance'
      ;($('cashoutDestination') as HTMLInputElement).placeholder = 'G... or C...'
      ;($('cashoutResult') as HTMLElement).textContent = 'Passkey smart-account cash-out: approve with Touch ID or Face ID.'
    }

    const [stats, receipts] = await Promise.all([
      api<{ calls_today: number; calls: number; payers: number }>('/stats'),
      api<Receipt[]>('/receipts?limit=50'),
    ])
    latestReceipts = receipts
    $('callsToday').textContent = String(stats.calls_today)
    $('callsTotal').textContent = `${stats.calls} all time`
    $('payers').textContent = String(stats.payers)
    if (stats.calls > 0) {
      $('s-first').classList.add('done')
      $('firstMark').textContent = '✓'
      $('firstDesc').textContent = 'Payment received and recorded. Continue to Step 4 to verify its transaction.'
      $('firstVal').textContent = `${receipts[0]?.amount ?? ''} USDC`
    } else {
      $('firstMark').textContent = '…'
      $('firstDesc').textContent = 'Waiting for an agent to call a paid route…'
      $('firstVal').textContent = 'waiting'
    }
    const existingKey = $('rows').dataset.receipts ?? ''
    const receiptKey = receipts.map((receipt) => receipt.tx_hash).join('|')
    const newlySeen = receipts.filter((receipt) => !seenReceipts.has(receipt.tx_hash))
    $('rows').dataset.receipts = receiptKey
    $('rows').innerHTML = receipts.length ? receipts.map((receipt) => {
      const isNew = existingKey !== '' && newlySeen.some((row) => row.tx_hash === receipt.tx_hash)
      return `<tr class="row${isNew ? ' new' : ''}" data-hash="${esc(receipt.tx_hash)}">
      <td>${esc(when(receipt.created_at))}</td><td class="mono">${esc(receipt.route)}</td>
      <td class="mono">${esc(short(receipt.payer))}</td><td class="num mono">${esc(receipt.amount)} USDC</td></tr>`
    }).join('') : '<tr><td colspan="4" class="empty">No payments yet. Use the embedded live demo or run npm run buyer.</td></tr>'
    receipts.forEach((receipt) => seenReceipts.add(receipt.tx_hash))
    if (newlySeen.length) {
      const latest = newlySeen[0]!
      $('agentActivity').innerHTML = `<span class="pulse"></span><span><strong>Agent paid ${esc(latest.amount)} USDC</strong> · ${esc(short(latest.payer))} → /api/premium · verified</span>`
    } else if (receipts[0]) {
      const latest = receipts[0]
      $('agentActivity').innerHTML = `<span class="pulse"></span><span>Latest agent activity: <strong>${esc(latest.amount)} USDC</strong> paid to the seller</span>`
    }
    $('rows').querySelectorAll<HTMLTableRowElement>('tr[data-hash]').forEach((row) => {
      row.addEventListener('click', () => void openReceipt(row.dataset.hash!))
    })
    renderVerifyRows(receipts)
  } catch (error) {
    console.error('Unable to load Orbit console:', error)
  }
}

async function openReceipt(hash: string) {
  const receipt = await api<Receipt & { ledger: number | null }>(`/receipts/${encodeURIComponent(hash)}`)
  $('receiptBody').innerHTML = [
    ['Called', receipt.route], ['Paid', `${receipt.amount} ${receipt.currency}`], ['By', receipt.payer ?? '—'],
    ['To', receipt.recipient], ['Transaction', receipt.tx_hash], ['Ledger', receipt.ledger ?? 'pending'], ['Time', when(receipt.created_at)],
  ].map(([label, value]) => `<dt>${esc(label)}</dt><dd>${esc(value)}</dd>`).join('')
  ;($('receiptExplorer') as HTMLAnchorElement).href = meta.explorerBase + receipt.tx_hash
  ;($('receipt') as HTMLDialogElement).showModal()
}

function amountToStroops(value: string): bigint {
  if (!/^(0|[1-9]\d*)(\.\d{1,7})?$/.test(value) || Number(value) <= 0) {
    throw new Error('Enter a positive USDC amount with up to 7 decimal places.')
  }
  const [whole, fraction = ''] = value.split('.')
  return BigInt(whole!) * 10_000_000n + BigInt(fraction.padEnd(7, '0') || '0')
}

async function connectSellerWallet() {
  let address: string
  if (meta.accountType === 'passkey') {
    const result = await passkeyKit.connectWallet({ prompt: true, contractId: meta.recipient, credentialId: meta.credentialId || undefined })
    if (!result?.contractId) throw new Error('No passkey seller wallet was found.')
    address = result.contractId
  } else {
    address = await stellar.connectWallet()
  }
  if (address !== meta.recipient) throw new Error('Connected wallet must match the seller receiving address.')
  connectedAddress = address
  $('walletAddress').textContent = short(connectedAddress)
  return connectedAddress
}

async function addUsdcTrustline() {
  const result = $('cashoutResult')
  const button = $('addTrustline') as HTMLButtonElement
  button.disabled = true
  result.textContent = 'Checking Stellar Testnet USDC trustline…'
  try {
    if (meta.accountType === 'passkey') {
      await connectSellerWallet()
      result.textContent = 'Passkey sellers hold USDC as an SAC contract balance; no classic G-address trustline is needed.'
      return
    }
    const sellerAddress = connectedAddress || await connectSellerWallet()

    let account
    try {
      account = await horizon.loadAccount(sellerAddress)
    } catch {
      throw new Error('Seller account does not exist on Stellar Testnet. Fund it with testnet XLM first.')
    }
    const existing = account.balances.find((balance: any) =>
      balance.asset_type === 'credit_alphanum4' &&
      balance.asset_code === 'USDC' &&
      balance.asset_issuer === USDC_TESTNET_ISSUER,
    )
    if (existing) {
      result.textContent = 'USDC trustline already exists for this seller wallet.'
      return
    }

    const transaction = new TransactionBuilder(account, {
      fee: '100',
      networkPassphrase: Networks.TESTNET,
    }).addOperation(Operation.changeTrust({
      asset: USDC_TESTNET,
    })).setTimeout(30).build()

    result.textContent = 'Approve the USDC trustline in your Stellar wallet…'
    const signedXdr = await stellar.signTransaction(transaction.toXDR())
    const signedTransaction = TransactionBuilder.fromXDR(signedXdr, Networks.TESTNET)
    const submitted = await horizon.submitTransaction(signedTransaction)
    result.innerHTML = `USDC trustline added · <a href="https://stellar.expert/explorer/testnet/tx/${encodeURIComponent(submitted.hash)}" target="_blank" rel="noreferrer">View transaction</a>`
  } catch (error) {
    result.textContent = (error as Error).message || 'Could not add the USDC trustline.'
  } finally {
    button.disabled = false
  }
}

async function cashOut(event: SubmitEvent) {
  event.preventDefault()
  const result = $('cashoutResult')
  const send = $('sendCashout') as HTMLButtonElement
  const destination = ($('cashoutDestination') as HTMLInputElement).value.trim()
  const amount = ($('cashoutAmount') as HTMLInputElement).value.trim()
  const memo = ($('cashoutMemo') as HTMLInputElement).value.trim()
  const validDestination = meta.accountType === 'passkey'
    ? (StrKey.isValidEd25519PublicKey(destination) || StrKey.isValidContract(destination))
    : StrKey.isValidEd25519PublicKey(destination)
  if (!validDestination) { result.textContent = meta.accountType === 'passkey' ? 'Enter a valid Stellar G-address or C-address as the destination.' : 'Enter a valid Stellar G-address as the destination.'; return }
  if (!/^(0|[1-9]\d*)(\.\d{1,7})?$/.test(amount) || Number(amount) <= 0) { result.textContent = 'Enter a positive USDC amount with up to 7 decimal places.'; return }
  if (memo && new TextEncoder().encode(memo).length > 28) { result.textContent = 'Stellar text memos are limited to 28 bytes.'; return }
  if (meta.accountType === 'passkey' && memo) { result.textContent = 'Passkey smart-account cash-out does not attach Stellar transaction memos yet.'; return }

  send.disabled = true
  result.textContent = 'Connect your seller wallet and approve the transfer…'
  try {
    if (meta.accountType === 'passkey') {
      await connectSellerWallet()
      result.textContent = 'Approve the USDC transfer with your passkey…'
      const transfer = await passkeyKit.transfer(PASSKEY_USDC_SAC, destination, Number(amount), {
        credentialId: meta.credentialId || undefined,
      })
      if (!transfer.success) throw new Error(transfer.error.message || 'Passkey USDC transfer failed.')
      result.innerHTML = `Cash-out confirmed · ${esc(amount)} USDC · <a href="https://stellar.expert/explorer/testnet/tx/${encodeURIComponent(transfer.hash)}" target="_blank" rel="noreferrer">View transaction</a>`
      ;($('cashoutForm') as HTMLFormElement).reset()
      return
    }
    const sellerAddress = connectedAddress || await connectSellerWallet()

    let sellerAccount
    try {
      sellerAccount = await horizon.loadAccount(sellerAddress)
    } catch {
      throw new Error('Seller account was not found on Stellar Testnet. Fund it with testnet XLM first.')
    }

    const sellerUsdc = sellerAccount.balances.find((balance: any) =>
      balance.asset_type === 'credit_alphanum4' &&
      balance.asset_code === 'USDC' &&
      balance.asset_issuer === USDC_TESTNET_ISSUER,
    ) as { balance: string } | undefined
    if (!sellerUsdc) throw new Error('Seller wallet has no USDC trustline for GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5.')
    if (Number(sellerUsdc.balance) < Number(amount)) throw new Error(`Seller wallet has only ${sellerUsdc.balance} testnet USDC.`)

    let destinationAccount
    try {
      destinationAccount = await horizon.loadAccount(destination)
    } catch {
      throw new Error('Destination account does not exist on Stellar Testnet. Fund it with testnet XLM before sending USDC.')
    }
    const destinationUsdc = destinationAccount.balances.find((balance: any) =>
      balance.asset_type === 'credit_alphanum4' &&
      balance.asset_code === 'USDC' &&
      balance.asset_issuer === USDC_TESTNET_ISSUER,
    )
    if (!destinationUsdc) throw new Error('Destination wallet has no USDC trustline. The destination must add USDC trustline: USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5.')

    const builder = new TransactionBuilder(sellerAccount, {
      fee: '100',
      networkPassphrase: Networks.TESTNET,
    }).addOperation(Operation.payment({
      destination,
      asset: USDC_TESTNET,
      amount,
    }))
    if (memo) builder.addMemo(Memo.text(memo))
    const transaction = builder.setTimeout(30).build()

    result.textContent = 'Review the Stellar Testnet USDC transfer in your wallet…'
    const signedXdr = await stellar.signTransaction(transaction.toXDR())
    const signedTransaction = TransactionBuilder.fromXDR(signedXdr, Networks.TESTNET)
    const submitted = await horizon.submitTransaction(signedTransaction)
    result.innerHTML = `Cash-out confirmed · ${esc(amount)} USDC · <a href="https://stellar.expert/explorer/testnet/tx/${encodeURIComponent(submitted.hash)}" target="_blank" rel="noreferrer">View transaction</a>`
    ;($('cashoutForm') as HTMLFormElement).reset()
  } catch (error) {
    result.textContent = (error as Error).message || 'Cash-out failed.'
  } finally { send.disabled = false }
}

const navButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('nav button[data-tab]'))
navButtons.forEach((button) => {
  button.addEventListener('click', (event) => {
    event.preventDefault()
    show(button.dataset.tab || 'setup')
  })
})
document.addEventListener('click', (event) => {
  const target = event.target as HTMLElement
  const button = target.closest<HTMLButtonElement>('nav button[data-tab]')
  if (!button) return
  event.preventDefault()
  show(button.dataset.tab || 'setup')
})
const tabHash = location.hash.slice(1)
show(['setup', 'paid', 'cashout', 'verify'].includes(tabHash) ? tabHash : 'setup')
$('closeReceipt').addEventListener('click', () => ($('receipt') as HTMLDialogElement).close())
$('refresh').addEventListener('click', () => void loadConsole())
$('connectWallet').addEventListener('click', async () => {
  try { await connectSellerWallet(); $('cashoutResult').textContent = 'Seller wallet connected on Stellar Testnet.' }
  catch (error) { $('cashoutResult').textContent = (error as Error).message }
})
$('addTrustline').addEventListener('click', () => void addUsdcTrustline())
$('cashoutForm').addEventListener('submit', (event) => void cashOut(event as SubmitEvent))
void loadConsole()
window.setInterval(() => void loadConsole(), 5000)