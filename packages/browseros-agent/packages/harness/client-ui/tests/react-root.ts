import { afterEach, beforeEach } from 'bun:test'
import { parseHTML } from 'linkedom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'

/** 每个 DOM 用例独占一个根。卸载后恢复 Bun 进程的原有全局对象。 */
export function setupReactRoot(
  setup: (root: Root, container: HTMLElement, caught: unknown[]) => void,
) {
  let root: Root
  const previous = new Map<string, PropertyDescriptor | undefined>()
  beforeEach(() => {
    const { window } = parseHTML('<html><body><main></main></body></html>')
    for (const [key, value] of Object.entries({
      window,
      document: window.document,
      IS_REACT_ACT_ENVIRONMENT: true,
    })) {
      previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
      Object.defineProperty(globalThis, key, { configurable: true, value })
    }
    const container = window.document.querySelector('main') as HTMLElement
    const caught: unknown[] = []
    root = createRoot(container, {
      onCaughtError: (error) => caught.push(error),
    })
    setup(root, container, caught)
  })
  afterEach(async () => {
    try {
      await act(() => root.unmount())
    } finally {
      for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor)
        else Reflect.deleteProperty(globalThis, key)
      }
      previous.clear()
    }
  })
}
