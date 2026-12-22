import type {
  ThreadDirectoryScope,
  ThreadHistoryObserver,
  ThreadHistoryTarget,
} from '@browseros/harness-client-ui/thread-history'
import {
  HISTORY_CHANGED,
  HISTORY_WATCH_METHOD,
} from '@browseros/harness-protocol/app/history'
import type { createBrowserOSHarnessClient } from './harness-connection'
import type { ThreadDetailSlot } from './harness-thread-detail-watch'
import { watchThreadConnection } from './harness-thread-watch-connection'

/** 目录和正文互斥挂载，各自只观察当前连接的签名目标。 */
export function watchHarnessHistory(
  target: ThreadHistoryTarget,
  lifetime: AbortSignal,
  observer: ThreadHistoryObserver,
  ready: (
    client: ReturnType<typeof createBrowserOSHarnessClient>,
    watching: boolean,
    signal: AbortSignal,
    scope: ThreadDirectoryScope,
    details?: ThreadDetailSlot,
  ) => void,
) {
  return watchThreadConnection(target.scope, lifetime, {
    method: HISTORY_CHANGED,
    subscribe: (client, signal) =>
      client.request(
        HISTORY_WATCH_METHOD,
        {
          threadId: target.snapshot.thread.threadId,
          throughSeq: target.throughSeq,
        },
        { signal },
      ),
    changed: () => observer.changed(),
    reconnecting: () => observer.reconnecting(),
    unavailable: () => observer.unavailable(),
    ready,
  })
}
