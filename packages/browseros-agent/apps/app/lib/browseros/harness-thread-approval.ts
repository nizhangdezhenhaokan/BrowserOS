import {
  bindBrowserApprovalLifetime,
  createBrowserTurnApproval,
} from '@browseros/harness-client-ui/browser-progress'
import type { ThreadTurnView } from '@browseros/harness-protocol/app/turn'
import {
  type BrowserApprovalAccess,
  browserApprovalCheck,
  browserApprovalPrompt,
  matchesBrowserApprovalAdmission,
} from './harness-browser-approval'
import { watchBrowserApprovalAttempts } from './harness-browser-approval-attempt'
import type { BrowserTurnTarget } from './harness-browser-receipt'
import {
  type BrowserTurnClient,
  readHarnessBrowserTurnStatus,
} from './harness-browser-turn'

/** Shell 的原执行审批。历史投影和委派状态只能提示重新查证，不能生成答复。 */
export function createThreadApproval(
  client: Pick<
    BrowserTurnClient,
    'readApproval' | 'respondApproval' | 'readApprovalReceipt'
  >,
  saved: BrowserTurnTarget,
  signal: AbortSignal,
  recheck: (request: AbortSignal) => Promise<ThreadTurnView>,
) {
  const approvals = createBrowserTurnApproval()
  let available: AbortController | undefined
  let confirmed = 0
  const access: BrowserApprovalAccess = {
    current: saved,
    async borrow(original, lifetime, send) {
      // 共用逻辑只有在主体、Host 代和原接纳完全匹配时才会交回 saved。
      const request = AbortSignal.any([
        signal,
        lifetime,
        AbortSignal.timeout(10_000),
      ])
      request.throwIfAborted()
      if (original !== saved) throw new Error('原审批来源已变化')
      return send(client, request)
    },
    recorded(receipt) {
      if (signal.aborted) return
      confirmed = Math.max(confirmed, receipt.decidedSeq)
      // 已决定不代表工具已派发。原执行仍由提交观察和执行查询确认。
      void recheck(
        AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      ).catch(() => {})
    },
  }
  const attempts = watchBrowserApprovalAttempts((entries) => {
    approvals.restore(
      entries
        .filter((item) => matchesBrowserApprovalAdmission(item, saved))
        .map((item) => browserApprovalCheck(item, access)),
    )
  })

  function withdraw() {
    available?.abort()
    available = undefined
  }

  signal.addEventListener(
    'abort',
    () => {
      withdraw()
      attempts.unwatch()
      approvals.reset()
    },
    { once: true },
  )

  async function read(value: ThreadTurnView, active: AbortSignal) {
    withdraw()
    if (
      active.aborted ||
      value.status !== 'running' ||
      value.throughSeq < confirmed
    )
      return
    available = new AbortController()
    const eligible = AbortSignal.any([signal, active, available.signal])
    const request = AbortSignal.any([eligible, AbortSignal.timeout(10_000)])
    const { snapshot, pendingApproval } = await readHarnessBrowserTurnStatus(
      client,
      saved,
      request,
    )
    request.throwIfAborted()
    if (
      !pendingApproval ||
      snapshot.throughSeq < value.throughSeq ||
      snapshot.throughSeq <= confirmed ||
      snapshot.turn.createdAt !== value.createdAt ||
      snapshot.turn.startedAt !== value.startedAt
    )
      return
    const prompt = browserApprovalPrompt(
      saved,
      pendingApproval,
      snapshot.throughSeq,
      access,
      eligible,
    )
    bindBrowserApprovalLifetime(
      eligible,
      prompt.expiresAt - Date.now(),
      (lifetime, clear) => approvals.present(prompt, lifetime, clear),
    )
  }

  function present(value: ThreadTurnView, active: AbortSignal) {
    // 单独的审批读权限或文档授予失效，不能妨碍原执行的状态及停止。
    void read(value, active).catch(() => {})
  }

  return {
    source: approvals.source,
    withdraw,
    present,
    refresh(value: ThreadTurnView, active: AbortSignal) {
      if (available && !approvals.source.getSnapshot().busy)
        present(value, active)
    },
  }
}
