/** 使用真实 SQLite、事件仓储及 Core 投影器验证投影和接纳仓储。 */
import { expect, mock, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type {
  PersistedTurnAdmission,
  PersistenceTransaction,
  ThreadProjectionCheckpoint,
} from '@browseros/harness-core-api/ports/persistence'
import type { ItemPayload } from '@browseros/harness-protocol/app/item'
import type {
  Thread,
  ThreadListParams,
} from '@browseros/harness-protocol/app/thread'
import type {
  Turn,
  TurnStartParams,
} from '@browseros/harness-protocol/app/turn'
import {
  type AdmissionPlanResolver,
  createAdmissionResolver,
} from '../../core/src/access/admission-resolver'
import { createCallerAccess } from '../../core/src/access/caller-access'
import { createDriverRegistry } from '../../core/src/drivers/driver-registry'
import {
  CORE_PROJECTOR_VERSION,
  projectEvent,
} from '../../core/src/events/project-event'
import { loadProjection } from '../../core/src/persistence/projection-transaction'
import { createTurnAdmission } from '../../core/src/runtime/turn-admission'
import { advanceProjectedTurn } from './fixtures/history-projection'
import { openThreadEventStorage } from './fixtures/sqlite-thread-event-storage'

const access = {
  hostEpoch: 'host-1',
  principal: { profileId: 'profile-1', subjectId: 'subject-1' },
  authorization: { scopeId: 'scope-1', policyRevision: 'policy-1' },
} as const
const writeScope = { ...access, access: 'write' } as const
const readScope = { ...access, access: 'read' } as const
const foreignWrite = {
  ...writeScope,
  principal: { ...access.principal, profileId: 'profile-2' },
}
const foreignRead = { ...foreignWrite, access: 'read' } as const

type TestStorage = Awaited<ReturnType<typeof openThreadEventStorage>>
type WriteScope = Parameters<TestStorage['write']>[0]

function openStorage(
  overrides: Partial<Parameters<typeof openThreadEventStorage>[0]> = {},
) {
  return openThreadEventStorage({
    hostEpoch: access.hostEpoch,
    resolveAccess: async () => ({ type: 'profile' }),
    ...overrides,
  })
}

function thread(
  threadId: string,
  fields: Partial<Omit<Thread, 'threadId'>> = {},
): Thread {
  return {
    threadId,
    profileId: access.principal.profileId,
    agentDefinitionId: 'agent-1',
    driver: 'native-loop',
    title: '无标题',
    archived: false,
    origin: { type: 'root' },
    createdAt: 1,
    updatedAt: 1,
    ...fields,
  }
}

/** 从实际创建事实计算首个投影，和 ThreadService 使用相同顺序。 */
async function appendCreated(tx: PersistenceTransaction, value: Thread) {
  const fact = await tx.events.append(value.threadId, 0, (position) => ({
    ...position,
    type: 'thread/created',
    payload: { thread: value },
  }))
  const checkpoint = projectEvent(null, fact)
  await tx.threads.save(checkpoint.snapshot, 0)
  await tx.checkpoints.insert(checkpoint)
  return checkpoint
}

async function seed(
  storage: TestStorage,
  value: Thread,
  scope: WriteScope = writeScope,
): Promise<ThreadProjectionCheckpoint> {
  const result = await storage.write(scope, async (tx) => {
    await tx.threads.insert(value)
    return { action: 'commit', value: await appendCreated(tx, value) }
  })
  if (result.status === 'committed') return result.value
  throw new Error('测试 Thread 创建失败', { cause: result })
}

function createdTurn(
  target: Pick<Thread, 'threadId' | 'driver'>,
  acceptedSeq: number,
  turnId = 'turn-1',
  clientRequestId = 'request-1',
): Turn & { status: 'created' } {
  return {
    threadId: target.threadId,
    turnId,
    clientRequestId,
    driver: target.driver,
    status: 'created',
    acceptedSeq,
    createdAt: 1,
    startedAt: null,
    completedAt: null,
    error: null,
  }
}

function appendTurnCreated(
  tx: PersistenceTransaction,
  before: ThreadProjectionCheckpoint,
  turnId = 'turn-1',
  clientRequestId = 'request-1',
) {
  const { thread, throughSeq } = before.snapshot
  return tx.events.append(thread.threadId, throughSeq, (position) => ({
    ...position,
    type: 'turn/created',
    turnId,
    payload: {
      turn: createdTurn(thread, position.seq, turnId, clientRequestId),
    },
  }))
}

async function acceptTurn(
  storage: TestStorage,
  before: ThreadProjectionCheckpoint,
  scope: WriteScope = writeScope,
  turnId = 'turn-1',
  clientRequestId = 'request-1',
) {
  const result = await storage.write(scope, async (tx) => {
    const fact = await appendTurnCreated(tx, before, turnId, clientRequestId)
    const state = projectEvent(before, fact)
    await tx.turns.insert({ ...fact.payload.turn, status: 'created' })
    await tx.threads.save(state.snapshot, before.snapshot.throughSeq)
    return { action: 'commit', value: state }
  })
  if (result.status === 'committed') return result.value
  throw new Error('测试 Turn 接纳失败', { cause: result })
}

const advanceTurn = advanceProjectedTurn.bind(undefined, writeScope)

function list(
  storage: TestStorage,
  params: ThreadListParams = {},
  scope: Parameters<TestStorage['read']>[0] = readScope,
) {
  return storage.read(scope, (view) => view.threads.list(params))
}

test('暂存 Thread 后读取零水位，与创建事件和首个投影一起提交', async () => {
  const storage = await openStorage()
  try {
    const initial = thread("会话'🙂", { updatedAt: Number.MAX_SAFE_INTEGER })
    const mutable = { ...initial }
    const result = await storage.write(writeScope, async (tx) => {
      const pending = tx.threads.insert(mutable)
      mutable.title = '调用方修改'
      await pending
      expect(await tx.threads.read(initial.threadId)).toEqual({
        thread: initial,
        throughSeq: 0,
        activeTurnId: null,
      })
      const first = await appendCreated(tx, initial)
      expect(first.snapshot.throughSeq).toBe(1)
      return { action: 'commit', value: first.snapshot }
    })
    expect(result).toMatchObject({
      status: 'committed',
      events: [expect.objectContaining({ type: 'thread/created' })],
    })
    if (result.status !== 'committed')
      throw new Error('未提交', { cause: result })
    expect(
      await storage.read(readScope, (view) =>
        view.threads.read(initial.threadId),
      ),
    ).toEqual(result.value)
    expect(
      await storage.read(foreignRead, (view) =>
        view.threads.read(initial.threadId),
      ),
    ).toBeNull()
  } finally {
    await storage.close()
  }
})

test('陈旧及倒退的投影水位失败，并回滚事务已暂存的其他 Thread', async () => {
  const storage = await openStorage()
  try {
    const value = thread('same')
    const { snapshot } = await seed(storage, value)
    const outside = thread(value.threadId, {
      profileId: foreignWrite.principal.profileId,
      title: '另一个 Profile',
    })
    await seed(storage, outside, foreignWrite)
    const stale = await storage.write(writeScope, async ({ threads }) => {
      await threads.insert(thread('撤销'))
      await expect(
        threads.save({ ...snapshot, throughSeq: 2 }, 0),
      ).rejects.toThrow('旧投影水位不一致')
      return { action: 'commit', value: null }
    })
    expect(stale).toMatchObject({ status: 'failed' })
    const backwards = await storage.write(writeScope, async ({ threads }) => {
      await expect(
        threads.save({ ...snapshot, throughSeq: 0 }, 1),
      ).rejects.toThrow('不能倒退')
      return { action: 'commit', value: null }
    })
    expect(backwards).toMatchObject({ status: 'failed' })
    expect(
      await storage.read(readScope, (view) => view.threads.read('撤销')),
    ).toBeNull()
    expect(
      await storage.read(readScope, (view) =>
        view.threads.read(value.threadId),
      ),
    ).toEqual(snapshot)
    expect(
      await storage.read(foreignRead, (view) =>
        view.threads.read(outside.threadId),
      ),
    ).toMatchObject({ thread: outside })
  } finally {
    await storage.close()
  }
})

test('Thread 复合键、写范围、JSON 边界和活跃槽位外键均实际生效', async () => {
  const storage = await openStorage({
    resolveAccess: async (scope) =>
      scope.authorization.scopeId === 'only-same'
        ? { type: 'threads', threadIds: ['same'] }
        : { type: 'profile' },
  })
  try {
    const value = thread('same')
    const { snapshot } = await seed(storage, value)
    const writeOnlySame = {
      ...writeScope,
      authorization: { ...access.authorization, scopeId: 'only-same' },
    }
    const getter = mock(() => '禁止执行')
    const withGetter = thread('bad')
    Object.defineProperty(withGetter, 'title', { get: getter })
    async function insert(input: Thread, scope = writeOnlySame) {
      return storage.write(scope, async (tx) => {
        await tx.threads.insert(input)
        return { action: 'commit', value: null }
      })
    }
    expect(await insert(value)).toMatchObject({
      status: 'failed',
      cause: { code: 'SQLITE_CONSTRAINT_PRIMARYKEY' },
    })
    expect(await insert(thread('outside'))).toMatchObject({ status: 'failed' })
    expect(
      await insert({ ...value, profileId: foreignWrite.principal.profileId }),
    ).toMatchObject({ status: 'failed' })
    expect(await insert(withGetter, writeScope)).toMatchObject({
      status: 'failed',
    })
    expect(getter).not.toHaveBeenCalled()

    const badSlot = await storage.write(writeScope, async ({ threads }) => {
      await threads.save({ ...snapshot, activeTurnId: 'missing' }, 1)
      return { action: 'commit', value: null }
    })
    expect(badSlot).toMatchObject({
      status: 'failed',
      cause: { code: 'SQLITE_CONSTRAINT_FOREIGNKEY' },
    })
    expect(
      await storage.read(readScope, (view) =>
        view.threads.read(value.threadId),
      ),
    ).toEqual(snapshot)
  } finally {
    await storage.close()
  }
})

test('Thread 和 Turn 公共投影保存后，读取同一水位上的活跃槽位', async () => {
  const storage = await openStorage()
  try {
    const value = thread('active')
    const before = await seed(storage, value)
    const accepted = await storage.write(writeScope, async (tx) => {
      const fact = await appendTurnCreated(tx, before)
      const { snapshot } = projectEvent(before, fact)
      const { turn } = fact.payload
      // 先写槽位，随后补齐同事务里的 Turn 外键目标。
      await tx.threads.save(snapshot, before.snapshot.throughSeq)
      await tx.turns.insert({ ...turn, status: 'created' })
      expect(await tx.turns.read(value.threadId, turn.turnId)).toEqual({
        turn,
        throughSeq: snapshot.throughSeq,
      })
      return { action: 'commit', value: snapshot }
    })
    expect(accepted).toMatchObject({
      status: 'committed',
      value: { throughSeq: 2, activeTurnId: 'turn-1' },
    })
    if (accepted.status !== 'committed')
      throw new Error('未提交', { cause: accepted })
    expect(
      await storage.read(readScope, (view) =>
        view.threads.read(value.threadId),
      ),
    ).toEqual(accepted.value)
  } finally {
    await storage.close()
  }
})

test('Turn 插入核对 created 状态、同范围接纳事实及完整投影，失败撤销暂存事件', async () => {
  const storage = await openStorage()
  try {
    const value = thread('admission')
    const before = await seed(storage, value)
    const missing = await storage.write(writeScope, async ({ turns }) => {
      await expect(turns.insert(createdTurn(value, 2))).rejects.toThrow(
        '缺少接纳事实',
      )
      return { action: 'commit', value: null }
    })
    expect(missing).toMatchObject({ status: 'failed' })
    const wrongType = await storage.write(writeScope, async ({ turns }) => {
      await turns.insert(createdTurn(value, 1))
      return { action: 'commit', value: null }
    })
    expect(wrongType).toMatchObject({ status: 'failed' })
    const wrongContent = await storage.write(writeScope, async (tx) => {
      const fact = await appendTurnCreated(tx, before)
      await expect(
        tx.turns.insert({
          ...fact.payload.turn,
          status: 'created',
          clientRequestId: 'other-request',
        }),
      ).rejects.toThrow('与接纳事实不一致')
      return { action: 'commit', value: null }
    })
    expect(wrongContent).toMatchObject({ status: 'failed' })
    const wrongStatus = await storage.write(writeScope, async (tx) => {
      const input = {
        ...createdTurn(value, 2),
        status: 'running',
        startedAt: 2,
      }
      await expect(
        tx.turns.insert(input as Parameters<typeof tx.turns.insert>[0]),
      ).rejects.toThrow('只能插入 created')
      return { action: 'commit', value: null }
    })
    expect(wrongStatus).toMatchObject({ status: 'failed' })
    expect(
      await storage.read(readScope, ({ events }) =>
        events.read({
          threadId: value.threadId,
          afterSeq: 0,
        }),
      ),
    ).toMatchObject({ throughSeq: 1 })
    expect(
      await storage.read(readScope, ({ turns }) =>
        turns.read(value.threadId, 'turn-1'),
      ),
    ).toBeNull()
  } finally {
    await storage.close()
  }
})

test('Turn 比较更新拒绝陈旧状态及接纳字段改写，捕获冲突后仍回滚', async () => {
  const storage = await openStorage()
  try {
    const value = thread('compare')
    const before = await seed(storage, value)
    const accepted = await acceptTurn(storage, before)
    const current = createdTurn(value, 2)
    const running = {
      ...current,
      status: 'running',
      startedAt: 2,
    } satisfies Turn

    const stale = await storage.write(writeScope, async (tx) => {
      await tx.threads.insert(thread('also-rolled-back'))
      await expect(tx.turns.save(running, 'cancelling')).rejects.toThrow(
        '旧状态不一致',
      )
      return { action: 'commit', value: null }
    })
    expect(stale).toMatchObject({ status: 'failed' })
    for (const change of [
      { acceptedSeq: 3 },
      { clientRequestId: 'replaced' },
      { driver: 'acp' },
      { createdAt: 0 },
    ] satisfies Partial<Turn>[]) {
      const mismatch = await storage.write(writeScope, async ({ turns }) => {
        await expect(
          turns.save({ ...running, ...change }, 'created'),
        ).rejects.toThrow('接纳字段不能改写')
        return { action: 'commit', value: null }
      })
      expect(mismatch).toMatchObject({ status: 'failed' })
    }
    expect(
      await storage.read(readScope, ({ threads }) =>
        threads.read('also-rolled-back'),
      ),
    ).toBeNull()
    expect(
      await storage.read(readScope, ({ turns }) =>
        turns.read(value.threadId, current.turnId),
      ),
    ).toEqual({
      turn: current,
      throughSeq: accepted.snapshot.throughSeq,
    })

    const state = await advanceTurn(storage, accepted, running, 'turn/started')
    expect(
      await storage.read(readScope, ({ turns }) =>
        turns.read(value.threadId, current.turnId),
      ),
    ).toEqual({
      turn: running,
      throughSeq: state.snapshot.throughSeq,
    })
  } finally {
    await storage.close()
  }
})

test('cancelling 继续占用活跃槽位，终态不可改写且允许接纳下一轮', async () => {
  const storage = await openStorage()
  try {
    const value = thread('slot')
    const before = await seed(storage, value)
    const first = await acceptTurn(storage, before)
    const cancelling = {
      ...createdTurn(value, 2),
      status: 'cancelling',
    } satisfies Turn
    const stopping = await advanceTurn(
      storage,
      first,
      cancelling,
      'turn/status_changed',
    )
    const blocked = await storage.write(writeScope, async (tx) => {
      const fact = await appendTurnCreated(tx, stopping, 'turn-2', 'request-2')
      await tx.turns.insert({ ...fact.payload.turn, status: 'created' })
      return { action: 'commit', value: null }
    })
    expect(blocked).toMatchObject({
      status: 'failed',
      cause: { code: 'SQLITE_CONSTRAINT_UNIQUE' },
    })
    const cancelled = {
      ...cancelling,
      status: 'cancelled',
      completedAt: 2,
    } satisfies Turn
    const closed = await advanceTurn(
      storage,
      stopping,
      cancelled,
      'turn/settled',
    )
    expect(closed.snapshot.activeTurnId).toBeNull()
    const reopen = await storage.write(writeScope, async ({ turns }) => {
      await expect(turns.save(cancelling, 'cancelled')).rejects.toThrow(
        '终态不能更新',
      )
      return { action: 'commit', value: null }
    })
    expect(reopen).toMatchObject({ status: 'failed' })
    const duplicateRequest = await storage.write(writeScope, async (tx) => {
      const fact = await appendTurnCreated(tx, closed, 'turn-2', 'request-1')
      await tx.turns.insert({ ...fact.payload.turn, status: 'created' })
      return { action: 'commit', value: null }
    })
    expect(duplicateRequest).toMatchObject({
      status: 'failed',
      cause: { code: 'SQLITE_CONSTRAINT_UNIQUE' },
    })
    const latest = await acceptTurn(
      storage,
      closed,
      writeScope,
      'turn-2',
      'request-2',
    )
    expect(latest.snapshot.activeTurnId).toBe('turn-2')
    expect(
      await storage.read(readScope, ({ turns }) =>
        turns.read(value.threadId, 'turn-1'),
      ),
    ).toEqual({
      turn: cancelled,
      throughSeq: latest.snapshot.throughSeq,
    })
  } finally {
    await storage.close()
  }
})

test('Turn 按授权 Profile、Thread 和 Turn 标识读取与写入', async () => {
  const storage = await openStorage({
    resolveAccess: async (scope) =>
      scope.authorization.scopeId === 'limited'
        ? { type: 'threads', threadIds: ['other'] }
        : { type: 'profile' },
  })
  try {
    const target = thread('shared')
    const foreignThread = thread(target.threadId, {
      profileId: foreignWrite.principal.profileId,
      driver: 'acp',
    })
    await acceptTurn(storage, await seed(storage, target))
    await acceptTurn(
      storage,
      await seed(storage, foreignThread, foreignWrite),
      foreignWrite,
    )
    await seed(storage, thread('other'))
    const read = (scope = readScope) =>
      storage.read(scope, ({ turns }) => turns.read(target.threadId, 'turn-1'))
    expect(await read()).toMatchObject({ turn: { driver: 'native-loop' } })
    expect(
      await storage.read(foreignRead, ({ turns }) =>
        turns.read(target.threadId, 'turn-1'),
      ),
    ).toMatchObject({ turn: { driver: 'acp' } })
    expect(
      await storage.read(readScope, ({ turns }) =>
        turns.read('other', 'turn-1'),
      ),
    ).toBeNull()
    const restricted = {
      ...writeScope,
      authorization: { ...access.authorization, scopeId: 'limited' },
    }
    await expect(
      storage.read(restricted, ({ turns }) =>
        turns.read(target.threadId, 'turn-1'),
      ),
    ).rejects.toThrow('超出授权范围')
    const denied = await storage.write(restricted, async ({ turns }) => {
      await turns.save(
        { ...createdTurn(target, 2), status: 'cancelling' },
        'created',
      )
      return { action: 'commit', value: null }
    })
    expect(denied).toMatchObject({ status: 'failed' })
    expect(await read()).toMatchObject({ turn: { status: 'created' } })
  } finally {
    await storage.close()
  }
})

test('Turn 读取和更新都拒绝数据库索引与 JSON 不一致的状态', async () => {
  const storage = await openStorage()
  try {
    const target = thread('corrupt')
    await acceptTurn(storage, await seed(storage, target))
    storage.db
      .query(
        "UPDATE harness_turns SET status = 'cancelling' WHERE thread_id = ?",
      )
      .run(target.threadId)
    await expect(
      storage.read(readScope, ({ turns }) =>
        turns.read(target.threadId, 'turn-1'),
      ),
    ).rejects.toThrow('JSON 与索引列不一致')
    const write = await storage.write(writeScope, async ({ turns }) => {
      await expect(
        turns.save(
          {
            ...createdTurn(target, 2),
            status: 'cancelled',
            completedAt: 2,
          },
          'cancelling',
        ),
      ).rejects.toThrow('JSON 与索引列不一致')
      return { action: 'commit', value: null }
    })
    expect(write).toMatchObject({ status: 'failed' })
  } finally {
    await storage.close()
  }
})

test('点查和列表都拒绝索引列与 Thread JSON 不一致的记录', async () => {
  const storage = await openStorage()
  try {
    const value = thread('same')
    await seed(storage, value)
    storage.db
      .query('UPDATE harness_threads SET thread_json = ? WHERE thread_id = ?')
      .run(
        JSON.stringify({
          ...value,
          profileId: foreignWrite.principal.profileId,
        }),
        value.threadId,
      )
    await expect(
      storage.read(readScope, (view) => view.threads.read(value.threadId)),
    ).rejects.toThrow('JSON 与索引列不一致')
    await expect(list(storage)).rejects.toThrow('JSON 与索引列不一致')
    expect(await list(storage, {}, foreignRead)).toEqual({
      items: [],
      nextCursor: null,
    })
  } finally {
    await storage.close()
  }
})

test('先应用授权、归档和内部来源筛选，再按现有索引顺序跨事务续页', async () => {
  const storage = await openStorage({
    resolveAccess: async (scope) =>
      scope.authorization.scopeId === 'limited'
        ? { type: 'threads', threadIds: ['same-b', 'old', 'internal'] }
        : { type: 'profile' },
  })
  try {
    const equalB = thread('same-b', { updatedAt: 10 })
    const equalA = thread('same-a', { updatedAt: 10 })
    const old = thread('old')
    const archived = thread('archived', { archived: true, updatedAt: 100 })
    const internal = thread('internal', {
      origin: {
        type: 'delegation',
        delegationId: 'del-1',
        parentThreadId: equalB.threadId,
      },
      updatedAt: 99,
    })
    for (const value of [equalB, equalA, old, archived, internal])
      await seed(storage, value)
    await seed(
      storage,
      thread(equalA.threadId, {
        profileId: foreignWrite.principal.profileId,
        updatedAt: 120,
      }),
      foreignWrite,
    )

    const first = await list(storage, { limit: Number.MAX_SAFE_INTEGER })
    expect(first.items).toEqual([equalA, equalB])
    expect(first.nextCursor).not.toBeNull()
    if (first.nextCursor === null) throw new Error('缺少续页游标')
    expect(
      await list(storage, {
        cursor: first.nextCursor,
        limit: 1,
        includeInternal: false,
      }),
    ).toEqual({
      items: [old],
      nextCursor: null,
    })
    expect(await list(storage, { archived: true })).toEqual({
      items: [archived],
      nextCursor: null,
    })
    expect((await list(storage, { includeInternal: true })).items).toEqual([
      internal,
      equalA,
    ])

    const limited = {
      ...readScope,
      authorization: { ...access.authorization, scopeId: 'limited' },
    }
    expect(await list(storage, {}, limited)).toEqual({
      items: [equalB, old],
      nextCursor: null,
    })
    expect(
      (await list(storage, { includeInternal: true }, limited)).items,
    ).toEqual([internal, equalB])
    await expect(
      storage.read(limited, (view) => view.threads.read(equalA.threadId)),
    ).rejects.toThrow('超出授权范围')
  } finally {
    await storage.close()
  }
})

test('列表续页拒绝被篡改、跨条件或授权变化的游标，续页不延长有效期', async () => {
  let now = 100
  let restricted = false
  const storage = await openStorage({
    cursorClock: () => now,
    resolveAccess: async () =>
      restricted
        ? { type: 'threads', threadIds: ['a', 'b'] }
        : { type: 'profile' },
  })
  try {
    for (const id of ['a', 'b', 'c']) await seed(storage, thread(id))
    const first = await list(storage, { limit: 1 })
    if (first.nextCursor === null) throw new Error('缺少续页游标')
    const cursor = first.nextCursor
    const changedScope = {
      ...readScope,
      principal: { ...access.principal, subjectId: 'another-subject' },
    }
    for (const [params, scope] of [
      [
        { cursor: (cursor.startsWith('A') ? 'B' : 'A') + cursor.slice(1) },
        readScope,
      ],
      [{ cursor, query: '无标题' }, readScope],
      [{ cursor, archived: true }, readScope],
      [{ cursor }, changedScope],
      [{ cursor }, foreignRead],
    ] as const) {
      await expect(list(storage, params, scope)).rejects.toThrow('游标无效')
    }
    restricted = true
    await expect(list(storage, { cursor })).rejects.toThrow('游标无效')
    restricted = false

    now += 15 * 60 * 1000 - 1
    const next = await list(storage, { cursor, limit: 1 })
    expect(next.items.map((entry) => entry.threadId)).toEqual(['b'])
    if (next.nextCursor === null) throw new Error('缺少续页游标')
    now++
    await expect(list(storage, { cursor: next.nextCursor })).rejects.toThrow(
      '游标已过期',
    )
  } finally {
    await storage.close()
  }
})

function appendCreatedItem(
  tx: PersistenceTransaction,
  before: ThreadProjectionCheckpoint,
  payload: ItemPayload,
  turnId: string | null = null,
  itemId = 'visible-item',
) {
  const { thread, throughSeq } = before.snapshot
  return tx.events.append(thread.threadId, throughSeq, (position) => ({
    ...position,
    ...(turnId === null ? {} : { turnId }),
    type: 'item/created',
    itemId,
    payload: {
      item: {
        profileId: thread.profileId,
        threadId: thread.threadId,
        turnId,
        itemId,
        createdAt: 1,
        updatedAt: 1,
        createdSeq: position.seq,
        lastSeq: position.seq,
        payload,
      },
    },
  }))
}

function itemFrom(state: ThreadProjectionCheckpoint) {
  const item = state.items.find((entry) => entry.itemId === 'visible-item')
  if (!item) throw new Error('缺少测试 Item')
  return item
}

/** 复用生产仓储写入由 Core 计算的 Item 和 Thread 快照。 */
async function persistItem(
  storage: TestStorage,
  before: ThreadProjectionCheckpoint,
  payload: ItemPayload,
  turnId: string | null = null,
  scope: WriteScope = writeScope,
) {
  const outcome = await storage.write(scope, async (tx) => {
    const fact = await appendCreatedItem(tx, before, payload, turnId)
    const projected = projectEvent(before, fact)
    await tx.items.insert(itemFrom(projected))
    await tx.threads.save(projected.snapshot, before.snapshot.throughSeq)
    return { action: 'commit', value: projected }
  })
  if (outcome.status === 'committed') return outcome.value
  throw new Error('测试 Item 创建失败', { cause: outcome })
}

async function addSearchItem(
  storage: TestStorage,
  value: Thread,
  payload: ItemPayload,
  scope: WriteScope = writeScope,
) {
  await persistItem(
    storage,
    await seed(storage, value, scope),
    payload,
    null,
    scope,
  )
}

test('列表按字面匹配授权内的标题或公开消息正文，并在筛选后分页', async () => {
  const storage = await openStorage()
  try {
    await seed(storage, thread('a-title', { title: '标记%_ A\0B' }))
    await seed(storage, thread('b-plain', { title: '标记XY' }))
    await addSearchItem(storage, thread('with-user'), {
      type: 'user_message',
      content: [
        { type: 'text', text: '其他' },
        { type: 'text', text: '含有%_标记' },
      ],
    })
    await addSearchItem(storage, thread('with-assistant'), {
      type: 'assistant_message',
      text: '回答%_标记',
      status: 'completed',
    })
    await addSearchItem(storage, thread('with-artifact'), {
      type: 'artifact_reference',
      artifactId: 'artifact-id',
      label: '含有%_的标签',
    })
    await addSearchItem(
      storage,
      thread('b-plain', { profileId: foreignWrite.principal.profileId }),
      {
        type: 'assistant_message',
        text: '别的 Profile %_',
        status: 'completed',
      },
      foreignWrite,
    )

    const first = await list(storage, { query: '%_' })
    expect(first.items.map((entry) => entry.threadId)).toEqual([
      'with-assistant',
      'with-user',
    ])
    if (first.nextCursor === null) throw new Error('缺少搜索续页游标')
    const next = await list(storage, { query: '%_', cursor: first.nextCursor })
    expect(next.items.map((entry) => entry.threadId)).toEqual(['a-title'])
    expect(next.nextCursor).toBeNull()
    expect(
      (await list(storage, { query: '\0B' })).items.map(
        (entry) => entry.threadId,
      ),
    ).toEqual(['a-title'])
    expect(await list(storage, { query: '别的 Profile' })).toEqual({
      items: [],
      nextCursor: null,
    })
  } finally {
    await storage.close()
  }
})

function appendTextDelta(
  tx: PersistenceTransaction,
  before: ThreadProjectionCheckpoint,
  delta: string,
  textOffset: number,
) {
  const { turnId, itemId, threadId, lastSeq } = itemFrom(before)
  if (turnId === null) throw new Error('文本增量需要 Turn')
  return tx.events.append(threadId, before.snapshot.throughSeq, (position) => ({
    ...position,
    type: 'item/text_delta',
    turnId,
    itemId,
    payload: { previousSeq: lastSeq, textOffset, delta },
  }))
}

test('Item 投影器异步拒绝时整笔回滚，并观察迟到的拒绝', async () => {
  const storage = await openStorage({
    // @ts-expect-error 模拟 JS 接线将异步函数传给同步投影端口。
    projectItemEvent: async () => {
      throw new Error('异步 Item 投影失败')
    },
  })
  try {
    const before = await seed(storage, thread('async-item'))
    const outcome = await storage.write(writeScope, async (tx) => {
      const fact = await appendCreatedItem(tx, before, {
        type: 'artifact_reference',
        artifactId: 'artifact',
        label: '附件',
      })
      await tx.items.insert(fact.payload.item)
      return { action: 'commit', value: null }
    })
    await Bun.sleep(0)
    expect(outcome).toMatchObject({
      status: 'failed',
      cause: { message: expect.stringContaining('同步') },
    })
    expect(
      await storage.read(readScope, (view) =>
        view.events.read({ threadId: 'async-item', afterSeq: 1 }),
      ),
    ).toMatchObject({ events: [], throughSeq: 1 })
  } finally {
    await storage.close()
  }
})

test('Item 支持同批创建与增量，按 UTF-16 跨事务保存后续文本和完成快照', async () => {
  const storage = await openStorage()
  try {
    const value = thread('stream')
    const before = await acceptTurn(storage, await seed(storage, value))
    const created = await storage.write(writeScope, async (tx) => {
      const first = await appendCreatedItem(
        tx,
        before,
        {
          type: 'assistant_message',
          status: 'in_progress',
          text: 'A',
        },
        'turn-1',
      )
      const afterCreate = projectEvent(before, first)
      const delta = await appendTextDelta(tx, afterCreate, '\uD83D', 1)
      const state = projectEvent(afterCreate, delta)
      const item = itemFrom(state)
      await tx.items.insert(item)
      expect(await tx.items.read(value.threadId, item.itemId)).toEqual(item)
      await tx.threads.save(state.snapshot, before.snapshot.throughSeq)
      return { action: 'commit', value: state }
    })
    if (created.status !== 'committed')
      throw new Error('未写入首批增量', { cause: created })
    const firstItem = itemFrom(created.value)
    expect(firstItem).toMatchObject({
      createdSeq: 3,
      lastSeq: 4,
      payload: { text: 'A\uD83D' },
    })
    expect(
      await storage.read(readScope, ({ items }) =>
        items.read(value.threadId, firstItem.itemId),
      ),
    ).toEqual(firstItem)

    const updated = await storage.write(writeScope, async (tx) => {
      // 同一 Thread 的其他事实可以占据中间序号。
      const attachment = await appendCreatedItem(
        tx,
        created.value,
        {
          type: 'artifact_reference',
          artifactId: 'attachment',
          label: '附件',
        },
        null,
        'attachment-item',
      )
      const interleaved = projectEvent(created.value, attachment)
      await tx.items.insert(attachment.payload.item)
      const delta = await appendTextDelta(tx, interleaved, '\uDE42', 2)
      const streamed = projectEvent(interleaved, delta)
      const item = itemFrom(streamed)
      if (item.payload.type !== 'assistant_message')
        throw new Error('缺少助手文本')
      const payload = { ...item.payload, status: 'completed' as const }
      const completed = await tx.events.append(
        value.threadId,
        streamed.snapshot.throughSeq,
        (position) => ({
          ...position,
          type: 'item/completed',
          turnId: 'turn-1',
          itemId: item.itemId,
          payload: { item: { ...item, lastSeq: position.seq, payload } },
        }),
      )
      const final = projectEvent(streamed, completed)
      await tx.items.save(itemFrom(final), firstItem.lastSeq)
      await tx.threads.save(final.snapshot, created.value.snapshot.throughSeq)
      return { action: 'commit', value: itemFrom(final) }
    })
    expect(updated).toMatchObject({
      status: 'committed',
      value: {
        createdSeq: 3,
        lastSeq: 7,
        payload: { text: 'A🙂', status: 'completed' },
      },
    })
    if (updated.status !== 'committed')
      throw new Error('未写入完成快照', { cause: updated })
    expect(
      await storage.read(readScope, ({ items }) =>
        items.read(value.threadId, firstItem.itemId),
      ),
    ).toEqual(updated.value)
  } finally {
    await storage.close()
  }
})

test('Item 比较更新拒绝旧水位、倒退及创建字段变化，捕获失败后仍回滚', async () => {
  const storage = await openStorage()
  try {
    const value = thread('item-cas')
    const before = await persistItem(storage, await seed(storage, value), {
      type: 'artifact_reference',
      artifactId: 'attachment',
      label: '原名',
    })
    const item = itemFrom(before)
    for (const [input, expected, error] of [
      [{ ...item, lastSeq: 3 }, 1, '旧 lastSeq 不一致'],
      [item, 2, 'lastSeq 必须推进'],
      [{ ...item, lastSeq: 3, createdAt: 0 }, 2, '创建字段不能改写'],
      [{ ...item, lastSeq: 3, turnId: 'new-turn' }, 2, '创建字段不能改写'],
    ] as const) {
      const failed = await storage.write(writeScope, async (tx) => {
        await tx.threads.insert(thread('also-rolled-back'))
        await expect(tx.items.save(input, expected)).rejects.toThrow(error)
        return { action: 'commit', value: null }
      })
      expect(failed).toMatchObject({ status: 'failed' })
    }
    expect(
      await storage.read(readScope, ({ threads }) =>
        threads.read('also-rolled-back'),
      ),
    ).toBeNull()
    expect(
      await storage.read(readScope, ({ items }) =>
        items.read(value.threadId, item.itemId),
      ),
    ).toEqual(item)
  } finally {
    await storage.close()
  }
})

test('Item 保存拒绝错误的增量接续、伪造累计文本与无事实更新', async () => {
  const storage = await openStorage()
  try {
    const value = thread('item-facts')
    const turn = await acceptTurn(storage, await seed(storage, value))
    const before = await persistItem(
      storage,
      turn,
      {
        type: 'assistant_message',
        status: 'in_progress',
        text: '🙂',
      },
      'turn-1',
    )
    const item = itemFrom(before)
    for (const [offset, error] of [
      [1, 'UTF-16 长度'],
      [2, '与本事务追加的事实不一致'],
      [null, '与本事务追加的事实不一致'],
    ] as const) {
      const failed = await storage.write(writeScope, async (tx) => {
        if (offset !== null) await appendTextDelta(tx, before, 'B', offset)
        await expect(
          tx.items.save(
            {
              ...item,
              lastSeq: item.lastSeq + 1,
              payload: {
                type: 'assistant_message',
                status: 'in_progress',
                text: '伪造',
              },
            },
            item.lastSeq,
          ),
        ).rejects.toThrow(error)
        return { action: 'commit', value: null }
      })
      expect(failed).toMatchObject({ status: 'failed' })
    }
    expect(
      await storage.read(readScope, ({ items }) =>
        items.read(value.threadId, item.itemId),
      ),
    ).toEqual(item)
    expect(
      await storage.read(readScope, ({ events }) =>
        events.read({ threadId: value.threadId, afterSeq: item.lastSeq }),
      ),
    ).toMatchObject({ throughSeq: item.lastSeq, events: [] })
  } finally {
    await storage.close()
  }
})

test('Item 可按完整更新事实刷新展示，保留原附件来源', async () => {
  const storage = await openStorage()
  try {
    const value = thread('item-full-update')
    const before = await persistItem(storage, await seed(storage, value), {
      type: 'artifact_reference',
      artifactId: 'original',
      label: '初始',
    })
    const previous = itemFrom(before)
    const result = await storage.write(writeScope, async (tx) => {
      const fact = await tx.events.append(
        value.threadId,
        before.snapshot.throughSeq,
        (position) => ({
          ...position,
          type: 'item/updated',
          itemId: previous.itemId,
          payload: {
            item: {
              ...previous,
              lastSeq: position.seq,
              payload: {
                type: 'artifact_reference',
                artifactId: 'original',
                label: '新标签',
              },
            },
          },
        }),
      )
      const projected = projectEvent(before, fact)
      await tx.items.save(itemFrom(projected), previous.lastSeq)
      await tx.threads.save(projected.snapshot, before.snapshot.throughSeq)
      return { action: 'commit', value: projected }
    })
    if (result.status !== 'committed')
      throw new Error('未写入完整 Item 更新', { cause: result })
    const projected = itemFrom(result.value)
    expect(projected.payload).toEqual({
      type: 'artifact_reference',
      artifactId: 'original',
      label: '新标签',
    })
    const replaced = await storage.write(writeScope, async (tx) => {
      const fact = await tx.events.append(
        value.threadId,
        result.value.snapshot.throughSeq,
        (position) => ({
          ...position,
          type: 'item/updated',
          itemId: projected.itemId,
          payload: {
            item: {
              ...projected,
              lastSeq: position.seq,
              payload: {
                type: 'artifact_reference',
                artifactId: 'replacement',
                label: '新标签',
              },
            },
          },
        }),
      )
      await expect(
        tx.items.save(fact.payload.item, projected.lastSeq),
      ).rejects.toThrow('附件绑定不能改变')
      return { action: 'commit', value: null }
    })
    expect(replaced).toMatchObject({ status: 'failed' })
    expect(
      await storage.read(readScope, ({ items }) =>
        items.read(value.threadId, projected.itemId),
      ),
    ).toEqual(projected)
  } finally {
    await storage.close()
  }
})

test('Item 读写限于可信 Profile 和 Thread，创建时拒绝外部 Turn 或不同的事实内容', async () => {
  const storage = await openStorage({
    resolveAccess: async (scope) =>
      scope.authorization.scopeId === 'limited'
        ? { type: 'threads', threadIds: ['other'] }
        : { type: 'profile' },
  })
  try {
    const local = thread('shared-item')
    const foreign = { ...local, profileId: foreignWrite.principal.profileId }
    const before = await seed(storage, local)
    const other = await acceptTurn(
      storage,
      await seed(storage, foreign, foreignWrite),
      foreignWrite,
    )
    const payload = {
      type: 'assistant_message',
      status: 'completed',
      text: '原文',
    } as const
    const wrongTurn = await storage.write(writeScope, async (tx) => {
      const fact = await appendCreatedItem(tx, before, payload, 'turn-1')
      await expect(tx.items.insert(fact.payload.item)).rejects.toThrow(
        '先接纳的 Turn',
      )
      return { action: 'commit', value: null }
    })
    expect(wrongTurn).toMatchObject({ status: 'failed' })
    const wrongContent = await storage.write(writeScope, async (tx) => {
      const fact = await appendCreatedItem(tx, before, payload)
      await expect(
        tx.items.insert({
          ...fact.payload.item,
          payload: { ...payload, text: '篡改' },
        }),
      ).rejects.toThrow('与本事务追加的事实不一致')
      return { action: 'commit', value: null }
    })
    expect(wrongContent).toMatchObject({ status: 'failed' })
    const own = await persistItem(storage, before, payload)
    const theirs = await persistItem(
      storage,
      other,
      { ...payload, text: '其他 Profile' },
      'turn-1',
      foreignWrite,
    )
    const lookup = (scope: Parameters<TestStorage['read']>[0]) =>
      storage.read(scope, ({ items }) =>
        items.read(local.threadId, 'visible-item'),
      )
    expect(await lookup(readScope)).toEqual(itemFrom(own))
    expect(await lookup(foreignRead)).toEqual(itemFrom(theirs))
    const restricted = {
      ...readScope,
      authorization: { ...access.authorization, scopeId: 'limited' },
    }
    await expect(lookup(restricted)).rejects.toThrow('超出授权范围')
    const denied = await storage.write(writeScope, async ({ items }) => {
      await expect(items.insert(itemFrom(theirs))).rejects.toThrow(
        '超出授权写入范围',
      )
      return { action: 'commit', value: null }
    })
    expect(denied).toMatchObject({ status: 'failed' })
  } finally {
    await storage.close()
  }
})

test('Item 点查与更新拒绝索引列和投影 JSON 不一致的旧记录', async () => {
  const storage = await openStorage()
  try {
    const value = thread('broken-item')
    const state = await persistItem(storage, await seed(storage, value), {
      type: 'artifact_reference',
      artifactId: 'attachment',
      label: '附件',
    })
    const item = itemFrom(state)
    storage.db
      .query('UPDATE harness_items SET item_json = ? WHERE item_id = ?')
      .run(JSON.stringify({ ...item, lastSeq: item.lastSeq + 1 }), item.itemId)
    await expect(
      storage.read(readScope, ({ items }) =>
        items.read(value.threadId, item.itemId),
      ),
    ).rejects.toThrow('JSON 与索引列不一致')
    const failed = await storage.write(writeScope, async ({ items }) => {
      await expect(
        items.save({ ...item, lastSeq: item.lastSeq + 1 }, item.lastSeq),
      ).rejects.toThrow('JSON 与索引列不一致')
      return { action: 'commit', value: null }
    })
    expect(failed).toMatchObject({ status: 'failed' })
  } finally {
    await storage.close()
  }
})

const effectiveLimits = {
  maxSteps: 0,
  maxModelAttempts: null,
  maxToolCalls: null,
  maxInputTokens: null,
  maxOutputTokens: null,
  timeoutMs: 10,
  maxConcurrency: null,
  maxArtifactBytes: 4,
} satisfies PersistedTurnAdmission['context']['budget']['limits']

const capabilities = {
  interrupt: true,
  resume: false,
  steer: false,
  approvalBridge: false,
  contextInspection: 'opaque',
} as const

const executionAuthorization = {
  scopeId: 'execution-scope',
  policyRevision: 'execution-policy',
  readOnly: true,
}

function admissionRequest(
  value: Thread,
  clientRequestId = 'request-1',
): TurnStartParams {
  return {
    threadId: value.threadId,
    clientRequestId,
    input: [
      { type: 'text', text: ' 第一段 😀\0 ' },
      { type: 'text', text: '第二段' },
    ],
    budget: { maxSteps: 0, timeoutMs: 20, maxArtifactBytes: 7 },
  }
}

/** 按 Core 的实际顺序写入事实及 Turn、Item，测试在 Thread 水位推进前保存接纳记录。 */
async function stageAdmission(
  tx: PersistenceTransaction,
  before: ThreadProjectionCheckpoint,
  scope: WriteScope = writeScope,
  saveInput = true,
) {
  const { thread } = before.snapshot
  const created = await appendTurnCreated(tx, before)
  const turn = { ...created.payload.turn, status: 'created' as const }
  const request = admissionRequest(thread, turn.clientRequestId)
  const first = projectEvent(before, created)
  const input = await appendCreatedItem(
    tx,
    first,
    { type: 'user_message', content: request.input },
    turn.turnId,
  )
  const state = projectEvent(first, input)
  await tx.turns.insert(turn)
  if (saveInput) await tx.items.insert(input.payload.item)
  const admission = {
    request,
    receipt: {
      threadId: thread.threadId,
      turnId: turn.turnId,
      status: 'created',
      acceptedSeq: turn.acceptedSeq,
    },
    configuration: {
      profileId: thread.profileId,
      revision: 'config-v1',
      agent: {
        agentDefinitionId: thread.agentDefinitionId,
        revision: 'agent-v1',
      },
      driver: {
        kind: 'native-loop',
        capabilities,
        model: {
          providerId: 'provider',
          providerRevision: 'v1',
          modelId: 'model',
        },
      },
    },
    context: {
      hostEpoch: scope.hostEpoch,
      principal: scope.principal,
      execution: {
        threadId: thread.threadId,
        turnId: turn.turnId,
        agentInstanceId: 'instance-1',
      },
      lineage: { type: 'root' },
      authorization: executionAuthorization,
      budget: { accountId: 'account', limits: effectiveLimits },
      deadlineAt: turn.createdAt + effectiveLimits.timeoutMs,
    },
  } satisfies PersistedTurnAdmission
  return { admission, state }
}

async function persistAdmission(
  storage: TestStorage,
  before: ThreadProjectionCheckpoint,
  scope: WriteScope = writeScope,
) {
  const result = await storage.write(scope, async (tx) => {
    const { admission, state } = await stageAdmission(tx, before, scope)
    await tx.admissions.insert(admission)
    await tx.threads.save(state.snapshot, before.snapshot.throughSeq)
    return { action: 'commit', value: admission }
  })
  if (result.status === 'committed') return result.value
  throw new Error('测试接纳记录写入失败', { cause: result })
}

test('Core 保存完整 ACP 接纳，重开 SQLite 并更换 Host 后取回原凭据', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'harness-admission-'))
  const path = join(directory, 'admission.sqlite')
  const value = thread('durable-admission', { driver: 'acp' })
  const request = admissionRequest(value)
  const now = () => 5
  const execute = mock((): never => {
    throw new Error('接纳不运行 Driver')
  })
  const resolvePlan = mock<AdmissionPlanResolver>(async () => ({
    ok: true,
    value: {
      configuration: {
        profileId: value.profileId,
        revision: 'config-v1',
        agent: {
          agentDefinitionId: value.agentDefinitionId,
          revision: 'agent-v1',
        },
        driver: {
          kind: 'acp',
          capabilities,
          acp: { agentId: 'remote', revision: 'v1' },
        },
      },
      authorization: executionAuthorization,
      budget: { accountId: 'account', limits: effectiveLimits },
      resources: { scopeId: 'resources', workspace: null, references: [] },
      deadlineAt: 12,
      parent: null,
    },
  }))
  function coreAdmission(storage: TestStorage, scope: WriteScope) {
    const callerAccess = createCallerAccess(scope.hostEpoch, async () => ({
      allowed: true,
      authorization: scope.authorization,
    }))
    const service = createTurnAdmission({
      hostEpoch: scope.hostEpoch,
      callerAccess,
      admissionResolver: createAdmissionResolver(
        callerAccess,
        now,
        resolvePlan,
      ),
      persistence: storage,
      clock: { now },
      ids: {
        nextTurnId: () => 'turn-1',
        nextAgentInstanceId: () => 'instance-1',
        nextItemId: () => 'user-input',
      },
      driverRegistry: createDriverRegistry([
        {
          kind: 'acp',
          capabilities,
          execute,
          interrupt: async () => {
            throw new Error('接纳不打断 Driver')
          },
        },
      ]),
    })
    return (params: TurnStartParams) =>
      service.admit(
        {
          type: 'internal',
          hostEpoch: scope.hostEpoch,
          principal: scope.principal,
        },
        params,
        new AbortController().signal,
      )
  }

  try {
    const storage = await openStorage({ path, validateCommits: true })
    let original: PersistedTurnAdmission
    try {
      const before = await seed(storage, value)
      const result = await coreAdmission(storage, writeScope)(request)
      if (result.status !== 'accepted')
        throw new Error('Core 应首次接纳', { cause: result })
      original = result.admission
      expect(original.request).toEqual(request)
      expect(original.context.budget.limits).toEqual(effectiveLimits)
      expect(original.context.authorization).toEqual(executionAuthorization)
      expect(original.context.deadlineAt).toBe(12)
      const page = await storage.read(readScope, ({ events }) =>
        events.read({
          threadId: value.threadId,
          afterSeq: before.snapshot.throughSeq,
        }),
      )
      let state = before
      for (const fact of page.events) state = projectEvent(state, fact)
      // 接纳先保存事件和增量行，首份检查点保持在 Thread 创建水位。
      expect(
        await storage.read(readScope, ({ checkpoints }) =>
          checkpoints.latest(
            value.threadId,
            state.snapshot.throughSeq,
            state.projectorVersion,
          ),
        ),
      ).toEqual(before)
      const turn = state.turns[0]
      if (!turn) throw new Error('缺少已接纳 Turn')
      await advanceTurn(
        storage,
        state,
        { ...turn, status: 'running', startedAt: now() },
        'turn/started',
      )
    } finally {
      await storage.close()
    }

    const current = {
      ...writeScope,
      hostEpoch: 'host-2',
      principal: { ...access.principal, subjectId: 'subject-2' },
      authorization: { scopeId: 'new-scope', policyRevision: 'new-policy' },
    }
    const reopened = await openStorage({
      path,
      hostEpoch: current.hostEpoch,
      validateCommits: true,
    })
    try {
      const admit = coreAdmission(reopened, current)
      expect(await admit(request)).toEqual({
        status: 'replayed',
        receipt: original.receipt,
      })
      expect(
        await admit({ ...request, budget: { maxArtifactBytes: 6 } }),
      ).toMatchObject({
        status: 'rejected',
        error: { data: { code: 'REQUEST_ID_CONFLICT' } },
      })
      expect(
        await reopened.read(current, ({ admissions }) =>
          admissions.find(value.threadId, request.clientRequestId),
        ),
      ).toEqual(original)
      expect(
        await reopened.read(current, ({ turns }) =>
          turns.read(value.threadId, original.receipt.turnId),
        ),
      ).toMatchObject({ turn: { status: 'running' } })
      expect(
        await reopened.read(current, ({ checkpoints }) =>
          checkpoints.latest(value.threadId, 4, CORE_PROJECTOR_VERSION),
        ),
      ).toMatchObject({
        snapshot: { throughSeq: 4 },
        turns: [{ status: 'running' }],
      })
      expect(resolvePlan).toHaveBeenCalledTimes(1)
      expect(execute).not.toHaveBeenCalled()
    } finally {
      await reopened.close()
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

test('同事务读到原接纳后，重复插入触发主键约束并回滚全部事实', async () => {
  const storage = await openStorage()
  try {
    const value = thread('once')
    const before = await seed(storage, value)
    const work = mock(async (tx: PersistenceTransaction) => {
      const { admission, state } = await stageAdmission(tx, before)
      await tx.admissions.insert(admission)
      expect(
        await tx.admissions.find(
          value.threadId,
          admission.request.clientRequestId,
        ),
      ).toEqual(admission)
      const different = {
        ...admission.request,
        budget: { maxArtifactBytes: 8 },
      }
      await tx.admissions
        .insert({ ...admission, request: different })
        .catch(() => undefined)
      return { action: 'commit' as const, value: state }
    })
    expect(await storage.write(writeScope, work)).toMatchObject({
      status: 'failed',
      cause: { code: 'SQLITE_CONSTRAINT_PRIMARYKEY' },
    })
    expect(work).toHaveBeenCalledTimes(1)
    expect(
      await storage.read(readScope, ({ admissions }) =>
        admissions.find(value.threadId, 'request-1'),
      ),
    ).toBeNull()
    expect(
      await storage.read(readScope, ({ events }) =>
        events.read({ threadId: value.threadId, afterSeq: 1 }),
      ),
    ).toMatchObject({ throughSeq: 1, events: [] })
    const accepted = await persistAdmission(storage, before)
    expect(
      await storage.read(readScope, ({ admissions }) =>
        admissions.find(value.threadId, 'request-1'),
      ),
    ).toEqual(accepted)
  } finally {
    await storage.close()
  }
})

test('接纳要求同事务的创建事实、相同的有序输入及已保存的用户 Item', async () => {
  const storage = await openStorage()
  try {
    const before = await seed(storage, thread('proof'))
    type Write = (tx: PersistenceTransaction) => Promise<void>
    const cases: readonly [string, Write][] = [
      [
        '对应的 Turn 创建事实',
        async (tx) => {
          const { admission } = await stageAdmission(tx, before)
          await tx.admissions.insert({
            ...admission,
            receipt: {
              ...admission.receipt,
              acceptedSeq: admission.receipt.acceptedSeq + 1,
            },
          })
        },
      ],
      [
        '对应的用户输入事实',
        async (tx) => {
          const { admission } = await stageAdmission(tx, before)
          await tx.admissions.insert({
            ...admission,
            request: {
              ...admission.request,
              input: [...admission.request.input].reverse(),
            },
          })
        },
      ],
      [
        '已保存的 created Turn 或用户输入 Item',
        async (tx) => {
          const { admission } = await stageAdmission(
            tx,
            before,
            writeScope,
            false,
          )
          await tx.admissions.insert(admission)
        },
      ],
    ]
    for (const [message, work] of cases) {
      const failed = await storage.write(writeScope, async (tx) => {
        await work(tx)
        return { action: 'commit', value: null }
      })
      expect(failed).toMatchObject({
        status: 'failed',
        cause: { message: expect.stringContaining(message) },
      })
    }
    // 前几次失败均回滚，重用同一序号及标识时才能成功。
    expect((await persistAdmission(storage, before)).receipt.acceptedSeq).toBe(
      2,
    )
  } finally {
    await storage.close()
  }
})

test('接纳严格核对当前主体、固定配置、预算及私有元数据', async () => {
  const storage = await openStorage()
  try {
    const before = await seed(storage, thread('metadata'))
    const getter = mock(() => 'private')
    type Change = (admission: PersistedTurnAdmission) => PersistedTurnAdmission
    const cases: readonly [string, Change][] = [
      [
        '主体或 Host',
        (a) => ({ ...a, context: { ...a.context, hostEpoch: 'old-host' } }),
      ],
      [
        '所属 Thread 不一致',
        (a) => ({
          ...a,
          configuration: {
            ...a.configuration,
            agent: {
              ...a.configuration.agent,
              agentDefinitionId: 'other-agent',
            },
          },
        }),
      ],
      [
        '有效预算超出请求上限',
        (a) => ({
          ...a,
          request: { ...a.request, budget: { maxArtifactBytes: 3 } },
        }),
      ],
      [
        '期限与接纳时间或有效预算不一致',
        (a) => ({ ...a, context: { ...a.context, deadlineAt: null } }),
      ],
      [
        '字段不符合持久契约',
        (a) => ({
          ...a,
          context: { ...a.context, resources: { scopeId: 'live-resources' } },
        }),
      ],
      [
        '可完整序列化的 JSON 值',
        (a) => ({
          ...a,
          configuration: {
            ...a.configuration,
            get revision() {
              return getter()
            },
          },
        }),
      ],
    ]
    for (const [message, change] of cases) {
      const failed = await storage.write(writeScope, async (tx) => {
        const { admission } = await stageAdmission(tx, before)
        await tx.admissions.insert(change(admission))
        return { action: 'commit', value: null }
      })
      expect(failed).toMatchObject({
        status: 'failed',
        cause: { message: expect.stringContaining(message) },
      })
    }
    expect(getter).not.toHaveBeenCalled()
    expect(
      (await persistAdmission(storage, before)).configuration.revision,
    ).toBe('config-v1')
  } finally {
    await storage.close()
  }
})

test('接纳键在 Profile 和 Thread 内唯一，点查执行当前授权范围', async () => {
  const storage = await openStorage({
    resolveAccess: async (scope) =>
      scope.authorization.scopeId === 'limited'
        ? { type: 'threads', threadIds: ['permitted'] }
        : { type: 'profile' },
  })
  try {
    const value = thread('shared')
    const foreign = { ...value, profileId: foreignWrite.principal.profileId }
    const ours = await persistAdmission(storage, await seed(storage, value))
    const theirs = await persistAdmission(
      storage,
      await seed(storage, foreign, foreignWrite),
      foreignWrite,
    )
    const other = await persistAdmission(
      storage,
      await seed(storage, thread('other')),
    )
    const find = (
      scope: Parameters<TestStorage['read']>[0],
      threadId = value.threadId,
    ) =>
      storage.read(scope, ({ admissions }) =>
        admissions.find(threadId, 'request-1'),
      )
    expect(await find(readScope)).toEqual(ours)
    expect(await find(foreignRead)).toEqual(theirs)
    expect(await find(readScope, 'other')).toEqual(other)
    expect(await find(foreignRead, 'other')).toBeNull()
    const restricted = {
      ...writeScope,
      authorization: { ...access.authorization, scopeId: 'limited' },
    }
    await expect(find(restricted)).rejects.toThrow('超出授权范围')
    expect(
      await storage.write(restricted, async ({ admissions }) => {
        await admissions.insert(ours)
        return { action: 'commit', value: null }
      }),
    ).toMatchObject({
      status: 'failed',
      cause: { message: expect.stringContaining('超出授权范围') },
    })
    expect(
      await storage.write(writeScope, async ({ admissions }) => {
        await admissions.insert(theirs)
        return { action: 'commit', value: null }
      }),
    ).toMatchObject({
      status: 'failed',
      cause: { message: expect.stringContaining('超出授权写入范围') },
    })
  } finally {
    await storage.close()
  }
})

test('读取拒绝持久记录中与 Turn 索引不一致的接纳序号', async () => {
  const storage = await openStorage()
  try {
    const value = thread('invalid-admission')
    const original = await persistAdmission(storage, await seed(storage, value))
    storage.db
      .query(
        'UPDATE harness_admissions SET admission_json = ? WHERE thread_id = ?',
      )
      .run(
        JSON.stringify({
          ...original,
          receipt: {
            ...original.receipt,
            acceptedSeq: original.receipt.acceptedSeq + 1,
          },
        }),
        value.threadId,
      )
    await expect(
      storage.read(readScope, ({ admissions }) =>
        admissions.find(value.threadId, original.request.clientRequestId),
      ),
    ).rejects.toThrow('索引列或原 Turn 不一致')
  } finally {
    await storage.close()
  }
})

function readCheckpoint(
  storage: TestStorage,
  threadId: string,
  throughSeq: number,
  projectorVersion: number = CORE_PROJECTOR_VERSION,
  scope: Parameters<TestStorage['read']>[0] = readScope,
) {
  return storage.read(scope, ({ checkpoints }) =>
    checkpoints.latest(threadId, throughSeq, projectorVersion),
  )
}

test('检查点按版本和固定水位读取，Core 可从历史检查点回放后缀', async () => {
  const storage = await openStorage()
  try {
    const value = thread('bounded-checkpoint')
    const { threadId, profileId } = value
    const initial = await seed(storage, value)
    const accepted = await acceptTurn(storage, initial)
    const before = await persistItem(
      storage,
      accepted,
      {
        type: 'assistant_message',
        text: '旧文本',
        status: 'in_progress',
      },
      'turn-1',
    )
    const written = await storage.write(writeScope, async (tx) => {
      const delta = await appendTextDelta(tx, before, '加一段', '旧文本'.length)
      const current = projectEvent(before, delta)
      await tx.items.save(itemFrom(current), itemFrom(before).lastSeq)
      await tx.threads.save(current.snapshot, before.snapshot.throughSeq)
      // 当前投影已经推进，检查点仍保留旧边界的完整内容。
      await tx.checkpoints.insert(before)
      expect(
        await tx.checkpoints.latest(threadId, 4, CORE_PROJECTOR_VERSION),
      ).toEqual(before)
      return { action: 'commit', value: current }
    })
    if (written.status !== 'committed')
      throw new Error('检查点未提交', { cause: written })
    expect(await readCheckpoint(storage, threadId, 0)).toBeNull()
    expect(await readCheckpoint(storage, threadId, 2)).toEqual(initial)
    expect(await readCheckpoint(storage, threadId, 3)).toEqual(before)
    expect(await readCheckpoint(storage, threadId, 4)).toMatchObject({
      snapshot: { throughSeq: 3 },
      items: [{ payload: { text: '旧文本' } }],
    })
    const otherVersion = CORE_PROJECTOR_VERSION + 1
    expect(await readCheckpoint(storage, threadId, 4, otherVersion)).toBeNull()
    // 模拟库中已有另一投影版本的记录，两个版本的水位独立选择。
    const nearby = { ...written.value, projectorVersion: otherVersion }
    storage.db
      .query(`INSERT INTO harness_checkpoints
        (profile_id, thread_id, projector_version, through_seq, checkpoint_json)
        VALUES (?, ?, ?, ?, ?)`)
      .run(profileId, threadId, otherVersion, 4, JSON.stringify(nearby))
    expect(await readCheckpoint(storage, threadId, 4, otherVersion)).toEqual(
      nearby,
    )
    expect(await readCheckpoint(storage, threadId, 4)).toEqual(before)
    const restored = await storage.read(readScope, async (view) => {
      const snapshot = await view.threads.read(threadId)
      if (!snapshot) throw new Error('缺少当前 Thread 投影')
      return loadProjection(view, snapshot, () => {})
    })
    expect(restored).toEqual(written.value)
    expect(itemFrom(restored).payload).toMatchObject({ text: '旧文本加一段' })
  } finally {
    await storage.close()
  }
})

test('相同检查点可以重复写入，同键不同内容使整笔事务回滚', async () => {
  const storage = await openStorage()
  try {
    const value = thread('immutable-checkpoint')
    const first = await seed(storage, value)
    const repeated = await storage.write(
      writeScope,
      async ({ checkpoints }) => {
        // 属性顺序不同，解析后的公共投影内容一致。
        await checkpoints.insert({
          items: [],
          turns: [],
          snapshot: { throughSeq: 1, activeTurnId: null, thread: value },
          projectorVersion: CORE_PROJECTOR_VERSION,
        })
        return { action: 'commit', value: null }
      },
    )
    expect(repeated).toMatchObject({ status: 'committed', events: [] })

    const extra = thread('rolled-back-checkpoint')
    const failed = await storage.write(writeScope, async (tx) => {
      await tx.threads.insert(extra)
      await appendCreated(tx, extra)
      await tx.checkpoints
        .insert({
          ...first,
          snapshot: {
            ...first.snapshot,
            thread: { ...value, title: '不同内容' },
          },
        })
        .catch(() => undefined)
      return { action: 'commit', value: null }
    })
    expect(failed).toMatchObject({
      status: 'failed',
      cause: { message: expect.stringContaining('同边界检查点内容冲突') },
    })
    expect(await readCheckpoint(storage, value.threadId, 1)).toEqual(first)
    expect(await readCheckpoint(storage, extra.threadId, 1)).toBeNull()
    expect(
      await storage.read(readScope, ({ threads }) =>
        threads.read(extra.threadId),
      ),
    ).toBeNull()
  } finally {
    await storage.close()
  }
})

test('写检查点校验投影版本和事件外键，额外字段与访问器被拒绝', async () => {
  const storage = await openStorage()
  try {
    const first = await seed(storage, thread('checkpoint-boundary'))
    const getter = mock(() => first.items)
    const insert = (input: ThreadProjectionCheckpoint) =>
      storage.write(writeScope, async (tx) => {
        await tx.checkpoints.insert(input)
        return { action: 'commit', value: null }
      })
    expect(
      await insert({
        ...first,
        snapshot: { ...first.snapshot, throughSeq: 2 },
      }),
    ).toMatchObject({
      status: 'failed',
      cause: { code: 'SQLITE_CONSTRAINT_FOREIGNKEY' },
    })
    expect(
      await insert({ ...first, projectorVersion: CORE_PROJECTOR_VERSION + 1 }),
    ).toMatchObject({
      status: 'failed',
      cause: { message: expect.stringContaining('当前写入投影版本') },
    })
    expect(
      await insert({
        ...first,
        snapshot: { ...first.snapshot, throughSeq: 0 },
      }),
    ).toMatchObject({ status: 'failed' })
    expect(
      await insert({
        ...first,
        get items() {
          return getter()
        },
      }),
    ).toMatchObject({ status: 'failed' })
    expect(getter).not.toHaveBeenCalled()
    const extra = { ...first, signal: new AbortController().signal }
    expect(await insert(extra)).toMatchObject({ status: 'failed' })
    await expect(
      readCheckpoint(storage, first.snapshot.thread.threadId, -1),
    ).rejects.toThrow()
    await expect(
      readCheckpoint(storage, first.snapshot.thread.threadId, 1, 0),
    ).rejects.toThrow('正安全整数')
  } finally {
    await storage.close()
  }
})

test('检查点拒绝跨归属、失配槽位及越界 Item/Turn 关联', async () => {
  const storage = await openStorage()
  try {
    const first = await seed(storage, thread('checkpoint-relations'))
    const accepted = await acceptTurn(storage, first)
    const state = await persistItem(
      storage,
      accepted,
      {
        type: 'user_message',
        content: [{ type: 'text', text: '输入' }],
      },
      'turn-1',
    )
    const item = itemFrom(state)
    const bad: readonly [string, ThreadProjectionCheckpoint][] = [
      [
        '活跃槽位',
        { ...state, snapshot: { ...state.snapshot, activeTurnId: null } },
      ],
      ['Turn 归属', { ...state, turns: [...state.turns, ...state.turns] }],
      [
        'Item 归属',
        {
          ...state,
          items: [{ ...item, profileId: foreignWrite.principal.profileId }],
        },
      ],
      [
        '事件边界',
        { ...state, items: [{ ...item, lastSeq: item.lastSeq + 1 }] },
      ],
      ['所属 Turn', { ...state, items: [{ ...item, turnId: 'other-turn' }] }],
    ]
    for (const [message, input] of bad) {
      const outcome = await storage.write(
        writeScope,
        async ({ checkpoints }) => {
          await checkpoints.insert(input)
          return { action: 'commit', value: null }
        },
      )
      expect(outcome).toMatchObject({
        status: 'failed',
        cause: { message: expect.stringContaining(message) },
      })
    }
    expect(
      await readCheckpoint(storage, state.snapshot.thread.threadId, 3),
    ).toEqual(first)
  } finally {
    await storage.close()
  }
})

test('检查点读写绑定当前授权的 Profile 和显式 Thread 范围', async () => {
  const storage = await openStorage({
    resolveAccess: async (scope) =>
      scope.authorization.scopeId === 'only-other'
        ? { type: 'threads', threadIds: ['other'] }
        : { type: 'profile' },
  })
  try {
    const value = thread('shared-checkpoint')
    const ours = await seed(storage, value)
    const theirs = await seed(
      storage,
      {
        ...value,
        profileId: foreignWrite.principal.profileId,
        title: '其他 Profile',
      },
      foreignWrite,
    )
    expect(await readCheckpoint(storage, value.threadId, 1)).toEqual(ours)
    expect(
      await readCheckpoint(
        storage,
        value.threadId,
        1,
        CORE_PROJECTOR_VERSION,
        foreignRead,
      ),
    ).toEqual(theirs)
    const restricted = {
      ...writeScope,
      authorization: { ...access.authorization, scopeId: 'only-other' },
    }
    await expect(
      readCheckpoint(
        storage,
        value.threadId,
        1,
        CORE_PROJECTOR_VERSION,
        restricted,
      ),
    ).rejects.toThrow('超出授权范围')
    for (const [scope, input] of [
      [restricted, ours],
      [writeScope, theirs],
    ] as const) {
      expect(
        await storage.write(scope, async ({ checkpoints }) => {
          await checkpoints.insert(input)
          return { action: 'commit', value: null }
        }),
      ).toMatchObject({ status: 'failed' })
    }
  } finally {
    await storage.close()
  }
})

test('最新候选 JSON 与索引失配或缺少事实时明确失败', async () => {
  const storage = await openStorage()
  try {
    const value = thread('damaged-checkpoint')
    const older = await seed(storage, value)
    const current = await acceptTurn(storage, older)
    expect(
      await storage.write(writeScope, async ({ checkpoints }) => {
        await checkpoints.insert(current)
        return { action: 'commit', value: null }
      }),
    ).toMatchObject({ status: 'committed' })

    const replaceJson = (input: ThreadProjectionCheckpoint) =>
      storage.db
        .query(
          'UPDATE harness_checkpoints SET checkpoint_json = ? WHERE profile_id = ? AND thread_id = ? AND through_seq = ?',
        )
        .run(JSON.stringify(input), value.profileId, value.threadId, 2)
    replaceJson(older)
    await expect(readCheckpoint(storage, value.threadId, 2)).rejects.toThrow(
      '边界索引不一致',
    )
    expect(await readCheckpoint(storage, value.threadId, 1)).toEqual(older)

    replaceJson(current)
    // 模拟外部损坏后的库，最近候选仍在，但对应事件已缺失。
    storage.db.query('PRAGMA foreign_keys = OFF').run()
    try {
      storage.db
        .query(
          'DELETE FROM harness_events WHERE profile_id = ? AND thread_id = ? AND seq = ?',
        )
        .run(value.profileId, value.threadId, 2)
    } finally {
      storage.db.query('PRAGMA foreign_keys = ON').run()
    }
    await expect(readCheckpoint(storage, value.threadId, 2)).rejects.toThrow(
      '缺少所属边界事实',
    )
  } finally {
    await storage.close()
  }
})

test('提交检查拦截无事件的新 Thread 和同水位投影改写', async () => {
  const storage = await openStorage({ validateCommits: true })
  try {
    const original = thread('unchanged-thread')
    const { snapshot } = await seed(storage, original)
    const newThread = thread('no-creation-event')
    const inserted = await storage.write(writeScope, async ({ threads }) => {
      await threads.insert(newThread)
      return { action: 'commit', value: null }
    })
    expect(inserted).toMatchObject({
      status: 'failed',
      cause: { message: expect.stringContaining('缺少创建事实') },
    })
    const changed = await storage.write(writeScope, async ({ threads }) => {
      await threads.save(
        { ...snapshot, thread: { ...original, title: '缺少事实的变更' } },
        1,
      )
      return { action: 'commit', value: null }
    })
    expect(changed).toMatchObject({
      status: 'failed',
      cause: { message: expect.stringContaining('Thread 投影') },
    })
    await storage.read(readScope, async ({ threads }) => {
      expect(await threads.read(newThread.threadId)).toBeNull()
      expect(await threads.read(original.threadId)).toEqual(snapshot)
    })
  } finally {
    await storage.close()
  }
})

test('提交检查在事件缺少完整投影或事实被改写时回滚', async () => {
  const storage = await openStorage({ validateCommits: true })
  try {
    const value = thread('commit-event-proof')
    const before = await seed(storage, value)
    const input = {
      type: 'artifact_reference',
      artifactId: 'artifact',
      label: '附件',
    } as const
    for (const [mode, message] of [
      ['event-only', 'Thread 投影水位'],
      ['thread-only', 'Item 投影'],
      ['changed-event', '追加批次与事件日志不一致'],
    ] as const) {
      const failed = await storage.write(writeScope, async (tx) => {
        const fact = await appendCreatedItem(tx, before, input)
        const projected = projectEvent(before, fact)
        if (mode !== 'event-only') await tx.threads.save(projected.snapshot, 1)
        if (mode === 'changed-event') {
          await tx.items.insert(fact.payload.item)
          // 模拟内部暂存事实和真正落入 SQLite 的值失配。
          const changedFact = {
            ...fact,
            occurredAt: '2026-11-19T00:00:01.123Z',
          }
          storage.db
            .query(
              'UPDATE harness_events SET event_json = ? WHERE event_id = ?',
            )
            .run(JSON.stringify(changedFact), fact.eventId)
        }
        return { action: 'commit', value: null }
      })
      expect(failed).toMatchObject({
        status: 'failed',
        cause: { message: expect.stringContaining(message) },
      })
    }
    await storage.read(readScope, async (view) => {
      expect(
        await view.events.read({ threadId: value.threadId, afterSeq: 1 }),
      ).toMatchObject({ throughSeq: 1, events: [] })
      expect(await view.items.read(value.threadId, 'visible-item')).toBeNull()
    })
  } finally {
    await storage.close()
  }
})

test('提交检查核对接纳记录、活跃槽位和只改 Turn 的状态', async () => {
  const storage = await openStorage({ validateCommits: true })
  try {
    const value = thread('commit-admission-proof')
    const before = await seed(storage, value)
    for (const [hasAdmission, message] of [
      [false, '缺少一致的接纳记录'],
      [true, '活跃槽位'],
    ] as const) {
      const failed = await storage.write(writeScope, async (tx) => {
        const { admission, state } = await stageAdmission(tx, before)
        if (hasAdmission) await tx.admissions.insert(admission)
        await tx.threads.save(
          hasAdmission
            ? { ...state.snapshot, activeTurnId: null }
            : state.snapshot,
          1,
        )
        await tx.checkpoints.insert(state)
        return { action: 'commit', value: null }
      })
      expect(failed).toMatchObject({
        status: 'failed',
        cause: { message: expect.stringContaining(message) },
      })
    }
    const { receipt } = await persistAdmission(storage, before)
    expect(receipt.acceptedSeq).toBe(2)
    const failed = await storage.write(writeScope, async ({ turns }) => {
      const current = await turns.read(value.threadId, receipt.turnId)
      if (current === null) throw new Error('缺少已接纳的 Turn')
      await turns.save(
        { ...current.turn, status: 'running', startedAt: 2 },
        'created',
      )
      return { action: 'commit', value: null }
    })
    expect(failed).toMatchObject({
      status: 'failed',
      cause: { message: expect.stringContaining('Turn 投影与事件不一致') },
    })
    expect(
      await storage.read(readScope, ({ turns }) =>
        turns.read(value.threadId, receipt.turnId),
      ),
    ).toMatchObject({ turn: { status: 'created' } })
  } finally {
    await storage.close()
  }
})

test('提交检查按各自事件水位核对同批及历史检查点', async () => {
  const storage = await openStorage({ validateCommits: true, maxPageSize: 1 })
  try {
    const value = thread('commit-checkpoint-proof')
    const first = await seed(storage, value)
    const payload = {
      type: 'artifact_reference',
      artifactId: 'artifact',
      label: '可见附件',
    } as const
    const appendTwo = (badIntermediate: boolean) =>
      storage.write(writeScope, async (tx) => {
        const second = await appendCreatedItem(tx, first, payload)
        const atTwo = projectEvent(first, second)
        const third = await appendCreatedItem(
          tx,
          atTwo,
          payload,
          null,
          'second-item',
        )
        const atThree = projectEvent(atTwo, third)
        await tx.items.insert(second.payload.item)
        await tx.items.insert(third.payload.item)
        await tx.threads.save(atThree.snapshot, 1)
        if (badIntermediate)
          await tx.checkpoints.insert({ ...atTwo, items: [] })
        await tx.checkpoints.insert(atThree)
        return { action: 'commit', value: atTwo }
      })
    const checkpointMismatch = {
      status: 'failed',
      cause: { message: expect.stringContaining('检查点与对应事件边界') },
    }
    expect(await appendTwo(true)).toMatchObject(checkpointMismatch)
    expect(await readCheckpoint(storage, value.threadId, 3)).toEqual(first)

    const written = await appendTwo(false)
    if (written.status !== 'committed')
      throw new Error('合法检查点应提交', { cause: written })
    const history = written.value
    const save = (checkpoint: ThreadProjectionCheckpoint) =>
      storage.write(writeScope, async ({ checkpoints }) => {
        await checkpoints.insert(checkpoint)
        return { action: 'commit', value: null }
      })
    expect(await save({ ...history, items: [] })).toMatchObject(
      checkpointMismatch,
    )
    expect(await save(history)).toMatchObject({
      status: 'committed',
      events: [],
    })
    expect(await readCheckpoint(storage, value.threadId, 2)).toEqual(history)
  } finally {
    await storage.close()
  }
})

test('一个事件批次跨过两个检查点边界，未保存最后的 Item 时连同中间快照回滚', async () => {
  const storage = await openStorage({
    validateCommits: true,
    maxEventsPerWrite: 70,
  })
  try {
    const value = thread('batch-checkpoint')
    const first = await seed(storage, value)
    const run = (skipLast: boolean) =>
      storage.write(writeScope, async (tx) => {
        let state = first
        for (let i = 1; i <= 65; i++) {
          const fact = await appendCreatedItem(
            tx,
            state,
            { type: 'artifact_reference', artifactId: 'a', label: '附件' },
            null,
            `item-${i}`,
          )
          state = projectEvent(state, fact)
          if (!(skipLast && i === 65)) await tx.items.insert(fact.payload.item)
        }
        await tx.threads.save(state.snapshot, first.snapshot.throughSeq)
        return { action: 'commit', value: state.snapshot.throughSeq }
      })
    expect(await run(true)).toMatchObject({ status: 'failed' })
    expect(await readCheckpoint(storage, value.threadId, 66)).toEqual(first)
    expect(await run(false)).toMatchObject({ status: 'committed', value: 66 })
    for (const seq of [33, 65]) {
      const snapshot = await readCheckpoint(storage, value.threadId, seq)
      expect(snapshot?.snapshot.throughSeq).toBe(seq)
      expect(snapshot?.items).toHaveLength(seq - 1)
      expect(snapshot?.items.at(-1)?.lastSeq).toBe(seq)
    }
  } finally {
    await storage.close()
  }
})

test('提交检查以首次写入前的投影为准，拒绝沿用损坏检查点的结果', async () => {
  const storage = await openStorage({ validateCommits: true })
  try {
    const value = thread('commit-before-write')
    const before = await seed(storage, value)
    const forged = {
      ...before,
      snapshot: {
        ...before.snapshot,
        thread: { ...value, title: '受损的标题' },
      },
    }
    storage.db
      .query(
        'UPDATE harness_checkpoints SET checkpoint_json = ? WHERE thread_id = ?',
      )
      .run(JSON.stringify(forged), value.threadId)
    const failed = await storage.write(writeScope, async (tx) => {
      const fact = await appendCreatedItem(tx, before, {
        type: 'artifact_reference',
        artifactId: 'a',
        label: '附件',
      })
      await tx.items.insert(fact.payload.item)
      const wrong = projectEvent(forged, fact)
      await tx.threads.save(wrong.snapshot, 1)
      return { action: 'commit', value: null }
    })
    expect(failed).toMatchObject({
      status: 'failed',
      cause: { message: expect.stringContaining('Thread 投影') },
    })
    expect(
      await storage.read(readScope, ({ threads }) =>
        threads.read(value.threadId),
      ),
    ).toEqual(before.snapshot)
  } finally {
    await storage.close()
  }
})

test('同一事务核对多个 Thread，确认提交后按实际追加顺序返回', async () => {
  const storage = await openStorage({ validateCommits: true })
  try {
    const left = thread('commit-left')
    const right = thread('commit-right')
    const result = await storage.write(writeScope, async (tx) => {
      await tx.threads.insert(left)
      const first = await appendCreated(tx, left)
      await tx.threads.insert(right)
      const second = await appendCreated(tx, right)
      for (const prior of [first, second]) {
        const fact = await appendCreatedItem(tx, prior, {
          type: 'artifact_reference',
          artifactId: 'artifact',
          label: '附件',
        })
        const after = projectEvent(prior, fact)
        await tx.items.insert(fact.payload.item)
        await tx.threads.save(after.snapshot, 1)
        await tx.checkpoints.insert(after)
      }
      return { action: 'commit', value: null }
    })
    if (result.status !== 'committed')
      throw new Error('多个 Thread 的完整记录应提交', { cause: result })
    expect(result.events.map(({ threadId, seq }) => [threadId, seq])).toEqual([
      [left.threadId, 1],
      [right.threadId, 1],
      [left.threadId, 2],
      [right.threadId, 2],
    ])
  } finally {
    await storage.close()
  }
})

test('只读根会话范围先排除委派和专家管理，再分页和点查，不能借用正文、事件和写授权', async () => {
  const directory = {
    ...readScope,
    authorization: { ...readScope.authorization, scopeId: 'directory' },
  }
  const storage = await openStorage({
    resolveAccess: async (scope) =>
      scope.authorization.scopeId === 'directory'
        ? { type: 'root-metadata' }
        : { type: 'profile' },
  })
  try {
    const a = thread('a', { updatedAt: 10 })
    const b = thread('b', { updatedAt: 10 })
    const archived = thread('archived', { archived: true })
    const hidden = [
      thread('child', {
        updatedAt: 20,
        origin: {
          type: 'delegation',
          parentThreadId: 'a',
          delegationId: 'child',
        },
      }),
      thread('manage-read', {
        updatedAt: 20,
        agentDefinitionId: 'native-expert-task-read',
      }),
      thread('manage-cancel', {
        updatedAt: 20,
        agentDefinitionId: 'native-expert-task-control',
      }),
    ]
    for (const row of [b, a, archived, ...hidden]) await seed(storage, row)
    await seed(
      storage,
      thread('foreign', {
        profileId: foreignWrite.principal.profileId,
        updatedAt: 99,
      }),
      foreignWrite,
    )
    expect(
      await storage.read(directory, async (view) => view.inspection),
    ).toBeUndefined()
    const first = await list(storage, { limit: 1 }, directory)
    expect(first.items).toEqual([a])
    const cursor = first.nextCursor
    if (!cursor) throw new Error('缺少续页游标')
    await expect(list(storage, { cursor }, readScope)).rejects.toThrow(
      '游标无效',
    )
    await expect(
      list(storage, { cursor, archived: true }, directory),
    ).rejects.toThrow('游标无效')
    expect(await list(storage, { cursor }, directory)).toEqual({
      items: [b],
      nextCursor: null,
    })
    expect(await list(storage, { archived: true }, directory)).toEqual({
      items: [archived],
      nextCursor: null,
    })
    for (const params of [{ query: '无标题' }, { includeInternal: true }])
      await expect(list(storage, params, directory)).rejects.toThrow('会话目录')
    const read = (id: string) =>
      storage.read(directory, (view) => view.threads.read(id))
    for (const id of ['foreign', ...hidden.map((row) => row.threadId)])
      expect(await read(id)).toBeNull()
    expect(await read('a')).toMatchObject({ thread: a, throughSeq: 1 })
    await expect(
      storage.read(directory, (view) =>
        view.events.read({ threadId: 'a', afterSeq: 0 }),
      ),
    ).rejects.toThrow('授权')
    await expect(
      storage.read(directory, (view) => view.items.read('a', 'item')),
    ).rejects.toThrow('授权')
    const enter = mock(async () => ({ action: 'commit', value: null }) as const)
    expect(
      await storage.write({ ...directory, access: 'write' }, enter),
    ).toMatchObject({ status: 'failed' })
    expect(enter).not.toHaveBeenCalled()
    // 受信任的内部恢复仍使用原 Profile 范围。
    expect(
      await storage.read(readScope, (view) => view.threads.read('child')),
    ).not.toBeNull()
  } finally {
    await storage.close()
  }
})
