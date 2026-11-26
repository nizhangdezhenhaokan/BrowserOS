/**
 * 将已结算的普通模型提议按原顺序交给统一 ToolExecutor。
 * 空参数和正常 JSON 的解析取自 DeepSeek Harness agent-loop/src/tool-calls.ts。
 *
 * MIT License
 *
 * Copyright (c) 2026 DeepSeek
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import { createHash } from 'node:crypto'
import type { TurnExecutionContext } from '@browseros/harness-core-api/execution-context'
import type { ContextSnapshot } from '@browseros/harness-core-api/ports/context'
import type { ModelAssistantMessage } from '@browseros/harness-core-api/ports/model'
import type {
  HarnessPersistence,
  PersistenceScope,
} from '@browseros/harness-core-api/ports/persistence'
import type {
  ToolExecutionLimits,
  ToolExecutionRequest,
  ToolExecutionResult,
  ToolExecutor,
  ToolInvocationSnapshot,
  ToolRegistrationReference,
  ToolRun,
} from '@browseros/harness-core-api/ports/tool-executor'
import { JsonValueSchema } from '@browseros/harness-protocol/rpc/schema'
import { identity, timestamp } from '../access/execution-data'
import type { CoreIdFactory } from '../core-dependencies'
import { isActiveModelExecution } from '../persistence/model-execution-ledger'
import { awaitRunExit } from '../runtime/run-exit'
import {
  captureLimits,
  captureModelCall,
  captureToolContext,
  captureToolReference,
  captureToolTurn,
} from '../tools/tool-context'
import { sameToolData } from '../tools/tool-json'
import type { RunModelStepResult } from './run-model-step'

type AttemptedStep = Extract<RunModelStepResult, { status: 'attempted' }>
type CallRequest = ToolExecutionRequest<'model'>
type Binding = Pick<ToolInvocationSnapshot, 'invocationId' | 'origin' | 'tool'>
type RecordedResult = Extract<ToolExecutionResult, { status: 'recorded' }>
type RunFailure = { readonly cause: unknown }

export interface RunStepToolsDependencies {
  readonly persistence: HarnessPersistence
  readonly executor: Pick<ToolExecutor, 'execute'>
  readonly nextItemId: CoreIdFactory['nextItemId']
}

export interface RunStepToolsRequest {
  readonly step: AttemptedStep
  readonly context: TurnExecutionContext
  /** 原组装时一并捕获的注册引用，名称与 Context 工具版本对应。 */
  readonly tools: readonly ToolRegistrationReference[]
  readonly limits: ToolExecutionLimits
  readonly deadlineAt: CallRequest['deadlineAt']
  readonly signal: AbortSignal
}

type StepToolsOutcome =
  | { readonly status: 'completed' }
  | { readonly status: 'cancelled' }
  | {
      readonly status: 'stopped'
      readonly failure:
        | { readonly reason: 'model-unavailable' | 'invalid-proposal' }
        | { readonly reason: 'unconfirmed'; readonly invocationId: string }
        | {
            readonly reason: 'tool-run-failed'
            readonly invocationId: string
            readonly streamFailure: RunFailure | null
            /** 保留 ToolObservationHandoffError 等原退出证据供 Turn owner 核对。 */
            readonly exitFailure: RunFailure | null
          }
    }

export type RunStepToolsResult = StepToolsOutcome & {
  /** 按提议顺序保留已观察的原回执，下一步模型反馈从持久历史取得。 */
  readonly results: readonly ToolExecutionResult[]
  readonly indeterminateInvocationIds: readonly string[]
}

/** 只为原模型提议分配稳定的独立调用身份，重复进入由原 Executor/账本拒绝。 */
function invocationId(
  context: TurnExecutionContext,
  call: CallRequest['call'],
  modelCallId: string,
) {
  const { threadId, turnId, agentInstanceId } = context.execution
  const key = JSON.stringify([
    context.principal.profileId,
    threadId,
    turnId,
    agentInstanceId,
    call.modelRequestId,
    call.attempt,
    modelCallId,
  ])
  return `model-tool:v1:${createHash('sha256').update(key).digest('hex')}`
}

