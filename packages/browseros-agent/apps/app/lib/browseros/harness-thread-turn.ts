import {
  ThreadDirectoryError,
  type ThreadTurnRead,
} from '@browseros/harness-client-ui/thread-history'
import type { AgentExecutionParams } from '@browseros/harness-protocol/app/agent-execution'
import {
  matchesThreadTurn,
  THREAD_TURN_READ_METHOD,
  type ThreadTurnLocateParams,
  ThreadTurnLocateParamsSchema,
  ThreadTurnReadParamsSchema,
  ThreadTurnViewSchema,
} from '@browseros/harness-protocol/app/turn'
import { readAgentExecution } from './harness-agent-execution'
import type { createBrowserOSHarnessClient } from './harness-connection'
import { threadReadError } from './harness-thread-list'
import { checkedThreadRead } from './harness-thread-watch-connection'

/** 借用已核对主体的观察连接。只发原引用，不换票、不调用工作区 turn/read。 */
export function bindHarnessThreadTurn(
  client: ReturnType<typeof createBrowserOSHarnessClient>,
  connected: AbortSignal,
  originalThread?: string,
): ThreadTurnRead {
  return (input, signal) =>
    checkedThreadRead(connected, signal, async (deadline) => {
      const target = ThreadTurnReadParamsSchema.parse(input)
      if (originalThread !== undefined && target.threadId !== originalThread)
        throw new ThreadDirectoryError('invalid', 'turn')
      try {
        const result = ThreadTurnViewSchema.parse(
          await client.request(THREAD_TURN_READ_METHOD, target, {
            signal: deadline,
          }),
        )
        if (!matchesThreadTurn(target, result))
          throw new ThreadDirectoryError('invalid', 'turn')
        return result
      } catch (error) {
        throw threadReadError(error, 'turn')
      }
    })
}

/** 目录或历史显式向前找一条接纳引用。历史连接只允许已选择的原 Thread。 */
export function bindThreadLocator(
  client: Pick<ReturnType<typeof createBrowserOSHarnessClient>, 'request'>,
  connected: AbortSignal,
  originalThread?: string,
) {
  return (input: ThreadTurnLocateParams, signal: AbortSignal) =>
    checkedThreadRead(connected, signal, async (deadline) => {
      const params = ThreadTurnLocateParamsSchema.parse(input)
      if (originalThread !== undefined && params.threadId !== originalThread)
        throw new ThreadDirectoryError('invalid', 'turn')
      try {
        const { reference } = await client.request(
          'thread/turn/locate',
          params,
          { signal: deadline },
        )
        if (
          reference &&
          (reference.threadId !== params.threadId ||
            !reference.turnId ||
            reference.acceptedSeq < 1 ||
            reference.acceptedSeq > params.throughSeq)
        )
          throw new ThreadDirectoryError('invalid', 'turn')
        return reference
      } catch (error) {
        throw threadReadError(error, 'turn')
      }
    })
}

/** 观察连接已绑定原 Thread。拒绝向新会话发出旧查询。 */
export function bindAgentExecution(
  client: Pick<ReturnType<typeof createBrowserOSHarnessClient>, 'request'>,
  connected: AbortSignal,
  originalThread?: string,
) {
  return (input: AgentExecutionParams, signal: AbortSignal) =>
    checkedThreadRead(connected, signal, async (deadline) => {
      if (originalThread !== undefined && input.threadId !== originalThread)
        throw new ThreadDirectoryError('invalid', 'turn')
      try {
        return await readAgentExecution(client, input, deadline)
      } catch (error) {
        throw threadReadError(error, 'turn')
      }
    })
}
