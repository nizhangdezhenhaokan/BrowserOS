/** 模型端口用本地 HTTP/SSE 测试，验证字节流和原任务的退出。 */
import { expect, test } from 'bun:test'
import type { TurnExecutionContext } from '@browseros/harness-core-api/execution-context'
import type {
  ModelEvent,
  ModelPrepareRequest,
  ModelRun,
} from '@browseros/harness-core-api/ports/model'
import {
  createDeepSeekModelService,
  type DeepSeekModelOptions,
} from '../src/service'

const model = {
  providerId: 'deepseek',
  providerRevision: '1',
  modelId: 'test-model',
}
const key = 'secret-for-test'
const context: TurnExecutionContext = {
  hostEpoch: 'test-host',
  principal: { profileId: 'p', subjectId: 's' },
  authorization: { scopeId: 'scope', policyRevision: '1', readOnly: true },
  execution: { threadId: 'thread', turnId: 'turn', agentInstanceId: 'agent' },
  budget: {
    accountId: 'budget',
    limits: {
      maxSteps: null,
      maxModelAttempts: null,
      maxToolCalls: null,
      maxInputTokens: null,
      maxOutputTokens: null,
      timeoutMs: null,
      maxConcurrency: null,
      maxArtifactBytes: null,
    },
  },
  deadlineAt: null,
  signal: new AbortController().signal,
  lineage: { type: 'root' },
  resources: { scopeId: 'scope', workspace: null, references: [] },
}
const request: ModelPrepareRequest = {
  model,
  context,
  signal: new AbortController().signal,
  call: {
    modelRequestId: 'model-request',
    attempt: 1,
    purpose: { type: 'step', step: 1 },
  },
  settings: {
    maxOutputTokens: 32,
    temperature: 0,
    reasoningEffort: 'off',
    stop: [],
  },
}
const input = {
  instructions: [{ type: 'text', text: '固定系统指令' }],
  messages: [{ role: 'user', content: [{ type: 'text', text: '用户输入' }] }],
  tools: [],
  toolChoice: 'none',
} as const
const streamHeaders = { 'content-type': 'text/event-stream; charset=utf-8' }
const terminalFrame =
  'data: {"choices":[{"delta":{"content":"完成"},"finish_reason":"stop"}]}\n\n'
const done = 'data: [DONE]\n\n'

function service(url: URL, options: Partial<DeepSeekModelOptions> = {}) {
  return createDeepSeekModelService({
    baseURL: url.href,
    hostEpoch: context.hostEpoch,
    profileId: context.principal.profileId,
    model,
    adapterRevision: '1',
    contextWindowTokens: 1024,
    maxOutputTokens: 128,
    maxRequestBytes: 4096,
    maxStreamBytes: 4096,
    maxParts: 4,
    idleTimeoutMs: 1000,
    resolveCredential: async () => ({ key, revision: '1' }),
    ...options,
  })
}

async function collect(run: ModelRun) {
  const events: ModelEvent[] = []
  for await (const event of run.events) events.push(event)
  await run.finished
  return events
}

test('准备阶段无 HTTP，执行只接受原快照并限制为一次', async () => {
  const bodies: unknown[] = []
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      bodies.push({ path: new URL(req.url).pathname, body: await req.json() })
      return new Response(terminalFrame + done, { headers: streamHeaders })
    },
  })
  try {
    const modelService = service(server.url)
    const prepared = await modelService.prepare(request)
    expect(bodies).toHaveLength(0)
    expect(JSON.stringify(prepared.configuration)).not.toContain(key)
    const snapshot = {
      call: request.call,
      configuration: prepared.configuration,
      input,
    }
    const run = prepared.execute(snapshot)
    expect(() => prepared.execute(snapshot)).toThrow('失效')
    expect(await collect(run)).toMatchObject([
      { type: 'part/started', index: 0 },
      { type: 'part/delta', delta: '完成' },
      {
        type: 'settled',
        result: { status: 'completed', finishReason: 'stop' },
      },
    ])
    await prepared.dispose()
    await prepared.dispose()
    const differed = await modelService.prepare(request)
    expect(() =>
      differed.execute({ ...snapshot, call: { ...request.call, attempt: 2 } }),
    ).toThrow('不一致')
    expect(() => differed.execute(snapshot)).toThrow('失效')
    await differed.dispose()
    expect(bodies).toEqual([
      {
        path: '/chat/completions',
        body: {
          model: model.modelId,
          max_tokens: 32,
          temperature: 0,
          thinking: { type: 'disabled' },
          stream: true,
          stream_options: { include_usage: true },
          messages: [
            { role: 'system', content: '固定系统指令' },
            { role: 'user', content: '用户输入' },
          ],
        },
      },
    ])
  } finally {
    await server.stop(true)
  }
})

