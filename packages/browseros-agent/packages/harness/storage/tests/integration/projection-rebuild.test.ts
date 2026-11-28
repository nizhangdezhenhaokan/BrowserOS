import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import {
  type CoreBootstrap,
  createCoreBootstrap,
} from '../../../boot/src/core-bootstrap'
import { createPluginBootstrap } from '../../../boot/src/plugin-bootstrap'
import { createHookRegistry } from '../../../core/src/hooks/hook-registry'
import { createSqliteStorage } from '../../src/create-sqlite-storage'
import {
  caller,
  requireSuccess,
  scope,
  sqliteOptions,
  withSqliteFile,
} from '../fixtures/core-sqlite-harness'
import { addItems, seedThread } from '../fixtures/history-projection'
import { loopFixture, modelFixture } from '../fixtures/native-loop'

const host = 'projection-recovery'
const own = scope(host, 'write')
const foreign = {
  ...own,
  principal: { profileId: 'other', subjectId: 'other' },
}
const who = caller(host)
async function close(boot: CoreBootstrap) {
  expect(
    (
      await boot.shutdown({
        signal: AbortSignal.timeout(5000),
        deadlineAt: Date.now() + 5000,
      })
    ).status,
  ).toBe('stopped')
}
// 两个 Profile 复用 Thread 和 Item 标识；内部 Thread 也有真实投影。
async function seed(path: string) {
  const options = sqliteOptions(path, 'seed')
  const storage = await createSqliteStorage({
    ...options,
    resolveAccess: async (input) => {
      assert(
        input.hostEpoch === 'seed' &&
          [own.principal.profileId, foreign.principal.profileId].includes(
            input.principal.profileId,
          ),
      )
      return { type: 'profile' }
    },
  })
  try {
    for (const source of [own, foreign]) {
      const grant = { ...source, hostEpoch: 'seed' }
      const start = await seedThread(storage.persistence, 'a-root', {
        scope: grant,
        checkpoint: false,
      })
      const middle = await addItems(
        storage.persistence,
        start,
        [['first', source.principal.profileId]],
        { scope: grant, checkpoint: true },
      )
      await addItems(
        storage.persistence,
        middle,
        [
          ['second', '第二项'],
          ['third', '第三项'],
        ],
        { scope: grant },
      )
    }
    const grant = { ...own, hostEpoch: 'seed' }
    const internal = await seedThread(storage.persistence, 'z-child', {
      scope: grant,
      checkpoint: false,
      origin: {
        type: 'delegation',
        delegationId: 'delegated',
        parentThreadId: 'a-root',
      },
    })
    await addItems(storage.persistence, internal, [['child', '内部项']], {
      scope: grant,
    })
  } finally {
    await storage.owner.close()
  }
}

function inspect<T>(path: string, fn: (db: Database) => T) {
  const db = new Database(path)
  try {
    db.exec('PRAGMA foreign_keys=ON')
    return fn(db)
  } finally {
    db.close()
  }
}
function itemRows(db: Database) {
  return db
    .query<{ thread_id: string }, [string]>(
      'SELECT * FROM harness_items WHERE profile_id=? ORDER BY thread_id,created_seq',
    )
    .all(own.principal.profileId)
}
function facts(db: Database) {
  return [
    'harness_events',
    'harness_admissions',
    'harness_model_attempts',
    'harness_tool_invocations',
    'harness_threads',
    'harness_turns',
    'harness_checkpoints',
  ].map((table) => db.query(`SELECT * FROM ${table} ORDER BY rowid`).all())
}
async function verifyQueries(boot: CoreBootstrap) {
  const first = requireSuccess(
    await boot.facade.readHistory(who, {
      threadId: 'a-root',
      limit: 1,
      throughSeq: 4,
    }),
  )
  assert(first.nextCursor)
  const second = requireSuccess(
    await boot.facade.readHistory(who, {
      threadId: 'a-root',
      cursor: first.nextCursor,
      limit: 2,
    }),
  )
  expect(second.nextCursor).toBeNull()
  expect(second.throughSeq).toBe(first.throughSeq)
  expect(
    [...first.items, ...second.items].map((i) => [i.itemId, i.profileId]),
  ).toEqual(
    ['first', 'second', 'third'].map((id) => [id, own.principal.profileId]),
  )
  const list = requireSuccess(await boot.facade.listThreads(who, {})).items
  expect(list.some((t) => t.threadId === 'z-child')).toBe(false)
  expect(list.every((t) => t.profileId === own.principal.profileId)).toBe(true)
  expect(
    requireSuccess(
      await boot.facade.listThreads(who, { includeInternal: true }),
    ).items.some((t) => t.threadId === 'z-child'),
  ).toBe(true)
}

