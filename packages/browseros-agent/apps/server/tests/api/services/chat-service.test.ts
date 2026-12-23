import { beforeEach, describe, expect, it, mock } from 'bun:test'
import { readFile, stat } from 'node:fs/promises'
import type { SkillMention } from '@browseros/shared/skill-mentions'
import type { FileUIPart, UIMessageChunk } from 'ai'
import * as _ai from 'ai'
import type { KlavisProxyStatus } from '../../../src/api/services/klavis'
import type { AgentExecutionLog } from '../../../src/lib/agent-execution-log'
import { readExecutionLogHtml } from '../../../src/lib/agent-execution-log-html'

interface MockMessage {
  id: string
  role: 'user' | 'assistant'
  parts: [{ type: 'text'; text: string }, ...FileUIPart[]]
  metadata?: { skillMentions: SkillMention[] }
}

interface MockAgent {
  toolLoopAgent: object
  toolNames: Set<string>
  messages: MockMessage[]
  appendUserMessage(
    text: string,
    skillMentions?: SkillMention[],
    files?: FileUIPart[],
  ): void
  dispose(): Promise<void>
  executionLog?: AgentExecutionLog
}

interface StoredSession {
  agent: MockAgent
}

const BROWSEROS_TARGET = { type: 'browseros', providerId: 'browseros' } as const

interface StreamResponseOptions {
  uiMessages?: MockMessage[]
  originalMessages?: MockMessage[]
  abortSignal?: AbortSignal
  onFinish(args: { messages: MockMessage[] }): Promise<void>
}

let agentToReturn: MockAgent | undefined
let streamResponseHandler:
  | ((options: StreamResponseOptions) => Promise<Response>)
  | undefined

const createAgentSpy = mock(async (config: unknown) => {
  if (!agentToReturn) {
    throw new Error(`No mock agent configured for ${JSON.stringify(config)}`)
  }
  return agentToReturn
})

const createAgentUIStreamSpy = mock(async (options: StreamResponseOptions) => {
  if (!streamResponseHandler) {
    throw new Error('No stream response handler configured')
  }
  const response = await streamResponseHandler(options)
  const reader = response.body?.getReader()
  const decoder = new TextDecoder()
  return new ReadableStream<UIMessageChunk>({
    async pull(controller) {
      if (!reader) {
        controller.close()
        return
      }
      const { done, value } = await reader.read()
      if (done) {
        controller.close()
        return
      }
      controller.enqueue({
        type: 'text-delta',
        id: 'mock-answer',
        delta: decoder.decode(value),
      })
    },
    async cancel(reason) {
      await reader?.cancel(reason)
    },
  })
})

const resolveLLMConfigSpy = mock(async () => ({
  provider: 'openai',
  model: 'gpt-5',
  apiKey: 'test-key',
}))

// Spread the real `ai` module so other test files in the same
// bun-test process that import { tool } / { UIMessage } / etc. from
// `ai` still get real exports. Without the spread, this partial mock
// wipes the `ai` module in Bun's process-scoped mock registry and
// unrelated files blow up at load with `SyntaxError: Export named
// 'tool' not found in module .../ai/dist/index.mjs`. Reproducible on
// Linux CI's file-load order but benign on macOS APFS. See the
// 2026-07-17 test reliability audit for the failure mechanism.
mock.module('ai', () => ({
  ..._ai,
  createAgentUIStream: createAgentUIStreamSpy,
}))

mock.module('../../../src/agent/ai-sdk-agent', () => ({
  AiSdkAgent: {
    create: createAgentSpy,
  },
}))

// A module factory is a total replacement: anything it omits disappears for
// every file that imports this module afterwards, and bun's registry is
// process wide, so the failure surfaces somewhere else entirely and only when
// file ordering puts that file second. Re-export the real module and override
// the one function under test.
import * as llmConfigModule from '../../../src/lib/clients/llm/config'

mock.module('../../../src/lib/clients/llm/config', () => ({
  ...llmConfigModule,
  resolveLLMConfig: resolveLLMConfigSpy,
}))

mock.module('../../../src/lib/logger', () => ({
  logger: {
    error: mock(() => {}),
    info: mock(() => {}),
    warn: mock(() => {}),
    debug: mock(() => {}),
  },
}))

const { ChatService: RealChatService } = await import(
  '../../../src/api/services/chat-service'
)
const { ServerActivity } = await import(
  '../../../src/api/services/server-activity'
)
const { ConversationRuns } = await import(
  '../../../src/api/services/conversation-runs'
)

let leaseSequence = 0
function createBrowserMcpStub() {
  return {
    createLease: mock(() => ({
      token: `test-lease-${++leaseSequence}`,
      updateBrowserContext: mock(() => {}),
      revoke: mock(() => {}),
    })),
  }
}

// Individual tests only specify dependencies relevant to their behavior. Keep
// the new authoritative runtime seam real at the constructor boundary without
// repeating an unrelated lease stub in every fixture.
const ChatService = class extends RealChatService {
  constructor(deps: ConstructorParameters<typeof RealChatService>[0]) {
    super({
      serverPort: 32123,
      browserMcp: createBrowserMcpStub() as never,
      ...deps,
    })
  }
}

function createKlavisStub(
  getStatus: () => KlavisProxyStatus = () => ({
    state: 'stopped',
  }),
) {
  return {
    getProxyStatus: getStatus,
    buildAiSdkToolSet: mock(() => ({})),
    registerMcpTools: mock(() => {}),
  }
}

