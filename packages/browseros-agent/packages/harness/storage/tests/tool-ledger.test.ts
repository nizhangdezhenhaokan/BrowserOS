/** 通过共享事务和真实 SQLite 核对私有调用的接纳、授权和耐久性。 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import type {
  HarnessPersistence,
  InitialToolInvocation,
  PersistenceScope,
} from '@browseros/harness-core-api/ports/persistence'
import { withSqliteFile } from './fixtures/core-sqlite-harness'
import { openThreadEventStorage } from './fixtures/sqlite-thread-event-storage'

const writeScope = {
  hostEpoch: 'tool-host-1',
  principal: { profileId: 'profile-1', subjectId: 'subject-1' },
  authorization: { scopeId: 'profile', policyRevision: 'policy-1' },
  access: 'write',
} as const satisfies PersistenceScope
const readScope = { ...writeScope, access: 'read' } as const

function openLedger(path?: string, hostEpoch: string = writeScope.hostEpoch) {
  return openThreadEventStorage({
    ...(path === undefined ? {} : { path }),
    hostEpoch,
    validateCommits: true,
    resolveAccess: async ({ authorization }) => {
      if (authorization.scopeId === 'revoked') throw new Error('授权已撤销')
      return authorization.scopeId === 'profile'
        ? { type: 'profile' }
        : { type: 'threads', threadIds: [authorization.scopeId] }
    },
  })
}

type Ledger = Awaited<ReturnType<typeof openLedger>>
type WriteScope = Parameters<HarnessPersistence['write']>[0]
const turn = {
  threadId: 'thread-1',
  turnId: 'turn-1',
  agentInstanceId: 'instance-1',
}

/** 测试前置只需已存在的 Turn 及其复合外键，仓储操作走统一事务。 */
function seedTurn({ db }: Ledger, profileId = 'profile-1', target = turn) {
  const { threadId, turnId } = target
  db.transaction(() => {
    db.query(
      "INSERT INTO harness_threads VALUES (?, ?, 0, 'root', 0, 2, ?, '{}')",
    ).run(profileId, threadId, turnId)
    db.query("INSERT INTO harness_events VALUES (?, ?, 2, ?, 1, '{}')").run(
      profileId,
      threadId,
      `${profileId}-${threadId}-created`,
    )
    db.query(
      "INSERT INTO harness_turns VALUES (?, ?, ?, 'request-1', 2, 'created', '{}')",
    ).run(profileId, threadId, turnId)
  })()
}

function initial(invocationId = "调用'🙂") {
  return {
    invocationId,
    origin: {
      source: 'model',
      turn: { ...turn },
      lineage: { type: 'root' },
      itemId: 'item-1',
      call: {
        modelRequestId: 'model-request-1',
        attempt: 1,
        purpose: { type: 'step', step: 2 },
      },
      modelCallId: 'model-call-1',
    },
    tool: {
      registrationId: 'tool-registry-1',
      revision: 'tool-v1',
      toolName: 'fake-tool',
    },
    revision: 'invocation-revision-1',
    requestedAt: 10,
    updatedAt: 10,
    status: 'prepared',
    intent: null,
    authorization: null,
  } satisfies InitialToolInvocation
}

function admit(
  storage: HarnessPersistence,
  snapshot: InitialToolInvocation,
  scope: WriteScope = writeScope,
) {
  return storage.write(scope, async ({ toolInvocations }) => {
    const accepted = await toolInvocations.admit(snapshot)
    return { action: accepted ? 'commit' : 'rollback', value: accepted }
  })
}

function read(
  storage: HarnessPersistence,
  invocationId: string,
  scope: PersistenceScope = readScope,
) {
  return storage.read(scope, ({ toolInvocations }) =>
    toolInvocations.read(invocationId),
  )
}

