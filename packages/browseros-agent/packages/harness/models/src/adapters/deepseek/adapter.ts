/** 提取上游单次 fetch、请求关联和空闲计时，接入 Core 的本地退出屏障。 */
import type {
  ModelEvent,
  ModelResult,
  ModelRun,
} from '@browseros/harness-core-api/ports/model'
import { DeepSeekFailure } from './error'
import { idleWatchdog, timeoutOf } from './idle-watchdog'
import { parseSse } from './sse'
import { createTranslation } from './translate'

export interface RunOptions {
  readonly endpoint: string
  readonly body: string
  readonly signal: AbortSignal
  readonly maxStreamBytes: number
  readonly maxParts: number
  readonly idleTimeoutMs: number
  readonly allowTools: boolean
  readonly authorize: (
    signal: AbortSignal,
  ) => Promise<{ readonly key: string; readonly isCurrent: () => boolean }>
}

type Finish = Extract<ModelResult, { status: 'completed' }>['finishReason']

function requestId(headers: Headers): string | null {
  const value =
    headers.get('x-request-id') ?? headers.get('x-deepseek-request-id')
  return value && /^[A-Za-z0-9_.:-]{1,128}$/.test(value) ? value : null
}

function retryAfterMs(headers: Headers): number | null {
  const value = headers.get('retry-after')
  if (value === null) return null
  const delay = /^\d+$/.test(value)
    ? Number(value) * 1000
    : Date.parse(value) - Date.now()
  return Number.isSafeInteger(delay) && delay >= 0 ? delay : null
}

export function runDeepSeek(
  options: RunOptions,
): ModelRun & { dispose: () => Promise<void> } {
  const stop = new AbortController()
  const signal = AbortSignal.any([options.signal, stop.signal])
  const finished = Promise.withResolvers<void>()
  let started = false
  let subscribed = false
  let closing: Promise<IteratorResult<ModelEvent, void>> | undefined

  async function* observe(): AsyncGenerator<ModelEvent, void> {
    started = true
    const code = 'deepseek-read-idle'
    using watchdog = idleWatchdog(signal, options.idleTimeoutMs, code)
    const transport = new AbortController()
    const fetchSignal = AbortSignal.any([watchdog.signal, transport.signal])
    const translation = createTranslation(options.maxParts, options.allowTools)
    let providerRequestId: string | null = null

    async function* request(): AsyncGenerator<ModelEvent, Finish | undefined> {
      const { key, isCurrent } = await options.authorize(watchdog.signal)
      watchdog.signal.throwIfAborted()
      // 复核和 fetch 之间没有异步边界，撤权不会越过最后一次复核。
      if (!isCurrent()) throw new DeepSeekFailure('deepseek-authority')
      const response = await fetch(options.endpoint, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${key}`,
          'content-type': 'application/json',
          accept: 'text/event-stream',
        },
        body: options.body,
        redirect: 'error',
        signal: fetchSignal,
      })
      providerRequestId = requestId(response.headers)
      if (!response.ok) {
        await response.body?.cancel()
        if (response.status === 429)
          throw new DeepSeekFailure(
            'deepseek-rate-limit',
            retryAfterMs(response.headers),
          )
        if (response.status >= 500)
          throw new DeepSeekFailure(
            'deepseek-unavailable',
            retryAfterMs(response.headers),
          )
        throw new DeepSeekFailure('deepseek-http')
      }
      const contentType = response.headers
        .get('content-type')
        ?.split(';', 1)[0]
        ?.trim()
        .toLowerCase()
      if (!response.body || contentType !== 'text/event-stream') {
        await response.body?.cancel()
        throw new DeepSeekFailure('deepseek-malformed')
      }
      return yield* translation.translate(
        parseSse(
          response.body,
          options.maxStreamBytes,
          () => watchdog.pulse(),
          () => transport.abort(),
        ),
      )
    }

    const remote = request()
    async function release() {
      try {
        await remote.return(undefined)
      } catch {
        const failure = new DeepSeekFailure('deepseek-transport')
        finished.reject(failure)
        throw failure
      } finally {
        transport.abort()
        watchdog[Symbol.dispose]()
      }
      finished.resolve()
    }

    let result: ModelResult
    try {
      let next = await watchdog.next(remote)
      while (!next.done) {
        yield next.value
        next = await watchdog.next(remote)
      }
      if (next.value === undefined)
        throw new DeepSeekFailure('deepseek-truncated')
      const observed = { ...translation.observed(), providerRequestId }
      result = signal.aborted
        ? { ...observed, status: 'cancelled', error: null }
        : {
            ...observed,
            status: 'completed',
            error: null,
            finishReason: next.value,
          }
    } catch (cause) {
      const observed = { ...translation.observed(), providerRequestId }
      if (signal.aborted)
        result = { ...observed, status: 'cancelled', error: null }
      else {
        const error = timeoutOf(watchdog.signal, code)
          ? new DeepSeekFailure('deepseek-timeout')
          : cause instanceof DeepSeekFailure
            ? cause
            : new DeepSeekFailure('deepseek-transport')
        result = { ...observed, status: 'failed', error: error.failure }
      }
    } finally {
      // 先等管道、原响应体及计时器退出，再交付结算和 finished。
      await release()
    }
    yield { type: 'settled', result }
  }

  const iterator = observe()
  function close() {
    stop.abort()
    closing ??= iterator.return().finally(() => {
      // 未开始的异步生成器不会进入 finally。
      if (!started) finished.resolve()
    })
    return closing
  }
  return {
    events: {
      [Symbol.asyncIterator]() {
        if (subscribed) throw new Error('模型响应只允许一个消费者')
        subscribed = true
        return { next: () => iterator.next(), return: close }
      },
    },
    finished: finished.promise,
    async dispose() {
      await close()
      await finished.promise
    },
  }
}
