import type { AgentExecutionInfo } from '@browseros/harness-protocol/app/agent-execution'
import type { BrowserTurnDelegationReadResult } from '@browseros/harness-protocol/app/browser-turn'
import {
  isTerminalTurnStatus,
  type TurnInterruptResult,
  type TurnStatus,
} from '@browseros/harness-protocol/app/turn'
import {
  acceptsTaskSnapshot,
  createTaskProgress,
  type ObserveTask,
  type TaskObservation,
  type TaskProgressSource,
  type TaskSnapshot,
  type WatchTaskDetail,
} from './task-progress'

export type OutlineView = Readonly<{ text: string; truncated: boolean }> | null
export type WatchOutline = WatchTaskDetail<OutlineView>
type Presentation = {
  readonly purpose: 'page_outline'
  readonly outline?: WatchOutline
}
export type BrowserDelegation = BrowserTurnDelegationReadResult['delegation']
export type BrowserTurnProgressSource = TaskProgressSource<
  string | null,
  BrowserDelegation,
  Presentation
>

/** 只交付当前视图的只读动作。审批内容和原回执留在签名适配层。 */
export type BrowserTurnState = {
  readonly status: TurnStatus
  readonly throughSeq: number
  readonly approvalExpiresAt: number | null
  /** 仅在进度源接纳本次快照后通知 Shell。不把审批放进 Slot 的快照。 */
  readonly onPending?: (signal: AbortSignal, clearHint: () => void) => void
  readonly onActive?: (
    signal: AbortSignal,
    settle: (next: Pick<TurnInterruptResult, 'status' | 'throughSeq'>) => void,
    clearHint: () => void,
    view?: AbortSignal,
  ) => void
  readonly readExecution?: (
    signal: AbortSignal,
    minThroughSeq: number,
  ) => Promise<AgentExecutionInfo>
  readonly readSummary?: (
    signal: AbortSignal,
    minThroughSeq: number,
  ) => Promise<string | null>
  readonly readDelegation?: (
    signal: AbortSignal,
    minThroughSeq: number,
  ) => Promise<BrowserDelegation>
  readonly watchDelegation?: (
    minThroughSeq: () => number,
  ) => WatchTaskDetail<BrowserDelegation>
}

export type ReadBrowserTurn = (signal: AbortSignal) => Promise<BrowserTurnState>
export type BrowserTurnObservation = {
  readonly presentation?: { readonly outline: WatchOutline }
  watch: WatchTaskDetail<BrowserTurnState>
}
type Source = ReadBrowserTurn | BrowserTurnObservation
type Observe = ObserveTask<string | null, BrowserDelegation, Presentation>

/** 提示和按钮只属于本次快照，已发出的答复和取消按原操作独立等待。 */
function present(
  state: BrowserTurnState,
  signal: AbortSignal,
  view: AbortSignal,
  publish: (snapshot: TaskSnapshot) => void,
  settle: (snapshot: TaskSnapshot) => void,
) {
  const { status, throughSeq, approvalExpiresAt, onPending, onActive } = state
  const snapshot = { status, throughSeq }
  if (isTerminalTurnStatus(status) || status === 'cancelling')
    return publish(snapshot)

  const remaining = (approvalExpiresAt ?? 0) - Date.now()
  publish(remaining > 0 ? { ...snapshot, waitingForApproval: true } : snapshot)
  if (signal.aborted) return
  const clearHint = bindBrowserApprovalLifetime(
    signal,
    remaining,
    onPending,
    () => publish(snapshot),
  )
  onActive?.(signal, settle, clearHint, view)
}

/** 过期或原执行失效后撤下答复。已提交的尝试独立等待原回执。 */
export function bindBrowserApprovalLifetime(
  signal: AbortSignal,
  remaining: number,
  onPending: BrowserTurnState['onPending'],
  onClear?: () => void,
) {
  const pending = new AbortController()
  const clearHint = () => {
    if (pending.signal.aborted) return
    pending.abort()
    if (!signal.aborted) onClear?.()
  }
  if (remaining > 0 && !signal.aborted) {
    const timer = setTimeout(clearHint, remaining)
    signal.addEventListener('abort', clearHint, {
      once: true,
      signal: pending.signal,
    })
    pending.signal.addEventListener('abort', () => clearTimeout(timer), {
      once: true,
    })
    onPending?.(pending.signal, clearHint)
  } else pending.abort()
  return clearHint
}

