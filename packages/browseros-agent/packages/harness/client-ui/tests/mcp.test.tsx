import { expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import type {
  McpListResult,
  McpServerView,
} from '@browseros/harness-protocol/app/mcp'
import { act, StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import { createMcpPanel, McpPanel, type McpReader } from '../src/services'
import { setupReactRoot } from './react-root'

let root: Root
let main: HTMLElement
setupReactRoot((r, container) => {
  root = r
  main = container
})
const row: McpServerView = {
  serverId: 'notes',
  name: '受信服务',
  serverRevision: '1',
  batch: crypto.randomUUID(),
  canDiscover: true,
  state: 'configured',
  published: null,
}
const known: McpServerView = {
  ...row,
  state: 'published',
  batch: crypto.randomUUID(),
  published: {
    catalogRevision: crypto.randomUUID(),
    tools: ['mcp__notes__read'],
  },
}
const none = { servers: [] }

test('目录提示使旧视图立即失效，合并并发读，切换来源后丢弃旧响应', async () => {
  const source = createMcpPanel()
  const late = Promise.withResolvers<McpListResult>()
  const list = mock(async () => late.promise)
  const reader = {
    list,
    discover: async () => {
      throw new Error('未授权')
    },
  }
  const old = source.connect(reader)
  for (let i = 0; i < 10; i++) void source.connect(reader)
  expect(list).toHaveBeenCalledTimes(1)
  await source.connect({ ...reader, list: async () => none })
  late.resolve({ servers: [known] })
  await old
  expect(source.getSnapshot().servers).toEqual([])
  expect(list).toHaveBeenCalledTimes(1)
})
test('发现接纳与发布分开，竞争和未知回执不重发，旧行不能发起新批次', async () => {
  const source = createMcpPanel()
  const pending = Promise.withResolvers<never>()
  const discover = mock(() => pending.promise)
  let current = row
  const reader: McpReader = {
    list: async () => ({ servers: [current] }),
    discover,
  }
  await source.connect(reader)
  const first = source.discover(row)
  await source.discover(row)
  expect(discover).toHaveBeenCalledTimes(1)
  current = known
  await source.connect(reader)
  pending.reject(new Error('receipt lost'))
  await first
  await source.discover(row)
  expect(source.getSnapshot().uncertain).toBe(true)
  expect(source.getSnapshot().servers).toEqual([known])
  await source.connect(undefined)
  await source.connect(reader)
  expect(discover).toHaveBeenCalledTimes(1)
})
test('真实组件只提供明确发现，候选失败仍显示有效旧版，撤销无残留', async () => {
  const source = createMcpPanel()
  let current = row
  const discover = mock(
    async (params: Parameters<McpReader['discover']>[0]) => {
      current = { ...known, state: 'failed' }
      return { ...params, batch: known.batch }
    },
  )
  const reader = {
    list: async () => ({
      servers: [current, { ...row, serverId: 'denied', canDiscover: false }],
    }),
    discover,
  }
  await act(async () =>
    root.render(
      <StrictMode>
        <McpPanel source={source} />
      </StrictMode>,
    ),
  )
  await act(async () => {
    await source.connect(reader)
  })
  const click = main.querySelector<HTMLButtonElement>('[data-mcp=notes] button')
  assert(click)
  expect(main.querySelector('[data-mcp=denied] button')).toBeNull()
  expect(discover).not.toHaveBeenCalled()
  await act(async () => click.click())
  expect(main.textContent).toContain('仍显示有效的原版本')
  expect(main.textContent).toContain('mcp__notes__read')
  current = { ...row, state: 'invalidated' }
  await act(async () => {
    await source.connect(reader)
  })
  expect(main.textContent).not.toContain('mcp__notes__read')
  expect(main.textContent).toContain('失效')
  await act(async () => {
    await source.connect(undefined)
  })
  expect(main.textContent).toBe('')
  expect(discover).toHaveBeenCalledTimes(1)
})
