import { stellar } from './stellar-helper.js'
import { adminFetch, getAdminToken, setAdminToken, syncAdminToken } from './admin-token.js'
import { IndexedDBStorage, SmartAccountKit } from 'smart-account-kit'

const ACCOUNT_WASM_HASH = 'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1'
const WEBAUTHN_VERIFIER_ADDRESS = 'CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F'
const NATIVE_TOKEN_CONTRACT = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC'
const TESTNET_USDC_ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5'
const passkeyKit = new SmartAccountKit({
  rpcUrl: 'https://soroban-testnet.stellar.org',
  networkPassphrase: 'Test SDF Network ; September 2015',
  accountWasmHash: ACCOUNT_WASM_HASH,
  webauthnVerifierAddress: WEBAUTHN_VERIFIER_ADDRESS,
  relayerUrl: '/api/passkey/send',
  storage: new IndexedDBStorage(),
  rpName: 'Trajan-Orbit',
  timeoutInSeconds: 30,
})

const $ = (id: string) => document.getElementById(id)!
const setMessage = (text: string) => { const node = $('setupMessage'); node.textContent = text; node.classList.remove('hidden') }
syncAdminToken()

let passkeyRelayerConfigured: boolean | null = null
let adminTokenRequired = false
let currentApiKey = ''

async function connectWallet() {
  const button = $('sellerWallet') as HTMLButtonElement
  button.disabled = true
  try {
    const address = await stellar.connectWallet()
    const input = $('sellerAddress') as HTMLInputElement
    input.value = address
    input.readOnly = true
    ;(document.getElementById('accountType') as HTMLInputElement).value = 'stellar_wallet'
    ;(document.getElementById('credentialId') as HTMLInputElement).value = ''
    button.textContent = 'Wallet connected'
    setMessage(`Connected ${address.slice(0, 6)}…${address.slice(-4)} as the seller receiving address.`)
  } catch (error) { setMessage((error as Error).message || 'Could not connect a Stellar wallet.') }
  finally { button.disabled = false }
}

