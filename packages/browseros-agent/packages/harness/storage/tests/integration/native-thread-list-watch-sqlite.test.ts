import { expect, mock, test } from 'bun:test'
import {
  EXPERT_TASK_CONTROL_AGENT,
  EXPERT_TASK_READ_AGENT,
  type ThreadListChanged,
} from '@browseros/harness-protocol/app/thread'
import { bindThreadListWatch } from '../../../boot/src/factories/thread-list-watch'
import { createCallerAccess } from '../../../core/src/access/caller-access'
import {
  addItems,
  historyReadScope,
  historyWriteScope,
  seedThread,
} from '../fixtures/history-projection'
import { openThreadEventStorage } from '../fixtures/sqlite-thread-event-storage'
import { waitForValue } from '../fixtures/tool-task'

const caller = {
  type: 'connection',
  session: { ...historyReadScope.principal, connectionId: 'directory' },
  hostEpoch: historyReadScope.hostEpoch,
} as const

async function fixture() {
  const storage = await openThreadEventStorage({
    hostEpoch: caller.hostEpoch,
    validateCommits: true,
    resolveAccess: async ({ authorization }) => {
      if (authorization.scopeId === 'thread/list')
        return { type: 'root-metadata' }
      if (authorization.scopeId === 'thread/list/watch')
        throw new Error('不能用观察权限读取')
      return { type: 'profile' }
    },
  })
  const revisions = {
    'thread/list': 'list-v1',
    'thread/list/watch': 'watch-v1',
  }
  const access = createCallerAccess(
    caller.hostEpoch,
    async ({ operation, caller: identity }) => {
      if (identity.type !== 'connection') return { allowed: false }
      const principal = identity.session
      const { method } = operation
      if (method !== 'thread/list' && method !== 'thread/list/watch')
        return { allowed: false }
      if (
        principal.profileId !== caller.session.profileId ||
        principal.subjectId !== caller.session.subjectId ||
        !revisions[method]
      )
        return { allowed: false }
      return {
        allowed: true,
        authorization: { scopeId: method, policyRevision: revisions[method] },
      }
    },
  )
  const listen = storage.watchThreadDirectoryCommits
  if (!listen) throw new Error('缺少目录提交监听')
  const hooks: { beforeReturn?: () => Promise<void> } = {}
  let reads = 0
  const listeners = new Set<(id: string, seq: number) => void>()
  const changes: ThreadListChanged[] = []
  const failed = mock(() => {})
  const watch = bindThreadListWatch(access, {
    async read(...args) {
      const result = await storage.read(...args)
      reads++
      await hooks.beforeReturn?.()
      return result
    },
    watchThreadDirectoryCommits(profile, notify) {
      const stop = listen(profile, notify)
      listeners.add(notify)
      return () => {
        listeners.delete(notify)
        stop()
      }
    },
  })
  if (!watch) throw new Error('目录观察未装配')
  const handles = new Set<{ close(): Promise<void> }>()
  return {
    storage,
    changes,
    failed,
    revisions,
    hooks,
    listeners,
    reads: () => reads,
    async open(identity: Parameters<typeof watch>[0] = caller) {
      const result = await watch(
        identity,
        {},
        (hint) => changes.push(hint),
        failed,
        {},
      )
      if (result.ok) handles.add(result.value)
      return result
    },
    async close() {
      await Promise.all([...handles].map((h) => h.close()))
      await storage.close()
    },
  }
}

test('签名目录发现全新根会话，跨 Profile、内部委派和两类专家管理线程均无提示', async () => {
  const f = await fixture()
  try {
    expect((await f.open()).ok).toBe(true)
    const foreign = {
      ...historyWriteScope,
      principal: { ...historyWriteScope.principal, profileId: 'elsewhere' },
    }
    await seedThread(f.storage, 'root', { scope: foreign })
    expect(f.reads()).toBe(0)
    const wake = mock(() => {
      throw new Error('其他面板观察失败')
    })
    const stop = f.storage.watchThreadDirectoryCommits?.(
      caller.session.profileId,
      wake,
    )
    const root = await seedThread(f.storage, 'root')
    await waitForValue(() => f.changes[0])
    expect(wake).toHaveBeenCalledWith('root', 1)
    stop?.()
    const child = await seedThread(f.storage, 'child', {
      origin: {
        type: 'delegation',
        parentThreadId: 'root',
        delegationId: 'edge',
      },
    })
    await addItems(f.storage, child, [['secret', '内部正文']])
    await seedThread(f.storage, 'read', {
      agentDefinitionId: EXPERT_TASK_READ_AGENT,
    })
    await seedThread(f.storage, 'cancel', {
      agentDefinitionId: EXPERT_TASK_CONTROL_AGENT,
    })
    await Bun.sleep(0)
    // 模拟提交确认丢失但事实未落盘，原 Thread 仍然存在。
    for (const signal of f.listeners)
      signal('root', root.snapshot.throughSeq + 1)
    await Bun.sleep(0)
    expect(f.changes).toEqual([{ status: 'changed' }])
    await addItems(f.storage, root, [
      ['a', '未授权提示不可见'],
      ['b', '私有'],
    ])
    await waitForValue(() => f.changes[1])
    expect(f.changes).toEqual([{ status: 'changed' }, { status: 'changed' }])
    expect(wake).toHaveBeenCalledTimes(1)
    expect(f.failed).not.toHaveBeenCalled()
  } finally {
    await f.close()
  }
})

