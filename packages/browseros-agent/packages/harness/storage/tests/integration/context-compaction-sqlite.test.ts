/** 真实文件库检验压缩检查点的持久性、范围和原身份核对。 */
import { Database } from 'bun:sqlite'
import { expect, mock, test } from 'bun:test'
import {
  contextCheckpointRevision,
  contextDigest,
} from '@browseros/harness-context/data'
import type { DriverExecutionRequest } from '@browseros/harness-core-api/execution-driver'
import type {
  ContextAssemblyRequest,
  ContextCompactionCheckpoint,
  ContextHistorySnapshot,
} from '@browseros/harness-core-api/ports/context'
import type {
  ModelResult,
  ModelService,
  PreparedModelCall,
} from '@browseros/harness-core-api/ports/model'
import type { HarnessPersistence } from '@browseros/harness-core-api/ports/persistence'
import type { TurnBudgetLimits } from '@browseros/harness-protocol/app/turn'
import type { SqliteStorageOptions } from '@browseros/harness-storage/api'
import { createSqliteStorage } from '@browseros/harness-storage/create-sqlite-storage'
import { createCompactionService } from '../../../compaction/src/service'
import {
  CONTEXT_ASSEMBLY_REVISION,
  createContextService,
} from '../../../context/src/service'
import { createHookRegistry } from '../../../core/src/hooks/hook-registry'
import type { HookMap } from '../../../core/src/hooks/hook-types'
import {
  type RunCompactionDependencies,
  type RunCompactionRequest,
  runCompaction,
} from '../../../core/src/loop/run-compaction'
import {
  type RunModelStepRequest,
  runModelStep,
} from '../../../core/src/loop/run-model-step'
import { createModelExecutionLedger } from '../../../core/src/persistence/model-execution-ledger'
import { UnconfirmedRunExitError } from '../../../core/src/runtime/run-exit'
import {
  bootCore,
  caller,
  requireSuccess,
  scope,
  shutdownCore,
  sqliteOptions,
  withSqliteFile,
} from '../fixtures/core-sqlite-harness'

const host = 'compaction-host'
const readScope = scope(host, 'read')
const writeScope = scope(host, 'write')

/** 从真实接纳及结算读取可压缩的原输入。摘要回调由测试注入。 */
async function openHistory(
  path: string,
  resolveAccess?: SqliteStorageOptions['resolveAccess'],
) {
  const options = sqliteOptions(path, host)
  const storage = await createSqliteStorage({
    ...options,
    resolveAccess: resolveAccess ?? options.resolveAccess,
  })
  const { persistence } = storage
  const active = Promise.withResolvers<DriverExecutionRequest<'native-loop'>>()
  const stop = Promise.withResolvers<void>()
  const core = bootCore(host, persistence, {
    execute: (request) => {
      const first = request.input.input[0]
      const live = first?.type === 'text' && first.text === '当前用户输入'
      if (live) active.resolve(request)
      const finished = live ? stop.promise : Promise.resolve()
      return {
        events: (async function* () {
          await finished
          yield {
            type: 'settled',
            result: {
              status: 'completed',
              error: null,
              indeterminateInvocationIds: [],
            },
          } as const
        })(),
        finished,
      }
    },
    interrupt: async () => 'requested',
  })
  const close = () => {
    stop.resolve()
    return shutdownCore(core, storage.owner)
  }
  try {
    await core.start()
    const who = caller(host)
    const { thread } = requireSuccess(
      await core.facade.createThread(who, { title: '压缩检查点' }),
    )
    const { threadId } = thread
    const ledger = createModelExecutionLedger(persistence, { now: Date.now })
    const readHistory = (limit = 32) =>
      ledger.readHistory(readScope, threadId, limit)
    async function appendSettled(clientRequestId: string, text: string) {
      requireSuccess(
        await core.facade.startTurn(who, {
          threadId,
          clientRequestId,
          input: [{ type: 'text', text }],
        }),
      )
      const deadline = performance.now() + 3_000
      do {
        const history = await readHistory()
        if (history?.activeInput === null && history.units.length > 0)
          return history
        await Bun.sleep(5)
      } while (performance.now() < deadline)
      throw new Error('未读到已结算的原历史')
    }
    const history = await appendSettled(
      'compaction-fixture',
      '真实原输入'.repeat(100),
    )
    async function startActive(budget?: TurnBudgetLimits) {
      requireSuccess(
        await core.facade.startTurn(who, {
          threadId,
          clientRequestId: 'active-compaction',
          input: [{ type: 'text', text: '当前用户输入' }],
          ...(budget === undefined ? {} : { budget }),
        }),
      )
      return active.promise
    }
    return {
      persistence,
      history,
      threadId,
      readHistory,
      close,
      startActive,
      appendSettled,
    }
  } catch (error) {
    await close()
    throw error
  }
}

async function withHistory(
  run: (
    fixture: Awaited<ReturnType<typeof openHistory>>,
    path: string,
  ) => Promise<void>,
  resolveAccess?: SqliteStorageOptions['resolveAccess'],
) {
  await withSqliteFile(async (path) => {
    const fixture = await openHistory(path, resolveAccess)
    try {
      await run(fixture, path)
    } finally {
      await fixture.close()
    }
  })
}

function buildCandidate(history: ContextHistorySnapshot, compactionId: string) {
  const [first] = history.units
  if (first === undefined) throw new Error('缺少待压缩历史')
  return createCompactionService().compact({
    history,
    plan: {
      boundary: history.boundary,
      unitIds: [first.unitId],
      targetInputTokens: 50,
    },
    compactionId,
    signal: new AbortController().signal,
    runModel: async () => ({
      status: 'completed',
      finishReason: 'stop',
      response: {
        role: 'assistant',
        content: [{ type: 'text', text: '内部摘要😀' }],
      },
      usage: {
        inputTokens: 15,
        outputTokens: 4,
        cacheReadInputTokens: null,
        reasoningOutputTokens: null,
      },
      providerRequestId: null,
      error: null,
    }),
  })
}

