import {
  isDirectoryThread,
  type ThreadSnapshot,
} from '@browseros/harness-protocol/app/thread'
import {
  isTerminalTurnStatus,
  matchesThreadTurn,
  type ThreadTurnLocateParams,
  type ThreadTurnLocateResult,
  type ThreadTurnReadParams,
  type ThreadTurnView,
  ThreadTurnViewSchema,
} from '@browseros/harness-protocol/app/turn'
import { Notifier } from '@deepseek-ai/dsh-client-runtime/notifier'
import {
  type AgentExecutionReader,
  createExecutionBinding,
  type ExecutionRead,
} from './agent-execution'
import type { BrowserApprovalSource } from './browser-turn-approval'
import type { InspectionReader } from './diagnostics'
import type { ThreadExpertTask } from './thread-expert-task'
import { ThreadDirectoryError } from './thread-read-error'
import type { ThreadTurnDelegation } from './thread-turn-delegation'
import {
  type BindThreadInterrupt,
  confirmsInterrupt,
  createThreadTurnControls,
  type InterruptReply,
} from './thread-turn-interrupt'
import type { ThreadSummaryReader } from './thread-turn-summary'
import type { ThreadWorkspace } from './thread-workspace'
import type { TurnInterruptSource } from './turn-interrupt'

export type ThreadTurnRead = (
  target: ThreadTurnReadParams,
  signal: AbortSignal,
) => Promise<ThreadTurnView>
export type ThreadTurnSession = {
  readonly inspection?: InspectionReader
  readonly signal: AbortSignal
  readonly readTurn?: ThreadTurnRead
  readonly readExecution?: ExecutionRead
  readonly locate?: (
    params: ThreadTurnLocateParams,
    signal: AbortSignal,
  ) => Promise<ThreadTurnLocateResult['reference']>
  readonly bindInterrupt?: BindThreadInterrupt
}
type Reference = Readonly<Pick<ThreadTurnReadParams, 'turnId' | 'throughSeq'>>
/** 只记本页原定位。未见活动槽的历史不能猜测最近一轮。 */
export type ThreadTurnLocator = {
  readonly last?: Reference
  readonly prior?: Reference
  readonly open?: Reference & {
    readonly executionOpen?: true
    readonly delegationOpen?: true
    readonly summaryOpen?: true
    readonly previewOpen?: true
    readonly exact?: true
  }
  readonly pending?: readonly Reference[]
}
type Entry = {
  readonly value?: ThreadTurnView
  readonly issue?: ThreadDirectoryError['reason'] | 'retry'
  readonly loading: boolean
  readonly confirming?: true
}
type View = {
  readonly inspection?: InspectionReader
  readonly threadId: string
  readonly references: ThreadTurnLocator
  readonly locating?:
    | 'ready'
    | 'loading'
    | 'empty'
    | 'unavailable'
    | 'unsupported'
  readonly interrupt?: TurnInterruptSource
  readonly execution?: AgentExecutionReader
  readonly approval?: BrowserApprovalSource
  readonly delegation?: ThreadTurnDelegation
  readonly workspace?: ThreadWorkspace
  readonly expert?: ThreadExpertTask
  readonly summary?: ThreadSummaryReader
  readonly entries: ReadonlyMap<string, Entry>
}
const empty: View = { threadId: '', references: {}, entries: new Map() }

function validNext(
  previous: ThreadTurnView | undefined,
  next: ThreadTurnView,
  snapshot: ThreadSnapshot,
) {
  if (next.throughSeq < snapshot.throughSeq) return false
  const active = snapshot.activeTurnId === next.turnId
  // 新提交可能已结算活动轮次。已离槽的原轮次绝不能在更高水位又变成活跃。
  if (!isTerminalTurnStatus(next.status) && !active) return false
  if (
    active &&
    next.throughSeq === snapshot.throughSeq &&
    isTerminalTurnStatus(next.status)
  )
    return false
  if (!previous) return true
  if (
    previous.acceptedSeq !== next.acceptedSeq ||
    previous.createdAt !== next.createdAt ||
    previous.throughSeq > next.throughSeq ||
    (previous.startedAt !== null && previous.startedAt !== next.startedAt)
  )
    return false
  if (
    previous.throughSeq === next.throughSeq ||
    isTerminalTurnStatus(previous.status)
  )
    return (
      previous.status === next.status &&
      previous.startedAt === next.startedAt &&
      previous.completedAt === next.completedAt
    )
  // 订阅允许跳过中间提交。已接纳的取消只可能沿 Core 的取消路径结算。
  if (next.status === 'created') return previous.status === 'created'
  return (
    previous.status !== 'cancelling' ||
    next.status === 'cancelling' ||
    next.status === 'cancelled' ||
    next.status === 'interrupted'
  )
}