for (const composition of ['static', 'cordis'] as const)
  for (const route of ['log', 'checkpoint'] as const) {
    test(
      `${composition} 从 ${route} 写回 Item 并保留固定历史、范围与账本`,
      async () =>
        withSqliteFile(async (path) => {
          const bootstrap =
            composition === 'static'
              ? createCoreBootstrap
              : createPluginBootstrap
          await seed(path)
          const producer = loopFixture(
            path,
            modelFixture(),
            false,
            undefined,
            'producer',
          )
          const firstBoot = await bootstrap(producer.options)
          const baselineHistory = await (async () => {
            try {
              await firstBoot.start()
              const client = caller('producer')
              const {
                thread: { threadId },
              } = requireSuccess(
                await firstBoot.facade.createThread(client, {}),
              )
              const { turnId } = requireSuccess(
                await firstBoot.facade.startTurn(client, {
                  threadId,
                  clientRequestId: 'real-turn',
                  input: [{ type: 'text', text: '恢复用户正文' }],
                }),
              )
              const deadline = AbortSignal.timeout(5000)
              while (
                requireSuccess(
                  await firstBoot.facade.readTurn(client, { threadId, turnId }),
                ).turn.status !== 'completed'
              ) {
                deadline.throwIfAborted()
                await Bun.sleep(5)
              }
              expect(producer.values).toEqual([1, 2])
              return requireSuccess(
                await firstBoot.facade.readHistory(client, { threadId }),
              )
            } finally {
              await close(firstBoot)
            }
          })()

          const baseline = inspect(path, (db) => {
            const rows = itemRows(db)
            db.query('DELETE FROM harness_items').run()
            expect(itemRows(db)).toEqual([])
            if (route === 'log') {
              // 保留其他版本检查点，当前版本必须从完整日志起算。
              db.query(
                "UPDATE harness_checkpoints SET projector_version=projector_version+1,checkpoint_json=json_set(checkpoint_json,'$.projectorVersion',projector_version+1)",
              ).run()
            } else {
              // 去掉不受外键引用的首条事实，要求真正从检查点接上后缀。
              db.query(
                "DELETE FROM harness_checkpoints WHERE thread_id='a-root' AND through_seq=1",
              ).run()
              db.query(
                "DELETE FROM harness_events WHERE thread_id='a-root' AND seq=1",
              ).run()
            }
            return { rows, facts: facts(db) }
          })
          for (let round = 0; round < 2; round++) {
            const model = modelFixture()
            const fixture = loopFixture(path, model, false, undefined, host)
            const hooks = createHookRegistry({
              hostEpoch: host,
              maxRegistrations: 2,
              maxPendingObservers: 1,
              onDiagnostic: () => {},
            })
            let calls = 0
            const meta = {
              ownerId: 'test-owner',
              scopeId: 'native-tools',
              profileId: own.principal.profileId,
              capabilities: [],
              priority: 0,
              timeoutMs: 1000,
            }
            const before = hooks.register(
              { ...meta, handlerId: 'args', hookName: 'tool/before-execute' },
              ({ arguments: value }) => {
                calls++
                return value
              },
            )
            const after = hooks.register(
              { ...meta, handlerId: 'result', hookName: 'tool/after-execute' },
              () => {
                calls++
              },
            )
            const boot = await bootstrap({
              ...fixture.options,
              core: { ...fixture.options.core, hooks },
              storage: {
                ...fixture.options.storage,
                rebuildItemProjections: [own],
              },
            })
            try {
              await boot.start()
              await verifyQueries(boot)
              expect(
                requireSuccess(
                  await boot.facade.readHistory(who, {
                    threadId: baselineHistory.threadId,
                  }),
                ),
              ).toEqual(baselineHistory)
              expect(
                requireSuccess(
                  await boot.facade.listThreads(who, { query: '恢复用户正文' }),
                ).items.map((t) => t.threadId),
              ).toEqual([baselineHistory.threadId])
            } finally {
              await close(boot)
              await before.dispose()
              await after.dispose()
            }
            expect([
              model.requests.length,
              fixture.values.length,
              calls,
            ]).toEqual([0, 0, 0])
            inspect(path, (db) => {
              expect(itemRows(db)).toEqual(baseline.rows)
              expect(facts(db)).toEqual(baseline.facts)
              expect(
                db
                  .query('SELECT item_id FROM harness_items WHERE profile_id=?')
                  .all(foreign.principal.profileId),
              ).toEqual([])
            })
          }
        }),
      30_000,
    )
  }

test('后一个 Thread 缺少回放事实时整批回滚并释放写入资格', async () =>
  withSqliteFile(async (path) => {
    await seed(path)
    inspect(path, (db) => {
      db.exec('DELETE FROM harness_items; DELETE FROM harness_checkpoints')
      db.query(
        "DELETE FROM harness_events WHERE thread_id='z-child' AND seq=1",
      ).run()
    })
    await expect(
      createSqliteStorage({
        ...sqliteOptions(path, host),
        rebuildItemProjections: [own],
      }),
    ).rejects.toThrow('缺少窗口内的事实')
    inspect(path, (db) => {
      expect(itemRows(db)).toEqual([])
      expect(
        db.query('SELECT host_epoch FROM harness_host_ownership').get(),
      ).toEqual({ host_epoch: null })
    })
  }))

test('部分缺行只恢复当前授权的 Thread，已有冲突拒绝覆盖', async () =>
  withSqliteFile(async (path) => {
    await seed(path)
    const expected = inspect(path, (db) => {
      const rows = itemRows(db)
      db.query("DELETE FROM harness_items WHERE item_id <> 'first'").run()
      return rows
    })
    const options = sqliteOptions(path, host)
    const storage = await createSqliteStorage({
      ...options,
      rebuildItemProjections: [own],
      async resolveAccess(request, operation) {
        await options.resolveAccess(request, operation)
        return { type: 'threads', threadIds: ['a-root'] }
      },
    })
    await storage.owner.close()
    inspect(path, (db) => {
      expect(itemRows(db)).toEqual(
        expected.filter((row) => row.thread_id === 'a-root'),
      )
      db.query(
        "UPDATE harness_items SET item_json=json_set(item_json,'$.payload.label','冲突') WHERE profile_id=? AND item_id='third'",
      ).run(own.principal.profileId)
      db.query(
        "DELETE FROM harness_items WHERE profile_id=? AND item_id='second'",
      ).run(own.principal.profileId)
    })
    const before = inspect(path, itemRows)
    await expect(
      createSqliteStorage({ ...options, rebuildItemProjections: [own] }),
    ).rejects.toThrow('现存 Item 与回放不一致')
    expect(inspect(path, itemRows)).toEqual(before)
  }))
