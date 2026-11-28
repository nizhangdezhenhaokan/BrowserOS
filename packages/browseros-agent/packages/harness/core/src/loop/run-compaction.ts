/** 监督一次辅助摘要、提交原检查点，再从持久历史组装下一次输入。 */
import { isDeepStrictEqual } from 'node:util'
import type { TurnExecutionContext } from '@browseros/harness-core-api/execution-context'
import type {
  CompactionRequest,
  CompactionService,
} from '@browseros/harness-core-api/ports/compaction'
import type {
  ContextAssemblyRequest,
  ContextAssemblyResult,
  ContextCompactionCheckpoint,
  ContextHistorySnapshot,
  ContextLimits,
  ContextMeasurement,
  ContextService,
  ContextTokenEstimate,
} from '@browseros/harness-core-api/ports/context'
import {
  applyContextCompaction,
  checkpointUnitId,
  compactionRange,
} from '@browseros/harness-core-api/ports/context-data'
import type {
  ModelCallIdentity,
  ModelPrepareRequest,
  ModelRequestSnapshot,
  ModelService,
} from '@browseros/harness-core-api/ports/model'
import {
  modelCount,
  modelString,
} from '@browseros/harness-core-api/ports/model-data'
import type { Observability } from '@browseros/harness-core-api/ports/observability'
import type {
  HarnessPersistence,
  PersistenceReadView,
  PersistenceScope,
  PersistenceTransaction,
  PersistenceWriteResult,
} from '@browseros/harness-core-api/ports/persistence'
import type { CoreClock } from '../core-dependencies'
import {
  createModelExecutionLedger,
  historyDigest,
  isActiveModelExecution,
  readModelHistory,
} from '../persistence/model-execution-ledger'
import { UnconfirmedRunExitError } from '../runtime/run-exit'
import { captureToolJson } from '../tools/tool-json'
import {
  type ModelRunOptions,
  requireModelRunCleanup,
} from './model-run-supervisor'

type WriteScope = Extract<PersistenceScope, { access: 'write' }>
type CompactionAssembly = Extract<
  ContextAssemblyResult,
  { status: 'compaction-required' }
>

export interface RunCompactionDependencies {
  /** 普通及辅助 attempt 共用 Host 的借用观察面。 */
  readonly observability?: Observability
  readonly persistence: HarnessPersistence
  readonly clock: CoreClock
  readonly compaction: CompactionService
  readonly context: ContextService
  readonly model: ModelService
  /** 用已准备的配置计量辅助请求的完整输入。 */
  readonly estimateTokens: (
    request: ModelRequestSnapshot,
    signal: AbortSignal,
  ) => Promise<ContextTokenEstimate>
  /** 可叠加接纳条件。共享模型预算始终由原账本在同一事务核对。 */
  readonly authorizeAttempt?: (
    tx: PersistenceTransaction,
    context: TurnExecutionContext,
    request: ModelRequestSnapshot,
    inputUpperBound: number,
  ) => Promise<boolean>
}

export interface RunCompactionRequest {
  readonly scope: WriteScope
  readonly assembly: ContextAssemblyRequest
  /** 原组装返回的计划及同一候选的完整计量。 */
  readonly initial: CompactionAssembly
  readonly compactionId: ContextCompactionCheckpoint['compactionId']
  /** 辅助摘要与替换后的普通 step 分别使用新逻辑请求身份。 */
  readonly summary: Pick<ModelPrepareRequest, 'model' | 'settings'> &
    Pick<ModelCallIdentity, 'modelRequestId'> &
    Pick<ModelRunOptions, 'maxRequestBytes' | 'maxStreamBytes' | 'maxParts'>
  readonly nextModelRequestId: ModelCallIdentity['modelRequestId']
  readonly maxHistoryRecords: number
}

