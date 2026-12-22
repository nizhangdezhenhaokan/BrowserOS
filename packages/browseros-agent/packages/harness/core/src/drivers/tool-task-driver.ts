import { createHash } from 'node:crypto'
import type { DriverResult } from '@browseros/harness-core-api/execution-driver'
import { EXPERT_TASK_TOOL_NAME } from '@browseros/harness-core-api/ports/expert-task'
import type {
  ToolExecutionLimits,
  ToolExecutor,
  ToolInvocationOrigin,
} from '@browseros/harness-core-api/ports/tool-executor'
import { identity } from '../access/execution-data'
import type { CoreDriver } from '../core-dependencies'
import { expertCancellationTarget } from '../runtime/tool-task'
import { observeTool } from '../tools/observe-tool-run'
import { captureLimits } from '../tools/tool-context'
import { driverEvents, executionKey } from './text-progress'

export const TOOL_TASK_CAPABILITIES = Object.freeze({
  interrupt: true,
  resume: false,
  steer: false,
  approvalBridge: false,
  contextInspection: 'full',
} as const)

type Observation = Awaited<ReturnType<typeof observeTool>>

function settleTool(invocationId: string, observed: Observation): DriverResult {
  const { result, streamFailure, exitFailure, dispatched } = observed
  const snapshot = result?.status === 'recorded' ? result.snapshot : null
  const unknown =
    snapshot?.status === 'indeterminate' ||
    (result?.status === 'unconfirmed' &&
      result.dispatch !== 'not-dispatched') ||
    (result === null && dispatched)
  const indeterminateInvocationIds = unknown ? [invocationId] : []
  if (streamFailure || exitFailure || unknown)
    return { status: 'interrupted', error: null, indeterminateInvocationIds }
  if (snapshot?.status === 'succeeded')
    return { status: 'completed', error: null, indeterminateInvocationIds }
  if (snapshot?.status === 'cancelled')
    return { status: 'cancelled', error: null, indeterminateInvocationIds }
  return {
    status: 'failed',
    error:
      snapshot?.status === 'failed'
        ? snapshot.error
        : { code: 'tool-task-unconfirmed', message: '工具任务结算未确认' },
    indeterminateInvocationIds,
  }
}

/** 把已接纳的一轮交给统一 Executor，并等待原调用流和本地退出。 */
export function createToolTaskDriver(deps: {
  readonly executor: Pick<ToolExecutor, 'execute'>
  readonly limits: ToolExecutionLimits
  readonly nextItemId: () => string
}): CoreDriver<'tool-task'> {
  const limits = Object.freeze(captureLimits(deps.limits))
  const active = new Map<string, AbortController>()
  return Object.freeze<CoreDriver<'tool-task'>>({
    kind: 'tool-task',
    capabilities: TOOL_TASK_CAPABILITIES,
    execute({ kind, configuration, context, input }) {
      if (
        kind !== 'tool-task' ||
        configuration.driver.kind !== 'tool-task' ||
        configuration.profileId !== context.principal.profileId ||
        input.type !== 'tool-task' ||
        context.lineage.type !== 'root' ||
        (!context.authorization.readOnly &&
          (input.tool.toolName !== EXPERT_TASK_TOOL_NAME.cancel ||
            !input.arguments ||
            typeof input.arguments !== 'object' ||
            !('taskId' in input.arguments) ||
            Object.keys(input.arguments).length !== 1 ||
            typeof input.arguments.taskId !== 'string' ||
            input.arguments.taskId !==
              expertCancellationTarget(
                configuration.agent.agentDefinitionId,
                context.authorization,
                context.resources,
              )))
      )
        throw new Error('工具任务与已接纳的 root 执行不一致')
      const key = executionKey(context)
      if (active.has(key)) throw new Error('原工具任务仍在运行')
      const { threadId, turnId, agentInstanceId } = context.execution
      const invocationId = createHash('sha256')
        .update(
          JSON.stringify([
            'tool-task',
            context.principal.profileId,
            threadId,
            turnId,
            agentInstanceId,
          ]),
        )
        .digest('hex')
      const origin: Extract<ToolInvocationOrigin, { source: 'tool-task' }> = {
        source: 'tool-task',
        turn: context.execution,
        lineage: context.lineage,
        itemId: identity(deps.nextItemId()),
      }
      const local = new AbortController()
      const signal = AbortSignal.any([context.signal, local.signal])
      const channel = driverEvents(signal, () => local.abort())
      active.set(key, local)
      const finished = Promise.resolve().then(async () => {
        try {
          if (signal.aborted) {
            channel.settle({
              status: 'cancelled',
              error: null,
              indeterminateInvocationIds: [],
            })
            return
          }
          const observed = await observeTool(
            deps.executor,
            {
              ...origin,
              invocationId,
              tool: input.tool,
              arguments: input.arguments,
              context,
              signal,
              deadlineAt: context.deadlineAt ?? Number.MAX_SAFE_INTEGER,
              limits,
            },
            { invocationId, origin, tool: input.tool },
            local,
          )
          channel.settle(settleTool(invocationId, observed))
          if (observed.exitFailure) throw observed.exitFailure.cause
        } finally {
          active.delete(key)
        }
      })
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
