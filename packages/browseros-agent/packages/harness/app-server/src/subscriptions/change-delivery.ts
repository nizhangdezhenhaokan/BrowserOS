import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'

export const subscriptionCapacityExhausted = {
  ok: false,
  error: {
    message: 'Subscription capacity exhausted',
    data: { code: HARNESS_ERROR_CODES.HOST_UNAVAILABLE, retryable: true },
  },
} as const

/** 先监听再写回执。回执写出或上一条通知解除背压后，只发最新的失效提示。 */
export function createChangeDelivery<T extends object>(
  signal: AbortSignal,
  send: (hint: T) => Promise<boolean>,
  failConnection: () => void,
) {
  let armed = false
  let closed = false
  let pending: T | undefined
  let delivery: Promise<void> | undefined

  function flush() {
    if (!pending || !armed || delivery || signal.aborted || closed) return
    delivery = Promise.resolve()
      .then(async () => {
        while (pending && !closed && !signal.aborted) {
          const next = pending
          pending = undefined
          if (!(await send(next))) {
            if (!signal.aborted && !closed) failConnection()
            return
          }
        }
      })
      .catch(() => {
        // 通知校验或交付失败时丢弃本代。客户端将从原接纳重新建立观察。
        if (!signal.aborted && !closed) failConnection()
      })
      .finally(() => {
        delivery = undefined
        flush()
      })
  }

  return {
    changed(hint: T) {
      if (closed || signal.aborted) return
      pending = hint
      flush()
    },
    arm() {
      armed = true
      flush()
    },
    async close() {
      closed = true
      pending = undefined
      await delivery
    },
  }
}
