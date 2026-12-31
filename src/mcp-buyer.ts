import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { Keypair } from '@stellar/stellar-sdk'
import { createBuyerPolicy } from './policy.js'
import { wrapMcpClientWithPolicy } from './mcp-policy.js'
import { buyerRecipientPolicyOption } from './buyer-config.js'

const secret = process.env.STELLAR_SECRET
if (!secret || !secret.startsWith('S')) {
  throw new Error('Set STELLAR_SECRET to a funded Stellar testnet secret key (S...).')
}

const keypair = Keypair.fromSecret(secret)
const mode = process.env.MPP_MODE === 'push' ? 'push' : 'pull'
const allowedTools = process.env.BUYER_ALLOWED_TOOLS
  ? process.env.BUYER_ALLOWED_TOOLS.split(',').map((entry) => entry.trim()).filter(Boolean)
  : ['word_count']
const policy = createBuyerPolicy({ ...buyerRecipientPolicyOption(), allowedTools })
const transport = new StdioClientTransport({
  command: 'node',
  args: ['--env-file-if-exists=.env', '--import', 'tsx', 'src/mcp-server.ts'],
  env: process.env as Record<string, string>,
})

const client = new Client({ name: 'trajan-orbit-buyer', version: '0.1.0' })
await client.connect(transport)
try {
  const paidClient = wrapMcpClientWithPolicy(client, policy, keypair, mode)
  const tools = await client.listTools()
  console.log('Buyer account:', keypair.publicKey())
  console.log('Tools:', tools.tools.map((tool) => tool.name).join(', '))
  console.log('Policy:', JSON.stringify(policy.snapshot()))

  for (const tool of tools.tools) {
    if (!policy.allowedTools.includes(tool.name)) {
      console.log(`Tool ${tool.name} is not in the buyer allowlist; it will be refused before payment.`)
    }
  }

  const result = await paidClient.callTool({
    name: 'word_count',
    arguments: { text: 'Stellar agents can pay for useful tools, one call at a time.' },
  })

  const text = (result.content ?? []).map((item) => item.text ?? '').join('\n')
  console.log('Tool result:', text)
  console.log('Receipt:', result.receipt?.reference ?? 'none')
  console.log('Policy after call:', JSON.stringify(policy.snapshot()))
} catch (error) {
  console.error('Paid MCP call failed:', (error as Error).message)
  process.exitCode = 1
} finally {
  await client.close()
}
