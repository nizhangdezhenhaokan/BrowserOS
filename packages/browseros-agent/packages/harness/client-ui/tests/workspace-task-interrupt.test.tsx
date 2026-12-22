import { expect, mock, test } from 'bun:test'
import { act, StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import {
  createWorkspaceTaskInterrupt,
  WorkspaceTaskInterruptPanel,
} from '../src/workspace-progress'
import { setupReactRoot } from './react-root'

let root: Root
let panel: HTMLElement
setupReactRoot((next, container) => {
  root = next
  panel = container
})
const target = { key: 'task-1', turnId: '<em>原读取</em>' }
function button(name: string) {
  const el = Array.from(panel.querySelectorAll('button')).find(
    (item) => item.textContent === name,
  )
  if (!el) throw new Error(`缺少按钮 ${name}`)
  return el
}
async function setup() {
  const controls = createWorkspaceTaskInterrupt()
  const { source } = controls
  const page = new AbortController()
  const stop = mock(
    async (): Promise<'unconfirmed' | 'unregistered' | 'denied'> =>
      'unconfirmed',
  )
  const action = { ...target, stop, checkedAttemptId: undefined }
  const check = mock(async () => {})
  const pending = { ...target, check, attemptId: 'first', hidden: false }
  await act(async () =>
    root.render(
      <StrictMode>
        <input defaultValue="草稿" />
        <button type="button">发送</button>
        <button type="button">停止</button>
        <WorkspaceTaskInterruptPanel interrupt={source} />
      </StrictMode>,
    ),
  )
  return { controls, source, page, stop, action, check, pending }
}

test('独立停止按钮保留草稿、鼠标焦点与聊天控制，连续点击只发送一次', async () => {
  const { controls, source, page, stop, action } = await setup()
  const response = Promise.withResolvers<'unconfirmed'>()
  stop.mockReturnValueOnce(response.promise)
  expect(panel.querySelector('section')).toBeNull()
  await act(async () => controls.present(action, page.signal))
  const cancel = button('取消本次读取')
  expect(cancel.querySelector('svg rect')).toBeTruthy()
  const event = new window.Event('mousedown', {
    bubbles: true,
    cancelable: true,
  })
  cancel.dispatchEvent(event)
  expect(event.defaultPrevented).toBe(true)
  await act(async () => {
    cancel.click()
    cancel.click()
    source.interrupt(action)
  })
  expect(cancel.disabled).toBe(true)
  expect(stop).toHaveBeenCalledTimes(1)
  expect(button('发送').disabled).toBe(false)
  expect(button('停止').disabled).toBe(false)
  expect(panel.querySelector('input')?.value).toBe('草稿')
  await act(async () => response.resolve('unconfirmed'))
  expect(panel.textContent).toContain('取消结果未确认')
  expect(panel.textContent).not.toContain('已取消')
  expect(panel.querySelector('em')).toBeNull()
  expect(panel.textContent).toContain(target.turnId)
  await act(async () => page.abort())
  expect(panel.querySelector('section')).toBeNull()
})

test('多个旧尝试各自描述原任务，当前停止键优先显示，核对不借用其他记录', async () => {
  const { controls, page, action, pending, check, stop } = await setup()
  const first = {
    ...pending,
    key: 'b',
    attemptId: 'prior',
    turnId: 'old-turn-b',
  }
  const second = {
    ...pending,
    key: 'c',
    attemptId: 'other',
    turnId: 'old-turn-c',
    check: mock(async () => {}),
  }
  await act(async () => {
    controls.restore([first, second])
    controls.present(action, page.signal)
  })
  const buttons = Array.from(
    panel.querySelectorAll<HTMLButtonElement>('section button'),
  )
  expect(buttons.map((b) => b.textContent)).toEqual([
    '取消本次读取',
    '核对原任务状态',
    '核对原任务状态',
  ])
  for (const [i, item] of [action, first, second].entries()) {
    const id = buttons[i]?.getAttribute('aria-describedby')
    expect(id && document.getElementById(id)?.textContent).toContain(
      item.turnId,
    )
  }
  await act(async () => buttons[2]?.click())
  expect(second.check).toHaveBeenCalledTimes(1)
  expect(check).not.toHaveBeenCalled()
  expect(stop).not.toHaveBeenCalled()
})

test('控制面板异常只降级当前区域，聊天输入及发送不受影响', async () => {
  const { source } = await setup()
  const broken = {
    ...source,
    getSnapshot() {
      throw new Error('无法显示控制区')
    },
  }
  await act(async () =>
    root.render(
      <>
        <WorkspaceTaskInterruptPanel interrupt={broken} />
        <input defaultValue="原草稿" />
        <button type="button">继续发送</button>
      </>,
    ),
  )
  expect(panel.querySelector('[role="alert"]')?.textContent).toContain(
    '原设置页',
  )
  expect(panel.querySelector('input')?.value).toBe('原草稿')
  expect(button('继续发送').disabled).toBe(false)
})

test('只有核对过的原尝试可再次取消，另一页替换和清理立即封闭旧操作', async () => {
  const { controls, source, page, action, pending, stop, check } = await setup()
  await act(async () => {
    controls.present(action, page.signal)
    controls.restore([pending])
  })
  expect(panel.textContent).not.toContain('取消本次读取')
  const response = Promise.withResolvers<void>()
  check.mockReturnValueOnce(response.promise)
  await act(async () => {
    button('核对原任务状态').click()
    button('核对原任务状态').click()
    source.interrupt(action)
  })
  expect(check).toHaveBeenCalledTimes(1)
  expect(button('核对原任务状态').disabled).toBe(true)
  const retry = { ...action, checkedAttemptId: pending.attemptId }
  await act(async () => {
    controls.present(retry, page.signal)
    response.resolve()
  })
  expect(button('再次取消本次读取').disabled).toBe(false)
  expect(stop).not.toHaveBeenCalled()
  await act(async () => {
    controls.restore([{ ...pending, attemptId: 'next' }])
    source.verify(pending)
    source.interrupt(retry)
  })
  expect(check).toHaveBeenCalledTimes(1)
  expect(panel.textContent).not.toContain('再次取消')
  await act(async () => {
    controls.restore([])
    source.interrupt(retry)
  })
  expect(stop).not.toHaveBeenCalled()
  expect(panel.querySelector('section')).toBeNull()
})

test('只列出可见记录，选中任务隐藏的记录仍防重，复位后旧核对不能干扰新控制', async () => {
  const { controls, source, page, action, pending, check } = await setup()
  const other = {
    key: 'second',
    turnId: 'second',
    stop: mock(async () => 'accepted' as const),
    checkedAttemptId: undefined,
  }
  const hidden = { ...pending, hidden: true }
  await act(async () => controls.restore([hidden]))
  expect(panel.querySelector('section')).toBeNull()
  await act(async () => controls.present(action, page.signal))
  const slow = Promise.withResolvers<void>()
  check.mockReturnValueOnce(slow.promise)
  await act(async () => button('核对原任务状态').click())
  await act(async () => {
    controls.reset()
    controls.present(other, new AbortController().signal)
    source.verify(hidden)
    slow.resolve()
    page.abort()
  })
  expect(check).toHaveBeenCalledTimes(1)
  expect(source.getSnapshot().action).toBe(other)
  expect(button('取消本次读取').disabled).toBe(false)
  expect(panel.textContent).not.toContain(target.turnId)
})

test.each(['unregistered', 'denied'] as const)(
  '区分登记失败和 Host 拒绝 %s',
  async (outcome) => {
    const { controls, action, page, stop } = await setup()
    stop.mockResolvedValueOnce(outcome)
    await act(async () => controls.present(action, page.signal))
    await act(async () => button('取消本次读取').click())
    expect(panel.textContent).toContain(
      outcome === 'unregistered' ? '未发送' : '被拒绝',
    )
    expect(panel.textContent).not.toContain('已取消')
    expect(panel.textContent).not.toContain('核对原任务状态')
  },
)
