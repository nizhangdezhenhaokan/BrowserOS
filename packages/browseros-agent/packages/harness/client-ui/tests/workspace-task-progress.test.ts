import { expect, mock, test } from 'bun:test'
import {
  createWorkspaceTaskProgress,
  type ObserveWorkspaceTask,
} from '../src/workspace-progress'

function setup() {
  const unwatch = mock(() => {})
  const watch = mock(
    (_offer: (task: ObserveWorkspaceTask | null) => void) => unwatch,
  )
  const source = createWorkspaceTaskProgress(watch)
  const observe = mock<ObserveWorkspaceTask>(async () => {})
  function current() {
    const observation = observe.mock.calls.at(-1)
    if (!observation) throw new Error('缺少预期观察')
    const [signal, publish, fail] = observation
    return { signal, publish, fail }
  }
  function entry() {
    const snapshot = source.getSnapshot()
    if (snapshot.state !== 'available') throw new Error('缺少查询入口')
    return snapshot
  }
  function failure() {
    const snapshot = source.getSnapshot()
    if (!('retry' in snapshot)) throw new Error('缺少重连入口')
    return snapshot
  }
  return { source, watch, unwatch, observe, current, entry, failure }
}

test('首个订阅只发现入口，两个视图共享一次点击，最后卸载时释放并屏蔽旧代', async () => {
  const { source, watch, unwatch, observe, current, entry } = setup()
  const notify = mock(() => {})
  expect(source.getSnapshot()).toEqual({ state: 'hidden' })
  expect(watch).not.toHaveBeenCalled()
  const leave = source.subscribe(notify)
  const last = source.subscribe(notify)
  expect(watch).toHaveBeenCalledTimes(1)
  const offer = watch.mock.calls[0]?.[0]
  offer?.(observe)
  const initial = entry()
  expect(source.getSnapshot()).toBe(initial)
  expect(Object.isFrozen(initial)).toBe(true)
  expect(observe).not.toHaveBeenCalled()
  leave()
  leave()
  initial.view()
  initial.view()
  expect(observe).toHaveBeenCalledTimes(1)
  const { signal, publish, fail } = current()
  publish({ status: 'created', throughSeq: 2 })
  publish({ status: 'running', throughSeq: 9 })
  const running = source.getSnapshot()
  expect(running).toEqual({
    state: 'status',
    status: 'running',
    dismiss: expect.any(Function),
  })
  await Promise.resolve()
  expect(notify).toHaveBeenCalledTimes(1)
  publish({ status: 'running', throughSeq: 18 })
  publish({ status: 'completed', throughSeq: 14 })
  publish({ status: 'failed', throughSeq: 18 })
  expect(source.getSnapshot()).toBe(running)
  expect(signal.aborted).toBe(false)
  expect(unwatch).not.toHaveBeenCalled()
  last()
  expect(signal.aborted).toBe(true)
  expect(unwatch).toHaveBeenCalledTimes(1)
  const remount = source.subscribe(notify)
  offer?.(observe)
  publish({ status: 'completed', throughSeq: 20 })
  fail('disconnected')
  initial.view()
  expect(source.getSnapshot()).toEqual({ state: 'hidden' })
  expect(observe).toHaveBeenCalledTimes(1)
  remount()
  expect(unwatch).toHaveBeenCalledTimes(2)
})

