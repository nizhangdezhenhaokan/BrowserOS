import { Notifier } from '@deepseek-ai/dsh-client-runtime/notifier'
import type { InspectionReader } from './diagnostics'
import { createServiceDirectory } from './service-directory'

export type TaskKey = { threadId: string; id: string }
export type TaskLink = { identity: string; target: TaskKey }
export type TaskSubmission = { revision: string; choice: string; text: string }
export type PendingOperation = {
  operation: 'submit' | 'cancel'
  requestId: string
}
export type TaskAnswer = {
  message: string
  accepted?: TaskKey
  parent?: TaskKey
  clearDraft?: boolean
  notFound?: boolean
}
export type TaskActions = {
  watch(
    notify: (pending: PendingOperation | null | 'blocked') => void,
  ): () => void
  submit(request: TaskSubmission): Promise<TaskAnswer>
  cancel(target: TaskKey): Promise<TaskAnswer>
  verify(pending: PendingOperation): Promise<TaskAnswer>
  dismiss(pending: PendingOperation): Promise<TaskAnswer>
}
export interface BackgroundReader<R, D, C> extends TaskActions {
  readonly inspection?: InspectionReader
  identity: string
  watching: boolean
  list(
    cursor: string | undefined,
    signal: AbortSignal,
  ): Promise<{ items: R[]; nextCursor: string | null; config: C }>
  detail(key: TaskKey, previous: D | null, signal: AbortSignal): Promise<D>
  selection(): TaskKey | null
  remember(key: TaskKey | null): void
}
export type TaskWatch<T> = (
  signal: AbortSignal,
  events: {
    ready(reader: T): void
    changed(): void
    reconnecting(): void
    offline(reason: string): void
  },
) => Promise<void>
export type TaskView<R, D, C> = {
  state: 'idle' | 'loading' | 'ready' | 'unavailable'
  identity: string
  watching: boolean
  items: R[]
  config: C | null
  more: boolean
  selected: TaskKey | null
  parent: TaskKey | null
  detail: D | null
  detailFailed: boolean
  pending: PendingOperation | null | 'blocked'
  busy: boolean
  message: string
  dismissible: boolean
}
export function sameTask(left: TaskKey | null, right: TaskKey | null) {
  return (
    left === right ||
    (!!left &&
      !!right &&
      left.threadId === right.threadId &&
      left.id === right.id)
  )
}

