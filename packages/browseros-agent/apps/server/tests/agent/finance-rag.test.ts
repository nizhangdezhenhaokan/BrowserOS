import { afterEach, describe, expect, it } from 'bun:test'
import { LLM_PROVIDERS } from '@browseros/shared/schemas/llm'
import { AiSdkAgent } from '../../src/agent/ai-sdk-agent'

const servers: ReturnType<typeof Bun.serve>[] = []
const agents: AiSdkAgent[] = []
afterEach(async () => {
  for (const agent of agents.splice(0)) await agent.dispose()
  for (const server of servers.splice(0)) server.stop(true)
})

describe('financial RAG production registration', () => {
  it('creates normal and read-only agents without connecting to the financial service', async () => {
    // Only the existing required browser MCP transport is contacted at startup.
    // The private RAG endpoint is deliberately invalid throughout construction.
    const previous = process.env.CAIWU_RAG_BASE_URL
    process.env.CAIWU_RAG_BASE_URL = 'invalid-finance-endpoint'
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch(request) {
        if (request.method !== 'POST')
          return new Response(null, { status: 405 })
        const rpc = (await request.json()) as {
          id?: number
          method: string
          params?: { protocolVersion?: string }
        }
        if (rpc.id === undefined) return new Response(null, { status: 204 })
        const result =
          rpc.method === 'initialize'
            ? {
                protocolVersion: rpc.params?.protocolVersion,
                capabilities: { tools: {} },
                serverInfo: { name: 'fixture-browser', version: '1.0.0' },
              }
            : { tools: [] }
        return Response.json({ jsonrpc: '2.0', id: rpc.id, result })
      },
    })
    servers.push(server)
    const port = server.port
    if (port === undefined) throw new Error('Missing HTTP fixture port')
    try {
      for (const chatMode of [false, true]) {
        const agent = await AiSdkAgent.create({
          resolvedConfig: {
            conversationId: crypto.randomUUID(),
            provider: LLM_PROVIDERS.OPENAI,
            model: 'fixture-model',
            apiKey: 'fixture-not-a-real-key',
            chatMode,
          },
          serverPort: port,
          browserToolLeaseToken: 'fixture-lease',
        })
        agents.push(agent)
        expect(agent.toolNames.has('finance_rag_ask')).toBe(true)
        expect(agent.toolNames.has('finance_rag_get_source')).toBe(true)
      }
    } finally {
      if (previous === undefined) delete process.env.CAIWU_RAG_BASE_URL
      else process.env.CAIWU_RAG_BASE_URL = previous
    }
  })
})
