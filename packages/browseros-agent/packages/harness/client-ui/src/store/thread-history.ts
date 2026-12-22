import { isChatThread } from '@browseros/harness-protocol/app/chat-turn'
import type { HistoryReadResult } from '@browseros/harness-protocol/app/history'
import type { ThreadSnapshot } from '@browseros/harness-protocol/app/thread'
import { Notifier } from '@deepseek-ai/dsh-client-runtime/notifier'
import { type ChatSubmitChannel, createChatSubmit } from './chat-submit'
import { historyWindow } from './thread-history-window'
import {
  ThreadDirectoryError,
  type ThreadHistoryTarget,
  type ThreadReadOptions,
} from './thread-list'

import type { ThreadTurnSession, ThreadTurns } from './thread-turn'

interface PageReader {
  page(
    target: ThreadHistoryTarget,
    cursor: string | undefined,
    options: ThreadReadOptions,
  ): Promise<HistoryReadResult>
}
interface HistorySession extends PageReader, ThreadTurnSession {
  readonly chat?: ChatSubmitChannel | undefined
  readonly signal: AbortSignal
  readonly watching: boolean
  confirm(
    previous: ThreadSnapshot,
    signal: AbortSignal,
  ): Promise<ThreadSnapshot>
}
export interface ThreadHistoryObserver {
  ready(session: HistorySession): void
  changed(): void
  reconnecting(): void
  unavailable(): void
}
export interface ThreadHistoryReader extends PageReader {
  observe?(
    target: ThreadHistoryTarget,
    signal: AbortSignal,
    observer: ThreadHistoryObserver,
  ): Promise<void>
}

type Window = ReturnType<typeof historyWindow>
type Read = 'open' | 'more' | 'sync' | 'refresh'
type View = {
  items: Window['items']
  throughSeq: number
  latest: ThreadSnapshot
  hasMore: boolean
  loading: boolean
  reconnecting: boolean
  mode: 'manual' | 'watching' | 'pending'
  issue:
    | ThreadDirectoryError['reason']
    | 'load'
    | 'more'
    | 'sync'
    | 'offline'
    | null
  position: 'follow' | 'start' | 'keep'
}

