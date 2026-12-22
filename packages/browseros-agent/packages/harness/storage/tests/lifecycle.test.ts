/** 使用真实 SQLite 验证租用排空、公共工厂与 Host 交接。 */
import { Database } from 'bun:sqlite'
import { expect, mock, test } from 'bun:test'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SqliteStorageOptions } from '@browseros/harness-storage/api'
import { createSqliteStorage } from '@browseros/harness-storage/create-sqlite-storage'
import {
  CORE_PROJECTOR_VERSION,
  projectEvent,
} from '../../core/src/events/project-event'
import { projectItemEvent } from '../../core/src/events/projectors/item-projector'
import { openSqliteConnection } from '../src/sqlite/connection'
import { createConnectionLease } from '../src/sqlite/connection-lease'

/** 用握手控制回调和事务收尾时机，无须基于计时器猜测调度顺序。 */
function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

/** 先观察结果，再触发取消或停机，避免断言先进入等待。 */
function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => null,
    (cause: unknown) => cause,
  )
}

const factoryScope = {
  access: 'write',
  hostEpoch: 'host-1',
  principal: { profileId: 'profile-1', subjectId: 'subject-1' },
  authorization: { scopeId: 'scope-1', policyRevision: 'policy-1' },
} as const

function factoryOptions(path: string): SqliteStorageOptions {
  return {
    path,
    journalMode: 'wal',
    busyTimeoutMs: 0,
    hostEpoch: factoryScope.hostEpoch,
    resolveAccess: async () => ({ type: 'profile' }),
    projector: {
      version: CORE_PROJECTOR_VERSION,
      projectEvent,
      projectItemEvent,
    },
    limits: { maxPendingOperations: 2, maxEventsPerWrite: 4, maxPageSize: 8 },
    now: () => '2026-11-19T00:00:00.000Z',
    nextEventId: () => 'event-1',
  }
}

