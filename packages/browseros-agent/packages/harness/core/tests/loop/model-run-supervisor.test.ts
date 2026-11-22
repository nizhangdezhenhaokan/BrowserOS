import { describe, expect, mock, test } from 'bun:test'
import type {
  ModelEvent,
  ModelPrepareRequest,
  ModelResult,
  ModelRun,
  ModelService,
  PreparedModelCall,
} from '@browseros/harness-core-api/ports/model'
import {
  type ModelRunOptions,
  superviseModelRun,
} from '../../src/loop/model-run-supervisor'

function deferred<T = void>() {
  let resolve!: (value: T) => void
  let reject!: (cause: unknown) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

const usage = {
  inputTokens: 100,
  outputTokens: 20,
  cacheReadInputTokens: 30,
  reasoningOutputTokens: null,
}
const completed = {
  status: 'completed',
  response: { role: 'assistant', content: [] },
  finishReason: 'stop',
  usage,
  providerRequestId: 'provider-request',
  error: null,
} as const satisfies ModelResult

async function* events(...values: ModelEvent[]) {
  yield* values
}

function settled(result: ModelResult = completed): ModelEvent {
  return { type: 'settled', result }
}

/** FakeModel 可独立控制准备、流、退出与释放，不连接 Provider。 */
function fakeModel(
  run: ModelRun = { events: events(settled()), finished: Promise.resolve() },
) {
  const turn = new AbortController()
  const attempt = new AbortController()
  const request = {
    context: {
      hostEpoch: 'host',
      signal: turn.signal,
      principal: { profileId: 'profile', subjectId: 'subject' },
      authorization: { scopeId: 'auth', policyRevision: 'r1', readOnly: true },
      budget: {
        accountId: 'budget',
        limits: {
          maxSteps: 5,
          maxModelAttempts: 8,
          maxToolCalls: 2,
          maxInputTokens: null,
          maxOutputTokens: null,
          maxArtifactBytes: null,
          maxConcurrency: 1,
          timeoutMs: null,
        },
      },
      resources: { scopeId: 'scope', workspace: null, references: [] },
      execution: {
        threadId: 'thread',
        turnId: 'turn',
        agentInstanceId: 'agent',
      },
      deadlineAt: null,
      lineage: { type: 'root' },
    },
    call: {
      modelRequestId: 'logical-request',
      attempt: 2,
      purpose: { type: 'step', step: 1 },
    },
    model: { providerId: 'fake', providerRevision: 'p1', modelId: 'model' },
    settings: {
      maxOutputTokens: 40,
      temperature: null,
      reasoningEffort: null,
      stop: ['<end>'],
    },
    signal: attempt.signal,
  } satisfies ModelPrepareRequest
  const configuration = {
    model: { ...request.model },
    settings: { ...request.settings, stop: [...request.settings.stop] },
    adapterId: 'fake-adapter',
    adapterRevision: 'a1',
    capabilities: {
      contextWindowTokens: 500,
      maxOutputTokens: 200,
      toolCalls: true,
      reasoning: true,
    },
  }
  const instruction = { type: 'text' as const, text: '说明' }
  const userText = { type: 'text' as const, text: ' 原文 ' }
  const inputSchema = { properties: { path: { type: 'string' } } }
  const input = {
    instructions: [instruction],
    messages: [
      {
        role: 'user' as const,
        content: [userText],
      },
    ],
    tools: [
      {
        name: 'read',
        description: '读取',
        inputSchema,
      },
    ],
    toolChoice: 'auto' as const,
  }
  const execute = mock<PreparedModelCall['execute']>(() => run)
  const dispose = mock<PreparedModelCall['dispose']>(async () => {})
  const handle = { configuration, execute, dispose }
  const prepare = mock<ModelService['prepare']>(async () => handle)
  const assembleRequest = mock<ModelRunOptions['assembleRequest']>(
    async (call, config) => ({
      call,
      configuration: config,
      input,
    }),
  )
  const recordRequest = mock<ModelRunOptions['recordRequest']>(async () => {})
  const options = {
    maxRequestBytes: 4096,
    maxStreamBytes: 4096,
    maxParts: 16,
    assembleRequest,
    recordRequest,
  }
  return {
    attempt,
    turn,
    request,
    configuration,
    input,
    instruction,
    userText,
    inputSchema,
    handle,
    prepare,
    execute,
    dispose,
    assembleRequest,
    recordRequest,
    options,
    run: () => superviseModelRun({ prepare }, request, options),
  }
}

describe('单次模型请求', () => {
  test('准备与派发使用冻结数据，记录确认后只派发同一份快照', async () => {
    const ready = deferred<PreparedModelCall>()
    const recorded = deferred()
    const commit = deferred()
    const model = fakeModel()
    model.prepare.mockImplementation(() => ready.promise)
    model.recordRequest.mockImplementation(async () => {
      recorded.resolve()
      await commit.promise
    })
    const running = model.run()
    const prepare = model.prepare.mock.calls[0]?.[0]
    expect(prepare?.context).toBe(model.request.context)
    expect(prepare?.signal).not.toBe(model.request.signal)
    model.request.call.attempt = 9
    model.request.call.purpose.step = 7
    model.request.model.modelId = 'changed'
    model.request.settings.stop.push('changed')
    ready.resolve(model.handle)

    await recorded.promise
    const snapshot = model.recordRequest.mock.calls[0]?.[0]
    if (snapshot === undefined) throw new Error('未收到原请求快照')
    expect(snapshot?.call).toEqual({
      modelRequestId: 'logical-request',
      attempt: 2,
      purpose: { type: 'step', step: 1 },
    })
    expect(Object.isFrozen(prepare?.call.purpose)).toBe(true)
    expect(Object.isFrozen(snapshot?.input.tools[0]?.inputSchema)).toBe(true)
    expect(Object.isFrozen(snapshot?.input.messages[0]?.content[0])).toBe(true)
    expect(model.execute).not.toHaveBeenCalled()
    model.configuration.settings.stop.push('changed again')
    model.userText.text = 'changed'
    model.inputSchema.properties.path.type = 'changed'
    commit.resolve()

    const report = await running
    expect(model.prepare).toHaveBeenCalledTimes(1)
    expect(model.execute).toHaveBeenCalledTimes(1)
    expect(model.dispose).toHaveBeenCalledTimes(1)
    expect(model.execute.mock.calls[0]?.[0]).toBe(snapshot)
    expect(report.request).toBe(snapshot)
    expect(report.request?.configuration.model.modelId).toBe('model')
    expect(report.request?.configuration.settings.stop).toEqual(['<end>'])
    expect(report.request?.input.messages[0]?.content[0]).toEqual({
      type: 'text',
      text: ' 原文 ',
    })
    expect(report.request?.input.tools[0]?.inputSchema).toEqual({
      properties: { path: { type: 'string' } },
    })
    expect(report.result?.usage).toEqual(usage)
    expect(report.call).toEqual(snapshot.call)
    expect(report.status).toBe('completed')
  })

  test('准备配置或组装替换固定版本、配置或 attempt 时零派发', async () => {
    const wrongProvider = fakeModel()
    wrongProvider.configuration.model.providerRevision = 'new'
    const wrongSettings = fakeModel()
    wrongSettings.configuration.settings.maxOutputTokens++
    const wrongAttempt = fakeModel()
    wrongAttempt.assembleRequest.mockImplementation(
      async (call, configuration) => ({
        call: { ...call, attempt: 3 },
        configuration,
        input: wrongAttempt.input,
      }),
    )
    const wrongAdapter = fakeModel()
    wrongAdapter.assembleRequest.mockImplementation(
      async (call, configuration) => ({
        call,
        configuration: { ...configuration, adapterRevision: 'a2' },
        input: wrongAdapter.input,
      }),
    )
    for (const model of [
      wrongProvider,
      wrongSettings,
      wrongAttempt,
      wrongAdapter,
    ]) {
      const report = await model.run()
      expect(report.fault?.source).toBe('assemble')
      expect(model.recordRequest).not.toHaveBeenCalled()
      expect(model.execute).not.toHaveBeenCalled()
      expect(model.dispose).toHaveBeenCalledTimes(1)
    }
  })

  test('拒绝请求 getter 和字节超限，均在记录前释放准备句柄', async () => {
    const access = mock(() => '动态内容')
    const withGetter = fakeModel()
    Object.defineProperty(withGetter.instruction, 'text', {
      get: access,
    })
    const oversized = fakeModel()
    oversized.instruction.text = '大'.repeat(4096)
    for (const model of [withGetter, oversized]) {
      expect((await model.run()).fault?.source).toBe('assemble')
      expect(model.recordRequest).not.toHaveBeenCalled()
      expect(model.execute).not.toHaveBeenCalled()
      expect(model.dispose).toHaveBeenCalledTimes(1)
    }
    expect(access).not.toHaveBeenCalled()
  })

  test('准备失败、原记录未确认和同步派发抛错分别保留，不重试', async () => {
    const cause = new Error('模拟失败')
    const prep = fakeModel()
    prep.prepare.mockRejectedValue(cause)
    expect(await prep.run()).toMatchObject({
      status: 'faulted',
      fault: { source: 'prepare', cause },
      disposal: null,
    })
    const ledger = fakeModel()
    ledger.recordRequest.mockRejectedValue(cause)
    expect(await ledger.run()).toMatchObject({
      status: 'faulted',
      fault: { source: 'record', cause },
      exit: null,
    })
    expect(ledger.execute).not.toHaveBeenCalled()
    expect(ledger.dispose).toHaveBeenCalledTimes(1)
    const exec = fakeModel()
    exec.execute.mockImplementation(() => {
      throw cause
    })
    expect(await exec.run()).toMatchObject({
      status: 'faulted',
      fault: { source: 'execute', cause },
      exit: null,
    })
    expect(exec.execute).toHaveBeenCalledTimes(1)
    expect(exec.dispose).toHaveBeenCalledTimes(1)
  })
})

describe('进展、用量和退出', () => {
  test('流消费解除退出背压，重建交错文本、推理和工具参数', async () => {
    const exit = deferred()
    const part = {
      type: 'tool-call',
      modelCallId: 'proposed',
      toolName: 'read',
      argumentsText: '{"pa',
    } as const
    const result = {
      ...completed,
      finishReason: 'tool-calls',
      response: {
        role: 'assistant',
        content: [
          { type: 'text', text: ' 你好😀' },
          { type: 'reasoning', text: '推理内容' },
          { ...part, argumentsText: '{"path":"file"}' },
        ],
      },
    } satisfies ModelResult
    const model = fakeModel({
      events: (async function* (): AsyncIterable<ModelEvent> {
        yield {
          type: 'part/started',
          index: 0,
          part: { type: 'text', text: '' },
        }
        yield {
          type: 'part/started',
          index: 1,
          part: { type: 'reasoning', text: '推理' },
        }
        yield { type: 'part/started', index: 2, part }
        yield { type: 'part/delta', index: 0, delta: ' 你好\uD83D' }
        yield { type: 'part/delta', index: 2, delta: 'th":"file"}' }
        yield { type: 'part/delta', index: 1, delta: '内容' }
        yield { type: 'part/delta', index: 0, delta: '\uDE00' }
        yield settled(result)
        exit.resolve()
      })(),
      finished: exit.promise,
    })
    const report = await model.run()
    expect(report).toMatchObject({
      status: 'completed',
      result,
      exit: { status: 'fulfilled' },
      disposal: { status: 'fulfilled' },
    })
    expect(report.result).not.toBe(result)
    expect(Object.isFrozen(report.result?.response.content[2])).toBe(true)
  })

  test.each(['failed', 'cancelled'] as const)(
    '保留明确 %s 的回复与未知用量字段',
    async (status) => {
      const part = {
        type: 'tool-call',
        modelCallId: 'partial',
        toolName: 'read',
        argumentsText: '{',
      } as const
      const result = {
        status,
        response: { role: 'assistant', content: [part] },
        usage: { ...usage, inputTokens: null },
        providerRequestId: null,
        error:
          status === 'failed'
            ? {
                code: 'MODEL_RATE_LIMITED',
                message: '请求受限',
                retryAfterMs: 25,
              }
            : null,
      } as ModelResult
      const model = fakeModel({
        events: events(
          { type: 'part/started', index: 0, part },
          settled(result),
        ),
        finished: Promise.resolve(),
      })
      const report = await model.run()
      expect(report.status).toBe(status)
      expect(report.result).toEqual(result)
      expect(report.fault).toBeNull()
      expect(model.execute).toHaveBeenCalledTimes(1)
    },
  )

  test.each([
    ['提前 EOF', [], false],
    ['重复 settled', [settled(), settled()], true],
    [
      '末尾之后有增量',
      [settled(), { type: 'part/delta', index: 0, delta: 'x' }],
      true,
    ],
    [
      '未打开便追加',
      [{ type: 'part/delta', index: 0, delta: 'x' }, settled()],
      false,
    ],
    [
      '块顺序缺号',
      [
        { type: 'part/started', index: 1, part: { type: 'text', text: 'x' } },
        settled(),
      ],
      false,
    ],
    [
      '未重建的回复',
      [
        settled({
          ...completed,
          response: {
            role: 'assistant',
            content: [{ type: 'text', text: 'x' }],
          },
        }),
      ],
      false,
    ],
    [
      '工具结束缺少提议',
      [settled({ ...completed, finishReason: 'tool-calls' })],
      false,
    ],
    [
      '缓存用量超过总量',
      [
        settled({
          ...completed,
          usage: { ...usage, cacheReadInputTokens: 101 },
        }),
      ],
      false,
    ],
    [
      '不安全整数用量',
      [
        settled({
          ...completed,
          usage: { ...usage, outputTokens: Number.MAX_SAFE_INTEGER + 1 },
        }),
      ],
      false,
    ],
  ] satisfies [string, ModelEvent[], boolean][])(
    '%s 触发协议失败并收尾',
    async (_label, input, keptResult) => {
      const model = fakeModel({
        events: events(...input),
        finished: Promise.resolve(),
      })
      const report = await model.run()
      expect(report.status).toBe('faulted')
      expect(report.fault?.source).toBe('protocol')
      expect(report.result).toEqual(keptResult ? completed : null)
      expect(model.prepare.mock.calls[0]?.[0].signal.aborted).toBe(true)
      expect(model.turn.signal.aborted).toBe(false)
      expect(model.dispose).toHaveBeenCalledTimes(1)
    },
  )

  test('事件累计字节或块数超限立即取消，仍排空到原退出', async () => {
    const part = { type: 'text', text: '字' } as const
    for (const limit of [{ maxStreamBytes: 100 }, { maxParts: 1 }]) {
      const model = fakeModel({
        events: events(
          { type: 'part/started', index: 0, part },
          { type: 'part/started', index: 1, part },
          settled(),
        ),
        finished: Promise.resolve(),
      })
      Object.assign(model.options, limit)
      const report = await model.run()
      expect(report).toMatchObject({
        status: 'faulted',
        fault: { source: 'protocol' },
        result: null,
        exit: { status: 'fulfilled' },
      })
      expect(model.prepare.mock.calls[0]?.[0].signal.aborted).toBe(true)
    }
  })

  test('读流失败先中止本 attempt，等待原退出并保留释放失败', async () => {
    const streamError = new Error('流读取失败')
    const exitError = new Error('退出未确认')
    const disposalError = new Error('释放未确认')
    const exit = deferred()
    const aborted = deferred()
    const model = fakeModel({
      events: (async function* (): AsyncIterable<ModelEvent> {
        yield settled()
        throw streamError
      })(),
      finished: exit.promise,
    })
    model.prepare.mockImplementation(async ({ signal }) => {
      signal.addEventListener('abort', () => aborted.resolve(), { once: true })
      return model.handle
    })
    model.dispose.mockRejectedValue(disposalError)
    const running = model.run()
    await aborted.promise
    expect(model.dispose).not.toHaveBeenCalled()
    exit.reject(exitError)
    const report = await running
    expect(report).toMatchObject({
      status: 'faulted',
      result: completed,
      fault: { source: 'stream', cause: streamError },
      exit: { status: 'rejected', cause: exitError },
      disposal: { status: 'rejected', cause: disposalError },
    })
  })

  test('退出先失败时及时取消，继续消费依赖信号才能结束的流', async () => {
    const exit = deferred()
    const aborted = deferred()
    const cause = new Error('退出失败')
    const model = fakeModel({
      events: (async function* (): AsyncIterable<ModelEvent> {
        exit.reject(cause)
        await aborted.promise
        yield settled()
      })(),
      finished: exit.promise,
    })
    model.prepare.mockImplementation(async ({ signal }) => {
      signal.addEventListener('abort', () => aborted.resolve(), { once: true })
      return model.handle
    })
    expect(await model.run()).toMatchObject({
      status: 'faulted',
      result: completed,
      fault: { source: 'exit', cause },
    })
  })
})

describe('取消与原资源 ownership', () => {
  test('已取消的 attempt 或 Turn 都不调用 prepare', async () => {
    for (const target of ['attempt', 'turn'] as const) {
      const model = fakeModel()
      model[target].abort(new Error('不透传'))
      expect(await model.run()).toMatchObject({
        status: 'cancelled',
        fault: null,
        request: null,
        result: null,
        exit: null,
        disposal: null,
      })
      expect(model.prepare).not.toHaveBeenCalled()
    }
  })

  test('取消准备后仍等待晚到句柄和它的释放，零组装或派发', async () => {
    const ready = deferred<PreparedModelCall>()
    const disposing = deferred()
    const disposal = deferred()
    const model = fakeModel()
    model.prepare.mockImplementation(() => ready.promise)
    model.dispose.mockImplementation(async () => {
      disposing.resolve()
      await disposal.promise
    })
    const running = model.run()
    const returned = mock(() => {})
    void running.then(returned)
    model.turn.abort()
    expect(model.prepare.mock.calls[0]?.[0].signal.aborted).toBe(true)
    expect(model.attempt.signal.aborted).toBe(false)
    await Promise.resolve()
    expect(returned).not.toHaveBeenCalled()
    ready.resolve(model.handle)
    await disposing.promise
    expect(returned).not.toHaveBeenCalled()
    expect(model.assembleRequest).not.toHaveBeenCalled()
    expect(model.execute).not.toHaveBeenCalled()
    disposal.resolve()
    expect(await running).toMatchObject({
      status: 'cancelled',
      disposal: { status: 'fulfilled' },
    })
  })

  test('准备因取消拒绝时不返回源 signal 的原因', async () => {
    const model = fakeModel()
    model.prepare.mockImplementation(async ({ signal }) => {
      await new Promise<void>((resolve) =>
        signal.addEventListener('abort', () => resolve(), { once: true }),
      )
      throw signal.reason
    })
    const running = model.run()
    model.attempt.abort(new Error('仅保留在调用者'))
    expect(await running).toMatchObject({
      status: 'cancelled',
      fault: null,
      disposal: null,
    })
  })

  test('等待原记录确认期间取消，确认后只释放准备句柄', async () => {
    const recording = deferred()
    const committed = deferred()
    const model = fakeModel()
    model.recordRequest.mockImplementation(async () => {
      recording.resolve()
      await committed.promise
    })
    const running = model.run()
    await recording.promise
    model.attempt.abort()
    expect(model.dispose).not.toHaveBeenCalled()
    committed.resolve()
    expect(await running).toMatchObject({
      status: 'cancelled',
      request: { call: { attempt: 2 } },
      result: null,
      disposal: { status: 'fulfilled' },
    })
    expect(model.execute).not.toHaveBeenCalled()
  })

  test('组装中取消会丢弃晚到快照，等待后释放原准备句柄', async () => {
    const assembling = deferred()
    const assembled = deferred()
    const model = fakeModel()
    model.assembleRequest.mockImplementation(async (call, configuration) => {
      assembling.resolve()
      await assembled.promise
      return { call, configuration, input: model.input }
    })
    const running = model.run()
    await assembling.promise
    model.turn.abort()
    expect(model.assembleRequest.mock.calls[0]?.[2].aborted).toBe(true)
    expect(model.dispose).not.toHaveBeenCalled()
    assembled.resolve()
    expect(await running).toMatchObject({
      status: 'cancelled',
      request: null,
      disposal: { status: 'fulfilled' },
    })
    expect(model.recordRequest).not.toHaveBeenCalled()
    expect(model.execute).not.toHaveBeenCalled()
  })

  test('原流和退出均已结束时，准备释放失败仍阻止正常继续', async () => {
    const model = fakeModel()
    const cause = new Error('准备租约释放未确认')
    model.dispose.mockRejectedValue(cause)
    expect(await model.run()).toMatchObject({
      status: 'faulted',
      result: completed,
      fault: { source: 'dispose', cause },
      exit: { status: 'fulfilled' },
      disposal: { status: 'rejected', cause },
    })
  })

  test('取消后晚到成功只保留计量证据，原退出先到也要等待 EOF 和释放', async () => {
    const reading = deferred()
    const eof = deferred()
    const exit = deferred()
    const disposing = deferred()
    const disposal = deferred()
    const model = fakeModel({
      events: (async function* (): AsyncIterable<ModelEvent> {
        reading.resolve()
        await eof.promise
        yield settled()
      })(),
      finished: exit.promise,
    })
    model.dispose.mockImplementation(async () => {
      disposing.resolve()
      await disposal.promise
    })
    const running = model.run()
    const returned = mock(() => {})
    void running.then(returned)
    await reading.promise
    model.attempt.abort()
    exit.resolve()
    await Promise.resolve()
    expect(model.turn.signal.aborted).toBe(false)
    expect(model.dispose).not.toHaveBeenCalled()
    expect(returned).not.toHaveBeenCalled()
    eof.resolve()
    await disposing.promise
    expect(returned).not.toHaveBeenCalled()
    disposal.resolve()
    expect(await running).toMatchObject({
      call: { modelRequestId: 'logical-request', attempt: 2 },
      status: 'cancelled',
      result: completed,
      fault: null,
      exit: { status: 'fulfilled' },
      disposal: { status: 'fulfilled' },
    })
  })
})
