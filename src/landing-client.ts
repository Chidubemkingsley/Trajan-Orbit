import { stellar } from './stellar-helper.js'

const $ = (id: string) => document.getElementById(id)!

function setMessage(text: string) {
  const message = $('setupMessage')
  message.textContent = text
  message.classList.remove('hidden')
}

async function connectWallet() {
  const button = $('sellerWallet') as HTMLButtonElement
  button.disabled = true
  try {
    const address = await stellar.connectWallet()
    const input = $('sellerAddress') as HTMLInputElement
    input.value = address
    input.readOnly = true
    button.textContent = 'Wallet connected'
    setMessage(`Connected Stellar Testnet wallet ${address.slice(0, 6)}…${address.slice(-4)}. This is the receiving address.`)
  } catch (error) {
    setMessage((error as Error).message || 'Could not connect a Stellar wallet.')
  } finally {
    button.disabled = false
  }
}

async function boot() {
  const setup = $('sellerSetup')
  $('setupButton').addEventListener('click', async () => {
    setup.classList.toggle('hidden')
    try {
      const [status, meta] = await Promise.all([
        fetch('/api/setup/status').then((response) => response.json()),
        fetch('/orbit/api/meta').then((response) => response.json()),
      ])
      if (status.configured) {
        ;($('sellerName') as HTMLInputElement).value = status.name
        ;($('sellerPrice') as HTMLInputElement).value = status.price
        ;($('sellerAddress') as HTMLInputElement).value = status.address
        ;($('createSeller') as HTMLButtonElement).textContent = 'Save seller details'
        $('sellerCreated').classList.remove('hidden')
        $('sellerApiKey').textContent = `Key prefix ${status.apiKeyPrefix} — hidden for security. Rotate to issue a new key.`
        ;($('copySellerKey') as HTMLButtonElement).disabled = true
        if (!status.ready && status.readinessError) setMessage(status.readinessError)
      } else {
        ;($('sellerAddress') as HTMLInputElement).value = meta.recipient || ''
      }
    } catch {}
  })

  $('sellerForm').addEventListener('submit', async (event) => {
    event.preventDefault()
    const form = new FormData(event.currentTarget as HTMLFormElement)
    try {
      const response = await fetch('/api/setup', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(Object.fromEntries(form)),
      })
      const result = await response.json()
      if (!response.ok) { setMessage(result.error || 'Seller setup failed'); return }
      if (result.apiKey) {
        $('sellerApiKey').textContent = result.apiKey
        ;($('copySellerKey') as HTMLButtonElement).disabled = false
        setMessage('Seller created. Copy and store this API key now; it is shown only once.')
      } else {
        $('sellerApiKey').textContent = `Key prefix ${result.seller.apiKeyPrefix ?? ''} — hidden. Rotate to issue a new key.`
        setMessage('Seller details saved. The existing API key was not changed.')
      }
      $('sellerCreated').classList.remove('hidden')
    } catch (error) {
      setMessage((error as Error).message || 'Seller setup failed.')
    }
  })

  $('copySellerKey').addEventListener('click', async () => {
    await navigator.clipboard.writeText($('sellerApiKey').textContent || '')
    ;($('copySellerKey') as HTMLButtonElement).textContent = 'Copied'
  })

  $('rotateSellerKey').addEventListener('click', async () => {
    if (!confirm('The current API key stops working immediately. Continue?')) return
    const response = await fetch('/api/setup/rotate-key', { method: 'POST' })
    const result = await response.json()
    if (result.apiKey) {
      $('sellerApiKey').textContent = result.apiKey
      ;($('copySellerKey') as HTMLButtonElement).disabled = false
      setMessage('Key rotated. Copy and store the new key now; the previous key is invalid.')
    } else {
      setMessage(result.error || 'Key rotation failed.')
    }
  })

  $('sellerWallet').addEventListener('click', () => void connectWallet())

  $('demoPayAgain').addEventListener('click', () => $('runDemo').dispatchEvent(new MouseEvent('click')))

  $('runDemo').addEventListener('click', async () => {
    const button = $('runDemo') as HTMLButtonElement
    const result = $('demoOutput')
    $('demoResult').classList.remove('hidden')
    button.disabled = true
    const steps = [
      ['1', 'Agent requests GET /api/premium'],
      ['2', 'Seller returns 402 with 0.01 testnet USDC'],
      ['3', 'Agent applies its local spend policy'],
      ['4', 'Agent signs and pays the Stellar SAC transfer'],
    ]
    result.textContent = ''
    for (const [number, text] of steps) {
      result.textContent += `\n${number}. ${text}…`
      await new Promise((resolve) => setTimeout(resolve, 450))
    }
    try {
      const response = await fetch('/api/demo/pay', { method: 'POST' })
      const body = await response.json()
      if (!response.ok) throw new Error(body.error || 'Live demo failed')
      result.textContent += `\n5. 200 OK · payment verified\n${JSON.stringify(body.body, null, 2)}\nReceipt: ${body.receipt ?? 'recorded'}`
      const consoleFrame = $('liveConsole') as HTMLIFrameElement
      consoleFrame.src = '/orbit#paid'
    } catch (error) {
      result.textContent += `\n5. Demo stopped: ${(error as Error).message}`
    } finally {
      button.disabled = false
    }
  })
}

void boot()
