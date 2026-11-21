/** 通过真实 SQLite、Host 门禁和统一事务入口验证事件仓储。 */
import { expect, mock, test } from 'bun:test'
import type {
  PersistenceEventPosition,
  PersistenceReadView,
  PersistenceTransaction,
} from '@browseros/harness-core-api/ports/persistence'
import type { Thread } from '@browseros/harness-protocol/app/thread'
import type {
  ItemTextDeltaEvent,
  ThreadCreatedEvent,
} from '@browseros/harness-protocol/events/lifecycle'
import type { SqliteStorageOptions, StorageAccessResolver } from '../src/api'
import { openThreadEventStorage } from './fixtures/sqlite-thread-event-storage'

const threadId = "thread'雪"
const profileId = 'profile-1'
const otherProfile = 'profile-2'
const access = {
  hostEpoch: 'host-1',
  principal: { profileId, subjectId: 'subject' },
  authorization: { scopeId: 'scope', policyRevision: 'policy' },
} as const
const readScope = { ...access, access: 'read' } as const
const writeScope = { ...access, access: 'write' } as const
const time = '2026-11-19T00:00:00.123Z'
const earlierTime = '2026-11-18T23:59:00.000Z'

function threadCreated(position: PersistenceEventPosition): ThreadCreatedEvent {
  const thread: Thread = {
    profileId: position.profileId,
    threadId: position.threadId,
    agentDefinitionId: 'agent',
    driver: 'native-loop',
    title: '原值',
    origin: { type: 'root' },
    archived: false,
    createdAt: 1,
    updatedAt: 1,
  }
  return { ...position, type: 'thread/created', payload: { thread } }
}

function textDelta(position: PersistenceEventPosition): ItemTextDeltaEvent {
  return {
    ...position,
    type: 'item/text_delta',
    turnId: 'turn-1',
    itemId: 'item-1',
    payload: { previousSeq: 2, textOffset: 0, delta: '🙂' },
  }
}

async function openEvents(
  overrides: Partial<
    Pick<SqliteStorageOptions, 'now' | 'nextEventId' | 'resolveAccess'>
  > = {},
  maxEventsPerWrite = 8,
) {
  let next = 0
  const resolveAccess: StorageAccessResolver = async (scope) =>
    scope.authorization.scopeId === 'restricted'
      ? { type: 'threads', threadIds: [] }
      : { type: 'profile' }
  const storage = await openThreadEventStorage({
    hostEpoch: access.hostEpoch,
    now: () => (next === 1 ? time : earlierTime),
    nextEventId: () => `event-${++next}`,
    resolveAccess,
    maxEventsPerWrite,
    ...overrides,
  })
  try {
    const insert = storage.db.query(
      "INSERT INTO harness_threads VALUES (?, ?, 0, 'root', 1, 0, NULL, '{}')",
    )
    for (const profile of [profileId, otherProfile])
      insert.run(profile, threadId)
    return storage
  } catch (error) {
    await storage.close()
    throw error
  }
}

/** 生成一个合法生命周期成员，用于构建读窗；引用完整性留给提交检查。 */
function itemCreated(position: PersistenceEventPosition) {
  return {
    ...position,
    type: 'item/created' as const,
    turnId: 'turn-1',
    itemId: 'item-1',
    payload: {
      item: {
        profileId: position.profileId,
        threadId: position.threadId,
        turnId: 'turn-1',
        itemId: 'item-1',
        createdAt: 1,
        updatedAt: 1,
        createdSeq: position.seq,
        lastSeq: position.seq,
        payload: {
          type: 'assistant_message' as const,
          status: 'in_progress' as const,
          text: '',
        },
      },
    },
  }
}

const commit = { action: 'commit', value: null } as const

