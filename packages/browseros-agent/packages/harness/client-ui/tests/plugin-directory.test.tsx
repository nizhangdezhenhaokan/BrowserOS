import { expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import { act, StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import {
  createPluginPanel,
  type PluginActions,
  type PluginInventory,
  PluginInventoryPanel,
  type PluginReader,
} from '../src/services'
import { setupReactRoot } from './react-root'

let root: Root
let main: HTMLElement
setupReactRoot((r, container) => {
  root = r
  main = container
})
const entry = {
  pluginId: 'browseros.page-outline',
  displayName: '网页提纲',
  version: '1',
  side: 'host',
  phase: 'disabled',
  enabled: false,
  generation: crypto.randomUUID(),
  canChange: true,
} as const
function inventory(): PluginInventory {
  return {
    settings: {
      configRevision: 'a'.repeat(64),
      pluginApiVersion: 1,
      catalogRevision: 0,
      revision: 0,
      observable: true,
      entries: [{ ...entry }],
    },
    plugins: [],
    observing: true,
  }
}
function fixture() {
  const source = createPluginPanel()
  const change = mock(async () => '回执已核对')
  const check = mock(async () => '核对中')
  const release = mock(() => {})
  let notify: Parameters<PluginActions['watch']>[0] | undefined
  const actions: PluginActions = {
    watch(receive) {
      notify = receive
      receive(null)
      return release
    },
    change,
    check,
    canDismiss: () => false,
  }
  const reader: PluginReader = { list: async () => inventory(), actions }
  return {
    reader,
    source,
    change,
    check,
    release,
    pending: (id: string | null) => notify?.(id),
  }
}
test('已安装插件只读筛选，确认框仅属于原配置，更新后不能通过旧行启停', async () => {
  const { reader, source, change, check, pending, release } = fixture()
  await source.connect(reader)
  await act(async () =>
    root.render(
      <StrictMode>
        <PluginInventoryPanel source={source} />
      </StrictMode>,
    ),
  )
  const input = main.querySelector('input')
  const item = source.getSnapshot().inventory?.settings.entries[0]
  assert(input && item)
  await act(async () => {
    input.value = '没有'
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  expect(main.textContent).toContain('没有符合条件')
  await act(async () => {
    input.value = 'OUTLINE'
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
  const toggle = main.querySelector<HTMLButtonElement>('article button')
  assert(toggle)
  await act(async () => toggle.click())
  expect(document.querySelector('[role=dialog]')?.textContent).toContain(
    '启用可信插件',
  )
  await act(async () => {
    await source.refresh()
    await source.toggle(item)
  })
  expect(document.querySelector('[role=dialog]') === null).toBe(true)
  expect(change).not.toHaveBeenCalled()
  await act(async () => {
    pending('original')
    await source.check('wrong')
  })
  expect(main.textContent).toContain('核对插件回执')
  expect(check).not.toHaveBeenCalled()
  await act(async () => {
    await source.check('original')
  })
  expect(check).toHaveBeenCalledTimes(1)
  await act(async () => {
    await source.connect(undefined)
    pending(null)
  })
  expect(release).toHaveBeenCalledTimes(1)
  expect(main.querySelector('article')).toBeNull()
})

test('目录合并并发变化，迟到的读取与确认不能覆盖新主体', async () => {
  const { reader, source, release, change } = fixture()
  const late = Promise.withResolvers<PluginInventory>()
  const list = mock(() => late.promise)
  const old = { ...reader, list }
  const loading = source.connect(old)
  for (let i = 0; i < 5; i++) void source.connect(old)
  expect(list).toHaveBeenCalledTimes(1)
  await source.connect(reader)
  const item = source.getSnapshot().inventory?.settings.entries[0]
  assert(item)
  await Promise.all([source.toggle(item), source.toggle(item)])
  expect(change).toHaveBeenCalledTimes(1)
  late.resolve({ ...inventory(), observing: false })
  await loading
  expect(source.getSnapshot().inventory?.observing).toBe(true)
  expect(release).toHaveBeenCalledTimes(1)
  await source.connect(undefined)
  expect(release).toHaveBeenCalledTimes(2)
})
