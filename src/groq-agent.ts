import Groq from 'groq-sdk'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { stellar } from '@stellar/mpp/charge/client'
import { Keypair } from '@stellar/stellar-sdk'
import { McpClient } from 'mppx/mcp-sdk/client'

const groqKey = process.env.GROQ_API_KEY
const stellarSecret = process.env.STELLAR_SECRET
const mode = process.env.MPP_MODE === 'push' ? 'push' : 'pull'
const task = process.argv.slice(2).join(' ') || 'Count the words in: Stellar agent payments make useful tools easier to access.'

if (!groqKey) throw new Error('Set GROQ_API_KEY to use the optional Groq agent mode.')
if (!stellarSecret || !stellarSecret.startsWith('S')) throw new Error('Set STELLAR_SECRET to use the paid MCP tools.')

const groq = new Groq({ apiKey: groqKey })
const keypair = Keypair.fromSecret(stellarSecret)
const transport = new StdioClientTransport({
  command: 'node',
  args: ['--env-file-if-exists=.env', '--import', 'tsx', 'src/mcp-server.ts'],
  env: process.env as Record<string, string>,
})

const client = new Client({ name: 'trajan-orbit-groq-agent', version: '0.1.0' })
await client.connect(transport)

McpClient.wrap(client, {
  methods: [stellar.charge({ keypair, mode })],
})

const listed = await client.listTools()
const tools = listed.tools.map((tool) => ({
  type: 'function' as const,
  function: {
    name: tool.name,
    description: tool.description,
    parameters: tool.inputSchema,
  },
}))

const messages: any[] = [{ role: 'user', content: task }]

for (let turn = 0; turn < 8; turn++) {
  const completion = await groq.chat.completions.create({
    model: process.env.GROQ_MODEL ?? 'llama-3.3-70b-versatile',
    messages,
    tools,
    tool_choice: 'auto',
  })

  const message = completion.choices[0]?.message
  if (!message) throw new Error('Groq returned no response.')
  messages.push(message)

  if (!message.tool_calls?.length) {
    console.log(message.content ?? '')
    break
  }

  for (const call of message.tool_calls) {
    if (call.type !== 'function') continue
    const args = JSON.parse(call.function.arguments || '{}')
    console.log(`Calling paid MCP tool ${call.function.name}(${JSON.stringify(args)})`)
    const result = await (client as any).callTool({ name: call.function.name, arguments: args })
    const text = (result.content as Array<{ text?: string }>).map((item) => item.text ?? '').join('\n')
    if (result.receipt?.reference) console.log(`Payment receipt: ${result.receipt.reference}`)
    messages.push({
      role: 'tool',
      tool_call_id: call.id,
      content: text,
    })
  }
}

await client.close()
