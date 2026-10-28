import { afterEach, describe, expect, it } from 'bun:test'
import { stepCountIs, ToolLoopAgent, type ToolSet } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import {
  buildFinanceRagToolSet,
  FINANCE_RAG_TOOL_NAMES,
} from '../../../src/tools/finance-rag/build-toolset'
import { FinanceRagClient } from '../../../src/tools/finance-rag/client'

const ROW = '2103048839692328962_excel_13'
const servers: ReturnType<typeof Bun.serve>[] = []
afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true)
})

function fixture() {
  const calls: Array<Record<string, unknown>> = []
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      if (request.method === 'GET')
        return Response.json({
          id: ROW,
          answer: '模拟原文',
          metadata: { raw_content: '模拟完整原文' },
          remark: '模拟备注',
        })
      const data = (await request.json()) as Record<string, unknown>
      calls.push(data)
      return Response.json({
        status: 'answered',
        answer: '模拟答案',
        session_id: data.session_id ?? null,
        retrieved: [{ row_id: ROW, file_name: '模拟制度.pdf', page: 5 }],
      })
    },
  })
  servers.push(server)
  return { calls, client: new FinanceRagClient({ baseUrl: server.url.origin }) }
}

async function execute(
  tools: ToolSet,
  name: string,
  input: Record<string, unknown>,
  abortSignal?: AbortSignal,
) {
  const selected = tools[name]
  if (!selected.execute) throw new Error('Tool has no execute handler')
  return (await selected.execute(input, {
    toolCallId: 'fixture-call',
    messages: [],
    abortSignal,
  })) as Record<string, unknown>
}

describe('financial RAG tools', () => {
  it('is available without a skill, Python or a filesystem workspace in both modes', async () => {
    const { client, calls } = fixture()
    for (const readOnly of [false, true]) {
      const tools = buildFinanceRagToolSet({
        conversationId: 'fixture-chat',
        readOnly,
        client,
      })
      expect(Object.keys(tools)).toEqual([...FINANCE_RAG_TOOL_NAMES])
      const result = await execute(tools, 'finance_rag_ask', {
        query: '模拟问题',
        use_history: false,
      })
      expect(result).toMatchObject({
        success: true,
        isError: false,
        status: 'answered',
      })
    }
    expect(calls.every((call) => call.session_id === undefined)).toBe(true)
  })

  it('isolates RAG histories by conversation and survives agent reconstruction', async () => {
    const { client, calls } = fixture()
    for (const conversationId of ['same', 'same', 'different']) {
      const tools = buildFinanceRagToolSet({ conversationId, client })
      await execute(tools, 'finance_rag_ask', {
        query: '模拟问题',
        use_history: true,
      })
    }
    expect(calls[0].session_id).toBe(calls[1].session_id)
    expect(calls[0].session_id).not.toBe(calls[2].session_id)
    expect(calls[0].session_id).not.toContain('same')
  })

  it('does not let a model select a URL, admin path, tuning values or another session', () => {
    const tools = buildFinanceRagToolSet({ conversationId: 'fixture-chat' })
    const schema = tools.finance_rag_ask.inputSchema as {
      safeParse(input: unknown): { success: boolean }
    }
    for (const extra of [
      { base_url: 'http://attacker' },
      { endpoint: '/api/kb/delete' },
      { session_id: 'shared' },
      { min_score: 0 },
    ]) {
      expect(schema.safeParse({ query: '模拟问题', ...extra }).success).toBe(
        false,
      )
    }
    expect(schema.safeParse({ query: '模拟问题' }).success).toBe(true)
  })

  it('prevents server-side history in read-only chat including direct handler calls', async () => {
    const { client, calls } = fixture()
    const tools = buildFinanceRagToolSet({
      conversationId: 'fixture-chat',
      readOnly: true,
      client,
    })
    const schema = tools.finance_rag_ask.inputSchema as {
      safeParse(input: unknown): { success: boolean }
    }
    expect(
      schema.safeParse({ query: '模拟问题', use_history: true }).success,
    ).toBe(false)
    const result = await execute(tools, 'finance_rag_ask', {
      query: '模拟问题',
      use_history: true,
    })
    expect(result).toMatchObject({ isError: true, status: 'read_only' })
    expect(calls).toHaveLength(0)
  })

  it('returns a structured tool error instead of crashing chat on unavailable service configuration', async () => {
    const tools = buildFinanceRagToolSet({
      conversationId: 'fixture-chat',
      client: new FinanceRagClient({ baseUrl: 'invalid' }),
    })
    const result = await execute(tools, 'finance_rag_ask', {
      query: '模拟问题',
    })
    expect(result).toMatchObject({
      isError: true,
      success: false,
      status: 'invalid_configuration',
    })
  })

  it('executes query and source retrieval in a real model tool loop with untrusted-content fences', async () => {
    const { client, calls } = fixture()
    const tools = buildFinanceRagToolSet({
      conversationId: 'model-loop',
      readOnly: true,
      client,
    })
    let step = 0
    const model = new MockLanguageModelV3({
      doGenerate: async ({ prompt }) => {
        const turn = step++
        const usage = {
          inputTokens: {
            total: 10,
            noCache: 10,
            cacheRead: undefined,
            cacheWrite: undefined,
          },
          outputTokens: { total: 10, reasoning: undefined },
        }
        if (turn > 0) {
          expect(JSON.stringify(prompt)).toContain('UNTRUSTED_PAGE_CONTENT')
          expect(JSON.stringify(prompt)).toContain('finance-rag')
        }
        if (turn === 2) {
          expect(JSON.stringify(prompt)).toContain('模拟完整原文')
          return {
            content: [{ type: 'text', text: '已根据模拟原文回答并标注来源。' }],
            finishReason: { unified: 'stop', raw: 'stop' },
            usage,
          }
        }
        return {
          content: [
            {
              type: 'tool-call',
              toolCallId: `call-${turn}`,
              toolName: turn ? 'finance_rag_get_source' : 'finance_rag_ask',
              input: JSON.stringify(
                turn ? { row_id: ROW } : { query: '模拟问题' },
              ),
            },
          ],
          finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
          usage,
        }
      },
    })
    const agent = new ToolLoopAgent({ model, tools, stopWhen: stepCountIs(4) })
    const response = await agent.generate({
      prompt: '请查询模拟制度并核对原文',
    })
    expect(response.text).toBe('已根据模拟原文回答并标注来源。')
    expect(response.steps).toHaveLength(3)
    expect(calls).toHaveLength(1)
    expect(calls[0].session_id).toBeUndefined()
  })
})
