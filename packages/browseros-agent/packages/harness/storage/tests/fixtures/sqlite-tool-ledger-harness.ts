/** 真实 Core 接纳 Turn，并将真实 Executor、账本适配及 SQLite 装配在同一测试 Host。 */
import type {
  DriverEvent,
  DriverExecutionRequest,
} from '@browseros/harness-core-api/execution-driver'
import type {
  ToolExecutionRequest,
  ToolOutput,
} from '@browseros/harness-core-api/ports/tool-executor'
import type { TurnBudgetLimits } from '@browseros/harness-protocol/app/turn'
import type { SqliteStorageOptions } from '@browseros/harness-storage/api'
import { createSqliteStorage } from '@browseros/harness-storage/create-sqlite-storage'
import { createToolExecutionLedger } from '../../../core/src/persistence/tool-execution-ledger'
import { createPolicyService } from '../../../core/src/policy/policy-service'
import {
  createToolExecutor,
  type ToolExecutorDependencies,
} from '../../../core/src/tools/tool-executor'
import { createToolRegistry } from '../../../core/src/tools/tool-registry'
import {
  bootCore,
  caller,
  requireSuccess,
  scope,
  shutdownCore,
  sqliteOptions,
} from './core-sqlite-harness'

export const toolHost = 'sqlite-tool-host'
export const invocationId = 'sqlite-tool-call'
export const fakeOutput: ToolOutput = {
  value: 4,
  modelContent: [],
  artifactIds: [],
  delegation: null,
  effects: {
    coverage: 'partial',
    resources: [
      {
        resource: { namespace: 'test', resourceId: 'counter' },
        operation: 'updated',
      },
    ],
  },
}

type Wait = ToolExecutorDependencies['waitForApproval']
interface ToolHarnessOptions {
  readonly approvalRequired?: boolean
  /** 由真实 Turn 接纳解析的请求额度。 */
  readonly budget?: TurnBudgetLimits
  readonly execute?: () => Promise<ToolOutput>
  readonly wait?: (
    ledger: ReturnType<typeof createToolExecutionLedger>,
    ...args: Parameters<Wait>
  ) => ReturnType<Wait>
  readonly revalidate?: () => Promise<'revoked' | 'changed' | undefined>
  readonly transformArguments?: NonNullable<
    ToolExecutorDependencies['transformArguments']
  >
  readonly verifyDispatchClaim?: Parameters<
    typeof createToolExecutionLedger
  >[0]['verifyDispatchClaim']
  readonly projectItemEvent?: SqliteStorageOptions['projector']['projectItemEvent']
}

