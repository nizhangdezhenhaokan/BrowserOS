import {
  createWorkspaceTaskProgress,
  type ObserveWorkspaceTask,
  type WorkspaceTaskSnapshot,
} from '@browseros/harness-client-ui/workspace-progress'
import type { TurnReadResult } from '@browseros/harness-protocol/app/turn'
import { watchSidebarProgress } from './harness-sidebar-progress'
import {
  bindWorkspaceInterrupt,
  type WorkspaceInterrupts,
  type WorkspaceInterruptWatch,
  watchWorkspaceInterrupts,
} from './harness-workspace-interrupt'
import { openHarnessWorkspacePreview } from './harness-workspace-preview'
import {
  type RecentHarnessWorkspaceReceipt,
  watchRecentHarnessWorkspaceReceipt,
} from './harness-workspace-receipt'
import { createHarnessWorkspaceTaskClient } from './harness-workspace-task'

function observerFor(
  saved: RecentHarnessWorkspaceReceipt,
  watch?: WorkspaceInterruptWatch,
  attemptId?: string,
): ObserveWorkspaceTask {
  return async (signal, publish, fail) => {
    const show = ({ status, throughSeq }: WorkspaceTaskSnapshot) => {
      // 取消时原任务也可能已经完成。沿用同一授予复核入口，不重新读取文件。
      publish(
        { status, throughSeq },
        status === 'completed' && saved.workspaceId
          ? (view) => openHarnessWorkspacePreview(saved, view)
          : undefined,
      )
    }
    const interrupt =
      watch && bindWorkspaceInterrupt(watch, saved, signal, show)
    const client = createHarnessWorkspaceTaskClient(
      () => fail('disconnected'),
      undefined,
      interrupt?.guard,
    )
    signal.addEventListener(
      'abort',
      () => {
        // 先让 observeTurn 的组合信号精确退订，再关闭本次独占的连接。
        queueMicrotask(() => client.close())
      },
      { once: true },
    )
    // 普通查看和重连不消费其他页的尝试。只有显式核对才可解锁再次取消。
    const selected = attemptId
    attemptId = undefined
    const { snapshot, connection, checked } = selected
      ? await client.checkOriginalInterrupt(saved, selected, signal)
      : await client.queryOriginalTask(saved, signal)
    const apply = ({ turn, throughSeq }: TurnReadResult) => {
      if (connection.aborted || signal.aborted) return
      const update = interrupt?.apply ?? show
      update({ status: turn.status, throughSeq })
    }
    apply(snapshot)
    if (signal.aborted || connection.aborted) return
    // 另一页在查询期间结清或替换了尝试，迟到的快照只能续接原进度。
    if (!selected || checked) interrupt?.present(client, connection, selected)
    client.followTurn(
      saved,
      { connection, afterSeq: snapshot.throughSeq },
      signal,
      apply,
      () => fail('unavailable'),
    )
  }
}

export function createSidebarWorkspaceProgress(controls?: WorkspaceInterrupts) {
  return createWorkspaceTaskProgress((offer, select) => {
    let watch: WorkspaceInterruptWatch | undefined
    function clear() {
      watch?.unwatch()
      watch = undefined
    }
    const stop = watchSidebarProgress(
      watchRecentHarnessWorkspaceReceipt,
      (saved) => {
        if (controls && !watch)
          watch = watchWorkspaceInterrupts(controls, saved, async (pending) => {
            const owner = watch
            if (!owner) return
            await select(observerFor(pending.target, owner, pending.attemptId))
            await owner.refresh()
          })
        return observerFor(saved, watch)
      },
      (observe) => {
        if (!observe) clear()
        offer(observe)
      },
    )
    return () => {
      stop()
      clear()
    }
  })
}
