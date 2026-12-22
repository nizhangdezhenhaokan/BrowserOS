import {
  isTerminalTurnStatus,
  type TurnStatus,
} from '@browseros/harness-protocol/app/turn'
import { Notifier } from '@deepseek-ai/dsh-client-runtime/notifier'
import type { HostObservable } from '@deepseek-ai/dsh-client-ui-slots'
import type { AgentExecutionReader } from './agent-execution'

export type TaskSnapshot = {
  readonly status: TurnStatus
  readonly throughSeq: number
  readonly waitingForApproval?: true
}
type Failure = 'disconnected' | 'unavailable'
export type TaskObservation = {
  mode: 'watching' | 'reconnecting' | 'manual'
  refresh?: () => void
}

/** 同一接纳内允许重读同一快照。更早或同水位但状态相互矛盾的结果无效。 */
export function acceptsTaskSnapshot(
  previous: TaskSnapshot,
  next: TaskSnapshot,
) {
  if (isTerminalTurnStatus(previous.status) && previous.status !== next.status)
    return false
  if (
    previous.status === 'cancelling' &&
    next.status !== 'cancelling' &&
    !isTerminalTurnStatus(next.status)
  )
    return false
  return (
    next.throughSeq > previous.throughSeq ||
    (next.throughSeq === previous.throughSeq && next.status === previous.status)
  )
}

export type ReadTaskResult<T> = (signal: AbortSignal) => Promise<T>

/** 详情仅交付只读投影，观察状态与任务终态相互独立。 */
export type TaskDetailUpdate<T> =
  | { state: 'reconnecting' | 'unavailable' }
  | { state: 'ready'; detail: T; mode: 'watching' | 'ended' | 'manual' }

export type WatchTaskDetail<T> = (
  signal: AbortSignal,
  update: (next: TaskDetailUpdate<T>) => void,
) => { refresh(): void }

/** 每个观察函数只绑定一条原回执。凭据和请求留在适配层，正文不进入进度快照。 */
export type ObserveTask<T = never, Detail = never, Presentation = never> = ((
  signal: AbortSignal,
  publish: (
    snapshot: TaskSnapshot,
    readResult?: ReadTaskResult<T>,
    readDetail?: ReadTaskResult<Detail>,
    watchDetail?: WatchTaskDetail<Detail>,
    observation?: TaskObservation,
    readExecution?: AgentExecutionReader,
  ) => void,
  fail: (reason: Failure) => void,
  view?: AbortSignal,
) => Promise<void>) & {
  readonly presentation?: (completedView?: AbortSignal) => Presentation
}

type Progress<T, Detail, Presentation> = {
  readonly presentation?: Presentation
} & (
  | { state: 'hidden' }
  | { state: 'available'; view: () => void }
  | { state: 'loading'; dismiss: () => void }
  | {
      state: 'status'
      status: TurnStatus
      waitingForApproval?: true
      mode?: TaskObservation['mode']
      refresh?: () => void
      readResult?: ReadTaskResult<T>
      readExecution?: AgentExecutionReader
      readDetail?: ReadTaskResult<Detail>
      watchDetail?: WatchTaskDetail<Detail>
      dismiss: () => void
    }
  | { state: Failure; retry: () => void; dismiss: () => void }
)

export type TaskProgressSource<
  T = never,
  Detail = never,
  Presentation = never,
> = HostObservable<Readonly<Progress<T, Detail, Presentation>>>

/** 同一侧栏实例内共享观察。最后一个视图离开时，撤销本地等待和入口监听。 */
export function createTaskProgress<
  T = never,
  Detail = never,
  Presentation = never,
