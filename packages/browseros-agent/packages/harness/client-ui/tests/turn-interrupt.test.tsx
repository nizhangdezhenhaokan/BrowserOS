import { expect, mock, test } from 'bun:test'
import { act, StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import {
  BrowserTurnProgress,
  createBrowserTurnProgress,
  createTurnInterrupt,
  type ReadBrowserTurn,
  TurnInterruptPanel,
} from '../src/browser-progress'
import { WorkspaceTaskInterruptPanel } from '../src/workspace-progress'
import { setupReactRoot } from './react-root'

let root: Root
let panel: HTMLElement
setupReactRoot((active, container) => {
  root = active
  panel = container
})

function button(label: string) {
  const current = Array.from(panel.querySelectorAll('button')).find(
    (item) => item.textContent === label,
  )
  if (!current) throw new Error(`缺少按钮 ${label}`)
  return current
}
const target = { key: 'browser', turnId: '<em>原摘要</em>' }

test('两个 Shell 的停止控件独立，鼠标不抢焦点，重挂只恢复原任务核对', async () => {
  const browser = createTurnInterrupt()
  const workspace = createTurnInterrupt()
  const page = new AbortController()
  const response = Promise.withResolvers<'unconfirmed'>()
  const stop = mock(() => response.promise)
  const other = mock(async () => 'accepted' as const)
  const check = mock(async () => {})
  const pending = { ...target, attemptId: 'selected', hidden: false, check }
  const render = (index: number) =>
    root.render(
      <StrictMode>
        <input defaultValue="原草稿" />
        <button type="button">发送</button>
        <TurnInterruptPanel
          key={index}
          kind="browser"
          interrupt={browser.source}
        />
        <WorkspaceTaskInterruptPanel interrupt={workspace.source} />
      </StrictMode>,
    )
  await act(async () => {
    browser.present(
      { ...target, checkedAttemptId: undefined, stop },
      page.signal,
    )
    workspace.present(
      {
        key: 'workspace',
        turnId: '原读取',
        checkedAttemptId: undefined,
        stop: other,
      },
      page.signal,
    )
    render(0)
  })
  const cancel = button('取消本次摘要')
  expect(cancel.querySelector('svg rect')).toBeTruthy()
  expect(cancel.closest('section')?.getAttribute('aria-label')).toBe(
    '网页摘要控制',
  )
  expect(panel.querySelector('em')).toBeNull()
  expect(panel.querySelector('.browser-turn-interrupt')?.textContent).toContain(
    target.turnId,
  )
  const down = new window.Event('mousedown', {
    bubbles: true,
    cancelable: true,
  })
  cancel.dispatchEvent(down)
  expect(down.defaultPrevented).toBe(true)
  await act(async () => {
    cancel.click()
    cancel.click()
  })
  expect(stop).toHaveBeenCalledTimes(1)
  expect(cancel.disabled).toBe(true)
  expect(button('取消本次读取').disabled).toBe(false)
  expect(button('发送').disabled).toBe(false)
  expect(panel.querySelector('input')?.value).toBe('原草稿')
  await act(async () => {
    browser.restore([pending])
    response.resolve('unconfirmed')
    render(1)
  })
  const verify = button('核对原任务状态')
  const description = verify.getAttribute('aria-describedby')
  expect(
    description && document.getElementById(description)?.textContent,
  ).toContain(target.turnId)
  expect(check).not.toHaveBeenCalled()
  await act(async () => {
    verify.click()
    verify.click()
  })
  expect(check).toHaveBeenCalledTimes(1)
  await act(async () =>
    browser.present(
      { ...target, checkedAttemptId: pending.attemptId, stop },
      page.signal,
    ),
  )
  expect(button('再次取消本次摘要').disabled).toBe(false)
  expect(other).not.toHaveBeenCalled()
  await act(async () => {
    browser.restore([])
    page.abort()
  })
  expect(panel.querySelector('.turn-interrupt')).toBeNull()
})

test('正在取消时撤下原审批，不被审批到期计时器回退，手动刷新后才展示实际终态', async () => {
  const controls = createTurnInterrupt()
  let prompt: AbortSignal | undefined
  let expire: (() => void) | undefined
  const read = mock<ReadBrowserTurn>(async () => ({
    status: 'running',
    throughSeq: 4,
    approvalExpiresAt: Date.now() + 60_000,
    onPending(signal, clear) {
      prompt = signal
      expire = clear
    },
    onActive(signal, settle) {
      controls.present(
        {
          ...target,
          checkedAttemptId: undefined,
          async stop() {
            settle({ status: 'cancelling', throughSeq: 5 })
            return 'accepted'
          },
        },
        signal,
      )
    },
  }))
  const progress = createBrowserTurnProgress((offer) => {
    offer(read)
    return () => controls.reset()
  })
  await act(async () =>
    root.render(
      <>
        <BrowserTurnProgress progress={progress} />
        <TurnInterruptPanel kind="browser" interrupt={controls.source} />
      </>,
    ),
  )
  await act(async () => button('查看上次网页摘要').click())
  expect(panel.textContent).toContain('等待审批')
  await act(async () => button('取消本次摘要').click())
  expect(prompt?.aborted).toBe(true)
  await act(async () => expire?.())
  expect(panel.textContent).toContain('正在取消')
  expect(panel.textContent).not.toContain('已取消')
  expect(panel.querySelector('.turn-interrupt')).toBeNull()
  expect(read).toHaveBeenCalledTimes(1)
  read.mockResolvedValueOnce({
    status: 'cancelled',
    throughSeq: 6,
    approvalExpiresAt: null,
  })
  await act(async () => button('刷新').click())
  expect(panel.textContent).toContain('已取消')
  expect(panel.textContent).not.toContain('查看摘要')
})

test('摘要控制故障局部降级，保留输入和工作区控制', async () => {
  const controls = createTurnInterrupt()
  const broken = {
    ...controls.source,
    getSnapshot() {
      throw new Error('故障')
    },
  }
  await act(async () => {
    controls.present(
      { ...target, checkedAttemptId: undefined, stop: async () => 'accepted' },
      new AbortController().signal,
    )
    root.render(
      <>
        <input defaultValue="原草稿" />
        <TurnInterruptPanel kind="browser" interrupt={broken} />
        <WorkspaceTaskInterruptPanel interrupt={controls.source} />
      </>,
    )
  })
  expect(panel.querySelector('[role="alert"]')?.textContent).toContain(
    '重新打开侧栏',
  )
  expect(panel.querySelector('input')?.value).toBe('原草稿')
  expect(button('取消本次读取').disabled).toBe(false)
})