function createSessionStore() {
  const sessions = new Map<string, StoredSession>()
  return {
    get(conversationId: string) {
      return sessions.get(conversationId)
    },
    set(conversationId: string, session: StoredSession) {
      sessions.set(conversationId, session)
    },
    remove(conversationId: string) {
      return sessions.delete(conversationId)
    },
    async delete(conversationId: string) {
      const session = sessions.get(conversationId)
      if (!session) return false
      await session.agent.dispose()
      sessions.delete(conversationId)
      return true
    },
    count() {
      return sessions.size
    },
  }
}

function createFakeAgent(): MockAgent {
  const messages: MockMessage[] = []
  return {
    toolLoopAgent: {},
    toolNames: new Set<string>(),
    messages,
    appendUserMessage(
      text: string,
      skillMentions?: SkillMention[],
      files: FileUIPart[] = [],
    ) {
      // Mirror production's id-per-call: a hardcoded constant would
      // collide on repeat calls in the same agent instance and corrupt
      // the id-diff logic the ACP onFinish branch relies on.
      this.messages.push({
        id: crypto.randomUUID(),
        role: 'user',
        parts: [{ type: 'text', text }, ...files],
        ...(skillMentions?.length ? { metadata: { skillMentions } } : {}),
      })
    },
    dispose: mock(async () => {}),
  }
}

describe('ChatService activity tracking', () => {
  it('stays busy when a subscriber disconnects and idles on explicit stop', async () => {
    resolveLLMConfigSpy.mockImplementation(async () => ({
      provider: 'openai',
      model: 'gpt-5',
      apiKey: 'test-key',
    }))
    const fakeAgent = createFakeAgent()
    agentToReturn = fakeAgent
    streamResponseHandler = async () => {
      const encoder = new TextEncoder()
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode('data: partial\n\n'))
          },
        }),
      )
    }

    const activity = new ServerActivity()
    const browser = {
      resolveTabIds: mock(async () => new Map<number, number>()),
      closePage: mock(async () => {}),
    }
    const service = new ChatService({
      sessionStore: createSessionStore() as never,
      klavis: createKlavisStub() as never,
      browser: browser as never,
      browserSession: { pages: {} } as never,
      serverPort: 32123,
      activity,
    })

    const conversationId = crypto.randomUUID()
    const response = await service.processMessage(
      {
        target: BROWSEROS_TARGET,
        conversationId,
        message: 'stop after the first chunk',
        isScheduledTask: false,
        mode: 'agent',
        origin: 'sidepanel',
        browserContext: {
          activeTab: {
            id: 3,
            url: 'https://example.com',
            title: 'Example',
          },
        },
      } as never,
      new AbortController().signal,
    )

    expect(activity.isBusy()).toBe(true)
    const reader = response.body?.getReader()
    await reader?.read()

    await reader?.cancel()
    expect(activity.isBusy()).toBe(true)

    expect(await service.stop(conversationId)).toBe(true)
    expect(activity.isBusy()).toBe(false)
  })
})

describe('ChatService scheduled tasks', () => {
  const request = {
    target: BROWSEROS_TARGET,
    message: 'Run the scheduled task',
    isScheduledTask: true,
    mode: 'agent',
    origin: 'sidepanel',
  } as const

  it('runs without opening a blank tab or using a user tab', async () => {
    agentToReturn = createFakeAgent()
    streamResponseHandler = async () => new Response('ok')
    const browser = {
      newPage: mock(async () => 77),
      resolveTabIds: mock(async () => new Map([[3, 44]])),
    }
    const service = new ChatService({
      sessionStore: createSessionStore() as never,
      klavis: createKlavisStub() as never,
      browser: browser as never,
    })

    const response = await service.processMessage(
      {
        ...request,
        conversationId: crypto.randomUUID(),
        browserContext: {
          windowId: 9,
          activeTab: { id: 3, url: 'https://example.com', title: 'Example' },
          enabledMcpServers: ['slack'],
        },
      } as never,
      new AbortController().signal,
    )

    expect(await response.text()).toContain('ok')
    expect(createAgentSpy.mock.calls.at(-1)?.[0]).toMatchObject({
      browserContext: {
        activeTab: undefined,
        windowId: undefined,
        enabledMcpServers: ['slack'],
      },
    })
    expect(browser.newPage).not.toHaveBeenCalled()
    expect(browser.resolveTabIds).not.toHaveBeenCalled()
  })

  it('closes the tabs opened during the run', async () => {
    agentToReturn = createFakeAgent()
    const conversationId = crypto.randomUUID()
    const conversationRuns = new ConversationRuns()
    const closed = Promise.withResolvers<void>()
    const browser = {
      resolveTabIds: mock(async () => new Map([[101, 77]])),
      closePage: mock(async () => {
        closed.resolve()
      }),
    }
    streamResponseHandler = async () => {
      conversationRuns.activeRun(conversationId)?.onBackgroundTabCreated?.(101)
      return new Response('ok')
    }
    const service = new ChatService({
      sessionStore: createSessionStore() as never,
      klavis: createKlavisStub() as never,
      browser: browser as never,
      conversationRuns,
    })

    const response = await service.processMessage(
      { ...request, conversationId } as never,
      new AbortController().signal,
    )

    expect(await response.text()).toContain('ok')
    await closed.promise
    expect(browser.resolveTabIds).toHaveBeenCalledWith([101])
    expect(browser.closePage).toHaveBeenCalledWith(77)
  })
})

