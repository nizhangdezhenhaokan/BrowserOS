import { expect, mock, test } from 'bun:test'
import type { HistoryChanged } from '@browseros/harness-protocol/app/history'
import { bindThreadHistoryWatch } from '../../../boot/src/factories/thread-history-watch'
import { createCallerAccess } from '../../../core/src/access/caller-access'
import {
  addItems,
  historyReadScope,
  seedThread,
} from '../fixtures/history-projection'
import { openThreadEventStorage } from '../fixtures/sqlite-thread-event-storage'
import { waitForValue } from '../fixtures/tool-task'

const caller = {
  type: 'connection',
  session: { ...historyReadScope.principal, connectionId: 'history-panel' },
  hostEpoch: historyReadScope.hostEpoch,
} as const
const target = { threadId: 'root', throughSeq: 1 }

async function fixture() {
  const storage = await openThreadEventStorage({
    hostEpoch: caller.hostEpoch,
    validateCommits: true,
    resolveAccess: async ({ authorization }) =>
      authorization.scopeId === 'observe'
        ? { type: 'root-history-watch', threadId: target.threadId }
        : { type: 'profile' },
  })
  const grants = { 'history/watch': 'watch1', 'history/read': 'read1' }
  const access = createCallerAccess(caller.hostEpoch, async ({ operation }) => {
    if (
      operation.method !== 'history/watch' &&
      operation.method !== 'history/read'
    )
      return { allowed: false }
    const revision = grants[operation.method]
    if (!revision) return { allowed: false }
    return {
      allowed: true,
      authorization: {
        scopeId: operation.method === 'history/watch' ? 'observe' : 'body',
        policyRevision: revision,
      },
    }
  })
  const listeners = new Set<() => void>()
  const changes: HistoryChanged[] = []
  const failed = mock(() => {})
  let reads = 0
  const gates: { afterRead?: (count: number) => Promise<void> } = {}
  const listen = storage.watchThreadCommits
  if (!listen) throw new Error('缺少 SQLite 提交通知')
  const watch = bindThreadHistoryWatch(access, {
    async read(...args) {
      const count = ++reads
      const result = await storage.read(...args)
      await gates.afterRead?.(count)
      return result
    },
    watchThreadCommits(profile, id, wake) {
      listeners.add(wake)
      const release = listen(profile, id, wake)
      return () => {
        listeners.delete(wake)
        release()
      }
    },
  })
  if (!watch) throw new Error('缺少提交监听')
  const initial = await seedThread(storage, target.threadId)
  const handles = new Set<{ close(): Promise<void> }>()
  return {
    storage,
    initial,
    grants,
    listeners,
    changes,
    failed,
    gates,
    reads: () => reads,
    async open(
      params = target,
      identity: Parameters<typeof watch>[0] = caller,
    ) {
      const result = await watch(
        identity,
        params,
        (hint) => changes.push(hint),
        failed,
        {},
      )
      if (result.ok) handles.add(result.value)
      return result
    },
    async close() {
      await Promise.all([...handles].map((handle) => handle.close()))
      await storage.close()
    },
  }
}

test('挂接夹缝和核对期间连续提交均从真实投影补齐，重复唤醒与其他会话不出提示', async () => {
  const f = await fixture()
  const release = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<void>()
  try {
    let state = f.initial
    f.gates.afterRead = async (count) => {
      if (count === 1)
        state = await addItems(f.storage, state, [['a', '夹缝正文']])
      if (count === 3) {
        entered.resolve()
        await release.promise
      }
    }
    const result = await f.open()
    if (!result.ok) throw new Error('观察被拒')
    await waitForValue(() => f.changes[0])
    expect(f.changes).toEqual([{ status: 'changed' }])
    await seedThread(f.storage, 'unrelated')
    expect(f.reads()).toBe(2)
    for (const wake of f.listeners) wake()
    await entered.promise
    state = await addItems(f.storage, state, [['b', '私有标记不得进入提示']])
    state = await addItems(f.storage, state, [['c', '后继提交']], {
      checkpoint: true,
    })
    for (const wake of f.listeners) {
      wake()
      wake()
    }
    release.resolve()
    await waitForValue(() => f.changes[1])
    expect(f.reads()).toBe(4)
    expect(f.changes).toEqual([{ status: 'changed' }, { status: 'changed' }])
    expect(state.snapshot.throughSeq).toBe(4)
    await result.value.close()
    expect(f.listeners.size).toBe(0)
    await addItems(f.storage, state, [['d', '已关闭']])
    expect(f.reads()).toBe(4)
    expect(f.failed).not.toHaveBeenCalled()
  } finally {
    release.resolve()
    await f.close()
  }
})

for (const method of ['history/read', 'history/watch'] as const) {
  test(`${method} 独立拒绝或轮转时终止原订阅，不再消费后续事实`, async () => {
    const f = await fixture()
    try {
      f.grants[method] = ''
      expect((await f.open()).ok).toBe(false)
      expect(f.listeners.size).toBe(0)
      f.grants[method] = 'new-policy'
      expect((await f.open()).ok).toBe(true)
      await waitForValue(() => (f.reads() >= 2 ? true : undefined))
      f.grants[method] = 'rotated'
      const next = await addItems(f.storage, f.initial, [['a', '不得返回']])
      await waitForValue(() => f.changes[0])
      expect(f.listeners.size).toBe(0)
      await addItems(f.storage, next, [['b', '已撤权']])
      expect(f.changes).toEqual([{ status: 'unavailable' }])
      expect(f.failed).not.toHaveBeenCalled()
    } finally {
      await f.close()
    }
  })
}

test('其他 Profile、其他 Thread、未来水位和旧 Host 被拒，核对中关闭不回填', async () => {
  const f = await fixture()
  const release = Promise.withResolvers<void>()
  const entered = Promise.withResolvers<void>()
  try {
    await seedThread(f.storage, 'other')
    for (const result of [
      await f.open({ ...target, threadId: 'other' }),
      await f.open({ ...target, throughSeq: 2 }),
      await f.open(target, {
        ...caller,
        session: { ...caller.session, profileId: 'elsewhere' },
      }),
      await f.open(target, { ...caller, hostEpoch: 'old' }),
    ])
      expect(result.ok).toBe(false)
    expect(f.listeners.size).toBe(0)
    const blocked = f.reads() + 2
    f.gates.afterRead = async (count) => {
      if (count === blocked) {
        entered.resolve()
        await release.promise
      }
    }
    const result = await f.open()
    if (!result.ok) throw new Error('订阅失败')
    await entered.promise
    await addItems(f.storage, f.initial, [['a', '未交付']])
    const closing = result.value.close()
    expect(f.listeners.size).toBe(0)
    release.resolve()
    await closing
    expect(f.changes).toEqual([])
    expect(f.failed).not.toHaveBeenCalled()
  } finally {
    release.resolve()
    await f.close()
  }
})
