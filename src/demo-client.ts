const $ = (id: string) => document.getElementById(id)!

function setAction(name: string, state: 'running' | 'done' | 'failed', detail: string) {
  const item = document.querySelector<HTMLLIElement>(`[data-action="${name}"]`)
  if (!item) return
  item.classList.remove('running', 'done', 'failed')
  item.classList.add(state)
  const stateNode = item.querySelector('.state')
  if (stateNode) stateNode.textContent = detail
}

async function wait(ms: number) { await new Promise((resolve) => setTimeout(resolve, ms)) }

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
  try {
    setAction('request', 'running', 'sending')
    await wait(300)
    setAction('request', 'done', 'GET')

    setAction('challenge', 'running', '402')
    await wait(300)
    setAction('challenge', 'done', '0.01 USDC')

    setAction('policy', 'running', 'checking')
    await wait(300)
    setAction('policy', 'done', 'allowed')

    setAction('sign', 'running', 'signing')
    const response = await fetch('/api/demo/pay', { method: 'POST' })
    const body = await response.json()
    if (!response.ok) throw new Error(body.error || 'Live demo failed')
    setAction('sign', 'done', 'signed')

    setAction('deliver', 'running', 'verifying')
    await wait(250)
    setAction('deliver', 'done', '200 OK')

    output.textContent = `Payment verified\n${JSON.stringify(body.body, null, 2)}\nReceipt: ${body.receipt ?? 'recorded'}`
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
    await wait(2000)
    frame.contentWindow?.location.reload()
  }
}

$('runDemo').addEventListener('click', () => void run())
