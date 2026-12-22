import type {
  ContextCategory,
  ContextEvidence,
} from '@browseros/harness-protocol/app/inspection'

/** 只汇总来源引用次数，具体来源、版本、内部地址和正文均留在组装器。 */
function contextEvidence({
  boundary,
  provenance,
  measurement,
}: ContextSnapshot): ContextEvidence {
  const counts = new Map<ContextCategory, number>()
  for (const unit of provenance)
    for (const { type } of unit.sources)
      counts.set(type, (counts.get(type) ?? 0) + 1)
  return {
    version: 1,
    throughSeq: boundary.throughSeq,
    projectorVersion: boundary.projectorVersion,
    sources: [...counts].map(([type, count]) => ({ type, count })),
    inputBytes: measurement.inputBytes,
    estimatedTokens: measurement.tokens.estimatedTokens,
    upperBoundTokens: measurement.tokens.upperBoundTokens,
  }
}

/** 在一个普通 step 内组装、按需压缩，并通过模型账本监督一次主请求。 */
import { isDeepStrictEqual } from 'node:util'
import type {
  ContextAssemblyRequest,
  ContextAssemblyResult,
  ContextHistorySnapshot,
  ContextSnapshot,
} from '@browseros/harness-core-api/ports/context'
import type { ModelGenerationSettings } from '@browseros/harness-core-api/ports/model'
import {
  modelCount,
  modelString,
} from '@browseros/harness-core-api/ports/model-data'
import type { RemainingModelBudget } from '@browseros/harness-core-api/ports/persistence'
import type { HookRegistry } from '../hooks/hook-types'
import {
  createModelExecutionLedger,
  isActiveModelExecution,
  readModelHistory,
} from '../persistence/model-execution-ledger'
import { snapshotToolJson } from '../tools/tool-json'
import type { ModelRunOptions } from './model-run-supervisor'
import {
  type RunCompactionDependencies,
  type RunCompactionRequest,
  type RunCompactionResult,
  runCompaction,
} from './run-compaction'

type CompactionRequired = Extract<
  ContextAssemblyResult,
  { status: 'compaction-required' }
>
type BlockedAssembly = Extract<ContextAssemblyResult, { status: 'blocked' }>
type Ledger = ReturnType<typeof createModelExecutionLedger>
type ModelRunLimits = Pick<
  ModelRunOptions,
  'maxRequestBytes' | 'maxStreamBytes' | 'maxParts'
>

export interface RunModelStepDependencies
  extends Omit<RunCompactionDependencies, 'compaction' | 'estimateTokens'> {
  /** 由 Core 分配新的持久身份，跨普通请求和辅助请求均不复用。 */
  readonly nextId: (kind: 'model-request' | 'compaction') => string
  /** 由装配传入相同的 Turn Hook 注册表窄能力。 */
  readonly stepHooks?: Pick<
    HookRegistry,
    'assembleContext' | 'prepareModelRequest'
  >
  readonly compaction?: Pick<RunCompactionDependencies, 'estimateTokens'> & {
    readonly service: RunCompactionDependencies['compaction']
    readonly summary: Pick<
      RunCompactionRequest['summary'],
      'model' | 'settings'
    >
    /** 限制同一个 step 的有效压缩次数。0 表示关闭。 */
    readonly maxCompactions: number
  }
}

export interface RunModelStepRequest
  extends Pick<RunCompactionRequest, 'scope' | 'maxHistoryRecords'> {
  /** 贡献、上限和配置由可信 owner 固定，其余字段由本次执行取得。 */
  readonly assembly: Omit<ContextAssemblyRequest, 'call' | 'model' | 'history'>
  readonly onText?: NonNullable<ModelRunOptions['onText']>
  readonly step: number
  readonly settings: ModelGenerationSettings
  readonly modelLimits: ModelRunLimits
}

export type RunModelStepResult =
  | {
      readonly status: 'attempted'
      /** 保留原接纳和结算证据。调用方以 canContinue 判断可否使用模型提议。 */
      readonly run: Awaited<ReturnType<Ledger['run']>>
      readonly snapshot: ContextSnapshot | null
    }
  | { readonly status: 'blocked'; readonly assembly: BlockedAssembly }
  | { readonly status: 'context-hook-failed' }
  | { readonly status: 'model-prepare-hook-failed' }
  | { readonly status: 'stale' }
  | { readonly status: 'budget-exhausted' }
  | {
      readonly status: 'compaction-required'
      readonly assembly: CompactionRequired
    }
  | {
      readonly status: 'compaction-stopped'
      readonly compaction: RunCompactionResult
    }