test('工厂单次调用并同步物化，暂存事实可读，跨事务分页固定上界', async () => {
  const storage = await openEvents()
  try {
    const initial = await storage.write(writeScope, async ({ events }) => {
      let original!: ThreadCreatedEvent
      const factory = mock((position: PersistenceEventPosition) => {
        expect(Object.isFrozen(position)).toBe(true)
        original = threadCreated(position)
        return original
      })
      const pending = events.append(threadId, 0, factory)
      original.payload.thread.title = '调用方随后修改'
      const created = await pending
      expect(created.payload.thread.title).toBe('原值')
      expect(Object.isFrozen(created.payload.thread)).toBe(true)
      expect(factory).toHaveBeenCalledTimes(1)
      await events.append(threadId, 1, itemCreated)
      await events.append(threadId, 2, textDelta)
      const page = await events.read({ threadId, afterSeq: 0 })
      expect(page.events.map((event) => event.occurredAt)).toEqual([
        time,
        earlierTime,
      ])
      expect(page.throughSeq).toBe(3)
      return { action: 'commit', value: created }
    })
    expect(initial).toMatchObject({ status: 'committed' })
    if (initial.status !== 'committed') throw initial.cause
    expect(initial.events.map((event) => event.seq)).toEqual([1, 2, 3])
    expect(initial.events[0]).toBe(initial.value)
    const first = await storage.read(readScope, ({ events }) =>
      events.read({ threadId, afterSeq: 0, limit: 99 }),
    )
    expect(first.nextAfterSeq).toBe(2)
    expect(first.events[0]).toEqual(initial.value)
    expect(
      await storage.write(writeScope, async ({ events }) => {
        await events.append(threadId, 3, (position) => {
          const next = textDelta(position)
          next.payload.previousSeq = 3
          next.payload.textOffset = '🙂'.length
          next.payload.delta = '\uD83D'
          return next
        })
        return commit
      }),
    ).toMatchObject({ status: 'committed' })
    const readEnd = (throughSeq?: number) =>
      storage.read(readScope, ({ events }) =>
        events.read({
          threadId,
          afterSeq: 2,
          ...(throughSeq === undefined ? {} : { throughSeq }),
        }),
      )
    expect(await readEnd(first.throughSeq)).toMatchObject({
      throughSeq: 3,
      nextAfterSeq: null,
      events: [expect.objectContaining({ seq: 3 })],
    })
    const current = await readEnd()
    expect(current.events.map((event) => event.seq)).toEqual([3, 4])
    expect(current.events[1]).toMatchObject({
      payload: { textOffset: 2, delta: '\uD83D' },
    })
  } finally {
    await storage.close()
  }
})

test('旧日志头在调用工厂前拒绝，捕获异常后也完整回滚', async () => {
  const storage = await openEvents()
  try {
    const stale = mock(itemCreated)
    const result = await storage.write(writeScope, async ({ events }) => {
      await events.append(threadId, 0, threadCreated)
      await expect(events.append(threadId, 0, stale)).rejects.toThrow('日志头')
      return commit
    })
    expect(stale).not.toHaveBeenCalled()
    expect(result).toMatchObject({ status: 'failed' })
    expect(storage.db.query('SELECT seq FROM harness_events').all()).toEqual([])
  } finally {
    await storage.close()
  }
})

test('使用协议校验未知类型、隐藏 getter、位置改写以及 UTF-16 结束位置', async () => {
  const storage = await openEvents()
  try {
    const readTitle = mock(() => '不能执行')
    const factories = [
      (position: PersistenceEventPosition) => {
        const fact = threadCreated(position)
        Object.defineProperty(fact.payload.thread, 'title', { get: readTitle })
        return fact
      },
      (position: PersistenceEventPosition) => ({
        ...threadCreated(position),
        eventId: '替换',
      }),
      (position: PersistenceEventPosition) =>
        ({
          ...threadCreated(position),
          type: 'unknown',
        }) as unknown as ThreadCreatedEvent,
    ]
    for (const factory of factories) {
      expect(
        await storage.write(writeScope, async ({ events }) => {
          await events.append(threadId, 0, factory)
          return commit
        }),
      ).toMatchObject({ status: 'failed' })
    }
    expect(readTitle).not.toHaveBeenCalled()
    expect(
      await storage.write(writeScope, async ({ events }) => {
        await events.append(threadId, 0, threadCreated)
        await events.append(threadId, 1, itemCreated)
        await events.append(threadId, 2, (position) => {
          const fact = textDelta(position)
          fact.payload.textOffset = Number.MAX_SAFE_INTEGER - 1
          return fact
        })
        return commit
      }),
    ).toMatchObject({ status: 'failed' })
    expect(storage.db.query('SELECT seq FROM harness_events').all()).toEqual([])
  } finally {
    await storage.close()
  }
})

