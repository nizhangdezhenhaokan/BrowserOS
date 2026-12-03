/** 单个 Host worker。每次轮询独立，关闭只等待原工作退出。 */
export function createJobDispatcher(
  cycle: () => Promise<void>,
  intervalMs: number,
  onError: (cause: unknown) => void,
) {
  let running = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let work: Promise<void> | undefined

  function schedule(delay: number) {
    if (!running || work) return
    clearTimeout(timer)
    timer = setTimeout(() => {
      timer = undefined
      work = Promise.resolve()
        .then(cycle)
        .catch((cause) => {
          try {
            onError(cause)
          } catch {
            // 诊断回调不改变原 Job 事实。
          }
        })
        .finally(() => {
          work = undefined
          schedule(intervalMs)
        })
    }, delay)
  }

  return {
    start() {
      running = true
      schedule(0)
    },
    wake: () => schedule(0),
    stop() {
      running = false
      clearTimeout(timer)
    },
    async wait() {
      await work
    },
  }
}