describe('ChatService browser tool config', () => {
  it('loads skills and recorded task descriptions while preserving both inline references', async () => {
    const agent = createFakeAgent()
    agentToReturn = agent
    const valid = { skillId: 'review', name: '单据审核', start: 3 }
    const message = '请用 单据审核 检查 账单录制'
    const task = {
      skillId: 'example-task',
      name: '账单录制',
      start: message.indexOf('账单录制'),
      automationSessionId: 'example-recording',
    }
    const readAutomationTaskDocument = mock(async () => '## 打开账单查询页')
    let prompt: MockMessage | undefined
    streamResponseHandler = async ({
      onFinish,
      uiMessages,
      originalMessages,
    }) => {
      prompt = uiMessages?.at(-1)
      await onFinish({ messages: originalMessages ?? [] })
      return new Response('ok')
    }
    const service = new ChatService({
      sessionStore: createSessionStore() as never,
      browser: {} as never,
      browserMcp: createBrowserMcpStub() as never,
      serverPort: 32123,
      readAutomationTaskDocument,
    })
    await service.processMessage(
      {
        target: BROWSEROS_TARGET,
        conversationId: crypto.randomUUID(),
        message,
        skillMentions: [
          valid,
          task,
          { skillId: 'wrong', name: '另外一个技能', start: 0 },
        ],
      } as never,
      new AbortController().signal,
    )
    expect(prompt?.parts[0].text).toContain('load_skill')
    expect(prompt?.parts[0].text).toContain('["review"]')
    expect(prompt?.parts[0].text).not.toContain('wrong')
    expect(prompt?.parts[0].text).toContain('## 打开账单查询页')
    expect(readAutomationTaskDocument).toHaveBeenCalledWith('example-recording')
    expect(agent.messages.at(-1)).toMatchObject({
      parts: [{ type: 'text', text: message }],
      metadata: { skillMentions: [valid, task] },
    })
  })

  it('fails a scheduled browser task when its recording description is unavailable', async () => {
    agentToReturn = createFakeAgent()
    const reader = mock(async () => undefined)
    const service = new ChatService({
      sessionStore: createSessionStore() as never,
      browser: {} as never,
      browserMcp: createBrowserMcpStub() as never,
      serverPort: 32123,
      readAutomationTaskDocument: reader,
    })
    const callsBefore = createAgentUIStreamSpy.mock.calls.length
    const response = await service.processMessage(
      {
        target: BROWSEROS_TARGET,
        conversationId: crypto.randomUUID(),
        isScheduledTask: true,
        message: '账单查询',
        skillMentions: [
          {
            skillId: 'example-task',
            name: '账单查询',
            start: 0,
            automationSessionId: 'missing-recording',
          },
        ],
      } as never,
      new AbortController().signal,
    )
    expect(response.status).toBe(409)
    expect(await response.text()).toContain('无法读取自动化任务')
    expect(reader).toHaveBeenCalledWith('missing-recording')
    expect(createAgentUIStreamSpy.mock.calls).toHaveLength(callsBefore)
  })

  it('passes fresh lease tokens into new and rebuilt agent sessions', async () => {
    const firstAgent = createFakeAgent()
    const secondAgent = createFakeAgent()
    agentToReturn = firstAgent
    streamResponseHandler = async ({ onFinish, uiMessages }) => {
      await onFinish({ messages: uiMessages ?? [] })
      return new Response('ok')
    }

    let klavisStatus: KlavisProxyStatus = { state: 'connecting' }
    const browser = {
      resolveTabIds: mock(
        async (tabIds: number[]) =>
          new Map(tabIds.map((tabId) => [tabId, tabId + 100])),
      ),
      closePage: mock(async () => {}),
    }
    const service = new ChatService({
      sessionStore: createSessionStore() as never,
      klavis: createKlavisStub(() => klavisStatus) as never,
      browser: browser as never,
      browserSession: { pages: {} } as never,
    })
    const createCallsBefore = createAgentSpy.mock.calls.length
    const request = {
      target: BROWSEROS_TARGET,
      conversationId: crypto.randomUUID(),
      message: 'check integrations',
      isScheduledTask: false,
      mode: 'agent',
      origin: 'sidepanel',
      browserContext: {
        activeTab: {
          id: 3,
          url: 'https://example.com',
          title: 'Example',
        },
        enabledMcpServers: ['slack'],
      },
    } as never

    await service.processMessage(request, new AbortController().signal)

    agentToReturn = secondAgent
    klavisStatus = { state: 'ready', toolCount: 0 }

    await service.processMessage(
      {
        ...request,
        message: 'check integrations again',
        browserContext: {
          activeTab: { id: 3, url: 'https://example.com', title: 'Example' },
          customMcpServers: [
            { name: 'slack', url: 'https://slack.example.com/mcp' },
          ],
        },
      },
      new AbortController().signal,
    )

    const createCalls = createAgentSpy.mock.calls.slice(createCallsBefore)
    expect(createCalls).toHaveLength(2)
    for (const [config] of createCalls) {
      expect(config).toMatchObject({
        serverPort: 32123,
        browserToolLeaseToken: expect.stringContaining('test-lease-'),
      })
      expect(config).not.toHaveProperty('browserSession')
    }
    const leaseTokens = createCalls.map(
      ([config]) =>
        (config as { browserToolLeaseToken: string }).browserToolLeaseToken,
    )
    expect(leaseTokens[0]).not.toBe(leaseTokens[1])
  })
})