async function withFactoryPath(
  work: (path: string, dir: string) => Promise<void>,
) {
  const dir = await mkdtemp(join(tmpdir(), 'harness-factory-'))
  try {
    await work(join(dir, 'storage.sqlite'), dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

test('工厂在创建文件前拒绝无效的依赖、身份、版本和容量', async () => {
  await withFactoryPath(async (path, dir) => {
    const options = factoryOptions(path)
    for (const invalid of [
      { resolveAccess: null },
      { now: undefined },
      { nextEventId: false },
      { verifyPreviousHost: true },
      { hostEpoch: '' },
      { projector: { ...options.projector, version: 0 } },
      { projector: { ...options.projector, projectEvent: {} } },
      { projector: { ...options.projector, projectItemEvent: null } },
      { limits: { ...options.limits, maxPendingOperations: -1 } },
      { limits: { ...options.limits, maxEventsPerWrite: Infinity } },
      { limits: { ...options.limits, maxPageSize: 0.5 } },
    ]) {
      const cause = await rejectionOf(
        createSqliteStorage({ ...options, ...invalid } as SqliteStorageOptions),
      )
      expect(cause).toBeInstanceOf(Error)
    }
    expect(await readdir(dir)).toEqual([])
  })
})

test('公共工厂强制校验提交，关闭排空后由新 Host 重开并读回同一事实', async () => {
  await withFactoryPath(async (path) => {
    const options = factoryOptions(path)
    const { persistence, owner } = await createSqliteStorage(options)
    const thread = {
      threadId: 'thread-1',
      profileId: factoryScope.principal.profileId,
      agentDefinitionId: 'agent-1',
      driver: 'native-loop',
      title: '',
      archived: false,
      origin: { type: 'root' },
      createdAt: 1,
      updatedAt: 1,
    } as const
    const started = deferred()
    const finish = deferred()
    const committed = mock(() => {})
    const other = mock(() => {})
    const directory = mock((_threadId: string, _seq: number) => {})
    const removed = mock(() => {})
    const unwatchDirectory = persistence.watchThreadDirectoryCommits?.(
      thread.profileId,
      directory,
    )
    const release = persistence.watchThreadDirectoryCommits?.(
      thread.profileId,
      removed,
    )
    const unwatch = persistence.watchThreadCommits?.(
      thread.profileId,
      thread.threadId,
      committed,
    )
    const unwatchOther = persistence.watchThreadCommits?.(
      'other-profile',
      thread.threadId,
      other,
    )
    try {
      expect(Object.keys(persistence).sort()).toEqual([
        'read',
        'watchBackgroundCommits',
        'watchThreadCommits',
        'watchThreadDirectoryCommits',
        'write',
      ])
      expect(Object.keys(owner).sort()).toEqual([
        'close',
        'scanStartupTurns',
        'selectJob',
        'selectWorkflowContinuation',
        'selectWorkflowToolNode',
      ])
      const invalid = await persistence.write(factoryScope, async (tx) => {
        await tx.threads.insert(thread)
        return { action: 'commit', value: null }
      })
      expect(invalid.status).toBe('failed')
      const active = persistence.write(factoryScope, async (tx) => {
        await tx.threads.insert(thread)
        const fact = await tx.events.append(thread.threadId, 0, (position) => ({
          ...position,
          type: 'thread/created',
          payload: { thread },
        }))
        const checkpoint = projectEvent(null, fact)
        await tx.threads.save(checkpoint.snapshot, 0)
        await tx.checkpoints.insert(checkpoint)
        started.resolve()
        await finish.promise
        return { action: 'commit', value: thread.threadId }
      })
      await started.promise
      expect(committed).not.toHaveBeenCalled()
      expect(directory).not.toHaveBeenCalled()
      release?.()
      release?.()
      const neverRead = mock(async () => null)
      const queued = rejectionOf(persistence.read(factoryScope, neverRead))
      const closing = owner.close()
      expect(owner.close()).toBe(closing)
      expect(await queued).toMatchObject({ reason: 'closed' })
      await expect(
        persistence.read(factoryScope, neverRead),
      ).rejects.toMatchObject({ reason: 'closed' })
      expect(neverRead).not.toHaveBeenCalled()
      finish.resolve()
      expect(await active).toMatchObject({
        status: 'committed',
        events: [{ eventId: 'event-1' }],
      })
      await closing
      expect(committed).toHaveBeenCalledTimes(1)
      expect(directory.mock.calls).toEqual([[thread.threadId, 1]])
      expect(removed).not.toHaveBeenCalled()
      expect(other).not.toHaveBeenCalled()
    } finally {
      unwatch?.()
      unwatchOther?.()
      unwatchDirectory?.()
      release?.()
      finish.resolve()
      await owner.close()
    }
    const newScope = {
      ...factoryScope,
      hostEpoch: 'host-2',
      access: 'read',
    } as const
    const reopened = await createSqliteStorage({
      ...options,
      hostEpoch: newScope.hostEpoch,
    })
    try {
      await reopened.persistence.read(newScope, async (view) => {
        expect(await view.threads.read(thread.threadId)).toMatchObject({
          thread,
          throughSeq: 1,
        })
        expect(
          await view.items.history({ threadId: thread.threadId }),
        ).toMatchObject({ throughSeq: 1, items: [] })
      })
    } finally {
      await reopened.owner.close()
    }
  })
})

test('工厂迁移拒绝外部数据库后，原文件仍可独占写入且保留原表', async () => {
  await withFactoryPath(async (path) => {
    const options = { ...factoryOptions(path), journalMode: 'delete' } as const
    const original = await openSqliteConnection(options)
    try {
      original.db.query('CREATE TABLE foreign_records (value TEXT)').run()
      original.db.query("INSERT INTO foreign_records VALUES ('保留')").run()
    } finally {
      original.close()
    }
    await expect(createSqliteStorage(factoryOptions(path))).rejects.toThrow(
      '未登记',
    )
    // 用原生只读连接检查，测试自身不能重设外部文件的日志模式。
    const raw = new Database(path, { readonly: true })
    try {
      expect(raw.query('PRAGMA journal_mode').get()).toEqual({
        journal_mode: 'delete',
      })
    } finally {
      raw.close()
    }
    const inspected = await openSqliteConnection(options)
    try {
      inspected.db.query('BEGIN EXCLUSIVE').run()
      expect(
        inspected.db.query('SELECT value FROM foreign_records').get(),
      ).toEqual({ value: '保留' })
      expect(inspected.db.query('PRAGMA user_version').get()).toEqual({
        user_version: 0n,
      })
    } finally {
      if (inspected.db.inTransaction) inspected.db.query('ROLLBACK').run()
      inspected.close()
    }
  })
})

test('工厂固定授权方法，每次读写仍核验当前授权', async () => {
  let authorized = true
  const denied = new Error('授权已撤销')
  const resolver = mock(async () => {
    if (!authorized) throw denied
    return { type: 'threads', threadIds: ['thread-1'] } as const
  })
  const config = { ...factoryOptions(':memory:'), resolveAccess: resolver }
  const opening = createSqliteStorage(config)
  // 启动已捕获的方法不能被外部替换成默认放行。
  Object.assign(config, { resolveAccess: async () => ({ type: 'profile' }) })
  const { persistence, owner } = await opening
  try {
    await expect(
      persistence.read(factoryScope, (view) => view.threads.read('outside')),
    ).rejects.toThrow('超出授权范围')
    authorized = false
    const work = mock(async () => ({ action: 'commit', value: null }) as const)
    await expect(persistence.read(factoryScope, work)).rejects.toBe(denied)
    expect(await persistence.write(factoryScope, work)).toEqual({
      status: 'failed',
      cause: denied,
    })
    expect(work).not.toHaveBeenCalled()
    expect(resolver).toHaveBeenCalledTimes(3)
  } finally {
    await owner.close()
  }
})

test('工厂接管依赖可信核验，旧 Host 的关闭无法释放新授予', async () => {
  await withFactoryPath(async (path) => {
    const options = factoryOptions(path)
    const first = await createSqliteStorage(options)
    const next = { ...options, hostEpoch: 'host-2' }
    try {
      await expect(createSqliteStorage(next)).rejects.toThrow('已有 Host')
      await expect(
        createSqliteStorage({ ...next, verifyPreviousHost: async () => false }),
      ).rejects.toThrow('未获可信确认')
      const verify = mock(async () => true)
      const second = await createSqliteStorage({
        ...next,
        verifyPreviousHost: verify,
      })
      try {
        expect(verify).toHaveBeenCalledWith({
          hostEpoch: options.hostEpoch,
          generation: 1n,
        })
        const write = mock(
          async () => ({ action: 'commit', value: null }) as const,
        )
        expect(
          await first.persistence.write(factoryScope, write),
        ).toMatchObject({ status: 'failed' })
        expect(write).not.toHaveBeenCalled()
        await first.owner.close()
        await expect(createSqliteStorage(options)).rejects.toThrow('已有 Host')
        expect(
          await second.persistence.write(
            { ...factoryScope, hostEpoch: next.hostEpoch },
            write,
          ),
        ).toMatchObject({ status: 'committed' })
      } finally {
        await second.owner.close()
      }
    } finally {
      await first.owner.close()
    }
  })
})

test('旧 Host 未交接时保留其文件日志模式', async () => {
  await withFactoryPath(async (path) => {
    const options = factoryOptions(path)
    const first = await createSqliteStorage({
      ...options,
      journalMode: 'delete',
    })
    try {
      await expect(
        createSqliteStorage({ ...options, hostEpoch: 'next-host' }),
      ).rejects.toThrow('已有 Host')
      const inspected = new Database(path, { readonly: true })
      try {
        expect(inspected.query('PRAGMA journal_mode').get()).toEqual({
          journal_mode: 'delete',
        })
      } finally {
        inspected.close()
      }
    } finally {
      await first.owner.close()
    }
    // 确认原 Host 释放后，新 Host 仍可使用明确请求的 WAL。
    const second = await createSqliteStorage({
      ...options,
      hostEpoch: 'next-host',
    })
    try {
      const inspected = new Database(path, { readonly: true })
      try {
        expect(inspected.query('PRAGMA journal_mode').get()).toEqual({
          journal_mode: 'wal',
        })
      } finally {
        inspected.close()
      }
    } finally {
      await second.owner.close()
    }
  })
})

test('取得 Host 后切换日志遇到读锁，启动失败仍释放本次授予', async () => {
  await withFactoryPath(async (path) => {
    const options = factoryOptions(path)
    const first = await createSqliteStorage(options)
    await first.owner.close()
    const reader = new Database(path, { readonly: true })
    try {
      reader.query('BEGIN').run()
      reader.query('SELECT generation FROM harness_host_ownership').get()
      await expect(
        createSqliteStorage({ ...options, journalMode: 'delete' }),
      ).rejects.toThrow(/lock|日志模式/i)
    } finally {
      reader.close()
    }
    const next = await createSqliteStorage(options)
    await next.owner.close()
  })
})

test('释放 Host 遇到真实 SQLite 写锁时关闭失败且持续停止接纳', async () => {
  await withFactoryPath(async (path) => {
    const options = factoryOptions(path)
    const storage = await createSqliteStorage(options)
    const blocker = await openSqliteConnection(options)
    try {
      blocker.db.query('BEGIN IMMEDIATE').run()
      const closing = storage.owner.close()
      expect(await rejectionOf(closing)).toBeInstanceOf(Error)
      expect(storage.owner.close()).toBe(closing)
      await expect(
        storage.persistence.read(factoryScope, async () => null),
      ).rejects.toMatchObject({ reason: 'closed' })
    } finally {
      if (blocker.db.inTransaction) blocker.db.query('ROLLBACK').run()
      blocker.close()
    }
    await expect(createSqliteStorage(options)).rejects.toThrow('已有 Host')
    const recovered = await createSqliteStorage({
      ...options,
      verifyPreviousHost: async () => true,
    })
    await recovered.owner.close()
  })
})

async function openLease(capacity: number) {
  const connection = await openSqliteConnection({
    path: ':memory:',
    journalMode: 'wal',
    busyTimeoutMs: 0,
  })
  const { db } = connection
  const lease = createConnectionLease(connection, capacity)
  return {
    db,
    lease,
    async close() {
      await lease.stopAndDrain()
      if (db.inTransaction) db.query('ROLLBACK').run()
      connection.close()
    },
  }
}

test('同一租约跨 await 重入立即失败，租约结束后派生任务仍能正常读取', async () => {
  const { persistence, owner } = await createSqliteStorage(
    factoryOptions(':memory:'),
  )
  const later = deferred()
  let detached: Promise<number> | undefined
  const neverRun = mock(async () => 0)
  try {
    const result = await persistence.write(factoryScope, async () => {
      detached = later.promise.then(() =>
        persistence.read(factoryScope, async () => 42),
      )
      await Promise.resolve()
      // 旧实现会一直等自己的连接，用下一轮取消使回归断言可退出。
      const controller = new AbortController()
      const timer = setImmediate(() =>
        controller.abort(new Error('内层操作仍在排队')),
      )
      try {
        await expect(
          persistence.read(factoryScope, neverRun, controller),
        ).rejects.toThrow('重入')
        const nested = await persistence.write(
          factoryScope,
          async () => {
            await neverRun()
            return { action: 'commit', value: null }
          },
          controller,
        )
        expect(nested).toMatchObject({
          status: 'failed',
          cause: { message: expect.stringContaining('重入') },
        })
      } finally {
        clearImmediate(timer)
      }
      return { action: 'rollback', value: null }
    })
    expect(result.status).toBe('rolled-back')
    expect(neverRun).not.toHaveBeenCalled()
    later.resolve()
    expect(await detached).toBe(42)
  } finally {
    later.resolve()
    await detached
    await owner.close()
  }
})

test('读写按 FIFO 执行，等写回调跨 await 提交后才交出连接', async () => {
  const { lease, close } = await openLease(2)
  const work = deferred()
  const cleanup = deferred()
  const started = deferred()
  const cleaning = deferred()
  const order: string[] = []
  const writer = lease.run(async (db) => {
    order.push('write')
    db.query('BEGIN IMMEDIATE').run()
    db.query('CREATE TABLE records (value INTEGER)').run()
    db.query('INSERT INTO records VALUES (42)').run()
    started.resolve()
    try {
      await work.promise
    } finally {
      cleaning.resolve()
      await cleanup.promise
      db.query('COMMIT').run()
      order.push('commit')
    }
  })
  const firstRead = lease.run((db) => {
    order.push('first read')
    expect(db.inTransaction).toBe(false)
    return db.query('SELECT value FROM records').get()
  })
  const secondRead = lease.run(() => {
    order.push('second read')
  })
  const results = Promise.allSettled([writer, firstRead, secondRead])
  try {
    await started.promise
    expect(order).toEqual(['write'])
    work.resolve()
    await cleaning.promise
    expect(order).toEqual(['write'])
    cleanup.resolve()
    expect(await results).toEqual([
      { status: 'fulfilled', value: undefined },
      { status: 'fulfilled', value: { value: 42n } },
      { status: 'fulfilled', value: undefined },
    ])
    expect(order).toEqual(['write', 'commit', 'first read', 'second read'])
  } finally {
    work.resolve()
    cleanup.resolve()
    await close()
  }
})

test('普通 SQLite 等待位满时仍接纳控制，连续四个控制请求后让普通读取继续', async () => {
  const { lease, close } = await openLease(1)
  const held = deferred()
  const order: string[] = []
  const active = lease.run(() => held.promise)
  const ordinary = lease.run(() => {
    order.push('ordinary')
  })
  const priority = { priority: 'control' } as const
  const completed = deferred()
  const control = (index: number) => {
    order.push(String(index))
    if (index === 5) completed.resolve()
    // 新控制请求来自外部调用链，以免测试制造同一个事务重入。
    if (index < 4) continuations[index - 1]?.resolve()
  }
  const continuations = [deferred(), deferred(), deferred()]
  const more = continuations.map((gate, index) =>
    gate.promise.then(() => lease.run(() => control(index + 3), priority)),
  )
  function cleanupContinuations() {
    for (const gate of continuations) gate.resolve()
  }
  const first = lease.run(() => control(1), priority)
  const second = lease.run(() => control(2), priority)
  try {
    await expect(lease.run(() => {}, priority)).rejects.toMatchObject({
      reason: 'capacity',
    })
    await expect(lease.run(() => {})).rejects.toMatchObject({
      reason: 'capacity',
    })
    held.resolve()
    await Promise.all([active, ordinary, first, second])
    await Promise.all(more)
    await completed.promise
    expect(order).toEqual(['1', '2', '3', '4', 'ordinary', '5'])
  } finally {
    held.resolve()
    cleanupContinuations()
    await close()
    await Promise.allSettled(more)
  }
})

test('排队取消原样返回原因并立即腾出容量，回调不会运行', async () => {
  const { lease, close } = await openLease(1)
  const held = deferred()
  const controller = new AbortController()
  const { signal } = controller
  const work = mock(() => 'started')
  const reason = new Error('等待者已取消')
  // 真实取消仍能到达租用器，手工派发的事件则不能误取消操作。
  signal.addEventListener('abort', (event) => event.stopImmediatePropagation())
  const heldOperation = lease.run(() => held.promise)
  const cancelled = rejectionOf(lease.run(work, { signal }))
  try {
    signal.dispatchEvent(new Event('abort'))
    await expect(lease.run(work)).rejects.toMatchObject({ reason: 'capacity' })
    controller.abort(reason)
    const replacement = lease.run(() => 'replacement')
    expect(await cancelled).toBe(reason)
    held.resolve()
    await expect(replacement).resolves.toBe('replacement')
    expect(work).not.toHaveBeenCalled()
  } finally {
    held.resolve()
    await close()
    await heldOperation
  }
})

test('交接后且回调开始前的取消不会占住连接', async () => {
  const { lease, close } = await openLease(1)
  const started = deferred()
  const held = deferred()
  const controller = new AbortController()
  const work = mock(() => 'started')
  const reason = new Error('交接时取消')
  const active = lease.run(() => {
    started.resolve()
    return held.promise
  })
  const cancelled = rejectionOf(lease.run(work, { signal: controller.signal }))
  try {
    await started.promise
    held.resolve()
    await Promise.resolve()
    // 当前连接已转交，等待位可以再次使用。交接后的回调仍须复查取消信号。
    const next = lease.run(() => 'next')
    controller.abort(reason)
    expect(await cancelled).toBe(reason)
    await expect(next).resolves.toBe('next')
    expect(work).not.toHaveBeenCalled()
  } finally {
    held.resolve()
    await close()
    await active
  }
})

test('停机同步拒绝等待者，执行中的事务仍可收尾并保留结果', async () => {
  const { db, lease, close } = await openLease(1)
  const started = deferred()
  const commit = deferred()
  const controller = new AbortController()
  const neverRun = mock(() => {})
  const active = lease.run(
    async (db) => {
      db.query('BEGIN IMMEDIATE').run()
      db.query('CREATE TABLE committed (value INTEGER)').run()
      started.resolve()
      await commit.promise
      db.query('COMMIT').run()
      return 'committed'
    },
    { signal: controller.signal },
  )
  const refused = rejectionOf(lease.run(neverRun))
  try {
    await started.promise
    const drain = lease.stopAndDrain()
    expect(lease.stopAndDrain()).toBe(drain)
    let drained = false
    void drain.then(() => {
      drained = true
    })
    controller.abort()
    expect(await refused).toMatchObject({ reason: 'closed' })
    await expect(lease.run(neverRun)).rejects.toMatchObject({
      reason: 'closed',
    })
    expect(drained).toBe(false)
    expect(db.inTransaction).toBe(true)
    commit.resolve()
    await expect(active).resolves.toBe('committed')
    await drain
    expect(drained).toBe(true)
    expect(neverRun).not.toHaveBeenCalled()
    expect(db.query('SELECT * FROM committed').all()).toEqual([])
  } finally {
    commit.resolve()
    await close()
  }
})

test('零容量仍允许空闲租用，停机拒绝已预留但尚未开始的回调', async () => {
  const { lease, close } = await openLease(0)
  try {
    await expect(lease.run(() => 'idle')).resolves.toBe('idle')
    const work = mock(() => {})
    const first = rejectionOf(lease.run(work))
    const busy = rejectionOf(lease.run(work))
    const drain = lease.stopAndDrain()
    expect(await first).toMatchObject({ reason: 'closed' })
    expect(await busy).toMatchObject({ reason: 'capacity' })
    await drain
    expect(work).not.toHaveBeenCalled()
  } finally {
    await close()
  }
})

test('保留回调异常，后续租用拒绝接手尚未结束的事务', async () => {
  const { db, lease, close } = await openLease(0)
  const failure = new Error('回调失败')
  const next = mock(() => 'ready')
  try {
    await expect(
      lease.run((db) => {
        db.query('BEGIN IMMEDIATE').run()
        throw failure
      }),
    ).rejects.toBe(failure)
    await expect(lease.run(next)).rejects.toThrow('连接仍有未结束的事务')
    expect(next).not.toHaveBeenCalled()
    db.query('ROLLBACK').run()
    await expect(lease.run(next)).resolves.toBe('ready')
  } finally {
    await close()
  }
})