function insert(
  persistence: HarnessPersistence,
  checkpoint: ContextCompactionCheckpoint,
) {
  return persistence.write(writeScope, async (tx) => {
    const inserted = await tx.contextCompactions.insert(checkpoint)
    return { action: inserted ? 'commit' : 'rollback', value: inserted }
  })
}

const modelSettings = {
  maxOutputTokens: 80,
  temperature: null,
  stop: [],
  reasoningEffort: null,
} as const
const capabilities = {
  contextWindowTokens: 8192,
  maxOutputTokens: 400,
  reasoning: true,
  toolCalls: true,
}
const reply = {
  status: 'completed',
  finishReason: 'stop',
  error: null,
  providerRequestId: 'fake-summary',
  response: {
    role: 'assistant',
    content: [{ type: 'text', text: '保留已确认的事实' }],
  },
  usage: {
    inputTokens: 1000,
    outputTokens: 30,
    cacheReadInputTokens: null,
    reasoningOutputTokens: null,
  },
} as const satisfies ModelResult
const modelLimits = {
  maxRequestBytes: 8192,
  maxStreamBytes: 8192,
  maxParts: 16,
}

/** 只替换模型提供方，监督、接纳和用量结算都使用生产实现。 */
function fakeSummaryModel(
  beforeReply?: () => Promise<void>,
  summaryText: string = reply.response.content[0].text,
) {
  const result = {
    ...reply,
    response: {
      ...reply.response,
      content: [{ type: 'text', text: summaryText }],
    },
  } as const satisfies ModelResult
  const execute = mock<PreparedModelCall['execute']>(() => ({
    events: (async function* () {
      yield {
        type: 'part/started',
        index: 0,
        part: result.response.content[0],
      } as const
      await beforeReply?.()
      yield { type: 'settled', result } as const
    })(),
    finished: Promise.resolve(),
  }))
  const prepare = mock<ModelService['prepare']>(async (request) => ({
    configuration: {
      model: request.model,
      settings: request.settings,
      capabilities,
      adapterId: 'fake',
      adapterRevision: '1',
    },
    execute,
    dispose: async () => {},
  }))
  return { prepare, execute }
}

async function prepareCompaction(
  fixture: Awaited<ReturnType<typeof openHistory>>,
  beforeReply?: () => Promise<void>,
  summaryText?: string,
  budget?: TurnBudgetLimits,
) {
  const active = await fixture.startActive(budget)
  const history = await fixture.readHistory()
  if (history === null) throw new Error('当前 Turn 缺少原历史')
  const controller = new AbortController()
  const clock = { now: Date.now }
  const estimateTokens: RunCompactionDependencies['estimateTokens'] = async (
    request,
  ) => {
    const tokens = JSON.stringify(request.input).length
    return {
      estimatorId: 'fake',
      estimatorRevision: '1',
      estimatedTokens: tokens,
      upperBoundTokens: tokens,
    }
  }
  const contextService = createContextService({
    ...clock,
    estimateTokens,
    scheduleDeadline: () => () => {},
  })
  const model = fakeSummaryModel(beforeReply, summaryText)
  const assembly: ContextAssemblyRequest = {
    context: active.context,
    signal: controller.signal,
    history,
    call: {
      modelRequestId: 'pre-compaction',
      attempt: 1,
      purpose: { type: 'step', step: 2 },
    },
    turnConfiguration: active.configuration,
    model: {
      model: active.configuration.driver.model,
      settings: modelSettings,
      capabilities,
      adapterId: 'fake',
      adapterRevision: '1',
    },
    assemblyRevision: CONTEXT_ASSEMBLY_REVISION,
    instructions: [],
    data: [],
    tools: [],
    toolChoice: 'none',
    limits: {
      maxInputTokens: 480,
      maxInputBytes: 8192,
      maxMessages: 16,
      maxTools: 0,
      maxInstructionParts: 0,
      maxMetadataBytes: 8192,
    },
  }
  const initial = await contextService.assemble(assembly)
  if (initial.status !== 'compaction-required')
    throw new Error('测试历史应产生真实压缩候选')
  const assemble = mock(contextService.assemble)
  const authorizeAttempt = mock<
    NonNullable<RunCompactionDependencies['authorizeAttempt']>
  >(async () => true)
  const dependencies = {
    persistence: fixture.persistence,
    clock,
    model,
    context: { assemble },
    compaction: createCompactionService(),
    estimateTokens,
    authorizeAttempt,
  } satisfies RunCompactionDependencies
  const request = {
    scope: writeScope,
    assembly,
    initial,
    compactionId: 'core-checkpoint',
    summary: {
      model: assembly.model.model,
      settings: modelSettings,
      modelRequestId: 'auxiliary-summary',
      ...modelLimits,
    },
    nextModelRequestId: 'post-compaction',
    maxHistoryRecords: 32,
  } satisfies RunCompactionRequest
  const target = {
    execution: active.context.execution,
    call: {
      modelRequestId: request.summary.modelRequestId,
      attempt: 1,
      purpose: { type: 'compaction' },
    },
  } as const
  return { request, dependencies, model, assemble, target, controller }
}

function ordinaryStep(prepared: RunCompactionRequest): RunModelStepRequest {
  const {
    call: _call,
    history: _history,
    model,
    ...assembly
  } = prepared.assembly
  return {
    scope: prepared.scope,
    step: prepared.assembly.call.purpose.step,
    settings: model.settings,
    modelLimits,
    maxHistoryRecords: prepared.maxHistoryRecords,
    assembly,
  }
}

