/** FakeModel 与真实 Core、SQLite、统一 ToolExecutor 的持久化组合。 */
import { Database } from 'bun:sqlite'
import { expect, mock, test } from 'bun:test'
import type {
  ModelCallIdentity,
  ModelEvent,
  ModelInput,
  ModelPrepareRequest,
  ModelResult,
  ModelService,
  ModelToolCallPart,
  PreparedModelCall,
} from '@browseros/harness-core-api/ports/model'
import type {
  HarnessPersistence,
  ModelAttemptTarget,
} from '@browseros/harness-core-api/ports/persistence'
import type { ToolExecutor } from '@browseros/harness-core-api/ports/tool-executor'
import { createSqliteStorage } from '@browseros/harness-storage/create-sqlite-storage'
import { contextDigest } from '../../../context/src/data'
import {
  CONTEXT_ASSEMBLY_REVISION,
  createContextService,
} from '../../../context/src/service'
import { projectItemEvent } from '../../../core/src/events/projectors/item-projector'
import type { ModelRunOptions } from '../../../core/src/loop/model-run-supervisor'
import {
  type RunModelStepRequest,
  runModelStep,
} from '../../../core/src/loop/run-model-step'
import { runStepTools } from '../../../core/src/loop/run-step-tools'
import { createModelExecutionLedger } from '../../../core/src/persistence/model-execution-ledger'
import {
  scope,
  sqliteOptions,
  withSqliteFile,
} from '../fixtures/core-sqlite-harness'
import {
  fakeOutput,
  openToolHarness,
  toolHost,
} from '../fixtures/sqlite-tool-ledger-harness'

const model = {
  providerId: 'provider-1',
  providerRevision: 'provider-v1',
  modelId: 'model-1',
}
const settings = {
  maxOutputTokens: 80,
  temperature: null,
  reasoningEffort: null,
  stop: [],
} as const
const configuration = {
  model,
  settings,
  adapterId: 'fake',
  adapterRevision: 'fake-v1',
  capabilities: {
    toolCalls: true,
    reasoning: true,
    contextWindowTokens: 8192,
    maxOutputTokens: 512,
  },
}
const usage = {
  inputTokens: 81,
  outputTokens: 42,
  cacheReadInputTokens: null,
  reasoningOutputTokens: 2,
}
const answer = {
  status: 'completed',
  finishReason: 'stop',
  response: {
    role: 'assistant',
    content: [{ type: 'text', text: '模型完整输出😀' }],
  },
  usage,
  providerRequestId: 'provider-request',
  error: null,
} as const satisfies ModelResult
const input = {
  instructions: [{ type: 'text', text: '系统指令' }],
  messages: [
    { role: 'user', content: [{ type: 'text', text: '调用测试工具' }] },
  ],
  tools: [],
  toolChoice: 'none',
} as const satisfies ModelInput
const requestCall = {
  modelRequestId: 'logical-request',
  attempt: 1,
  purpose: { type: 'step', step: 1 },
} as const satisfies ModelCallIdentity
const writeScope = scope(toolHost, 'write')
const readScope = scope(toolHost, 'read')
const clock = { now: Date.now }
const modelRunLimits = {
  maxRequestBytes: 8192,
  maxStreamBytes: 8192,
  maxParts: 16,
}

type ToolHarness = Awaited<ReturnType<typeof openToolHarness>>

function stepContext() {
  return createContextService({
    now: Date.now,
    scheduleDeadline: (at, onDue) => {
      const timer = setTimeout(onDue, Math.max(0, at - Date.now()))
      return () => clearTimeout(timer)
    },
    // 受控 FakeModel 测量，用于验证真实 SQLite 保留的同一上界。
    async estimateTokens() {
      return {
        estimatorId: 'fake-meter',
        estimatorRevision: '1',
        estimatedTokens: null,
        upperBoundTokens: 512,
      }
    },
  })
}

function stepRequest(h: ToolHarness, step: number): RunModelStepRequest {
  const { context } = h.request
  return {
    scope: writeScope,
    step,
    settings,
    modelLimits: modelRunLimits,
    maxHistoryRecords: 32,
    assembly: {
      context,
      signal: context.signal,
      turnConfiguration: h.turnConfiguration,
      assemblyRevision: CONTEXT_ASSEMBLY_REVISION,
      instructions: [],
      data: [],
      tools: [],
      toolChoice: 'none',
      limits: {
        maxInputTokens: 1024,
        maxInputBytes: 8192,
        maxMessages: 16,
        maxTools: 1,
        maxInstructionParts: 0,
        maxMetadataBytes: 8192,
      },
    },
  }
}

