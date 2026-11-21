/** 使用真实 SQLite 验证访问范围、写入资格和跨连接交接。 */
import { expect, mock, test } from 'bun:test'
import { mkdtemp, rm, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { StorageThreadAccess } from '../src/api'
import { resolveSqliteAccessScope } from '../src/sqlite/access-scope'
import {
  openSqliteConnection,
  type SqliteConnection,
} from '../src/sqlite/connection'
import { acquireSqliteHostOwnership } from '../src/sqlite/host-ownership'
import { migrateSqliteStorage } from '../src/sqlite/migrate'

const profileId = "profile'O"
const otherProfile = 'other-profile'
const quotedThread = `Thread "'\\雪${String.fromCodePoint(0x1f642)}`

function requestScope(access: 'read' | 'write' = 'read') {
  return {
    hostEpoch: 'host-1',
    principal: { profileId, subjectId: 'subject-1' },
    authorization: { scopeId: 'scope-1', policyRevision: 'revision-1' },
    access,
  }
}

function fullProfile(): Promise<StorageThreadAccess> {
  return Promise.resolve({ type: 'profile' })
}

async function seedThreads() {
  const connection = await openSqliteConnection({
    path: ':memory:',
    journalMode: 'wal',
    busyTimeoutMs: 0,
  })
  try {
    migrateSqliteStorage(connection)
    const insert = connection.db.query(
      "INSERT INTO harness_threads VALUES (?, ?, 0, 'root', 0, 0, NULL, '{}')",
    )
    for (const [profile, thread] of [
      [profileId, quotedThread],
      [profileId, 'shared'],
      [profileId, 'private'],
      [profileId, 'Shared'],
      [otherProfile, 'shared'],
      [otherProfile, quotedThread],
      [otherProfile, 'other-only'],
    ] as const) {
      insert.run(profile, thread)
    }
    return connection
  } catch (error) {
    connection.close()
    throw error
  }
}

test('Profile 范围只列出本 Profile 的行，点查不会命中其他 Profile 的同名记录', async () => {
  const bound = await resolveSqliteAccessScope(fullProfile, requestScope())
  const { db, close } = await seedThreads()
  try {
    const all = bound.whereThreads('t')
    expect(
      db
        .query(
          `SELECT thread_id FROM harness_threads AS t WHERE ${all.sql} ORDER BY thread_id`,
        )
        .values(...all.bindings),
    ).toEqual([['Shared'], [quotedThread], ['private'], ['shared']])
    const one = bound.whereThread('shared')
    expect(
      db
        .query(`SELECT profile_id FROM harness_threads WHERE ${one.sql}`)
        .values(...one.bindings),
    ).toEqual([[profileId]])
    const absent = bound.whereThread('other-only')
    expect(
      db
        .query(`SELECT profile_id FROM harness_threads WHERE ${absent.sql}`)
        .get(...absent.bindings),
    ).toBeNull()
  } finally {
    close()
  }
})

test('显式 Thread 列表按原文匹配并限定 Profile，空列表在 SQL 中返回零行', async () => {
  const restricted = await resolveSqliteAccessScope(
    async () => ({
      type: 'threads',
      threadIds: ['shared', quotedThread, 'other-only'],
    }),
    requestScope(),
  )
  const empty = await resolveSqliteAccessScope(
    async () => ({ type: 'threads', threadIds: [] }),
    requestScope(),
  )
  const { db, close } = await seedThreads()
  try {
    const all = restricted.whereThreads()
    expect(
      db
        .query(
          `SELECT profile_id, thread_id FROM harness_threads WHERE ${all.sql} ORDER BY thread_id`,
        )
        .values(...all.bindings),
    ).toEqual([
      [profileId, quotedThread],
      [profileId, 'shared'],
    ])
    const none = empty.whereThreads()
    expect(
      db
        .query(`SELECT thread_id FROM harness_threads WHERE ${none.sql}`)
        .all(...none.bindings),
    ).toEqual([])
    expect(() => restricted.whereThread('Shared')).toThrow('超出授权范围')
    expect(() => empty.whereThread('shared')).toThrow('超出授权范围')
    expect(() => restricted.whereThreads('t.column')).toThrow('表别名无效')
  } finally {
    close()
  }
})

test('写入核对访问种类、新记录与目标归属，带范围的 UPDATE 只修改本 Profile', async () => {
  const read = await resolveSqliteAccessScope(fullProfile, requestScope())
  const write = await resolveSqliteAccessScope(
    async () => ({ type: 'threads', threadIds: ['shared', 'new-thread'] }),
    requestScope('write'),
  )
  expect(() => read.assertThreadWrite(profileId, 'shared')).toThrow(
    '超出授权写入范围',
  )
  expect(() => write.assertThreadWrite(otherProfile, 'shared')).toThrow(
    '超出授权写入范围',
  )
  expect(() => write.assertThreadWrite(profileId, 'unlisted-new')).toThrow(
    '超出授权范围',
  )
  expect(() => write.assertThreadWrite(profileId, 'new-thread')).not.toThrow()

  const { db, close } = await seedThreads()
  try {
    write.assertThreadWrite(profileId, 'shared')
    const condition = write.whereThread('shared')
    db.query(
      `UPDATE harness_threads SET archived = 1 WHERE ${condition.sql}`,
    ).run(...condition.bindings)
    expect(
      db
        .query('SELECT profile_id FROM harness_threads WHERE archived = 1')
        .values(),
    ).toEqual([[profileId]])
  } finally {
    close()
  }
})

test('解析前固定主体和选项，解析后固定 Thread 集合与 SQL 参数', async () => {
  const input = requestScope()
  const controller = new AbortController()
  const options = { signal: controller.signal }
  const threadIds = ['shared', 'private', 'shared']
  let finish!: () => void
  const held = new Promise<void>((resolve) => {
    finish = resolve
  })
  const pending = resolveSqliteAccessScope(
    async (scope, capturedOptions) => {
      await held
      expect(scope).toEqual(requestScope())
      expect(capturedOptions?.signal).toBe(controller.signal)
      expect(Object.isFrozen(scope.principal)).toBe(true)
      return { type: 'threads', threadIds }
    },
    input,
    options,
  )
  input.principal.profileId = otherProfile
  input.authorization.scopeId = 'new-scope'
  options.signal = new AbortController().signal
  finish()

  const bound = await pending
  threadIds.push('unlisted')
  expect(bound.threadAccess).toEqual({
    type: 'threads',
    threadIds: ['private', 'shared'],
  })
  expect(bound.whereThreads().bindings).toEqual([
    profileId,
    '["private","shared"]',
  ])
  expect(Object.isFrozen(bound.whereThreads().bindings)).toBe(true)
  expect(() => bound.whereThread('unlisted')).toThrow('超出授权范围')
})

test('同一范围每次重新核对，撤权后的请求原样返回权威拒绝', async () => {
  const input = requestScope()
  const revoked = new Error('当前权威已撤销访问')
  let allowed = true
  const resolver = mock(async () => {
    if (!allowed) throw revoked
    return { type: 'profile' } as const
  })
  await resolveSqliteAccessScope(resolver, input)
  allowed = false
  await expect(resolveSqliteAccessScope(resolver, input)).rejects.toBe(revoked)
  expect(resolver).toHaveBeenCalledTimes(2)
})

test('结构异常、带附加身份的决策及不可精确绑定的标识均被拒绝', async () => {
  const resolver = mock(fullProfile)
  const input = requestScope()
  const getter = mock(() => 'hidden-profile')
  Object.defineProperty(input.principal, 'profileId', { get: getter })
  await expect(resolveSqliteAccessScope(resolver, input)).rejects.toThrow()
  expect(getter).not.toHaveBeenCalled()
  expect(resolver).not.toHaveBeenCalled()

  for (const decision of [
    { type: 'profile', profileId: otherProfile },
    { type: 'threads', threadIds: [123] },
    { type: 'threads', threadIds: ['a\uD800b'] },
  ]) {
    await expect(
      resolveSqliteAccessScope(
        async () => decision as StorageThreadAccess,
        requestScope(),
      ),
    ).rejects.toThrow()
  }
  const malformed = requestScope()
  malformed.principal.profileId = 'prefix\0suffix'
  await expect(resolveSqliteAccessScope(resolver, malformed)).rejects.toThrow(
    '记录标识',
  )
  expect(resolver).not.toHaveBeenCalled()
  const bound = await resolveSqliteAccessScope(fullProfile, requestScope())
  expect(() => bound.whereThread('a\uD800b')).toThrow('记录标识')
})

test('解析前已取消时跳过权威调用，解析途中取消时丢弃迟到的允许决定', async () => {
  const controller = new AbortController()
  const reason = new Error('操作取消')
  const resolver = mock(fullProfile)
  const pending = resolveSqliteAccessScope(resolver, requestScope(), {
    signal: controller.signal,
  })
  controller.abort(reason)
  await expect(pending).rejects.toBe(reason)
  await expect(
    resolveSqliteAccessScope(resolver, requestScope(), {
      signal: controller.signal,
    }),
  ).rejects.toBe(reason)
  expect(resolver).toHaveBeenCalledTimes(1)
})

/** 两条独立连接访问同一文件，清理仅处置测试取得的资源。 */
async function withHostConnections(
  work: (first: SqliteConnection, second: SqliteConnection) => Promise<void>,
): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'harness-host-'))
  const path = join(directory, 'harness.sqlite')
  const options = { path, journalMode: 'wal', busyTimeoutMs: 0 } as const
  try {
    const first = await openSqliteConnection(options)
    try {
      migrateSqliteStorage(first)
      const second = await openSqliteConnection(options)
      try {
        await work(first, second)
      } finally {
        if (second.db.inTransaction) second.db.query('ROLLBACK').run()
        second.close()
      }
    } finally {
      if (first.db.inTransaction) first.db.query('ROLLBACK').run()
      first.close()
    }
  } finally {
    await rm(path, { force: true })
    await rmdir(directory)
  }
}