test('原始记录超限时，普通步骤仍能用已提交摘要和当前输入派发', async () => {
  await withHistory(async (fixture) => {
    await fixture.appendSettled('history-2', '第二段原文'.repeat(50))
    await fixture.appendSettled('history-3', '第三段原文'.repeat(50))
    const h = await prepareCompaction(fixture)
    const committed = await runCompaction(h.dependencies, h.request)
    if (committed.status !== 'committed') throw new Error('缺少已提交的摘要')
    expect(committed.checkpoint.coveredUnitIds).toHaveLength(3)

    const limit = 2
    await expect(
      fixture.persistence.read(readScope, (view) =>
        view.modelAttempts.history(fixture.threadId, limit),
      ),
    ).rejects.toThrow('读取上限')
    await expect(fixture.readHistory(limit - 1)).rejects.toThrow('读取上限')
    const result = await runModelStep(
      {
        persistence: fixture.persistence,
        clock: h.dependencies.clock,
        context: h.dependencies.context,
        model: h.model,
        nextId: () => 'bounded-next-step',
      },
      { ...ordinaryStep(h.request), maxHistoryRecords: limit },
    )
    expect(result.status).toBe('attempted')
    if (result.status !== 'attempted') throw new Error('缺少普通模型步骤')
    expect(result.run.canContinue).toBe(true)
    const sent = h.model.execute.mock.calls.at(-1)?.[0]
    expect(sent?.call.modelRequestId).toBe('bounded-next-step')
    expect(sent?.input.messages).toEqual([
      committed.checkpoint.summary,
      { role: 'user', content: [{ type: 'text', text: '当前用户输入' }] },
    ])
  })
})

test.each([
  ['一次压缩后可派发', undefined, 'attempted'],
  ['压缩一次仍需缩减', '部分'.repeat(100), 'compaction-required'],
] as const)('普通步骤释放原准备句柄再压缩 %s', async (_name, text, status) => {
  await withHistory(async (fixture) => {
    const h = await prepareCompaction(fixture, undefined, text, {
      maxOutputTokens: 100,
    })
    const ids = ['before-summary', 'after-summary', 'step-summary']
    let precheckDisposed = false
    const model: ModelService = {
      async prepare(request) {
        const handle = await h.model.prepare(request)
        if (request.call.modelRequestId !== 'before-summary') {
          expect(precheckDisposed).toBe(true)
          return handle
        }
        return {
          ...handle,
          async dispose() {
            await handle.dispose()
            precheckDisposed = true
          },
        }
      },
    }
    const result = await runModelStep(
      {
        ...h.dependencies,
        model,
        nextId: (kind) =>
          kind === 'compaction' ? 'step-checkpoint' : (ids.shift() ?? ''),
        compaction: {
          service: h.dependencies.compaction,
          estimateTokens: h.dependencies.estimateTokens,
          maxCompactions: 1,
          summary: h.request.summary,
        },
      },
      ordinaryStep(h.request),
    )
    expect(result.status).toBe(status)
    expect(
      h.model.prepare.mock.calls.map(([request]) => [
        request.call.modelRequestId,
        request.call.purpose,
        request.settings.maxOutputTokens,
      ]),
    ).toEqual([
      ['before-summary', { type: 'step', step: 2 }, 80],
      ['step-summary', { type: 'compaction' }, 80],
      ['after-summary', { type: 'step', step: 2 }, 70],
    ])
    const sent = h.model.execute.mock.calls.map(([snapshot]) => snapshot)
    expect(sent.map(({ call }) => call.modelRequestId)).toEqual(
      status === 'attempted'
        ? ['step-summary', 'after-summary']
        : ['step-summary'],
    )
    if (result.status === 'attempted') {
      expect(result.run.canContinue).toBe(true)
      expect(result.snapshot?.request).toEqual(sent[1])
      expect(
        result.snapshot?.request.input.messages[0]?.content,
      ).toContainEqual({
        type: 'text',
        text: reply.response.content[0].text,
      })
    }
  })
})