function toolProposal(content: readonly ModelToolCallPart[]) {
  return {
    ...answer,
    finishReason: 'tool-calls',
    response: { role: 'assistant', content },
  } as const satisfies ModelResult
}

async function commitProposals(h: ToolHarness, proposal: ModelResult) {
  const { tool, call } = h.request
  const definition = {
    name: tool.toolName,
    description: '计数器',
    inputSchema: { type: 'integer' },
  }
  const request = stepRequest(h, 1)
  const result = await runModelStep(
    {
      persistence: h.storage.persistence,
      clock,
      model: fakeModel(proposal),
      context: stepContext(),
      nextId: () => call.modelRequestId,
    },
    {
      ...request,
      assembly: {
        ...request.assembly,
        toolChoice: 'auto',
        tools: [
          {
            definition,
            source: {
              type: 'tool-definition',
              toolName: tool.toolName,
              revision: tool.revision,
              digest: contextDigest(definition),
            },
          },
        ],
      },
    },
  )
  if (result.status !== 'attempted' || !result.run.canContinue)
    throw new Error('测试需要已结算的普通模型步骤')
  return result
}

function executeProposals(
  h: ToolHarness,
  step: Awaited<ReturnType<typeof commitProposals>>,
  executor: Pick<ToolExecutor, 'execute'> = h.executor,
  signal: AbortSignal = h.request.signal,
) {
  return runStepTools(
    {
      persistence: h.storage.persistence,
      executor,
      nextItemId: () => crypto.randomUUID(),
    },
    {
      step,
      context: h.request.context,
      tools: [h.request.tool],
      limits: h.request.limits,
      deadlineAt: h.request.deadlineAt,
      signal,
    },
  )
}

test('从真实 SQLite 读取已配对的工具历史，将同一 Context 请求记录并派发', async () => {
  await withSqliteFile(async (path) => {
    const output = {
      ...fakeOutput,
      modelContent: [{ type: 'text', text: '计数器的实际反馈' }],
    } as const
    const toolBody = mock(async () => output)
    const h = await openToolHarness(path, {
      execute: toolBody,
      budget: {
        maxModelAttempts: 2,
        maxInputTokens: 620,
        maxOutputTokens: 100,
      },
    })
    try {
      const { turn: execution, modelCallId } = h.request
      const proposal = toolProposal([
        {
          type: 'tool-call',
          modelCallId,
          toolName: h.request.tool.toolName,
          argumentsText: ' 3 ',
        },
      ])
      const step = await commitProposals(h, proposal)
      const tools = await executeProposals(h, step)
      expect(tools.status).toBe('completed')
      const result = tools.results[0]
      if (result?.status !== 'recorded') throw new Error('缺少已提交的工具结果')
      const { invocationId } = result.snapshot
      expect(invocationId).not.toBe(modelCallId)
      expect(result.snapshot).toMatchObject({
        status: 'succeeded',
        origin: { turn: execution, call: h.request.call, modelCallId },
      })
      expect((await executeProposals(h, step)).status).toBe('stopped')
      expect(toolBody).toHaveBeenCalledTimes(1)
      const nextCall = {
        ...requestCall,
        purpose: { type: 'step', step: 2 },
      } as const
      const provider = fakeModel(answer)
      const assemble = stepContext()
      const contextService = {
        assemble: mock<typeof assemble.assemble>((request) => {
          expect(request.limits.maxInputTokens).toBe(539)
          return assemble.assemble(request)
        }),
      }
      const request = stepRequest(h, 2)
      const dependencies = {
        persistence: h.storage.persistence,
        clock,
        model: provider,
        context: contextService,
        nextId: () => nextCall.modelRequestId,
      }
      const run = await runModelStep(dependencies, request)
      expect(run).toMatchObject({
        status: 'attempted',
        run: {
          admission: 'committed',
          settlement: 'committed',
          canContinue: true,
        },
      })
      if (run.status !== 'attempted') throw new Error('普通请求应已派发')
      expect(run.snapshot?.provenance).toHaveLength(3)
      expect(run.snapshot?.request.configuration.settings.maxOutputTokens).toBe(
        58,
      )
      expect(await runModelStep(dependencies, { ...request, step: 3 })).toEqual(
        {
          status: 'budget-exhausted',
        },
      )
      expect(contextService.assemble).toHaveBeenCalledTimes(1)
      const sent = provider.execute.mock.calls[0]?.[0]
      expect(sent).toEqual(run.snapshot?.request)
      expect(sent?.input.messages).toEqual([
        ...input.messages,
        proposal.response,
        {
          role: 'tool',
          modelCallId,
          invocationId,
          status: 'succeeded',
          content: output.modelContent,
        },
      ])
      expect(
        await readAttempt(h.storage.persistence, { execution, call: nextCall }),
      ).toMatchObject({ request: sent, inputUpperBoundTokens: 512 })
    } finally {
      await h.close()
    }
  })
})

