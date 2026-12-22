import type { createBrowserOSHarnessClient } from './harness-connection'

type Client = ReturnType<typeof createBrowserOSHarnessClient>
let lent: Client | undefined
const observers = new Set<(active: boolean) => void>()
let foreground = 0

// 只协调当前扩展文档。交互、目录和历史优先使用唯一的面板连接。
export function foregroundConnection(signal: AbortSignal) {
  if (signal.aborted) return
  if (++foreground === 1) for (const listener of [...observers]) listener(true)
  signal.addEventListener(
    'abort',
    () => {
      if (!--foreground) for (const listener of [...observers]) listener(false)
    },
    { once: true },
  )
}
export function observeForeground(listener: (active: boolean) => void) {
  observers.add(listener)
  listener(foreground > 0)
  return () => {
    observers.delete(listener)
  }
}
export function lendPresentationReader(client: Client, signal: AbortSignal) {
  if (signal.aborted) return
  lent = client
  signal.addEventListener(
    'abort',
    () => {
      if (lent === client) lent = undefined
    },
    { once: true },
  )
}
export function presentationReader() {
  return lent
}