describe('ChatService MCP session rebuilds', () => {
  it('rebuilds a session when a custom MCP server is added', async () => {
    const firstAgent = createFakeAgent()
    const secondAgent = createFakeAgent()
    agentToReturn = firstAgent
    let lastPromptUiMessages: MockMessage[] | undefined
    streamResponseHandler = async ({ onFinish, uiMessages }) => {
      lastPromptUiMessages = uiMessages
      await onFinish({ messages: uiMessages ?? [] })
      return new Response('ok')
    }

    let klavisStatus: KlavisProxyStatus = { state: 'connecting' }
    const browser = {
      resolveTabIds: mock(
        async (tabIds: number[]) =>
          new Map(tabIds.map((tabId) => [tabId, tabId + 100])),
      ),
      closePage: mock(async () => {}),
    }
    const sessionStore = createSessionStore()
    const service = new ChatService({
      sessionStore: sessionStore as never,
      klavis: createKlavisStub(() => klavisStatus) as never,
      browser: browser as never,
      registry: {} as never,
    })
    const createCallsBefore = createAgentSpy.mock.calls.length
    const conversationId = crypto.randomUUID()
    const request = {
      target: BROWSEROS_TARGET,
      conversationId,
      message: 'check integrations',
      isScheduledTask: false,
      mode: 'agent',
      origin: 'sidepanel',
      browserContext: {
        activeTab: {
          id: 3,
          url: 'https://example.com',
          title: 'Example',
        },
        enabledMcpServers: ['slack'],
      },
    } as never

    await service.processMessage(request, new AbortController().signal)

    agentToReturn = secondAgent
    klavisStatus = { state: 'ready', toolCount: 0 }

    await service.processMessage(
      {
        ...request,
        message: 'check integrations again',
        browserContext: {
          activeTab: { id: 3, url: 'https://example.com', title: 'Example' },
          customMcpServers: [
            { name: 'slack', url: 'https://slack.example.com/mcp' },
          ],
        },
      },
      new AbortController().signal,
    )

    expect(createAgentSpy.mock.calls.length - createCallsBefore).toBe(2)
    expect(firstAgent.dispose).toHaveBeenCalledTimes(1)
    const firstCreateConfig = createAgentSpy.mock.calls[
      createCallsBefore
    ]?.[0] as { outputFileAccess?: unknown } | undefined
    const secondCreateConfig = createAgentSpy.mock.calls[
      createCallsBefore + 1
    ]?.[0] as { outputFileAccess?: unknown } | undefined
    expect(firstCreateConfig?.outputFileAccess).toBeDefined()
    expect(secondCreateConfig?.outputFileAccess).toBe(
      firstCreateConfig?.outputFileAccess,
    )

    expect(secondAgent.messages).toHaveLength(2)
    const persistedRebuiltMessage =
      secondAgent.messages[1]?.parts[0]?.text ?? ''
    expect(persistedRebuiltMessage).toBe('check integrations again')

    const promptRebuiltMessage =
      lastPromptUiMessages?.at(-1)?.parts[0]?.text ?? ''
    expect(promptRebuiltMessage).toContain(
      '以下自定义 MCP 服务已添加：https://slack.example.com/mcp。它们的工具现已可用。',
    )
    expect(promptRebuiltMessage).not.toContain('klavis:connecting')
    expect(promptRebuiltMessage).not.toContain('klavis:ready')
  })

  it('does not rebuild a session with no enabled managed apps when Klavis connects', async () => {
    const firstAgent = createFakeAgent()
    const secondAgent = createFakeAgent()
    agentToReturn = firstAgent
    streamResponseHandler = async ({ onFinish, uiMessages }) => {
      await onFinish({ messages: uiMessages ?? [] })
      return new Response('ok')
    }

    let klavisStatus: KlavisProxyStatus = { state: 'connecting' }
    const browser = {
      resolveTabIds: mock(
        async (tabIds: number[]) =>
          new Map(tabIds.map((tabId) => [tabId, tabId + 200])),
      ),
      closePage: mock(async () => {}),
    }
    const sessionStore = createSessionStore()
    const service = new ChatService({
      sessionStore: sessionStore as never,
      klavis: createKlavisStub(() => klavisStatus) as never,
      browser: browser as never,
      registry: {} as never,
    })
    const createCallsBefore = createAgentSpy.mock.calls.length
    const conversationId = crypto.randomUUID()
    const request = {
      target: BROWSEROS_TARGET,
      conversationId,
      message: 'check browser only',
      isScheduledTask: false,
      mode: 'agent',
      origin: 'sidepanel',
      browserContext: {
        activeTab: {
          id: 5,
          url: 'https://example.com',
          title: 'Example',
        },
      },
    } as never

    await service.processMessage(request, new AbortController().signal)

    agentToReturn = secondAgent
    klavisStatus = { state: 'ready', toolCount: 0 }

    await service.processMessage(
      { ...request, message: 'check browser only again' },
      new AbortController().signal,
    )

    expect(createAgentSpy.mock.calls.length - createCallsBefore).toBe(1)
    expect(firstAgent.dispose).not.toHaveBeenCalled()
    expect(firstAgent.messages).toHaveLength(2)
  })
})