function captureStep(
  request: RunModelStepRequest,
  compaction: RunModelStepDependencies['compaction'],
) {
  const {
    context: owner,
    signal: operationSignal,
    ...assembly
  } = request.assembly
  const { signal: turnSignal, ...execution } = owner
  const { scope, step, settings, modelLimits, maxHistoryRecords } = request
  const input = {
    execution,
    scope,
    assembly,
    step,
    settings,
    modelLimits,
    maxHistoryRecords,
    compaction: compaction
      ? {
          summary: compaction.summary,
          maxCompactions: compaction.maxCompactions,
        }
      : null,
  }
  const captured = snapshotToolJson(input)
  if (captured === undefined) throw new Error('模型步骤配置必须是有限 JSON')
  const { execution: capturedExecution, ...fixed } =
    captured as unknown as typeof input
  const context = Object.freeze({ ...capturedExecution, signal: turnSignal })
  return {
    ...fixed,
    context,
    signal: AbortSignal.any([turnSignal, operationSignal]),
  }
}

/** 先以剩余输出预算收紧设置，再交给适配器准备。 */
function limitOutput(
  settings: ModelGenerationSettings,
  remaining: number | null,
) {
  return {
    ...settings,
    maxOutputTokens: Math.min(
      modelCount(settings.maxOutputTokens, 1),
      remaining ?? Infinity,
    ),
  }
}

