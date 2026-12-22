import type {
  ApprovalDecision,
  PendingApproval,
} from '@browseros/harness-protocol/app/approval'
import {
  canCancelExpertTask,
  type ExpertTaskView,
  ExpertTaskViewSchema,
  expertTaskState,
  expertTaskVersion,
  isTerminalExpertTask,
  sameExpertTaskTarget,
} from '@browseros/harness-protocol/app/expert-task'
import {
  type ExpertTurnSelection,
  type ExpertTurnView,
  ExpertTurnViewSchema,
} from '@browseros/harness-protocol/app/expert-turn'
import { isTerminalTurnStatus } from '@browseros/harness-protocol/app/turn'
import { Notifier } from '@deepseek-ai/dsh-client-runtime/notifier'
import type { PresentationSource } from '../plugins/runtime'
import { expertResults } from './expert-result'
import { expertProgress } from './expert-task'

export type ExpertTextTarget = Readonly<ExpertTurnSelection> & {
  readonly scope: string
  isCurrent: () => boolean
}
export type ExpertComposerActions = {
  available(target: ExpertTextTarget, signal: AbortSignal): Promise<boolean>
  submit(
    target: ExpertTextTarget,
    text: string,
    signal: AbortSignal,
  ): Promise<'started' | 'unconfirmed' | 'occupied'>
}

export type ExpertObservation =
  | {
      state: 'ready'
      view: ExpertTurnView
      presentation?: PresentationSource
      remote?: ExpertTaskView | 'unavailable'
    }
  | { state: 'missing' | 'stale' | 'hidden' }

export interface ExpertTask {
  readonly key: string
  readonly attempt?:
    | 'approval'
    | 'interrupt'
    | 'query'
    | 'cancel'
    | 'cancel-approval'
    | undefined
  readonly accepted: boolean
  read(
    signal: AbortSignal,
    reconnecting: () => void,
  ): Promise<ExpertObservation>
  answer(
    pending: PendingApproval,
    decision: ApprovalDecision,
    signal: AbortSignal,
  ): Promise<void>
  cancelTask?(
    shown: ExpertTaskView,
    decision: ApprovalDecision | undefined,
    signal: AbortSignal,
  ): Promise<void>
  refreshTask?(shown: ExpertTaskView, signal: AbortSignal): Promise<void>
  stop(signal: AbortSignal): Promise<void>
  dismiss(signal: AbortSignal): Promise<void>
}
export type WatchExpertTask = (
  offer: (task: ExpertTask | null) => void,
) => () => void
type Phase = ExpertObservation | { state: 'loading' | 'reconnecting' | 'error' }
export type ExpertTaskSnapshot = {
  readonly phase: Phase
  readonly task: ExpertTask
  readonly busy: boolean
  readonly notice?: string
}

/** 在 Shell、进度和结果分流前核对同一份快照。错配的管理观察不能提供文字或操控入口。 */
export function verifyObservation(value: ExpertObservation): ExpertObservation {
  if (value.state !== 'ready') return value
  const view = ExpertTurnViewSchema.safeParse(value.view).data
  if (!view) return { state: 'stale' }
  if (!value.remote || value.remote === 'unavailable') return { ...value, view }
  const task = ExpertTaskViewSchema.safeParse(value.remote).data
  const first = view.reply
  const matches =
    task &&
    first?.kind === 'task' &&
    isTerminalTurnStatus(view.status) &&
    // 首次已是远端终态时仍可读初始快照，后续管理结果不能覆盖它。
    (!isTerminalExpertTask(first.state) || expertTaskVersion(task) === 0) &&
    sameExpertTaskTarget({ ...view, taskId: first.taskId }, task)
  return { ...value, view, remote: matches ? task : 'unavailable' }
}

