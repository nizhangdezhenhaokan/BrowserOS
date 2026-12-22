import { beforeEach, describe, expect, it, mock } from 'bun:test'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { setupReactRoot } from '../../../../packages/harness/client-ui/tests/react-root'

let dismissed = false
const read = mock(async () => dismissed)
const save = mock(async (value: boolean) => {
  dismissed = value
})
mock.module('@/lib/cloud-sync/cloud-sync-storage', () => ({
  cloudSyncNoticeDismissedStorage: { getValue: read, setValue: save },
}))

const { CloudSyncRetiredNotice } = await import('./CloudSyncRetiredNotice')

let root: Root
let container: HTMLElement
setupReactRoot((renderRoot, element) => {
  root = renderRoot
  container = element
})

beforeEach(() => {
  dismissed = false
  read.mockClear()
  save.mockClear()
})

async function render() {
  await act(async () => root.render(<CloudSyncRetiredNotice />))
}

describe('CloudSyncRetiredNotice', () => {
  it('读取关闭状态前不闪现提示', async () => {
    expect(renderToStaticMarkup(<CloudSyncRetiredNotice />)).toBe('')
    const pending = Promise.withResolvers<boolean>()
    read.mockReturnValueOnce(pending.promise)
    await render()
    expect(container.childElementCount).toBe(0)
    await act(async () => pending.resolve(false))
    expect(container.textContent).toContain('您的数据现仅保存在此设备上')
  })

  it('说明云端同步已经关闭、哪些本机数据仍可用以及历史记录的去向', async () => {
    await render()
    const text = container.textContent
    expect(text).toContain('云端同步已关闭')
    expect(text).not.toMatch(/即将关闭|将停止/)
    expect(text).toContain(
      '模型提供商、智能体和定时任务均保存在本机，仍可正常使用',
    )
    expect(text).toContain('之前保存到云端的对话暂时仍会显示在历史记录中')
  })

  it('关闭时写入一次，再次挂载仍保持隐藏', async () => {
    await render()
    const close = container.querySelector<HTMLButtonElement>(
      'button[aria-label="关闭提示"]',
    )
    expect(close).not.toBeNull()
    await act(async () => close?.click())
    expect(container.childElementCount).toBe(0)
    expect(save.mock.calls).toEqual([[true]])
    await act(async () => root.render(null))
    await render()
    expect(read).toHaveBeenCalledTimes(2)
    expect(container.childElementCount).toBe(0)
    expect(save).toHaveBeenCalledTimes(1)
  })
})
