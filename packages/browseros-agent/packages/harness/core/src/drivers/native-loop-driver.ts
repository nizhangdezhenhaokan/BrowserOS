/** 运行一个已接纳的 native-loop Turn，持久进展与终态仍由 Core 提交。 */
import type {
  DriverExecutionRequest,
  DriverResult,
} from '@browseros/harness-core-api/execution-driver'
import type { ModelResult } from '@browseros/harness-core-api/ports/model'
import { modelCount } from '@browseros/harness-core-api/ports/model-data'
import type { CoreDriver } from '../core-dependencies'
import { requireModelRunCleanup } from '../loop/model-run-supervisor'
import {
  type RunModelStepDependencies,
  type RunModelStepRequest,
  type RunModelStepResult,
  runModelStep,
} from '../loop/run-model-step'
import {
  type RunStepToolsDependencies,
  type RunStepToolsRequest,
  type RunStepToolsResult,
  runStepTools,
} from '../loop/run-step-tools'
import { UnconfirmedRunExitError } from '../runtime/run-exit'
import { captureToolContext, captureToolTurn } from '../tools/tool-context'
import { snapshotToolJson } from '../tools/tool-json'
import { assistantProgress, driverEvents, executionKey } from './text-progress'

type NativeRequest = DriverExecutionRequest<'native-loop'>
type NativeResult = {
  [Status in DriverResult['status']]: Omit<
    Extract<DriverResult, { status: Status }>,
    'indeterminateInvocationIds'
  >
}[DriverResult['status']]

export interface NativeLoopTurnSetup
  extends Pick<
    RunModelStepRequest,
    'settings' | 'modelLimits' | 'maxHistoryRecords'
  > {
  /** 可信装配给出同一批模型工具描述和固定注册引用。 */
  readonly assembly: Omit<
    RunModelStepRequest['assembly'],
    'context' | 'signal' | 'turnConfiguration'
  >
  readonly toolReferences: RunStepToolsRequest['tools']
  readonly toolLimits: RunStepToolsRequest['limits']
  /** 单次任务只允许一次指定工具提议；结果直接交还 Host，不再交给下一轮模型。 */
  readonly requiredSingleTool?: string
}

export interface NativeLoopPresetBinding {
  readonly lifetime: AbortSignal
  /** 在所有 Host 工具贡献之后成对收紧描述和派发引用。 */
  readonly restrict: (setup: NativeLoopTurnSetup) => NativeLoopTurnSetup
  /** 在子作用域已登记后懒打开资源，原释放纳入 DriverRun.finished。 */
  readonly openResources?: (signal: AbortSignal) => Promise<{
    readonly lifetime: AbortSignal
    readonly ready: Promise<void>
    readonly close: () => Promise<void>
  }>
}

export interface NativeLoopDriverDependencies
  extends RunModelStepDependencies,
    Pick<RunStepToolsDependencies, 'executor' | 'nextItemId'> {
  /** 每个 Turn 解析一次显式贡献、设置和限制，Driver 等待该操作收尾。 */
  readonly resolveTurnSetup: (
    request: NativeRequest,
    signal: AbortSignal,
  ) => NativeLoopTurnSetup | Promise<NativeLoopTurnSetup>
  readonly resolvePreset?: (
    request: NativeRequest,
  ) => NativeLoopPresetBinding | undefined
}

/** 可信 Host 接纳与实际 Driver 共用这一份能力声明。 */
export const NATIVE_LOOP_CAPABILITIES = Object.freeze({
  interrupt: true,
  resume: false,
  steer: false,
  approvalBridge: false,
  contextInspection: 'full',
} as const)

const completed = { status: 'completed', error: null } as const
const cancelled = { status: 'cancelled', error: null } as const
const interrupted = { status: 'interrupted', error: null } as const
const presetUnavailable = failed(
  'native-loop-preset-unavailable',
  '已接纳的 Preset 版本不可用',
)
const resourcesUnavailable = failed(
  'native-loop-resources-unavailable',
  '已接纳的执行资源不可用',
)

function failed(code: string, message: string): NativeResult {
  return { status: 'failed', error: { code, message } }
}

function modelFailure(step: RunModelStepResult): NativeResult {
  switch (step.status) {
    case 'attempted':
      if (
        step.run.admission === 'indeterminate' ||
        step.run.settlement === 'indeterminate'
      )
        return interrupted
      return failed(
        'native-loop-model-unavailable',
        '模型请求未获得可继续的结算',
      )
    case 'budget-exhausted':
      return failed('native-loop-budget-exhausted', '本轮模型预算已耗尽')
    case 'blocked':
      return { status: 'failed', error: step.assembly.error }
    case 'context-hook-failed':
      return failed('native-loop-context-hook-failed', '上下文 Hook 未能完成')
    case 'model-prepare-hook-failed':
      return failed(
        'native-loop-model-prepare-hook-failed',
        '模型准备 Hook 未能完成',
      )
    case 'compaction-required':
      return failed(
        'native-loop-compaction-required',
        '当前步骤的上下文仍需压缩',
      )
    case 'compaction-stopped':
      if (step.compaction.status === 'indeterminate') return interrupted
      return failed(
        'native-loop-compaction-stopped',
        '本次压缩未产生可继续的上下文',
      )
    case 'stale':
      return interrupted
  }
}

