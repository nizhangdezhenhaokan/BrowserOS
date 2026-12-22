import { isDeepStrictEqual } from 'node:util'
import { ACP_CAPABILITIES } from '@browseros/harness-acp/driver'
import {
  authorizeAgentExecutionRead,
  authorizeThreadTurnLocate,
  authorizeThreadTurnRead,
  type CallerAccessResolver,
} from '@browseros/harness-core/access/caller-access'
import { readBoundTurn } from '@browseros/harness-core/runtime/turn-controller'
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type { HarnessPersistence } from '@browseros/harness-core-api/ports/persistence'
import type {
  RuntimeReadOptions,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import {
  type AgentExecutionParams,
  AgentExecutionParamsSchema,
  type AgentExecutionResult,
  AgentExecutionResultSchema,
} from '@browseros/harness-protocol/app/agent-execution'
import { isDirectoryThread } from '@browseros/harness-protocol/app/thread'
import {
  matchesThreadTurn,
  type ThreadTurnLocateParams,
  ThreadTurnLocateParamsSchema,
  type ThreadTurnLocateResult,
  type ThreadTurnReadParams,
  ThreadTurnReadParamsSchema,
  type ThreadTurnView,
  ThreadTurnViewSchema,
} from '@browseros/harness-protocol/app/turn'
import { bindAuthorizedThreadRead, staleThread } from './authorized-thread-read'

/** 仅交付原根会话的状态白名单，不借用工作区或历史正文许可。 */
export function bindThreadTurnRead(
  access: CallerAccessResolver,
  persistence: Pick<HarnessPersistence, 'read'>,
) {
  const read = bindAuthorizedThreadRead(
    access,
    persistence,
    authorizeThreadTurnRead,
  )
  return async (
    caller: CallerContext,
    params: ThreadTurnReadParams,
    options: RuntimeReadOptions,
  ): Promise<RuntimeResult<ThreadTurnView>> => {
    if (caller.type !== 'connection') return staleThread()
    const target = Object.freeze(ThreadTurnReadParamsSchema.parse(params))
    const result = await read<ThreadTurnView>(
      caller,
      target,
      options,
      async (view, thread, scope) => {
        if (
          !isDirectoryThread(thread.thread) ||
          target.throughSeq > thread.throughSeq
        )
          return staleThread()
        const current = await readBoundTurn(view, scope, target, thread)
        if (!current.ok) return staleThread()
        const { turn, throughSeq } = current.value
        const {
          threadId,
          turnId,
          acceptedSeq,
          status,
          createdAt,
          startedAt,
          completedAt,
        } = turn
        const value = ThreadTurnViewSchema.parse({
          threadId,
          turnId,
          acceptedSeq,
          status,
          createdAt,
          startedAt,
          completedAt,
          throughSeq,
        })
        return matchesThreadTurn(target, value)
          ? { ok: true, value }
          : staleThread()
      },
    )
    return result.ok ? { ok: true, value: result.value.data } : result
  }
}

/** 目录显式定位已离槽执行。一次一条，历史页和执行状态许可均不从此继承。 */
export function bindThreadTurnLocator(
  access: CallerAccessResolver,
  persistence: Pick<HarnessPersistence, 'read'>,
) {
  const read = bindAuthorizedThreadRead(
    access,
    persistence,
    authorizeThreadTurnLocate,
  )
  return async (
    caller: CallerContext,
    params: ThreadTurnLocateParams,
    options: RuntimeReadOptions,
  ): Promise<RuntimeResult<ThreadTurnLocateResult>> => {
    if (caller.type !== 'connection') return staleThread()
    const target = ThreadTurnLocateParamsSchema.parse(params)
    const result = await read<ThreadTurnLocateResult>(
      caller,
      target,
      options,
      async (view, thread) => {
        if (
          !isDirectoryThread(thread.thread) ||
          target.throughSeq > thread.throughSeq ||
          !view.turns.locate
        )
          return staleThread()
        const reference = await view.turns.locate(
          target.threadId,
          target.throughSeq,
        )
        if (
          reference &&
          (reference.threadId !== target.threadId ||
            reference.acceptedSeq > target.throughSeq)
        )
          return staleThread()
        return { ok: true, value: { reference } }
      },
    )
    return result.ok ? { ok: true, value: result.value.data } : result
  }
}

/** 原执行详情只补充接纳时的配置，不从当前 Preset 或活动槽反推。 */
export function bindAgentExecutionRead(
  access: CallerAccessResolver,
  persistence: Pick<HarnessPersistence, 'read'>,
) {
  const read = bindAuthorizedThreadRead(
    access,
    persistence,
    authorizeAgentExecutionRead,
  )
  return async (
    caller: CallerContext,
    params: AgentExecutionParams,
    options: RuntimeReadOptions,
  ): Promise<RuntimeResult<AgentExecutionResult>> => {
    if (caller.type !== 'connection') return staleThread()
    const target = AgentExecutionParamsSchema.parse(params)
    const result = await read<AgentExecutionResult>(
      caller,
      target,
      options,
      async (view, thread, scope) => {
        if (
          !isDirectoryThread(thread.thread) ||
          target.throughSeq > thread.throughSeq ||
          !view.admissions.execution
        )
          return staleThread()
        const { threadId, turnId, acceptedSeq } = target
        const current = await readBoundTurn(
          view,
          scope,
          { threadId, turnId },
          thread,
        )
        if (!current.ok || current.value.turn.acceptedSeq !== acceptedSeq)
          return staleThread()
        const parsed = AgentExecutionResultSchema.safeParse(
          await view.admissions.execution(),
        )
        if (!parsed.success) return staleThread()
        const value = parsed.data
        const { execution } = value
        if (
          value.threadId !== threadId ||
          value.turnId !== turnId ||
          value.acceptedSeq !== acceptedSeq ||
          value.throughSeq !== current.value.throughSeq ||
          execution.agentDefinitionId !== thread.thread.agentDefinitionId ||
          execution.driver !== thread.thread.driver ||
          execution.driver !== current.value.turn.driver ||
          (execution.driver === 'acp' &&
            !isDeepStrictEqual(execution.capabilities, ACP_CAPABILITIES))
        )
          return staleThread()
        return { ok: true, value }
      },
    )
    return result.ok ? { ok: true, value: result.value.data } : result
  }
}