// 自动更新最多回读已读页及一个新页。长历史、未读到末页或上滚阅读时仅提示。
const maxAutomaticPages = 8
export function createThreadHistory(
  reader: ThreadHistoryReader,
  target: ThreadHistoryTarget,
  unavailable: (
    target: ThreadHistoryTarget,
    error: ThreadDirectoryError,
  ) => void,
  installed?: (
    target: ThreadHistoryTarget,
    snapshot: ThreadSnapshot,
    throughSeq: number,
  ) => void,
  turns?: ThreadTurns,
) {
  const notifier = new Notifier(() => {})
  const initial: View = {
    items: [],
    throughSeq: target.throughSeq,
    latest: target.snapshot,
    hasMore: false,
    loading: true,
    reconnecting: false,
    issue: null,
    mode: reader.observe ? 'pending' : 'manual',
    position: 'keep',
  }
  let view = initial
  let users = 0
  let lifetime: AbortController | undefined
  let session: HistorySession | undefined
  let current = historyWindow(target)
  let request: Read | undefined
  let dirty = false
  let following = true

  const chat =
    isChatThread(target.snapshot.thread) && !target.snapshot.thread.archived
      ? createChatSubmit(target.snapshot.thread.threadId, () => {
          if (request) dirty = true
          else run('sync')
        })
      : undefined
  function chatBlock() {
    if (view.issue || view.reconnecting) return 'offline' as const
    if (view.latest.activeTurnId) return 'active' as const
    if (view.loading || !current.pages) return 'loading' as const
    if (view.latest.throughSeq !== view.throughSeq) return 'updated' as const
    return view.hasMore ? ('more' as const) : null
  }
  function publish(patch: Partial<View>) {
    view = { ...view, ...patch }
    chat?.sync(session?.chat, view.throughSeq, chatBlock())
    notifier.markDirty()
  }
  function stop() {
    turns?.disconnect()
    lifetime?.abort()
    lifetime = undefined
    session = undefined
    request = undefined
    dirty = false
  }
  function fail(error: ThreadDirectoryError) {
    stop()
    chat?.reset()
    current = historyWindow(target)
    publish({ ...initial, issue: error.reason, loading: false })
    unavailable(target, error)
  }

  function install(window: Window, position: View['position']) {
    current = window
    installed?.(target, view.latest, window.throughSeq)
    publish({
      items: window.items,
      throughSeq: window.throughSeq,
      hasMore: window.cursor !== undefined,
      position,
    })
  }
  function read(window: Window, source: PageReader, signal: AbortSignal) {
    return source.page(
      {
        scope: target.scope,
        snapshot: view.latest,
        throughSeq: window.throughSeq,
      },
      window.cursor,
      {
        signal,
        reconnecting() {
          if (!signal.aborted) publish({ reconnecting: true })
        },
      },
    )
  }
  async function replace(
    source: PageReader,
    signal: AbortSignal,
    automatic: boolean,
  ) {
    const snapshot = view.latest
    const next = historyWindow({
      scope: target.scope,
      snapshot,
      throughSeq: snapshot.throughSeq,
    })
    const budget = Math.min(current.pages + 1, maxAutomaticPages)
    do {
      const result = await read(next, source, signal)
      signal.throwIfAborted()
      next.accept(result)
      if (!automatic) {
        install(next, 'start')
        return
      }
      // 在途上滚时继续保留原窗口和读者的锚点。
      if (!following) return
    } while (next.cursor !== undefined && next.pages < budget)
    if (next.cursor === undefined) install(next, 'follow')
  }
  async function perform(
    kind: Read,
    connected: HistorySession | undefined,
    signal: AbortSignal,
  ) {
    const source = connected ?? reader
    if (connected) {
      const latest = await connected.confirm(view.latest, signal)
      signal.throwIfAborted()
      if (latest.throughSeq < view.latest.throughSeq)
        throw new ThreadDirectoryError('invalid')
      // 当前状态只绑定新核验的线程。保留已安装的正文水位和游标。
      if (current.pages && latest.throughSeq !== view.latest.throughSeq)
        installed?.(target, latest, current.throughSeq)
      turns?.confirm(latest, connected)
      publish({ latest })
    }
    if (kind === 'sync') {
      if (
        view.latest.throughSeq > current.throughSeq &&
        following &&
        current.pages > 0 &&
        current.pages <= maxAutomaticPages &&
        current.cursor === undefined
      )
        await replace(source, signal, true)
      return
    }
    if (kind === 'refresh') return replace(source, signal, false)
    const result = await read(current, source, signal)
    signal.throwIfAborted()
    // 游标推进和视图安装之间不能让出执行权，断线只能重读尚未安装的原页。
    current.accept(result)
    install(current, 'keep')
  }

  // 一条连接、一次核对。提交只置脏，绝不把提示当成已安装的水位。
  function run(kind: Read) {
    const connected = session
    const signal = connected?.signal ?? lifetime?.signal
    if (!signal || signal.aborted || request || (reader.observe && !connected))
      return
    request = kind
    dirty = false
    publish({ loading: true, issue: null })
    void perform(kind, connected, signal)
      .catch((error) => {
        if (signal.aborted) return
        if (error instanceof ThreadDirectoryError) fail(error)
        else
          publish({
            issue: kind === 'open' ? 'load' : kind === 'more' ? 'more' : 'sync',
          })
      })
      .finally(() => {
        if (signal.aborted) return
        request = undefined
        publish({ loading: false, reconnecting: false })
        if (dirty) run(current.pages ? 'sync' : 'open')
      })
  }

  function start() {
    lifetime = new AbortController()
    const { signal } = lifetime
    queueMicrotask(async () => {
      if (signal.aborted) return
      if (!reader.observe) {
        run('open')
        return
      }
      try {
        await reader.observe(target, signal, {
          ready(next) {
            if (signal.aborted || next.signal.aborted) return
            session = {
              ...next,
              signal: AbortSignal.any([signal, next.signal]),
            }
            let resume = request ?? (current.pages ? 'sync' : 'open')
            request = undefined
            if (!next.watching && resume === 'sync') {
              // 旧 Host 没有复核两项许可的观察回执。回到原水位首页重新核验正文。
              current = historyWindow({
                scope: target.scope,
                snapshot: view.latest,
                throughSeq: current.throughSeq,
              })
              publish({ items: current.items, hasMore: false })
              resume = 'open'
            }
            publish({ mode: next.watching ? 'watching' : 'manual' })
            run(resume)
          },
          changed() {
            if (
              signal.aborted ||
              !session ||
              session.signal.aborted ||
              !session.watching
            )
              return
            if (request) dirty = true
            else run(current.pages ? 'sync' : 'open')
          },
          reconnecting() {
            if (signal.aborted) return
            turns?.disconnect()
            session = undefined
            publish({ loading: true, reconnecting: true, mode: 'pending' })
          },
          unavailable() {
            if (!signal.aborted) fail(new ThreadDirectoryError('stale'))
          },
        })
      } catch (error) {
        if (signal.aborted) return
        if (error instanceof ThreadDirectoryError) {
          fail(error)
          return
        }
        stop()
        publish({
          loading: false,
          reconnecting: false,
          mode: 'pending',
          issue: 'offline',
        })
      }
    })
  }

  return {
    chat,
    getSnapshot: () => view,
    subscribe(listener: () => void) {
      const unsubscribe = notifier.subscribe(listener)
      if (++users === 1) start()
      let closed = false
      return () => {
        if (closed) return
        closed = true
        unsubscribe()
        if (--users) return
        stop()
        chat?.reset()
        current = historyWindow(target)
        following = true
        view = initial
      }
    },
    more() {
      if (!users || view.loading) return
      if (view.issue === 'load') run('open')
      else if (view.hasMore) run('more')
    },
    refresh() {
      if (!users || view.loading) return
      if (!lifetime) {
        // 用户已经明确要求换窗。重连后仍执行这次刷新，不能降成一次后台快照核对。
        if (reader.observe) request = 'refresh'
        publish({ loading: true, issue: null })
        start()
      } else run('refresh')
    },
    follow(value: boolean) {
      following = value
    },
  }
}