test('普通步骤跨真实压缩只运行一次步骤 Hook，主请求按摘要扣减后的余额收紧', async () => {
  await withHistory(async (fixture) => {
    const h = await prepareCompaction(fixture, undefined, undefined, {
      maxOutputTokens: 100,
    })
    const { context, turnConfiguration } = h.request.assembly
    const hooks = createHookRegistry({
      hostEpoch: host,
      maxRegistrations: 4,
      maxPendingObservers: 2,
    })
    const content = [{ type: 'text', text: '当前步骤事实' }] as const
    const contribute = mock(() => [
      { content, revision: 'step-fact-v1', digest: contextDigest(content) },
    ])
    hooks.register(
      {
        hookName: 'context/assemble',
        handlerId: 'step-source',
        ownerId: 'test',
        scopeId: turnConfiguration.agent.agentDefinitionId,
        profileId: context.principal.profileId,
        capabilities: [],
        priority: 0,
        timeoutMs: 1000,
      },
      contribute,
    )
    const prepare = mock<HookMap['model/prepare-request']>(({ settings }) => ({
      ...settings,
      maxOutputTokens: 75,
      stop: ['步骤结束'],
    }))
    hooks.register(
      {
        hookName: 'model/prepare-request',
        handlerId: 'step-settings',
        ownerId: 'test',
        scopeId: turnConfiguration.agent.agentDefinitionId,
        profileId: context.principal.profileId,
        capabilities: [],
        priority: 0,
        timeoutMs: 1000,
      },
      prepare,
    )
    const lease = hooks.captureTurn(context.signal)
    lease.bind(context, turnConfiguration.agent.agentDefinitionId)
    const ids = ['prechecked', 'reassembled', 'summary']
    const step = ordinaryStep(h.request)
    try {
      const result = await runModelStep(
        {
          ...h.dependencies,
          stepHooks: hooks,
          nextId: (kind) =>
            kind === 'compaction'
              ? 'context-hook-checkpoint'
              : (ids.shift() ?? ''),
          compaction: {
            service: h.dependencies.compaction,
            estimateTokens: h.dependencies.estimateTokens,
            maxCompactions: 1,
            summary: h.request.summary,
          },
        },
        {
          ...step,
          settings: { ...step.settings, maxOutputTokens: 120 },
          assembly: {
            ...step.assembly,
            limits: { ...step.assembly.limits, maxInputTokens: 560 },
          },
        },
      )
      if (result.status !== 'attempted') throw new Error(JSON.stringify(result))
      expect(result.run.canContinue).toBe(true)
      expect(contribute).toHaveBeenCalledTimes(1)
      expect(prepare).toHaveBeenCalledTimes(1)
      expect(prepare.mock.calls[0]?.[0].settings.maxOutputTokens).toBe(100)
      expect(
        h.model.prepare.mock.calls.map(([request]) => [
          request.call.purpose.type,
          request.settings.maxOutputTokens,
          request.settings.stop,
        ]),
      ).toEqual([
        ['step', 75, ['步骤结束']],
        ['compaction', 80, []],
        ['step', 70, ['步骤结束']],
      ])
      expect(h.assemble.mock.calls.length).toBeGreaterThanOrEqual(3)
      const first = h.assemble.mock.calls[0]?.[0].data ?? []
      expect(first).toHaveLength(1)
      for (const [assembly] of h.assemble.mock.calls)
        expect(assembly.data).toEqual(first)
      const dispatched = h.model.execute.mock.calls.map(([request]) => request)
      expect(dispatched.map(({ call }) => call.purpose.type)).toEqual([
        'compaction',
        'step',
      ])
      expect(JSON.stringify(dispatched[0]?.input)).not.toContain(
        content[0].text,
      )
      expect(dispatched[1]?.input.messages[0]?.content).toContainEqual(
        content[0],
      )
      expect(dispatched[1]?.configuration.settings.maxOutputTokens).toBe(70)
      expect(result.snapshot?.request).toEqual(dispatched[1])
      const checkpoint = await fixture.persistence.read(readScope, (view) =>
        view.contextCompactions.list(context.execution.threadId, 4),
      )
      expect(checkpoint).toHaveLength(1)
    } finally {
      lease.dispose()
      await hooks.drain()
    }
  })
})

test('普通请求组装后历史 revision 改变，即使同一事件水位也零派发', async () => {
  await withHistory(async (fixture) => {
    const h = await prepareCompaction(fixture)
    const request = ordinaryStep(h.request)
    const ledger = createModelExecutionLedger(
      fixture.persistence,
      h.dependencies.clock,
    )
    const { context, signal } = request.assembly
    const {
      compaction: _compaction,
      estimateTokens: _estimateTokens,
      ...dependencies
    } = h.dependencies
    const previous = fakeSummaryModel()
    const result = await runModelStep(
      {
        ...dependencies,
        nextId: () => 'stale-ordinary',
        context: {
          async assemble(assembly) {
            const ready = await h.assemble(assembly)
            if (ready.status !== 'ready')
              throw new Error('测试需要已组装的请求')
            // 另一笔普通模型账本结算推进历史 revision，无需发布公共事件。
            const prior = await ledger.run(
              writeScope,
              previous,
              {
                context,
                signal,
                call: {
                  modelRequestId: 'prior-ordinary',
                  attempt: 1,
                  purpose: { type: 'step', step: 1 },
                },
                model: assembly.model.model,
                settings: assembly.model.settings,
              },
              {
                ...modelLimits,
                assembleRequest: async (call, configuration) => ({
                  ...ready.snapshot.request,
                  call,
                  configuration,
                }),
              },
            )
            expect(prior.canContinue).toBe(true)
            return ready
          },
        },
      },
      {
        ...request,
        assembly: {
          ...request.assembly,
          limits: { ...request.assembly.limits, maxInputTokens: 4096 },
        },
      },
    )
    expect(h.model.execute).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      status: 'attempted',
      run: { admission: 'rolled-back', canContinue: false },
    })
    const current = await fixture.readHistory()
    expect(current?.boundary.throughSeq).toBe(
      h.request.assembly.history.boundary.throughSeq,
    )
    expect(current?.boundary.revision).not.toBe(
      h.request.assembly.history.boundary.revision,
    )
  })
})

