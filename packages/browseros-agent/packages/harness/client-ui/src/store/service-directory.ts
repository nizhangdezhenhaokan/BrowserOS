type Reader<T> = { list(signal: AbortSignal): Promise<T> }

/**
 * 同一连接的每种目录只占一项读取。文件替换或 MCP 发布可能连续提示多次，
 * 立即清空旧投影，等已发请求结算再合并核对。取消本页等待不会撤回已发的帧。
 */
export function createServiceDirectory<T, R extends Reader<T>>(events: {
  reset(): void
  loading(): void
  ready(value: T): void
  unavailable(): void
}) {
  let owner:
    | {
        reader: R
        controller: AbortController
        reading: boolean
        dirty: boolean
      }
    | undefined
  async function refresh() {
    const current = owner
    if (!current) return
    events.loading()
    if (current.reading) {
      current.dirty = true
      return
    }
    current.reading = true
    const { signal } = current.controller
    try {
      do {
        current.dirty = false
        try {
          const data = await current.reader.list(signal)
          if (!signal.aborted && !current.dirty) events.ready(data)
        } catch {
          if (!signal.aborted && !current.dirty) events.unavailable()
        }
      } while (current.dirty && !signal.aborted)
    } finally {
      current.reading = false
    }
  }
  function connect(reader: R | undefined) {
    if (!reader || reader !== owner?.reader) {
      owner?.controller.abort()
      owner = reader
        ? {
            reader,
            controller: new AbortController(),
            reading: false,
            dirty: false,
          }
        : undefined
      events.reset()
    }
    if (owner) return refresh()
  }
  return {
    refresh,
    connect,
    current: () =>
      owner && { reader: owner.reader, signal: owner.controller.signal },
  }
}
