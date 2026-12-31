import { adminFetch, setAdminToken, syncAdminToken } from './admin-token.js'

const $ = (id: string) => document.getElementById(id)!
syncAdminToken()

function setAction(name: string, state: 'running' | 'done' | 'failed', detail: string) {
  const item = document.querySelector<HTMLLIElement>(`[data-action="${name}"]`)
  if (!item) return
  item.classList.remove('running', 'done', 'failed')
  item.classList.add(state)
  const stateNode = item.querySelector('.state')
  if (stateNode) stateNode.textContent = detail
}

type Step = { name: string; status: string; detail: string }
type DemoResult = {
  error?: string
  status?: number
  body?: unknown
  receipt?: string | null
  policy?: { maxPerCall?: string; taskBudget?: string; spent?: string; remaining?: string }
  steps?: Step[]
}

async function run() {
  const button = $('runDemo') as HTMLButtonElement
  const output = $('demoOutput')
  const frame = $('liveConsole') as HTMLIFrameElement
  button.disabled = true
  document.querySelectorAll('.action-list li').forEach((item) => {
    item.classList.remove('running', 'done', 'failed')
    const state = item.querySelector('.state')
    if (state) state.textContent = 'waiting'
  })
  output.textContent = 'Starting live payment…'
  setAction('request', 'running', 'GET /api/premium')
  try {
    let response = await adminFetch('/api/demo/pay', { method: 'POST' })
    let result = await response.json().catch(() => ({})) as DemoResult
    if (response.status === 401 && /admin token/i.test(result.error ?? '')) {
      const entered = window.prompt('Enter the hosted deployment ORBIT_ADMIN_TOKEN:')?.trim()
      if (entered) {
        setAdminToken(entered)
        response = await adminFetch('/api/demo/pay', { method: 'POST' })
        result = await response.json().catch(() => ({})) as DemoResult
      }
    }
    if (!response.ok) {
      const message = result.error || 'Live demo failed'
      setAction('request', 'done', 'GET /api/premium')
      const failedStep = message.toLowerCase().includes('policy')
        ? 'policy'
        : message.toLowerCase().includes('receipt') || message.toLowerCase().includes('sign')
          ? 'sign'
          : 'challenge'
      setAction(failedStep, 'failed', message)
      throw new Error(message)
    }

    const steps = result.steps ?? []
    const step = (name: string) => steps.find((entry) => entry.name === name)
    setAction('request', 'done', step('request')?.detail ?? 'GET /api/premium')
    setAction('challenge', step('challenge')?.status === 'done' ? 'done' : 'failed', step('challenge')?.detail ?? '402')
    setAction('policy', step('policy')?.status === 'done' ? 'done' : 'failed', step('policy')?.detail ?? 'allowed')
    setAction('sign', step('sign')?.status === 'done' ? 'done' : 'failed', step('sign')?.detail ?? 'signed')
    setAction('deliver', step('deliver')?.status === 'done' ? 'done' : 'failed', step('deliver')?.detail ?? String(result.status ?? 'done'))

    const policy = result.policy
    output.textContent = [
      `Payment settled · HTTP ${result.status ?? 'ok'}`,
      JSON.stringify(result.body, null, 2),
      `Receipt: ${result.receipt ?? 'missing'}`,
      policy ? `Policy: ≤ ${policy.maxPerCall} USDC / call · budget ${policy.taskBudget} USDC · spent ${policy.spent} USDC · remaining ${policy.remaining} USDC` : '',
    ].filter(Boolean).join('\n')
    frame.src = `/orbit?demo=${Date.now()}#paid`
  } catch (error) {
    const message = (error as Error).message
    for (const name of ['deliver', 'sign', 'policy', 'challenge', 'request']) {
      const item = document.querySelector(`[data-action="${name}"]`)
      if (item?.classList.contains('running')) setAction(name, 'failed', 'failed')
    }
    output.textContent = `Demo stopped\n${message}`
  } finally {
    button.disabled = false
  }
}

$('runDemo').addEventListener('click', () => void run())
