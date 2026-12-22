import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import {
  type JOBS_CHANGED,
  JobsChangedNotificationSchema,
} from '@browseros/harness-protocol/app/jobs'
import {
  type SERVICE_CATALOG_CHANGED,
  ServiceCatalogChangedNotificationSchema,
} from '@browseros/harness-protocol/app/service-catalog'
import {
  THREAD_LIST_CHANGED,
  type ThreadListChanged,
  ThreadListChangedNotificationSchema,
  type ThreadListWatchParams,
  type ThreadListWatchResult,
} from '@browseros/harness-protocol/app/thread'
import type { JsonRpcMessage } from '@browseros/harness-protocol/rpc/messages'
import { JSON_RPC_VERSION } from '@browseros/harness-protocol/rpc/version'
import { createRootSubscription, type RootWatch } from './root-subscription'

type Open = RootWatch<ThreadListWatchParams, ThreadListChanged>
export type ThreadListWatchControl = (
  caller: Extract<CallerContext, { type: 'connection' }>,
  ...args: Parameters<Open>
) => ReturnType<Open>

/** 同一连接最多观察一份目录。回执只确认已挂接，实际列表另行读取。 */
export function createThreadListSubscription(
  signal: AbortSignal,
  send: (message: JsonRpcMessage) => Promise<boolean>,
  failConnection: () => void,
  method:
    | typeof THREAD_LIST_CHANGED
    | typeof JOBS_CHANGED
    | typeof SERVICE_CATALOG_CHANGED = THREAD_LIST_CHANGED,
) {
  const schema =
    method === THREAD_LIST_CHANGED
      ? ThreadListChangedNotificationSchema
      : method === 'jobs/changed'
        ? JobsChangedNotificationSchema
        : ServiceCatalogChangedNotificationSchema
  return createRootSubscription<
    ThreadListWatchParams,
    ThreadListChanged,
    ThreadListWatchResult
  >(
    signal,
    failConnection,
    (params) =>
      send(
        schema.parse({
          jsonrpc: JSON_RPC_VERSION,
          method,
          params,
        }),
      ),
    (watching) => {
      if (!watching) throw new Error('目录观察缺少提交监听')
      return { status: 'watching' }
    },
    (hint) => hint.status === 'unavailable',
  )
}