test('Core 监督辅助摘要，将同一请求和用量落盘后提交并重新计量', async () => {
  await withHistory(async (fixture) => {
    const h = await prepareCompaction(fixture)
    const result = await runCompaction(h.dependencies, h.request)
    if (result.status !== 'committed' || result.assembly?.status !== 'ready')
      throw new Error('应确认检查点并生成重新计量的输入', { cause: result })
    expect(h.model.execute).toHaveBeenCalledTimes(1)
    // 同一替换先试算，再从已提交历史重新组装。
    expect(h.assemble).toHaveBeenCalledTimes(2)
    const sent = h.model.execute.mock.calls[0]?.[0]
    expect(sent).toMatchObject({
      call: h.target.call,
      input: { tools: [], toolChoice: 'none' },
    })
    expect(h.dependencies.authorizeAttempt).toHaveBeenCalledTimes(1)
    expect(h.dependencies.authorizeAttempt.mock.calls[0]?.[2]).toEqual(sent)
    const stored = await fixture.persistence.read(readScope, (view) =>
      view.modelAttempts.read(h.target),
    )
    expect(stored?.request).toEqual(sent)
    expect(stored?.inputUpperBoundTokens).toBe(
      h.dependencies.authorizeAttempt.mock.calls[0]?.[3],
    )
    expect(stored?.settlement?.result?.usage).toEqual(reply.usage)
    const { checkpoint, assembly } = result
    expect(assembly.snapshot.request.call).toEqual({
      modelRequestId: 'post-compaction',
      attempt: 1,
      purpose: { type: 'step', step: 2 },
    })
    expect(assembly.snapshot.request.input.messages).toEqual([
      checkpoint.summary,
      { role: 'user', content: [{ type: 'text', text: '当前用户输入' }] },
    ])
    expect(
      assembly.snapshot.measurement.tokens.upperBoundTokens,
    ).toBeLessThanOrEqual(h.request.initial.plan.targetInputTokens)
    const history = await fixture.readHistory()
    expect(history?.units[0]?.sources).toEqual([
      { type: 'compaction', checkpoint },
    ])
    expect(history?.boundary).toEqual(assembly.snapshot.boundary)
    expect(history?.boundary.throughSeq).toBe(
      h.request.initial.plan.boundary.throughSeq,
    )
    expect(history?.boundary.revision).not.toBe(
      h.request.initial.plan.boundary.revision,
    )
    expect(
      await fixture.persistence.read(readScope, (view) =>
        view.contextCompactions.read(checkpoint),
      ),
    ).toEqual(checkpoint)
    const { threadId, throughSeq, projectorVersion } = checkpoint.source
    const projection = await fixture.persistence.read(readScope, async (view) =>
      view.inspection?.context({ threadId, throughSeq }, throughSeq, false),
    )
    expect(projection?.checkpoints).toContainEqual({
      sourceThroughSeq: throughSeq,
      projectorVersion,
    })
    expect(JSON.stringify(projection)).not.toContain(
      JSON.stringify(checkpoint.summary),
    )
    expect(JSON.stringify(projection)).not.toMatch(
      /checkpoint_json|coveredUnitIds|当前用户输入|"summary":/,
    )
  })
})

test('辅助摘要用完累计模型次数后，普通步骤零派发', async () => {
  await withHistory(async (fixture) => {
    const h = await prepareCompaction(fixture, undefined, undefined, {
      maxModelAttempts: 1,
    })
    const result = await runCompaction(h.dependencies, h.request)
    if (result.status !== 'committed' || result.assembly?.status !== 'ready')
      throw new Error('应取得压缩后的普通步骤快照')

    const { snapshot } = result.assembly
    const { context, signal } = h.request.assembly
    const { call, configuration } = snapshot.request
    const ledger = createModelExecutionLedger(
      fixture.persistence,
      h.dependencies.clock,
    )
    const main = fakeSummaryModel()
    const run = await ledger.run(
      writeScope,
      main,
      {
        context,
        signal,
        call,
        model: configuration.model,
        settings: configuration.settings,
      },
      {
        ...modelLimits,
        assembleRequest: async () => snapshot.request,
        inputUpperBoundTokens: () =>
          snapshot.measurement.tokens.upperBoundTokens,
      },
    )
    // 实际摘要和普通请求通过同一账本核对次数。
    expect(h.model.execute).toHaveBeenCalledTimes(1)
    expect(run).toMatchObject({
      admission: 'rolled-back',
      settlement: null,
      canContinue: false,
    })
    expect(main.execute).not.toHaveBeenCalled()
    expect(
      await fixture.persistence.read(readScope, (view) =>
        view.modelAttempts.read({ execution: context.execution, call }),
      ),
    ).toBeNull()
  })
})

test('摘要增大输入时保留原有效历史并结算辅助用量', async () => {
  await withHistory(async (fixture) => {
    const h = await prepareCompaction(fixture, undefined, 'summary'.repeat(100))
    expect(await runCompaction(h.dependencies, h.request)).toEqual({
      status: 'ineffective',
    })
    expect(h.assemble).toHaveBeenCalledTimes(1)
    const trial = await (h.assemble.mock.results[0]?.value as
      | ReturnType<typeof h.assemble>
      | undefined)
    if (trial?.status !== 'compaction-required') throw new Error('试算仍须压缩')
    expect(trial.measurement.tokens.upperBoundTokens).toBeGreaterThan(
      h.request.initial.measurement.tokens.upperBoundTokens ?? Infinity,
    )
    expect(h.model.execute).toHaveBeenCalledTimes(1)
    const settled = await fixture.persistence.read(readScope, (view) =>
      view.modelAttempts.read(h.target),
    )
    expect(settled?.settlement?.result?.usage).toEqual(reply.usage)
    expect(await fixture.readHistory()).toEqual(h.request.assembly.history)
    expect(
      await fixture.persistence.read(readScope, (view) =>
        view.contextCompactions.list(fixture.threadId, 2),
      ),
    ).toEqual([])
  })
})

test('摘要释放部分容量时仍可提交并返回重新计量的后续计划', async () => {
  await withHistory(async (fixture) => {
    const h = await prepareCompaction(fixture, undefined, '部分'.repeat(100))
    const result = await runCompaction(h.dependencies, h.request)
    if (
      result.status !== 'committed' ||
      result.assembly?.status !== 'compaction-required'
    )
      throw new Error('有容量进展的摘要应提交并返回后续计划', { cause: result })
    const { plan, measurement } = h.request.initial
    expect(result.assembly.measurement.tokens.upperBoundTokens).toBeLessThan(
      measurement.tokens.upperBoundTokens ?? 0,
    )
    expect(result.assembly.measurement.tokens.upperBoundTokens).toBeGreaterThan(
      plan.targetInputTokens,
    )
    expect(h.assemble).toHaveBeenCalledTimes(2)
    expect((await fixture.readHistory())?.boundary).toEqual(
      result.assembly.plan.boundary,
    )
  })
})

