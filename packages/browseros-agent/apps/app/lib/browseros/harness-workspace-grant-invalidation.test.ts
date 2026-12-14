import { afterEach, expect, mock, test } from 'bun:test'

type Listener = (value: unknown) => void
const listeners = new Set<Listener>()
const setItem = mock(async (_key: string, value: unknown) => {
  for (const listener of listeners) listener(value)
})
const watch = mock((_key: string, listener: Listener) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
})
mock.module('@wxt-dev/storage', () => ({ storage: { setItem, watch } }))

const {
  publishHarnessWorkspaceGrantInvalidation: publish,
  watchHarnessWorkspaceGrantInvalidation: subscribe,
} = await import('./harness-workspace-grant-invalidation')

afterEach(() => {
  listeners.clear()
  setItem.mockClear()
  watch.mockClear()
})

test('每次发布独立的会话提示，发起页忽略自己的变更', async () => {
  const onChange = mock(() => {})
  const unwatch = subscribe(onChange)
  await Promise.all([publish(), publish()])

  expect(onChange).not.toHaveBeenCalled()
  const [first, second] = setItem.mock.calls.map(([, value]) => value)
  expect(setItem.mock.calls[0]?.[0]).toBe(
    'session:harness.workspace.grant-invalidation',
  )
  expect(first).toEqual({
    changeId: expect.any(String),
    sourceId: expect.any(String),
  })
  expect(second).toEqual({ ...(first as object), changeId: expect.any(String) })
  expect(second).not.toEqual(first)
  unwatch()
  expect(listeners.size).toBe(0)
})

test('其他页面的有效提示唤醒查询，损坏或含授权数据的值被忽略', async () => {
  const onChange = mock(() => {})
  const unwatch = subscribe(onChange)
  const emit = watch.mock.calls[0]?.[1]
  if (!emit) throw new Error('缺少工作区提示监听')
  const remote = {
    changeId: crypto.randomUUID(),
    sourceId: crypto.randomUUID(),
  }
  emit(null)
  emit({ ...remote, workspaceId: crypto.randomUUID() })
  emit({ sourceId: remote.sourceId })
  emit({ ...remote, changeId: 'invalid' })
  expect(onChange).not.toHaveBeenCalled()
  emit(remote)
  expect(onChange).toHaveBeenCalledTimes(1)
  unwatch()
  expect(listeners.size).toBe(0)
})

test('发布或注册失败时可继续使用当前页', async () => {
  setItem.mockRejectedValueOnce(new Error('session storage unavailable'))
  await expect(publish()).resolves.toBeUndefined()
  watch.mockImplementationOnce(() => {
    throw new Error('session storage unavailable')
  })
  const unwatch = subscribe(mock(() => {}))
  expect(() => unwatch()).not.toThrow()
})