async function boot() {
  try {
    const [status, meta] = await Promise.all([
      fetch('/api/setup/status').then(r => r.json()),
      fetch('/orbit/api/meta').then(r => r.json()),
    ])
    if (typeof status.passkeyRelayerConfigured === 'boolean') {
      passkeyRelayerConfigured = status.passkeyRelayerConfigured
    }
    if (status.adminTokenRequired) {
      adminTokenRequired = true
      $('adminTokenField').classList.remove('hidden')
      const field = $('adminToken') as HTMLInputElement
      const statusHint = $('adminTokenStatus')
      const stored = getAdminToken()
      if (stored) statusHint.textContent = 'A saved admin token is present in this browser (hidden). Type a new token to replace it or clear it.'
      field.addEventListener('input', () => {
        setAdminToken(field.value)
        statusHint.textContent = field.value.trim()
          ? 'Admin token updated in this browser.'
          : 'Saved admin token cleared from this browser.'
      })
      $('clearAdminToken').addEventListener('click', () => {
        setAdminToken('')
        field.value = ''
        statusHint.textContent = 'Saved admin token cleared from this browser.'
        setMessage('Saved admin token cleared. Enter the current ORBIT_ADMIN_TOKEN above to use protected actions.')
      })
    }
    if (status.configured) {
      ;($('sellerName') as HTMLInputElement).value = status.name
      ;($('sellerPrice') as HTMLInputElement).value = status.price
      ;($('sellerAddress') as HTMLInputElement).value = status.address
      ;(document.getElementById('accountType') as HTMLInputElement).value = status.accountType || 'stellar_wallet'
      // The setup status endpoint never exposes credential IDs. Existing passkey
      // sellers keep their stored credential server-side unless a new passkey is
      // created or connected in this browser session.
      ;(document.getElementById('credentialId') as HTMLInputElement).value = ''
      ;($('createSeller') as HTMLButtonElement).textContent = 'Save seller details'
      $('sellerCreated').classList.remove('hidden')
      $('sellerApiKey').textContent = `Key prefix ${status.apiKeyPrefix} — hidden. Rotate to issue a new key.`
      ;($('copySellerKey') as HTMLButtonElement).disabled = true
      if (!status.ready && status.readinessError) setMessage(status.readinessError)
      else if (status.accountType === 'passkey' && status.passkeyRelayerConfigured === false) {
        setMessage('Passkey seller is deployed, but PRIVATE_RELAYER_BASE_URL and PRIVATE_RELAYER_API_KEY are required for passkey cash-out transfers.')
      }
    } else { ;($('sellerAddress') as HTMLInputElement).value = meta.recipient || '' }
  } catch {}

  $('sellerWallet').addEventListener('click', () => void connectWallet())
  $('createPasskeySeller').addEventListener('click', async () => {
    const button = $('createPasskeySeller') as HTMLButtonElement
    button.disabled = true
    try {
      if (passkeyRelayerConfigured === false) {
        throw new Error('Passkey seller creation needs PRIVATE_RELAYER_BASE_URL and PRIVATE_RELAYER_API_KEY in .env. Add Testnet relayer credentials and restart the server.')
      }
      const name = (($('sellerName') as HTMLInputElement).value.trim() || 'Trajan-Orbit Seller')
      const result = await passkeyKit.createWallet('Trajan-Orbit', name, {
        autoSubmit: true,
        autoFund: true,
        nativeTokenContract: NATIVE_TOKEN_CONTRACT,
      })
      if (!result.contractId) throw new Error('Passkey smart account was created but no contract address was returned.')
      if (result.submitResult && !result.submitResult.success) {
        throw new Error(result.submitResult.error?.message || 'Passkey smart account deployment failed.')
      }
      ;($('sellerAddress') as HTMLInputElement).value = result.contractId
      ;($('sellerAddress') as HTMLInputElement).readOnly = true
      ;(document.getElementById('accountType') as HTMLInputElement).value = 'passkey'
      ;(document.getElementById('credentialId') as HTMLInputElement).value = result.credentialId
      if (result.fundResult && !result.fundResult.success) {
        setMessage(`Passkey seller created at ${result.contractId}, but testnet XLM funding failed: ${result.fundResult.error?.message || 'unknown error'}. Fund it before cash-out; save the seller profile to activate receiving.`)
      } else {
        setMessage(`Passkey seller created: ${result.contractId}. Save the seller profile to activate it.`)
      }
    } catch (error) { setMessage((error as Error).message || 'Could not create the passkey seller.') }
    finally { button.disabled = false }
  })

  $('connectPasskeySeller').addEventListener('click', async () => {
    const button = $('connectPasskeySeller') as HTMLButtonElement
    button.disabled = true
    try {
      ;(document.getElementById('credentialId') as HTMLInputElement).value = ''
      const result = await passkeyKit.connectWallet({ prompt: true, fresh: true })
      if (!result?.contractId) throw new Error('No passkey smart seller account was found.')
      ;($('sellerAddress') as HTMLInputElement).value = result.contractId
      ;($('sellerAddress') as HTMLInputElement).readOnly = true
      ;(document.getElementById('accountType') as HTMLInputElement).value = 'passkey'
      ;(document.getElementById('credentialId') as HTMLInputElement).value = result.credentialId || passkeyKit.credentialId || ''
      setMessage(`Connected passkey seller: ${result.contractId}. Save the seller profile to activate it.`)
    } catch (error) { setMessage((error as Error).message || 'Could not connect the passkey seller.') }
    finally { button.disabled = false }
  })
  $('sellerTrustline').addEventListener('click', async () => {
    const button = $('sellerTrustline') as HTMLButtonElement
    button.disabled = true
    try {
      const address = ($('sellerAddress') as HTMLInputElement).value.trim()
      const accountType = (($('accountType') as HTMLInputElement).value)
      if (accountType === 'passkey') {
        setMessage('Passkey smart accounts hold USDC directly as an SAC contract balance; no classic G-address trustline is needed.')
        return
      }
      if (!address) {
        setMessage('Connect the seller wallet before adding the USDC trustline.')
        return
      }
      const result = await stellar.addTrustline('USDC', TESTNET_USDC_ISSUER, address)
      if (result.alreadyAdded) setMessage('USDC trustline already exists for this seller wallet.')
      else setMessage(`USDC trustline added. Transaction: ${result.hash}`)
      const status = await fetch('/api/setup/status').then(r => r.json())
      if (status.ready) setMessage(`USDC trustline confirmed. The seller is ready; transaction: ${result.hash || 'already present'}`)
      else if (status.readinessError) setMessage(status.readinessError)
    } catch (error) {
      setMessage((error as Error).message || 'Could not add the USDC trustline.')
    } finally { button.disabled = false }
  })
  $('sellerForm').addEventListener('submit', async (event) => {
    event.preventDefault()
    const adminField = $('adminToken') as HTMLInputElement
    if (!$('adminTokenField').classList.contains('hidden')) setAdminToken(adminField.value)
    const form = new FormData(event.currentTarget as HTMLFormElement)
    form.delete('adminToken')
    try {
      const response = await adminFetch('/api/setup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.fromEntries(form)) })
      const result = await response.json()
      if (!response.ok) { setMessage(result.error || 'Seller setup failed'); return }
      if (result.apiKey) {
        currentApiKey = result.apiKey
        $('sellerApiKey').textContent = result.apiKey
        ;($('copySellerKey') as HTMLButtonElement).disabled = false
        setMessage('Seller created. Copy and store this API key now; it is shown once.')
      }
      else { $('sellerApiKey').textContent = `Key prefix ${result.seller.apiKeyPrefix ?? ''} — hidden. Rotate to issue a new key.`; setMessage('Seller details saved. The existing API key was unchanged.') }
      $('sellerCreated').classList.remove('hidden')
    } catch (error) { setMessage((error as Error).message || 'Seller setup failed.') }
  })
  $('copySellerKey').addEventListener('click', async () => { await navigator.clipboard.writeText($('sellerApiKey').textContent || ''); ;($('copySellerKey') as HTMLButtonElement).textContent = 'Copied' })
  $('resetSeller').addEventListener('click', async () => {
    if (!confirm('Reset the saved seller profile and revoke its API key? You can then create a fresh seller and receive a new key. Existing receipts are kept.')) return
    const button = $('resetSeller') as HTMLButtonElement
    button.disabled = true
    try {
      const response = await adminFetch('/api/setup/reset', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ confirm: 'reset-seller' }),
      })
      const result = await response.json().catch(() => ({})) as { error?: string }
      if (!response.ok) {
        setMessage(result.error || 'Could not reset the seller profile.')
        if (response.status === 401) ($('adminToken') as HTMLInputElement).focus()
        return
      }
      window.location.reload()
    } catch (error) { setMessage((error as Error).message || 'Could not reset the seller profile.') }
    finally { button.disabled = false }
  })
  $('rotateSellerKey').addEventListener('click', async () => {
    if (!confirm('The current API key stops working immediately. Continue?')) return
    const rotate = async (key?: string) => {
      const headers: Record<string, string> = {}
      if (key) headers.authorization = `Bearer ${key}`
      const response = await adminFetch('/api/setup/rotate-key', { method: 'POST', headers })
      const result = await response.json().catch(() => ({})) as { apiKey?: string; error?: string }
      return { response, result }
    }
    try {
      let key = currentApiKey
      let { response, result } = await rotate(key)
      if (response.status === 401 && !key && adminTokenRequired) {
        setMessage('Admin token was rejected. Enter the current ORBIT_ADMIN_TOKEN above (or clear the saved token and re-enter it), then try Rotate key again.')
        ;($('adminToken') as HTMLInputElement).focus()
        return
      }
      if (response.status === 401 && !key) {
        key = window.prompt('Paste the current seller API key to authorize rotation:')?.trim() || ''
        if (!key) { setMessage('Enter the current seller API key to rotate it.'); return }
        ;({ response, result } = await rotate(key))
      }
      if (response.ok && result.apiKey) {
        currentApiKey = result.apiKey
        $('sellerApiKey').textContent = result.apiKey
        ;($('copySellerKey') as HTMLButtonElement).disabled = false
        setMessage('Key rotated. Copy and store the new key now.')
      } else {
        setMessage(result.error || 'Key rotation failed.')
      }
    } catch (error) {
      setMessage((error as Error).message || 'Key rotation failed.')
    }
  })
}
void boot()