describe('SQLite 私有工具账本', () => {
  let storage: Ledger
  beforeEach(async () => {
    storage = await openLedger()
    seedTurn(storage)
  })
  afterEach(async () => {
    await storage.close()
  })

  test('首次接纳暂存在同一事务，保存独立快照且不产生公共事实', async () => {
    const input = initial()
    const original = structuredClone(input)
    expect(await read(storage, input.invocationId)).toBeNull()

    const result = await storage.write(
      writeScope,
      async ({ toolInvocations }) => {
        const pending = toolInvocations.admit(input)
        input.tool.revision = 'changed-after-admit'
        expect(await pending).toBe(true)
        expect(await toolInvocations.read(input.invocationId)).toEqual(original)
        return { action: 'commit', value: null }
      },
    )
    expect(result).toEqual({ status: 'committed', value: null, events: [] })
    expect(await read(storage, input.invocationId)).toEqual(original)
  })

  test('不同 Profile 同时接纳同一 ID 只有一次成功，后续冲突保留原值', async () => {
    seedTurn(storage, 'profile-2')
    const foreignScope = {
      ...writeScope,
      principal: { ...writeScope.principal, profileId: 'profile-2' },
    }
    const first = initial()
    const duplicate = { ...first, revision: 'duplicate-revision' }
    const [winner, conflict] = await Promise.all([
      admit(storage, first),
      admit(storage, duplicate, foreignScope),
    ])
    expect(winner).toEqual({ status: 'committed', value: true, events: [] })
    expect(conflict).toEqual({
      status: 'rolled-back',
      value: false,
      events: [],
    })
    expect(await admit(storage, duplicate)).toEqual(conflict)
    expect(await read(storage, first.invocationId)).toEqual(first)
    expect(
      await read(storage, first.invocationId, {
        ...foreignScope,
        access: 'read',
      }),
    ).toBeNull()
  })

  test('点查用当前 Profile、主体和 Thread 授权过滤，范围外不解码记录', async () => {
    const snapshot = initial()
    expect((await admit(storage, snapshot)).status).toBe('committed')
    const withThread = (scopeId: string) => ({
      ...readScope,
      authorization: { ...readScope.authorization, scopeId },
    })
    expect(
      await read(storage, snapshot.invocationId, withThread(turn.threadId)),
    ).toEqual(snapshot)
    await expect(
      read(storage, snapshot.invocationId, withThread('revoked')),
    ).rejects.toThrow('授权已撤销')

    storage.db
      .query(
        "UPDATE harness_tool_invocations SET snapshot_json = json_remove(snapshot_json, '$.status')",
      )
      .run()
    for (const scope of [
      withThread('other-thread'),
      {
        ...readScope,
        principal: { ...readScope.principal, profileId: 'profile-2' },
      },
      {
        ...readScope,
        principal: { ...readScope.principal, subjectId: 'subject-2' },
      },
    ]) {
      expect(await read(storage, snapshot.invocationId, scope)).toBeNull()
    }
    await expect(read(storage, snapshot.invocationId)).rejects.toThrow(
      '记录字段',
    )
  })

  test('超范围的 Thread 写入失败，复合外键拒绝跨 Profile 及缺失的 Turn', async () => {
    const snapshot = initial()
    const otherTurn = { ...turn, threadId: 'thread-2', turnId: 'turn-2' }
    seedTurn(storage, writeScope.principal.profileId, otherTurn)
    const outside = await admit(storage, snapshot, {
      ...writeScope,
      authorization: { ...writeScope.authorization, scopeId: 'other-thread' },
    })
    expect(outside).toMatchObject({
      status: 'failed',
      cause: expect.objectContaining({ message: 'SQLite Thread 超出授权范围' }),
    })

    const foreign = await admit(storage, snapshot, {
      ...writeScope,
      principal: { ...writeScope.principal, profileId: 'profile-2' },
    })
    expect(foreign).toMatchObject({
      status: 'failed',
      cause: expect.objectContaining({
        message: expect.stringContaining('FOREIGN KEY'),
      }),
    })

    const rolledBack = await storage.write(
      writeScope,
      async ({ toolInvocations }) => {
        expect(await toolInvocations.admit(snapshot)).toBe(true)
        const wrongThread = initial('wrong-thread-turn')
        wrongThread.origin.turn.turnId = otherTurn.turnId
        await expect(toolInvocations.admit(wrongThread)).rejects.toThrow(
          'FOREIGN KEY',
        )
        return { action: 'commit', value: null }
      },
    )
    expect(rolledBack.status).toBe('failed')
    expect(await read(storage, snapshot.invocationId)).toBeNull()
  })

  test('主动回滚移除暂存调用，同一 ID 此后仍可首次接纳', async () => {
    const snapshot = initial()
    const result = await storage.write(
      writeScope,
      async ({ toolInvocations }) => {
        expect(await toolInvocations.admit(snapshot)).toBe(true)
        return { action: 'rollback', value: null }
      },
    )
    expect(result).toEqual({ status: 'rolled-back', value: null, events: [] })
    expect(await read(storage, snapshot.invocationId)).toBeNull()
    expect((await admit(storage, snapshot)).status).toBe('committed')
  })

  test('允许已有 Turn 的工具任务来源，拒绝接纳快照夹带参数', async () => {
    const snapshot: InitialToolInvocation = {
      ...initial(),
      origin: {
        source: 'tool-task',
        turn,
        lineage: { type: 'root' },
        itemId: 'task-item',
      },
    }
    const extra = { ...snapshot, tool: { ...snapshot.tool, arguments: true } }
    expect((await admit(storage, extra)).status).toBe('failed')
    expect((await admit(storage, snapshot)).status).toBe('committed')
    expect(await read(storage, snapshot.invocationId)).toEqual(snapshot)
  })
})

test('文件重开按原 ID 读取，旧 Host 无法写入', async () => {
  await withSqliteFile(async (path) => {
    const snapshot = initial()
    const first = await openLedger(path)
    try {
      seedTurn(first)
      expect((await admit(first, snapshot)).status).toBe('committed')
    } finally {
      await first.close()
    }

    const hostEpoch = 'tool-host-2'
    const reopened = await openLedger(path, hostEpoch)
    try {
      expect(
        await read(reopened, snapshot.invocationId, {
          ...readScope,
          hostEpoch,
          authorization: {
            ...readScope.authorization,
            policyRevision: 'policy-2',
          },
        }),
      ).toEqual(snapshot)
      expect(
        reopened.db
          .query('SELECT host_epoch FROM harness_tool_invocations')
          .get(),
      ).toEqual({ host_epoch: writeScope.hostEpoch })
      expect((await admit(reopened, initial('stale-host'))).status).toBe(
        'failed',
      )
      expect(
        await read(reopened, 'stale-host', { ...readScope, hostEpoch }),
      ).toBeNull()
    } finally {
      await reopened.close()
    }
  })
})