/** 两个不同的模型 call 共享固定注册引用和已结算 attempt。 */
function twoProposals(h: ToolHarness, secondArguments = '4') {
  return toolProposal([
    {
      type: 'tool-call',
      toolName: h.request.tool.toolName,
      modelCallId: 'first-proposal',
      argumentsText: '3',
    },
    {
      type: 'tool-call',
      toolName: h.request.tool.toolName,
      modelCallId: 'second-proposal',
      argumentsText: secondArguments,
    },
  ])
}

test.each([
  ['收尾后才启动下一条', 'completed'],
  ['取消后保留原结果并停止启动', 'cancelled'],
  ['退出失败保留已提交结果并停止启动', 'stopped'],
] as const)('步骤工具顺序 %s', async (_name, status) => {
  await withSqliteFile(async (path) => {
    const h = await openToolHarness(path)
    const reached = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const controller = new AbortController()
    const cleanup = new Error('测试工具退出失败')
    try {
      const step = await commitProposals(h, twoProposals(h))
      const execute = mock<ToolExecutor['execute']>((request) => {
        const run = h.executor.execute(request)
        if (
          request.source !== 'model' ||
          request.modelCallId !== 'first-proposal'
        )
          return run
        // SQLite 已有结果后延迟真实调用的退出确认，验证双通道汇合。
        return {
          events: run.events,
          finished: run.finished.then(async () => {
            reached.resolve()
            await release.promise
            if (status === 'stopped') throw cleanup
          }),
        }
      })
      const batch = executeProposals(h, step, { execute }, controller.signal)
      try {
        await Promise.race([reached.promise, batch])
        expect(execute).toHaveBeenCalledTimes(1)
        if (status === 'cancelled') controller.abort()
      } finally {
        release.resolve()
      }
      const result = await batch
      expect(result.status).toBe(status)
      const completed = status === 'completed'
      expect(result.results).toHaveLength(completed ? 2 : 1)
      expect(result.results.map((item) => item.status)).toEqual(
        completed ? ['recorded', 'recorded'] : ['recorded'],
      )
      if (status === 'stopped')
        expect(result).toMatchObject({
          failure: {
            reason: 'tool-run-failed',
            streamFailure: null,
            exitFailure: { cause: cleanup },
          },
        })
      expect(
        execute.mock.calls.map(([request]) =>
          request.source === 'model' ? request.modelCallId : null,
        ),
      ).toEqual(
        completed ? ['first-proposal', 'second-proposal'] : ['first-proposal'],
      )
    } finally {
      release.resolve()
      await h.close()
    }
  })
})

test('工具结果提交未确认时保留证据并停止剩余提议', async () => {
  await withSqliteFile(async (path) => {
    const toolBody = mock(async () => fakeOutput)
    const h = await openToolHarness(path, {
      execute: toolBody,
      projectItemEvent(current, event) {
        if (
          event.type === 'item/completed' &&
          event.payload.item.payload.type === 'tool_call' &&
          event.payload.item.payload.status === 'succeeded'
        )
          throw new Error('测试回滚工具结算')
        return projectItemEvent(current, event)
      },
    })
    try {
      const step = await commitProposals(h, twoProposals(h))
      const execute = mock<ToolExecutor['execute']>((request) =>
        h.executor.execute(request),
      )
      const result = await executeProposals(h, step, { execute })
      expect(result).toMatchObject({
        status: 'stopped',
        failure: { reason: 'unconfirmed' },
        results: [
          {
            status: 'unconfirmed',
            dispatch: 'dispatched',
            origin: { modelCallId: 'first-proposal' },
            outcome: { status: 'succeeded' },
          },
        ],
      })
      expect(execute).toHaveBeenCalledTimes(1)
      expect(toolBody).toHaveBeenCalledTimes(1)
      const [id] = result.indeterminateInvocationIds
      if (id === undefined) throw new Error('缺少原调用身份')
      expect(
        await h.executor.read({ ...h.query, invocationId: id }),
      ).toMatchObject({
        status: 'dispatched',
      })
    } finally {
      await h.close()
    }
  })
})

