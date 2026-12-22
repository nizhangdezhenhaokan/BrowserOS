import {
  type BrowserTurnObservation,
  type BrowserTurnState,
  type createBrowserTurnApproval,
  createBrowserTurnProgress,
} from '@browseros/harness-client-ui/browser-progress'
import { isTerminalTurnStatus } from '@browseros/harness-protocol/app/turn'
import {
  browserApprovalCheck,
  browserApprovalPrompt,
} from './harness-browser-approval'
import { watchBrowserApprovalAttempts } from './harness-browser-approval-attempt'
import { createBrowserDelegationReader } from './harness-browser-delegation'
import { createBrowserDelegationWatch } from './harness-browser-delegation-watch'
import {
  type BrowserInterrupts,
  type BrowserInterruptWatch,
  readBrowserProgress,
  watchBrowserInterrupts,
} from './harness-browser-interrupt'
import { watchBrowserOutline } from './harness-browser-outline'
import type { PendingBrowserInterrupt } from './harness-browser-pending-interrupt'
import {
  type BrowserTurnTarget,
  watchRecentHarnessBrowserReceipt,
} from './harness-browser-receipt'
import {
  readHarnessBrowserTurnSummary,
  withOriginalBrowserConnection,
} from './harness-browser-turn'
import { createBrowserTurnWatch } from './harness-browser-turn-watch'
import { sameHarnessReceiptBinding } from './harness-session-receipt'
import { watchSidebarProgress } from './harness-sidebar-progress'

type Approvals = ReturnType<typeof createBrowserTurnApproval>
type Shell = { approvals: Approvals; current?: BrowserTurnTarget }

function readerFor(
  saved: BrowserTurnTarget,
  shell: Shell,
  interrupts?: BrowserInterruptWatch,
  selected?: PendingBrowserInterrupt,
): BrowserTurnObservation {
  const { receipt } = saved
  let latest = receipt.acceptedSeq
  const readDelegation = createBrowserDelegationReader(saved)

  function present(
    {
      snapshot,
      pendingApproval,
      onActive,
    }: Awaited<ReturnType<typeof readBrowserProgress>>,
    watchDelegation: ReturnType<typeof createBrowserDelegationWatch>,
  ): BrowserTurnState {
    const {
      throughSeq,
      turn: { status },
    } = snapshot
    latest = Math.max(latest, throughSeq)
    const progress = {
      status,
      throughSeq,
      approvalExpiresAt: pendingApproval?.expiresAt ?? null,
      readDelegation,
      watchDelegation,
      readExecution: (view: AbortSignal, minThroughSeq: number) =>
        withOriginalBrowserConnection(saved, view, (client, signal) => {
          const { threadId, turnId, acceptedSeq } = receipt
          return client.readExecution(
            { threadId, turnId, acceptedSeq, throughSeq: minThroughSeq },
            signal,
          )
        }),
      ...(onActive && { onActive }),
      // 取消与正常完成竞争时，也按实际完成水位校验原接纳的正文。
      ...(!saved.purpose && {
        readSummary: (view: AbortSignal, minThroughSeq: number) =>
          withOriginalBrowserConnection(saved, view, async (client, signal) => {
            const summary = await readHarnessBrowserTurnSummary(
              client,
              receipt,
              minThroughSeq,
              signal,
            )
            return summary?.text ?? null
          }),
      }),
    }
    if (pendingApproval) {
      const prompt = browserApprovalPrompt(
        saved,
        pendingApproval,
        throughSeq,
        shell,
      )
      return {
        ...progress,
        onPending: (signal, clearHint) =>
          shell.approvals.present(prompt, signal, clearHint),
      }
    }
    return progress
  }

  return {
    ...(saved.purpose && {
      presentation: { outline: watchBrowserOutline(saved, () => latest) },
    }),
    watch(lifetime, update) {
      // 一次查看只建一条原任务订阅。详情按需加入，收起详情不影响根观察。
      shell.current = saved
      lifetime.addEventListener(
        'abort',
        () => {
          if (shell.current === saved) shell.current = undefined
        },
        { once: true },
      )
      const source = createBrowserTurnWatch(saved)
      const detail = createBrowserDelegationWatch(source, readDelegation)
      let initial: { selected?: PendingBrowserInterrupt } | undefined = {
        selected,
      }
      selected = undefined
      const root = source.watch(
        async (client, signal) => {
          // 重连和自动补查不消费核对意图，也不能替用户解锁再次取消。
          const check = initial
          initial = undefined
          const result = await readBrowserProgress(
            client,
            saved,
            signal,
            interrupts,
            check,
          )
          const state = present(result, detail)
          const bind = state.onActive
          if (!bind) return state
          return {
            ...state,
            onActive: (scope, settle, clearHint, view) =>
              bind(
                scope,
                (next) => {
                  if (isTerminalTurnStatus(next.status)) source.finish()
                  settle(next)
                },
                clearHint,
                view,
              ),
          } satisfies BrowserTurnState
        },
        () => interrupts?.minimum(saved) ?? receipt.acceptedSeq,
        (state) => isTerminalTurnStatus(state.status),
      )
      return root(lifetime, update)
    },
  }
}

export function createSidebarBrowserProgress(
  approvals: Approvals,
  controls?: BrowserInterrupts,
) {
  return createBrowserTurnProgress((offer, select) => {
    const shell: Shell = { approvals }
    let interrupts: BrowserInterruptWatch | undefined
    let attempts: ReturnType<typeof watchBrowserApprovalAttempts> | undefined
    function clear() {
      attempts?.unwatch()
      attempts = undefined
      approvals.reset()
      interrupts?.unwatch()
      interrupts = undefined
    }
    const stop = watchSidebarProgress(
      watchRecentHarnessBrowserReceipt,
      (saved) => {
        // 同一身份的新接纳不能覆盖仍待核对的原审批。切换身份时先由 watchSidebarProgress 清理。
        if (!attempts) {
          attempts = watchBrowserApprovalAttempts((entries) => {
            approvals.restore(
              entries
                .filter((item) => sameHarnessReceiptBinding(saved, item))
                .map((item) => browserApprovalCheck(item, shell)),
            )
          })
        }
        if (controls && !interrupts) {
          interrupts = watchBrowserInterrupts(
            controls,
            saved,
            async (entry) => {
              const owner = interrupts
              if (!owner) return
              await select(readerFor(entry.target, shell, owner, entry))
              await owner.refresh()
            },
          )
        }
        return readerFor(saved, shell, interrupts)
      },
      (read) => {
        if (!read) clear()
        offer(read)
      },
    )
    return () => {
      stop()
      clear()
    }
  })
}
