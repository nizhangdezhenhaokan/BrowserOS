import { createTurnInterrupt } from '@browseros/harness-client-ui/browser-progress'
import type {
  BindThreadInterrupt,
  ThreadDirectoryScope,
} from '@browseros/harness-client-ui/thread-history'
import type { ThreadTurnView } from '@browseros/harness-protocol/app/turn'
import {
  checkInterruptWatermark,
  type InterruptConnection,
  readPendingInterrupt,
  watchBrowserInterrupts,
} from './harness-browser-interrupt'
import {
  browserInterrupts,
  type PendingBrowserInterrupt,
} from './harness-browser-pending-interrupt'
import { browserRootControl } from './harness-browser-turn'
import type { createBrowserOSHarnessClient } from './harness-connection'
import { isInterruptSettled } from './harness-session-interrupt'
import { createThreadApproval } from './harness-thread-approval'
import { bindThreadDelegation } from './harness-thread-delegation'
import type { ThreadDetailSlot } from './harness-thread-detail-watch'
import { bindThreadSummary } from './harness-thread-summary'

/** 只借目录或正文的原代连接。普通状态读取不能证明 Browser 接纳，也不能授权停止。 */
export function bindHarnessThreadInterrupt(
  client: Pick<ReturnType<typeof createBrowserOSHarnessClient>, 'request'>,
  scope: ThreadDirectoryScope,
  originalThread?: string,
  details?: ThreadDetailSlot,
): BindThreadInterrupt {
  const browser = browserRootControl(client)
  return ({ snapshot, turn, signal, confirmReply, recheck }) => {
    const { threadId, turnId, acceptedSeq } = turn
    const { thread } = snapshot
    if (
      signal.aborted ||
      thread.profileId !== scope.profileId ||
      thread.threadId !== threadId ||
      (originalThread !== undefined && originalThread !== threadId) ||
      thread.archived ||
      thread.origin.type !== 'root' ||
      thread.agentDefinitionId !== 'orchestrator' ||
      thread.driver !== 'native-loop'
    )
      return

    const saved = { ...scope, receipt: { threadId, turnId, acceptedSeq } }
    const controls = createTurnInterrupt()
    const approval = createThreadApproval(browser, saved, signal, recheck)
    let current: ThreadTurnView | undefined
    const delegation = bindThreadDelegation(
      browser,
      saved,
      signal,
      () => current?.throughSeq ?? turn.throughSeq,
      details ? { client, slot: details } : undefined,
    )
    let action: AbortController | undefined

    function deadline() {
      return AbortSignal.any([signal, AbortSignal.timeout(10_000)])
    }

    // 在跨页原任务锁内串行补查，拒绝另一页已结算、离槽或中途换轮的旧点击。
    const borrow: InterruptConnection = async (_saved, lifetime, send) => {
      const request = AbortSignal.any([deadline(), lifetime])
      const before = current
      const eligible = action?.signal
      if (
        !eligible ||
        eligible.aborted ||
        !before ||
        isInterruptSettled(before.status)
      )
        throw new Error('原执行已失效')
      const next = await recheck(request)
      request.throwIfAborted()
      if (
        !current ||
        next.throughSeq !== before.throughSeq ||
        next.throughSeq !== current.throughSeq ||
        isInterruptSettled(next.status)
      )
        throw new Error('原执行状态已变化')
      return send(browser, request, eligible)
    }

    const watch = watchBrowserInterrupts(controls, saved, check, borrow)
    signal.addEventListener(
      'abort',
      () => {
        action?.abort()
        watch.unwatch()
      },
      { once: true },
    )

    async function check(selected: PendingBrowserInterrupt) {
      const request = deadline()
      await readPendingInterrupt(saved, selected)
      const next = await recheck(request)
      request.throwIfAborted()
      const pending = await readPendingInterrupt(saved, selected)
      request.throwIfAborted()
      if (checkInterruptWatermark(pending, next)) {
        await browserInterrupts.clear(selected, request)
        await watch.refresh()
        return
      }
      await present(next, selected)
    }

    async function present(
      value: ThreadTurnView,
      selected?: PendingBrowserInterrupt,
    ) {
      if (
        current !== value ||
        signal.aborted ||
        isInterruptSettled(value.status)
      )
        return
      action?.abort()
      approval.withdraw()
      action = new AbortController()
      const active = AbortSignal.any([signal, action.signal])
      const request = AbortSignal.any([active, AbortSignal.timeout(10_000)])
      const evidence = await delegation.read(request)
      const pending = await readPendingInterrupt(saved, selected)
      request.throwIfAborted()
      if (pending && !selected) return
      watch.bind(saved, value, selected?.attemptId)(
        active,
        // 取消回复只触发原执行补查，不能推进正文水位或宣布实际终态。
        confirmReply,
        approval.withdraw,
        signal,
      )
      if (!pending && evidence?.approval === 'pending')
        approval.present(value, active)
    }

    function update(next: ThreadTurnView | undefined) {
      if (signal.aborted || current === next) return
      const previous = current
      current = next
      if (!next || isInterruptSettled(next.status)) {
        action?.abort()
        // 首次展开已离槽的原任务，仍要独立证明其 Browser 接纳。只读，不恢复操作。
        if (next && !delegation.source.getSnapshot())
          void delegation.read(signal).catch(() => {})
        return
      }
      // 核对和提交过程由原点击独占。订阅重读不得解锁重发。
      const stop = controls.source.getSnapshot()
      if (stop.busy) {
        if (previous && previous.throughSeq !== next.throughSeq) action?.abort()
        return
      }
      if (
        previous?.throughSeq === next.throughSeq &&
        stop.action &&
        // 停止登记失败时原提示已撤下，手动刷新需要从接纳证明重新开始。
        !stop.notice &&
        action
      ) {
        // 手动刷新也要核验原文档。授予变化不一定产生新的 Thread 提交。
        approval.refresh(next, action.signal)
        return
      }
      void present(next).catch(() => {
        // 普通根、证据冲突或独立授权被拒均只保留原只读状态。
      })
    }
    update(turn)
    return {
      source: controls.source,
      approval: approval.source,
      delegation: delegation.source,
      summary: bindThreadSummary(browser, saved.receipt, signal, () => current),
      update,
    }
  }
}