function captureData<T>(input: T): T {
  const data = snapshotToolJson(input)
  if (data === undefined) throw new Error('Native Loop 配置必须是有限 JSON')
  return data as T
}

/** 工具已确认的未知事实仍保留给 Turn 结算。退出错误独立于业务结果。 */
function toolOutcome(
  tools: RunStepToolsResult,
  signal: AbortSignal,
  unknownIds: Set<string>,
  singleTool: boolean,
): NativeResult | null {
  for (const id of tools.indeterminateInvocationIds) unknownIds.add(id)
  if (tools.status === 'stopped') {
    const { failure } = tools
    if (failure.reason === 'tool-run-failed' && failure.exitFailure)
      throw new UnconfirmedRunExitError([failure.exitFailure.cause])
    if (signal.aborted) return cancelled
    if (failure.reason === 'unconfirmed') return interrupted
    return failed('native-loop-tools-stopped', '本轮工具步骤无法继续')
  }
  if (tools.status === 'cancelled') return cancelled
  return singleTool ? singleToolOutcome(tools, signal, unknownIds) : null
}

/** 专用入口的限制由 Host 设置，不能由模型的结束原因或文字声明满足。 */
function matchesToolRequirement(
  { requiredSingleTool, toolReferences }: NativeLoopTurnSetup,
  result: Extract<ModelResult, { status: 'completed' }>,
) {
  if (requiredSingleTool === undefined) return true
  const calls = result.response.content.filter(
    (part) => part.type === 'tool-call',
  )
  return (
    result.finishReason === 'tool-calls' &&
    calls.length === 1 &&
    calls[0]?.toolName === requiredSingleTool &&
    toolReferences.length === 1 &&
    toolReferences[0]?.toolName === requiredSingleTool
  )
}

function singleToolOutcome(
  tools: RunStepToolsResult,
  signal: AbortSignal,
  unknownIds: ReadonlySet<string>,
): NativeResult {
  if (signal.aborted) return cancelled
  const [record] = tools.results
  if (unknownIds.size) return interrupted
  return tools.results.length === 1 &&
    record?.status === 'recorded' &&
    record.snapshot.status === 'succeeded'
    ? completed
    : failed('native-loop-single-tool-not-completed', '本次工具调用未成功')
}

async function runTurn(
  deps: NativeLoopDriverDependencies,
  request: NativeRequest,
  signal: AbortSignal,
  publish: ReturnType<typeof driverEvents>['publish'],
  unknownIds: Set<string>,
  preset: NativeLoopPresetBinding | undefined,
): Promise<NativeResult> {
  const { context, configuration } = request
  if (signal.aborted) return cancelled
  const maxSteps = modelCount(
    context.budget.limits.maxSteps ?? Number.MAX_SAFE_INTEGER,
  )
  const limitError = failed(
    'native-loop-step-limit',
    '本轮已达到普通模型步骤上限',
  )
  if (maxSteps === 0) return limitError

  const provided = await deps.resolveTurnSetup(request, signal)
  if (signal.aborted) return cancelled
  const setup = captureData(preset ? preset.restrict(provided) : provided)
  const { scopeId, policyRevision } = context.authorization
  const scope = {
    access: 'write' as const,
    hostEpoch: context.hostEpoch,
    principal: context.principal,
    authorization: { scopeId, policyRevision },
  }
  const { settings, modelLimits, maxHistoryRecords } = setup
  const assembly = {
    ...setup.assembly,
    context,
    signal,
    turnConfiguration: configuration,
  }
  for (let step = 1; step <= maxSteps; step++) {
    if (signal.aborted) return cancelled
    const progress = assistantProgress(publish, () => deps.nextItemId(), signal)
    const model = await runModelStep(deps, {
      scope,
      assembly,
      step,
      settings,
      modelLimits,
      onText: progress.append,
      maxHistoryRecords,
    })
    if (model.status === 'attempted') requireModelRunCleanup(model.run.report)
    if (signal.aborted) return cancelled
    if (model.status !== 'attempted' || !model.run.canContinue)
      return modelFailure(model)
    const { result } = model.run.report
    if (result?.status !== 'completed') return modelFailure(model)

    if (!matchesToolRequirement(setup, result))
      return failed(
        'native-loop-single-tool-required',
        '未获得唯一的指定工具调用',
      )
    await progress.complete(
      result.response.content
        .flatMap((part) => (part.type === 'text' ? [part.text] : []))
        .join(''),
    )
    if (signal.aborted) return cancelled
    if (result.finishReason === 'stop') return completed
    if (result.finishReason !== 'tool-calls') return modelFailure(model)

    const tools = await runStepTools(
      {
        persistence: deps.persistence,
        executor: deps.executor,
        nextItemId: () => deps.nextItemId(),
      },
      {
        step: model,
        context,
        tools: setup.toolReferences,
        limits: setup.toolLimits,
        deadlineAt: context.deadlineAt ?? Number.MAX_SAFE_INTEGER,
        signal,
      },
    )
    const outcome = toolOutcome(
      tools,
      signal,
      unknownIds,
      setup.requiredSingleTool !== undefined,
    )
    if (outcome) return outcome
  }
  return signal.aborted ? cancelled : limitError
}