test('授权先于追加，日志按 Profile 隔离，重复 eventId 受全库唯一约束', async () => {
  const storage = await openEvents({ nextEventId: () => 'same-id' })
  try {
    const factory = mock(threadCreated)
    const restricted = {
      ...writeScope,
      authorization: { ...access.authorization, scopeId: 'restricted' },
    }
    const append = async ({ events }: PersistenceTransaction) => {
      await events.append(threadId, 0, factory)
      return commit
    }
    expect(await storage.write(restricted, append)).toMatchObject({
      status: 'failed',
    })
    expect(factory).not.toHaveBeenCalled()
    expect(await storage.write(writeScope, append)).toMatchObject({
      status: 'committed',
    })
    const other = {
      ...writeScope,
      principal: { ...access.principal, profileId: otherProfile },
    }
    expect(await storage.write(other, append)).toMatchObject({
      status: 'failed',
      cause: { code: 'SQLITE_CONSTRAINT_UNIQUE' },
    })
    const read = ({ events }: PersistenceReadView) =>
      events.read({ threadId, afterSeq: 0 })
    expect(await storage.read(other, read)).toMatchObject({
      profileId: otherProfile,
      throughSeq: 0,
      events: [],
    })
    await expect(storage.read(restricted, read)).rejects.toThrow('超出授权范围')
    expect(
      (await storage.read(readScope, read)).events.map(
        (event) => event.eventId,
      ),
    ).toEqual(['same-id'])
  } finally {
    await storage.close()
  }
})

test('异步或重入的事件工厂使事务失败，内层工厂不会运行', async () => {
  const storage = await openEvents()
  try {
    const invalid = mock(async () => {
      throw new Error('异步工厂违约')
    })
    expect(
      await storage.write(writeScope, async ({ events }) => {
        await expect(
          events.append(
            threadId,
            0,
            invalid as unknown as typeof threadCreated,
          ),
        ).rejects.toThrow('必须同步返回事实')
        return commit
      }),
    ).toMatchObject({ status: 'failed' })
    expect(invalid).toHaveBeenCalledTimes(1)

    const nested = mock(threadCreated)
    expect(
      await storage.write(writeScope, async ({ events }) => {
        let attempted!: Promise<unknown>
        await events.append(threadId, 0, (position) => {
          attempted = events.append(threadId, 0, nested)
          return threadCreated(position)
        })
        await expect(attempted).rejects.toThrow('不能重入')
        return commit
      }),
    ).toMatchObject({ status: 'failed' })
    expect(nested).not.toHaveBeenCalled()
    expect(storage.db.query('SELECT seq FROM harness_events').all()).toEqual([])
  } finally {
    await storage.close()
  }
})

test('非法时间或 SQLite 文本标识与批次超限均在调用工厂前拒绝', async () => {
  const factory = mock(threadCreated)
  for (const options of [
    { now: () => '2026-11-19' },
    { nextEventId: () => 'invalid\0id' },
  ]) {
    const storage = await openEvents(options)
    try {
      expect(
        await storage.write(writeScope, async ({ events }) => {
          await events.append(threadId, 0, factory)
          return commit
        }),
      ).toMatchObject({ status: 'failed' })
      expect(factory).not.toHaveBeenCalled()
    } finally {
      await storage.close()
    }
  }
  const storage = await openEvents({}, 1)
  try {
    const extra = mock(itemCreated)
    expect(
      await storage.write(writeScope, async ({ events }) => {
        await events.append(threadId, 0, factory)
        await expect(events.append(threadId, 1, extra)).rejects.toThrow(
          '已达上限',
        )
        return commit
      }),
    ).toMatchObject({ status: 'failed' })
    expect(extra).not.toHaveBeenCalled()
    expect(storage.db.query('SELECT seq FROM harness_events').all()).toEqual([])
  } finally {
    await storage.close()
  }
})

