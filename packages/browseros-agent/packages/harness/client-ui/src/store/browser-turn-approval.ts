import type {
  ApprovalDecision,
  ApprovalRespondResult,
} from '@browseros/harness-protocol/app/approval'
import { Notifier } from '@deepseek-ai/dsh-client-runtime/notifier'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots'

type Receipt = Pick<ApprovalRespondResult, 'decision' | 'decidedSeq'>
type Target = { readonly turnId: string; readonly key: string }
export type BrowserApprovalCheck = Target & {
  readonly attemptId?: string
  readonly check: (signal: AbortSignal) => Promise<Receipt | null>
}
type Outcome =
  | { status: 'recorded'; receipt: Receipt }
  | { status: 'unconfirmed'; recovery: BrowserApprovalCheck }
  | { status: 'rejected'; message: string }

export type BrowserApprovalPrompt = Target & {
  readonly purpose?: 'page_outline'
  readonly reason: string
  readonly argumentsSummary: string
  readonly resourceScopeSummary: string
  readonly expiresAt: number
  readonly respond: (
    decision: ApprovalDecision,
    signal: AbortSignal,
  ) => Promise<Outcome>
}

type Notice = Target & {
  readonly text: string
  readonly scope?: 'check' | 'task'
}
type View = {
  readonly prompt: BrowserApprovalPrompt | undefined
  readonly checks: readonly BrowserApprovalCheck[]
  readonly notice: Notice | undefined
  readonly busy: boolean
}
export type BrowserApprovalSource = HostObservable<View> & {
  answer: (prompt: BrowserApprovalPrompt, decision: ApprovalDecision) => void
  verify: (check: BrowserApprovalCheck) => void
  dismissNotice: () => void
}

function recorded({ decision, decidedSeq }: Receipt) {
  const label = decision === 'approve_once' ? '已记录批准' : '原审批已记录拒绝'
  return `${label}（审批记录序号 ${decidedSeq}）`
}

/** Shell 私有状态。任务进度和其他贡献都拿不到审批内容、答复或核对操作。 */
export function createBrowserTurnApproval() {
  const notifier = new Notifier(() => {})
  let prompt: BrowserApprovalPrompt | undefined
  let checks: readonly BrowserApprovalCheck[] = []
  let notice: Notice | undefined
  let active: AbortController | undefined
  let checking: BrowserApprovalCheck | undefined
  let dismissHint: (() => void) | undefined
  let snapshot: View = { prompt, checks, notice, busy: false }
  function publish() {
    snapshot = { prompt, checks, notice, busy: !!active }
    notifier.markDirty()
  }
  function withdraw() {
    prompt = undefined
    dismissHint?.()
    dismissHint = undefined
  }
  function finish(
    controller: AbortController,
    { key, turnId }: Target,
    text: string,
    scope: 'check' | 'task' = 'task',
  ) {
    if (active !== controller) return
    active = undefined
    checking = undefined
    // 另一面板可能在原查询返回前已确定决定并清除了登记。
    notice =
      scope === 'check' && !checks.some((item) => item.key === key)
        ? undefined
        : { key, turnId, text, scope }
    publish()
  }

  async function answer(
    shown: BrowserApprovalPrompt,
    decision: ApprovalDecision,
  ) {
    if (active || prompt !== shown) return
    if (Date.now() >= shown.expiresAt) {
      withdraw()
      notice = {
        key: shown.key,
        turnId: shown.turnId,
        text: '原审批已过期，请刷新任务状态。',
      }
      return publish()
    }
    const controller = new AbortController()
    active = controller
    const label = decision === 'approve_once' ? '批准' : '拒绝'
    withdraw()
    notice = { key: shown.key, turnId: shown.turnId, text: `正在提交${label}…` }
    publish()
    try {
      const outcome = await shown.respond(decision, controller.signal)
      if (controller.signal.aborted) return
      if (outcome.status === 'unconfirmed') {
        checks = [
          outcome.recovery,
          ...checks.filter((item) => item.key !== shown.key),
        ]
        finish(controller, shown, '审批结果未确认。', 'check')
      } else {
        if (outcome.status === 'recorded')
          checks = checks.filter((item) => item.key !== shown.key)
        finish(
          controller,
          shown,
          outcome.status === 'recorded'
            ? recorded(outcome.receipt)
            : outcome.message,
        )
      }
    } catch {
      finish(controller, shown, '暂时无法确认审批结果，请检查连接。')
    }
  }

  async function verify(item: BrowserApprovalCheck) {
    if (active || !checks.includes(item)) return
    const controller = new AbortController()
    active = controller
    checking = item
    notice = { key: item.key, turnId: item.turnId, text: '正在读取原审批回执…' }
    publish()
    try {
      const receipt = await item.check(controller.signal)
      if (controller.signal.aborted) return
      if (receipt) checks = checks.filter((entry) => entry.key !== item.key)
      finish(
        controller,
        item,
        receipt ? recorded(receipt) : '当前尚未查到持久决定。',
        receipt ? 'task' : 'check',
      )
    } catch {
      finish(controller, item, '暂时无法核对审批回执。', 'check')
    }
  }

  const source: BrowserApprovalSource = {
    subscribe: (listener) => notifier.subscribe(() => listener()),
    getSnapshot: () => snapshot,
    answer,
    verify,
    dismissNotice() {
      if (active) return
      notice = undefined
      publish()
    },
  }
  return {
    source,
    present(
      next: BrowserApprovalPrompt,
      signal: AbortSignal,
      clearHint: () => void,
    ) {
      if (signal.aborted) return
      if (
        (active && notice?.key === next.key) ||
        checks.some((item) => item.key === next.key)
      )
        return clearHint()
      if (notice?.key === next.key) notice = undefined
      prompt = next
      dismissHint = clearHint
      signal.addEventListener(
        'abort',
        () => {
          if (prompt !== next) return
          prompt = undefined
          dismissHint = undefined
          publish()
        },
        { once: true },
      )
      publish()
    },
    restore(next: readonly BrowserApprovalCheck[]) {
      // 其他页可替换同一审批的登记。旧等待不能核销新尝试，也不能给它贴上旧提示。
      const replacement = next.find((item) => item.key === notice?.key)
      const original =
        checking ?? checks.find((item) => item.key === notice?.key)
      if (
        replacement &&
        original &&
        original.attemptId !== replacement.attemptId
      ) {
        active?.abort()
        active = undefined
        checking = undefined
        notice = undefined
      }
      // 撤销核对项只清除对应提示。原任务的过期、拒绝等反馈仍须保留。
      if (
        notice?.scope === 'check' &&
        !next.some((item) => item.key === notice?.key)
      )
        notice = undefined
      checks = next
      if (prompt && next.some((item) => item.key === prompt?.key)) withdraw()
      publish()
    },
    reset() {
      active?.abort()
      active = undefined
      checking = undefined
      prompt = undefined
      dismissHint = undefined
      checks = []
      notice = undefined
      publish()
    },
  }
}
