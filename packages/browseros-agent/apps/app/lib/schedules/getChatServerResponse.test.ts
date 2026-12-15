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

describe('scheduled chat', () => {
  it('sends the same selected-skill instruction in both chat message fields', async () => {
    let body: Record<string, unknown> = {}
    globalThis.fetch = mock(async (_url: unknown, init: RequestInit) => {
      body = JSON.parse(String(init.body))
      return new Response('data: {"type":"finish","finishReason":"stop"}\n\n')
    }) as never
    const message = buildScheduledTaskMessage(
      '执行任务',
      ['finance'],
      [{ id: 'finance', name: '报表统计', enabled: true }],
    )
    await getChatServerResponse({ message })
    expect(body.message).toBe(message)
    expect(body.messages).toEqual([{ role: 'user', content: message }])
    expect(body.isScheduledTask).toBe(true)
  })

  it('keeps retired inline credentials out of scheduled chat requests', async () => {
    const mocked = mock(async () => new Response())
    globalThis.fetch = mocked as never
    await expect(
      getChatServerResponse({ message: '会计处取数\n密码: fixture-secret' }),
    ).rejects.toThrow('请移除消息中的账号和密码')
    expect(mocked).not.toHaveBeenCalled()
  })

  it('retains tool errors when the agent returns a normal final message', async () => {
    const events = [
      {
        type: 'tool-input-available',
        toolCallId: 'call-1',
        toolName: 'run_python',
        input: { skill_id: 'report-summary' },
      },
      {
        type: 'tool-output-error',
        toolCallId: 'call-1',
        errorText: '定时任务的脚本执行失败',
      },
      { type: 'text-delta', id: 'text', delta: '请检查脚本。' },
      { type: 'finish', finishReason: 'stop' },
    ]
    globalThis.fetch = mock(
      async () =>
        new Response(
          events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''),
          { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
        ),
    ) as never
    const result = await getChatServerResponse({ message: '运行报表技能' })
    expect(result.finalResult).toBe('请检查脚本。')
    expect(result.toolCalls).toMatchObject([
      {
        name: 'run_python',
        error: '定时任务的脚本执行失败',
      },
    ])
  })
})
