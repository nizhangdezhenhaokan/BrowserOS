import {
  ThreadDirectoryError,
  type ThreadDirectoryReader,
  type ThreadDirectoryScope,
} from '@browseros/harness-client-ui/thread-history'
import {
  THREAD_LIST_CHANGED,
  THREAD_LIST_WATCH_METHOD,
} from '@browseros/harness-protocol/app/thread'
import { createHarnessChat } from './harness-chat-submit'
import { bindDiagnostics } from './harness-diagnostics'
import { sameHarnessReceiptBinding } from './harness-session-receipt'
import { bindThreadControls } from './harness-thread-controls'
import {
  confirmThread,
  harnessThreadList,
  readThreadListPage,
  threadReadError,
} from './harness-thread-list'
import {
  bindAgentExecution,
  bindHarnessThreadTurn,
  bindThreadLocator,
} from './harness-thread-turn'
import {
  checkedThreadRead,
  watchThreadConnection,
} from './harness-thread-watch-connection'

/** 每个可见目录只取一张票。列表、续页与选中核对均在本代观察连接上完成。 */
export const harnessThreadDirectory: ThreadDirectoryReader = {
  ...harnessThreadList,
  observe(expected, lifetime, observer) {
    return watchThreadConnection(expected, lifetime, {
      method: THREAD_LIST_CHANGED,
      subscribe: (client, signal) =>
        client.request(THREAD_LIST_WATCH_METHOD, {}, { signal }),
      changed: () => observer.changed(),
      reconnecting: () => observer.reconnecting(),
      unavailable: () => observer.unavailable(),
      ready(client, watching, signal, scope, details) {
        function check<T>(
          identity: ThreadDirectoryScope | undefined,
          request: AbortSignal,
          read: (signal: AbortSignal) => Promise<T>,
        ) {
          return checkedThreadRead(signal, request, async (deadline) => {
            if (identity && !sameHarnessReceiptBinding(identity, scope))
              throw new ThreadDirectoryError('changed')
            try {
              return await read(deadline)
            } catch (error) {
              throw threadReadError(error, 'directory')
            }
          })
        }
        observer.ready({
          scope,
          signal,
          watching,
          inspection: bindDiagnostics(client, scope, signal),
          createChat: () => createHarnessChat(client, scope, signal),
          readTurn: bindHarnessThreadTurn(client, signal),
          readExecution: bindAgentExecution(client, signal),
          locate: bindThreadLocator(client, signal),
          bindInterrupt: bindThreadControls(client, scope, undefined, details),
          page(params, options) {
            return check(params.scope, options.signal, (deadline) => {
              if (params.cursor !== undefined && !params.scope)
                throw new ThreadDirectoryError('invalid')
              return readThreadListPage(client, scope, params, deadline)
            })
          },
          select(target, options) {
            return check(target.scope, options.signal, (deadline) =>
              confirmThread(client, scope, target, deadline),
            )
          },
        })
      },
    })
  },
}
