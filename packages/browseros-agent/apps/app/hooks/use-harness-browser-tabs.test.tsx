import { expect, mock, test } from 'bun:test'
import {
  canListHarnessBrowserTabs,
  watchHarnessBrowserTabs,
} from './use-harness-browser-tabs'

test('共享上下文只允许明确的非隐身窗口，窗口查询失败不读取网页列表', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'chrome')
  const query = mock(() => [])
  const getCurrent = mock(
    async (): Promise<{ incognito?: boolean }> => ({ incognito: false }),
  )
  const extension = { inIncognitoContext: false }
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: {
      extension,
      tabs: { query },
      windows: { getCurrent },
      browserOS: {
        grantHarnessBrowserSnapshot: mock(),
        getHarnessConnection: mock(),
      },
    },
  })
  try {
    expect(await canListHarnessBrowserTabs()).toBe(true)
    getCurrent.mockResolvedValueOnce({ incognito: true })
    expect(await canListHarnessBrowserTabs()).toBe(false)
    getCurrent.mockResolvedValueOnce({})
    expect(await canListHarnessBrowserTabs()).toBe(false)
    getCurrent.mockRejectedValueOnce(new Error('窗口已关闭'))
    expect(await canListHarnessBrowserTabs()).toBe(false)
    extension.inIncognitoContext = true
    expect(await canListHarnessBrowserTabs()).toBe(false)
    expect(getCurrent).toHaveBeenCalledTimes(4)
    expect(query).not.toHaveBeenCalled()
  } finally {
    if (original) Object.defineProperty(globalThis, 'chrome', original)
    else Reflect.deleteProperty(globalThis, 'chrome')
  }
})

const page = {
  id: 9,
  title: '九',
  url: 'https://example.test/9',
  status: 'complete',
}
const other = { id: 10, title: '', url: 'http://example.test/10' }
function event<Args extends unknown[]>() {
  const listeners = new Set<(...args: Args) => void>()
  return {
    addListener(fn: (...args: Args) => void) {
      listeners.add(fn)
    },
    removeListener(fn: (...args: Args) => void) {
      listeners.delete(fn)
    },
    fire(...args: Args) {
      for (const cb of listeners) cb(...args)
    },
    count: () => listeners.size,
  }
}
async function setup() {
  const query = mock(
    async (_options: unknown): Promise<unknown[]> => [
      page,
      other,
      { ...page, id: 11, incognito: true },
      { ...page, id: 12, status: 'loading' },
      { ...page, id: 13, pendingUrl: 'https://example.test/' },
      { ...page, id: 14, url: 'chrome://settings' },
      { ...page, id: -1 },
      { ...page, id: undefined },
      { ...page, id: 15, url: 'file:///path' },
      { ...page, id: 16, discarded: true },
      { ...page, id: 17, status: 'unloaded' },
    ],
  )
  const onRemoved = event<[number]>()
  const onUpdated = event<[number, chrome.tabs.OnUpdatedInfo]>()
  const onReplaced = event<[number, number]>()
  const api = { query, onRemoved, onUpdated, onReplaced }
  const publish = mock(
    (_list: Parameters<Parameters<typeof watchHarnessBrowserTabs>[1]>[0]) => {},
  )
  const watcher = watchHarnessBrowserTabs(
    api as unknown as typeof chrome.tabs,
    publish,
  )
  await Promise.resolve()
  return {
    ...api,
    ...watcher,
    publish,
    latest: () => publish.mock.calls.at(-1)?.[0],
  }
}

test('只列出普通窗口已加载的网页，未选择时不回退到任何 Tab', async () => {
  const picker = await setup()
  expect(picker.query.mock.calls).toEqual([[{ windowType: 'normal' }]])
  expect(picker.latest()?.choices).toEqual([
    { id: 9, title: page.title, url: page.url },
    { ...other, title: other.url },
  ])
  for (const invalid of ['', '-1', '11', '09', '13']) {
    picker.select(invalid)
    expect(picker.selectedTab()).toBeUndefined()
  }
  picker.select('9')
  const selected = picker.selectedTab()
  expect(selected?.id).toBe(9)
  picker.onUpdated.fire(10, { status: 'loading' })
  picker.onUpdated.fire(9, { title: '九号' })
  await Promise.resolve()
  expect(picker.selectedTab()).toBe(selected)
  picker.unwatch()
})

test.each([
  'loading',
  'navigation',
  'replaced',
  'removed',
  'unloaded',
  'discarded',
])('%s 同步失效，重新列出相同 URL 不能恢复选择', async (mode) => {
  const picker = await setup()
  picker.select('9')
  if (mode === 'removed') picker.onRemoved.fire(9)
  else if (mode === 'unloaded') picker.onUpdated.fire(9, { status: 'unloaded' })
  else if (mode === 'discarded') picker.onUpdated.fire(9, { discarded: true })
  else if (mode === 'replaced') picker.onReplaced.fire(33, 9)
  else
    picker.onUpdated.fire(
      9,
      mode === 'loading' ? { status: 'loading' } : { url: page.url },
    )
  expect(picker.selectedTab()).toBeUndefined()
  expect(picker.latest()?.choices?.map((x) => x.id)).toEqual([10])
  await Promise.resolve()
  expect(picker.latest()?.choices?.[0]?.id).toBe(9)
  expect(picker.selectedTab()).toBeUndefined()
  picker.unwatch()
})

test('过期的查询不能覆盖最新页，查询失败时清空选择并可手动重查', async () => {
  const picker = await setup()
  picker.select('9')
  const slow = Promise.withResolvers<unknown[]>()
  picker.query.mockReturnValueOnce(slow.promise)
  const pending = picker.refresh()
  picker.query.mockResolvedValueOnce([{ ...page, url: other.url }])
  await picker.refresh()
  expect(picker.selectedTab()).toBeUndefined()
  slow.resolve([page])
  await pending
  expect(picker.latest()?.choices?.[0]?.url).toBe(other.url)
  picker.select('9')
  picker.query.mockRejectedValueOnce(new Error('unavailable'))
  await picker.refresh()
  expect(picker.latest()).toEqual({ choices: [], listFailed: true })
  expect(picker.selectedTab()).toBeUndefined()
  await picker.refresh()
  expect(picker.latest()?.listFailed).toBe(false)
  picker.unwatch()
})

test('关闭释放全部监听、选择和在途查询，旧操作不再发布', async () => {
  const picker = await setup()
  const counts = () => [
    picker.onRemoved.count(),
    picker.onUpdated.count(),
    picker.onReplaced.count(),
  ]
  expect(counts()).toEqual([1, 1, 1])
  picker.select('9')
  const count = picker.publish.mock.calls.length
  const pending = picker.refresh()
  picker.unwatch()
  picker.onRemoved.fire(9)
  picker.select('10')
  await pending
  await picker.refresh()
  expect(picker.selectedTab()).toBeUndefined()
  expect(picker.publish).toHaveBeenCalledTimes(count)
  expect(picker.query).toHaveBeenCalledTimes(2)
  expect(counts()).toEqual([0, 0, 0])
})
