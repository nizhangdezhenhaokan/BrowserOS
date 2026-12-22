import {
  acceptsWorkspaceTaskSnapshot,
  type createWorkspaceTaskInterrupt,
  type WorkspaceTaskSnapshot,
} from '@browseros/harness-client-ui/workspace-progress'
import { sameHarnessReceiptBinding } from './harness-session-receipt'
import {
  isWorkspaceInterruptSettled,
  matchesHarnessWorkspaceInterrupt,
  type PendingHarnessWorkspaceInterrupt,
  watchPendingHarnessWorkspaceInterrupts,
} from './harness-workspace-pending-interrupt'
import type { RecentHarnessWorkspaceReceipt } from './harness-workspace-receipt'
import {
  type createHarnessWorkspaceTaskClient,
  isDefinitivelyRejectedWorkspaceInterrupt,
  WorkspaceInterruptRegistrationError,
} from './harness-workspace-task'

export type WorkspaceInterrupts = ReturnType<
  typeof createWorkspaceTaskInterrupt
>
type Client = ReturnType<typeof createHarnessWorkspaceTaskClient>

// 监听器只在同一 Host 代、Profile 和主体内存活。页面只需要原任务标识和操作。
function target({ receipt }: RecentHarnessWorkspaceReceipt) {
  const { threadId, turnId, acceptedSeq } = receipt
  return { key: JSON.stringify([threadId, turnId, acceptedSeq]), turnId }
}

export function watchWorkspaceInterrupts(
  controls: WorkspaceInterrupts,
  identity: RecentHarnessWorkspaceReceipt,
  select: (pending: PendingHarnessWorkspaceInterrupt) => Promise<void>,
  originalOnly = false,
) {
  let current: { key: string; snapshot: WorkspaceTaskSnapshot } | undefined
  const records = watchPendingHarnessWorkspaceInterrupts((entries) => {
    controls.restore(
      entries
        .filter((entry) =>
          originalOnly
            ? matchesHarnessWorkspaceInterrupt(entry, identity)
            : sameHarnessReceiptBinding(identity, entry.target),
        )
        .map((entry) => ({
          ...target(entry.target),
          attemptId: entry.attemptId,
          hidden: !originalOnly && !!entry.hiddenFromList,
          check: () => select(entry),
        })),
    )
  })
  return {
    controls,
    refresh: records.refresh,
    previous(key: string) {
      return current?.key === key ? current.snapshot : undefined
    },
    remember(key: string, snapshot: WorkspaceTaskSnapshot) {
      current = { key, snapshot }
    },
    unwatch() {
      records.unwatch()
      controls.reset()
    },
  }
}

export type WorkspaceInterruptWatch = ReturnType<
  typeof watchWorkspaceInterrupts
>

/** 进度和停止绑定同一次观察。核对后只允许在取得快照的原连接上再次显式取消。 */
export function bindWorkspaceInterrupt(
  watch: WorkspaceInterruptWatch,
  saved: RecentHarnessWorkspaceReceipt,
  signal: AbortSignal,
  publish: (snapshot: WorkspaceTaskSnapshot) => void,
) {
  const task = target(saved)
  const lifetime = new AbortController()
  const scope = AbortSignal.any([signal, lifetime.signal])
  function accepts(next: WorkspaceTaskSnapshot) {
    const previous = watch.previous(task.key)
    return !previous || acceptsWorkspaceTaskSnapshot(previous, next)
  }

  function remember(next: WorkspaceTaskSnapshot) {
    if (signal.aborted || !accepts(next)) return
    watch.remember(task.key, next)
    if (isWorkspaceInterruptSettled(next.status)) lifetime.abort()
    return true
  }
  function apply(next: WorkspaceTaskSnapshot) {
    if (remember(next)) publish(next)
  }

  let button: AbortController | undefined
  function withdraw() {
    button?.abort()
    button = undefined
  }
  function present(
    client: Pick<Client, 'interrupt'>,
    connection: AbortSignal,
    checkedAttemptId?: string,
  ) {
    if (scope.aborted || connection.aborted) return
    withdraw()
    button = new AbortController()
    watch.controls.present(
      {
        ...task,
        checkedAttemptId,
        async stop() {
          try {
            const result = await client.interrupt(
              saved,
              connection,
              checkedAttemptId,
            )
            if ('pendingAttemptId' in result) return 'unconfirmed'
            if (!connection.aborted) apply(result)
            return 'accepted'
          } catch (error) {
            if (error instanceof WorkspaceInterruptRegistrationError)
              return 'unregistered'
            if (isDefinitivelyRejectedWorkspaceInterrupt(error)) return 'denied'
            return 'unconfirmed'
          } finally {
            // 通知可能晚于请求返回，或浏览器只支持主动刷新。
            await watch.refresh()
          }
        },
      },
      AbortSignal.any([scope, connection, button.signal]),
      signal,
    )
  }

  return {
    guard: { signal: scope, accepts },
    apply,
    present,
    remember,
    withdraw,
  }
}