test('已提交的未知工具结果按原身份进入历史并允许处理下一条提议', async () => {
  await withSqliteFile(async (path) => {
    const execute = mock(async () => fakeOutput)
    execute.mockRejectedValueOnce(new Error('测试边界没有确认第一条结果'))
    const h = await openToolHarness(path, { execute })
    try {
      const step = await commitProposals(h, twoProposals(h))
      const result = await executeProposals(h, step)
      expect(result).toMatchObject({
        status: 'completed',
        results: [
          { status: 'recorded', snapshot: { status: 'indeterminate' } },
          { status: 'recorded', snapshot: { status: 'succeeded' } },
        ],
      })
      const [id] = result.indeterminateInvocationIds
      expect(result.indeterminateInvocationIds).toHaveLength(1)
      const ledger = createModelExecutionLedger(h.storage.persistence, clock)
      const history = await ledger.readHistory(
        readScope,
        h.request.turn.threadId,
        32,
      )
      expect(history?.units.at(-1)).toMatchObject({
        retention: 'required',
        messages: [
          { role: 'assistant' },
          {
            role: 'tool',
            invocationId: id,
            modelCallId: 'first-proposal',
            status: 'indeterminate',
          },
          { role: 'tool', modelCallId: 'second-proposal', status: 'succeeded' },
        ],
      })
      expect(execute).toHaveBeenCalledTimes(2)
    } finally {
      await h.close()
    }
  })
})

test('后续提议的参数非法时整批零派发', async () => {
  await withSqliteFile(async (path) => {
    const h = await openToolHarness(path)
    try {
      const step = await commitProposals(h, twoProposals(h, 'not json'))
      const execute = mock<ToolExecutor['execute']>((request) =>
        h.executor.execute(request),
      )
      expect(await executeProposals(h, step, { execute })).toMatchObject({
        status: 'stopped',
        failure: { reason: 'invalid-proposal' },
        results: [],
      })
      expect(execute).not.toHaveBeenCalled()
    } finally {
      await h.close()
    }
  })
})

function fakeModel(
  result: ModelResult,
  beforeExecute?: () => void,
  beforeSettlement?: () => void | Promise<void>,
) {
  const execute = mock<PreparedModelCall['execute']>(() => {
    beforeExecute?.()
    return {
      events: (async function* (): AsyncGenerator<ModelEvent> {
        for (const [index, part] of result.response.content.entries())
          yield { type: 'part/started', index, part }
        await beforeSettlement?.()
        yield { type: 'settled', result }
      })(),
      finished: Promise.resolve(),
    }
  })
  const prepare: ModelService['prepare'] = async ({ settings }) => ({
    configuration: { ...configuration, settings },
    execute,
    dispose: async () => {},
  })
  return { prepare, execute }
}

function options(
  modelInput: ModelInput = input,
): Omit<ModelRunOptions, 'recordRequest'> {
  return {
    ...modelRunLimits,
    assembleRequest: async (call, configuration) => ({
      call,
      configuration,
      input: modelInput,
    }),
  }
}

function prepare(
  context: ModelPrepareRequest['context'],
  call: ModelCallIdentity = requestCall,
  signal = new AbortController().signal,
): ModelPrepareRequest {
  return { context, call, model, settings, signal }
}

function readAttempt(
  persistence: HarnessPersistence,
  target: ModelAttemptTarget,
) {
  return persistence.read(readScope, (view) => view.modelAttempts.read(target))
}

