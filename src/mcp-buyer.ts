import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { stellar } from '@stellar/mpp/charge/client'
import { Keypair } from '@stellar/stellar-sdk'
import { McpClient } from 'mppx/mcp-sdk/client'

const secret = process.env.STELLAR_SECRET
if (!secret || !secret.startsWith('S')) {
  throw new Error('Set STELLAR_SECRET to a funded Stellar testnet secret key (S...).')
}

const keypair = Keypair.fromSecret(secret)
const transport = new StdioClientTransport({
  command: 'node',
  args: ['--env-file-if-exists=.env', '--import', 'tsx', 'src/mcp-server.ts'],
  env: process.env as Record<string, string>,
})

const client = new Client({ name: 'trajan-orbit-buyer', version: '0.1.0' })
await client.connect(transport)

const mode = process.env.MPP_MODE === 'push' ? 'push' : 'pull'

McpClient.wrap(client, {
  methods: [stellar.charge({ keypair, mode })],
})

const tools = await client.listTools()
console.log('Buyer account:', keypair.publicKey())
console.log('Tools:', tools.tools.map((tool) => tool.name).join(', '))

const result = await (client as any).callTool({
  name: 'word_count',
  arguments: { text: 'Stellar agents can pay for useful tools, one call at a time.' },
})

const text = (result.content as Array<{ text?: string }>).map((item) => item.text ?? '').join('\n')
console.log('Tool result:', text)
console.log('Receipt:', result.receipt?.reference ?? 'none')

await client.close()
