import { expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import { act, StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import {
  createSkillPanel,
  ServiceCatalogPanel,
  type ServiceWatch,
  type SkillReader,
} from '../src/services'
import { setupReactRoot } from './react-root'

let root: Root
let main: HTMLElement
setupReactRoot((r, container) => {
  root = r
  main = container
})
const row = {
  skillId: 'demo',
  name: '示例',
  description: '一项技能',
  revision: '1'.repeat(64),
  digest: '2'.repeat(64),
  modelDisabled: true,
  readable: true,
}
const directory = {
  catalogRevision: 3,
  items: [row, { ...row, skillId: 'only', readable: false }],
}
const text = {
  catalogRevision: 3,
  ...row,
  body: '<b>仅纯文本</b>',
  truncated: true,
}
test('技能目录代次、行身份、单飞和未授权行独立复核', async () => {
  const panel = createSkillPanel()
  const read = Promise.withResolvers<typeof text>()
  const list = Promise.withResolvers<typeof directory>()
  const load = mock(() => read.promise)
  const source = { list: () => list.promise, read: load }
  const first = panel.connect(source)
  await panel.connect({ ...source, list: async () => directory })
  list.resolve({ ...directory, catalogRevision: 2 })
  await first
  expect(panel.getSnapshot().directory).toBe(directory)
  await panel.load({ ...row })
  await panel.load(directory.items[1] as typeof row)
  expect(load).not.toHaveBeenCalled()
  const a = panel.load(row)
  await panel.load(row)
  expect(load).toHaveBeenCalledTimes(1)
  await panel.connect(undefined)
  read.resolve(text)
  await a
  expect(panel.getSnapshot().preview).toBeNull()
  expect(panel.getSnapshot().directory).toBeNull()
})

test('展开、加载、失效、断线、隐藏和反复重挂均不重放加载，正文不解析 HTML', async () => {
  let handlers!: Parameters<ServiceWatch>[1]
  let live = 0
  const list = mock(async () => directory)
  const read = mock(async () => text)
  const skills: SkillReader = { list, read }
  const watch: ServiceWatch = async (signal, events) => {
    live++
    signal.addEventListener('abort', () => {
      live--
    })
    handlers = events
    events.ready({ skills })
  }
  const click = async (sel: string) => {
    const node = main.querySelector<HTMLElement>(sel)
    assert(node)
    await act(async () => node.click())
  }
  const toggle = '.native-services > :first-child'
  const open = '[data-skill=demo] button'
  await act(async () =>
    root.render(
      <StrictMode>
        <ServiceCatalogPanel watch={watch} />
      </StrictMode>,
    ),
  )
  expect(live).toBe(0)
  await click(toggle)
  expect(live).toBe(1)
  expect(main.querySelector('[data-skill=only] button')).toBeNull()
  expect(main.textContent).toContain('禁止模型调用')
  await click(open)
  expect(main.textContent).toContain(text.body)
  expect(main.querySelector('.native-skill-text b')).toBeNull()
  expect(main.textContent).toContain('仅显示部分内容')
  await act(async () => handlers.changed())
  expect(main.textContent).not.toContain(text.body)
  await click(open)
  await act(async () => handlers.reconnecting())
  expect(main.textContent).not.toContain(text.body)
  await act(async () => handlers.ready({ skills }))
  expect(read).toHaveBeenCalledTimes(2)
  await act(async () => {
    window.dispatchEvent(new window.Event('pagehide'))
  })
  expect(live).toBe(0)
  expect(main.textContent).not.toContain('一项技能')
  await act(async () => {
    window.dispatchEvent(new window.Event('pageshow'))
  })
  expect(live).toBe(1)
  await act(async () => handlers.offline('已失效'))
  expect(main.textContent).toContain('已失效')
  for (let i = 0; i < 3; i++) {
    const old = handlers
    await click(toggle)
    expect(live).toBe(0)
    await click(toggle)
    await act(async () => old.offline('旧身份'))
    expect(main.textContent).not.toContain('旧身份')
    expect(main.textContent).toContain('一项技能')
    expect(live).toBe(1)
  }
  expect(read).toHaveBeenCalledTimes(2)
  await act(async () => root.render(null))
  expect(live).toBe(0)
})

test('同一观察的多次变化只补查一次，过期页不发布，收起正文不抢占新名额', async () => {
  const panel = createSkillPanel()
  const first = Promise.withResolvers<typeof directory>()
  const next = Promise.withResolvers<typeof directory>()
  const body = Promise.withResolvers<typeof text>()
  const list = mock(() => first.promise)
    .mockImplementationOnce(() => first.promise)
    .mockImplementationOnce(() => next.promise)
  const source = { list, read: mock(() => body.promise) }
  const loading = panel.connect(source)
  for (let i = 0; i < 20; i++) void panel.connect(source)
  expect(list).toHaveBeenCalledTimes(1)
  first.resolve({ ...directory, catalogRevision: 2 })
  await first.promise
  expect(list).toHaveBeenCalledTimes(2)
  expect(panel.getSnapshot().directory).toBeNull()
  next.resolve(directory)
  await loading
  expect(panel.getSnapshot().directory).toEqual(directory)
  const reading = panel.load(row)
  panel.closePreview()
  expect(panel.getSnapshot().reading).toBe(true)
  await panel.load(row)
  expect(source.read).toHaveBeenCalledTimes(1)
  body.resolve(text)
  await reading
  expect(panel.getSnapshot().reading).toBe(false)
  expect(panel.getSnapshot().preview).toBeNull()
  await panel.connect(undefined)
})