test('有限输入必须有上界，已结算的实际用量归还预留差额', async () => {
  await withSqliteFile(async (path) => {
    const h = await openToolHarness(path, { budget: { maxInputTokens: 140 } })
    try {
      const ledger = createModelExecutionLedger(h.storage.persistence, clock)
      const { context } = h.request
      const provider = fakeModel({
        ...answer,
        usage: { ...usage, inputTokens: 60 },
      })
      const nextCall = (step: number): ModelCallIdentity => ({
        modelRequestId: `budget-step-${step}`,
        attempt: 1,
        purpose: { type: 'step', step },
      })
      const run = (step: number, upperBound: number) =>
        ledger.run(writeScope, provider, prepare(context, nextCall(step)), {
          ...options(),
          inputUpperBoundTokens: () => upperBound,
        })

      expect(
        await ledger.run(
          writeScope,
          provider,
          prepare(context, nextCall(1)),
          options(),
        ),
      ).toMatchObject({ admission: 'rolled-back' })
      expect(provider.execute).not.toHaveBeenCalled()

      // 先预留 100，按实际 60 结算后，第二步可以用完剩余 80 的额度。
      expect(await run(1, 100)).toMatchObject({ canContinue: true })
      expect(
        await readAttempt(h.storage.persistence, {
          execution: context.execution,
          call: nextCall(1),
        }),
      ).toMatchObject({
        inputUpperBoundTokens: 100,
        settlement: { result: { usage: { inputTokens: 60 } } },
      })
      expect(await run(2, 80)).toMatchObject({ canContinue: true })
      expect(await run(3, 21)).toMatchObject({ admission: 'rolled-back' })
      expect(
        await readAttempt(h.storage.persistence, {
          execution: context.execution,
          call: nextCall(3),
        }),
      ).toBeNull()
      expect(provider.execute).toHaveBeenCalledTimes(2)
    } finally {
      await h.close()
    }
  })
})

test.each([
  ['输入', { maxInputTokens: 120 }],
  ['输出', { maxOutputTokens: 120 }],
] as const)(
  '辅助摘要在途及用量未知时继续占用普通步骤的%s额度',
  async (_name, budget) => {
    await withSqliteFile(async (path) => {
      const h = await openToolHarness(path, { budget })
      const release = Promise.withResolvers<void>()
      try {
        const ledger = createModelExecutionLedger(h.storage.persistence, clock)
        const { context } = h.request
        const dispatched = Promise.withResolvers<void>()
        const summary = fakeModel(
          {
            ...answer,
            usage: {
              ...usage,
              inputTokens: null,
              outputTokens: null,
              reasoningOutputTokens: null,
            },
          },
          () => dispatched.resolve(),
          () => release.promise,
        )
        const summaryCall: ModelCallIdentity = {
          modelRequestId: 'budget-summary',
          attempt: 1,
          purpose: { type: 'compaction' },
        }
        const main = fakeModel(answer)
        const pending = ledger.run(
          writeScope,
          summary,
          prepare(context, summaryCall),
          {
            ...options(),
            inputUpperBoundTokens: () => 90,
          },
        )
        const runMain = () =>
          ledger.run(writeScope, main, prepare(context), {
            ...options(),
            inputUpperBoundTokens: () => 40,
          })
        try {
          await Promise.race([dispatched.promise, pending])
          expect(summary.execute).toHaveBeenCalledTimes(1)
          expect(await runMain()).toMatchObject({ admission: 'rolled-back' })
        } finally {
          release.resolve()
          await pending
        }
        // 规范结果未报告用量，结算后仍使用原预留。
        expect(await runMain()).toMatchObject({ admission: 'rolled-back' })
        expect(main.execute).not.toHaveBeenCalled()
        expect(
          await readAttempt(h.storage.persistence, {
            execution: context.execution,
            call: summaryCall,
          }),
        ).toMatchObject({
          inputUpperBoundTokens: 90,
          settlement: {
            result: { usage: { inputTokens: null, outputTokens: null } },
          },
        })
      } finally {
        await h.close()
      }
    })
  },
)