/** 每次只跟踪原会话的一项登记。重挂、广播和连接恢复永远只读；只有按钮可启动写入。 */
export function createExpertTurn(watch: WatchExpertTask) {
  const notifier = new Notifier(() => {})
  let current: ExpertTask | null = null
  let snapshot: ExpertTaskSnapshot | null = null
  let progress: ReturnType<typeof expertProgress>
  let results: ReturnType<typeof expertResults>
  let observing: AbortController | undefined
  let command: AbortController | undefined
  let dispose: (() => void) | undefined
  let users = 0
  let generation = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  function publish(value: ExpertTaskSnapshot | null) {
    if (snapshot?.phase !== value?.phase)
      results = value ? expertResults(value) : undefined
    snapshot = value
    progress = value ? expertProgress(value) : undefined
    notifier.markDirty()
  }
  function releaseRead() {
    observing?.abort()
    observing = undefined
    clearTimeout(timer)
  }
  function refresh(quiet = false, notice?: string) {
    const task = current
    if (!users || !task || command) return
    releaseRead()
    const loading = new AbortController()
    observing = loading
    const valid = () =>
      observing === loading && current === task && !loading.signal.aborted
    const show = (phase: Phase) => {
      if (valid())
        publish(
          phase.state === 'hidden'
            ? null
            : { task, phase, busy: false, ...(notice && { notice }) },
        )
    }
    if (!quiet) show({ state: 'loading' })
    queueMicrotask(async () => {
      if (!valid()) return
      try {
        const received = await task.read(loading.signal, () =>
          show({ state: 'reconnecting' }),
        )
        if (!valid()) return
        const result = verifyObservation(received)
        show(result)
        if (
          result.state === 'ready' &&
          (!isTerminalTurnStatus(result.view.status) ||
            (result.remote &&
              result.remote !== 'unavailable' &&
              (result.remote.phase === 'refreshing' ||
                result.remote.cancellation?.receipt?.outcome === 'active')))
        ) {
          // 等待审批时不占用连接。早到的答复由会话通知唤醒，原审批到期后按 Host 事实核对。
          const due =
            result.view.pending?.expiresAt ??
            (result.remote && result.remote !== 'unavailable'
              ? result.remote.cancellation?.receipt?.pending?.expiresAt
              : undefined)
          timer = setTimeout(
            () => refresh(true),
            due ? Math.max(200, Math.min(10000, due - Date.now())) : 850,
          )
        }
      } catch {
        show({ state: 'error' })
      }
    })
  }
  function offer(task: ExpertTask | null) {
    const replaced = current?.key !== task?.key
    current = task
    if (!task || replaced) {
      releaseRead()
      command?.abort()
      command = undefined
      publish(null)
    }
    if (task && !command) refresh()
  }
  async function run(
    shown: ExpertTaskSnapshot,
    work: (task: ExpertTask, signal: AbortSignal) => Promise<void>,
  ) {
    if (!users || shown !== snapshot || !current || command || shown.busy)
      return
    releaseRead()
    const controller = new AbortController()
    command = controller
    publish({ ...shown, busy: true })
    let notice: string | undefined
    try {
      await work(current, controller.signal)
    } catch {
      notice = '操作回执尚未确认，正在核对原任务。'
    } finally {
      if (command === controller) {
        command = undefined
        // 查询后保留已显示的首份回执和展开状态。直到拿到新快照，按钮仍保持禁用。
        refresh(shown.phase.state === 'ready' && !!shown.phase.remote, notice)
      }
    }
  }
  const source = {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      const unsubscribe = notifier.subscribe(listener)
      if (++users === 1) {
        const currentGeneration = ++generation
        dispose = watch((next) => {
          if (currentGeneration === generation) offer(next)
        })
      }
      let closed = false
      return () => {
        if (closed) return
        closed = true
        unsubscribe()
        if (--users) return
        generation++
        dispose?.()
        dispose = undefined
        offer(null)
      }
    },
    check: (shown: ExpertTaskSnapshot) => {
      if (shown === snapshot) refresh()
    },
    answer(shown: ExpertTaskSnapshot, decision: ApprovalDecision) {
      const pending = shown.phase.state === 'ready' && shown.phase.view.pending
      if (!pending || Date.now() >= pending.expiresAt) return
      return run(shown, (task, signal) =>
        task.answer(pending, decision, signal),
      )
    },
    cancelTask(shown: ExpertTaskSnapshot, decision?: ApprovalDecision) {
      const { phase, task } = shown
      if (
        task.attempt ||
        phase.state !== 'ready' ||
        phase.view.reply?.kind !== 'task' ||
        phase.view.decision?.decision !== 'approve_once' ||
        !isTerminalTurnStatus(phase.view.status)
      )
        return
      const remote = phase.remote
      if (
        !remote ||
        remote === 'unavailable' ||
        remote.taskId !== phase.view.reply.taskId
      )
        return
      const pending = remote.cancellation?.receipt?.pending
      if (
        decision
          ? !pending || Date.now() >= pending.expiresAt
          : !canCancelExpertTask(remote, phase.view.reply.state)
      )
        return
      return run(shown, async (t, signal) =>
        t.cancelTask?.(remote, decision, signal),
      )
    },
    refreshTask(shown: ExpertTaskSnapshot) {
      const { phase } = shown
      if (
        phase.state !== 'ready' ||
        phase.view.reply?.kind !== 'task' ||
        !isTerminalTurnStatus(phase.view.status)
      )
        return
      const remote = phase.remote
      if (
        !remote ||
        remote === 'unavailable' ||
        remote.phase === 'refreshing' ||
        remote.cancellation?.canRefresh === false ||
        remote.cancellation?.receipt?.outcome === 'active' ||
        (shown.task.attempt && shown.task.attempt !== 'query') ||
        remote.taskId !== phase.view.reply.taskId ||
        isTerminalExpertTask(expertTaskState(remote, phase.view.reply.state))
      )
        return
      return run(shown, async (task, signal) =>
        task.refreshTask?.(remote, signal),
      )
    },
    stop: (shown: ExpertTaskSnapshot) =>
      run(shown, (task, signal) => task.stop(signal)),
    dismiss: (shown: ExpertTaskSnapshot) =>
      run(shown, (task, signal) => task.dismiss(signal)),
  }
  return {
    ...source,
    // 复用同一份观察，结果订阅不另取票，不提供任何操作。
    result: Object.freeze({
      getSnapshot: () => results,
      subscribe: source.subscribe,
    }),
    // Slot 只拿到显示值及显式查询动作。原文、审批、停止与会话移除仅交给 Shell。
    progress: {
      getSnapshot: () => progress,
      subscribe: source.subscribe,
      refreshTask(shown: NonNullable<ReturnType<typeof expertProgress>>) {
        if (snapshot && progress === shown) return source.refreshTask(snapshot)
      },
    },
  }
}
export type ExpertTurnSource = ReturnType<typeof createExpertTurn>
export type ExpertTaskProgressSource = ExpertTurnSource['progress']
export type ExpertResultSource = ExpertTurnSource['result']
