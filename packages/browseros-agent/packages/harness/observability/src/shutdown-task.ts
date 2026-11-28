import { addAbortListener } from 'node:events'
import type { ObservabilityDrainOptions } from '@browseros/harness-core-api/ports/observability'

export type ShutdownTaskResult =
  | { readonly status: 'closed' }
  | {
      readonly status: 'incomplete'
      readonly reason: 'deadline' | 'cancelled' | 'clock-failed'
    }
  | {
      readonly status: 'incomplete'
      readonly reason: 'close-failed'
      readonly cause: unknown
    }

type Attempt = {
  result: ShutdownTaskResult | null
  readonly observers: Set<(result?: ShutdownTaskResult) => void>
}

/** 共享真实关闭任务；每次等待的取消和期限仅移除本次观察者。 */
export function createShutdownTask(
  action: () => Promise<void>,
  now: () => number,
  { retryFailed = true }: { retryFailed?: boolean } = {},
) {
  let current: Attempt | undefined
  return (options: ObservabilityDrainOptions): Promise<ShutdownTaskResult> => {
    if (!current || (retryFailed && current.result?.status === 'incomplete')) {
      const attempt: Attempt = { result: null, observers: new Set() }
      current = attempt
      function finish(result: ShutdownTaskResult) {
        attempt.result = result
        for (const observer of attempt.observers) observer(result)
      }
      void Promise.resolve()
        .then(action)
        .then(
          () => finish({ status: 'closed' }),
          (cause: unknown) =>
            finish({ status: 'incomplete', reason: 'close-failed', cause }),
        )
    }
    return observe(current, options, now)
  }
}

function observe(
  attempt: Attempt,
  { signal, deadlineAt }: ObservabilityDrainOptions,
  now: () => number,
): Promise<ShutdownTaskResult> {
  if (attempt.result) return Promise.resolve(attempt.result)
  function remaining(): number | ShutdownTaskResult {
    if (signal.aborted) return { status: 'incomplete', reason: 'cancelled' }
    try {
      const time = now()
      if (Number.isSafeInteger(time) && time >= 0) {
        if (time < deadlineAt) return deadlineAt - time
        return { status: 'incomplete', reason: 'deadline' }
      }
    } catch {
      // 时钟异常只结束本次观察，原资源仍由关闭任务持有。
    }
    return { status: 'incomplete', reason: 'clock-failed' }
  }
  const delay = remaining()
  if (typeof delay !== 'number') return Promise.resolve(delay)
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout>
    const abort = addAbortListener(signal, () => check())
    function finish(result: ShutdownTaskResult) {
      if (!attempt.observers.delete(check)) return
      clearTimeout(timer)
      abort[Symbol.dispose]()
      resolve(result)
    }
    function check(result?: ShutdownTaskResult) {
      const left = remaining()
      if (typeof left !== 'number') finish(left)
      else if (result) finish(result)
      else timer = setTimeout(check, Math.min(left, 2_147_483_647))
    }
    attempt.observers.add(check)
    timer = setTimeout(check, Math.min(delay, 2_147_483_647))
  })
}