export type RunCompactionResult =
  | {
      readonly status: 'committed'
      readonly checkpoint: ContextCompactionCheckpoint
      /** 取消、执行不再活跃或组装异常时保留已确认的提交。 */
      readonly assembly: ContextAssemblyResult | null
      readonly reassemblyError?: unknown
    }
  | { readonly status: 'stale' }
  /** 摘要已结算，但替换无法证明释放容量，未写入检查点。 */
  | { readonly status: 'ineffective' }
  | {
      readonly status: 'indeterminate'
      readonly checkpoint: ContextCompactionCheckpoint
    }

function capture<T>(value: T): T {
  const captured = captureToolJson(value, Infinity)
  if (captured.status !== 'captured') throw new Error('压缩输入必须是有限 JSON')
  return captured.value as T
}

/** 可分段压缩时，至少降低一项超限量，且不得加重其他超限量。 */
function improvesCapacity(
  before: ContextMeasurement,
  trial: ContextAssemblyResult,
  limits: ContextLimits,
  beforeMessages: number,
  afterMessages: number,
) {
  if (trial.status === 'blocked') return false
  const after =
    trial.status === 'ready' ? trial.snapshot.measurement : trial.measurement
  const beforeTokens = before.tokens.upperBoundTokens
  const afterTokens = after.tokens.upperBoundTokens
  if (
    beforeTokens === null ||
    afterTokens === null ||
    before.tokens.estimatorId !== after.tokens.estimatorId ||
    before.tokens.estimatorRevision !== after.tokens.estimatorRevision ||
    afterTokens > beforeTokens
  )
    return false
  if (trial.status === 'ready') return true

  const changes = [
    [beforeTokens, afterTokens, limits.maxInputTokens],
    [before.inputBytes, after.inputBytes, limits.maxInputBytes],
    [before.metadataBytes, after.metadataBytes, limits.maxMetadataBytes],
    [beforeMessages, afterMessages, limits.maxMessages],
  ] as const
  const differences = changes.map(
    ([from, to, limit]) => Math.max(0, to - limit) - Math.max(0, from - limit),
  )
  return (
    differences.every((delta) => delta <= 0) &&
    differences.some((delta) => delta < 0)
  )
}

