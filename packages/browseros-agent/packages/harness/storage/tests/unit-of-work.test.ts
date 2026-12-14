/** 验证事务上下文和 SQLite 事务协调，仓储以最小夹具接入。 */
import { expect, mock, spyOn, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type {
  PersistenceDecision,
  PersistenceReadView,
  PersistenceTransaction,
} from '@browseros/harness-core-api/ports/persistence'
import {
  type Thread,
  ThreadSchema,
} from '@browseros/harness-protocol/app/thread'
import type { StorageAccessResolver } from '../src/api'
import { openSqliteConnection } from '../src/sqlite/connection'
import { createConnectionLease } from '../src/sqlite/connection-lease'
import { acquireSqliteHostOwnership } from '../src/sqlite/host-ownership'
import { migrateSqliteStorage } from '../src/sqlite/migrate'
import { withSqliteTransactionContext } from '../src/sqlite/transaction-context'
import { createSqliteUnitOfWork } from '../src/sqlite/unit-of-work'

test('回调返回后立即拒绝旧句柄，已发起的操作完成后才交出结果', async () => {
  const callback = Promise.withResolvers<string>()
  const gate = Promise.withResolvers<void>()
  const calls: string[] = []
  let read!: () => Promise<number>
  const result = withSqliteTransactionContext(({ run }) => {
    read = () => run(() => calls.push('read'))
    void run(async () => {
      calls.push('start')
      await gate.promise
      calls.push('end')
    })
    return callback.promise
  }).then((value) => {
    calls.push('returned')
    return value
  })

  expect(await read()).toBe(2)
  callback.resolve('已物化')
  await callback.promise
  try {
    await expect(read()).rejects.toThrow('事务回调已结束')
    expect(calls).toEqual(['start', 'read'])
  } finally {
    gate.resolve()
  }
  expect(await result).toBe('已物化')
  expect(calls).toEqual(['start', 'read', 'end', 'returned'])
  await expect(read()).rejects.toThrow('事务回调已结束')
})

test('捕获 SQLite 约束错误后请求提交，协调层仍收到原始失败并可完整回滚', async () => {
  const connection = await openSqliteConnection({
    path: ':memory:',
    journalMode: 'wal',
    busyTimeoutMs: 0,
  })
  const { db } = connection
  let insert!: (id: number) => Promise<void>
  let constraint: unknown
  try {
    db.query('CREATE TABLE entries (id INTEGER PRIMARY KEY)').run()
    const add = db.query('INSERT INTO entries (id) VALUES (?)')
    const rows = db.query('SELECT id FROM entries')
    db.query('BEGIN IMMEDIATE').run()
    const decision = withSqliteTransactionContext(async ({ run }) => {
      insert = (id) =>
        run(() => {
          add.run(id)
        })
      await insert(1)
      expect(await run(() => rows.all())).toEqual([{ id: 1n }])
      await insert(1).catch((cause: unknown) => {
        constraint = cause
      })
      expect(constraint).toMatchObject({ code: 'SQLITE_CONSTRAINT_PRIMARYKEY' })
      await expect(insert(2)).rejects.toBe(constraint)
      return {
        action: 'commit',
        value: 1,
      } satisfies PersistenceDecision<number>
    })
    // 模拟协调层的提交点，用真实行验证被捕获的异常仍然阻止提交。
    const outcome = await decision.then(
      () => {
        db.query('COMMIT').run()
      },
      (cause: unknown) => {
        db.query('ROLLBACK').run()
        return cause
      },
    )
    expect(outcome).toBe(constraint)
    expect(rows.all()).toEqual([])

    // 同一连接开始下一次事务后，旧句柄仍然失效。
    db.query('BEGIN IMMEDIATE').run()
    await withSqliteTransactionContext(async ({ run }) => {
      await expect(insert(3)).rejects.toThrow('事务回调已结束')
      await run(() => add.run(4))
    })
    db.query('COMMIT').run()
    expect(rows.all()).toEqual([{ id: 4n }])
  } finally {
    if (db.inTransaction) db.query('ROLLBACK').run()
    connection.close()
  }
})

test('先登记的微任务也不能在回调决定落定后发起新操作', async () => {
  const callback = Promise.withResolvers<string>()
  const sql = mock(() => 1)
  let leaked!: () => Promise<number>
  // 此反应比上下文的 await 先登记，会先于其 finally 执行。
  const late = callback.promise.then(() => leaked())
  const result = withSqliteTransactionContext(({ run }) => {
    leaked = () => run(sql)
    return callback.promise
  })
  callback.resolve('commit')
  await expect(late).rejects.toThrow('事务回调已结束')
  expect(sql).not.toHaveBeenCalled()
  expect(await result).toBe('commit')
})

test('同步抛出 undefined 会立即阻止同一调用栈的后续操作', async () => {
  const next = mock(() => 1)
  const result = withSqliteTransactionContext(async ({ run }) => {
    void run(() => {
      throw undefined
    })
    const [later] = await Promise.allSettled([run(next)])
    expect(later).toEqual({ status: 'rejected', reason: undefined })
    return 'commit'
  })
  expect(await Promise.allSettled([result])).toEqual([
    { status: 'rejected', reason: undefined },
  ])
  expect(next).not.toHaveBeenCalled()
})

test('未等待的异步操作依次失败，排空保留首个原因并等待余下操作', async () => {
  const first = Promise.withResolvers<void>()
  const second = Promise.withResolvers<void>()
  const cause = new Error('首次仓储失败')
  const result = withSqliteTransactionContext(async ({ run }) => {
    void run(() => first.promise)
    void run(() => second.promise)
    return 'commit'
  })
  const outcome = result.catch((error: unknown) => error)
  first.reject(cause)
  // 让首个拒绝的所有微任务执行完，再观察仍未放行的同批操作。
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(Bun.peek.status(result)).toBe('pending')
  second.reject(new Error('另一个仓储失败'))
  expect(await outcome).toBe(cause)
})

test('业务回调抛错也会封闭句柄、排空在途操作并保留回调异常', async () => {
  const gate = Promise.withResolvers<void>()
  const cause = new Error('业务回调失败')
  const cleanup = mock(() => {})
  let leaked!: () => Promise<void>
  const result = withSqliteTransactionContext(({ run }) => {
    leaked = () => run(cleanup)
    void run(async () => {
      await gate.promise
      cleanup()
      throw new Error('收尾期间的仓储失败')
    })
    throw cause
  })
  const outcome = result.catch((error: unknown) => {
    expect(cleanup).toHaveBeenCalledTimes(1)
    return error
  })
  try {
    await expect(leaked()).rejects.toThrow('事务回调已结束')
    expect(cleanup).not.toHaveBeenCalled()
  } finally {
    gate.resolve()
  }
  expect(await outcome).toBe(cause)
})

const writeScope = {
  access: 'write',
  hostEpoch: 'host-1',
  principal: { profileId: 'profile-1', subjectId: 'subject' },
  authorization: { scopeId: 'scope', policyRevision: 'policy' },
} as const
const readScope = { ...writeScope, access: 'read' } as const
const thread: Thread = {
  profileId: writeScope.principal.profileId,
  threadId: 'thread-1',
  agentDefinitionId: 'agent',
  driver: 'native-loop',
  title: '',
  archived: false,
  origin: { type: 'root' },
  createdAt: 1,
  updatedAt: 1,
}

type Dependencies = Parameters<typeof createSqliteUnitOfWork>[0]

/** 测试仓储只实现本组使用的方法，所有 SQL 均由真实 SQLite 执行。 */
async function unused(): Promise<never> {
  throw new Error('测试不消费此仓储方法')
}

const createReadView: Dependencies['createReadView'] = (
  db,
  scope,
  { run },
) => ({
  projectorVersion: 1,
  events: { read: unused },
  threads: {
    read: (threadId) =>
      run(() => {
        const filter = scope.whereThread(threadId)
        const row = db
          .query<{ data: string }, string[]>(
            `SELECT data FROM entries WHERE ${filter.sql}`,
          )
          .get(...filter.bindings)
        return (
          row && {
            thread: ThreadSchema.parse(JSON.parse(row.data)),
            activeTurnId: null,
            throughSeq: 0,
          }
        )
      }),
    list: unused,
  },
  turns: { read: unused },
  items: { read: unused, history: unused },
  admissions: { find: unused },
  // 本用例不访问私有模型记录。
  modelAttempts: { read: unused, history: unused, remainingBudget: unused },
  contextCompactions: { read: unused, list: unused },
  toolInvocations: { read: unused, evidence: unused },
  toolApprovals: { read: unused },
  checkpoints: { latest: unused },
})

async function openUnit(
  overrides: Partial<
    Pick<Dependencies, 'resolveAccess' | 'createReadView'>
  > = {},
  path = ':memory:',
) {
  const connection = await openSqliteConnection({
    path,
    journalMode: 'wal',
    busyTimeoutMs: 0,
  })
  try {
    const { db } = connection
    migrateSqliteStorage(connection)
    db.query(
      'CREATE TABLE entries (profile_id TEXT, thread_id TEXT, data TEXT, PRIMARY KEY(profile_id, thread_id))',
    ).run()
    const hostOwnership = await acquireSqliteHostOwnership(
      connection,
      writeScope.hostEpoch,
    )
    const lease = createConnectionLease(connection, 2)
    const resolveAccess: StorageAccessResolver = async () => ({
      type: 'profile',
    })
    const validateCommit = mock<
      ReturnType<Dependencies['createWriteView']>['validateCommit']
    >(() => [])
    const unit = createSqliteUnitOfWork({
      lease,
      hostOwnership,
      resolveAccess,
      createReadView,
      createWriteView(db, scope, context) {
        const view = createReadView(db, scope, context)
        return {
          validateCommit,
          transaction: {
            ...view,
            threads: {
              ...view.threads,
              insert: (value) =>
                context.run(() => {
                  scope.assertThreadWrite(value.profileId, value.threadId)
                  db.query('INSERT INTO entries VALUES (?, ?, ?)').run(
                    value.profileId,
                    value.threadId,
                    JSON.stringify(value),
                  )
                }),
              save: unused,
            },
            events: { ...view.events, append: unused },
            turns: { ...view.turns, insert: unused, save: unused },
            items: { ...view.items, insert: unused, save: unused },
            admissions: { ...view.admissions, insert: unused },
            // 本用例不访问私有模型记录。
            modelAttempts: {
              read: unused,
              history: unused,
              remainingBudget: unused,
              admit: unused,
              settle: unused,
            },
            contextCompactions: { read: unused, list: unused, insert: unused },
            toolInvocations: {
              read: unused,
              evidence: unused,
              admit: unused,
              advance: unused,
              claim: unused,
              withinDispatchBudget: unused,
              retain: unused,
            },
            toolApprovals: {
              read: unused,
              insert: unused,
              decide: unused,
              close: unused,
            },
            checkpoints: { ...view.checkpoints, insert: unused },
          },
        }
      },
      ...overrides,
    })
    return {
      unit,
      db,
      hostOwnership,
      validateCommit,
      async close() {
        await lease.stopAndDrain()
        if (db.inTransaction) db.query('ROLLBACK').run()
        connection.close()
      },
    }
  } catch (error) {
    connection.close()
    throw error
  }
}

test('提交边界外部授权变化时回滚暂存写入', async () => {
  const { unit, db, validateCommit, close } = await openUnit()
  let current = true
  try {
    validateCommit.mockImplementationOnce(() => {
      current = false
      return []
    })
    const result = await unit.write(writeScope, async (tx) => {
      await tx.threads.insert(thread)
      return {
        action: 'commit',
        value: '已记录',
        checkCommit: () => {
          expect(db.inTransaction).toBe(true)
          expect(validateCommit).toHaveBeenCalledTimes(1)
          return current ? undefined : { value: '原授予撤回' }
        },
      }
    })
    expect(result).toEqual({
      status: 'rolled-back',
      value: '原授予撤回',
      events: [],
    })
    expect(
      await unit.read(readScope, (view) => view.threads.read(thread.threadId)),
    ).toBeNull()
  } finally {
    await close()
  }
})

test('统一入口读到事务内暂存记录，主动回滚跳过校验，提交才发布结果', async () => {
  const { unit, validateCommit, close } = await openUnit()
  let leaked!: PersistenceReadView['threads']['read']
  try {
    const rolledBack = await unit.write(writeScope, async (tx) => {
      await tx.threads.insert(thread)
      expect(await tx.threads.read(thread.threadId)).toMatchObject({ thread })
      leaked = tx.threads.read
      return { action: 'rollback', value: '业务拒绝' }
    })
    expect(rolledBack).toEqual({
      status: 'rolled-back',
      value: '业务拒绝',
      events: [],
    })
    expect(validateCommit).not.toHaveBeenCalled()
    expect(
      await unit.read(readScope, (view) => view.threads.read(thread.threadId)),
    ).toBeNull()
    const committed = await unit.write(writeScope, async (tx) => {
      void tx.threads.insert(thread)
      await expect(leaked(thread.threadId)).rejects.toThrow('事务回调已结束')
      return { action: 'commit', value: thread.threadId }
    })
    expect(committed).toEqual({
      status: 'committed',
      value: thread.threadId,
      events: [],
    })
    expect(validateCommit).toHaveBeenCalledTimes(1)
    expect(
      await unit.read(readScope, (view) => view.threads.read(thread.threadId)),
    ).toMatchObject({ thread })
  } finally {
    await close()
  }
})

test('read 即使收到写入范围，也拒绝读视图中误放的 DML', async () => {
  const { unit, db, close } = await openUnit({
    createReadView(db, scope, context) {
      const view = createReadView(db, scope, context)
      return {
        ...view,
        threads: {
          ...view.threads,
          read: () =>
            context.run(() => {
              db.query('DELETE FROM entries').run()
              return null
            }),
        },
      }
    },
  })
  try {
    await expect(
      unit.read(writeScope, (view) => view.threads.read(thread.threadId)),
    ).rejects.toMatchObject({ code: 'SQLITE_READONLY' })
    expect(db.inTransaction).toBe(false)
    expect(
      await unit.write(writeScope, async (tx) => {
        await tx.threads.insert(thread)
        return { action: 'commit', value: undefined }
      }),
    ).toMatchObject({ status: 'committed' })
    await expect(
      unit.read(readScope, (view) => view.threads.read(thread.threadId)),
    ).rejects.toMatchObject({ code: 'SQLITE_READONLY' })
  } finally {
    await close()
  }
})

test('另一条 WAL 连接提交后，已开始的读取仍使用同一快照', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'harness-unit-'))
  const path = join(directory, 'snapshot.sqlite')
  try {
    const { unit, close } = await openUnit({}, path)
    try {
      const other = await openSqliteConnection({
        path,
        journalMode: 'wal',
        busyTimeoutMs: 0,
      })
      try {
        await unit.read(readScope, async (view) => {
          expect(await view.threads.read(thread.threadId)).toBeNull()
          other.db
            .query('INSERT INTO entries VALUES (?, ?, ?)')
            .run(thread.profileId, thread.threadId, JSON.stringify(thread))
          expect(await view.threads.read(thread.threadId)).toBeNull()
        })
        expect(
          await unit.read(readScope, (view) =>
            view.threads.read(thread.threadId),
          ),
        ).toMatchObject({ thread })
      } finally {
        other.close()
      }
    } finally {
      await close()
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('排队时固定授权入参，授权拒绝和旧 Host 均在回调前失败', async () => {
  const held = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  const deny = new Error('授权已撤销')
  const resolveAccess = mock<StorageAccessResolver>(async (scope) => {
    if (scope.principal.profileId !== thread.profileId) throw deny
    return { type: 'profile' }
  })
  const { unit, hostOwnership, close } = await openUnit({ resolveAccess })
  try {
    const reading = unit.read(readScope, () => {
      started.resolve()
      return held.promise
    })
    await started.promise
    const mutable = {
      ...writeScope,
      principal: { ...writeScope.principal, profileId: 'denied' },
    }
    const work = mock(async () => ({ action: 'commit' as const, value: null }))
    const queued = unit.write(mutable, work)
    mutable.principal.profileId = thread.profileId
    expect(resolveAccess).toHaveBeenCalledTimes(1)
    held.resolve()
    await reading
    expect(await queued).toEqual({ status: 'failed', cause: deny })
    expect(hostOwnership.release()).toBe(true)
    expect(await unit.write(writeScope, work)).toMatchObject({
      status: 'failed',
    })
    expect(work).not.toHaveBeenCalled()
  } finally {
    held.resolve()
    await close()
  }
})

test('仓储失败、校验失败和提交前取消都撤销暂存记录', async () => {
  const { unit, db, validateCommit, close } = await openUnit()
  try {
    const poisoned = await unit.write(writeScope, async (tx) => {
      await tx.threads.insert(thread)
      await tx.threads.insert(thread).catch(() => {})
      return { action: 'commit', value: '不会发布' }
    })
    expect(poisoned).toMatchObject({
      status: 'failed',
      cause: { code: 'SQLITE_CONSTRAINT_PRIMARYKEY' },
    })
    expect(validateCommit).not.toHaveBeenCalled()

    const invalid = new Error('一致性校验失败')
    validateCommit.mockImplementationOnce(() => {
      throw invalid
    })
    const work = mock(async (tx: PersistenceTransaction) => {
      await tx.threads.insert(thread)
      return { action: 'commit' as const, value: null }
    })
    expect(await unit.write(writeScope, work)).toEqual({
      status: 'failed',
      cause: invalid,
    })

    const abort = new AbortController()
    const reason = new Error('提交前取消')
    validateCommit.mockImplementationOnce(() => {
      abort.abort(reason)
      return []
    })
    expect(
      await unit.write(writeScope, work, { signal: abort.signal }),
    ).toEqual({ status: 'failed', cause: reason })
    expect(work).toHaveBeenCalledTimes(2)
    expect(db.query('SELECT * FROM entries').all()).toEqual([])
    expect(db.inTransaction).toBe(false)
  } finally {
    await close()
  }
})

test('真实 COMMIT 因延迟外键失败时，成功回滚即确认未提交', async () => {
  const { unit, db, close } = await openUnit()
  try {
    db.query('CREATE TABLE parent (id INTEGER PRIMARY KEY)').run()
    db.query(
      'CREATE TABLE child (parent_id REFERENCES parent(id) DEFERRABLE INITIALLY DEFERRED)',
    ).run()
    const outcome = await unit.write(writeScope, async (tx) => {
      await tx.threads.insert(thread)
      db.query('INSERT INTO child VALUES (1)').run()
      return { action: 'commit', value: null }
    })
    expect(outcome).toMatchObject({
      status: 'failed',
      cause: { code: 'SQLITE_CONSTRAINT_FOREIGNKEY' },
    })
    expect(db.query('SELECT * FROM child').all()).toEqual([])
    expect(db.query('SELECT * FROM entries').all()).toEqual([])
    expect(db.inTransaction).toBe(false)
  } finally {
    await close()
  }
})

test('SQLite 自动回滚后，后续仓储操作无法落入自动提交模式', async () => {
  const { unit, db, close } = await openUnit()
  try {
    const outcome = await unit.write(writeScope, async (tx) => {
      await tx.threads.insert(thread)
      expect(() =>
        db
          .query('INSERT OR ROLLBACK INTO entries VALUES (?, ?, ?)')
          .run(thread.profileId, thread.threadId, '{}'),
      ).toThrow()
      expect(db.inTransaction).toBe(false)
      await expect(tx.threads.insert(thread)).rejects.toThrow('事务已提前结束')
      return { action: 'commit', value: null }
    })
    expect(outcome).toMatchObject({ status: 'failed' })
    expect(db.query('SELECT * FROM entries').all()).toEqual([])
  } finally {
    await close()
  }
})

test('提交后丢失确认返回未知，确认提交后的取消保持成功', async () => {
  const { unit, db, close } = await openUnit()
  const commit = db.query('COMMIT')
  const runCommit = commit.run.bind(commit)
  const hook = spyOn(commit, 'run')
  try {
    const cause = new Error('确认丢失')
    hook.mockImplementationOnce(() => {
      runCommit()
      throw cause
    })
    const work = mock(async (tx: PersistenceTransaction) => {
      await tx.threads.insert(thread)
      return { action: 'commit' as const, value: null }
    })
    expect(await unit.write(writeScope, work)).toEqual({
      status: 'indeterminate',
      cause,
    })
    expect(work).toHaveBeenCalledTimes(1)
    expect(
      await unit.read(readScope, (view) => view.threads.read(thread.threadId)),
    ).toMatchObject({ thread })

    const abort = new AbortController()
    hook.mockImplementationOnce(() => {
      const result = runCommit()
      abort.abort()
      return result
    })
    expect(
      await unit.write(
        writeScope,
        async () => ({ action: 'commit', value: '确认' }),
        { signal: abort.signal },
      ),
    ).toEqual({ status: 'committed', value: '确认', events: [] })
    expect(abort.signal.aborted).toBe(true)
  } finally {
    hook.mockRestore()
    await close()
  }
})
