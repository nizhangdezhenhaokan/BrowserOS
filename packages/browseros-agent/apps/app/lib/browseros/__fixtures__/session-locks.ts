/** 同源会话锁。等待者可立即退出，已经进入的写入仍须完成后才能交接。 */
export function createTestSessionLocks(checkKey?: (key: string) => void) {
  const queues = new Map<string, Promise<unknown>>()
  return {
    request(
      key: string,
      first: LockOptions | (() => Promise<unknown>),
      run?: (lock: object) => Promise<unknown>,
    ) {
      checkKey?.(key)
      const prior = queues.get(key) ?? Promise.resolve()
      const signal = typeof first === 'function' ? undefined : first.signal
      const pending = prior.then(() => {
        signal?.throwIfAborted()
        if (typeof first === 'function') return first()
        if (!run) throw new Error('缺少会话锁回调')
        return run({ name: key })
      })
      queues.set(
        key,
        pending.catch(() => undefined),
      )
      if (!signal) return pending
      return new Promise((resolve, reject) => {
        const abort = () => reject(signal.reason)
        if (signal.aborted) abort()
        else signal.addEventListener('abort', abort, { once: true })
        void prior.then(() => signal.removeEventListener('abort', abort))
        void pending.then(resolve, reject)
      })
    },
  }
}
