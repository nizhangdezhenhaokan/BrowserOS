import { ChatTurnCreateResultSchema } from '@browseros/harness-protocol/app/chat-turn'
import type {
  Thread,
  ThreadSnapshot,
} from '@browseros/harness-protocol/app/thread'
import { Notifier } from '@deepseek-ai/dsh-client-runtime/notifier'
import type { ChatCreateResult } from './chat-submit'
import {
  createDirectoryWindow,
  type DirectoryWindow,
  sameDirectoryScope,
  sameRows,
} from './thread-list-window'

import { ThreadDirectoryError } from './thread-read-error'
import {
  createThreadTurns,
  type ThreadTurnLocator,
  type ThreadTurnSession,
} from './thread-turn'

export type ThreadDirectoryScope = Readonly<{
  hostEpoch: string
  profileId: string
  subjectId: string
}>

export type ThreadLocator = Readonly<
  Pick<
    Thread,
    | 'threadId'
    | 'agentDefinitionId'
    | 'driver'
    | 'createdAt'
    | 'updatedAt'
    | 'archived'
  > & {
    scope: ThreadDirectoryScope
    throughSeq?: number
    /** 仅在用户打开正文后记住原窗口水位。正文、标题与分页游标均不保存。 */
    historyThroughSeq?: number
    /** 只保存已见活动槽和显式展开的原执行定位，不含状态、时间或错误。 */
    turns?: ThreadTurnLocator
  }
>

export type ThreadHistoryTarget = Readonly<{
  scope: ThreadDirectoryScope
  snapshot: ThreadSnapshot
  throughSeq: number
}>
export interface ThreadReadOptions {
  readonly signal: AbortSignal
  readonly reconnecting: () => void
}

export interface ThreadDirectoryReader {
  page(
    params: {
      archived: boolean
      scope?: ThreadDirectoryScope
      cursor?: string
    },
    options: ThreadReadOptions,
  ): Promise<{
    scope: ThreadDirectoryScope
    items: readonly Thread[]
    nextCursor: string | null
  }>
  select(
    target: ThreadLocator,
    options: ThreadReadOptions,
  ): Promise<ThreadSnapshot>
  observe?(
    expected: ThreadDirectoryScope | undefined,
    lifetime: AbortSignal,
    observer: ThreadDirectoryObserver,
  ): Promise<void>
  recall(): ThreadLocator | undefined
  remember(locator: ThreadLocator | undefined): void
}

export type ThreadDirectorySession = Pick<
  ThreadDirectoryReader,
  'page' | 'select'
> &
  ThreadTurnSession & {
    signal: AbortSignal
    scope: ThreadDirectoryScope
    watching: boolean
    createChat?: () => Promise<ChatCreateResult>
  }
export interface ThreadDirectoryObserver {
  ready(session: ThreadDirectorySession): void
  changed(): void
  unavailable(): void
  reconnecting(): void
}

export { ThreadDirectoryError } from './thread-read-error'

type View = {
  phase: 'loading' | 'more' | 'selecting' | 'ready' | 'syncing' | 'creating'
  chatIssue: Exclude<ChatCreateResult, ThreadSnapshot> | null
  mode: 'watching' | 'manual' | 'pending'
  updated: boolean
  archived: boolean
  items: readonly Thread[]
  hasMore: boolean
  pending: string | null
  selected: ThreadSnapshot | null
  history: ThreadHistoryTarget | null
  reconnecting: boolean
  issue:
    | ThreadDirectoryError['reason']
    | 'sync'
    | 'offline'
    | 'load'
    | 'more'
    | 'select'
    | null
}
const failureForPhase = {
  creating: 'load',
  loading: 'load',
  selecting: 'select',
  more: 'more',
  syncing: 'sync',
} as const
const initial: View = {
  chatIssue: null,
  phase: 'loading',
  mode: 'manual',
  updated: false,
  archived: false,
  items: [],
  hasMore: false,
  pending: null,
  selected: null,
  history: null,
  reconnecting: false,
  issue: null,
}

function locate(
  scope: ThreadDirectoryScope,
  row: Thread,
  throughSeq?: number,
): ThreadLocator {
  const {
    threadId,
    agentDefinitionId,
    driver,
    createdAt,
    updatedAt,
    archived,
  } = row
  return {
    scope,
    threadId,
    agentDefinitionId,
    driver,
    createdAt,
    updatedAt,
    archived,
    ...(throughSeq !== undefined && { throughSeq }),
  }
}

