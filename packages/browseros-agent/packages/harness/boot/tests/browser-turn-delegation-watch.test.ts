import { expect, mock, test } from 'bun:test'
import assert from 'node:assert/strict'
import type { PersistenceScope } from '@browseros/harness-core-api/ports/persistence'
import {
  type DelegationView,
  observeDelegation,
} from '../src/factories/browser-turn-delegation-watch'

const scope: PersistenceScope = {
  access: 'read',
  hostEpoch: 'host',
  principal: { profileId: 'profile', subjectId: 'owner' },
  authorization: { scopeId: 'scope', policyRevision: 'policy' },
}

function view(root: number, child?: number, ended = false): DelegationView {
  return {
    ended,
    childThreadId: child ? 'child' : undefined,
    projection: {
      threadId: 'root',
      turnId: 'turn',
      acceptedSeq: 2,
      throughSeq: root,
      delegation: child
        ? {
            approval: 'approve_once',
            status: 'dispatched',
            child: {
              status: 'running',
              throughSeq: child,
              settled: false,
              axStatus: 'dispatched',
            },
          }
        : null,
    },
  }
}

function fixture() {
  const listeners = new Map<string, () => void>()
  const watch = mock((profile: string, thread: string, wake: () => void) => {
    expect(profile).toBe('profile')
    expect(listeners.has(thread)).toBe(false)
    listeners.set(thread, wake)
    return () => listeners.delete(thread)
  })
  const changed = mock<Parameters<typeof observeDelegation>[2]>(() => {})
  const fail = mock(() => {})
  const inspect = mock<Parameters<typeof observeDelegation>[1]>(async () => ({
    ok: true,
    value: { scope, data: view(3) },
  }))
  const start = () => observeDelegation(watch, inspect, changed, fail, {})
  return { start, listeners, watch, changed, fail, inspect }
}

test('审批到子监听交接窗口各补查一次，子流独立推进，重复唤醒合并，根终态释放两条监听', async () => {
  const { start, listeners, changed, fail, inspect } = fixture()
  const read = (data: DelegationView) => ({
    ok: true as const,
    value: { scope, data },
  })
  inspect
    .mockResolvedValueOnce(read(view(3)))
    .mockResolvedValueOnce(read(view(9, 3)))
    .mockResolvedValue(read(view(9, 5)))
  const result = await start()
  assert(result.ok && result.value)
  await Bun.sleep(0)
  expect([...listeners.keys()]).toEqual(['root', 'child'])
  expect(changed.mock.calls).toEqual([
    [{ status: 'watching' }],
    [{ status: 'watching' }],
  ])
  const wake = listeners.get('child')
  assert(wake)
  wake()
  wake()
  listeners.get('root')?.()
  await Bun.sleep(0)
  expect(inspect).toHaveBeenCalledTimes(4)
  expect(changed).toHaveBeenCalledTimes(2)
  inspect.mockResolvedValue(read(view(11, 8, true)))
  wake()
  await Bun.sleep(0)
  expect(changed.mock.calls.at(-1)).toEqual([{ status: 'ended' }])
  expect(listeners.size).toBe(0)
  wake()
  await result.value.close()
  expect(inspect).toHaveBeenCalledTimes(5)
  expect(fail).not.toHaveBeenCalled()
})

test.each(['policy', 'owner', 'child', 'root-seq', 'child-seq', 'denied'])(
  '复查失败立即释放，不发送未验证的提示 %s',
  async (fault) => {
    const { start, listeners, changed, fail, inspect } = fixture()
    const first = view(8, 9)
    inspect.mockResolvedValueOnce({ ok: true, value: { scope, data: first } })
    const data = view(
      fault === 'root-seq' ? 7 : 9,
      fault === 'child-seq' ? 8 : 10,
    )
    inspect.mockResolvedValueOnce(
      fault === 'denied'
        ? {
            ok: false,
            error: {
              message: 'denied',
              data: { code: 'PERMISSION_DENIED', retryable: false },
            },
          }
        : {
            ok: true,
            value: {
              scope: {
                ...scope,
                ...(fault === 'policy' && {
                  authorization: {
                    ...scope.authorization,
                    policyRevision: 'next',
                  },
                }),
                ...(fault === 'owner' && {
                  principal: { ...scope.principal, subjectId: 'other' },
                }),
              },
              data:
                fault === 'child' ? { ...data, childThreadId: 'other' } : data,
            },
          },
    )
    const result = await start()
    assert(result.ok && result.value)
    await Bun.sleep(0)
    expect(listeners.size).toBe(0)
    expect(fail).toHaveBeenCalledTimes(1)
    expect(changed).not.toHaveBeenCalled()
    await result.value.close()
  },
)

test('读取中关闭只取消观察，等待迟到读取退出，不报告断线或继续通知', async () => {
  const { start, listeners, changed, fail, inspect } = fixture()
  const entered = Promise.withResolvers<AbortSignal>()
  const release = Promise.withResolvers<void>()
  inspect
    .mockResolvedValueOnce({ ok: true, value: { scope, data: view(4) } })
    .mockImplementationOnce(async ({ signal }) => {
      assert(signal)
      entered.resolve(signal)
      await release.promise
      return { ok: true, value: { scope, data: view(7, 3) } }
    })
  const result = await start()
  assert(result.ok && result.value)
  const signal = await entered.promise
  const closing = result.value.close()
  expect(signal.aborted).toBe(true)
  expect(listeners.size).toBe(0)
  release.resolve()
  await closing
  expect(listeners.size).toBe(0)
  expect(fail).not.toHaveBeenCalled()
  expect(changed).not.toHaveBeenCalled()
})

test('已经结束的根任务不占监听，安装子监听失败释放根监听', async () => {
  const { start, watch, inspect, listeners } = fixture()
  inspect.mockResolvedValueOnce({
    ok: true,
    value: { scope, data: view(8, undefined, true) },
  })
  expect(await start()).toEqual({ ok: true, value: null })
  expect(watch).not.toHaveBeenCalled()
  inspect.mockResolvedValueOnce({
    ok: true,
    value: { scope, data: view(9, 3) },
  })
  watch
    .mockImplementationOnce((_profile, thread, wake) => {
      listeners.set(thread, wake)
      return () => listeners.delete(thread)
    })
    .mockImplementationOnce(() => {
      throw new Error('no listener')
    })
  await expect(start()).rejects.toThrow('no listener')
  expect(listeners.size).toBe(0)
})
