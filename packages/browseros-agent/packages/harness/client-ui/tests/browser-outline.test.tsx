import { expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import { act, StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import {
  BrowserTurnProgress,
  createBrowserTurnProgress,
  type WatchOutline,
} from '../src/browser-progress'
import { BrowserOutlinePanel } from '../src/views/BrowserOutlinePanel'
import { setupReactRoot } from './react-root'

let root: Root
let main: HTMLElement
setupReactRoot((instance, container) => {
  root = instance
  main = container
})
async function click(text: string) {
  const button = Array.from(main.querySelectorAll('button')).find(
    (element) => element.textContent === text,
  )
  assert(button, text)
  await act(async () => button.click())
}
function observe() {
  let notify: Parameters<WatchOutline>[1] = () => {}
  const refresh = mock(() => {})
  let live = 0
  const watch: WatchOutline = (signal, receive) => {
    live++
    signal.addEventListener(
      'abort',
      () => {
        live--
      },
      { once: true },
    )
    notify = receive
    return { refresh }
  }
  return { watch, refresh, notify: () => notify, count: () => live }
}
const detail = {
  text: '提纲候选 · <img src=x onerror=alert(1)>',
  truncated: true,
}
test('进度入口沿用原用途，展开才查，断线、撤权和收起即时清除，迟到结果无效', async () => {
  const observed = observe()
  const progress = createBrowserTurnProgress((offer) => {
    offer({
      presentation: { outline: observed.watch },
      watch(_signal, update) {
        update({
          state: 'ready',
          mode: 'ended',
          detail: {
            status: 'completed',
            throughSeq: 17,
            approvalExpiresAt: null,
          },
        })
        return {
          refresh() {
            throw new Error('不得重做任务')
          },
        }
      },
    })
    return () => {}
  })
  await act(async () =>
    root.render(
      <StrictMode>
        <BrowserTurnProgress progress={progress} />
      </StrictMode>,
    ),
  )
  expect(progress.getSnapshot().presentation).toEqual({
    purpose: 'page_outline',
  })
  await click('查看上次页面提纲')
  const old = progress.getSnapshot().presentation?.outline
  assert(old)
  expect(main.textContent).not.toContain('查看摘要')
  expect(observed.count()).toBe(0)
  for (let i = 0; i < 3; i++) {
    await click('查看提纲')
    expect(observed.count()).toBe(1)
    const receive = observed.notify()
    await act(async () => receive({ state: 'ready', mode: 'watching', detail }))
    expect(main.querySelector('img')).toBeNull()
    expect(main.textContent).toContain(detail.text)
    expect(main.textContent).toContain('截断')
    await click('重新核对提纲')
    expect(observed.refresh).toHaveBeenCalledTimes(i + 1)
    await act(async () => receive({ state: 'reconnecting' }))
    expect(main.textContent).not.toContain(detail.text)
    await act(async () => receive({ state: 'ready', mode: 'watching', detail }))
    await act(async () => receive({ state: 'unavailable' }))
    expect(main.textContent).not.toContain(detail.text)
    expect(observed.count()).toBe(0)
    await click('隐藏提纲')
    await act(async () => receive({ state: 'ready', mode: 'watching', detail }))
    expect(main.textContent).not.toContain(detail.text)
  }
  await click('收起')
  expect(() => old(new AbortController().signal, () => {})).toThrow()
  expect(observed.count()).toBe(0)
  expect(main.textContent).toContain('查看上次页面提纲')
})
test('历史重挂只恢复展开意图，空候选、无结果和页面截断互相独立', async () => {
  const previous = observe(),
    next = observe()
  const mount = async (watch: WatchOutline) =>
    act(async () =>
      root.render(
        <StrictMode>
          <BrowserOutlinePanel watch={watch} expanded />
        </StrictMode>,
      ),
    )
  await mount(previous.watch)
  expect(previous.count()).toBe(1)
  const deliver = previous.notify()
  await act(async () => deliver({ state: 'ready', mode: 'watching', detail }))
  await mount(next.watch)
  expect(previous.count()).toBe(0)
  expect(next.count()).toBe(1)
  await act(async () => deliver({ state: 'ready', mode: 'watching', detail }))
  expect(main.textContent).not.toContain(detail.text)
  await act(async () =>
    next.notify()({ state: 'ready', mode: 'watching', detail: null }),
  )
  expect(main.textContent).toContain('未产生可核验的提纲')
  await act(async () =>
    next.notify()({
      state: 'ready',
      mode: 'watching',
      detail: { text: '', truncated: false },
    }),
  )
  expect(main.textContent).toContain('未找到标题或提纲候选')
  expect(main.textContent).not.toContain('截断')
  await act(async () => root.render(null))
  expect(next.count()).toBe(0)
})