test('重连仍查询原任务，拒绝回退水位，收起后才允许选择新回执', () => {
  const { source, watch, observe, current, entry, failure } = setup()
  const leave = source.subscribe(() => {})
  const offer = watch.mock.calls[0]?.[0]
  offer?.(observe)
  entry().view()
  const first = current()
  first.publish({ status: 'running', throughSeq: 8 })
  const latest = mock<ObserveWorkspaceTask>(async () => {})
  offer?.(latest)
  first.fail('disconnected')
  expect(first.signal.aborted).toBe(true)
  const reconnect = failure()
  expect(reconnect.state).toBe('disconnected')
  reconnect.retry()
  reconnect.retry()
  reconnect.dismiss()
  first.publish({ status: 'failed', throughSeq: 11 })
  expect(source.getSnapshot().state).toBe('loading')
  expect(observe).toHaveBeenCalledTimes(2)
  current().publish({ status: 'running', throughSeq: 7 })
  expect(failure().state).toBe('unavailable')
  failure().retry()
  current().publish({ status: 'running', throughSeq: 8 })
  expect(source.getSnapshot()).toMatchObject({ status: 'running' })
  current().publish({ status: 'cancelling', throughSeq: 21 })
  expect(current().signal.aborted).toBe(false)
  current().publish({ status: 'cancelled', throughSeq: 22 })
  expect(current().signal.aborted).toBe(true)
  current().fail('disconnected')
  const terminal = source.getSnapshot()
  expect(terminal).toMatchObject({ status: 'cancelled' })
  expect(latest).not.toHaveBeenCalled()
  if (terminal.state === 'status') terminal.dismiss()
  entry().view()
  expect(latest).toHaveBeenCalledTimes(1)
  offer?.(null)
  expect(latest.mock.calls[0]?.[0].aborted).toBe(true)
  expect(source.getSnapshot().state).toBe('hidden')
  leave()
})

test.each(['completed', 'failed', 'interrupted', 'cancelled'] as const)(
  '原快照已是 %s 时立即释放，不再接收状态',
  (status) => {
    const { source, watch, observe, current, entry } = setup()
    const leave = source.subscribe(() => {})
    watch.mock.calls[0]?.[0](observe)
    entry().view()
    const { publish, signal } = current()
    publish({ status, throughSeq: 10 })
    expect(signal.aborted).toBe(true)
    publish({ status: 'running', throughSeq: 20 })
    expect(source.getSnapshot()).toMatchObject({ state: 'status', status })
    leave()
  },
)

test('查询报错只公开通用失败状态，不带原异常和请求', async () => {
  const { source, watch, observe, current, entry, failure } = setup()
  const leave = source.subscribe(() => {})
  observe.mockRejectedValueOnce(new Error('private/file.txt'))
  watch.mock.calls[0]?.[0](observe)
  entry().view()
  await Promise.resolve()
  expect(failure()).toEqual({
    state: 'unavailable',
    retry: expect.any(Function),
    dismiss: expect.any(Function),
  })
  expect(current().signal.aborted).toBe(true)
  leave()
})

test('终态退订后可独立预览，隐藏只中止这一次，收起使旧读取动作和迟到结果失效', async () => {
  const { source, watch, observe, current, entry } = setup()
  const leave = source.subscribe(() => {})
  watch.mock.calls[0]?.[0](observe)
  entry().view()
  const { publish, signal } = current()
  const release = Promise.withResolvers<void>()
  const read = mock(async (invalidated: AbortSignal) => {
    await release.promise
    return { invalidated, text: 'A', bytes: 1, omittedBytes: 0 }
  })
  publish({ status: 'completed', throughSeq: 9 }, read)
  expect(signal.aborted).toBe(true)
  const done = source.getSnapshot()
  if (done.state !== 'status' || !done.readResult)
    throw new Error('缺少预览动作')
  expect(read).not.toHaveBeenCalled()
  const panel = new AbortController()
  const first = done.readResult(panel.signal)
  panel.abort()
  expect(read.mock.calls[0]?.[0].aborted).toBe(true)
  expect(source.getSnapshot()).toBe(done)
  const second = done.readResult(new AbortController().signal)
  expect(read.mock.calls[1]?.[0].aborted).toBe(false)
  done.dismiss()
  expect(read.mock.calls[1]?.[0].aborted).toBe(true)
  release.resolve()
  for (const result of await Promise.allSettled([first, second]))
    expect(result).toMatchObject({
      status: 'rejected',
      reason: { name: 'AbortError' },
    })
  await expect(done.readResult(new AbortController().signal)).rejects.toThrow()
  expect(read).toHaveBeenCalledTimes(2)
  expect(source.getSnapshot().state).toBe('available')
  leave()
})