export async function runCompaction(
  dependencies: RunCompactionDependencies,
  request: RunCompactionRequest,
): Promise<RunCompactionResult> {
  const { persistence, clock, compaction } = dependencies
  const {
    context: owner,
    signal: operationSignal,
    ...assemblyData
  } = request.assembly
  const { signal: turnSignal, ...ownerData } = owner
  const signal = AbortSignal.any([turnSignal, operationSignal])
  const context = Object.freeze({ ...capture(ownerData), signal: turnSignal })
  const { deadlineAt, principal, execution, budget } = context
  function check() {
    if (signal.aborted || (deadlineAt !== null && clock.now() >= deadlineAt))
      throw new DOMException('上下文压缩已取消', 'AbortError')
  }
  check()
  const scope = capture(request.scope)
  const assembly = capture(assemblyData)
  const { plan, measurement: before } = capture(request.initial)
  const summary = capture(request.summary)
  const maxRecords = modelCount(request.maxHistoryRecords, 1)
  const compactionId = modelString(request.compactionId)
  const modelRequestId = modelString(summary.modelRequestId)
  const nextId = modelString(request.nextModelRequestId)
  const preparedId = assembly.call.modelRequestId
  if (
    modelRequestId === preparedId ||
    nextId === preparedId ||
    nextId === modelRequestId ||
    compactionId === modelRequestId
  )
    throw new Error('压缩与重新组装需要独立模型请求身份')
  if (
    scope.access !== 'write' ||
    scope.hostEpoch !== context.hostEpoch ||
    !isDeepStrictEqual(scope.principal, principal) ||
    scope.authorization.scopeId !== context.authorization.scopeId ||
    scope.authorization.policyRevision !==
      context.authorization.policyRevision ||
    plan.boundary.profileId !== principal.profileId ||
    plan.boundary.threadId !== execution.threadId ||
    assembly.history.activeInput?.turnId !== execution.turnId ||
    !isDeepStrictEqual(assembly.history.boundary, plan.boundary)
  )
    throw new Error('压缩计划与原执行或历史边界不一致')

  const limits = {
    ...assembly.limits,
    maxInputTokens: Math.min(
      assembly.limits.maxInputTokens,
      plan.targetInputTokens,
    ),
  }
  const assemble = (history: ContextHistorySnapshot) =>
    dependencies.context.assemble({
      ...assembly,
      context,
      history,
      signal,
      call: { ...assembly.call, modelRequestId: nextId, attempt: 1 },
      limits,
    })
  const messageCount = ({ units }: ContextHistorySnapshot) =>
    units.reduce(
      (count, unit) => count + unit.messages.length,
      assembly.data.length,
    )

  const readScope: PersistenceScope = { ...scope, access: 'read' }
  const readCurrent = (view: PersistenceReadView) =>
    readModelHistory(view, principal.profileId, execution.threadId, maxRecords)
  async function originalHistory(view: PersistenceReadView) {
    if (!(await isActiveModelExecution(view, context))) return null
    const current = await readCurrent(view)
    return current?.activeInput?.turnId === execution.turnId &&
      isDeepStrictEqual(current.boundary, plan.boundary)
      ? current
      : null
  }

  const ledger = createModelExecutionLedger(
    persistence,
    clock,
    dependencies.observability,
  )
  let modelRun: ReturnType<CompactionRequest['runModel']> | undefined
  let callbackOpen = true
  const runSummary: CompactionRequest['runModel'] = async (rawInput) => {
    check()
    const input = capture(rawInput)
    if (input.tools.length !== 0 || input.toolChoice !== 'none')
      throw new Error('辅助摘要请求必须关闭工具')
    const { maxModelAttempts, maxInputTokens, maxOutputTokens } = budget.limits
    if (
      maxModelAttempts === 0 ||
      (maxOutputTokens !== null &&
        summary.settings.maxOutputTokens > maxOutputTokens)
    )
      throw new Error('辅助摘要超过本轮模型预算')
    let inputUpperBound: number | undefined
    const run = await ledger.run(
      scope,
      dependencies.model,
      {
        context,
        call: { modelRequestId, attempt: 1, purpose: { type: 'compaction' } },
        model: summary.model,
        settings: summary.settings,
        signal,
      },
      {
        maxRequestBytes: summary.maxRequestBytes,
        maxStreamBytes: summary.maxStreamBytes,
        maxParts: summary.maxParts,
        // 辅助请求的完整输入上界与普通模型请求进入同一本累计账本。
        inputUpperBoundTokens() {
          if (inputUpperBound === undefined)
            throw new Error('辅助摘要输入尚未计量')
          return inputUpperBound
        },
        async assembleRequest(call, configuration, attemptSignal) {
          check()
          const snapshot = Object.freeze({ call, configuration, input })
          const estimate = await dependencies.estimateTokens(
            snapshot,
            attemptSignal,
          )
          check()
          const upper = modelCount(estimate.upperBoundTokens)
          const window = configuration.capabilities.contextWindowTokens
          if (
            (estimate.estimatedTokens !== null &&
              upper < modelCount(estimate.estimatedTokens)) ||
            (maxInputTokens !== null && upper > maxInputTokens) ||
            (window !== null &&
              upper > window - configuration.settings.maxOutputTokens)
          )
            throw new Error('辅助摘要输入超过模型预算或容量')
          inputUpperBound = upper
          return snapshot
        },
        async authorizeAttempt(tx, snapshot) {
          check()
          const original = await originalHistory(tx)
          if (
            inputUpperBound === undefined ||
            !isDeepStrictEqual(original, assembly.history)
          )
            return false
          if (dependencies.authorizeAttempt === undefined) return true
          return dependencies.authorizeAttempt(
            tx,
            context,
            snapshot,
            inputUpperBound,
          )
        },
      },
    )
    requireModelRunCleanup(run.report)
    check()
    const { result } = run.report
    if (
      !run.canContinue ||
      result?.status !== 'completed' ||
      result.finishReason !== 'stop'
    )
      throw new Error('辅助摘要未正常结束或模型账本尚未确认', {
        cause: run.report.fault?.cause,
      })
    return result
  }

  const candidate = await (async () => {
    try {
      return await compaction.compact({
        plan,
        history: assembly.history,
        compactionId,
        signal,
        async runModel(input, callbackSignal) {
          if (
            !callbackOpen ||
            modelRun !== undefined ||
            callbackSignal !== signal
          )
            throw new Error('压缩回调只能为本次操作调用一次')
          modelRun = runSummary(input, callbackSignal)
          return modelRun
        },
      })
    } finally {
      callbackOpen = false
      // 回调由 Core 监督，服务异常结束也须等到原尝试收尾。
      if (modelRun !== undefined)
        await modelRun.catch((cause: unknown) => {
          // 取消或策略异常不能掩盖辅助模型自己的退出失败。
          if (cause instanceof UnconfirmedRunExitError) throw cause
        })
    }
  })()
  if (modelRun === undefined) throw new Error('压缩服务缺少受监督的摘要调用')
  await modelRun
  check()
  const checkpoint = capture(candidate.checkpoint)
  if (
    checkpoint.compactionId !== compactionId ||
    !isDeepStrictEqual(checkpoint.source, plan.boundary) ||
    !isDeepStrictEqual(checkpoint.coveredUnitIds, plan.unitIds)
  )
    throw new Error('检查点与原压缩计划不一致')

  // 以持久重放的规则试算真实替换，先验证容量，再进入短写事务。
  const effectiveHistory = applyContextCompaction(
    assembly.history,
    checkpoint,
    historyDigest,
  )
  const trial = await assemble(effectiveHistory)
  check()
  if (
    !improvesCapacity(
      before,
      trial,
      limits,
      messageCount(assembly.history),
      messageCount(effectiveHistory),
    )
  )
    return { status: 'ineffective' }

  let written: PersistenceWriteResult<boolean> | undefined
  try {
    written = await persistence.write(
      scope,
      async (tx) => {
        check()
        const current = await originalHistory(tx)
        if (current === null) return { action: 'rollback', value: false }
        compactionRange(current, checkpoint.coveredUnitIds)
        checkpointUnitId(current, compactionId)
        check()
        const inserted = await tx.contextCompactions.insert(checkpoint)
        return { action: inserted ? 'commit' : 'rollback', value: inserted }
      },
      { signal },
    )
  } catch {
    // 后端拒绝可能发生在提交之后，只能按原身份读取。
  }
  if (written?.status === 'rolled-back') return { status: 'stale' }
  if (written?.status === 'failed') {
    check()
    throw new Error('压缩检查点写入失败', { cause: written.cause })
  }
  if (written?.status !== 'committed' || written.value !== true) {
    let observed: ContextCompactionCheckpoint | null = null
    try {
      observed = await persistence.read(readScope, (view) =>
        view.contextCompactions.read(checkpoint),
      )
    } catch {
      // 无法确认时保留候选身份，调用方可继续只读核对。
    }
    if (!isDeepStrictEqual(observed, checkpoint))
      return { status: 'indeterminate', checkpoint }
  }

  try {
    check()
    const history = await persistence.read(
      readScope,
      async (view) =>
        (await isActiveModelExecution(view, context))
          ? readCurrent(view)
          : null,
      { signal },
    )
    check()
    if (history?.activeInput?.turnId !== execution.turnId)
      return { status: 'committed', checkpoint, assembly: null }
    const result = await assemble(history)
    check()
    return { status: 'committed', checkpoint, assembly: result }
  } catch (reassemblyError) {
    return { status: 'committed', checkpoint, assembly: null, reassemblyError }
  }
}