test('相同 hostEpoch 不能借用既有资格，也不能在释放重领后写入或释放', async () => {
  await withHostConnections(async (first, second) => {
    const scope = requestScope('write')
    const owner = await acquireSqliteHostOwnership(first, scope.hostEpoch)
    await expect(
      acquireSqliteHostOwnership(second, scope.hostEpoch),
    ).rejects.toThrow('已有 Host 持有写入资格')
    expect(() => owner.beginWrite(second.db, scope)).toThrow('连接不匹配')
    expect(() => owner.beginWrite(first.db, requestScope())).toThrow(
      '范围与当前 Host 不匹配',
    )
    expect(() =>
      owner.beginWrite(first.db, { ...scope, hostEpoch: 'unknown-host' }),
    ).toThrow('范围与当前 Host 不匹配')
    expect(first.db.inTransaction).toBe(false)
    expect(second.db.inTransaction).toBe(false)

    expect(owner.release()).toBe(true)
    const successor = await acquireSqliteHostOwnership(second, scope.hostEpoch)
    expect(() => owner.beginWrite(first.db, scope)).toThrow('资格已失效')
    expect(first.db.inTransaction).toBe(false)
    expect(owner.release()).toBe(false)
    successor.beginWrite(second.db, scope)
    second.db.query('COMMIT').run()
    expect(successor.release()).toBe(true)
  })
})