test.each(['now', 'nextEventId'] as const)(
  '%s 异步拒绝时观察失败并跳过事件工厂',
  async (name) => {
    const invalid = async () => {
      throw new Error('元数据分配失败')
    }
    const storage = await openEvents({ [name]: invalid })
    const factory = mock(threadCreated)
    try {
      const outcome = await storage.write(writeScope, async ({ events }) => {
        await events.append(threadId, 0, factory)
        return commit
      })
      await Bun.sleep(0)
      expect(outcome).toMatchObject({
        status: 'failed',
        cause: { message: expect.stringContaining('同步') },
      })
      expect(factory).not.toHaveBeenCalled()
      expect(storage.db.query('SELECT seq FROM harness_events').all()).toEqual(
        [],
      )
    } finally {
      await storage.close()
    }
  },
)

test('外键拒绝未建立的 Thread，安全序号耗尽时跳过工厂', async () => {
  const storage = await openEvents()
  try {
    const missing = await storage.write(writeScope, async ({ events }) => {
      await events.append('missing', 0, threadCreated)
      return commit
    })
    expect(missing).toMatchObject({
      status: 'failed',
      cause: { code: 'SQLITE_CONSTRAINT_FOREIGNKEY' },
    })

    const lastSeq = Number.MAX_SAFE_INTEGER
    storage.db
      .query(
        "INSERT INTO harness_events VALUES (?, ?, ?, 'limit-test', 1, '{}')",
      )
      .run(profileId, threadId, lastSeq)
    const factory = mock(textDelta)
    expect(
      await storage.write(writeScope, async ({ events }) => {
        await events.append(threadId, lastSeq, factory)
        return commit
      }),
    ).toMatchObject({ status: 'failed' })
    expect(factory).not.toHaveBeenCalled()
    expect(storage.db.query('SELECT seq FROM harness_events').all()).toEqual([
      { seq: BigInt(lastSeq) },
    ])
  } finally {
    await storage.close()
  }
})

test('事件页拒绝未来版本、索引与 JSON 不符、窗口越界和缺序', async () => {
  const storage = await openEvents()
  try {
    expect(
      await storage.write(writeScope, async ({ events }) => {
        await events.append(threadId, 0, threadCreated)
        await events.append(threadId, 1, itemCreated)
        await events.append(threadId, 2, textDelta)
        return commit
      }),
    ).toMatchObject({ status: 'committed' })
    const read = (throughSeq?: number) =>
      storage.read(readScope, ({ events }) =>
        events.read({
          threadId,
          afterSeq: 0,
          ...(throughSeq === undefined ? {} : { throughSeq }),
        }),
      )
    await expect(read(4)).rejects.toThrow('边界超出当前日志')
    storage.db
      .query('UPDATE harness_events SET schema_version = 2 WHERE seq = 2')
      .run()
    await expect(read()).rejects.toThrow('不支持的格式版本')
    storage.db
      .query(
        "UPDATE harness_events SET schema_version = 1, event_id = '不一致' WHERE seq = 2",
      )
      .run()
    await expect(read()).rejects.toThrow('JSON 与索引列不一致')
    storage.db.query('DELETE FROM harness_events WHERE seq = 2').run()
    await expect(read()).rejects.toThrow('序号不连续')
    await expect(read(2)).rejects.toThrow('缺少窗口内的事实')
  } finally {
    await storage.close()
  }
})