>(
  mode: 'follow' | 'manual',
  watch: (
    offer: (task: ObserveTask<T, Detail, Presentation> | null) => void,
    select: (task: ObserveTask<T, Detail, Presentation>) => Promise<void>,
  ) => () => void,
): TaskProgressSource<T, Detail, Presentation> {
  // 沿用 DeepSeek ProjectionValueStore 的通知通道，快照在发布前已经构造完成。
  const notifier = new Notifier(() => {})
  const hidden = Object.freeze({ state: 'hidden' } as const)
  let snapshot: Progress<T, Detail, Presentation> = hidden
  let recent: ObserveTask<T, Detail, Presentation> | null = null
  let active: AbortController | undefined
  let subscribers = 0
  let unwatch: (() => void) | undefined

  function set(next: Progress<T, Detail, Presentation>) {
    if (snapshot === next) return
    snapshot = Object.freeze(next)
    notifier.markDirty()
  }

  function reset() {
    active?.abort()
    active = undefined
    const task = recent
    if (!task) return set(hidden)
    const entry = {
      state: 'available',
      ...(task.presentation !== undefined && {
        presentation: task.presentation(),
      }),
      view() {
        if (snapshot === entry) start(task)
      },
    } as const
    set(entry)
  }

  function bindRead<Value>(
    view: AbortSignal,
    read: ReadTaskResult<Value>,
  ): ReadTaskResult<Value> {
    return async (lifetime) => {
      const signal = AbortSignal.any([view, lifetime])
      signal.throwIfAborted()
      const result = await read(signal)
      signal.throwIfAborted()
      return result
    }
  }

  function detailFor(
    view: AbortSignal,
    sameSeq: boolean,
    read?: ReadTaskResult<Detail>,
    observe?: WatchTaskDetail<Detail>,
  ) {
    if (!read) return {}
    // 同一观察沿用原入口，审批提示消失或根取消收尾不能折叠正在跟踪的详情。
    if (
      snapshot.state === 'status' &&
      snapshot.readDetail &&
      (sameSeq || (observe && snapshot.watchDetail))
    )
      return {
        readDetail: snapshot.readDetail,
        ...(snapshot.watchDetail && { watchDetail: snapshot.watchDetail }),
      }
    const readDetail = bindRead(view, read)
    if (!observe) return { readDetail }
    const watchDetail: WatchTaskDetail<Detail> = (lifetime, update) => {
      const signal = AbortSignal.any([view, lifetime])
      signal.throwIfAborted()
      return observe(signal, (next) => {
        if (!signal.aborted) update(next)
      })
    }
    return { readDetail, watchDetail }
  }

  function executionFor(
    view: AbortSignal,
    delivery: TaskObservation['mode'] | undefined,
    read?: AgentExecutionReader,
  ) {
    if (!read || delivery === 'reconnecting') return {}
    if (snapshot.state === 'status' && snapshot.readExecution)
      return { readExecution: snapshot.readExecution }
    return { readExecution: bindRead(view, read) }
  }

  function unchanged(
    next: TaskSnapshot,
    mode: TaskObservation['mode'] | undefined,
  ) {
    return (
      snapshot.state === 'status' &&
      snapshot.mode === mode &&
      snapshot.status === next.status &&
      snapshot.waitingForApproval === next.waitingForApproval
    )
  }

  function start(
    task: ObserveTask<T, Detail, Presentation>,
    previous?: TaskSnapshot,
  ) {
    active?.abort()
    const view = new AbortController()
    const controller = new AbortController()
    active = view
    const signal = AbortSignal.any([view.signal, controller.signal])
    const dismiss = () => {
      if (active === view) reset()
    }
    const refresh = () => {
      // 同一视图重查仍固定原接纳，收起后才会切换到最新回执。
      if (active === view) start(task, previous)
    }
    const presentation = (status?: TurnStatus) =>
      task.presentation
        ? {
            presentation: task.presentation(
              status === 'completed' ? view.signal : undefined,
            ),
          }
        : {}
    const display = presentation()
    set({ state: 'loading', dismiss, ...display })
    function fail(state: Failure) {
      if (signal.aborted) return
      view.abort()
      set({
        state,
        ...display,
        dismiss,
        retry: refresh,
      })
    }
    function publish(
      next: TaskSnapshot,
      readResult?: ReadTaskResult<T>,
      readDetail?: ReadTaskResult<Detail>,
      watchDetail?: WatchTaskDetail<Detail>,
      observation?: TaskObservation,
      readExecution?: AgentExecutionReader,
    ) {
      if (signal.aborted) return
      if (previous && !acceptsTaskSnapshot(previous, next)) {
        if (snapshot.state === 'loading') fail('unavailable')
        return
      }
      const sameSeq = previous?.throughSeq === next.throughSeq
      previous = next
      const terminal = isTerminalTurnStatus(next.status)
      // 授予撤回和审批过期可以只改变待批提示，不推进 Thread 的持久水位。
      const delivery = terminal ? undefined : observation?.mode
      if (unchanged(next, delivery) && (!readDetail || sameSeq)) return
      // 终态结束观察。显式只读操作跟随视图，收起、换任务或最后一个订阅退出时中止。
      const detail = detailFor(view.signal, sameSeq, readDetail, watchDetail)
      set({
        state: 'status',
        ...presentation(next.status),
        status: next.status,
        dismiss,
        ...(next.waitingForApproval &&
          !terminal && { waitingForApproval: true }),
        ...(delivery && { mode: delivery }),
        ...(mode === 'manual' &&
          !terminal &&
          delivery !== 'reconnecting' && {
            refresh: observation?.refresh ?? refresh,
          }),
        ...(next.status === 'completed' &&
          readResult && {
            readResult: bindRead(view.signal, readResult),
          }),
        ...executionFor(view.signal, delivery, readExecution),
        ...detail,
      })
      if (terminal) controller.abort()
    }
    return task(signal, publish, fail, view.signal).catch(() =>
      fail('unavailable'),
    )
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      const unsubscribe = notifier.subscribe(() => listener())
      if (++subscribers === 1) {
        let disposed = false
        const stop = watch(
          (task) => {
            if (disposed) return
            recent = task
            if (!task || !active) reset()
          },
          // 仅供 Shell 显式核对旧任务，收起时仍回到最近接纳的入口。
          async (task) => {
            if (!disposed && recent) await start(task)
          },
        )
        unwatch = () => {
          disposed = true
          stop()
          recent = null
          reset()
        }
      }
      let listening = true
      return () => {
        if (!listening) return
        listening = false
        unsubscribe()
        if (--subscribers === 0) {
          unwatch?.()
          unwatch = undefined
        }
      }
    },
  }
}