/** 打开、执行和实际释放都归原 DriverRun，关闭失败保留未确认退出。 */
async function runWithResources(
  open: NonNullable<NativeLoopPresetBinding['openResources']>,
  signal: AbortSignal,
  run: (signal: AbortSignal) => Promise<NativeResult>,
): Promise<NativeResult> {
  let resources: Awaited<ReturnType<typeof open>> | undefined
  const [outcome] = await Promise.allSettled([execute()])
  try {
    await resources?.close()
  } catch (cause) {
    throw new UnconfirmedRunExitError(
      outcome.status === 'rejected' ? [outcome.reason, cause] : [cause],
    )
  }
  if (outcome.status === 'rejected') throw outcome.reason
  return outcome.value

  async function execute() {
    try {
      resources = await open(signal)
      await resources.ready
    } catch (cause) {
      if (cause instanceof UnconfirmedRunExitError) throw cause
      return resourcesUnavailable
    }
    const result = await run(AbortSignal.any([signal, resources.lifetime]))
    return resources.lifetime.aborted ? resourcesUnavailable : result
  }
}

/** 提供 Core 注册器使用的借用面。每轮单独持有原取消与退出句柄。 */
export function createNativeLoopDriver(
  deps: NativeLoopDriverDependencies,
): CoreDriver<'native-loop'> {
  const active = new Map<string, AbortController>()
  return Object.freeze<CoreDriver<'native-loop'>>({
    kind: 'native-loop',
    capabilities: NATIVE_LOOP_CAPABILITIES,
    execute(request) {
      const context = Object.freeze({
        ...captureToolContext(request.context),
        ...captureToolTurn(request.context),
        signal: request.context.signal,
      })
      const fixed = Object.freeze({
        ...captureData({
          kind: request.kind,
          configuration: request.configuration,
          input: request.input,
        }),
        context,
      })
      if (
        fixed.kind !== 'native-loop' ||
        fixed.configuration.driver.kind !== 'native-loop' ||
        fixed.input.type !== 'turn' ||
        fixed.configuration.profileId !== context.principal.profileId
      )
        throw new Error('Native Loop 请求与原执行配置不一致')

      const key = executionKey(context)
      if (active.has(key)) throw new Error('原 Native Loop 执行已活跃')
      const local = new AbortController()
      const signal = AbortSignal.any([context.signal, local.signal])
      const channel = driverEvents(signal, () => local.abort())
      const unknownIds = new Set<string>()
      let preset: NativeLoopPresetBinding | undefined
      const settle = (result: NativeResult) =>
        channel.settle({
          ...result,
          indeterminateInvocationIds: [...unknownIds],
        })
      // 撤销有独立结果，原取消和未确认的资源退出继续由 Controller 监督。
      function settleActive(result: NativeResult) {
        if (signal.aborted) settle(cancelled)
        else settle(preset?.lifetime.aborted ? presetUnavailable : result)
      }
      active.set(key, local)
      const finished = Promise.resolve().then(async () => {
        try {
          if (fixed.configuration.preset) {
            preset = deps.resolvePreset?.(fixed)
            if (!preset) {
              settleActive(presetUnavailable)
              return
            }
          }
          // 同一版本的撤销信号覆盖模型准备、HTTP 和原工具等待。
          const runSignal = preset
            ? AbortSignal.any([signal, preset.lifetime])
            : signal
          const run = (signal: AbortSignal) =>
            runTurn(deps, fixed, signal, channel.publish, unknownIds, preset)
          const result =
            preset?.openResources && !runSignal.aborted
              ? await runWithResources(preset.openResources, runSignal, run)
              : await run(runSignal)
          settleActive(result)
        } catch (cause) {
          if (cause instanceof UnconfirmedRunExitError) {
            settle(interrupted)
            throw cause
          }
          settleActive(failed('native-loop-failed', '本轮模型执行未能完成'))
        } finally {
          active.delete(key)
        }
      })
      // 即使监督器还未开始消费，也观察早到的退出失败。
      void finished.catch(() => {})
      return Object.freeze({ events: channel.events, finished })
    },
    async interrupt(target) {
      const controller = active.get(executionKey(target))
      if (!controller) return 'not-active'
      controller.abort()
      return 'requested'
    },
  })
}