test('派发前已耐久保存完整请求，工具配对后的内部历史和用量换 Host 重开仍一致', async () => {
  await withSqliteFile(async (path) => {
    const toolContent = [{ type: 'text', text: '完整工具反馈😀' }] as const
    const h = await openToolHarness(path, {
      execute: async () => ({ ...fakeOutput, modelContent: toolContent }),
    })
    const { persistence } = h.storage
    const ledger = createModelExecutionLedger(persistence, clock)
    const { turn: execution, call, modelCallId, context } = h.request
    const target = { execution, call }
    const probe = new Database(path, { readonly: true })
    let savedHistory: Awaited<ReturnType<typeof ledger.readHistory>>
    try {
      const initial = await ledger.readHistory(
        readScope,
        execution.threadId,
        32,
      )
      expect(initial?.units).toMatchObject([
        { retention: 'required', messages: input.messages },
      ])
      const result = {
        ...answer,
        finishReason: 'tool-calls',
        response: {
          role: 'assistant',
          content: [
            { type: 'reasoning', text: '内部推理' },
            {
              type: 'tool-call',
              modelCallId,
              toolName: 'counter',
              argumentsText: ' 3 ',
            },
          ],
        },
      } as const satisfies ModelResult
      const requestInput: ModelInput = {
        ...input,
        tools: [
          {
            name: 'counter',
            description: '计数器',
            inputSchema: { type: 'integer' },
          },
        ],
        toolChoice: 'auto',
      }
      const provider = fakeModel(result, () => {
        // 用另一条连接从 execute 同步读取，验证原快照已对外部事务可见。
        const row = probe
          .query<{ request_json: string; settlement_json: string | null }, []>(
            'SELECT request_json, settlement_json FROM harness_model_attempts',
          )
          .get()
        expect(row?.settlement_json).toBeNull()
        expect(JSON.parse(row?.request_json ?? 'null')).toEqual({
          call,
          configuration,
          input: requestInput,
        })
      })
      const modelRun = await ledger.run(
        writeScope,
        provider,
        prepare(context, call),
        { ...options(requestInput), inputUpperBoundTokens: () => 128 },
      )
      expect(modelRun).toMatchObject({
        admission: 'committed',
        settlement: 'committed',
        canContinue: true,
      })
      expect(provider.execute).toHaveBeenCalledTimes(1)
      expect(await readAttempt(persistence, target)).toMatchObject({
        hostEpoch: toolHost,
        execution,
        request: { call, configuration, input: requestInput },
        settlement: { status: 'completed', result },
      })
      const beforeTools = await ledger.readHistory(
        readScope,
        execution.threadId,
        32,
      )
      expect(beforeTools?.units).toEqual(initial?.units)
      expect(beforeTools?.boundary.throughSeq).toBe(
        initial?.boundary.throughSeq,
      )
      expect(beforeTools?.boundary.revision).not.toBe(
        initial?.boundary.revision,
      )

      const tool = h.executor.execute(h.request)
      for await (const event of tool.events) {
        if (event.type === 'settled')
          expect(event.result).toMatchObject({
            status: 'recorded',
            snapshot: { status: 'succeeded' },
          })
      }
      await tool.finished
      savedHistory = await ledger.readHistory(readScope, execution.threadId, 32)
      expect(savedHistory?.units).toMatchObject([
        { messages: input.messages },
        {
          sources: [
            {
              type: 'model-response',
              turnId: execution.turnId,
              call,
              status: 'completed',
            },
            {
              type: 'tool-invocation',
              turnId: execution.turnId,
              invocationId: h.request.invocationId,
            },
          ],
          messages: [
            result.response,
            {
              role: 'tool',
              modelCallId,
              invocationId: h.request.invocationId,
              status: 'succeeded',
              content: toolContent,
            },
          ],
        },
      ])
      const publicHistory = await h.facade.readHistory(h.who, {
        threadId: execution.threadId,
      })
      expect(JSON.stringify(publicHistory)).not.toContain('内部推理')
      expect(JSON.stringify(publicHistory)).not.toContain('完整工具反馈')
      await expect(
        ledger.readHistory(readScope, execution.threadId, 2),
      ).rejects.toThrow('超过完整读取上限')
    } finally {
      probe.close()
      await h.close()
    }

    const reopenedHost = 'model-reopened'
    const reopened = await createSqliteStorage(
      sqliteOptions(path, reopenedHost),
    )
    try {
      const restoredRead = scope(reopenedHost, 'read')
      const restored = createModelExecutionLedger(reopened.persistence, clock)
      const history = await restored.readHistory(
        restoredRead,
        execution.threadId,
        32,
      )
      expect(history?.units.map((unit) => unit.messages)).toEqual(
        savedHistory?.units.map((unit) => unit.messages),
      )
      expect(
        await reopened.persistence.read(restoredRead, (view) =>
          view.modelAttempts.read(target),
        ),
      ).toMatchObject({
        hostEpoch: toolHost,
        inputUpperBoundTokens: 128,
        settlement: { result: { usage } },
      })
      expect(
        await restored.readHistory(restoredRead, execution.threadId, 32),
      ).toEqual(history)
    } finally {
      await reopened.owner.close()
    }
  })
})