test('同一事件水位的普通模型历史在摘要期间改变时拒绝提交', async () => {
  await withHistory(async (fixture) => {
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const h = await prepareCompaction(fixture, async () => {
      entered.resolve()
      await release.promise
    })
    const running = runCompaction(h.dependencies, h.request)
    try {
      await Promise.race([
        entered.promise,
        running.then(() => {
          throw new Error('摘要过早结束')
        }),
      ])
      const { context } = h.request.assembly
      const other = await createModelExecutionLedger(fixture.persistence, {
        now: Date.now,
      }).run(
        writeScope,
        fakeSummaryModel(),
        {
          context,
          model: h.request.assembly.model.model,
          settings: modelSettings,
          signal: new AbortController().signal,
          call: {
            modelRequestId: 'ordinary-new-evidence',
            attempt: 1,
            purpose: { type: 'step', step: 1 },
          },
        },
        {
          ...modelLimits,
          assembleRequest: async (call, configuration) => ({
            call,
            configuration,
            input: {
              instructions: [],
              messages: [],
              tools: [],
              toolChoice: 'none',
            },
          }),
        },
      )
      expect(other.canContinue).toBe(true)
      const current = await fixture.readHistory()
      expect(current?.boundary.throughSeq).toBe(
        h.request.initial.plan.boundary.throughSeq,
      )
      expect(current?.boundary.revision).not.toBe(
        h.request.initial.plan.boundary.revision,
      )
    } finally {
      release.resolve()
    }
    expect(await running).toEqual({ status: 'stale' })
    expect(h.assemble).toHaveBeenCalledTimes(1)
    expect(
      await fixture.persistence.read(readScope, (view) =>
        view.contextCompactions.list(fixture.threadId, 2),
      ),
    ).toEqual([])
  })
})

test.each(['丢失确认但已提交', '丢失确认且未观察到', '已提交后取消'] as const)(
  '处理检查点写入收尾%s，摘要和写入各执行一次',
  async (observed) => {
    await withHistory(async (fixture) => {
      const h = await prepareCompaction(fixture)
      let staged = 0
      const persistence: HarnessPersistence = {
        read: fixture.persistence.read,
        async write(scope, work, options) {
          let checkpointWrite = false
          const result = await fixture.persistence.write(
            scope,
            async (tx) => {
              const decision = await work({
                ...tx,
                contextCompactions: {
                  ...tx.contextCompactions,
                  insert: async (checkpoint) => {
                    checkpointWrite = true
                    staged++
                    return tx.contextCompactions.insert(checkpoint)
                  },
                },
              })
              return checkpointWrite && observed === '丢失确认且未观察到'
                ? { ...decision, action: 'rollback' }
                : decision
            },
            options,
          )
          if (!checkpointWrite) return result
          if (observed === '已提交后取消') {
            expect(result.status).toBe('committed')
            h.controller.abort('提交后取消')
            return result
          }
          expect(result.status).toBe(
            observed === '丢失确认但已提交' ? 'committed' : 'rolled-back',
          )
          return { status: 'indeterminate', cause: new Error('丢失确认') }
        },
      }
      const result = await runCompaction(
        { ...h.dependencies, persistence },
        h.request,
      )
      expect(h.model.execute).toHaveBeenCalledTimes(1)
      expect(staged).toBe(1)
      if (observed === '丢失确认但已提交')
        expect(result).toMatchObject({
          status: 'committed',
          assembly: { status: 'ready' },
        })
      else if (observed === '丢失确认且未观察到') {
        expect(result).toMatchObject({
          status: 'indeterminate',
          checkpoint: { compactionId: 'core-checkpoint' },
        })
        expect(h.assemble).toHaveBeenCalledTimes(1)
      } else {
        if (result.status !== 'committed') throw new Error('已提交检查点丢失')
        expect(result.assembly).toBeNull()
        expect(result.reassemblyError).toMatchObject({ name: 'AbortError' })
        expect(h.assemble).toHaveBeenCalledTimes(1)
        expect(
          await fixture.persistence.read(readScope, (view) =>
            view.contextCompactions.read(result.checkpoint),
          ),
        ).toEqual(result.checkpoint)
      }
    })
  },
)

test('预算拒绝时辅助请求不接纳或派发', async () => {
  await withHistory(async (fixture) => {
    const h = await prepareCompaction(fixture)
    h.dependencies.authorizeAttempt.mockResolvedValue(false)
    await expect(runCompaction(h.dependencies, h.request)).rejects.toThrow(
      '模型账本尚未确认',
    )
    expect(h.dependencies.authorizeAttempt).toHaveBeenCalledTimes(1)
    expect(h.model.execute).not.toHaveBeenCalled()
    expect(
      await fixture.persistence.read(readScope, (view) =>
        view.modelAttempts.read(h.target),
      ),
    ).toBeNull()
    expect(h.assemble).not.toHaveBeenCalled()
  })
})

test('辅助请求缺少可验证 token 上界时不进入预算接纳', async () => {
  await withHistory(async (fixture) => {
    const h = await prepareCompaction(fixture)
    const estimateTokens: RunCompactionDependencies['estimateTokens'] =
      async () => ({
        estimatorId: 'fake',
        estimatorRevision: '1',
        estimatedTokens: 10,
        upperBoundTokens: null,
      })
    await expect(
      runCompaction({ ...h.dependencies, estimateTokens }, h.request),
    ).rejects.toThrow('辅助摘要未正常结束')
    expect(h.dependencies.authorizeAttempt).not.toHaveBeenCalled()
    expect(h.model.execute).not.toHaveBeenCalled()
    expect(h.assemble).not.toHaveBeenCalled()
  })
})