/** 每轮先构造完整窗口，变更信号让在途读取失效。详情始终点查原执行，绝不按行号换绑。 */
export function createTaskDirectory<R, D, C>(keyOf: (row: R) => TaskKey) {
  type Reader = BackgroundReader<R, D, C>
  type View = TaskView<R, D, C>
  const idle: View = {
    state: 'idle',
    identity: '',
    watching: false,
    items: [],
    config: null,
    more: false,
    selected: null,
    parent: null,
    detail: null,
    detailFailed: false,
    pending: 'blocked',
    busy: false,
    message: '',
    dismissible: false,
  }
  const notifier = new Notifier(() => {})
  let current: Reader | undefined
  let stop: (() => void) | undefined
  let view = idle
  let pages = 1
  let lastIdentity = ''
  function publish(patch: Partial<View>) {
    view = { ...view, ...patch }
    notifier.markDirty()
  }
  async function load(reader: Reader, signal: AbortSignal) {
    const items: R[] = []
    const keys = new Set<string>(),
      cursors = new Set<string>()
    const { selected, detail } = view
    let cursor: string | undefined,
      config: C | null = null
    for (let n = 0; n < pages; n++) {
      signal.throwIfAborted()
      const page = await reader.list(cursor, signal)
      if (n && JSON.stringify(config) !== JSON.stringify(page.config))
        throw new Error('任务授权已变化')
      config = page.config
      for (const item of page.items) {
        const key = keyOf(item).id
        if (keys.has(key)) throw new Error('任务重复')
        keys.add(key)
        items.push(item)
      }
      cursor = page.nextCursor ?? undefined
      if (!cursor) break
      if (!page.items.length || cursors.has(cursor))
        throw new Error('任务分页不连续')
      cursors.add(cursor)
    }
    signal.throwIfAborted()
    const next = selected
      ? await reader.detail(selected, detail, signal).catch(() => null)
      : null
    return {
      items,
      config,
      more: !!cursor,
      detail: next,
      detailFailed: !!selected && !next,
    }
  }
  type Loaded = Awaited<ReturnType<typeof load>>
  const source = createServiceDirectory<
    Loaded,
    { list(signal: AbortSignal): Promise<Loaded> }
  >({
    reset: () => publish(idle),
    loading: () => publish({ state: 'loading' }),
    ready: (value) => publish({ ...value, state: 'ready' }),
    unavailable: () =>
      publish({
        state: 'unavailable',
        items: [],
        detail: null,
        parent: null,
        config: null,
        more: false,
      }),
  })
  function connect(reader: Reader | undefined, link?: TaskLink) {
    if (reader === current) return reader ? source.refresh() : undefined
    stop?.()
    stop = undefined
    current = reader
    void source.connect(undefined)
    if (!reader) return
    if (lastIdentity !== reader.identity) pages = 1
    lastIdentity = reader.identity
    const result = source.connect({
      list: async (signal) => {
        // connect 先清理旧代，再从本页保存的定位恢复。
        await Promise.resolve()
        signal.throwIfAborted()
        return load(reader, signal)
      },
    })
    const preselect =
      link?.identity === reader.identity ? link.target : undefined
    if (preselect) reader.remember(preselect)
    publish({
      identity: reader.identity,
      watching: reader.watching,
      selected: preselect ?? reader.selection(),
    })
    stop = reader.watch((pending) => {
      if (reader === current) {
        const same =
          pending &&
          pending !== 'blocked' &&
          view.pending &&
          view.pending !== 'blocked' &&
          pending.requestId === view.pending.requestId
        publish({ pending, dismissible: !!same && view.dismissible })
      }
    })
    return result
  }
  function select(target: TaskKey | null) {
    if (!current) return
    current.remember(target)
    publish({
      selected: target,
      parent: null,
      detail: null,
      detailFailed: false,
    })
    return source.refresh()
  }
  async function action(run: (reader: Reader) => Promise<TaskAnswer>) {
    const reader = current
    if (!reader || view.busy || view.pending === 'blocked') return
    const selection = view.selected
    publish({ busy: true, parent: null, message: '', dismissible: false })
    try {
      const reply = await run(reader)
      if (current !== reader) return
      publish({
        message: reply.message,
        dismissible: !!reply.notFound,
        parent: reply.parent ?? null,
      })
      if (reply.accepted && sameTask(selection, view.selected))
        void select(reply.accepted)
      else void source.refresh()
      return reply
    } catch {
      if (current === reader) publish({ message: '请求未确认，请核对原任务。' })
    } finally {
      if (current === reader) publish({ busy: false })
    }
  }
  return {
    subscribe: (notify: () => void) => notifier.subscribe(notify),
    getSnapshot: () => view,
    inspection: () => current?.inspection,
    connect,
    select,
    refresh: source.refresh,
    more() {
      if (view.state === 'ready' && view.more) {
        pages++
        return source.refresh()
      }
    },
    submit(input: TaskSubmission) {
      if (!view.pending) return action((reader) => reader.submit(input))
    },
    cancel(target: TaskKey) {
      if (!view.pending && sameTask(target, view.selected))
        return action((reader) => reader.cancel(target))
    },
    verify() {
      const pending = view.pending
      if (pending && pending !== 'blocked')
        return action((reader) => reader.verify(pending))
    },
    dismiss() {
      const pending = view.pending
      if (view.dismissible && pending && pending !== 'blocked')
        return action((reader) => reader.dismiss(pending))
    },
  }
}

export type TaskDirectory<R, D, C> = ReturnType<
  typeof createTaskDirectory<R, D, C>
>
