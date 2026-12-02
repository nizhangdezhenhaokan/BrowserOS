import { afterEach, describe, expect, it, mock } from 'bun:test'
import { buildScheduledTaskMessage } from './buildScheduledTaskMessage'

mock.module('@/lib/browseros/helpers', () => ({
  getAgentServerUrl: async () => 'http://127.0.0.1:9999',
}))
mock.module('@/lib/mcp/mcpServerStorage', () => ({
  mcpServerStorage: { getValue: async () => [] },
}))
mock.module('../personalization/personalizationStorage', () => ({
  personalizationStorage: { getValue: async () => '' },
}))

const { getChatServerResponse } = await import('./getChatServerResponse')
const originalFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = originalFetch
})

describe('scheduled chat requests', () => {
  it('sends the same selected-skill instruction in both chat message fields', async () => {
    let body: Record<string, unknown> = {}
    globalThis.fetch = mock(async (_url: unknown, init: RequestInit) => {
      body = JSON.parse(String(init.body))
      return new Response('data: {"type":"finish","finishReason":"stop"}\n\n')
    }) as never
    const message = buildScheduledTaskMessage(
      '执行任务',
      ['finance'],
      [{ id: 'finance', name: '财务取数', enabled: true }],
    )
    await getChatServerResponse({ message })
    expect(body.message).toBe(message)
    expect(body.messages).toEqual([{ role: 'user', content: message }])
    expect(body.isScheduledTask).toBe(true)
  })

  it('uses a fresh conversation for each run', async () => {
    const bodies: Record<string, unknown>[] = []
    globalThis.fetch = mock(async (_url: unknown, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)))
      return new Response('data: {"type":"finish","finishReason":"stop"}\n\n', {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      })
    }) as never

    await getChatServerResponse({ message: '普通任务' })
    await getChatServerResponse({ message: '普通任务' })
    expect(bodies).toHaveLength(2)
    expect(bodies.every((body) => body.isScheduledTask === true)).toBe(true)
    expect(bodies[0].conversationId).not.toBe(bodies[1].conversationId)
  })

  it('retains tool errors when the agent returns a normal final message', async () => {
    const events = [
      {
        type: 'tool-input-available',
        toolCallId: 'call-1',
        toolName: 'run_python',
        input: { skill_id: 'report', script_path: 'scripts/report.py' },
      },
      {
        type: 'tool-output-error',
        toolCallId: 'call-1',
        errorText: '脚本执行失败',
      },
      { type: 'text-delta', id: 'text', delta: '报表生成失败。' },
      { type: 'finish', finishReason: 'stop' },
    ]
    globalThis.fetch = mock(
      async () =>
        new Response(
          events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
        ),
    ) as never
    const result = await getChatServerResponse({ message: '生成报表' })
    expect(result.finalResult).toBe('报表生成失败。')
    expect(result.toolCalls).toMatchObject([
      {
        name: 'run_python',
        error: '脚本执行失败',
      },
    ])
  })
})
