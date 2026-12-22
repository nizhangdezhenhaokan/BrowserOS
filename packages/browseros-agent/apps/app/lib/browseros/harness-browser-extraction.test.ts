import { expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import { JsonRpcResponseError } from '@browseros/harness-client/client'
import { JSON_RPC_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import type { ExtractionState } from './harness-browser-extraction'
import type { watchThreadConnection } from './harness-thread-watch-connection'

type Observer = Extract<
  Parameters<typeof watchThreadConnection>[2],
  { subscribe: unknown }
>
let current: Observer
let nextRead: () => Promise<unknown>
const scope = { profileId: 'profile', subjectId: 'operator', hostEpoch: 'host' }
const request = mock(async (method: string, params: unknown) => {
  expect(method).toBe('plugins/settings/read')
  expect(params).toEqual({ browserTools: true })
  return nextRead()
})
mock.module('./harness-thread-watch-connection', () => ({
  async watchThreadConnection(
    _scope: unknown,
    signal: AbortSignal,
    observer: Observer,
  ) {
    current = observer
    observer.ready(
      { request } as unknown as Parameters<Observer['ready']>[0],
      true,
      signal,
      scope,
    )
  },
}))
const { watchBrowserExtraction } = await import('./harness-browser-extraction')
const selection = {
  purpose: 'page_outline',
  pluginId: 'browseros.page-outline',
  version: '1',
  schemaVersion: 1,
  generation: crypto.randomUUID(),
  configRevision: 'c'.repeat(64),
} as const
const catalog = {
  pluginApiVersion: 1,
  observable: true,
  configRevision: selection.configRevision,
  revision: 4,
  catalogRevision: 2,
  extraction: selection,
  entries: [
    {
      pluginId: selection.pluginId,
      version: '1',
      displayName: '提取页面提纲',
      side: 'host',
      phase: 'active',
      enabled: true,
      canChange: false,
      generation: crypto.randomUUID(),
    },
  ],
}
function mount(read: typeof nextRead) {
  const view = new AbortController()
  request.mockClear()
  nextRead = read
  const states: ExtractionState[] = []
  watchBrowserExtraction(view.signal, (value) => states.push(value))
  const last = () => states.at(-1)
  function offered() {
    const result = last()
    assert(result && typeof result === 'object')
    return result
  }
  return {
    last,
    offered,
    states,
    [Symbol.dispose]() {
      view.abort()
    },
  }
}
test('旧端点、只读配置或伪造用途均不创建或提交任务', async () => {
  for (const [value, expected] of [
    [
      new JsonRpcResponseError({
        code: JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND,
        message: 'old',
      }),
      'absent',
    ],
    [{ ...catalog, extraction: undefined, entries: [] }, 'absent'],
    [
      { ...catalog, extraction: { ...selection, pluginId: 'injected' } },
      'unavailable',
    ],
  ] as const) {
    using page = mount(async () => {
      if (value instanceof Error) throw value
      return JSON.parse(JSON.stringify(value))
    })
    await Bun.sleep(0)
    expect(page.last()).toBe(expected)
    expect(request).toHaveBeenCalledTimes(1)
  }
})
test('变更先撤下旧动作，读中提示合并后只发布最新目录，拒绝修订回退', async () => {
  using page = mount(async () => catalog)
  await Bun.sleep(0)
  const old = page.offered()
  const delayed = Promise.withResolvers<unknown>()
  nextRead = () => delayed.promise
  current.changed()
  current.changed()
  current.changed()
  expect(old.current.aborted).toBe(true)
  await expect(old.prepare(new AbortController().signal)).rejects.toThrow()
  expect(request).toHaveBeenCalledTimes(2)
  const next = { ...selection, generation: crypto.randomUUID() }
  nextRead = async () => ({
    ...catalog,
    extraction: next,
    revision: 6,
    catalogRevision: 4,
  })
  delayed.resolve(catalog)
  await Bun.sleep(0)
  expect(request).toHaveBeenCalledTimes(3)
  const latest = page.offered()
  expect(latest.selection).toEqual(next)
  expect(page.states.filter((v) => typeof v === 'object')).toHaveLength(2)
  nextRead = async () => catalog
  current.changed()
  await Bun.sleep(0)
  expect(latest.current.aborted).toBe(true)
  expect(page.last()).toBe('unavailable')
})
test('提示缺失时手势提交前复核原实例，拒绝换绑且仅发布新的选择', async () => {
  using page = mount(async () => catalog)
  await Bun.sleep(0)
  const old = page.offered()
  const next = { ...selection, generation: crypto.randomUUID() }
  nextRead = async () => ({
    ...catalog,
    extraction: next,
    revision: 6,
    catalogRevision: 4,
  })
  await expect(old.prepare(new AbortController().signal)).rejects.toThrow(
    '原提取插件已失效',
  )
  expect(old.current.aborted).toBe(true)
  expect(page.offered().selection).toEqual(next)
  expect(request).toHaveBeenCalledTimes(2)
})
test('卸载期间的读取不会向下一视图交付', async () => {
  const wait = Promise.withResolvers<unknown>()
  const page = mount(() => wait.promise)
  page[Symbol.dispose]()
  wait.resolve(catalog)
  await Bun.sleep(0)
  expect(page.states).toEqual(['loading'])
})
