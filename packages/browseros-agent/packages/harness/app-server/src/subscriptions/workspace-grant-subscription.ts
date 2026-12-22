import type { RuntimeResult } from '@browseros/harness-core-api/runtime-facade'
import {
  WORKSPACE_READ_GRANT_CHANGED,
  WorkspaceReadGrantChangedNotificationSchema,
  type WorkspaceReadGrantWatchResult,
} from '@browseros/harness-protocol/app/workspace-read'
import { JSON_RPC_VERSION } from '@browseros/harness-protocol/rpc/version'
import { createRootSubscription } from './root-subscription'

const changed = WorkspaceReadGrantChangedNotificationSchema.parse({
  jsonrpc: JSON_RPC_VERSION,
  method: WORKSPACE_READ_GRANT_CHANGED,
})
const watching = { ok: true, value: { status: 'watching' } } as const

/** 每条已授权连接只占一个监听名额，在发送期间合并变化。 */
export function createWorkspaceGrantSubscription({
  signal,
  send,
  failConnection,
}: {
  readonly signal: AbortSignal
  readonly send: (notification: typeof changed) => Promise<boolean>
  readonly failConnection: () => void
}) {
  const root = createRootSubscription<
    undefined,
    typeof changed,
    WorkspaceReadGrantWatchResult
  >(
    signal,
    failConnection,
    // 此通知沿用无参数协议，实例编号仅用于精确退订，不能传给发送层的写出前核权回调。
    (hint) => send(hint),
    (_watching, watchId) => ({
      status: 'watching',
      ...(watchId && { watchId }),
    }),
    () => false,
  )
  let legacy = false
  return {
    get occupied() {
      return root.occupied
    },
    close: root.close,
    unwatch: (watchId: string) => root.unwatch(watchId, () => true),
    async subscribe(
      observe: (onChange: () => void) => () => void,
      hasCapacity: boolean,
      reply: (
        result: RuntimeResult<WorkspaceReadGrantWatchResult>,
      ) => Promise<boolean>,
      releasable = false,
    ) {
      if (signal.aborted) return
      if (root.occupied && !releasable && legacy) {
        await reply(watching)
        return
      }
      if (!root.occupied) legacy = !releasable
      return root.subscribe(
        async (_params, notify) => {
          const detach = observe(() => notify(changed))
          return {
            ok: true,
            value: {
              async close() {
                detach()
              },
            },
          }
        },
        undefined,
        hasCapacity,
        reply,
        releasable,
      )
    },
  }
}
