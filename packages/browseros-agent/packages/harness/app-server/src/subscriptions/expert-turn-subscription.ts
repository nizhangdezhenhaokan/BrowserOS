import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type {
  RuntimeReadOptions,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import {
  type ExpertTurnChanged,
  ExpertTurnChangedNotificationSchema,
  type ExpertTurnTarget,
  type ExpertTurnUnwatchParams,
  type ExpertTurnWatchParams,
  type ExpertTurnWatchResult,
} from '@browseros/harness-protocol/app/expert-turn'
import type { JsonRpcMessage } from '@browseros/harness-protocol/rpc/messages'
import { JSON_RPC_VERSION } from '@browseros/harness-protocol/rpc/version'
import { createRootSubscription } from './root-subscription'

type Hint = Pick<ExpertTurnChanged, 'status'>
type Handle = {
  target: ExpertTurnTarget
  canDeliver: () => boolean
  close(): Promise<void>
}
export type ExpertTurnWatchControl = (
  caller: CallerContext,
  params: ExpertTurnWatchParams,
  changed: (hint: Hint) => void,
  fail: () => void,
  options: RuntimeReadOptions,
) => Promise<RuntimeResult<Handle>>
export type ExpertTurnWatchReply = (
  result: RuntimeResult<ExpertTurnWatchResult>,
  canDeliver?: () => boolean,
) => Promise<boolean>

/** 定位和观察共享一个实例。仅本连接生成标识，Host 只提供原目标和不含业务数据的提示。 */
export function createExpertTurnSubscription(
  signal: AbortSignal,
  send: (message: JsonRpcMessage) => Promise<boolean>,
  failConnection: () => void,
) {
  const root = createRootSubscription<ExpertTurnWatchParams, Hint, string>(
    signal,
    failConnection,
    (hint, watchId) => {
      if ('watchId' in hint) throw new Error('观察实例只允许连接分配')
      return send(
        ExpertTurnChangedNotificationSchema.parse({
          jsonrpc: JSON_RPC_VERSION,
          method: 'expert/turn/changed',
          params: { ...hint, watchId },
        }),
      )
    },
    (_, id) => {
      if (!id) throw new Error('专家观察缺少实例')
      return id
    },
    (hint) => hint.status === 'revoked',
  )
  return {
    get occupied() {
      return root.occupied
    },
    close: root.close,
    unwatch: ({
      watchId,
      threadId,
      turnId,
      acceptedSeq,
    }: ExpertTurnUnwatchParams) =>
      root.unwatch(
        watchId,
        (ref) =>
          ref.threadId === threadId &&
          ref.turnId === turnId &&
          ref.acceptedSeq === acceptedSeq,
      ),
    subscribe(
      observe: ExpertTurnWatchControl,
      caller: CallerContext,
      params: ExpertTurnWatchParams,
      hasCapacity: boolean,
      reply: ExpertTurnWatchReply,
    ) {
      let handle: Handle | undefined
      return root.subscribe(
        async (original, changed, fail, options) => {
          const result = await observe(caller, original, changed, fail, options)
          if (result.ok) handle = result.value
          return result
        },
        params,
        hasCapacity,
        (response) => {
          if (!response.ok) return reply(response)
          const target = handle?.target
          if (
            !handle ||
            !target ||
            target.threadId !== params.threadId ||
            target.turnId !== params.turnId ||
            target.acceptedSeq !== params.acceptedSeq
          )
            throw new Error('原专家执行不匹配')
          return reply(
            { ok: true, value: { watchId: response.value, target } },
            handle.canDeliver,
          )
        },
        true,
      )
    },
  }
}
