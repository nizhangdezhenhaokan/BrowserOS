import {
  BROWSER_TURN_DELEGATION_CHANGED,
  BrowserTurnDelegationChangedNotificationSchema,
  type BrowserTurnDelegationReadParams,
  type BrowserTurnDelegationWatchResult,
} from '@browseros/harness-protocol/app/browser-turn'
import type { JsonRpcMessage } from '@browseros/harness-protocol/rpc/messages'
import { JSON_RPC_VERSION } from '@browseros/harness-protocol/rpc/version'
import { createRootSubscription } from './root-subscription'

/** 连接不能借重复的观察请求换绑子目标。 */
export function createBrowserDelegationSubscription(
  signal: AbortSignal,
  send: (message: JsonRpcMessage) => Promise<boolean>,
  failConnection: () => void,
) {
  return createRootSubscription<
    BrowserTurnDelegationReadParams,
    BrowserTurnDelegationWatchResult,
    BrowserTurnDelegationWatchResult
  >(
    signal,
    failConnection,
    (hint, watchId) => {
      if ('watchId' in hint) throw new Error('观察实例仅由本连接分配')
      return send(
        BrowserTurnDelegationChangedNotificationSchema.parse({
          jsonrpc: JSON_RPC_VERSION,
          method: BROWSER_TURN_DELEGATION_CHANGED,
          params: { ...hint, ...(watchId && { watchId }) },
        }),
      )
    },
    (watching, watchId) => ({
      status: watching ? 'watching' : 'ended',
      ...(watchId && { watchId }),
    }),
    (hint) => hint.status === 'ended',
  )
}
