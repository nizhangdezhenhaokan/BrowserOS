import { expect, mock, test } from 'bun:test'
import { act, StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import {
  type BrowserApprovalCheck,
  type BrowserApprovalPrompt,
  BrowserTurnApprovalPanel,
  createBrowserTurnApproval,
  createBrowserTurnProgress,
} from '../src/browser-progress'
import { setupReactRoot } from './react-root'

let root: Root
let panel: HTMLElement
let caught: unknown[]
setupReactRoot((next, container, errors) => {
  root = next
  panel = container
  caught = errors
})

const target = { key: 'original', turnId: 'original-turn' }
const receipt = { decision: 'approve_once', decidedSeq: 10 } as const
const approved = { status: 'recorded', receipt } as const
const basePrompt = {
  ...target,
  reason: '<b>委派</b>',
  argumentsSummary: '委派一次浏览器任务',
  resourceScopeSummary: '原 Tab',
  expiresAt: Date.now() + 60000,
}
function button(name: string) {
  const node = Array.from(panel.querySelectorAll('button')).find(
    (b) => b.textContent === name,
  )
  if (!node) throw new Error(`缺少按钮 ${name}`)
  return node
}
function setup() {
  const controller = createBrowserTurnApproval()
  const { source } = controller
  const read = mock<BrowserApprovalCheck['check']>(async () => receipt)
  const recovery = { ...target, check: read }
  const respond = mock<BrowserApprovalPrompt['respond']>(async () => approved)
  const prompt: BrowserApprovalPrompt = { ...basePrompt, respond }
  const view = new AbortController()
  const clearHint = mock(() => {})
  const render = () =>
    act(async () =>
      root.render(
        <StrictMode>
          <BrowserTurnApprovalPanel approval={source} />
          <input defaultValue="草稿" />
          <button type="button">发送</button>
          <button type="button">停止</button>
        </StrictMode>,
      ),
    )
  const present = async (next = prompt) =>
    act(async () => {
      controller.present(next, view.signal, clearHint)
      await render()
    })
  return {
    controller,
    source,
    prompt,
    view,
    respond,
    recovery,
    read,
    clearHint,
    present,
    render,
  }
}

test.each(['approve_once', 'reject'] as const)(
  '显示原目标和字面内容，%s 只提交一次且收起详情，按持久回执显示',
  async (decision) => {
    const task = setup()
    const reply =
      Promise.withResolvers<
        Awaited<ReturnType<BrowserApprovalPrompt['respond']>>
      >()
    task.respond.mockImplementationOnce(() => reply.promise)
    await task.present()
    const content = panel.querySelector('[aria-label="网页摘要审批详情"]')
    expect(content?.getAttribute('tabindex')).toBe('0')
    expect(content?.querySelector('b')).toBeNull()
    for (const value of [
      '<b>委派</b>',
      '委派一次浏览器任务',
      '原 Tab',
      '有效期至',
      target.turnId,
    ])
      expect(content?.textContent).toContain(value)
    const first = button(decision === 'approve_once' ? '批准一次' : '拒绝')
    const second = button(decision === 'approve_once' ? '拒绝' : '批准一次')
    await act(async () => {
      first.click()
      first.click()
      second.click()
    })
    expect(task.respond).toHaveBeenCalledTimes(1)
    expect(task.respond.mock.calls[0]?.[0]).toBe(decision)
    expect(task.clearHint).toHaveBeenCalledTimes(1)
    expect(panel.textContent).toContain('正在提交')
    expect(panel.textContent).not.toContain('已记录')
    expect(panel.textContent).not.toContain('原 Tab')
    await act(async () =>
      reply.resolve({ status: 'recorded', receipt: { ...receipt, decision } }),
    )
    expect(panel.textContent).toContain(
      decision === 'approve_once' ? '已记录批准' : '原审批已记录拒绝',
    )
    expect(panel.textContent).toContain('记录序号 10')
    await act(async () => button('关闭').click())
    expect(panel.querySelector('section')).toBeNull()
    expect(panel.querySelector('input')?.value).toBe('草稿')
  },
)

test('未确认只提供核对，空回执、断线和重挂后仍可查询，重复点击和恢复不答复', async () => {
  const task = setup()
  task.respond.mockResolvedValueOnce({
    status: 'unconfirmed',
    recovery: task.recovery,
  })
  task.read
    .mockResolvedValueOnce(null)
    .mockRejectedValueOnce(new Error('private'))
    .mockResolvedValueOnce({ ...receipt, decision: 'reject' })
  await task.present()
  await act(async () => button('批准一次').click())
  expect(panel.textContent).toContain('审批结果未确认')
  expect(panel.textContent?.split(target.turnId)).toHaveLength(2)
  expect(panel.textContent).not.toContain('批准一次')
  const check = async () =>
    act(async () => {
      const item = button('核对审批回执')
      item.click()
      item.click()
    })
  await check()
  expect(task.read).toHaveBeenCalledTimes(1)
  expect(panel.textContent).toContain('当前尚未查到持久决定')
  await check()
  expect(panel.textContent).toContain('暂时无法核对审批回执')
  expect(panel.textContent).not.toContain('private')
  await act(async () => {
    task.controller.reset()
    task.controller.restore([task.recovery])
    task.controller.present(task.prompt, task.view.signal, task.clearHint)
  })
  expect(task.read).toHaveBeenCalledTimes(2)
  expect(panel.textContent).not.toContain('批准一次')
  await check()
  expect(panel.textContent).toContain('原审批已记录拒绝')
  expect(panel.textContent).not.toContain('核对审批回执')
  expect(task.respond).toHaveBeenCalledTimes(1)
  expect(task.read).toHaveBeenCalledTimes(3)
})

test('其他页面已登记同一审批时撤下本页答复。独立任务可继续核对且旧操作失效', async () => {
  const task = setup()
  const other = {
    ...task.recovery,
    key: 'other',
    turnId: 'different',
    check: mock(async () => null),
  }
  await task.present()
  await act(async () => task.controller.restore([task.recovery, other]))
  task.source.answer(task.prompt, 'approve_once')
  expect(task.respond).not.toHaveBeenCalled()
  expect(panel.textContent).not.toContain('原 Tab')
  expect(panel.querySelectorAll('li')).toHaveLength(2)
  await act(async () => task.source.verify(task.recovery))
  expect(panel.querySelectorAll('li')).toHaveLength(1)
  expect(panel.querySelector('li')?.textContent).toContain('different')
  task.source.verify(task.recovery)
  expect(task.read).toHaveBeenCalledTimes(1)
  expect(other.check).not.toHaveBeenCalled()
})

test('重查原审批时清除旧失败提示，其他页结清后不保留失去入口的核对提示', async () => {
  const task = setup()
  task.respond.mockResolvedValueOnce({
    status: 'rejected',
    message: '无法登记本次审批',
  })
  await task.present()
  await act(async () => button('拒绝').click())
  expect(panel.textContent).toContain('无法登记')
  await task.present({ ...task.prompt })
  expect(panel.textContent).not.toContain('无法登记')
  await act(async () => task.controller.restore([task.recovery]))
  task.read.mockResolvedValueOnce(null)
  await act(async () => button('核对审批回执').click())
  expect(panel.textContent).toContain('当前尚未查到')
  await act(async () => task.controller.restore([]))
  expect(panel.querySelector('section')).toBeNull()
  expect(task.respond).toHaveBeenCalledTimes(1)
  expect(task.read).toHaveBeenCalledTimes(1)
})

test('本次复查发现授予失效，迟到的登记清理不能吞掉失效说明', async () => {
  const task = setup()
  task.respond.mockImplementationOnce(async () => {
    task.controller.restore([task.recovery])
    return { status: 'rejected', message: '原审批已处理或已失效' }
  })
  await task.present()
  await act(async () => button('批准一次').click())
  await act(async () => task.controller.restore([]))
  expect(panel.textContent).toContain('原审批已处理或已失效')
  expect(panel.textContent).not.toContain('核对审批回执')
  expect(panel.textContent).not.toContain('批准一次')
})

test('收起、过期、同名重新绑定后，被撤销的答复不能再次进入', async () => {
  const task = setup()
  await task.present()
  await act(async () => task.view.abort())
  expect(panel.querySelector('section')).toBeNull()
  const expired = { ...task.prompt, expiresAt: Date.now() - 1 }
  const signal = new AbortController().signal
  await act(async () => {
    task.controller.present(expired, signal, task.clearHint)
    task.source.answer(task.prompt, 'approve_once')
    task.source.answer(expired, 'reject')
  })
  expect(task.respond).not.toHaveBeenCalled()
  expect(panel.textContent).toContain('已过期')
  expect(panel.textContent).not.toContain('委派')
})

test.each(['answer', 'check'] as const)(
  '切换身份时停止 %s 的本地等待，迟到结果不能覆盖新任务',
  async (mode) => {
    const task = setup()
    const response = Promise.withResolvers<typeof approved>()
    task.respond.mockImplementationOnce(() => response.promise)
    task.read.mockImplementationOnce(
      async () => (await response.promise).receipt,
    )
    await task.present()
    await act(async () => {
      if (mode === 'answer') task.source.answer(task.prompt, 'approve_once')
      else {
        task.controller.restore([task.recovery])
        task.source.verify(task.recovery)
      }
    })
    const signal =
      mode === 'answer'
        ? task.respond.mock.calls[0]?.[1]
        : task.read.mock.calls[0]?.[0]
    await act(async () => {
      task.controller.reset()
      task.controller.present(
        { ...task.prompt, key: 'next', turnId: 'new-task' },
        new AbortController().signal,
        task.clearHint,
      )
      response.resolve(approved)
    })
    expect(signal?.aborted).toBe(true)
    expect(panel.textContent).toContain('new-task')
    expect(panel.textContent).not.toContain('已记录')
    expect(panel.textContent).not.toContain(target.turnId)
  },
)

test('审批详情渲染失败局部降级，下一请求按 key 恢复，不影响草稿、发送和停止', async () => {
  const task = setup()
  await task.present({
    ...task.prompt,
    get reason(): string {
      throw new Error('private')
    },
  })
  expect(caught.length).toBeGreaterThan(0)
  expect(panel.textContent).toContain('无法显示审批')
  expect(panel.textContent).not.toContain('private')
  expect(panel.querySelector('input')?.value).toBe('草稿')
  expect(button('发送').disabled).toBe(false)
  expect(button('停止').disabled).toBe(false)
  await task.present({ ...task.prompt, key: 'second' })
  expect(button('批准一次').disabled).toBe(false)
})

test('等待提示、详情和过期定时器同生共灭。回退的快照不能绑定审批动作', async () => {
  const task = setup()
  let throughSeq = 10
  const read = mock(async () => ({
    status: 'running' as const,
    throughSeq,
    approvalExpiresAt: Date.now() + 80,
    onPending: (signal: AbortSignal, clear: () => void) =>
      task.controller.present(task.prompt, signal, clear),
  }))
  const progress = createBrowserTurnProgress((offer) => {
    offer(read)
    return () => {}
  })
  const leave = progress.subscribe(() => {})
  try {
    const entry = progress.getSnapshot()
    if (entry.state !== 'available') throw new Error('缺少入口')
    await act(async () => {
      entry.view()
      await task.render()
    })
    expect(panel.textContent).toContain('原 Tab')
    await act(async () => {
      await Bun.sleep(110)
    })
    expect(panel.textContent).not.toContain('原 Tab')
    expect(task.respond).not.toHaveBeenCalled()
    const current = progress.getSnapshot()
    if (current.state !== 'status') throw new Error('缺少状态')
    expect(current.waitingForApproval).toBeUndefined()
    expect(read).toHaveBeenCalledTimes(1)
    throughSeq = 9
    await act(async () => current.refresh?.())
    expect(progress.getSnapshot().state).toBe('unavailable')
    expect(panel.querySelector('section')).toBeNull()
  } finally {
    leave()
  }
})