test('摘要期间取消仍结算晚到用量，原历史保持可读取', async () => {
  await withHistory(async (fixture) => {
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const h = await prepareCompaction(fixture, async () => {
      entered.resolve()
      await release.promise
    })
    const running = runCompaction(h.dependencies, h.request)
    try {
      await Promise.race([
        entered.promise,
        running.then(() => {
          throw new Error('摘要过早结束')
        }),
      ])
      h.controller.abort('操作取消')
    } finally {
      release.resolve()
    }
    await expect(running).rejects.toMatchObject({ name: 'AbortError' })
    const stored = await fixture.persistence.read(readScope, (view) =>
      view.modelAttempts.read(h.target),
    )
    expect(stored?.settlement).toMatchObject({
      status: 'cancelled',
      result: { usage: reply.usage },
    })
    expect(h.request.assembly.context.signal.aborted).toBe(false)
    expect(await fixture.readHistory()).toEqual(h.request.assembly.history)
    expect(h.assemble).not.toHaveBeenCalled()
  })
})

test('取消摘要时向原 Turn 保留模型准备句柄释放失败', async () => {
  await withHistory(async (fixture) => {
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const h = await prepareCompaction(fixture, async () => {
      entered.resolve()
      await release.promise
    })
    const cleanupError = new Error('摘要模型未确认释放准备句柄')
    const prepare: ModelService['prepare'] = async (request) => ({
      ...(await h.model.prepare(request)),
      async dispose() {
        throw cleanupError
      },
    })
    const running = runCompaction(
      { ...h.dependencies, model: { prepare } },
      h.request,
    )
    try {
      await Promise.race([entered.promise, running])
      h.controller.abort()
    } finally {
      release.resolve()
    }
    const outcome = await running.catch((error: unknown) => error)
    expect(outcome).toBeInstanceOf(UnconfirmedRunExitError)
    expect(outcome).toMatchObject({ errors: [cleanupError] })
    expect(await fixture.readHistory()).toEqual(h.request.assembly.history)
    expect(h.assemble).not.toHaveBeenCalled()
  })
})

test('提交确认丢失后重开文件，按原检查点身份点查且保留原事实', async () => {
  await withSqliteFile(async (path) => {
    const fixture = await openHistory(path)
    const { persistence, history, threadId } = fixture
    let checkpoint: ContextCompactionCheckpoint
    try {
      const candidate = await buildCandidate(history, 'original')
      checkpoint = candidate.checkpoint
      const writeThenLoseConfirmation = mock(async () => {
        const written = await persistence.write(writeScope, async (tx) => {
          expect(await tx.contextCompactions.insert(checkpoint)).toBe(true)
          expect(await tx.contextCompactions.read(checkpoint)).toEqual(
            checkpoint,
          )
          return { action: 'commit', value: true }
        })
        expect(written).toEqual({
          status: 'committed',
          value: true,
          events: [],
        })
        return {
          status: 'indeterminate',
          cause: new Error('测试丢弃提交确认'),
        } as const
      })
      expect((await writeThenLoseConfirmation()).status).toBe('indeterminate')
      expect(writeThenLoseConfirmation).toHaveBeenCalledTimes(1)
      expect(await fixture.readHistory()).toEqual(candidate.effectiveHistory)
      const raw = await persistence.read(readScope, (view) =>
        view.modelAttempts.history(threadId, 32),
      )
      const original = history.units[0]?.messages[0]
      if (original?.role !== 'user') throw new Error('缺少原用户输入')
      expect(raw?.inputs[0]?.content).toEqual(original.content)
    } finally {
      await fixture.close()
    }

    const newHost = 'compaction-reopened'
    const reopened = await createSqliteStorage(sqliteOptions(path, newHost))
    try {
      const lookup = scope(newHost, 'read')
      const found = await reopened.persistence.read(
        lookup,
        async ({ contextCompactions }) => {
          expect(
            await contextCompactions.read({ ...checkpoint, revision: 'other' }),
          ).toBeNull()
          expect(
            await contextCompactions.read({
              ...checkpoint,
              source: { ...checkpoint.source, revision: 'other-source' },
            }),
          ).toBeNull()
          expect(await contextCompactions.list(threadId, 2)).toEqual([
            checkpoint,
          ])
          return contextCompactions.read(checkpoint)
        },
      )
      expect(found).toEqual(checkpoint)
      expect(Object.isFrozen(found?.summary.content)).toBe(true)
      const restored = await createModelExecutionLedger(reopened.persistence, {
        now: Date.now,
      }).readHistory(lookup, threadId, 32)
      expect(restored?.units[0]?.sources).toEqual([
        { type: 'compaction', checkpoint },
      ])
    } finally {
      await reopened.owner.close()
    }
  })
})

test('同一事件水位按写入顺序读取，并拒绝重复身份及已使用的来源版本', async () => {
  await withHistory(
    async ({ persistence, history, threadId, startActive, readHistory }) => {
      const first = await buildCandidate(history, 'z-first')
      const second = await buildCandidate(first.effectiveHistory, 'a-second')
      const duplicateSource = await buildCandidate(history, 'different-id')
      expect(first.checkpoint.source.throughSeq).toBe(
        second.checkpoint.source.throughSeq,
      )
      expect(await insert(persistence, first.checkpoint)).toMatchObject({
        status: 'committed',
      })
      expect(await insert(persistence, first.checkpoint)).toMatchObject({
        status: 'rolled-back',
        value: false,
      })
      expect(
        await insert(persistence, duplicateSource.checkpoint),
      ).toMatchObject({ status: 'rolled-back', value: false })
      expect(await insert(persistence, second.checkpoint)).toMatchObject({
        status: 'committed',
      })
      expect(
        await persistence.read(readScope, (view) =>
          view.contextCompactions.list(threadId, 2),
        ),
      ).toEqual([first.checkpoint, second.checkpoint])
      await expect(
        persistence.read(readScope, (view) =>
          view.contextCompactions.list(threadId, 1),
        ),
      ).rejects.toThrow('超过读取记录上限')
      expect(await readHistory(1)).toEqual(second.effectiveHistory)
      const { context } = await startActive()
      const replayed = await readHistory()
      if (!replayed?.activeInput) throw new Error('重放后缺少当前输入')
      expect(replayed.boundary.throughSeq).toBeGreaterThan(
        history.boundary.throughSeq,
      )
      expect(replayed.activeInput.turnId).toBe(context.execution.turnId)
      expect(replayed.units.map(({ unitId }) => unitId)).toEqual([
        'compaction:a-second',
        replayed.activeInput.unitId,
      ])
    },
  )
})

