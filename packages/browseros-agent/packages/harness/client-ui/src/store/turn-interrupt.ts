import { Notifier } from '@deepseek-ai/dsh-client-runtime/notifier'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots'

type Target = {
  readonly key: string
  readonly turnId: string
  readonly purpose?: 'page_outline'
}
type Check = Target & {
  readonly attemptId: string
  readonly hidden: boolean
  readonly check: () => Promise<void>
}
type Stop = Target & {
  readonly checkedAttemptId: string | undefined
  readonly stop: () => Promise<
    'unconfirmed' | 'unregistered' | 'denied' | 'unavailable' | 'accepted'
  >
}
const notices = {
  unregistered: '未能登记，本次未发送取消请求。',
  unavailable: '未能连接原任务，本次未发送取消请求。请重新查看原任务。',
  denied: '取消请求被拒绝，请重新查看原任务。',
  unconfirmed: '取消结果未确认。',
}

type View = {
  readonly action: Stop | undefined
  readonly checks: readonly Check[]
  readonly busy: boolean
  readonly notice: (Target & { text: string }) | undefined
}
export type TurnInterruptSource = HostObservable<View> & {
  interrupt: (action: Stop) => void
  verify: (item: Check) => void
}

/** 停止操作只在 Shell 中可见。跨页登记只能锁住操作，不能据此推断任务终态。 */
export function createTurnInterrupt() {
  const notifier = new Notifier(() => {})
  let current: { action: Stop; view: AbortSignal } | undefined
  let entries: readonly Check[] = []
  let busy: Stop | Check | undefined
  let notice: View['notice']
  let snapshot: View = { action: undefined, checks: [], busy: false, notice }

  function publish() {
    const shown = current?.action
    const pending = entries.find((item) => item.key === shown?.key)
    const action =
      shown?.checkedAttemptId === pending?.attemptId ? shown : undefined
    snapshot = {
      action,
      // 已核对且继续跟踪的任务只显示再次取消。断线或收起后恢复只读核对。
      checks: entries.filter((item) =>
        item === pending ? !action : !item.hidden,
      ),
      busy: !!busy,
      notice,
    }
    notifier.markDirty()
  }

  async function interrupt(action: Stop) {
    if (busy || !current || snapshot.action !== action) return
    const { view } = current
    if (view.aborted) return
    const { key, turnId } = action
    // 快照前进只撤下按钮。取消回执仍归发起它的视图，收起后不再改写 Shell。
    function leave() {
      if (busy !== action) return
      busy = undefined
      notice = undefined
      publish()
    }
    view.addEventListener('abort', leave, { once: true })
    busy = action
    notice = { key, turnId, text: '正在提交取消请求…' }
    publish()
    const outcome = await action.stop().catch(() => 'unconfirmed' as const)
    view.removeEventListener('abort', leave)
    if (busy !== action) return
    busy = undefined
    if (outcome !== 'unregistered') current = undefined
    notice =
      outcome === 'accepted'
        ? undefined
        : { key, turnId, text: notices[outcome] }
    publish()
  }

  async function verify(item: Check) {
    if (busy || !snapshot.checks.includes(item)) return
    busy = item
    notice = { key: item.key, turnId: item.turnId, text: '正在核对原任务…' }
    publish()
    let failed = false
    try {
      await item.check()
    } catch {
      failed = true
    } finally {
      if (busy === item) {
        busy = undefined
        notice = failed
          ? { key: item.key, turnId: item.turnId, text: '暂时无法核对原任务。' }
          : undefined
        publish()
      }
    }
  }

  const source: TurnInterruptSource = {
    getSnapshot: () => snapshot,
    subscribe: (listener) => notifier.subscribe(() => listener()),
    interrupt,
    verify,
  }
  return {
    source,
    present(next: Stop, signal: AbortSignal, view = signal) {
      if (signal.aborted || view.aborted) return
      current = { action: next, view }
      if (!busy) notice = undefined
      signal.addEventListener(
        'abort',
        () => {
          if (current?.action === next) current = undefined
          if (!busy && notice?.key === next.key) notice = undefined
          publish()
        },
        { once: true },
      )
      publish()
    },
    restore(next: readonly Check[]) {
      // 其他页已结清时，不把旧的“再次取消”按钮变回一次新的提交。
      if (
        current &&
        entries.some((item) => item.key === current?.action.key) &&
        !next.some((item) => item.key === current?.action.key)
      )
        current = undefined
      if (
        !busy &&
        notice &&
        entries.some((item) => item.key === notice?.key) &&
        !next.some((item) => item.key === notice?.key)
      )
        notice = undefined
      entries = next
      publish()
    },
    reset() {
      current = undefined
      entries = []
      busy = undefined
      notice = undefined
      publish()
    },
  }
}
