import type {
  BrowserDelegation,
  WatchTaskDetail,
} from '@browseros/harness-client-ui/browser-progress'
import type { BrowserTurnDelegationReadParams } from '@browseros/harness-protocol/app/browser-turn'
import { createBrowserWatchReader } from './harness-browser-turn-watch'

import type { ThreadDetailConnection } from './harness-thread-detail-watch'

export type { ThreadDetailConnection } from './harness-thread-detail-watch'

/** 观察与手动读共用同一原接纳、父子校验及连接代。结束提示只触发最后一次补读。 */
export function watchThreadDelegation(
  { slot, client }: ThreadDetailConnection,
  { threadId, turnId, acceptedSeq }: BrowserTurnDelegationReadParams,
  owner: AbortSignal,
  minimum: () => number,
  read: (signal: AbortSignal) => Promise<BrowserDelegation>,
): WatchTaskDetail<BrowserDelegation> {
  const target = { threadId, turnId, acceptedSeq }
  return (lifetime, update) => {
    const local = new AbortController()
    const signal = AbortSignal.any([owner, lifetime, local.signal])
    const current = {
      client: read,
      signal,
      reconnect: slot.reconnect,
      mode: 'watching' as 'manual' | 'watching' | 'ended',
    }
    let ready = false
    const load = createBrowserWatchReader<BrowserDelegation, typeof read>(
      (inspect, deadline) => inspect(deadline),
      minimum,
      undefined,
      (next) => {
        if (signal.aborted) return
        if (
          next.state === 'unavailable' ||
          (next.state === 'ready' && next.mode !== 'watching')
        )
          local.abort()
        update(next)
      },
      () => {},
    )
    function refresh() {
      if (ready && !signal.aborted) void load(current, signal)
    }
    void slot
      .run(signal, {
        open: (deadline) =>
          client.request(
            'browser/turn/delegation/watch',
            { ...target, releasable: true },
            { signal: deadline },
          ),
        release: (watchId, deadline) =>
          client.request(
            'browser/turn/delegation/unwatch',
            { ...target, watchId },
            { signal: deadline },
          ),
        ready(receipt) {
          if (receipt?.status === 'watching' && !receipt.watchId) {
            slot.reconnect()
            return
          }
          ready = true
          current.mode = receipt?.status ?? 'manual'
          refresh()
        },
        changed(message, watchId) {
          if (
            message.method !== 'browser/turn/delegation/changed' ||
            message.params.watchId !== watchId ||
            current.mode !== 'watching'
          )
            return
          if (message.params.status === 'ended') current.mode = 'ended'
          refresh()
        },
      })
      .catch(() => {
        if (!signal.aborted) update({ state: 'unavailable' })
      })
    return { refresh }
  }
}