describe('ChatService chat/agent mode switches', () => {
  // An agent's toolset and system prompt are frozen when the session is
  // built, so a mode change only takes effect if the session is rebuilt.

  // resolveLLMConfigSpy is module-scoped and shared with every other describe
  // in this file. Pin it per test rather than inheriting whatever the last one
  // happened to leave behind.
  beforeEach(() => {
    resolveLLMConfigSpy.mockImplementation(async () => ({
      provider: 'openai',
      model: 'gpt-5',
      apiKey: 'test-key',
    }))
  })

  function createModeSwitchService() {
    const browser = {
      resolveTabIds: mock(
        async (tabIds: number[]) =>
          new Map(tabIds.map((tabId) => [tabId, tabId + 100])),
      ),
      closePage: mock(async () => {}),
    }
    return new ChatService({
      sessionStore: createSessionStore() as never,
      klavis: createKlavisStub() as never,
      browser: browser as never,
      registry: {} as never,
    })
  }

  function modeRequest(conversationId: string, mode: 'chat' | 'agent') {
    return {
      target: BROWSEROS_TARGET,
      conversationId,
      message: 'please open a new tab and go to github.com',
      isScheduledTask: false,
      mode,
      origin: 'newtab',
      browserContext: {
        activeTab: { id: 3, url: 'https://example.com', title: 'Example' },
      },
    } as never
  }

  it('rebuilds the session when the user switches from chat to agent', async () => {
    const firstAgent = createFakeAgent()
    const secondAgent = createFakeAgent()
    agentToReturn = firstAgent
    let lastPromptUiMessages: MockMessage[] | undefined
    streamResponseHandler = async ({ onFinish, uiMessages }) => {
      lastPromptUiMessages = uiMessages
      await onFinish({ messages: uiMessages ?? [] })
      return new Response('ok')
    }

    const service = createModeSwitchService()
    const createCallsBefore = createAgentSpy.mock.calls.length
    const conversationId = crypto.randomUUID()

    await service.processMessage(
      modeRequest(conversationId, 'chat'),
      new AbortController().signal,
    )

    agentToReturn = secondAgent

    await service.processMessage(
      modeRequest(conversationId, 'agent'),
      new AbortController().signal,
    )

    const createCalls = createAgentSpy.mock.calls.slice(createCallsBefore)
    expect(createCalls).toHaveLength(2)
    expect(firstAgent.dispose).toHaveBeenCalledTimes(1)

    const firstConfig = createCalls[0]?.[0] as {
      resolvedConfig?: { chatMode?: boolean }
    }
    const secondConfig = createCalls[1]?.[0] as {
      resolvedConfig?: { chatMode?: boolean }
    }
    expect(firstConfig?.resolvedConfig?.chatMode).toBe(true)
    expect(secondConfig?.resolvedConfig?.chatMode).toBe(false)

    const promptText = lastPromptUiMessages?.at(-1)?.parts[0]?.text ?? ''
    expect(promptText).toContain('用户已在本次会话中切换到智能体模式')
    expect(secondAgent.messages.at(-1)?.parts[0]?.text).toBe(
      'please open a new tab and go to github.com',
    )
  })

  it('re-restricts the session when switching back to chat mode', async () => {
    // The toggle has to enforce in both directions. Rebuilding only on
    // chat -> agent would leave chat -> agent -> chat holding full write tools
    // while the UI reads chat.
    const firstAgent = createFakeAgent()
    const secondAgent = createFakeAgent()
    const thirdAgent = createFakeAgent()
    agentToReturn = firstAgent
    streamResponseHandler = async ({ onFinish, uiMessages }) => {
      await onFinish({ messages: uiMessages ?? [] })
      return new Response('ok')
    }

    const service = createModeSwitchService()
    const createCallsBefore = createAgentSpy.mock.calls.length
    const conversationId = crypto.randomUUID()

    await service.processMessage(
      modeRequest(conversationId, 'chat'),
      new AbortController().signal,
    )
    agentToReturn = secondAgent
    await service.processMessage(
      modeRequest(conversationId, 'agent'),
      new AbortController().signal,
    )
    agentToReturn = thirdAgent
    await service.processMessage(
      modeRequest(conversationId, 'chat'),
      new AbortController().signal,
    )

    const createCalls = createAgentSpy.mock.calls.slice(createCallsBefore)
    expect(createCalls).toHaveLength(3)
    const thirdConfig = createCalls[2]?.[0] as {
      resolvedConfig?: { chatMode?: boolean }
    }
    expect(thirdConfig?.resolvedConfig?.chatMode).toBe(true)
  })

  it('does not rebuild the session when the mode is unchanged', async () => {
    const firstAgent = createFakeAgent()
    agentToReturn = firstAgent
    streamResponseHandler = async ({ onFinish, uiMessages }) => {
      await onFinish({ messages: uiMessages ?? [] })
      return new Response('ok')
    }

    const service = createModeSwitchService()
    const createCallsBefore = createAgentSpy.mock.calls.length
    const conversationId = crypto.randomUUID()

    await service.processMessage(
      modeRequest(conversationId, 'agent'),
      new AbortController().signal,
    )
    await service.processMessage(
      modeRequest(conversationId, 'agent'),
      new AbortController().signal,
    )

    expect(createAgentSpy.mock.calls.length - createCallsBefore).toBe(1)
    expect(firstAgent.dispose).not.toHaveBeenCalled()
  })
})

