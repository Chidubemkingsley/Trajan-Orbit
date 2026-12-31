import Groq from 'groq-sdk'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { Keypair } from '@stellar/stellar-sdk'
import { createBuyerPolicy } from './policy.js'
import { wrapMcpClientWithPolicy } from './mcp-policy.js'
import { buyerRecipientPolicyOption } from './buyer-config.js'

const groqKey = process.env.GROQ_API_KEY
const stellarSecret = process.env.STELLAR_SECRET
const mode = process.env.MPP_MODE === 'push' ? 'push' : 'pull'
const task = process.argv.slice(2).join(' ') || 'Count the words in: Stellar agent payments make useful tools easier to access.'

if (!groqKey) throw new Error('Set GROQ_API_KEY to use the optional Groq agent mode.')
if (!stellarSecret || !stellarSecret.startsWith('S')) throw new Error('Set STELLAR_SECRET to use the paid MCP tools.')

const groq = new Groq({ apiKey: groqKey })
const keypair = Keypair.fromSecret(stellarSecret)
const allowedTools = process.env.BUYER_ALLOWED_TOOLS
  ? process.env.BUYER_ALLOWED_TOOLS.split(',').map((entry) => entry.trim()).filter(Boolean)
  : ['word_count']
const policy = createBuyerPolicy({ ...buyerRecipientPolicyOption(), allowedTools })
const transport = new StdioClientTransport({
  command: 'node',
  args: ['--env-file-if-exists=.env', '--import', 'tsx', 'src/mcp-server.ts'],
  env: process.env as Record<string, string>,
})

const client = new Client({ name: 'trajan-orbit-groq-agent', version: '0.1.0' })
await client.connect(transport)

try {
  const paidClient = wrapMcpClientWithPolicy(client, policy, keypair, mode)
  console.log('Buyer policy:', JSON.stringify(policy.snapshot()))
  const listed = await client.listTools()
  const tools = listed.tools
    .filter((tool) => policy.allowedTools.includes(tool.name))
    .map((tool) => ({
      type: 'function' as const,
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.inputSchema,
      },
    }))

  if (!tools.length) throw new Error('No MCP tools are allowed by BUYER_ALLOWED_TOOLS.')

  const messages: Array<Record<string, unknown>> = [{ role: 'user', content: task }]

  for (let turn = 0; turn < 8; turn++) {
    const completion = await groq.chat.completions.create({
      model: process.env.GROQ_MODEL ?? 'llama-3.3-70b-versatile',
      messages: messages as never,
      tools,
      tool_choice: 'auto',
    })

    const message = completion.choices[0]?.message
    if (!message) throw new Error('Groq returned no response.')
    messages.push(message as unknown as Record<string, unknown>)

    if (!message.tool_calls?.length) {
      console.log(message.content ?? '')
      break
    }

    for (const call of message.tool_calls) {
      if (call.type !== 'function') continue
      let args: Record<string, unknown>
      try {
        args = JSON.parse(call.function.arguments || '{}') as Record<string, unknown>
      } catch {
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: 'Error: tool arguments were not valid JSON. No payment was attempted.',
        })
        continue
      }
      console.log(`Calling paid MCP tool ${call.function.name}(${JSON.stringify(args)})`)
      try {
        const result = await paidClient.callTool({ name: call.function.name, arguments: args })
        const text = (result.content ?? []).map((item) => item.text ?? '').join('\n')
        const receipt = typeof result.receipt?.reference === 'string' ? result.receipt.reference : null
        if (receipt) console.log(`Payment receipt: ${receipt}`)
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: text || `Tool ${call.function.name} completed.${receipt ? ` Payment receipt: ${receipt}` : ''}`,
        })
      } catch (error) {
        const messageText = (error as Error).message || 'Tool call failed.'
        console.error(`Paid MCP tool ${call.function.name} failed:`, messageText)
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: `Error: ${messageText}`,
        })
      }
    }
  }
  console.log('Final buyer policy:', JSON.stringify(policy.snapshot()))
} finally {
  await client.close()
}
