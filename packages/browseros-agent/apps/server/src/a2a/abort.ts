import { A2AConfigurationError } from './errors'

export function abortable<T>(
  promise: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const aborted = () => reject(signal.reason)
    if (signal.aborted) aborted()
    else signal.addEventListener('abort', aborted, { once: true })
    promise
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', aborted))
  })
}

export function operationScope(timeoutMs: number, signal?: AbortSignal) {
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 3_600_000) {
    throw new A2AConfigurationError(
      'A2A timeout must be between 1 and 3600000 ms',
    )
  }
  const controller = new AbortController()
  const timer = setTimeout(
    () => controller.abort(new DOMException('A2A timeout', 'TimeoutError')),
    timeoutMs,
  )
  return {
    signal: signal
      ? AbortSignal.any([signal, controller.signal])
      : controller.signal,
    close() {
      clearTimeout(timer)
      controller.abort()
    },
  }
}