/** 仅为快速连续换轮期间还未核对结算的原轮次保留额外恢复定位。 */
export const maxPendingTurnLocators = 8

/** 界面常驻最后两次活动槽和一项显式展开。各 Item 共用单次在途查询。 */
export function createThreadTurns(save: () => void) {
  const notifier = new Notifier(() => {})
  let view = empty
  let references: ThreadTurnLocator = {}
  let latest: ThreadSnapshot | undefined
  let connection: ThreadTurnSession | undefined
  let active: AbortController | undefined
  let lookup: AbortController | undefined
  let location: NonNullable<View['locating']> = 'ready'
  const queue = new Set<string>()
  const settling = new Map<string, Reference>()
  const verified = new Map<string, ThreadTurnView>()

  const replies = new Map<string, InterruptReply>()
  const bindExecution = createExecutionBinding()
  const controls = createThreadTurnControls((id, reply) => {
    const seen = verified.get(id)
    if (seen && confirmsInterrupt(reply, seen)) return
    replies.set(id, reply)
    schedule(id)
  }, recheck)

  function update(entries: ReadonlyMap<string, Entry>) {
    const { open } = references
    const control = controls.sync(
      connection,
      latest,
      open,
      open && entries.get(open.turnId),
    )
    const execution = bindExecution(
      connection?.readExecution,
      latest,
      open && entries.get(open.turnId)?.value,
    )
    view = {
      ...(connection?.inspection && { inspection: connection.inspection }),
      ...(execution && { execution }),
      threadId: latest?.thread.threadId ?? '',
      references,
      entries,
      ...(connection?.locate && { locating: location }),
      ...(control?.source && { interrupt: control.source }),
      ...(control?.expert && { expert: control.expert }),
      ...(control?.approval && { approval: control.approval }),
      ...(control?.delegation && { delegation: control.delegation }),
      ...(control?.summary && { summary: control.summary }),
      ...(control?.workspace && { workspace: control.workspace }),
    }
    notifier.markDirty()
  }
  function set(id: string, entry: Entry) {
    update(new Map(view.entries).set(id, entry))
  }
  function targets() {
    const unique = new Map<string, Reference>()
    for (const ref of [references.last, references.prior, references.open])
      if (ref && !unique.has(ref.turnId)) unique.set(ref.turnId, ref)
    for (const [id, ref] of settling) if (!unique.has(id)) unique.set(id, ref)
    return unique
  }
  function disconnect() {
    bindExecution()
    controls.reset()
    cancelLookup()
    active?.abort()
    active = undefined
    queue.clear()
    verified.clear()
    replies.clear()
    connection = undefined
    latest = undefined
    view = empty
    notifier.markDirty()
  }
  function failed(turnId: string, error: unknown) {
    const issue = error instanceof ThreadDirectoryError ? error.reason : 'retry'
    set(turnId, { issue, loading: false })
    if (issue === 'retry') return
    if (issue !== 'invalid') verified.delete(turnId)
    queue.delete(turnId)
    if (settling.delete(turnId)) save()
  }
  // 与 Session 的恢复代次相同，旧连接的成功和失败均不写回新视图。
  async function read(
    ref: Reference,
    snapshot: ThreadSnapshot,
    readTurn: ThreadTurnRead,
    signal: AbortSignal,
  ) {
    const { turnId, throughSeq } = ref
    const target = { threadId: snapshot.thread.threadId, turnId, throughSeq }
    try {
      const value = ThreadTurnViewSchema.parse(await readTurn(target, signal))
      if (signal.aborted || !latest || !targets().has(turnId)) return
      if (
        !matchesThreadTurn(target, value) ||
        (references.open?.turnId === turnId &&
          references.open.exact &&
          references.open.throughSeq !== value.acceptedSeq)
      )
        throw new ThreadDirectoryError('invalid', 'turn')
      // 旧请求期间原槽已换轮，使用已排队的新核对，不用迟到的旧快照覆盖它。
      if (
        snapshot.throughSeq < latest.throughSeq &&
        value.throughSeq < latest.throughSeq
      )
        return
      const reply = replies.get(turnId)
      if (reply && !confirmsInterrupt(reply, value)) {
        // 已排队的核对会读取更新的视图。回执前发出的响应不能恢复旧按钮。
        if (queue.has(turnId)) return
        throw new ThreadDirectoryError('invalid', 'turn')
      }
      if (!validNext(verified.get(turnId), value, latest))
        throw new ThreadDirectoryError('invalid', 'turn')
      replies.delete(turnId)
      verified.set(turnId, value)
      if (settling.delete(turnId)) {
        queue.delete(turnId)
        save()
      }
      set(turnId, { value, loading: queue.has(turnId) })
    } catch (error) {
      if (signal.aborted || !targets().has(turnId)) return
      failed(turnId, error)
    }
  }
  function drain() {
    if (active || !latest || !connection?.readTurn || connection.signal.aborted)
      return
    const id = queue.values().next().value
    if (!id) return
    queue.delete(id)
    const ref = targets().get(id)
    if (!ref) return
    const request = new AbortController()
    active = request
    const signal = AbortSignal.any([request.signal, connection.signal])
    void read(ref, latest, connection.readTurn, signal).finally(() => {
      if (active !== request) return
      active = undefined
      if (!signal.aborted) drain()
    })
  }
  function loading(id: string, previous?: ThreadTurnView): Entry {
    if (replies.has(id)) return { loading: true, confirming: true }
    // 旧轮次离槽时，不能在新任务旁沿用已经过期的“运行中”。
    if (
      previous &&
      (latest?.activeTurnId === id || isTerminalTurnStatus(previous.status))
    )
      return { value: previous, loading: true }
    return { loading: true }
  }
  // undefined 刷新跟踪集，null 只改变展开状态，指定 ID 仅补查这一轮。
  function schedule(only?: string | null) {
    const entries = new Map<string, Entry>()
    const current = targets()
    for (const id of queue) if (!current.has(id)) queue.delete(id)
    for (const id of verified.keys()) if (!current.has(id)) verified.delete(id)
    for (const id of replies.keys()) if (!current.has(id)) replies.delete(id)
    for (const [id] of current) {
      const old = view.entries.get(id)
      if (only === undefined || only === id) {
        queue.add(id)
        entries.set(id, loading(id, old?.value))
      } else if (old) entries.set(id, old)
    }
    update(entries)
    save()
    drain()
  }
  // 点击与核对也走同一串行队列。在途旧快照不能解锁新的取消尝试。
  function recheck(id: string, signal: AbortSignal) {
    return new Promise<ThreadTurnView>((resolve, reject) => {
      signal.throwIfAborted()
      const unsubscribe = notifier.subscribe(() => {
        const entry = view.entries.get(id)
        if (entry?.loading) return
        cleanup()
        if (entry?.value) resolve(entry.value)
        else reject(new Error('原执行不可用'))
      })
      function cleanup() {
        unsubscribe()
        signal.removeEventListener('abort', abort)
      }
      function abort() {
        cleanup()
        reject(signal.reason)
      }
      signal.addEventListener('abort', abort, { once: true })
      schedule(id)
    })
  }
  function reset(saved?: ThreadTurnLocator) {
    disconnect()
    settling.clear()
    const { pending, ...visible } = saved ?? {}
    references = visible
    for (const ref of pending ?? []) settling.set(ref.turnId, ref)
  }
  function expandDetail(
    id: string,
    key: 'summaryOpen' | 'delegationOpen' | 'previewOpen' | 'executionOpen',
    expanded: boolean,
  ) {
    const ref = references.open
    const available =
      key === 'executionOpen'
        ? view.execution
        : (key === 'previewOpen'
            ? view.workspace
            : view.delegation
          )?.getSnapshot()
    if (!ref || ref.turnId !== id || !available) return
    const open = { ...ref }
    if (expanded) open[key] = true
    else delete open[key]
    references = { ...references, open }
    update(view.entries)
    save()
  }
  function cancelLookup() {
    lookup?.abort()
    lookup = undefined
    location = 'ready'
  }
  function checkLocator(
    ref: NonNullable<ThreadTurnLocateResult['reference']>,
    threadId: string,
    throughSeq: number,
  ) {
    if (
      ref.threadId !== threadId ||
      !ref.turnId ||
      !Number.isSafeInteger(ref.acceptedSeq) ||
      ref.acceptedSeq < 1 ||
      ref.acceptedSeq > throughSeq
    )
      throw new ThreadDirectoryError('invalid', 'turn')
  }
  function locateBound(
    throughSeq: number,
    installed: number | undefined,
    earlier: boolean,
    before: number | undefined,
  ) {
    // 固定历史可能落后于最近提交。查找原接纳不能越过当前正文快照。
    const upper = installed ?? throughSeq
    if (!Number.isSafeInteger(upper) || upper > throughSeq) return 0
    return earlier ? Math.min((before ?? 0) - 1, upper) : upper
  }
  async function locate(earlier: boolean, installed?: number) {
    if (!latest) return
    const session = connection
    const open = references.open
    const before = open && view.entries.get(open.turnId)?.value?.acceptedSeq
    const throughSeq = locateBound(
      latest.throughSeq,
      installed,
      earlier,
      before,
    )
    if (!session?.locate || throughSeq < 1 || lookup || session.signal.aborted)
      return
    const threadId = latest.thread.threadId
    const own = new AbortController()
    lookup = own
    location = 'loading'
    update(view.entries)
    const signal = AbortSignal.any([own.signal, session.signal])
    try {
      const ref = await session.locate({ threadId, throughSeq }, signal)
      if (signal.aborted) return
      if (!ref) {
        location = 'empty'
        return
      }
      checkLocator(ref, threadId, throughSeq)
      location = 'ready'
      if (open?.turnId === ref.turnId && before === ref.acceptedSeq)
        return ref.turnId
      references = {
        ...references,
        open: { turnId: ref.turnId, throughSeq: ref.acceptedSeq, exact: true },
      }
      schedule(ref.turnId)
      return ref.turnId
    } catch (error) {
      if (!signal.aborted)
        location =
          error instanceof ThreadDirectoryError &&
          error.reason === 'unsupported'
            ? 'unsupported'
            : 'unavailable'
    } finally {
      if (lookup === own) {
        lookup = undefined
        if (!signal.aborted) update(view.entries)
      }
    }
  }
  function track(snapshot: ThreadSnapshot) {
    const { throughSeq, activeTurnId: turnId } = snapshot
    for (const ref of targets().values()) {
      if (ref.throughSeq <= throughSeq) continue
      references = {}
      settling.clear()
      break
    }
    if (!turnId || references.last?.turnId === turnId) return
    // A 的读仍在途，活动槽已经 A → B → C。即使 A 从摘要中移出，也要查完原轮次。
    const displaced = references.prior
    if (displaced) {
      const status = verified.get(displaced.turnId)?.status
      if (!status || !isTerminalTurnStatus(status))
        settling.set(displaced.turnId, displaced)
    }
    references = {
      last: { turnId, throughSeq },
      ...(references.last && { prior: references.last }),
      ...(references.open && { open: references.open }),
    }
  }
  return {
    getSnapshot: () => view,
    subscribe: (listener: () => void) => notifier.subscribe(listener),
    locator(): ThreadTurnLocator | undefined {
      if (settling.size) {
        const pending = [...settling.values()].slice(-maxPendingTurnLocators)
        return { ...references, pending }
      }
      return Object.keys(references).length ? references : undefined
    },
    reset,
    disconnect,
    confirm(snapshot: ThreadSnapshot, session: ThreadTurnSession | undefined) {
      if (!session?.readTurn || session.signal.aborted) return
      if (!isDirectoryThread(snapshot.thread)) return reset()
      if (
        latest &&
        (latest.thread.threadId !== snapshot.thread.threadId ||
          latest.thread.profileId !== snapshot.thread.profileId)
      )
        reset()
      if (connection !== session) disconnect()
      if (latest) {
        if (snapshot.throughSeq < latest.throughSeq) return
        if (
          active &&
          snapshot.throughSeq === latest.throughSeq &&
          snapshot.activeTurnId === latest.activeTurnId
        )
          return
      }
      connection = session
      if (latest && snapshot.throughSeq !== latest.throughSeq) cancelLookup()
      latest = snapshot
      track(snapshot)
      schedule()
    },
    locate,
    toggle(ref: Reference) {
      cancelLookup()
      if (!latest || ref.throughSeq > latest.throughSeq || !ref.turnId) return
      const { open, ...rest } = references
      const closing = open?.turnId === ref.turnId
      references = closing ? rest : { ...rest, open: ref }
      const existing = view.entries.get(ref.turnId)
      schedule(
        closing || existing?.loading || existing?.value ? null : ref.turnId,
      )
    },
    showExecution(id: string, expanded: boolean) {
      expandDetail(id, 'executionOpen', expanded)
    },
    showDelegation(id: string, expanded: boolean) {
      expandDetail(id, 'delegationOpen', expanded)
    },
    showPreview(id: string, expanded: boolean) {
      expandDetail(id, 'previewOpen', expanded)
    },
    showSummary(id: string, expanded: boolean) {
      expandDetail(id, 'summaryOpen', expanded)
    },
    refresh(id: string) {
      if (!view.entries.get(id)?.loading && targets().has(id)) schedule(id)
    },
  }
}
export type ThreadTurns = ReturnType<typeof createThreadTurns>
