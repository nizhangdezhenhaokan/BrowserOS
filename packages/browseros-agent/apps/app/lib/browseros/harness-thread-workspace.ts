import {
  type BindThreadInterrupt,
  createThreadWorkspace,
  type ThreadDirectoryScope,
} from '@browseros/harness-client-ui/thread-history'
import { createWorkspaceTaskInterrupt } from '@browseros/harness-client-ui/workspace-progress'
import type { ThreadTurnView } from '@browseros/harness-protocol/app/turn'
import {
  interruptTargetKey,
  isInterruptSettled,
} from './harness-session-interrupt'
import type { ThreadClient } from './harness-thread-controls'
import type { ThreadDetailSlot } from './harness-thread-detail-watch'
import {
  bindWorkspaceInterrupt,
  watchWorkspaceInterrupts,
} from './harness-workspace-interrupt'
import type { PendingHarnessWorkspaceInterrupt } from './harness-workspace-pending-interrupt'
import { openThreadWorkspacePreview } from './harness-workspace-preview'
import {
  borrowWorkspaceTask,
  WorkspaceInterruptRegistrationError,
} from './harness-workspace-task'

/** 只使用已确认原执行。现行授予不能冒充原授予，正文由 Host 从原工具结算独立交付。 */
export function bindThreadWorkspace(
  { turn, signal, confirmReply, recheck }: Parameters<BindThreadInterrupt>[0],
  client: ThreadClient,
  scope: ThreadDirectoryScope,
  slot?: ThreadDetailSlot,
) {
  const { threadId, turnId, acceptedSeq } = turn
  const saved = {
    ...scope,
    receipt: { threadId, turnId, acceptedSeq, status: 'created' as const },
  }
  let current: ThreadTurnView | undefined
  let verified: ThreadTurnView | undefined
  let checking: AbortController | undefined
  const controls = createWorkspaceTaskInterrupt()
  const watch = watchWorkspaceInterrupts(controls, saved, check, true)
  const interrupt = bindWorkspaceInterrupt(
    watch,
    saved,
    signal,
    ({ status, throughSeq }) => {
      if (
        status === 'cancelling' ||
        status === 'completed' ||
        status === 'interrupted' ||
        status === 'failed' ||
        status === 'cancelled'
      )
        confirmReply({ status, throughSeq })
    },
  )
  const task = borrowWorkspaceTask(client, {
    ...interrupt.guard,
    settlement: signal,
  })
  const preview = createThreadWorkspace(signal, async (lifetime) => {
    if (
      !slot ||
      current?.status !== 'completed' ||
      verified?.throughSeq !== current.throughSeq
    )
      throw new Error('原工作区结果不可用')
    return openThreadWorkspacePreview(
      { slot, client },
      saved,
      signal,
      lifetime,
      task.readResult,
    )
  })
  signal.addEventListener(
    'abort',
    () => {
      checking?.abort()
      task.release()
      watch.unwatch()
    },
    { once: true },
  )

  // 只在用户点击后核对所选尝试。状态订阅、重挂和另一页的提示都不消费取消回执。
  async function check(pending: PendingHarnessWorkspaceInterrupt) {
    const { snapshot, connection, checked } = await task.checkOriginalInterrupt(
      saved,
      pending.attemptId,
      signal,
    )
    signal.throwIfAborted()
    const {
      turn: { status },
      throughSeq,
    } = snapshot
    interrupt.apply({ status, throughSeq })
    if (checked && !isInterruptSettled(status))
      interrupt.present(stop, connection, pending.attemptId)
    await watch.refresh()
  }

  const stop: Pick<typeof task, 'interrupt'> = {
    async interrupt(original, connected, checked) {
      if (!connected || connected.aborted || signal.aborted)
        throw new WorkspaceInterruptRegistrationError('已断开')
      const before = verified
      return navigator.locks.request(
        `harness.workspace.interrupt:${interruptTargetKey(saved)}`,
        { ifAvailable: true },
        async (lock) => {
          if (!lock || !before || isInterruptSettled(before.status))
            throw new WorkspaceInterruptRegistrationError('原任务已变化')
          const request = AbortSignal.any([
            signal,
            connected,
            AbortSignal.timeout(10_000),
          ])
          const latest = await recheck(request)
          request.throwIfAborted()
          if (
            latest.throughSeq !== before.throughSeq ||
            current?.throughSeq !== before.throughSeq ||
            latest.acceptedSeq !== acceptedSeq ||
            latest.status !== before.status
          )
            throw new WorkspaceInterruptRegistrationError('原执行状态已变化')
          return task.interrupt(original, connected, checked)
        },
      )
    },
  }

  async function verify(next: ThreadTurnView, request: AbortSignal) {
    const { snapshot, connection } = await task.queryOriginalTask(
      saved,
      request,
    )
    request.throwIfAborted()
    if (
      !current ||
      next.throughSeq !== current.throughSeq ||
      next.status !== current.status ||
      snapshot.throughSeq !== next.throughSeq ||
      snapshot.turn.status !== next.status
    )
      return
    verified = next
    interrupt.remember(next)
    preview.allow(!!slot && next.status === 'completed')
    if (!isInterruptSettled(next.status)) interrupt.present(stop, connection)
  }
  function update(next: ThreadTurnView | undefined) {
    current = next
    if (
      !next ||
      verified?.throughSeq !== next.throughSeq ||
      verified.status !== next.status
    ) {
      checking?.abort()
      verified = undefined
      interrupt.withdraw()
      if (next?.status !== 'completed') preview.allow(false)
    }
    if (!next) return
    if (isInterruptSettled(next.status)) interrupt.remember(next)
    if (
      controls.source.getSnapshot().busy ||
      verified?.throughSeq === next.throughSeq
    )
      return
    checking?.abort()
    checking = new AbortController()
    const request = AbortSignal.any([checking.signal, signal])
    void verify(next, request).catch(() => {
      if (!request.aborted) preview.allow(false)
    })
  }
  update(turn)
  return { source: controls.source, workspace: preview.source, update }
}
