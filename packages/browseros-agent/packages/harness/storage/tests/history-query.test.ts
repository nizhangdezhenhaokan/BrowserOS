/** 使用真实 SQLite 和 Core 投影器验证固定水位历史。 */
import { expect, mock, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ThreadProjectionCheckpoint } from '@browseros/harness-core-api/ports/persistence'
import type { HistoryReadParams } from '@browseros/harness-protocol/app/history'
import type { Thread } from '@browseros/harness-protocol/app/thread'
import { createCallerAccess } from '../../core/src/access/caller-access'
import {
  CORE_PROJECTOR_VERSION,
  projectEvent,
} from '../../core/src/events/project-event'
import { createHistoryService } from '../../core/src/history/history-service'
import { openThreadEventStorage } from './fixtures/sqlite-thread-event-storage'

const readScope = {
  access: 'read',
  hostEpoch: 'history-host',
  principal: { profileId: 'profile-1', subjectId: 'subject-1' },
  authorization: { scopeId: 'scope-1', policyRevision: 'policy-1' },
} as const
const writeScope = { ...readScope, access: 'write' } as const
const foreignRead = {
  ...readScope,
  principal: { profileId: 'profile-2', subjectId: 'subject-2' },
}
const foreignWrite = { ...foreignRead, access: 'write' } as const

type TestStorage = Awaited<ReturnType<typeof openThreadEventStorage>>
type ReadScope = Parameters<TestStorage['read']>[0]
type WriteScope = Parameters<TestStorage['write']>[0]
type TestOptions = Parameters<typeof openThreadEventStorage>[0]

function openHistory(options: Partial<TestOptions> = {}) {
  return openThreadEventStorage({
    hostEpoch: readScope.hostEpoch,
    resolveAccess: async () => ({ type: 'profile' }),
    validateCommits: true,
    ...options,
  })
}

/** 测试通过事实和仓储创建 Thread，可保留完整前缀用于无检查点的回放。 */
async function seedThread(
  storage: TestStorage,
  threadId: string,
  {
    scope = writeScope,
    checkpoint = true,
  }: { scope?: WriteScope; checkpoint?: boolean } = {},
) {
  const thread: Thread = {
    threadId,
    profileId: scope.principal.profileId,
    agentDefinitionId: 'agent-1',
    driver: 'native-loop',
    title: '',
    archived: false,
    origin: { type: 'root' },
    createdAt: 1,
    updatedAt: 1,
  }
  const result = await storage.write(scope, async (tx) => {
    await tx.threads.insert(thread)
    const fact = await tx.events.append(threadId, 0, (position) => ({
      ...position,
      type: 'thread/created',
      payload: { thread },
    }))
    const state = projectEvent(null, fact)
    await tx.threads.save(state.snapshot, 0)
    if (checkpoint) await tx.checkpoints.insert(state)
    return { action: 'commit', value: state }
  })
  if (result.status !== 'committed')
    throw new Error('测试 Thread 创建失败', { cause: result })
  return result.value
}

/** 附件标签有历史版本，使用真实的 Item 投影与统一提交入口。 */
async function addItems(
  storage: TestStorage,
  before: ThreadProjectionCheckpoint,
  entries: readonly (readonly [string, string])[],
  {
    scope = writeScope,
    checkpoint = false,
  }: { scope?: WriteScope; checkpoint?: boolean } = {},
) {
  const { thread, throughSeq } = before.snapshot
  const result = await storage.write(scope, async (tx) => {
    let state = before
    for (const [itemId, label] of entries) {
      const fact = await tx.events.append(
        thread.threadId,
        state.snapshot.throughSeq,
        (position) => ({
          ...position,
          type: 'item/created',
          itemId,
          payload: {
            item: {
              itemId,
              threadId: thread.threadId,
              profileId: thread.profileId,
              turnId: null,
              createdAt: 1,
              updatedAt: 1,
              createdSeq: position.seq,
              lastSeq: position.seq,
              payload: {
                type: 'artifact_reference',
                artifactId: itemId,
                label,
              },
            },
          },
        }),
      )
      state = projectEvent(state, fact)
      await tx.items.insert(fact.payload.item)
    }
    await tx.threads.save(state.snapshot, throughSeq)
    if (checkpoint) await tx.checkpoints.insert(state)
    return { action: 'commit', value: state }
  })
  if (result.status !== 'committed')
    throw new Error('测试 Item 创建失败', { cause: result })
  return result.value
}