test('原逻辑请求拒绝重复派发和输入篡改，取消后仍记录已观察结果和用量', async () => {
  await withSqliteFile(async (path) => {
    const h = await openToolHarness(path)
    try {
      const { persistence } = h.storage
      const { context, turn: execution } = h.request
      const ledger = createModelExecutionLedger(persistence, clock)
      const failed = {
        ...answer,
        status: 'failed',
        error: { code: 'RATE_LIMIT', message: '受限', retryAfterMs: 100 },
      } as const
      const { finishReason: _, ...failedResult } = failed
      const failure = fakeModel(failedResult)
      expect(
        await ledger.run(writeScope, failure, prepare(context), options()),
      ).toMatchObject({
        admission: 'committed',
        settlement: 'committed',
        canContinue: false,
      })
      expect(
        await readAttempt(persistence, { execution, call: requestCall }),
      ).toMatchObject({
        settlement: { status: 'failed', result: failedResult },
      })
      expect(
        await ledger.run(writeScope, failure, prepare(context), options()),
      ).toMatchObject({
        admission: 'rolled-back',
        settlement: null,
        canContinue: false,
      })
      expect(failure.execute).toHaveBeenCalledTimes(1)

      const cancelled = new AbortController()
      const late = fakeModel(answer, undefined, () => cancelled.abort())
      const retry = { ...requestCall, attempt: 2 }
      expect(
        await ledger.run(
          writeScope,
          late,
          prepare(context, retry),
          options({
            ...input,
            instructions: [{ type: 'text', text: '已经改变的请求' }],
          }),
        ),
      ).toMatchObject({
        admission: 'rolled-back',
        settlement: null,
        canContinue: false,
      })
      expect(late.execute).not.toHaveBeenCalled()
      expect(
        await ledger.run(
          writeScope,
          late,
          prepare(context, retry, cancelled.signal),
          options(),
        ),
      ).toMatchObject({
        admission: 'committed',
        settlement: 'committed',
        canContinue: false,
      })
      expect(late.execute).toHaveBeenCalledTimes(1)
      const retryTarget = { execution, call: retry }
      expect(await readAttempt(persistence, retryTarget)).toMatchObject({
        settlement: { status: 'cancelled', result: answer },
      })
      const history = await ledger.readHistory(
        readScope,
        execution.threadId,
        32,
      )
      expect(history?.units).toMatchObject([{ messages: input.messages }])
      expect(
        await persistence.write(writeScope, async (tx) => ({
          action: 'commit',
          value: await tx.modelAttempts.settle(retryTarget, {
            settledAt: Date.now(),
            status: 'faulted',
            result: null,
          }),
        })),
      ).toMatchObject({ status: 'committed', value: false })
      expect(await readAttempt(persistence, retryTarget)).toMatchObject({
        settlement: { status: 'cancelled', result: answer },
      })
    } finally {
      await h.close()
    }
  })
})

test.each(['admission', 'settlement'] as const)(
  '丢失 %s 的提交确认时只读取原证据',
  async (phase) => {
    await withSqliteFile(async (path) => {
      const h = await openToolHarness(path)
      try {
        let writes = 0
        const actual = h.storage.persistence
        const uncertain: HarnessPersistence = {
          read: actual.read,
          async write(scope, work, options) {
            const result = await actual.write(scope, work, options)
            if (
              result.status === 'committed' &&
              ++writes === (phase === 'admission' ? 1 : 2)
            )
              return {
                status: 'indeterminate',
                cause: new Error('模拟提交成功后确认丢失'),
              }
            return result
          },
        }
        const ledger = createModelExecutionLedger(uncertain, clock)
        const { context, turn: execution } = h.request
        const provider = fakeModel(answer)
        const prepared = prepare(context)
        const run = await ledger.run(writeScope, provider, prepared, options())
        expect(run[phase]).toBe('indeterminate')
        expect(run.canContinue).toBe(false)
        const stored = await readAttempt(actual, {
          execution,
          call: requestCall,
        })
        expect(stored).not.toBeNull()
        expect(stored?.settlement).toEqual(
          phase === 'admission'
            ? null
            : {
                status: 'completed',
                result: answer,
                settledAt: expect.any(Number),
              },
        )
        expect(
          await ledger.run(writeScope, provider, prepared, options()),
        ).toMatchObject({
          admission: 'rolled-back',
          settlement: null,
          canContinue: false,
        })
        expect(provider.execute).toHaveBeenCalledTimes(
          phase === 'admission' ? 0 : 1,
        )
      } finally {
        await h.close()
      }
    })
  },
)

