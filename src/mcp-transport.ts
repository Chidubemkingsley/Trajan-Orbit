import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

/** Use hosted Streamable HTTP when MCP_SERVER_URL is set, otherwise local stdio. */
export function createMcpClientTransport(env: NodeJS.ProcessEnv = process.env) {
  const configured = env.MCP_SERVER_URL?.trim()
  if (configured) {
    let url: URL
    try {
      url = new URL(configured)
    } catch {
      throw new Error('MCP_SERVER_URL must be a valid http(s) URL, e.g. https://your-app.vercel.app/mcp.')
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      throw new Error('MCP_SERVER_URL must use http or https.')
    }
    return new StreamableHTTPClientTransport(url)
  }
  return new StdioClientTransport({
    command: 'node',
    args: ['--env-file-if-exists=.env', '--import', 'tsx', 'src/mcp-server.ts'],
    env: env as Record<string, string>,
  })
}