describe('ChatService single-rebuild reconciliation', () => {
  beforeEach(() => {
    resolveLLMConfigSpy.mockImplementation(async () => ({
      provider: 'openai',
      model: 'gpt-5',
      apiKey: 'test-key',
    }))
  })

  function makeService(getKlavis: () => KlavisProxyStatus) {
    const browser = {
      resolveTabIds: mock(
        async (tabIds: number[]) =>
          new Map(tabIds.map((tabId) => [tabId, tabId + 100])),
      ),
      closePage: mock(async () => {}),
    }
    return new ChatService({
      sessionStore: createSessionStore() as never,
      klavis: createKlavisStub(getKlavis) as never,
      browser: browser as never,
      registry: {} as never,
    })
  }

  function captureStreamPrompt() {
    const captured: { prompt?: MockMessage[] } = {}
    streamResponseHandler = async ({ onFinish, uiMessages }) => {
      captured.prompt = uiMessages
      await onFinish({ messages: uiMessages ?? [] })
      return new Response('ok')
    }
    return captured
  }

  it('rebuilds once and emits both notices when MCP servers and mode change together', async () => {
    const firstAgent = createFakeAgent()
    const secondAgent = createFakeAgent()
    agentToReturn = firstAgent
    const captured = captureStreamPrompt()

    let klavis: KlavisProxyStatus = { state: 'connecting' }
    const service = makeService(() => klavis)
    const before = createAgentSpy.mock.calls.length
    const conversationId = crypto.randomUUID()
    const base = {
      target: BROWSEROS_TARGET,
      conversationId,
      isScheduledTask: false,
      origin: 'newtab',
      browserContext: {
        activeTab: { id: 3, url: 'https://example.com', title: 'Example' },
        enabledMcpServers: ['slack'],
      },
    }

    await service.processMessage(
      { ...base, message: 'hi', mode: 'chat' } as never,
      new AbortController().signal,
    )
    agentToReturn = secondAgent
    klavis = { state: 'ready', toolCount: 0 }
    await service.processMessage(
      {
        ...base,
        message: 'now act',
        mode: 'agent',
        browserContext: {
          ...base.browserContext,
          customMcpServers: [
            { name: 'slack', url: 'https://slack.example.com/mcp' },
          ],
        },
      } as never,
      new AbortController().signal,
    )

    expect(createAgentSpy.mock.calls.length - before).toBe(2)
    expect(firstAgent.dispose).toHaveBeenCalledTimes(1)

    const text = captured.prompt?.at(-1)?.parts[0]?.text ?? ''
    expect(text).toContain(
      '以下自定义 MCP 服务已添加：https://slack.example.com/mcp。它们的工具现已可用。',
    )
    expect(text).toContain('用户已在本次会话中切换到智能体模式')
  })

  it('rebuilds once and emits both notices when workspace and mode change together', async () => {
    const firstAgent = createFakeAgent()
    const secondAgent = createFakeAgent()
    agentToReturn = firstAgent
    const captured = captureStreamPrompt()

    const service = makeService(() => ({ state: 'stopped' }))
    const before = createAgentSpy.mock.calls.length
    const conversationId = crypto.randomUUID()
    const base = {
      target: BROWSEROS_TARGET,
      conversationId,
      isScheduledTask: false,
      origin: 'newtab',
      browserContext: {
        activeTab: { id: 3, url: 'https://example.com', title: 'Example' },
      },
    }

    await service.processMessage(
      { ...base, message: 'hi', mode: 'agent' } as never,
      new AbortController().signal,
    )
    agentToReturn = secondAgent
    await service.processMessage(
      {
        ...base,
        message: 'restrict me',
        mode: 'chat',
        userWorkingDir: '/ws',
      } as never,
      new AbortController().signal,
    )

    expect(createAgentSpy.mock.calls.length - before).toBe(2)
    expect(firstAgent.dispose).toHaveBeenCalledTimes(1)

    const text = captured.prompt?.at(-1)?.parts[0]?.text ?? ''
    expect(text).toContain('用户已在本次会话中连接工作区，但只读聊天模式')
    expect(text).toContain('用户已在本次会话中切换到只读聊天模式')
  })

  it('keeps the workspace notice when MCP servers also change in the same turn', async () => {
    const firstAgent = createFakeAgent()
    const secondAgent = createFakeAgent()
    agentToReturn = firstAgent
    const captured = captureStreamPrompt()

    let klavis: KlavisProxyStatus = { state: 'connecting' }
    const service = makeService(() => klavis)
    const before = createAgentSpy.mock.calls.length
    const conversationId = crypto.randomUUID()
    const base = {
      target: BROWSEROS_TARGET,
      conversationId,
      isScheduledTask: false,
      origin: 'newtab',
      browserContext: {
        activeTab: { id: 3, url: 'https://example.com', title: 'Example' },
        enabledMcpServers: ['slack'],
      },
    }

    await service.processMessage(
      { ...base, message: 'hi', mode: 'agent' } as never,
      new AbortController().signal,
    )
    agentToReturn = secondAgent
    klavis = { state: 'ready', toolCount: 0 }
    await service.processMessage(
      {
        ...base,
        message: 'connect a workspace',
        mode: 'agent',
        userWorkingDir: '/ws',
        browserContext: {
          ...base.browserContext,
          customMcpServers: [
            { name: 'slack', url: 'https://slack.example.com/mcp' },
          ],
        },
      } as never,
      new AbortController().signal,
    )

    expect(createAgentSpy.mock.calls.length - before).toBe(2)
    expect(firstAgent.dispose).toHaveBeenCalledTimes(1)

    const text = captured.prompt?.at(-1)?.parts[0]?.text ?? ''
    expect(text).toContain(
      '以下自定义 MCP 服务已添加：https://slack.example.com/mcp。它们的工具现已可用。',
    )
    expect(text).toContain(
      '用户已在本次会话中连接工作区。文件系统工具现已可用。工作目录：/ws',
    )
  })
})