function planCalls(
  snapshot: ContextSnapshot,
  content: ModelAssistantMessage['content'],
  references: readonly ToolRegistrationReference[],
) {
  const fixed = new Map(references.map((ref) => [ref.toolName, ref]))
  if (
    fixed.size !== references.length ||
    snapshot.request.input.toolChoice !== 'auto'
  )
    return null

  const advertised = new Set<string>()
  for (const entry of snapshot.provenance) {
    if (entry.target !== 'tool') continue
    const definition = snapshot.request.input.tools[entry.index]
    if (!definition) continue
    const reference = fixed.get(definition.name)
    if (
      reference &&
      entry.sources.some(
        (source) =>
          source.type === 'tool-definition' &&
          source.toolName === reference.toolName &&
          source.revision === reference.revision,
      )
    )
      advertised.add(definition.name)
  }

  const planned: Pick<CallRequest, 'modelCallId' | 'tool' | 'arguments'>[] = []
  const modelCallIds = new Set<string>()
  for (const part of content) {
    if (part.type !== 'tool-call') continue
    const tool = fixed.get(part.toolName)
    if (
      !tool ||
      !advertised.has(part.toolName) ||
      modelCallIds.has(part.modelCallId)
    )
      return null
    try {
      // 保留上游空参数规则，非 JSON 文本不能转换成实际工具参数。
      const raw = part.argumentsText
      const args = JsonValueSchema.parse(raw ? JSON.parse(raw) : {})
      planned.push({ tool, modelCallId: part.modelCallId, arguments: args })
    } catch {
      return null
    }
    modelCallIds.add(part.modelCallId)
  }
  return planned.length === 0 ? null : planned
}

function matchesBinding(actual: Binding, binding: Binding): boolean {
  return (
    actual.invocationId === binding.invocationId &&
    sameToolData(actual.origin, binding.origin) &&
    sameToolData(actual.tool, binding.tool)
  )
}

/** 保留结果和流错误两条证据。发现协议异常仍排空原句柄。 */
async function drainToolRun(run: ToolRun, binding: Binding, abort: () => void) {
  let result: ToolExecutionResult | null = null
  let streamFailure: RunFailure | null = null
  let dispatched = false
  const invalid = (cause: unknown) => {
    streamFailure ??= { cause }
    abort()
  }
  try {
    for await (const event of run.events) {
      if (result !== null) {
        invalid(new Error('工具结算必须是唯一的流尾事件'))
        continue
      }
      if (event.type === 'settled') {
        if (
          event.result.status === 'recorded' &&
          !('output' in event.result.snapshot)
        ) {
          invalid(new Error('工具结算需要已提交的终态'))
          continue
        }
        const actual =
          event.result.status === 'recorded'
            ? event.result.snapshot
            : event.result
        if (matchesBinding(actual, binding)) result = event.result
        else invalid(new Error('工具结算与原调用不一致'))
      } else if (event.type === 'snapshot') {
        if (!matchesBinding(event.snapshot, binding))
          invalid(new Error('工具进展与原调用不一致'))
        else if (event.snapshot.status === 'dispatched') dispatched = true
      } else {
        if (
          event.type !== 'approval-required' ||
          event.approval.invocationId !== binding.invocationId
        )
          invalid(new Error('工具审批与原调用不一致'))
      }
    }
    if (result === null) invalid(new Error('工具流缺少结算'))
  } catch (cause) {
    invalid(cause)
  }
  return { result, streamFailure, dispatched }
}

/** 同时观察事件和 finished。先到的失败请求停止本调用，仍等待另一条通道。 */
async function observeTool(
  executor: RunStepToolsDependencies['executor'],
  request: CallRequest,
  binding: Binding,
  controller: AbortController,
) {
  let run: ToolRun
  try {
    run = executor.execute(request)
  } catch (cause) {
    return {
      result: null,
      streamFailure: { cause },
      exitFailure: null,
      dispatched: false,
    }
  }
  const abort = () => controller.abort()
  const exit = awaitRunExit(() => run.finished).then(
    () => null,
    (cause: unknown) => {
      abort()
      return { cause }
    },
  )
  const [stream, exitFailure] = await Promise.all([
    drainToolRun(run, binding, abort),
    exit,
  ])
  return { ...stream, exitFailure }
}

/** 期限结果可能先于本地收尾发出，收尾后的只读核对可取得原调用的迟到结算。 */
async function readLateResult(
  persistence: HarnessPersistence,
  scope: PersistenceScope,
  result: RecordedResult,
  signal: AbortSignal,
): Promise<RecordedResult> {
  const previous = result.snapshot
  if (previous.status !== 'indeterminate' || signal.aborted) return result
  try {
    const latest = await persistence.read(
      scope,
      (view) => view.toolInvocations.read(previous.invocationId),
      { signal },
    )
    if (latest && 'output' in latest && matchesBinding(latest, previous))
      return Object.freeze({ status: 'recorded', snapshot: latest })
  } catch {
    // 首份已确认的未知结果仍保留，读失败不会触发重新派发。
  }
  return result
}