async function relabelItem(
  storage: TestStorage,
  before: ThreadProjectionCheckpoint,
  itemId: string,
  label: string,
) {
  const item = before.items.find((entry) => entry.itemId === itemId)
  if (item?.payload.type !== 'artifact_reference')
    throw new Error('缺少测试附件')
  const payload = { ...item.payload, label }
  const result = await storage.write(writeScope, async (tx) => {
    const fact = await tx.events.append(
      item.threadId,
      before.snapshot.throughSeq,
      (position) => ({
        ...position,
        type: 'item/updated',
        itemId,
        payload: { item: { ...item, lastSeq: position.seq, payload } },
      }),
    )
    const state = projectEvent(before, fact)
    await tx.items.save(fact.payload.item, item.lastSeq)
    await tx.threads.save(state.snapshot, before.snapshot.throughSeq)
    return { action: 'commit', value: state }
  })
  if (result.status !== 'committed')
    throw new Error('测试 Item 更新失败', { cause: result })
  return result.value
}

function queryHistory(
  storage: TestStorage,
  params: HistoryReadParams,
  scope: ReadScope = readScope,
) {
  return storage.read(scope, ({ items }) => items.history(params))
}

function requireCursor(cursor: string | null): string {
  if (cursor === null) throw new Error('测试缺少续页游标')
  return cursor
}

test('Core 跨事务续页保留旧 Item 内容，按创建位置读取同一检查点和后缀', async () => {
  const storage = await openHistory({ maxPageSize: 2 })
  try {
    const threadId = 'history-thread'
    const start = await seedThread(storage, threadId)
    const middle = await addItems(
      storage,
      start,
      [
        ['z-first', '一'],
        ['a-revised', '旧标签'],
      ],
      { checkpoint: true },
    )
    const before = await addItems(storage, middle, [['m-third', '三']])
    const authorize = mock(async () => ({
      allowed: true as const,
      authorization: readScope.authorization,
    }))
    const service = createHistoryService({
      hostEpoch: readScope.hostEpoch,
      callerAccess: createCallerAccess(readScope.hostEpoch, authorize),
      persistence: storage,
      limits: { defaultPageSize: 1, maxPageSize: 2 },
    })
    const caller = {
      type: 'internal',
      hostEpoch: readScope.hostEpoch,
      principal: readScope.principal,
    } as const
    async function read(params: HistoryReadParams) {
      const result = await service.readHistory(caller, params)
      if (!result.ok) throw new Error('Core 历史读取失败', { cause: result })
      return result.value
    }
    const first = await read({ threadId })
    expect(first).toMatchObject({
      throughSeq: 4,
      items: [{ itemId: 'z-first', createdSeq: 2 }],
    })
    const cursor = requireCursor(first.nextCursor)
    const revised = await relabelItem(storage, before, 'a-revised', '新标签')
    await addItems(storage, revised, [['b-later', '后来']])

    expect(await read({ threadId, cursor, limit: 2 })).toMatchObject({
      throughSeq: 4,
      items: [
        {
          itemId: 'a-revised',
          createdSeq: 3,
          lastSeq: 3,
          payload: { label: '旧标签' },
        },
        { itemId: 'm-third', createdSeq: 4 },
      ],
      nextCursor: null,
    })
    expect(await read({ threadId, limit: 50 })).toMatchObject({
      throughSeq: 6,
      items: [
        { itemId: 'z-first' },
        { itemId: 'a-revised', lastSeq: 5, payload: { label: '新标签' } },
      ],
    })
    expect(authorize).toHaveBeenCalledTimes(3)
  } finally {
    await storage.close()
  }
})