describe('ChatService history persistence', () => {
  beforeEach(() => {
    resolveLLMConfigSpy.mockImplementation(async () => ({
      provider: 'openai',
      model: 'gpt-5',
      apiKey: 'test-key',
    }))
  })

  function persistenceBrowser() {
    return {
      resolveTabIds: mock(async () => new Map<number, number>()),
      closePage: mock(async () => {}),
    }
  }

  function browserOsRequest(
    conversationId: string,
    historyMode: 'local' | 'cloud',
  ) {
    return {
      target: BROWSEROS_TARGET,
      conversationId,
      message: 'hello',
      isScheduledTask: false,
      mode: 'agent',
      origin: 'sidepanel',
      historyMode,
      browserContext: {
        activeTab: { id: 3, url: 'https://example.com', title: 'Example' },
      },
    } as never
  }

  it('inlines text attachments for an attachment-only turn and its follow-up', async () => {
    const agent = createFakeAgent()
    agentToReturn = agent
    const prompts: MockMessage[][] = []
    const originalUsers: MockMessage[] = []
    streamResponseHandler = async ({
      onFinish,
      originalMessages,
      uiMessages,
    }) => {
      prompts.push(uiMessages ?? [])
      const user = originalMessages?.at(-1)
      if (user?.role === 'user') originalUsers.push(user)
      await onFinish({
        messages: [
          ...(originalMessages ?? []),
          {
            id: crypto.randomUUID(),
            role: 'assistant',
            parts: [{ type: 'text', text: '已读取附件' }],
          },
        ],
      })
      return new Response('ok')
    }
    const service = new ChatService({
      sessionStore: createSessionStore() as never,
      browser: persistenceBrowser() as never,
    })
    const request = {
      target: BROWSEROS_TARGET,
      conversationId: crypto.randomUUID(),
      isScheduledTask: false,
      mode: 'agent',
      origin: 'sidepanel',
      historyMode: 'cloud',
    } as const
    const attachment = {
      mediaType: 'text/markdown',
      filename: '示例技能/SKILL.md',
      data: Buffer.from('# 示例\n请查看 references/api.md').toString('base64'),
    }
    const first = await service.processMessage(
      { ...request, message: '', attachments: [attachment] },
      new AbortController().signal,
    )
    await first.text()
    const followUp = await service.processMessage(
      { ...request, message: '金额是多少？' },
      new AbortController().signal,
    )
    await followUp.text()

    expect(prompts).toHaveLength(2)
    const inlined = {
      type: 'text',
      text: '<attachment name="示例技能/SKILL.md">\n# 示例\n请查看 references/api.md\n</attachment>',
    }
    expect(prompts[0]?.[0]?.parts[0].text).toContain(
      '本轮用户上传了以下附件：["示例技能/SKILL.md"]',
    )
    expect(prompts[0]?.[0]?.parts).toContainEqual(inlined)
    expect(prompts[1]?.[0]?.parts.at(-1)).toEqual(inlined)
    const file = {
      type: 'file',
      mediaType: attachment.mediaType,
      filename: attachment.filename,
      url: `data:${attachment.mediaType};base64,${attachment.data}`,
    }
    expect(originalUsers[0]?.parts).toContainEqual(file)
    expect(agent.messages[0]?.parts).toContainEqual(file)
  })

  it('binds a separate backend log to every local turn without adding it to the response', async () => {
    const agent = createFakeAgent()
    agentToReturn = agent
    streamResponseHandler = async () => new Response('normal reply')
    const service = new ChatService({
      sessionStore: createSessionStore() as never,
      browser: persistenceBrowser() as never,
      conversationStore: {
        get: mock(async () => null),
        save: mock(async () => ({})),
      } as never,
    })
    const conversationId = crypto.randomUUID()
    const firstResponse = await service.processMessage(
      browserOsRequest(conversationId, 'local'),
      new AbortController().signal,
    )
    const firstLog = agent.executionLog
    expect(firstLog?.enabled).toBe(true)
    expect(await firstResponse.text()).not.toContain('run-start')
    await firstLog?.flush()
    expect(
      readExecutionLogHtml(
        await readFile(firstLog?.path as string, 'utf8'),
      ).map((event) => event.type),
    ).toEqual(['run-start', 'run-end'])
    const secondResponse = await service.processMessage(
      browserOsRequest(conversationId, 'local'),
      new AbortController().signal,
    )
    await secondResponse.text()
    const secondLog = agent.executionLog
    await secondLog?.flush()
    expect(secondLog?.path).not.toBe(firstLog?.path)
    expect(secondLog?.runId).toBe(
      (await service.getRunSnapshot(conversationId))?.runId,
    )
  })

  it('does not write backend execution logs for private/cloud history requests', async () => {
    const agent = createFakeAgent()
    agentToReturn = agent
    streamResponseHandler = async () => new Response('private reply')
    const service = new ChatService({
      sessionStore: createSessionStore() as never,
      browser: persistenceBrowser() as never,
    })
    const response = await service.processMessage(
      browserOsRequest(crypto.randomUUID(), 'cloud'),
      new AbortController().signal,
    )
    await response.text()
    expect(agent.executionLog?.enabled).toBe(false)
    await agent.executionLog?.flush()
    expect(
      await stat(agent.executionLog?.path as string).catch(() => null),
    ).toBeNull()
  })

  it('hydrates from and persists to the store in local mode', async () => {
    const agent = createFakeAgent()
    agentToReturn = agent
    streamResponseHandler = async ({ onFinish }) => {
      // A completed turn ends with the assistant reply.
      await onFinish({
        messages: [
          ...agent.messages,
          {
            id: crypto.randomUUID(),
            role: 'assistant',
            parts: [{ type: 'text', text: 'hi there' }],
          },
        ],
      })
      return new Response('ok')
    }
    const conversationStore = {
      get: mock(async () => ({
        id: 'stored',
        messages: [
          {
            id: 'old',
            role: 'user',
            parts: [{ type: 'text', text: 'earlier' }],
          },
        ],
        targetType: 'browseros',
        lastMessagedAt: 1,
        createdAt: 1,
        updatedAt: 1,
      })),
      save: mock(async () => ({
        id: 'stored',
        targetType: 'browseros',
        lastMessagedAt: 1,
        createdAt: 1,
        updatedAt: 1,
      })),
    }
    const service = new ChatService({
      sessionStore: createSessionStore() as never,
      klavis: createKlavisStub() as never,
      browser: persistenceBrowser() as never,
      conversationStore: conversationStore as never,
    })
    const conversationId = crypto.randomUUID()

    await service.processMessage(
      browserOsRequest(conversationId, 'local'),
      new AbortController().signal,
    )

    expect(conversationStore.get).toHaveBeenCalledWith(conversationId)
    expect(agent.messages[0]?.parts[0]?.text).toBe('earlier')
    expect(conversationStore.save).toHaveBeenCalledTimes(1)
    const saved = conversationStore.save.mock.calls.at(-1)?.[0] as
      | { id: string; targetType: string }
      | undefined
    expect(saved?.id).toBe(conversationId)
    expect(saved?.targetType).toBe('browseros')
  })

  it('does not persist and drops the dangling user message when a turn errors', async () => {
    const agent = createFakeAgent()
    agentToReturn = agent
    // The stream errored before any output: onFinish reports the history
    // ending on the user message, with no assistant reply appended.
    streamResponseHandler = async ({ onFinish }) => {
      await onFinish({ messages: agent.messages })
      return new Response('ok')
    }
    const conversationStore = {
      get: mock(async () => null),
      save: mock(async () => ({
        id: 'stored',
        targetType: 'browseros',
        lastMessagedAt: 1,
        createdAt: 1,
        updatedAt: 1,
      })),
    }
    const sessionStore = createSessionStore()
    const conversationId = crypto.randomUUID()
    const service = new ChatService({
      sessionStore: sessionStore as never,
      klavis: createKlavisStub() as never,
      browser: persistenceBrowser() as never,
      conversationStore: conversationStore as never,
    })

    await service.processMessage(
      browserOsRequest(conversationId, 'local'),
      new AbortController().signal,
    )

    // The errored turn produced no assistant reply, so nothing is persisted:
    // a cold reload from SQLite stays clean. The in-memory session still holds
    // the unanswered user message; the guard is persistence, not a session trim.
    expect(conversationStore.save).not.toHaveBeenCalled()
    expect(sessionStore.get(conversationId)).toBeDefined()
  })

  it('never touches the store and seeds from previousConversation in cloud mode', async () => {
    const agent = createFakeAgent()
    agentToReturn = agent
    streamResponseHandler = async ({ onFinish }) => {
      await onFinish({ messages: agent.messages })
      return new Response('ok')
    }
    const conversationStore = {
      get: mock(async () => null),
      save: mock(async () => ({
        id: 'stored',
        targetType: 'browseros',
        lastMessagedAt: 1,
        createdAt: 1,
        updatedAt: 1,
      })),
    }
    const service = new ChatService({
      sessionStore: createSessionStore() as never,
      klavis: createKlavisStub() as never,
      browser: persistenceBrowser() as never,
      conversationStore: conversationStore as never,
    })

    await service.processMessage(
      {
        ...browserOsRequest(crypto.randomUUID(), 'cloud'),
        previousConversation: [{ role: 'user', content: 'from client' }],
      } as never,
      new AbortController().signal,
    )

    expect(conversationStore.get).not.toHaveBeenCalled()
    expect(conversationStore.save).not.toHaveBeenCalled()
    expect(agent.messages.some((m) => m.parts[0]?.text === 'from client')).toBe(
      true,
    )
  })

  it('ignores a stored record whose target is not browseros in local mode', async () => {
    const agent = createFakeAgent()
    agentToReturn = agent
    streamResponseHandler = async ({ onFinish }) => {
      await onFinish({ messages: agent.messages })
      return new Response('ok')
    }
    const conversationStore = {
      get: mock(async () => ({
        id: 'stored',
        messages: [
          {
            id: 'foreign',
            role: 'user',
            parts: [{ type: 'text', text: 'acp history' }],
          },
        ],
        targetType: 'claude',
        agentId: 'some-agent',
        lastMessagedAt: 1,
        createdAt: 1,
        updatedAt: 1,
      })),
      save: mock(async () => ({
        id: 'stored',
        targetType: 'browseros',
        lastMessagedAt: 1,
        createdAt: 1,
        updatedAt: 1,
      })),
    }
    const service = new ChatService({
      sessionStore: createSessionStore() as never,
      klavis: createKlavisStub() as never,
      browser: persistenceBrowser() as never,
      conversationStore: conversationStore as never,
    })

    await service.processMessage(
      browserOsRequest(crypto.randomUUID(), 'local'),
      new AbortController().signal,
    )

    expect(
      agent.messages.every((m) => m.parts[0]?.text !== 'acp history'),
    ).toBe(true)
  })
})