test('回滚和被捕获的仓储失败都不会留下检查点', async () => {
  await withHistory(async ({ persistence, history, threadId }) => {
    const { checkpoint } = await buildCandidate(history, 'rollback')
    expect(
      await persistence.write(writeScope, async (tx) => {
        expect(await tx.contextCompactions.insert(checkpoint)).toBe(true)
        expect(await tx.contextCompactions.read(checkpoint)).toEqual(checkpoint)
        return { action: 'rollback', value: null }
      }),
    ).toEqual({ status: 'rolled-back', value: null, events: [] })
    expect(
      await persistence.write(writeScope, async (tx) => {
        expect(await tx.contextCompactions.insert(checkpoint)).toBe(true)
        await expect(
          tx.contextCompactions.insert({
            ...checkpoint,
            strategyRevision: 'changed',
          }),
        ).rejects.toThrow('revision 与内容不一致')
        return { action: 'commit', value: null }
      }),
    ).toMatchObject({ status: 'failed' })
    expect(
      await persistence.read(readScope, (view) =>
        view.contextCompactions.list(threadId, 1),
      ),
    ).toEqual([])
  })
})

test('旧事件水位返回冲突，当前写视图拒绝未知投影版本', async () => {
  await withHistory(async ({ persistence, history }) => {
    const { checkpoint } = await buildCandidate(history, 'stale')
    const source = {
      ...checkpoint.source,
      throughSeq: checkpoint.source.throughSeq - 1,
    }
    const stale = {
      ...checkpoint,
      source,
      revision: contextCheckpointRevision({ ...checkpoint, source }),
    }
    expect(await insert(persistence, stale)).toMatchObject({
      status: 'rolled-back',
      value: false,
    })
    const future = {
      ...checkpoint,
      source: { ...checkpoint.source, projectorVersion: 99 },
    }
    expect(
      await insert(persistence, {
        ...future,
        revision: contextCheckpointRevision(future),
      }),
    ).toMatchObject({
      status: 'failed',
      cause: expect.objectContaining({
        message: 'SQLite 压缩检查点使用未知历史投影版本',
      }),
    })
  })
})

test('读写按 Profile、主体和显式 Thread 范围隔离', async () => {
  await withHistory(
    async ({ persistence, history, threadId }) => {
      const { checkpoint } = await buildCandidate(history, 'private')
      expect(await insert(persistence, checkpoint)).toMatchObject({
        status: 'committed',
      })
      const otherSubject = {
        ...readScope,
        principal: { ...readScope.principal, subjectId: 'other' },
      }
      const otherProfile = {
        ...readScope,
        principal: { ...readScope.principal, profileId: 'other' },
      }
      for (const outsider of [otherSubject, otherProfile]) {
        await persistence.read(outsider, async ({ contextCompactions }) => {
          expect(await contextCompactions.read(checkpoint)).toBeNull()
          expect(await contextCompactions.list(threadId, 1)).toEqual([])
        })
      }
      const denied = {
        ...readScope,
        authorization: { ...readScope.authorization, scopeId: 'empty' },
      }
      await expect(
        persistence.read(denied, (view) =>
          view.contextCompactions.list(threadId, 1),
        ),
      ).rejects.toThrow('Thread 超出授权范围')
      expect(
        await persistence.write(
          { ...otherProfile, access: 'write' },
          async (tx) => ({
            action: 'commit',
            value: await tx.contextCompactions.insert(checkpoint),
          }),
        ),
      ).toMatchObject({
        status: 'failed',
        cause: expect.objectContaining({
          message: 'SQLite 操作超出授权写入范围',
        }),
      })
    },
    async (input) =>
      input.authorization.scopeId === 'empty'
        ? { type: 'threads', threadIds: [] }
        : { type: 'profile' },
  )
})

test('读取拒绝摘要内容、检查点元数据和索引篡改', async () => {
  await withHistory(async ({ persistence, history, threadId }, path) => {
    const { checkpoint } = await buildCandidate(history, 'tampered')
    expect(await insert(persistence, checkpoint)).toMatchObject({
      status: 'committed',
    })
    const raw = new Database(path)
    try {
      const setJson = raw.query(
        'UPDATE harness_context_compactions SET checkpoint_json = ?',
      )
      const read = () =>
        persistence.read(readScope, (view) =>
          view.contextCompactions.read(checkpoint),
        )
      setJson.run(
        JSON.stringify({
          ...checkpoint,
          summary: {
            role: 'user',
            content: [{ type: 'text', text: '被替换' }],
          },
        }),
      )
      await expect(read()).rejects.toThrow('上下文检查点内容无效')
      setJson.run(
        JSON.stringify({ ...checkpoint, coveredUnitIds: ['other-unit'] }),
      )
      await expect(read()).rejects.toThrow('revision 与内容不一致')
      setJson.run(JSON.stringify(checkpoint))
      raw.run('UPDATE harness_context_compactions SET source_revision = ?', [
        'other-index',
      ])
      await expect(
        persistence.read(readScope, (view) =>
          view.contextCompactions.list(threadId, 1),
        ),
      ).rejects.toThrow('JSON 与索引不一致')
    } finally {
      raw.close()
    }
  })
})
