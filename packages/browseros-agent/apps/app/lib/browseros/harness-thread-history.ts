import {
  ThreadDirectoryError,
  type ThreadHistoryReader,
  type ThreadHistoryTarget,
} from '@browseros/harness-client-ui/thread-history'
import { isDirectoryThread } from '@browseros/harness-protocol/app/thread'
import { bindChatSubmit } from './harness-chat-submit'
import type { createBrowserOSHarnessClient } from './harness-connection'
import { bindDiagnostics } from './harness-diagnostics'
import { bindThreadControls } from './harness-thread-controls'
import { watchHarnessHistory } from './harness-thread-history-watch'
import {
  confirmThread,
  readSignedThread,
  threadReadError,
} from './harness-thread-list'
import {
  bindAgentExecution,
  bindHarnessThreadTurn,
  bindThreadLocator,
} from './harness-thread-turn'
import { checkedThreadRead } from './harness-thread-watch-connection'

type Client = ReturnType<typeof createBrowserOSHarnessClient>

function validate({ scope, snapshot, throughSeq }: ThreadHistoryTarget) {
  if (
    !isDirectoryThread(snapshot.thread) ||
    snapshot.thread.profileId !== scope.profileId ||
    !Number.isSafeInteger(throughSeq) ||
    throughSeq < 1 ||
    throughSeq > snapshot.throughSeq
  )
    throw new ThreadDirectoryError('invalid')
}

async function page(
  client: Client,
  target: ThreadHistoryTarget,
  cursor: string | undefined,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  try {
    return await client.readHistoryPage(
      {
        threadId: target.snapshot.thread.threadId,
        throughSeq: target.throughSeq,
        limit: 8,
        ...(cursor !== undefined && { cursor }),
      },
      { signal },
    )
  } catch (error) {
    throw threadReadError(error, 'history')
  }
}

export const harnessThreadHistory: ThreadHistoryReader = {
  observe(target, signal, observer) {
    validate(target)
    const {
      scope,
      snapshot: { thread },
    } = target
    return watchHarnessHistory(
      target,
      signal,
      observer,
      (client, watching, connected, _scope, details) => {
        observer.ready({
          signal: connected,
          inspection: bindDiagnostics(client, scope, connected),
          chat: bindChatSubmit(client, scope, thread, connected),
          watching,
          readTurn: bindHarnessThreadTurn(client, connected, thread.threadId),
          readExecution: bindAgentExecution(client, connected, thread.threadId),
          locate: bindThreadLocator(client, connected, thread.threadId),
          bindInterrupt: bindThreadControls(
            client,
            scope,
            thread.threadId,
            details,
          ),
          async confirm(previous, request) {
            return checkedThreadRead(connected, request, async (deadline) => {
              try {
                return await confirmThread(
                  client,
                  scope,
                  {
                    ...thread,
                    scope,
                    updatedAt: previous.thread.updatedAt,
                    throughSeq: previous.throughSeq,
                  },
                  deadline,
                )
              } catch (error) {
                throw threadReadError(error, 'directory')
              }
            })
          },
          page(window, cursor, { signal }) {
            validate(window)
            if (
              window.scope !== scope ||
              window.snapshot.thread.threadId !== thread.threadId
            )
              throw new ThreadDirectoryError('changed')
            return checkedThreadRead(connected, signal, (deadline) =>
              page(client, window, cursor, deadline),
            )
          },
        })
      },
    )
  },
  // 单页调用仍支持无订阅的调用方。已打开面板的全部核对与分页只走上面的同一连接。
  page(target, cursor, options) {
    validate(target)
    const { scope, snapshot } = target
    const { thread } = snapshot
    return readSignedThread(
      scope,
      options,
      async (client, identity, signal) => {
        await confirmThread(
          client,
          identity,
          { ...thread, scope, throughSeq: snapshot.throughSeq },
          signal,
        )
        return page(client, target, cursor, signal)
      },
    )
  },
}