test('异步检查刚完成即撤权时，fetch 前的同步复核拒绝派发', async () => {
  let requests = 0
  let checks = 0
  let revoked = false
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch() {
      requests++
      return new Response(null, { status: 500 })
    },
  })
  try {
    const modelService = service(server.url, {
      async resolveCredential() {
        const dispatch = ++checks === 2
        return {
          key,
          revision: '1',
          isCurrent() {
            if (dispatch && !revoked)
              queueMicrotask(() => {
                revoked = true
              })
            return !revoked
          },
        }
      },
    })
    const prepared = await modelService.prepare(request)
    try {
      expect(
        await collect(
          prepared.execute({
            call: request.call,
            configuration: prepared.configuration,
            input,
          }),
        ),
      ).toMatchObject([
        {
          type: 'settled',
          result: { status: 'failed', error: { code: 'deepseek-authority' } },
        },
      ])
      expect(checks).toBe(2)
      expect(revoked).toBe(true)
      expect(requests).toBe(0)
    } finally {
      await prepared.dispose()
    }
  } finally {
    await server.stop(true)
  }
})

test('身份、设置和凭据版本失效均在生成前拒绝', async () => {
  let http = 0
  let resolution = 0
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch() {
      http++
      return new Response(null)
    },
  })
  try {
    const modelService = service(server.url, {
      resolveCredential: async () => ({ key, revision: String(++resolution) }),
    })
    await expect(
      modelService.prepare({
        ...request,
        context: {
          ...context,
          principal: { ...context.principal, profileId: 'other' },
        },
      }),
    ).rejects.toThrow('权限')
    await expect(
      modelService.prepare({
        ...request,
        settings: {
          ...request.settings,
          reasoningEffort: 'high',
        },
      }),
    ).rejects.toThrow('生成设置')
    expect(resolution).toBe(0)
    const prepared = await modelService.prepare(request)
    try {
      const run = prepared.execute({
        call: request.call,
        configuration: prepared.configuration,
        input,
      })
      expect(await collect(run)).toMatchObject([
        {
          type: 'settled',
          result: {
            status: 'failed',
            error: { code: 'deepseek-authority' },
          },
        },
      ])
      expect(http).toBe(0)
    } finally {
      await prepared.dispose()
    }
  } finally {
    await server.stop(true)
  }
})

test.each([
  { body: terminalFrame, code: 'deepseek-truncated' },
  { body: done, code: 'deepseek-truncated' },
  { body: `data: {"choices":[null]}\n\n${done}`, code: 'deepseek-malformed' },
  { body: `data: ${'x'.repeat(5000)}`, code: 'deepseek-capacity' },
])('异常 SSE 流按本地错误归类，保留已发布内容', async ({ body, code }) => {
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () => new Response(body, { headers: streamHeaders }),
  })
  try {
    const call = await service(server.url).prepare(request)
    try {
      const events = await collect(
        call.execute({
          call: request.call,
          configuration: call.configuration,
          input,
        }),
      )
      expect(events.at(-1)).toMatchObject({
        type: 'settled',
        result: { status: 'failed', error: { code } },
      })
      if (body === terminalFrame)
        expect(events.at(-1)).toMatchObject({
          result: {
            response: {
              content: [{ type: 'text', text: '完成' }],
            },
          },
        })
    } finally {
      await call.dispose()
    }
  } finally {
    await server.stop(true)
  }
})

test('HTTP 错误只保留请求关联和 Retry-After，不读取 Provider 错误正文', async () => {
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: () =>
      new Response(`响应可能包含 ${key}`, {
        status: 429,
        headers: { 'retry-after': '2', 'x-request-id': 'request-safe-1' },
      }),
  })
  try {
    const call = await service(server.url).prepare(request)
    try {
      const events = await collect(
        call.execute({
          call: request.call,
          configuration: call.configuration,
          input,
        }),
      )
      expect(events).toMatchObject([
        {
          type: 'settled',
          result: {
            status: 'failed',
            providerRequestId: 'request-safe-1',
            error: { code: 'deepseek-rate-limit', retryAfterMs: 2000 },
          },
        },
      ])
      expect(JSON.stringify(events)).not.toContain(key)
    } finally {
      await call.dispose()
    }
  } finally {
    await server.stop(true)
  }
})

test.each(['return', 'done', 'timeout'] as const)(
  '流通过 %s 关闭原 HTTP 响应',
  async (mode) => {
    const closed = Promise.withResolvers<void>()
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req) {
        req.signal.addEventListener('abort', () => closed.resolve(), {
          once: true,
        })
        return new Response(
          new ReadableStream({
            start(out) {
              out.enqueue(
                new TextEncoder().encode(
                  terminalFrame + (mode === 'done' ? done : ''),
                ),
              )
            },
            cancel() {
              closed.resolve()
            },
          }),
          { headers: streamHeaders },
        )
      },
    })
    try {
      const call = await service(server.url, { idleTimeoutMs: 100 }).prepare(
        request,
      )
      try {
        const run = call.execute({
          call: request.call,
          configuration: call.configuration,
          input,
        })
        if (mode === 'return') {
          for await (const event of run.events) {
            expect(event.type).toBe('part/started')
            break
          }
        } else {
          const events = await collect(run)
          expect(events.at(-1)).toMatchObject({
            type: 'settled',
            result:
              mode === 'done'
                ? { status: 'completed' }
                : { status: 'failed', error: { code: 'deepseek-timeout' } },
          })
        }
        await run.finished
        await closed.promise
      } finally {
        await call.dispose()
      }
    } finally {
      await server.stop(true)
    }
  },
  5000,
)