test('可信核验通过后仍须等待旧写事务结束，交接后只有新 Host 可写', async () => {
  await withHostConnections(async (first, second) => {
    const oldScope = requestScope('write')
    const newScope = { ...oldScope, hostEpoch: 'host-2' }
    const owner = await acquireSqliteHostOwnership(first, oldScope.hostEpoch)
    await expect(
      acquireSqliteHostOwnership(second, newScope.hostEpoch, async () => false),
    ).rejects.toThrow('隔离未获可信确认')
    const verify = mock(async () => true)
    owner.beginWrite(first.db, oldScope)
    first.db
      .query(
        "INSERT INTO harness_threads VALUES ('p','before',0,'root',0,0,NULL,'{}')",
      )
      .run()

    await expect(
      acquireSqliteHostOwnership(second, newScope.hostEpoch, verify),
    ).rejects.toMatchObject({ code: 'SQLITE_BUSY' })
    expect(first.db.inTransaction).toBe(true)
    expect(second.db.inTransaction).toBe(false)
    first.db.query('COMMIT').run()

    const successor = await acquireSqliteHostOwnership(
      second,
      newScope.hostEpoch,
      verify,
    )
    expect(verify).toHaveBeenCalledWith({
      hostEpoch: oldScope.hostEpoch,
      generation: 1n,
    })
    expect(() => owner.beginWrite(first.db, oldScope)).toThrow('资格已失效')
    expect(owner.release()).toBe(false)
    successor.beginWrite(second.db, newScope)
    second.db
      .query(
        "INSERT INTO harness_threads VALUES ('p','after',0,'root',0,0,NULL,'{}')",
      )
      .run()
    second.db.query('COMMIT').run()
    expect(
      first.db
        .query('SELECT thread_id FROM harness_threads ORDER BY thread_id')
        .values(),
    ).toEqual([['after'], ['before']])
    expect(successor.release()).toBe(true)
  })
})

test('旧 Host 核验等待期间允许交接，迟到的核验不能覆盖新代次', async () => {
  await withHostConnections(async (first, second) => {
    const scope = requestScope('write')
    const owner = await acquireSqliteHostOwnership(first, scope.hostEpoch)
    let finish!: (approved: boolean) => void
    const proof = new Promise<boolean>((resolve) => {
      finish = resolve
    })
    const attempted = acquireSqliteHostOwnership(
      second,
      'contending-host',
      (previous) => {
        expect(previous).toEqual({ hostEpoch: scope.hostEpoch, generation: 1n })
        expect(Object.isFrozen(previous)).toBe(true)
        expect(second.db.inTransaction).toBe(false)
        return proof
      },
    )
    // 同步注册观察，之后再释放核验，避免断言挡住交接操作。
    const rejected = attempted.then(
      () => null,
      (cause: unknown) => cause,
    )
    try {
      expect(owner.release()).toBe(true)
      const successor = await acquireSqliteHostOwnership(first, scope.hostEpoch)
      finish(true)
      expect(await rejected).toMatchObject({
        message: 'SQLite Host 写入资格已变化',
      })
      expect(second.db.inTransaction).toBe(false)
      successor.beginWrite(first.db, scope)
      first.db.query('COMMIT').run()
      expect(successor.release()).toBe(true)
    } finally {
      finish(false)
      await rejected
    }
  })
})