test('缺少匹配版本时回放保留的日志，零边界与不可读目标分别处理', async () => {
  const storage = await openHistory({ maxPageSize: 1 })
  try {
    const threadId = 'history-genesis'
    const initial = await seedThread(storage, threadId, { checkpoint: false })
    const state = await addItems(storage, initial, [
      ['x', '旧'],
      ['y', '次项'],
    ])
    // 模拟同库中的另一投影版本，当前版本应通过事实取得完整内容。
    const otherVersion = CORE_PROJECTOR_VERSION + 1
    storage.db
      .query(`INSERT INTO harness_checkpoints
      (profile_id, thread_id, projector_version, through_seq, checkpoint_json)
      VALUES (?, ?, ?, ?, ?)`)
      .run(
        readScope.principal.profileId,
        threadId,
        otherVersion,
        3,
        JSON.stringify({ ...state, projectorVersion: otherVersion, items: [] }),
      )
    const first = await queryHistory(storage, { threadId, limit: 100 })
    expect(first).toMatchObject({ throughSeq: 3, items: [{ itemId: 'x' }] })
    expect(
      await queryHistory(storage, {
        threadId,
        cursor: requireCursor(first.nextCursor),
        throughSeq: 3,
      }),
    ).toMatchObject({
      throughSeq: 3,
      items: [{ itemId: 'y' }],
      nextCursor: null,
    })
    expect(await queryHistory(storage, { threadId, throughSeq: 0 })).toEqual({
      profileId: readScope.principal.profileId,
      threadId,
      throughSeq: 0,
      items: [],
      nextCursor: null,
    })
    const withinWrite = await storage.write(writeScope, async ({ items }) => ({
      action: 'commit',
      value: await items.history({ threadId, throughSeq: 2 }),
    }))
    expect(withinWrite).toMatchObject({
      status: 'committed',
      events: [],
      value: { throughSeq: 2, items: [{ itemId: 'x' }], nextCursor: null },
    })
    await expect(
      queryHistory(storage, { threadId, throughSeq: 4 }),
    ).rejects.toThrow('超出当前 Thread 投影水位')
    await expect(
      queryHistory(storage, { threadId: 'missing', throughSeq: 0 }),
    ).rejects.toThrow('不存在或已失效')
  } finally {
    await storage.close()
  }
})

test('续页游标绑定查询类型、目标、当前主体和实际授权范围', async () => {
  const threadId = 'cursor-thread'
  let threadAccess: readonly string[] | undefined
  const storage = await openHistory({
    resolveAccess: async () =>
      threadAccess === undefined
        ? { type: 'profile' }
        : { type: 'threads', threadIds: threadAccess },
  })
  try {
    const own = await seedThread(storage, threadId)
    const foreign = await seedThread(storage, threadId, { scope: foreignWrite })
    await seedThread(storage, 'other-thread')
    await addItems(storage, own, [
      ['a', '本 Profile'],
      ['b', '第二项'],
    ])
    await addItems(storage, foreign, [['a', '其他 Profile']], {
      scope: foreignWrite,
    })
    const first = await queryHistory(storage, { threadId, limit: 1 })
    const cursor = requireCursor(first.nextCursor)
    expect(
      await queryHistory(storage, { threadId }, foreignRead),
    ).toMatchObject({
      profileId: foreignRead.principal.profileId,
      items: [{ payload: { label: '其他 Profile' } }],
    })
    await expect(
      queryHistory(storage, { threadId: 'other-thread', cursor }),
    ).rejects.toThrow('游标无效')
    await expect(
      queryHistory(storage, { threadId, cursor, throughSeq: 2 }),
    ).rejects.toThrow('固定边界')
    await expect(
      queryHistory(storage, {
        threadId,
        cursor: cursor.replace(/^./u, (char) => (char === 'A' ? 'B' : 'A')),
      }),
    ).rejects.toThrow('游标无效')
    for (const scope of [
      foreignRead,
      { ...readScope, hostEpoch: 'another-host' },
      {
        ...readScope,
        principal: { ...readScope.principal, subjectId: 'another-subject' },
      },
      {
        ...readScope,
        authorization: {
          ...readScope.authorization,
          policyRevision: 'policy-2',
        },
      },
      {
        ...readScope,
        authorization: { ...readScope.authorization, scopeId: 'scope-2' },
      },
    ]) {
      await expect(
        queryHistory(storage, { threadId, cursor }, scope),
      ).rejects.toThrow('游标无效')
    }
    await expect(
      storage.read(readScope, ({ threads }) => threads.list({ cursor })),
    ).rejects.toThrow('Thread 列表游标无效')
    threadAccess = [threadId]
    await expect(queryHistory(storage, { threadId, cursor })).rejects.toThrow(
      '游标无效',
    )
    threadAccess = []
    await expect(queryHistory(storage, { threadId, cursor })).rejects.toThrow(
      '超出授权范围',
    )
  } finally {
    await storage.close()
  }
})