test('同一步在途时拒绝并发派发，截断和辅助压缩结果仅保留在账本', async () => {
  await withSqliteFile(async (path) => {
    const h = await openToolHarness(path)
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const { context, turn: execution } = h.request
    const ledger = createModelExecutionLedger(h.storage.persistence, clock)
    const truncated = { ...answer, finishReason: 'length' } as const
    const first = fakeModel(
      truncated,
      () => entered.resolve(),
      () => release.promise,
    )
    const running = ledger.run(writeScope, first, prepare(context), options())
    try {
      await entered.promise
      const concurrent = { ...requestCall, modelRequestId: 'concurrent' }
      const second = fakeModel(answer)
      expect(
        await ledger.run(
          writeScope,
          second,
          prepare(context, concurrent),
          options(),
        ),
      ).toMatchObject({ admission: 'rolled-back', canContinue: false })
      expect(second.execute).not.toHaveBeenCalled()
      release.resolve()
      expect(await running).toMatchObject({
        settlement: 'committed',
        canContinue: false,
      })
      expect(
        await readAttempt(h.storage.persistence, {
          execution,
          call: requestCall,
        }),
      ).toMatchObject({ settlement: { result: truncated } })
      const compaction = {
        modelRequestId: 'summary',
        attempt: 1,
        purpose: { type: 'compaction' },
      } as const
      expect(
        await ledger.run(
          writeScope,
          fakeModel(answer),
          prepare(context, compaction),
          options(),
        ),
      ).toMatchObject({ settlement: 'committed' })
      const after = await ledger.readHistory(readScope, execution.threadId, 32)
      expect(after?.units).toMatchObject([{ messages: input.messages }])
      expect(
        await ledger.run(
          writeScope,
          second,
          prepare(context, concurrent),
          options(),
        ),
      ).toMatchObject({
        admission: 'committed',
        settlement: 'committed',
        canContinue: true,
      })
      const normal = await ledger.readHistory(readScope, execution.threadId, 32)
      expect(normal?.units.map((unit) => unit.messages)).toEqual([
        input.messages,
        [answer.response],
      ])
    } finally {
      release.resolve()
      await running
      await h.close()
    }
  })
})

test('私有模型记录按主体、Profile、Thread 及原执行隔离，换 Host 无权替旧调用结算', async () => {
  await withSqliteFile(async (path) => {
    const h = await openToolHarness(path)
    const { turn: execution } = h.request
    const target = { execution, call: requestCall }
    try {
      const request = { call: requestCall, configuration, input }
      const called = await h.storage.persistence.write(
        writeScope,
        async (tx) => ({
          action: 'commit',
          value: await tx.modelAttempts.admit({
            execution,
            request,
            recordedAt: Date.now(),
          }),
        }),
      )
      expect(called).toMatchObject({ status: 'committed', value: true })
      expect(
        await readAttempt(h.storage.persistence, {
          ...target,
          execution: { ...execution, agentInstanceId: 'different-instance' },
        }),
      ).toBeNull()
    } finally {
      await h.close()
    }
    const host = 'model-scope-host'
    const reader = await createSqliteStorage({
      ...sqliteOptions(path, host),
      resolveAccess: async (requested) =>
        requested.authorization.scopeId === 'excluded'
          ? { type: 'threads', threadIds: [] }
          : { type: 'profile' },
    })
    try {
      const read = scope(host, 'read')
      const write = scope(host, 'write')
      const lookup = (scoped: typeof read) =>
        reader.persistence.read(scoped, (view) =>
          view.modelAttempts.read(target),
        )
      expect(await lookup(read)).toMatchObject({
        hostEpoch: toolHost,
        settlement: null,
      })
      expect(
        await lookup({
          ...read,
          principal: { ...read.principal, subjectId: 'other-subject' },
        }),
      ).toBeNull()
      expect(
        await lookup({
          ...read,
          principal: { ...read.principal, profileId: 'other-profile' },
        }),
      ).toBeNull()
      await expect(
        lookup({
          ...read,
          authorization: { ...read.authorization, scopeId: 'excluded' },
        }),
      ).rejects.toThrow('超出授权范围')
      expect(
        await reader.persistence.write(write, async (tx) => ({
          action: 'commit',
          value: await tx.modelAttempts.settle(target, {
            settledAt: Date.now(),
            status: 'completed',
            result: answer,
          }),
        })),
      ).toMatchObject({ status: 'committed', value: false })
      expect(await lookup(read)).toMatchObject({ settlement: null })
    } finally {
      await reader.owner.close()
    }
  })
})
