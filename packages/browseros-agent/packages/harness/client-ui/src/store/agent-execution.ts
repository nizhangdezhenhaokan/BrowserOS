import {
  type AgentExecutionInfo,
  AgentExecutionInfoSchema,
  type AgentExecutionParams,
  type AgentExecutionResult,
} from '@browseros/harness-protocol/app/agent-execution'
import type { ThreadSnapshot } from '@browseros/harness-protocol/app/thread'
import type { ThreadTurnView } from '@browseros/harness-protocol/app/turn'
import { createTaskDetail } from './task-detail'
import type { ReadTaskResult } from './task-progress'
import { ThreadDirectoryError } from './thread-read-error'

export type ExecutionRead = (
  target: AgentExecutionParams,
  signal: AbortSignal,
) => Promise<AgentExecutionResult>
export type AgentExecutionReader = ReadTaskResult<AgentExecutionInfo>

/** 只保留已核对原执行的读取入口。进度水位推进时不重复拉取不变的接纳配置。 */
export function createExecutionBinding() {
  let current:
    | {
        read: ExecutionRead
        target: AgentExecutionParams
        thread: ThreadSnapshot['thread']
        reader: AgentExecutionReader
      }
    | undefined
  return function bind(
    read?: ExecutionRead,
    snapshot?: ThreadSnapshot,
    turn?: ThreadTurnView,
  ) {
    if (!read || !snapshot || !turn) {
      current = undefined
      return
    }
    const { thread } = snapshot
    const { threadId, turnId, acceptedSeq, throughSeq } = turn
    const target = { threadId, turnId, acceptedSeq, throughSeq }
    if (
      current &&
      current.read === read &&
      current.target.turnId === turnId &&
      current.target.threadId === threadId &&
      current.target.acceptedSeq === acceptedSeq &&
      current.thread.driver === thread.driver &&
      current.thread.agentDefinitionId === thread.agentDefinitionId &&
      current.thread.profileId === thread.profileId
    ) {
      current.target = target
      return current.reader
    }
    const reader: AgentExecutionReader = async (signal) => {
      if (current?.reader !== reader || threadId !== thread.threadId)
        throw new ThreadDirectoryError('stale', 'turn')
      const original = current.target
      const value = await read(original, signal)
      signal.throwIfAborted()
      const { execution } = value
      if (
        current?.reader !== reader ||
        value.threadId !== threadId ||
        value.turnId !== turnId ||
        value.acceptedSeq !== acceptedSeq ||
        value.throughSeq < original.throughSeq ||
        execution.driver !== thread.driver ||
        execution.agentDefinitionId !== thread.agentDefinitionId
      )
        throw new ThreadDirectoryError('invalid', 'turn')
      return execution
    }
    current = { read, target, thread, reader }
    return reader
  }
}

export function createAgentExecution(read: AgentExecutionReader) {
  return createTaskDetail(async (signal) =>
    AgentExecutionInfoSchema.parse(await read(signal)),
  )
}