test('同批仅唤醒一次，在途多条并发提交合并后补查，不同监听独立释放', async () => {
  const f = await fixture()
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  try {
    const handle = await f.open()
    if (!handle.ok) throw new Error('目录观察被拒绝')
    f.hooks.beforeReturn = async () => {
      entered.resolve()
      await release.promise
    }
    const root = await seedThread(f.storage, 'root')
    await entered.promise
    await Promise.all([
      seedThread(f.storage, 'other'),
      addItems(f.storage, root, [
        ['a', '一'],
        ['b', '二'],
      ]),
    ])
    expect(f.changes).toEqual([])
    release.resolve()
    await waitForValue(() => f.changes[1])
    expect(f.reads()).toBe(2)
    expect(f.changes).toEqual([{ status: 'changed' }, { status: 'changed' }])
    const another = await f.open()
    expect(another.ok).toBe(true)
    await handle.value.close()
    await handle.value.close()
    expect(f.listeners.size).toBe(1)
    await seedThread(f.storage, 'later')
    await waitForValue(() => f.changes[2])
    expect(f.changes).toHaveLength(3)
  } finally {
    release.resolve()
    await f.close()
  }
})

for (const method of ['thread/list', 'thread/list/watch'] as const) {
  test(`${method} 未授予时拒绝挂接，读取期间换版只交付一次失效，之后重新核权`, async () => {
    const f = await fixture()
    try {
      f.revisions[method] = ''
      expect((await f.open()).ok).toBe(false)
      expect(f.listeners.size).toBe(0)
      f.revisions[method] = 'original'
      expect((await f.open()).ok).toBe(true)
      f.hooks.beforeReturn = async () => {
        f.revisions[method] = 'new'
      }
      await seedThread(f.storage, 'before')
      await waitForValue(() => f.changes[0])
      expect(f.listeners.size).toBe(0)
      await seedThread(f.storage, 'after')
      expect(f.changes).toEqual([{ status: 'unavailable' }])
      expect((await f.open()).ok).toBe(true)
      await seedThread(f.storage, 'allowed')
      await waitForValue(() => f.changes[1])
      expect(f.changes[1]).toEqual({ status: 'changed' })
    } finally {
      await f.close()
    }
  })
}

test('错主体、其他 Profile、旧 Host 不能挂接，断连期间排空核验且不交付', async () => {
  const f = await fixture()
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  try {
    for (const changed of [{ profileId: 'other' }, { subjectId: 'other' }])
      expect(
        (
          await f.open({
            ...caller,
            session: { ...caller.session, ...changed },
          })
        ).ok,
      ).toBe(false)
    expect((await f.open({ ...caller, hostEpoch: 'other' })).ok).toBe(false)
    expect(f.listeners.size).toBe(0)
    const handle = await f.open()
    if (!handle.ok) throw new Error('观察未建立')
    f.hooks.beforeReturn = async () => {
      entered.resolve()
      await release.promise
    }
    await seedThread(f.storage, 'before')
    await entered.promise
    const done = handle.value.close()
    expect(f.listeners.size).toBe(0)
    release.resolve()
    await done
    await seedThread(f.storage, 'after')
    expect(f.changes).toEqual([])
    expect(f.failed).not.toHaveBeenCalled()
  } finally {
    release.resolve()
    await f.close()
  }
})

test('大量候选按线程合并，预算内可见时只发一个提示，无法确认的缺口释放并要求重连', async () => {
  const f = await fixture()
  try {
    await seedThread(f.storage, 'visible')
    expect((await f.open()).ok).toBe(true)
    const burst = () => {
      for (const notify of f.listeners)
        for (let index = 0; index < 300; index++) notify(`missing-${index}`, 1)
    }
    for (const notify of f.listeners) {
      notify('visible', 1)
      for (let i = 2; i < 400; i++) notify('visible', i)
    }
    burst()
    await waitForValue(() => f.changes[0])
    expect(f.changes).toEqual([{ status: 'changed' }])
    expect(f.failed).not.toHaveBeenCalled()
    burst()
    await waitForValue(() => f.failed.mock.calls[0])
    expect(f.failed).toHaveBeenCalledTimes(1)
    expect(f.listeners.size).toBe(0)
    expect(f.changes).toHaveLength(1)
    expect((await f.open()).ok).toBe(true)
    await seedThread(f.storage, 'resumed')
    await waitForValue(() => f.changes[1])
    expect(f.changes[1]).toEqual({ status: 'changed' })
  } finally {
    await f.close()
  }
})
