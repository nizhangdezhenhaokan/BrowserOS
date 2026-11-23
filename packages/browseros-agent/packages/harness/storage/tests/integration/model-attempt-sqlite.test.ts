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
  PreparedModelCall,
} from '@browseros/harness-core-api/ports/model'
import type {
  HarnessPersistence,
  ModelAttemptTarget,
} from '@browseros/harness-core-api/ports/persistence'
import { createSqliteStorage } from '@browseros/harness-storage/create-sqlite-storage'
import {
  CONTEXT_ASSEMBLY_REVISION,
  createContextService,
} from '../../../context/src/service'
import type { ModelRunOptions } from '../../../core/src/loop/model-run-supervisor'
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

test('从真实 SQLite 读取已配对的工具历史，将同一 Context 请求记录并派发', async () => {
  await withSqliteFile(async (path) => {
    const h = await openToolHarness(path)
    try {
      const ledger = createModelExecutionLedger(h.storage.persistence, clock)
      const {
        context,
        turn: execution,
        call: firstCall,
        modelCallId,
        invocationId,
      } = h.request
      const proposal = {
        ...answer,
        finishReason: 'tool-calls',
        response: {
          role: 'assistant',
          content: [
            {
              type: 'tool-call',
              modelCallId,
              toolName: 'counter',
              argumentsText: ' 3 ',
            },
          ],
        },
      } as const satisfies ModelResult
      const visible: ModelInput = {
        ...input,
        toolChoice: 'auto',
        tools: [
          {
            name: 'counter',
            description: '计数器',
            inputSchema: { type: 'integer' },
          },
        ],
      }
      expect(
        await ledger.run(
          writeScope,
          fakeModel(proposal),
          prepare(context, firstCall),
          options(visible),
        ),
      ).toMatchObject({ canContinue: true })
      const tool = h.executor.execute(h.request)
      for await (const event of tool.events) {
        if (event.type === 'settled')
          expect(event.result).toMatchObject({
            status: 'recorded',
            snapshot: { status: 'succeeded' },
          })
      }
      await tool.finished
      const nextCall = {
        ...requestCall,
        purpose: { type: 'step', step: 2 },
      } as const
      const provider = fakeModel(answer)
      const assemble = createContextService({
        now: Date.now,
        scheduleDeadline: (at, onDue) => {
          const timer = setTimeout(onDue, Math.max(0, at - Date.now()))
          return () => clearTimeout(timer)
        },
        // 受控 FakeModel 的输入上界，只用于验证实际 SQLite 和 Context 接线。
        async estimateTokens() {
          return {
            estimatorId: 'fake-meter',
            estimatorRevision: '1',
            estimatedTokens: null,
            upperBoundTokens: 512,
          }
        },
      })
      const run = await ledger.run(
        writeScope,
        provider,
        prepare(context, nextCall),
        {
          ...options(),
          async assembleRequest(call, model, signal) {
            if (call.purpose.type !== 'step')
              throw new Error('需要普通模型步骤')
            const history = await ledger.readHistory(
              readScope,
              execution.threadId,
              32,
              { signal },
            )
            if (history === null) throw new Error('缺少内部历史')
            expect(history.activeInput?.turnId).toBe(execution.turnId)
            const result = await assemble.assemble({
              context,
              call: { ...call, purpose: call.purpose },
              model,
              signal,
              turnConfiguration: h.turnConfiguration,
              assemblyRevision: CONTEXT_ASSEMBLY_REVISION,
              history,
              instructions: [],
              data: [],
              tools: [],
              toolChoice: 'none',
              limits: {
                maxInputTokens: 1024,
                maxInputBytes: 8192,
                maxMessages: 16,
                maxTools: 0,
                maxInstructionParts: 0,
                maxMetadataBytes: 8192,
              },
            })
            if (result.status !== 'ready')
              throw new Error(JSON.stringify(result))
            expect(result.snapshot.provenance).toHaveLength(3)
            return result.snapshot.request
          },
        },
      )
      expect(run).toMatchObject({
        admission: 'committed',
        settlement: 'committed',
        canContinue: true,
      })
      const request = provider.execute.mock.calls[0]?.[0]
      expect(request?.input.messages).toEqual([
        ...input.messages,
        proposal.response,
        {
          role: 'tool',
          modelCallId,
          invocationId,
          status: 'succeeded',
          content: fakeOutput.modelContent,
        },
      ])
      expect(
        (
          await readAttempt(h.storage.persistence, {
            execution,
            call: nextCall,
          })
        )?.request,
      ).toEqual(request)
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
  const prepare: ModelService['prepare'] = async () => ({
    configuration,
    execute,
    dispose: async () => {},
  })
  return { prepare, execute }
}

function options(
  modelInput: ModelInput = input,
): Omit<ModelRunOptions, 'recordRequest'> {
  return {
    maxRequestBytes: 8192,
    maxStreamBytes: 8192,
    maxParts: 16,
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
        options(requestInput),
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
