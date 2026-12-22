/** 只在提交回调之外核对持久快照。同一观察者的多次唤醒合并成下一次读取。 */
export function createCommitWake(
  signal: AbortSignal,
  inspect: () => Promise<void>,
  failed: () => void,
) {
  let pending: Promise<void> | undefined
  let dirty = false
  async function drain() {
    while (dirty && !signal.aborted) {
      dirty = false
      await inspect()
    }
  }
  function wake() {
    if (signal.aborted) return
    dirty = true
    if (pending) return
    pending = Promise.resolve()
      .then(drain)
      .catch(() => {
        if (!signal.aborted) failed()
      })
      .finally(() => {
        pending = undefined
        if (dirty) wake()
      })
  }
  return { wake, drained: () => pending }
}