export async function runModelStep(
  dependencies: RunModelStepDependencies,
  request: RunModelStepRequest,
): Promise<RunModelStepResult> {
  const { persistence, clock, model, compaction, stepHooks } = dependencies
  const { onText } = request
  const fixed = captureStep(request, compaction)
  const { context, signal, scope, modelLimits } = fixed
  const { threadId, turnId } = context.execution
  const { profileId } = context.principal
  const selection = fixed.assembly.turnConfiguration.driver.model
  const step = modelCount(fixed.step, 1)
  const maxHistoryRecords = modelCount(fixed.maxHistoryRecords, 1)
  const maxCompactions = modelCount(fixed.compaction?.maxCompactions ?? 0)
  const readScope = { ...scope, access: 'read' as const }
  const ledger = createModelExecutionLedger(
    persistence,
    clock,
    dependencies.observability,
  )

  const isExpired = () =>
    context.deadlineAt !== null && clock.now() >= context.deadlineAt
  function check(current: AbortSignal = signal) {
    current.throwIfAborted()
    if (isExpired()) throw new DOMException('模型步骤期限已到', 'AbortError')
  }
  const readHistory = (view: Parameters<typeof readModelHistory>[0]) =>
    readModelHistory(view, profileId, threadId, maxHistoryRecords)

  function readStepState() {
    // 同一次读事务固定有效历史和账户余额。写入前仍复核原历史和额度。
    return persistence.read(
      readScope,
      async (view) => {
        if (!(await isActiveModelExecution(view, context))) return null
        const remaining = await view.modelAttempts.remainingBudget(
          context.execution,
        )
        if (remaining === null) return null
        const history = await readHistory(view)
        return history?.activeInput?.turnId === turnId
          ? { remaining, history }
          : null
      },
      { signal },
    )
  }

  /** 只在步骤首次满足派发前置条件后固定贡献，失败时保留原取消语义。 */
  async function prepareContextData() {
    try {
      const contributions = await stepHooks?.assembleContext(
        context,
        step,
        signal,
        Math.min(
          fixed.assembly.limits.maxInputBytes,
          modelLimits.maxRequestBytes,
        ),
      )
      check()
      return contributions?.length
        ? Object.freeze([...fixed.assembly.data, ...contributions])
        : fixed.assembly.data
    } catch {
      check()
      return undefined
    }
  }

  async function prepareModelSettings(remaining: RemainingModelBudget) {
    if (!stepHooks) return fixed.settings
    try {
      const settings = await stepHooks.prepareModelRequest(
        context,
        {
          step,
          model: selection,
          settings: limitOutput(fixed.settings, remaining.maxOutputTokens),
        },
        signal,
        modelLimits.maxRequestBytes,
      )
      check()
      return settings
    } catch {
      check()
      return undefined
    }
  }

  async function attempt(
    modelRequestId: string,
    history: ContextHistorySnapshot,
    remaining: RemainingModelBudget,
    data: ContextAssemblyRequest['data'],
    settings: ModelGenerationSettings,
  ) {
    const maxInputTokens = Math.min(
      fixed.assembly.limits.maxInputTokens,
      remaining.maxInputTokens ?? Infinity,
    )
    const assembled: {
      frame?: { request: ContextAssemblyRequest; result: ContextAssemblyResult }
    } = {}
    const run = await ledger.run(
      scope,
      model,
      {
        context,
        signal,
        call: { modelRequestId, attempt: 1, purpose: { type: 'step', step } },
        model: selection,
        settings: limitOutput(settings, remaining.maxOutputTokens),
      },
      {
        ...modelLimits,
        ...(onText && { onText }),
        async assembleRequest(call, configuration, attemptSignal) {
          check(attemptSignal)
          if (call.purpose.type !== 'step')
            throw new Error('上下文组装需要普通步骤')
          const assembly: ContextAssemblyRequest = {
            ...fixed.assembly,
            data,
            context,
            signal: attemptSignal,
            history,
            call: { ...call, purpose: call.purpose },
            model: configuration,
            limits: { ...fixed.assembly.limits, maxInputTokens },
          }
          const result = await dependencies.context.assemble(assembly)
          check(attemptSignal)
          if (
            result.status === 'ready' &&
            (!isDeepStrictEqual(result.snapshot.boundary, history.boundary) ||
              result.snapshot.assemblyRevision !== assembly.assemblyRevision)
          )
            throw new Error('普通模型快照与原历史或组装版本不一致')
          assembled.frame = { request: assembly, result }
          return result.status === 'ready' ? result.snapshot.request : null
        },
        inputUpperBoundTokens() {
          const result = assembled.frame?.result
          if (result?.status !== 'ready')
            throw new Error('缺少普通模型输入计量')
          return result.snapshot.measurement.tokens.upperBoundTokens
        },
        contextEvidence() {
          const result = assembled.frame?.result
          if (result?.status !== 'ready') throw new Error('缺少组装来源证据')
          return contextEvidence(result.snapshot)
        },
        async authorizeAttempt(tx, snapshot) {
          if (
            signal.aborted ||
            isExpired() ||
            !(await isActiveModelExecution(tx, context))
          )
            return false
          const current = await readHistory(tx)
          const result = assembled.frame?.result
          if (
            result?.status !== 'ready' ||
            !isDeepStrictEqual(current?.boundary, result.snapshot.boundary) ||
            signal.aborted ||
            isExpired()
          )
            return false
          if (dependencies.authorizeAttempt === undefined) return true
          const allowed = await dependencies.authorizeAttempt(
            tx,
            context,
            snapshot,
            result.snapshot.measurement.tokens.upperBoundTokens,
          )
          return allowed === true && !signal.aborted && !isExpired()
        },
      },
    )
    return { run, frame: assembled.frame }
  }

  check()
  let data = stepHooks ? undefined : fixed.assembly.data
  let settings: ModelGenerationSettings | undefined
  let modelRequestId = modelString(dependencies.nextId('model-request'))
  for (let completedCompactions = 0; ; completedCompactions++) {
    check()
    const state = await readStepState()
    check()
    if (state === null) return { status: 'stale' }
    const { remaining, history } = state
    if (
      remaining.maxModelAttempts === 0 ||
      remaining.maxOutputTokens === 0 ||
      remaining.maxInputTokens === 0
    )
      return { status: 'budget-exhausted' }
    // 每个逻辑步骤只运行一次 Hook，压缩后沿用贡献和设置，按新余额重限输出。
    data ??= await prepareContextData()
    if (data === undefined) return { status: 'context-hook-failed' }
    settings ??= await prepareModelSettings(remaining)
    if (settings === undefined) return { status: 'model-prepare-hook-failed' }
    const { run, frame } = await attempt(
      modelRequestId,
      history,
      remaining,
      data,
      settings,
    )
    if (
      run.report.status !== 'skipped' ||
      frame === undefined ||
      frame.result.status === 'ready'
    )
      return {
        status: 'attempted',
        run,
        snapshot:
          frame?.result.status === 'ready' ? frame.result.snapshot : null,
      }
    const { request: assembly, result } = frame
    if (result.status === 'blocked')
      return { status: 'blocked', assembly: result }
    if (
      !compaction ||
      !fixed.compaction ||
      completedCompactions >= maxCompactions
    )
      return { status: 'compaction-required', assembly: result }

    // 预检句柄已经释放。辅助摘要沿用本步骤信号和 Context 原计划。
    check()
    const nextModelRequestId = modelString(dependencies.nextId('model-request'))
    const compacted = await runCompaction(
      {
        persistence,
        clock,
        model,
        context: dependencies.context,
        compaction: compaction.service,
        // 辅助请求也按自己的结算投递用量。
        ...(dependencies.observability
          ? { observability: dependencies.observability }
          : {}),
        estimateTokens: (snapshot, operationSignal) =>
          compaction.estimateTokens(snapshot, operationSignal),
        ...(dependencies.authorizeAttempt === undefined
          ? {}
          : {
              authorizeAttempt:
                dependencies.authorizeAttempt.bind(dependencies),
            }),
      },
      {
        scope,
        assembly: { ...assembly, signal },
        initial: result,
        compactionId: modelString(dependencies.nextId('compaction')),
        summary: {
          ...fixed.compaction.summary,
          ...modelLimits,
          settings: limitOutput(
            fixed.compaction.summary.settings,
            remaining.maxOutputTokens,
          ),
          modelRequestId: modelString(dependencies.nextId('model-request')),
        },
        nextModelRequestId,
        maxHistoryRecords,
      },
    )
    if (compacted.status !== 'committed' || compacted.assembly === null)
      return { status: 'compaction-stopped', compaction: compacted }
    // 只继续已确认的检查点。用新身份准备主请求，再读摘要消耗后的余额。
    modelRequestId = nextModelRequestId
  }
}
