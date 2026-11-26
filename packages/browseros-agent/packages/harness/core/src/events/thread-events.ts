/** 按授权范围读取 SQLite 的已提交窗口，订阅对同一保留日志持续接续。 */
import {
  setTimeout as delay,
  setImmediate as yieldTurn,
} from 'node:timers/promises'
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type {
  RuntimeEventStream,
  RuntimeFacade,
  RuntimeReadOptions,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import {
  EVENTS_READ_METHOD,
  type EventsReadParams,
  EventsReadParamsSchema,
  EventsReadResultSchema,
  THREAD_SUBSCRIBE_METHOD,
  ThreadSubscribeParamsSchema,
} from '@browseros/harness-protocol/app/event-stream'
import { ThreadSnapshotSchema } from '@browseros/harness-protocol/app/thread'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import type { CallerAccessRequest } from '../access/caller-access'
import {
  captureCaller,
  captureResult,
  captureScope,
  freeze,
  readOptions,
} from '../access/service-boundary'
import type { CoreDependencies } from '../core-dependencies'

export type ThreadEvents = Pick<
  RuntimeFacade,
  'readEvents' | 'openThreadEvents'
>

const SUBSCRIPTION_PAGE_SIZE = 32
const FALLBACK_POLL_MS = 50

function stale(threadId: string): RuntimeResult<never> {
  return {
    ok: false,
    error: {
      message: '线程或事件边界不可读',
      data: {
        code: HARNESS_ERROR_CODES.STALE_RESOURCE,
        retryable: false,
        threadId,
      },
    },
  }
}

/** 初次进入实时区间时补查交接窗口。之后只等待合并后的提交提示。 */
function liveCursor(
  persistence: CoreDependencies['persistence'],
  profileId: string,
  threadId: string,
  signal: AbortSignal,
) {
  let wake = Promise.withResolvers<void>()
  const notify = () => wake.resolve()
  notify()
  const unwatch = persistence.watchThreadCommits?.(profileId, threadId, notify)
  signal.addEventListener('abort', notify, { once: true })
  return {
    async wait(hadEvents: boolean) {
      if (unwatch) {
        await wake.promise
        // 查询期间的新提交会唤醒下一轮。
        wake = Promise.withResolvers<void>()
      } else if (!hadEvents) {
        await delay(FALLBACK_POLL_MS, undefined, { signal })
      }
    },
    close() {
      signal.removeEventListener('abort', notify)
      unwatch?.()
    },
  }
}

/** 按页重新授权。提交信号只唤醒读取，持久日志决定交付顺序。 */
export function createThreadEvents(
  {
    hostEpoch,
    callerAccess,
    persistence,
  }: Pick<CoreDependencies, 'hostEpoch' | 'callerAccess' | 'persistence'>,
  ownerSignal: AbortSignal,
) {
  const reads = new Set<Promise<unknown>>()

  function readWindow(
    caller: CallerContext,
    request: Extract<
      CallerAccessRequest,
      { method: typeof EVENTS_READ_METHOD | typeof THREAD_SUBSCRIBE_METHOD }
    >,
    window: EventsReadParams,
    options: RuntimeReadOptions,
  ) {
    const work = (async () => {
      const { signal } = options
      signal?.throwIfAborted()
      const resolved = await callerAccess.resolve(caller, request, options)
      signal?.throwIfAborted()
      const access = captureResult(resolved, (value) =>
        captureScope(value, caller, request, hostEpoch, (_, raw) =>
          request.method === EVENTS_READ_METHOD
            ? EventsReadParamsSchema.parse(raw)
            : ThreadSubscribeParamsSchema.parse(raw),
        ),
      )
      if (!access.ok) return access
      const { threadId, afterSeq } = window
      return persistence.read(
        access.value,
        async (
          view,
        ): Promise<
          RuntimeResult<Awaited<ReturnType<typeof view.events.read>>>
        > => {
          signal?.throwIfAborted()
          const rawThread = await view.threads.read(threadId)
          signal?.throwIfAborted()
          if (!rawThread) return stale(threadId)
          const snapshot = ThreadSnapshotSchema.parse(rawThread)
          const { profileId } = access.value.principal
          if (
            snapshot.thread.profileId !== profileId ||
            snapshot.thread.threadId !== threadId
          )
            throw new Error('事件窗口与已授权的 Thread 不一致')
          const throughSeq = window.throughSeq ?? snapshot.throughSeq
          if (throughSeq > snapshot.throughSeq || afterSeq > throughSeq)
            return stale(threadId)
          const page = EventsReadResultSchema.parse(
            await view.events.read({ ...window, throughSeq }),
          )
          signal?.throwIfAborted()
          if (
            page.profileId !== profileId ||
            page.threadId !== threadId ||
            page.afterSeq !== afterSeq ||
            page.throughSeq !== throughSeq
          )
            throw new Error('事件页超出固定查询范围')
          return { ok: true, value: page }
        },
        options,
      )
    })()
    reads.add(work)
    void work.then(
      () => reads.delete(work),
      () => reads.delete(work),
    )
    return work
  }

  function signalFor(input: RuntimeReadOptions | undefined) {
    const signal = readOptions(input)?.signal
    return signal ? AbortSignal.any([signal, ownerSignal]) : ownerSignal
  }

  const facade: ThreadEvents = {
    async readEvents(input, params, options) {
      const caller = freeze(captureCaller(input))
      const request = freeze({
        method: EVENTS_READ_METHOD,
        params: EventsReadParamsSchema.parse(params),
      })
      const signal = signalFor(options)
      const result = await readWindow(caller, request, request.params, {
        signal,
      })
      signal.throwIfAborted()
      return result
    },

    async openThreadEvents(input, params, options) {
      const caller = freeze(captureCaller(input))
      const request = freeze({
        method: THREAD_SUBSCRIBE_METHOD,
        params: ThreadSubscribeParamsSchema.parse(params),
      })
      const signal = signalFor(options)
      const initial = await readWindow(
        caller,
        request,
        { ...request.params, limit: SUBSCRIPTION_PAGE_SIZE },
        { signal },
      )
      signal.throwIfAborted()
      if (!initial.ok) return initial
      const { profileId, threadId, afterSeq, throughSeq } = initial.value
      const lifetime = new AbortController()
      const streamSignal = AbortSignal.any([ownerSignal, lifetime.signal])
      const firstPage = initial.value
      async function nextPage(
        cursor: number,
        page: typeof firstPage,
        live: ReturnType<typeof liveCursor>,
      ) {
        const caughtUp = cursor === page.throughSeq
        if (caughtUp) await live.wait(page.events.length > 0)
        // 页间交还事件循环，连续回补时也允许 RPC 和控制事务排队。
        if (page.events.length > 0) await yieldTurn()
        if (streamSignal.aborted) return
        return readWindow(
          caller,
          request,
          {
            threadId,
            afterSeq: cursor,
            limit: SUBSCRIPTION_PAGE_SIZE,
            ...(caughtUp ? {} : { throughSeq: page.throughSeq }),
          },
          { signal: streamSignal },
        )
      }
      const iterator = (async function* () {
        let page = firstPage
        let cursor = afterSeq
        const live = liveCursor(persistence, profileId, threadId, streamSignal)
        try {
          while (!streamSignal.aborted) {
            for (const event of page.events) {
              if (streamSignal.aborted) return
              const previous = cursor
              cursor = event.seq
              yield { ok: true, value: { afterSeq: previous, event } } as const
            }
            if (streamSignal.aborted) return

            const result = await nextPage(cursor, page, live)
            if (!result || streamSignal.aborted) return
            if (!result.ok) {
              yield result
              return
            }
            page = result.value
          }
        } finally {
          live.close()
        }
      })()
      let consumed = false
      let disposeTask: Promise<void> | undefined
      const stream: RuntimeEventStream = Object.freeze({
        hostEpoch,
        boundary: Object.freeze({ profileId, threadId, afterSeq, throughSeq }),
        events: {
          [Symbol.asyncIterator]() {
            if (consumed) throw new Error('一个事件句柄只允许一个消费者')
            consumed = true
            return iterator
          },
        },
        dispose() {
          // 先取消读取和提交等待，再等原迭代退出；准备信号不控制已移交的句柄。
          lifetime.abort()
          disposeTask ??= iterator.return().then(() => {})
          return disposeTask
        },
      })
      return { ok: true, value: stream }
    },
  }

  return {
    facade,
    async wait() {
      await Promise.allSettled(reads)
    },
  }
}