export async function runStepTools(
  dependencies: RunStepToolsDependencies,
  request: RunStepToolsRequest,
): Promise<RunStepToolsResult> {
  const { persistence, executor } = dependencies
  const { run, snapshot } = request.step
  const { report } = run
  const results: ToolExecutionResult[] = []
  const unknownIds: string[] = []
  const finish = (outcome: StepToolsOutcome): RunStepToolsResult =>
    Object.freeze({
      ...outcome,
      results: Object.freeze(results),
      indeterminateInvocationIds: Object.freeze(unknownIds),
    })
  const signal = AbortSignal.any([request.context.signal, request.signal])
  if (signal.aborted) return finish({ status: 'cancelled' })
  if (
    !run.canContinue ||
    run.admission !== 'committed' ||
    run.settlement !== 'committed' ||
    report.status !== 'completed' ||
    report.call.purpose.type !== 'step' ||
    report.result?.status !== 'completed' ||
    report.result.finishReason !== 'tool-calls' ||
    !snapshot ||
    !sameToolData(snapshot.request, report.request)
  )
    return finish({
      status: 'stopped',
      failure: { reason: 'model-unavailable' },
    })

  const context = Object.freeze({
    ...captureToolContext(request.context),
    ...captureToolTurn(request.context),
    signal: request.context.signal,
  })
  const scope = {
    access: 'read',
    hostEpoch: context.hostEpoch,
    principal: context.principal,
    authorization: {
      scopeId: context.authorization.scopeId,
      policyRevision: context.authorization.policyRevision,
    },
  } as const satisfies PersistenceScope
  const call = captureModelCall(report.call)
  const limits = Object.freeze(captureLimits(request.limits))
  const deadlineAt = timestamp(request.deadlineAt)
  const references = request.tools.map((ref) =>
    Object.freeze(captureToolReference(ref)),
  )
  const stored = await persistence
    .read(
      scope,
      async (view) => {
        if (!(await isActiveModelExecution(view, context))) return null
        return view.modelAttempts.read({ execution: context.execution, call })
      },
      { signal },
    )
    .catch((cause: unknown) => {
      if (signal.aborted) return null
      throw cause
    })
  if (signal.aborted) return finish({ status: 'cancelled' })
  if (
    stored?.hostEpoch !== context.hostEpoch ||
    stored.settlement?.status !== 'completed' ||
    !sameToolData(stored.request, snapshot.request) ||
    !sameToolData(stored.settlement.result, report.result)
  )
    return finish({
      status: 'stopped',
      failure: { reason: 'model-unavailable' },
    })

  const planned = planCalls(
    snapshot,
    report.result.response.content,
    references,
  )
  if (planned === null)
    return finish({
      status: 'stopped',
      failure: { reason: 'invalid-proposal' },
    })

  for (const proposal of planned) {
    if (signal.aborted) return finish({ status: 'cancelled' })
    const id = invocationId(context, call, proposal.modelCallId)
    const origin = {
      source: 'model',
      turn: context.execution,
      lineage: context.lineage,
      call,
      modelCallId: proposal.modelCallId,
      itemId: identity(dependencies.nextItemId()),
    } as const
    const controller = new AbortController()
    const observed = await observeTool(
      executor,
      {
        ...proposal,
        ...origin,
        context,
        limits,
        deadlineAt,
        invocationId: id,
        signal: AbortSignal.any([signal, controller.signal]),
      },
      { origin, invocationId: id, tool: proposal.tool },
      controller,
    )
    const { streamFailure, exitFailure } = observed
    const result =
      observed.result?.status === 'recorded' && !streamFailure && !exitFailure
        ? await readLateResult(persistence, scope, observed.result, signal)
        : observed.result
    if (result !== null) results.push(result)
    if (
      result?.status === 'recorded'
        ? result.snapshot.status === 'indeterminate'
        : result?.status === 'unconfirmed'
          ? result.dispatch !== 'not-dispatched'
          : observed.dispatched
    )
      unknownIds.push(id)

    if (streamFailure || exitFailure)
      return finish({
        status: 'stopped',
        failure: {
          reason: 'tool-run-failed',
          invocationId: id,
          streamFailure,
          exitFailure,
        },
      })
    if (result?.status !== 'recorded')
      return finish({
        status: 'stopped',
        failure: { reason: 'unconfirmed', invocationId: id },
      })
  }
  return finish({ status: signal.aborted ? 'cancelled' : 'completed' })
}
