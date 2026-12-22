import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import {
  HISTORY_CHANGED,
  type HistoryChanged,
  HistoryChangedNotificationSchema,
  type HistoryWatchParams,
  type HistoryWatchResult,
} from '@browseros/harness-protocol/app/history'
import type { JsonRpcMessage } from '@browseros/harness-protocol/rpc/messages'
import { JSON_RPC_VERSION } from '@browseros/harness-protocol/rpc/version'
import { createRootSubscription, type RootWatch } from './root-subscription'

type Open = RootWatch<HistoryWatchParams, HistoryChanged>
export type HistoryWatchControl = (
  caller: Extract<CallerContext, { type: 'connection' }>,
  ...args: Parameters<Open>
) => ReturnType<Open>

/** 不向应用层输出提交水位和事件。撤权只交付一次失效提示并归还名额。 */
export function createThreadHistorySubscription(
  signal: AbortSignal,
  send: (message: JsonRpcMessage) => Promise<boolean>,
  failConnection: () => void,
) {
  return createRootSubscription<
    HistoryWatchParams,
    HistoryChanged,
    HistoryWatchResult
  >(
    signal,
    failConnection,
    (params) =>
      send(
        HistoryChangedNotificationSchema.parse({
          jsonrpc: JSON_RPC_VERSION,
          method: HISTORY_CHANGED,
          params,
        }),
      ),
    (watching) => {
      if (!watching) throw new Error('历史观察缺少原线程监听')
      return { status: 'watching' }
    },
    (hint) => hint.status === 'unavailable',
  )
}