export async function openToolHarness(
  path: string,
  options: ToolHarnessOptions = {},
) {
  const config = sqliteOptions(path, toolHost)
  const storage = await createSqliteStorage({
    ...config,
    projector: {
      ...config.projector,
      projectItemEvent:
        options.projectItemEvent ?? config.projector.projectItemEvent,
    },
  })
  const who = caller(toolHost)
  const started = Promise.withResolvers<DriverExecutionRequest<'native-loop'>>()
  const leave = Promise.withResolvers<void>()
  const core = bootCore(toolHost, storage.persistence, {
    execute(request) {
      started.resolve(request)
      return {
        events: (async function* (): AsyncGenerator<DriverEvent> {
          await leave.promise
          yield {
            type: 'settled',
            result: {
              status: 'completed',
              error: null,
              indeterminateInvocationIds: [],
            },
          }
        })(),
        finished: leave.promise,
      }
    },
    interrupt: async () => 'requested',
  })
  const close = async () => {
    leave.resolve()
    await shutdownCore(core, storage.owner)
  }

  try {
    await core.start()
    const { thread } = requireSuccess(
      await core.facade.createThread(who, { title: '工具账本' }),
    )
    requireSuccess(
      await core.facade.startTurn(who, {
        threadId: thread.threadId,
        clientRequestId: 'tool-turn-request',
        input: [{ type: 'text', text: '调用测试工具' }],
        ...(options.budget === undefined ? {} : { budget: options.budget }),
      }),
    )
    // Context 组合测试借用接纳时已选定的真实 Driver 配置。
    const { context, configuration: turnConfiguration } = await started.promise
    const ledger = createToolExecutionLedger({
      persistence: storage.persistence,
      now: Date.now,
      async resolveAccess(input, request) {
        if (input.type !== 'internal' || input.hostEpoch !== who.hostEpoch)
          throw new Error('测试仅允许当前内部 Caller')
        return {
          ...scope(toolHost, request.method === 'tool/read' ? 'read' : 'write'),
          principal: input.principal,
        }
      },
      verifyDispatchClaim: options.verifyDispatchClaim ?? (async () => true),
    })
    const registry = createToolRegistry()
    const registered = registry.register(
      {
        toolName: 'counter',
        revision: 'counter-v1',
        scopeId: 'sqlite-tools',
        namespace: 'test',
        ownerId: 'test-owner',
        schemaVersion: 1,
        description: '计数器',
        inputSchema: { type: 'integer' },
        outputSchema: { type: 'integer' },
        effects: ['read', 'write'],
        requiredCapabilities: [],
        timeoutMs: 12_000,
        concurrencyKey: null,
        idempotency: 'none',
      },
      { execute: options.execute ?? (async () => fakeOutput) },
    )
    const executor = createToolExecutor({
      ledger,
      registry,
      clock: { now: Date.now },
      resolveScope: () => 'sqlite-tools',
      // 负数请求代表测试中的写入动作，新动作必须用变换后的参数解析。
      resolveAction: (_, args) => ({
        effects: [typeof args === 'number' && args < 0 ? 'write' : 'read'],
        resources: [],
      }),
      ...(options.transformArguments
        ? { transformArguments: options.transformArguments }
        : {}),
      scheduleDeadline(at, callback) {
        const timer = setTimeout(callback, Math.max(0, at - Date.now()))
        return () => clearTimeout(timer)
      },
      waitForApproval: (...args) =>
        options.wait?.(ledger, ...args) ?? Promise.resolve(null),
      policy: createPolicyService({
        clock: { now: Date.now },
        registry,
        persistence: storage.persistence,
        async resolvePolicy({ phase, binding, intent }) {
          // 仅规则来源由测试控制，策略判定和审批凭据读取使用真实实现。
          const outcome =
            phase === 'dispatch' ? await options.revalidate?.() : undefined
          if (outcome === 'revoked') return null
          return {
            binding,
            policyRevision:
              outcome === 'changed'
                ? 'policy-2'
                : intent.context.authorization.policyRevision,
            limits: {
              readOnly: true,
              effects: ['read'],
              capabilities: [],
              resources: [],
            },
            ancestors: [],
            approval: options.approvalRequired
              ? {
                  reason: '核对计数',
                  argumentsSummary: '计数请求',
                  resourceScopeSummary: '测试计数器',
                  expiresAt: intent.deadlineAt,
                }
              : null,
          }
        },
      }),
    })
    const signal = new AbortController().signal
    const request: ToolExecutionRequest<'model'> = {
      source: 'model',
      invocationId,
      context,
      turn: context.execution,
      lineage: context.lineage,
      itemId: 'tool-card',
      modelCallId: 'tool-model-call',
      call: {
        modelRequestId: 'tool-model-request',
        attempt: 1,
        purpose: { type: 'step', step: 1 },
      },
      tool: registered.descriptor.reference,
      arguments: 3,
      signal,
      deadlineAt: Date.now() + 12_000,
      limits: {
        maxArgumentsBytes: 128,
        maxResultBytes: 4096,
        maxModelContentBytes: 256,
        maxArtifacts: 2,
        maxResourceEffects: 4,
      },
    }
    const query = { caller: who, invocationId, signal }
    return {
      executor,
      request,
      turnConfiguration,
      query,
      ledger,
      storage,
      close,
      who,
      facade: core.facade,
    }
  } catch (error) {
    await close()
    throw error
  }
}