function observeBrowserTurn(source: Source): Observe {
  const task: Observe = async (signal, show, fail, view = signal) => {
    let current: TaskSnapshot | undefined
    let controls: AbortController | undefined
    let read: BrowserTurnState | undefined
    let delivery: TaskObservation | undefined
    let follow: WatchTaskDetail<BrowserDelegation> | undefined
    const minimum = () => current?.throughSeq ?? 0
    const first = Promise.withResolvers<void>()
    signal.addEventListener(
      'abort',
      () => {
        controls?.abort()
        first.resolve()
      },
      { once: true },
    )

    function publish(next: TaskSnapshot) {
      if (signal.aborted || !read) return
      current = next
      const { readSummary, readDelegation, readExecution } = read
      show(
        next,
        readSummary && ((scope) => readSummary(scope, next.throughSeq)),
        readDelegation && ((scope) => readDelegation(scope, minimum())),
        follow,
        delivery,
        readExecution && ((scope) => readExecution(scope, minimum())),
      )
    }

    function settle(next: TaskSnapshot) {
      if (
        signal.aborted ||
        !current ||
        next.throughSeq <= current.throughSeq ||
        !acceptsTaskSnapshot(current, next)
      )
        return
      controls?.abort()
      publish(next)
    }

    function apply(next: BrowserTurnState, mode?: TaskObservation) {
      if (signal.aborted) return
      if (current && !acceptsTaskSnapshot(current, next))
        return fail('unavailable')
      controls?.abort()
      controls = new AbortController()
      read = next
      delivery = mode
      if (!isTerminalTurnStatus(next.status))
        follow ??= next.watchDelegation?.(minimum)
      present(next, controls.signal, view, publish, settle)
      first.resolve()
    }

    if (typeof source === 'function') return apply(await source(signal))
    const refresh = () => handle.refresh()
    const handle = source.watch(signal, (next) => {
      if (signal.aborted) return
      if (next.state === 'unavailable') return fail('unavailable')
      if (next.state === 'reconnecting') {
        controls?.abort()
        delivery = { mode: 'reconnecting' }
        if (current)
          publish({ status: current.status, throughSeq: current.throughSeq })
        return
      }
      if (next.state === 'ready') {
        if (next.mode === 'ended' && !isTerminalTurnStatus(next.detail.status))
          return fail('unavailable')
        apply(
          next.detail,
          next.mode === 'watching'
            ? { mode: 'watching', refresh }
            : { mode: 'manual' },
        )
      }
    })
    // 核对动作只等首个快照，不持有整个观察期的 Shell 忙状态。
    await first.promise
  }
  if (typeof source === 'function' || !source.presentation) return task
  const watch = source.presentation.outline
  // 最近回执只提供用途。只有已核验完成的执行行能在本次展开期间借用只读观察。
  function presentation(view?: AbortSignal): Presentation {
    const purpose = 'page_outline'
    if (!view) return { purpose }
    return {
      purpose,
      outline(lifetime, update) {
        const signal = AbortSignal.any([view, lifetime])
        signal.throwIfAborted()
        const handle = watch(signal, (next) => {
          if (!signal.aborted) update(next)
        })
        return {
          refresh() {
            if (!signal.aborted) handle.refresh()
          },
        }
      },
    }
  }
  return Object.assign(task, { presentation })
}

export function createBrowserTurnProgress(
  watch: (
    offer: (read: Source | null) => void,
    select: (read: Source) => Promise<void>,
  ) => () => void,
) {
  return createTaskProgress<string | null, BrowserDelegation, Presentation>(
    'manual',
    (offer, select) =>
      watch(
        (read) => offer(read ? observeBrowserTurn(read) : null),
        (read) => select(observeBrowserTurn(read)),
      ),
  )
}
