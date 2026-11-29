/** 运行一个已接纳的 native-loop Turn，持久进展与终态仍由 Core 提交。 */
import type {
  DriverEvent,
  DriverExecutionRequest,
  DriverExecutionTarget,
  DriverResult,
  DriverRun,
} from '@browseros/harness-core-api/execution-driver'
import type { ModelAssistantMessage } from '@browseros/harness-core-api/ports/model'
import { modelCount } from '@browseros/harness-core-api/ports/model-data'
import {
  captureExecution,
  capturePrincipal,
  identity,
} from '../access/execution-data'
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
}

export interface NativeLoopDriverDependencies
  extends RunModelStepDependencies,
    Pick<RunStepToolsDependencies, 'executor' | 'nextItemId'> {
  /** 每个 Turn 解析一次显式贡献、设置和限制，Driver 等待该操作收尾。 */
  readonly resolveTurnSetup: (
    request: NativeRequest,
    signal: AbortSignal,
  ) => NativeLoopTurnSetup | Promise<NativeLoopTurnSetup>
}

const capabilities = Object.freeze({
  interrupt: true,
  resume: false,
  steer: false,
  approvalBridge: false,
  contextInspection: 'full',
} as const)

const completed = { status: 'completed', error: null } as const
const cancelled = { status: 'cancelled', error: null } as const
const interrupted = { status: 'interrupted', error: null } as const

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

/** 当前实例的取消键覆盖 Host、主体及完整实际执行。 */
function executionKey(target: DriverExecutionTarget): string {
  const { profileId, subjectId } = capturePrincipal(target.principal)
  const { threadId, turnId, agentInstanceId } = captureExecution(
    target.execution,
  )
  return JSON.stringify([
    identity(target.hostEpoch),
    profileId,
    subjectId,
    threadId,
    turnId,
    agentInstanceId,
  ])
}

function captureData<T>(input: T): T {
  const data = snapshotToolJson(input)
  if (data === undefined) throw new Error('Native Loop 配置必须是有限 JSON')
  return data as T
}

/** 每次最多缓冲一批助手进展及终态。下一次拉取确认上一事件已处理。 */
function driverEvents(signal: AbortSignal, abandon: () => void) {
  type Read = IteratorResult<DriverEvent>
  const eof = { done: true, value: undefined } as const
  const queued: DriverEvent[] = []
  let waiter: ReturnType<typeof Promise.withResolvers<Read>> | undefined
  let accepted: ReturnType<typeof Promise.withResolvers<void>> | undefined
  let iterated = false
  let closed = false

  function flush() {
    if (!waiter) return
    const event = queued.shift()
    if (!event && !closed) return
    const read = waiter
    waiter = undefined
    read.resolve(event ? { done: false, value: event } : eof)
  }

  const events: DriverRun['events'] = Object.freeze({
    [Symbol.asyncIterator](): AsyncIterator<DriverEvent> {
      if (iterated) throw new Error('本轮 Driver 事件只允许一个消费者')
      iterated = true
      return {
        async next() {
          if (waiter) throw new Error('本轮 Driver 已有待读取项')
          if (queued.length === 0) accepted?.resolve()
          const event = queued.shift()
          if (event) return { done: false, value: event }
          if (closed) return eof
          waiter = Promise.withResolvers<Read>()
          return waiter.promise
        },
        async return() {
          if (!closed) abandon()
          closed = true
          queued.length = 0
          accepted?.resolve()
          flush()
          return eof
        },
      }
    },
  })
  return {
    events,
    async publish(batch: readonly DriverEvent[]) {
      if (closed || signal.aborted) return
      const receipt = Promise.withResolvers<void>()
      accepted = receipt
      // 只解除进展背压。正在运行的模型和工具仍由原监督句柄等待。
      const onAbort = () => receipt.resolve()
      signal.addEventListener('abort', onAbort, { once: true })
      try {
        queued.push(...batch)
        flush()
        await receipt.promise
      } finally {
        signal.removeEventListener('abort', onAbort)
        accepted = undefined
      }
    },
    settle(result: DriverResult) {
      if (closed) return
      queued.push({ type: 'settled', result })
      closed = true
      flush()
    },
  }
}

/** 每个模型步骤共享一张助手卡，避免把工具参数或推理片段发布为正文。 */
function assistantProgress(
  publish: ReturnType<typeof driverEvents>['publish'],
  nextItemId: NativeLoopDriverDependencies['nextItemId'],
  signal: AbortSignal,
) {
  let itemId: string | undefined
  async function append(text: string) {
    if (!text || signal.aborted) return
    if (itemId === undefined) {
      itemId = identity(nextItemId())
      await publish([{ type: 'assistant/started', itemId }])
    }
    // 限制单条持久增量；已配对的 UTF-16 代理项保留在同一段。
    for (let start = 0; start < text.length && !signal.aborted; ) {
      let end = Math.min(start + 2048, text.length)
      if (
        end < text.length &&
        /[\uD800-\uDBFF]/.test(text.charAt(end - 1)) &&
        /[\uDC00-\uDFFF]/.test(text.charAt(end))
      )
        end--
      const delta = text.slice(start, end)
      await publish([{ type: 'assistant/text-delta', itemId, delta }])
      start = end
    }
  }
  return {
    append,
    async complete(content: ModelAssistantMessage['content']) {
      const text = content
        .flatMap((part) => (part.type === 'text' ? [part.text] : []))
        .join('')
      // Core 将最终正文与已经提交到这张卡的增量逐字核对。
      if (itemId !== undefined && !signal.aborted)
        await publish([
          {
            type: 'assistant/settled',
            itemId,
            message: { type: 'assistant_message', status: 'completed', text },
          },
        ])
    },
  }
}

/** 工具已确认的未知事实仍保留给 Turn 结算。退出错误独立于业务结果。 */
function toolOutcome(
  tools: RunStepToolsResult,
  signal: AbortSignal,
  unknownIds: Set<string>,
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
  return tools.status === 'cancelled' ? cancelled : null
}

async function runTurn(
  deps: NativeLoopDriverDependencies,
  request: NativeRequest,
  signal: AbortSignal,
  publish: ReturnType<typeof driverEvents>['publish'],
  unknownIds: Set<string>,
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

  const setup = captureData(await deps.resolveTurnSetup(request, signal))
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

    await progress.complete(result.response.content)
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
    const outcome = toolOutcome(tools, signal, unknownIds)
    if (outcome) return outcome
  }
  return signal.aborted ? cancelled : limitError
}

/** 提供 Core 注册器使用的借用面。每轮单独持有原取消与退出句柄。 */
export function createNativeLoopDriver(
  deps: NativeLoopDriverDependencies,
): CoreDriver<'native-loop'> {
  const active = new Map<string, AbortController>()
  return Object.freeze<CoreDriver<'native-loop'>>({
    kind: 'native-loop',
    capabilities,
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
      const settle = (result: NativeResult) =>
        channel.settle({
          ...result,
          indeterminateInvocationIds: [...unknownIds],
        })
      active.set(key, local)
      const finished = Promise.resolve().then(async () => {
        try {
          settle(
            await runTurn(deps, fixed, signal, channel.publish, unknownIds),
          )
        } catch (cause) {
          if (cause instanceof UnconfirmedRunExitError) {
            settle(interrupted)
            throw cause
          }
          settle(
            signal.aborted
              ? cancelled
              : failed('native-loop-failed', '本轮模型执行未能完成'),
          )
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
