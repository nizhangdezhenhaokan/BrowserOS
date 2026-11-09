import { afterEach, describe, expect, it, mock } from 'bun:test'
import { buildScheduledTaskMessage } from './buildScheduledTaskMessage'

const context = {
  value: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' as string | undefined,
}
mock.module('@/lib/browseros/helpers', () => ({
  getAgentServerUrl: async () => 'http://127.0.0.1:9999',
}))
mock.module('@/lib/browseros/temporary-credentials', () => ({
  getTemporaryCredentialContext: async () => context.value,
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

describe('scheduled chat credentials', () => {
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

  it('reads the current browser context on each run and sends no secret', async () => {
    const bodies: Record<string, unknown>[] = []
    globalThis.fetch = mock(async (_url: unknown, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)))
      return new Response('data: {"type":"finish","finishReason":"stop"}\n\n', {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      })
    }) as never

    await getChatServerResponse({ message: '运行财务技能' })
    context.value = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
    await getChatServerResponse({ message: '运行财务技能' })
    context.value = undefined
    await getChatServerResponse({ message: '普通任务' })

    expect(bodies.map((body) => body.credentialContextId)).toEqual([
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      undefined,
    ])
    expect(bodies.every((body) => body.isScheduledTask === true)).toBe(true)
    expect(bodies[0].conversationId).not.toBe(bodies[1].conversationId)
    expect(JSON.stringify(bodies)).not.toContain('password')
  })

  it('retains credential tool errors when the agent returns a normal final message', async () => {
    const events = [
      {
        type: 'tool-input-available',
        toolCallId: 'call-1',
        toolName: 'request_credentials',
        input: { skill_id: 'trigger-finance-audit' },
      },
      {
        type: 'tool-output-error',
        toolCallId: 'call-1',
        errorText: '定时任务没有可用凭据',
      },
      { type: 'text-delta', id: 'text', delta: '请先输入凭据。' },
      { type: 'finish', finishReason: 'stop' },
    ]
    globalThis.fetch = mock(
      async () =>
        new Response(
          events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
        ),
    ) as never
    const result = await getChatServerResponse({ message: '运行财务技能' })
    expect(result.finalResult).toBe('请先输入凭据。')
    expect(result.toolCalls).toMatchObject([
      {
        name: 'request_credentials',
        error: '定时任务没有可用凭据',
      },
    ])
  })
})