test('续页沿用首屏有效期，数据库重开后重新签发游标', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'harness-history-'))
  let time = 100
  const options = {
    path: join(directory, 'history.sqlite'),
    cursorClock: () => time,
  }
  const threadId = 'expiring-history'
  try {
    const storage = await openHistory(options)
    let token: string
    try {
      await addItems(storage, await seedThread(storage, threadId), [
        ['a', '一'],
        ['b', '二'],
        ['c', '三'],
      ])
      const first = await queryHistory(storage, { threadId, limit: 1 })
      time += 14 * 60_000
      const second = await queryHistory(storage, {
        threadId,
        limit: 1,
        cursor: requireCursor(first.nextCursor),
      })
      token = requireCursor(second.nextCursor)
      time += 60_000
      await expect(
        queryHistory(storage, { threadId, cursor: token }),
      ).rejects.toThrow('游标已过期')
    } finally {
      await storage.close()
    }
    const reopened = await openHistory(options)
    try {
      await expect(
        queryHistory(reopened, { threadId, cursor: token }),
      ).rejects.toThrow('游标无效')
      expect(
        await queryHistory(reopened, { threadId, limit: 1 }),
      ).toMatchObject({
        throughSeq: 4,
        items: [{ itemId: 'a' }],
        nextCursor: expect.any(String),
      })
    } finally {
      await reopened.close()
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('检查点锚点和历史后缀遇到未知事件版本或缺序均失败', async () => {
  const storage = await openHistory({ maxPageSize: 1 })
  try {
    const threadId = 'damaged-history'
    await addItems(storage, await seedThread(storage, threadId), [
      ['a', '一'],
      ['b', '二'],
    ])
    const setVersion = storage.db.query(
      'UPDATE harness_events SET schema_version = ? WHERE profile_id = ? AND thread_id = ? AND seq = ?',
    )
    const { profileId } = readScope.principal
    setVersion.run(2, profileId, threadId, 1)
    await expect(
      queryHistory(storage, { threadId, throughSeq: 1 }),
    ).rejects.toThrow('不支持的格式版本')
    setVersion.run(1, profileId, threadId, 1)
    setVersion.run(2, profileId, threadId, 3)
    await expect(queryHistory(storage, { threadId })).rejects.toThrow(
      '不支持的格式版本',
    )
    setVersion.run(1, profileId, threadId, 3)

    // 模拟检查点后缀中的事实在外部损坏。索引仍然记录后续事实。
    storage.db.query('PRAGMA foreign_keys = OFF').run()
    try {
      storage.db
        .query(
          'DELETE FROM harness_events WHERE profile_id = ? AND thread_id = ? AND seq = ?',
        )
        .run(profileId, threadId, 2)
    } finally {
      storage.db.query('PRAGMA foreign_keys = ON').run()
    }
    await expect(queryHistory(storage, { threadId })).rejects.toThrow(
      '序号不连续',
    )
    expect(
      await queryHistory(storage, { threadId, throughSeq: 1 }),
    ).toMatchObject({ throughSeq: 1, items: [], nextCursor: null })
  } finally {
    await storage.close()
  }
})

test('历史续页发现原 Item 位置缺失时明确失败', async () => {
  const storage = await openHistory()
  try {
    const threadId = 'missing-anchor'
    const state = await addItems(
      storage,
      await seedThread(storage, threadId),
      [
        ['a', '一'],
        ['b', '二'],
      ],
      { checkpoint: true },
    )
    const first = await queryHistory(storage, { threadId, limit: 1 })
    storage.db
      .query(
        'UPDATE harness_checkpoints SET checkpoint_json = ? WHERE profile_id = ? AND thread_id = ? AND through_seq = ?',
      )
      .run(
        JSON.stringify({ ...state, items: state.items.slice(1) }),
        readScope.principal.profileId,
        threadId,
        3,
      )
    await expect(
      queryHistory(storage, {
        threadId,
        cursor: requireCursor(first.nextCursor),
      }),
    ).rejects.toThrow('游标位置已不可读')
  } finally {
    await storage.close()
  }
})