/** SessionManager 的单次在途刷新改用签名目录提示。提示只排队补查，不直接修改行。 */
export function createThreadDirectory(reader: ThreadDirectoryReader) {
  const notifier = new Notifier(() => {})
  let view = initial
  let users = 0
  let lifetime: AbortController | undefined
  let session: ThreadDirectorySession | undefined
  let active: AbortController | undefined
  let scope: ThreadDirectoryScope | undefined
  let selection: ThreadLocator | undefined
  let installed: DirectoryWindow | undefined
  let verified: DirectoryWindow | undefined
  let dirty = false
  let following = true
  const turns = createThreadTurns(remember)
  function remember() {
    if (!selection) return
    const saved = turns.locator()
    reader.remember({ ...selection, ...(saved && { turns: saved }) })
  }

  function publish(patch: Partial<View>) {
    view = { ...view, ...patch }
    notifier.markDirty()
  }
  function stop() {
    turns.disconnect()
    active?.abort()
    active = undefined
    lifetime?.abort()
    lifetime = undefined
    session = undefined
    dirty = false
  }
  function reset() {
    stop()
    turns.reset()
    scope = undefined
    selection = undefined
    installed = undefined
    verified = undefined
    following = true
    view = initial
  }
  function fail(error: ThreadDirectoryError) {
    reader.remember(undefined)
    reset()
    publish({ phase: 'ready', issue: error.reason })
  }
  function install(window: DirectoryWindow) {
    installed = window
    verified = window
    scope = window.scope
    publish({ items: window.items, hasMore: window.hasMore, updated: false })
  }

  function installSelection(
    identity: ThreadDirectoryScope,
    selected: ThreadSnapshot,
    throughSeq?: number,
  ) {
    const locator = locate(identity, selected.thread, selected.throughSeq)
    selection = locator
    if (throughSeq === undefined) {
      if (session?.readTurn) turns.confirm(selected, session)
      else remember()
      publish({ selected, history: null })
      return
    }
    if (
      !Number.isSafeInteger(throughSeq) ||
      throughSeq < 1 ||
      throughSeq > selected.throughSeq
    )
      throw new ThreadDirectoryError('invalid')
    // 先释放目录连接。正文由独立订阅在挂载时接管，不在后台保留第二个连接。
    stop()
    selection = { ...locator, historyThroughSeq: throughSeq }
    remember()
    publish({
      selected,
      phase: 'ready',
      pending: null,
      reconnecting: false,
      history: { scope: identity, snapshot: selected, throughSeq },
    })
  }

  function run(
    phase: Exclude<View['phase'], 'ready'>,
    work: (
      source: Pick<ThreadDirectoryReader, 'page' | 'select'>,
      options: ThreadReadOptions,
    ) => Promise<void>,
  ) {
    if (reader.observe && (!session || session.signal.aborted)) return
    active?.abort()
    const request = new AbortController()
    active = request
    const source = session ?? reader
    const signal = session
      ? AbortSignal.any([request.signal, session.signal])
      : request.signal
    publish({ phase, issue: null })
    queueMicrotask(async () => {
      if (signal.aborted) return
      try {
        await work(source, {
          signal,
          reconnecting() {
            if (active === request && !signal.aborted)
              publish({ reconnecting: true })
          },
        })
      } catch (error) {
        if (signal.aborted) return
        if (error instanceof ThreadDirectoryError) {
          fail(error)
          return
        }
        // 首屏或后台核对失败不能把旧游标复用于新目录，显式重试从首页开始。
        publish({ issue: failureForPhase[phase] })
      } finally {
        if (!signal.aborted && active === request) {
          active = undefined
          publish({ phase: 'ready', reconnecting: false, pending: null })
          if (dirty) rebuild('sync')
        }
      }
    })
  }

  function rebuild(reason: 'load' | 'sync' | 'resume' | 'more') {
    const previous = installed
    const target = selection
    const next = createDirectoryWindow(view.archived, scope ?? target?.scope)
    const automatic = reason !== 'load'
    // 不在后台无界扫描长目录。超过预算保留原窗口，提供切换到新目录的入口。
    const depth = (previous?.pages ?? 0) + (reason === 'more' ? 1 : 0)
    const limit = reason === 'load' ? 1 : Math.max(1, Math.min(depth, 8))
    dirty = false
    verified = undefined
    run(
      previous && reason !== 'load' ? 'syncing' : 'loading',
      async (source, options) => {
        do {
          await next.load(source, options, () => dirty)
          if (dirty) return
        } while (next.hasMore && next.pages < limit)
        const identity = next.scope
        if (!identity) throw new ThreadDirectoryError('invalid')
        const selected = target
          ? await source.select(next.restore(target), options)
          : null
        options.signal.throwIfAborted()
        if (dirty) return
        verified = next
        if (
          automatic &&
          previous &&
          (!following || depth > limit) &&
          !sameRows(previous, next)
        ) {
          publish({ updated: true })
        } else install(next)
        if (selected)
          installSelection(identity, selected, target?.historyThroughSeq)
      },
    )
  }

  function invalidate() {
    dirty = true
    verified = undefined
    if (!active) rebuild('sync')
  }
  function start(reason: 'load' | 'resume') {
    if (!reader.observe) {
      rebuild(reason)
      return
    }
    const observe = reader.observe
    const owner = new AbortController()
    lifetime = owner
    const { signal } = owner
    publish({
      phase: installed ? 'syncing' : 'loading',
      mode: 'pending',
      issue: null,
    })
    queueMicrotask(async () => {
      if (signal.aborted) return
      let next: 'load' | 'resume' | 'more' = reason
      try {
        await observe(scope ?? selection?.scope, signal, {
          ready(connection) {
            if (signal.aborted || connection.signal.aborted) return
            if (scope && !sameDirectoryScope(scope, connection.scope)) {
              fail(new ThreadDirectoryError('changed'))
              return
            }
            session = connection
            scope = connection.scope
            publish({ mode: connection.watching ? 'watching' : 'manual' })
            rebuild(next)
          },
          changed() {
            if (!signal.aborted && session?.watching && !session.signal.aborted)
              invalidate()
          },
          reconnecting() {
            if (signal.aborted) return
            turns.disconnect()
            next = view.phase === 'more' ? 'more' : 'resume'
            active?.abort()
            active = undefined
            session = undefined
            verified = undefined
            publish({
              mode: 'pending',
              phase: 'loading',
              reconnecting: true,
              ...(view.phase === 'creating' && {
                chatIssue: 'unknown' as const,
              }),
            })
          },
          unavailable() {
            if (!signal.aborted) fail(new ThreadDirectoryError('stale'))
          },
        })
      } catch (error) {
        if (signal.aborted) return
        if (error instanceof ThreadDirectoryError) return fail(error)
        stop()
        verified = undefined
        publish({
          phase: 'ready',
          mode: 'pending',
          pending: null,
          issue: 'offline',
          reconnecting: false,
        })
      }
    })
  }

  function load(archived: boolean, restore?: ThreadLocator) {
    active?.abort()
    active = undefined
    dirty = false
    turns.reset(restore?.turns)
    selection = restore
    scope = session?.scope ?? restore?.scope
    installed = undefined
    verified = undefined
    following = true
    view = { ...initial, archived, mode: view.mode }
    if (session || !reader.observe) rebuild('load')
    else {
      stop()
      start('load')
    }
  }

  return {
    turns,
    observable: !!reader.observe,
    getSnapshot: () => view,
    subscribe(listener: () => void) {
      const unsubscribe = notifier.subscribe(listener)
      if (++users === 1) {
        const saved = reader.recall()
        load(saved?.archived ?? false, saved)
      }
      let closed = false
      return () => {
        if (closed) return
        closed = true
        unsubscribe()
        if (--users) return
        reset()
      }
    },
    refresh() {
      if (!users || view.phase !== 'ready' || view.history) return
      if (reader.observe && installed) {
        // 手动刷新也从新首页核对原页数。未完成前保留阅读窗口和原选择。
        if (session) rebuild('sync')
        else start('resume')
        return
      }
      load(view.archived, selection ?? reader.recall())
    },
    archive(archived: boolean) {
      if (
        !users ||
        view.archived === archived ||
        view.history ||
        view.phase === 'creating'
      )
        return
      reader.remember(undefined)
      load(archived)
    },
    follow(value: boolean) {
      following = value
    },
    update() {
      if (
        !users ||
        view.phase !== 'ready' ||
        view.history ||
        !verified ||
        !view.updated
      )
        return
      install(verified)
    },
    more() {
      if (
        !users ||
        view.phase !== 'ready' ||
        view.history ||
        !installed?.hasMore ||
        verified !== installed ||
        dirty
      )
        return
      const current = installed
      run('more', async (source, options) => {
        await current.load(source, options, () => dirty)
        options.signal.throwIfAborted()
        if (!dirty) install(current)
      })
    },
    canCreateChat: () => !!session?.createChat,
    createChat() {
      const connection = session
      const create = connection?.createChat
      if (
        !create ||
        !connection ||
        !users ||
        view.history ||
        view.phase !== 'ready' ||
        view.archived ||
        view.issue ||
        view.reconnecting
      )
        return
      publish({ chatIssue: null })
      run('creating', async (_, options) => {
        const result = await create().catch(() => 'unknown' as const)
        options.signal.throwIfAborted()
        if (typeof result === 'string') return publish({ chatIssue: result })
        const parsed = ChatTurnCreateResultSchema.safeParse(result)
        if (
          !parsed.success ||
          parsed.data.thread.profileId !== connection.scope.profileId
        )
          return publish({ chatIssue: 'unknown' })
        turns.reset()
        following = true
        // 创建回执只选择新会话。正文必须在新连接重新核权，发送需要另一次显式手势。
        installSelection(connection.scope, parsed.data, parsed.data.throughSeq)
      })
    },
    openHistory() {
      if (
        !users ||
        !scope ||
        !view.selected ||
        view.phase !== 'ready' ||
        view.history ||
        !view.selected.throughSeq ||
        view.issue === 'offline'
      )
        return
      installSelection(scope, view.selected, view.selected.throughSeq)
    },
    closeHistory() {
      if (!users || !scope || !view.history) return
      installSelection(scope, view.selected ?? view.history.snapshot)
      if (reader.observe) start('resume')
    },
    refreshHistory() {
      if (!users || !scope || !view.history || view.phase !== 'ready') return
      const { snapshot } = view.history
      const target = locate(scope, snapshot.thread, snapshot.throughSeq)
      if (reader.observe) {
        load(target.archived, target)
        return
      }
      publish({ history: null, selected: null, pending: target.threadId })
      run('selecting', async (source, options) => {
        const selected = await source.select(target, options)
        options.signal.throwIfAborted()
        installSelection(target.scope, selected, selected.throughSeq)
      })
    },
    historyInstalled(
      target: ThreadHistoryTarget,
      snapshot: ThreadSnapshot,
      throughSeq: number,
    ) {
      if (!users || view.history !== target || !scope) return
      // 只持久化已安装的定位，不因最新水位改变而重建正在阅读的历史组件。
      selection = {
        ...locate(scope, snapshot.thread, snapshot.throughSeq),
        historyThroughSeq: throughSeq,
      }
      remember()
      if (view.selected !== snapshot) publish({ selected: snapshot })
    },
    historyUnavailable(
      target: ThreadHistoryTarget,
      { reason: issue, resource }: ThreadDirectoryError,
    ) {
      if (!users || view.history !== target) return
      if (
        resource === 'history' &&
        (issue === 'denied' || issue === 'unsupported')
      ) {
        // 正文权限和目录权限独立。用户仍可返回已核验的目录，重挂不自动重试被拒的正文。
        reader.remember(
          locate(
            target.scope,
            target.snapshot.thread,
            target.snapshot.throughSeq,
          ),
        )
        return
      }
      reader.remember(undefined)
      reset()
      publish({ phase: 'ready', issue })
    },

    choose(row: Thread) {
      if (
        !users ||
        !scope ||
        view.history ||
        view.phase === 'creating' ||
        !view.items.includes(row) ||
        view.pending === row.threadId ||
        (reader.observe && !session)
      )
        return
      // 点查不得让先前核对失败的旧游标重新可用。选中后用原连接重建目录。
      if (view.phase === 'syncing' || !verified) dirty = true
      const previous =
        view.selected?.thread.threadId === row.threadId
          ? view.selected
          : undefined
      const target = locate(
        scope,
        previous?.thread ?? row,
        previous?.throughSeq,
      )
      if (!previous) turns.reset()
      selection = target
      reader.remember(undefined)
      publish({
        pending: target.threadId,
        selected: null,
        reconnecting: false,
        chatIssue: null,
      })
      run('selecting', async (source, options) => {
        const selected = await source.select(target, options)
        options.signal.throwIfAborted()
        installSelection(target.scope, selected)
      })
    },
  }
}
export type ThreadDirectory = ReturnType<typeof createThreadDirectory>
