import { expect, mock, test } from 'bun:test'
import {
  createBrowserTurnProgress,
  type ReadBrowserTurn,
} from '../src/browser-progress'

const running = {
  status: 'running',
  throughSeq: 8,
  approvalExpiresAt: null,
} as const

function setup() {
  const read = mock<ReadBrowserTurn>(async () => running)
  const stop = mock(() => {})
  const watch = mock((offer: (read: ReadBrowserTurn | null) => void) => {
    offer(read)
    return stop
  })
  const source = createBrowserTurnProgress(watch)
  const leave = source.subscribe(() => {})
  const current = source.getSnapshot
  async function view() {
    const entry = current()
    if (entry.state !== 'available') throw new Error('缺少查看入口')
    entry.view()
    entry.view()
    await Promise.resolve()
  }
  function status() {
    const state = current()
    if (state.state !== 'status') throw new Error('缺少已确认状态')
    return state
  }
  async function refresh() {
    const { refresh } = status()
    if (!refresh) throw new Error('缺少刷新入口')
    refresh()
    refresh()
    await Promise.resolve()
  }
  return { current, view, status, refresh, read, watch, stop, leave, source }
}

test('同水位的审批展示独立于根任务，点击才读取，手动刷新不叠加请求', async () => {
  const { current, view, status, refresh, read, leave } = setup()
  expect(read).not.toHaveBeenCalled()
  read.mockResolvedValueOnce({
    ...running,
    approvalExpiresAt: Date.now() + 30_000,
  })
  await view()
  const initial = status()
  expect(initial).toMatchObject({ status: 'running', waitingForApproval: true })
  expect(Object.keys(initial).sort()).toEqual([
    'dismiss',
    'refresh',
    'state',
    'status',
    'waitingForApproval',
  ])
  await refresh()
  expect(read).toHaveBeenCalledTimes(2)
  expect(read.mock.calls[0]?.[0].aborted).toBe(true)
  expect(status().waitingForApproval).toBeUndefined()
  initial.refresh?.()
  initial.dismiss()
  expect(current().state).toBe('status')
  expect(read).toHaveBeenCalledTimes(2)
  leave()
})

test('审批到期只撤下提示，不轮询也不推断审批决定', async () => {
  const { view, read, status, leave } = setup()
  read.mockResolvedValueOnce({ ...running, approvalExpiresAt: Date.now() + 40 })
  await view()
  expect(status().waitingForApproval).toBe(true)
  await Bun.sleep(70)
  expect(status().waitingForApproval).toBeUndefined()
  expect(status().status).toBe('running')
  expect(read).toHaveBeenCalledTimes(1)
  leave()
})

test('过期提示和旧回调不能覆盖新的确认，隐藏后移除入口，重挂无残留', async () => {
  const { current, view, read, status, watch, stop, leave, source } = setup()
  read.mockResolvedValueOnce({ ...running, approvalExpiresAt: Date.now() - 1 })
  await view()
  expect(status().waitingForApproval).toBeUndefined()
  const late = Promise.withResolvers<Awaited<ReturnType<ReadBrowserTurn>>>()
  read.mockImplementationOnce(() => late.promise)
  status().refresh?.()
  expect(current().state).toBe('loading')
  watch.mock.calls[0]?.[0](null)
  expect(current().state).toBe('hidden')
  expect(read.mock.calls[1]?.[0].aborted).toBe(true)
  leave()
  const release = source.subscribe(() => {})
  await view()
  late.resolve({ ...running, throughSeq: 12, status: 'failed' })
  await Bun.sleep(0)
  expect(status().status).toBe('running')
  release()
  expect(stop).toHaveBeenCalledTimes(2)
})

test('拒绝回退和矛盾快照，查询失败可重试，始终绑定原接纳直至收起', async () => {
  const { current, view, status, refresh, read, watch, leave } = setup()
  await view()
  const latest = mock<ReadBrowserTurn>(async () => ({
    ...running,
    status: 'created',
  }))
  watch.mock.calls[0]?.[0](latest)
  read
    .mockResolvedValueOnce({ ...running, throughSeq: 7 })
    .mockResolvedValueOnce({ ...running, status: 'completed' })
    .mockRejectedValueOnce(new Error('private details'))
    .mockResolvedValueOnce({ ...running, status: 'completed', throughSeq: 15 })
  await refresh()
  for (let attempt = 0; attempt < 3; attempt++) {
    const failed = current()
    if (failed.state !== 'unavailable') throw new Error('缺少重试入口')
    expect(Object.keys(failed).sort()).toEqual(['dismiss', 'retry', 'state'])
    failed.retry()
    await Bun.sleep(0)
  }
  expect(status().status).toBe('completed')
  expect(latest).not.toHaveBeenCalled()
  status().dismiss()
  await view()
  expect(status().status).toBe('created')
  expect(latest).toHaveBeenCalledTimes(1)
  leave()
})

test.each(['completed', 'failed', 'cancelled', 'interrupted'] as const)(
  '根任务 %s 立即释放，不显示审批和刷新动作',
  async (terminal) => {
    const { read, view, status, leave } = setup()
    read.mockResolvedValueOnce({
      ...running,
      status: terminal,
      approvalExpiresAt: Date.now() + 30000,
    })
    await view()
    expect(status()).toEqual({
      state: 'status',
      status: terminal,
      dismiss: expect.any(Function),
    })
    expect(read.mock.calls[0]?.[0].aborted).toBe(true)
    leave()
  },
)

test.each(['running', 'failed', 'cancelled', 'interrupted'] as const)(
  '根任务 %s 不开放结果读取，即使来源误传了动作',
  async (status) => {
    const task = setup()
    const readSummary = mock(async () => '不应读取')
    task.read.mockResolvedValueOnce({ ...running, status, readSummary })
    await task.view()
    expect(task.status()).not.toHaveProperty('readResult')
    task.leave()
    expect(readSummary).not.toHaveBeenCalled()
  },
)

test.each(['dismiss', 'hidden', 'unmount'] as const)(
  '完成时释放进度观察，%s 释放独立的正文查询并拒绝迟到回调',
  async (action) => {
    const task = setup()
    const result = Promise.withResolvers<string>()
    const readSummary = mock((_signal: AbortSignal) => result.promise)
    task.read.mockResolvedValueOnce({
      ...running,
      status: 'completed',
      readSummary,
    })
    await task.view()
    expect(task.read.mock.calls[0]?.[0].aborted).toBe(true)
    expect(readSummary).not.toHaveBeenCalled()
    const completed = task.status()
    const read = completed.readResult
    if (!read) throw new Error('缺少正文动作')
    const signal = new AbortController().signal
    const pending = read(signal)
    const request = readSummary.mock.calls[0]?.[0]
    expect(request?.aborted).toBe(false)
    if (action === 'dismiss') completed.dismiss()
    else if (action === 'hidden') task.watch.mock.calls[0]?.[0](null)
    else task.leave()
    expect(request?.aborted).toBe(true)
    expect(signal.aborted).toBe(false)
    result.resolve('过期正文')
    await expect(pending).rejects.toThrow()
    await expect(read(signal)).rejects.toThrow()
    expect(readSummary).toHaveBeenCalledTimes(1)
    expect(task.current().state).toBe(
      action === 'dismiss' ? 'available' : 'hidden',
    )
    task.leave()
  },
)
