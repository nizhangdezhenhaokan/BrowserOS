import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import { fileURLToPath } from 'node:url'
import type { CoreBootstrap } from '../../../boot/src/core-bootstrap'
import { createBootStartupRecovery } from '../../../boot/src/lifecycle/startup-recovery'
import type { LocalDelegationOutcome } from '../../../core/src/runtime/local-delegation'
import {
  type caller,
  requireSuccess,
  scope,
  withSqliteFile,
} from '../fixtures/core-sqlite-harness'
import {
  childTask,
  openDelegationFixture,
  shutdown,
} from '../fixtures/local-delegation'
import { killSqliteHostAt } from '../fixtures/sqlite-crash-process'

const host = 'delegation-test'
const crashHost = fileURLToPath(
  new URL(
    '../fixtures/sqlite-local-delegation-crash-child.ts',
    import.meta.url,
  ),
)

function database<T>(path: string, read: (db: Database) => T) {
  const db = new Database(path)
  try {
    return read(db)
  } finally {
    db.close()
  }
}

function facts(path: string) {
  return database(path, (db) => ({
    edges: db.query('SELECT * FROM harness_delegations').all(),
    turns: db
      .query(
        'SELECT thread_id, turn_id, status FROM harness_turns ORDER BY thread_id',
      )
      .all(),
    childAdmissions: db
      .query(`SELECT json_extract(admission_json, '$.context.budget.limits') AS reservation
      FROM harness_admissions WHERE json_extract(admission_json, '$.context.lineage.type') = 'delegation'`)
      .all(),
    parentEvents: db
      .query(
        "SELECT thread_id, seq FROM harness_events WHERE json_extract(event_json, '$.type') = 'delegation/created'",
      )
      .all(),
    childEvents: db
      .query(`SELECT e.thread_id, e.seq, json_extract(e.event_json, '$.type') AS type FROM harness_events e
      JOIN harness_threads t USING (profile_id, thread_id) WHERE t.origin_kind = 'delegation' ORDER BY e.seq`)
      .all(),
    invalidReferences: db.query('PRAGMA foreign_key_check').all(),
  }))
}

async function waitUntil<T>(
  check: () => T | Promise<T>,
  done: (value: T) => boolean,
) {
  const signal = AbortSignal.timeout(4_000)
  for (;;) {
    signal.throwIfAborted()
    const value = await check()
    if (
      typeof value === 'string' &&
      ['failed', 'completed', 'interrupted', 'cancelled'].includes(value) &&
      !done(value)
    )
      throw new Error(`测试 Turn 提前进入终态 ${value}`)
    if (done(value)) return value
    await Bun.sleep(5)
  }
}

function waitStatus(
  boot: CoreBootstrap,
  who: ReturnType<typeof caller>,
  target: { threadId: string; turnId: string },
  expected: string,
) {
  return waitUntil(
    async () =>
      requireSuccess(
        await boot.facade.readTurn(who, {
          threadId: target.threadId,
          turnId: target.turnId,
        }),
      ).turn.status,
    (status) => status === expected,
  )
}

for (const composition of ['static', 'cordis'] as const) {
  describe(composition, () => {
    test('并发重复只占一份额度和一个子 owner，父取消等待原子 Driver 退出', async () => {
      await withSqliteFile(async (path) => {
        const results =
          Promise.withResolvers<readonly LocalDelegationOutcome[]>()
        const releaseTool = Promise.withResolvers<void>()
        let hidden: string | undefined
        const f = await openDelegationFixture(path, composition, host, {
          canReadTurn: (threadId) => hidden !== threadId,
          async tool(boot, intent) {
            try {
              const pair = await Promise.all([
                boot.admitLocalDelegation(intent, childTask),
                boot.admitLocalDelegation(intent, childTask),
              ])
              const comparisons = [
                ...pair,
                await boot.admitLocalDelegation(intent, {
                  ...childTask,
                  task: '改变任务',
                }),
                await boot.admitLocalDelegation(intent, {
                  ...childTask,
                  targetAgentId: 'different-agent',
                }),
                await boot.admitLocalDelegation(intent, {
                  ...childTask,
                  input: [],
                }),
                await boot.admitLocalDelegation(
                  structuredClone(intent),
                  childTask,
                ),
              ]
              if (pair[0].status === 'accepted') {
                hidden = pair[0].execution.threadId
                comparisons.push(
                  await boot.admitLocalDelegation(intent, childTask),
                )
              }
              results.resolve(comparisons)
            } catch (cause) {
              results.reject(cause)
            }
            await releaseTool.promise
          },
        })
        try {
          const parent = await f.startParent()
          const [accepted, replayed, ...rejected] = await results.promise
          expect(accepted?.status).toBe('accepted')
          if (accepted?.status !== 'accepted')
            throw new Error(JSON.stringify(accepted))
          expect(replayed).toEqual({ ...accepted, status: 'replayed' })
          expect(
            rejected.map(
              (result) =>
                result.status === 'rejected' && result.error.data.code,
            ),
          ).toEqual([
            'REQUEST_ID_CONFLICT',
            'REQUEST_ID_CONFLICT',
            'REQUEST_ID_CONFLICT',
            'PERMISSION_DENIED',
            'PERMISSION_DENIED',
          ])
          hidden = undefined
          const child = await f.childEntered.promise
          expect(child.execution).toEqual(accepted.execution)
          expect(f.contexts).toHaveLength(1)
          expect(f.contexts[0]).toMatchObject({
            authorization: { readOnly: true },
            lineage: { type: 'delegation', parentTurnId: parent.turnId },
            budget: { accountId: 'account-1', limits: childTask.budget },
          })
          expect(f.contexts[0]?.deadlineAt).toBeLessThanOrEqual(
            Date.now() + childTask.budget.timeoutMs,
          )
          const durable = facts(path)
          expect(durable.edges).toHaveLength(1)
          expect(durable.turns).toHaveLength(2)
          expect(durable.childAdmissions).toHaveLength(1)
          expect(durable.invalidReferences).toEqual([])
          expect(durable.parentEvents).toHaveLength(1)
          expect(durable.childEvents.slice(0, 3)).toEqual([
            {
              thread_id: child.execution.threadId,
              seq: 1,
              type: 'thread/created',
            },
            {
              thread_id: child.execution.threadId,
              seq: 2,
              type: 'turn/created',
            },
            {
              thread_id: child.execution.threadId,
              seq: 3,
              type: 'item/created',
            },
          ])
          expect(
            requireSuccess(await f.boot.facade.listThreads(f.who, {})).items,
          ).toHaveLength(1)
          expect(
            requireSuccess(
              await f.boot.facade.interruptTurn(f.who, {
                threadId: parent.threadId,
                turnId: parent.turnId,
              }),
            ).status,
          ).toBe('cancelling')
          await waitUntil(
            () => f.interrupts.length,
            (count) => count === 1,
          )
          expect(f.interrupts).toEqual([child])
          releaseTool.resolve()
          await waitStatus(f.boot, f.who, child.execution, 'cancelling')
          expect(facts(path).turns).toContainEqual({
            thread_id: parent.threadId,
            turn_id: parent.turnId,
            status: 'cancelling',
          })
          f.childFinished.resolve()
          await waitStatus(f.boot, f.who, child.execution, 'cancelled')
          await waitStatus(f.boot, f.who, parent, 'cancelled')
        } finally {
          releaseTool.resolve()
          f.childFinished.resolve()
          expect((await f.boot.shutdown(shutdown())).status).toBe('stopped')
        }
      })
    }, 10_000)

    test('父取消先提交时，已进入准备的调用不能接纳子 Turn', async () => {
      await withSqliteFile(async (path) => {
        const preparing = Promise.withResolvers<void>()
        const release = Promise.withResolvers<void>()
        const result = Promise.withResolvers<LocalDelegationOutcome>()
        const f = await openDelegationFixture(path, composition, host, {
          async prepareChild() {
            preparing.resolve()
            await release.promise
          },
          async tool(boot, intent) {
            try {
              result.resolve(await boot.admitLocalDelegation(intent, childTask))
            } catch (cause) {
              result.reject(cause)
            }
          },
        })
        try {
          const parent = await f.startParent()
          await preparing.promise
          expect(
            requireSuccess(
              await f.boot.facade.interruptTurn(f.who, {
                threadId: parent.threadId,
                turnId: parent.turnId,
              }),
            ).status,
          ).toBe('cancelling')
          release.resolve()
          expect(await result.promise).toMatchObject({
            status: 'rejected',
            error: { data: { code: 'STALE_RESOURCE' } },
          })
          await waitStatus(f.boot, f.who, parent, 'cancelled')
          expect(facts(path)).toMatchObject({
            edges: [],
            childAdmissions: [],
            parentEvents: [],
            childEvents: [],
          })
          expect(f.contexts).toEqual([])
        } finally {
          release.resolve()
          expect((await f.boot.shutdown(shutdown())).status).toBe('stopped')
        }
      })
    }, 10_000)

    test('子接纳已提交但实际派发前父取消，子 Driver 不进入', async () => {
      await withSqliteFile(async (path) => {
        const atDispatch = Promise.withResolvers<void>()
        const allow = Promise.withResolvers<void>()
        const accepted = Promise.withResolvers<LocalDelegationOutcome>()
        const releaseTool = Promise.withResolvers<void>()
        let childChecks = 0
        const f = await openDelegationFixture(path, composition, host, {
          async allowDispatch({ context }) {
            if (context.lineage.type === 'delegation' && ++childChecks === 2) {
              atDispatch.resolve()
              await allow.promise
            }
            return { ok: true, value: null }
          },
          async tool(boot, intent) {
            try {
              accepted.resolve(
                await boot.admitLocalDelegation(intent, childTask),
              )
            } catch (cause) {
              accepted.reject(cause)
            }
            await releaseTool.promise
          },
        })
        try {
          const parent = await f.startParent()
          const result = await accepted.promise
          if (result.status !== 'accepted')
            throw new Error(JSON.stringify(result))
          await atDispatch.promise
          requireSuccess(
            await f.boot.facade.interruptTurn(f.who, {
              threadId: parent.threadId,
              turnId: parent.turnId,
            }),
          )
          allow.resolve()
          releaseTool.resolve()
          await waitStatus(f.boot, f.who, result.execution, 'cancelled')
          await waitStatus(f.boot, f.who, parent, 'cancelled')
          expect(f.contexts).toEqual([])
          expect(facts(path).edges).toHaveLength(1)
        } finally {
          allow.resolve()
          releaseTool.resolve()
          expect((await f.boot.shutdown(shutdown())).status).toBe('stopped')
        }
      })
    }, 10_000)

    test('私有预留和父事件暂存后，父卡更新故障回滚整个双流批次', async () => {
      await withSqliteFile(async (path) => {
        const observed = Promise.withResolvers<unknown>()
        const f = await openDelegationFixture(path, composition, host, {
          async tool(boot, intent) {
            try {
              observed.resolve(
                await boot.admitLocalDelegation(intent, childTask),
              )
            } catch (cause) {
              observed.resolve(cause)
            }
          },
        })
        try {
          database(path, (db) =>
            db.exec(`
            CREATE TRIGGER fail_delegation_card BEFORE INSERT ON harness_events
            WHEN json_extract(NEW.event_json, '$.type') = 'item/updated'
              AND json_extract(NEW.event_json, '$.payload.item.payload.delegation') IS NOT NULL
              AND EXISTS (SELECT 1 FROM harness_delegations)
            BEGIN SELECT RAISE(ABORT, 'delegation-card-fault'); END;
          `),
          )
          const parent = await f.startParent()
          expect(await observed.promise).toMatchObject({
            message: 'delegation-card-fault',
          })
          await waitStatus(f.boot, f.who, parent, 'completed')
          expect(facts(path)).toMatchObject({
            edges: [],
            turns: [
              {
                thread_id: parent.threadId,
                turn_id: parent.turnId,
                status: 'completed',
              },
            ],
            childAdmissions: [],
            parentEvents: [],
            childEvents: [],
            invalidReferences: [],
          })
          expect(f.contexts).toEqual([])
        } finally {
          expect((await f.boot.shutdown(shutdown())).status).toBe('stopped')
        }
      })
    }, 10_000)

    test('实际工具占用已提交，dispatched 快照尚未写入时仍可接纳', async () => {
      await withSqliteFile(async (path) => {
        const outcome = Promise.withResolvers<LocalDelegationOutcome>()
        const leave = Promise.withResolvers<void>()
        const f = await openDelegationFixture(path, composition, host, {
          async tool(boot, intent) {
            try {
              outcome.resolve(
                await boot.admitLocalDelegation(intent, childTask),
              )
            } catch (cause) {
              outcome.reject(cause)
            }
            await leave.promise
          },
        })
        try {
          database(path, (db) =>
            db.exec(`
            CREATE TRIGGER hold_dispatched BEFORE UPDATE OF snapshot_json ON harness_tool_invocations
            WHEN json_extract(NEW.snapshot_json, '$.status') = 'dispatched'
            BEGIN SELECT RAISE(ABORT, 'hold-dispatched'); END;
          `),
          )
          const parent = await f.startParent()
          const accepted = await outcome.promise
          if (accepted.status !== 'accepted')
            throw new Error(JSON.stringify(accepted))
          const original = database(path, (db) =>
            db
              .query(`
            SELECT i.dispatch_claimed, i.claimed_revision,
              json_extract(i.snapshot_json, '$.revision') AS revision,
              json_extract(i.snapshot_json, '$.status') AS status
            FROM harness_tool_invocations i JOIN harness_delegations d ON d.parent_invocation_id = i.invocation_id
          `)
              .get(),
          )
          expect(original).toMatchObject({
            dispatch_claimed: 1,
            status: 'authorized',
          })
          expect(
            typeof (original as { claimed_revision: string }).claimed_revision,
          ).toBe('string')
          expect((original as { revision: string }).revision).toBe(
            (original as { claimed_revision: string }).claimed_revision,
          )
          database(path, (db) => db.exec('DROP TRIGGER hold_dispatched'))
          f.childFinished.resolve()
          await waitStatus(f.boot, f.who, accepted.execution, 'completed')
          leave.resolve()
          await waitStatus(f.boot, f.who, parent, 'completed')
        } finally {
          f.childFinished.resolve()
          leave.resolve()
          expect((await f.boot.shutdown(shutdown())).status).toBe('stopped')
        }
      })
    }, 10_000)

    test('账户额度与子额度分别扣减，父已用额度不能再预留', async () => {
      await withSqliteFile(async (path) => {
        const outcomes =
          Promise.withResolvers<readonly LocalDelegationOutcome[]>()
        const release = Promise.withResolvers<void>()
        const f = await openDelegationFixture(path, composition, host, {
          nativeChild: true,
          async tool(boot, intent) {
            try {
              const oversized = await boot.admitLocalDelegation(intent, {
                ...childTask,
                budget: {
                  ...childTask.budget,
                  maxModelAttempts: 4,
                },
              })
              outcomes.resolve([
                oversized,
                await boot.admitLocalDelegation(intent, childTask),
              ])
            } catch (cause) {
              outcomes.reject(cause)
            }
            await release.promise
          },
        })
        try {
          const parent = await f.startParent({
            maxModelAttempts: 4,
            maxSteps: 4,
            maxToolCalls: 3,
          })
          const [denied, accepted] = await outcomes.promise
          expect(denied?.status).toBe('rejected')
          if (accepted?.status !== 'accepted')
            throw new Error(JSON.stringify(accepted))
          // 子只获一个步骤，真实模型及工具各用一笔后触及步骤上限。
          await waitStatus(f.boot, f.who, accepted.execution, 'failed')
          release.resolve()
          await waitStatus(f.boot, f.who, parent, 'completed')
          expect(facts(path).edges).toHaveLength(1)
          expect(f.contexts).toHaveLength(1)
          expect(
            database(path, (db) =>
              db
                .query(
                  'SELECT thread_id, count(*) AS n FROM harness_model_attempts GROUP BY thread_id ORDER BY n DESC',
                )
                .all(),
            ),
          ).toEqual([
            { thread_id: parent.threadId, n: 3 },
            { thread_id: accepted.execution.threadId, n: 1 },
          ])
          expect(
            database(path, (db) =>
              db
                .query(
                  'SELECT thread_id, count(*) AS n FROM harness_tool_invocations WHERE dispatch_claimed = 1 GROUP BY thread_id ORDER BY n DESC',
                )
                .all(),
            ),
          ).toEqual([
            { thread_id: parent.threadId, n: 2 },
            { thread_id: accepted.execution.threadId, n: 1 },
          ])
        } finally {
          release.resolve()
          expect((await f.boot.shutdown(shutdown())).status).toBe('stopped')
        }
      })
    }, 10_000)

    test('子终态归还未用预留，根继续用完原账户余额', async () => {
      await withSqliteFile(async (path) => {
        const outcome = Promise.withResolvers<LocalDelegationOutcome>()
        const leave = Promise.withResolvers<void>()
        const f = await openDelegationFixture(path, composition, host, {
          async tool(boot, intent) {
            try {
              outcome.resolve(
                await boot.admitLocalDelegation(intent, childTask),
              )
            } catch (cause) {
              outcome.reject(cause)
            }
            await leave.promise
          },
        })
        try {
          const parent = await f.startParent({
            maxModelAttempts: 3,
            maxSteps: 3,
            maxToolCalls: 2,
          })
          const accepted = await outcome.promise
          if (accepted.status !== 'accepted')
            throw new Error(JSON.stringify(accepted))
          await f.childEntered.promise
          f.childFinished.resolve()
          await waitStatus(f.boot, f.who, accepted.execution, 'completed')
          leave.resolve()
          await waitStatus(f.boot, f.who, parent, 'completed')
          expect(f.model.requests).toHaveLength(3)
          expect(facts(path).childAdmissions).toHaveLength(1)
        } finally {
          f.childFinished.resolve()
          leave.resolve()
          expect((await f.boot.shutdown(shutdown())).status).toBe('stopped')
        }
      })
    }, 10_000)

    test('SQLite COMMIT 确认丢失并硬退出，重开按原调用核对双流且不再派发', async () => {
      await withSqliteFile(async (path) => {
        await killSqliteHostAt(
          crashHost,
          'delegation-ack-lost',
          path,
          composition,
        )
        const before = facts(path)
        expect(before.edges).toHaveLength(1)
        expect(before.childAdmissions).toHaveLength(1)
        expect(
          before.childEvents.map((event) => (event as { type: string }).type),
        ).toEqual(['thread/created', 'turn/created', 'item/created'])
        const lookup = database(path, (db) =>
          db
            .query<
              { threadId: string; turnId: string; invocationId: string },
              []
            >(
              'SELECT parent_thread_id AS threadId, parent_turn_id AS turnId, parent_invocation_id AS invocationId FROM harness_delegations',
            )
            .get(),
        )
        if (!lookup) throw new Error('缺少原父调用')
        const recovered: string[] = []
        let fenced = false
        const currentHost = 'delegation-recovery'
        const recovery = createBootStartupRecovery({
          clock: { now: Date.now },
          maxTargets: 3,
          maxRecoveryFacts: 8,
          async resolveScope() {
            return scope(currentHost, 'write')
          },
          async verifyRecovery({ admission }) {
            expect(fenced).toBe(true)
            expect(admission.hostEpoch).toBe('delegation-old')
            recovered.push(admission.proposedExecution.turnId)
            return { ok: true, value: null }
          },
        })
        const f = await openDelegationFixture(path, composition, currentHost, {
          async tool() {
            throw new Error('恢复不得再次派发')
          },
          startup: recovery.checkStartup,
          async verifyPreviousHost(previous) {
            fenced = previous.hostEpoch === 'delegation-old'
            return fenced
          },
        })
        try {
          const first = await f.boot.reconcileLocalDelegation(f.who, lookup)
          const repeat = await f.boot.reconcileLocalDelegation(f.who, lookup)
          expect(first).toMatchObject({
            status: 'confirmed',
            child: { turn: { turn: { status: 'interrupted' } } },
            receipt: { acceptedSeq: 2, status: 'created' },
          })
          expect(repeat).toEqual(first)
          expect(recovered).toHaveLength(2)
          if (first.status !== 'confirmed') throw new Error('缺少子接纳证据')
          expect(recovered).toEqual([first.execution.turnId, lookup.turnId])
          const durable = facts(path)
          expect(durable.turns).toEqual(
            before.turns.map((turn) => ({
              ...(turn as object),
              status: 'interrupted',
            })),
          )
          expect(durable.edges).toEqual(before.edges)
          expect(durable.parentEvents).toEqual(before.parentEvents)
          expect(durable.invalidReferences).toEqual([])
          expect(f.model.requests).toEqual([])
          expect(f.contexts).toEqual([])
        } finally {
          expect((await f.boot.shutdown(shutdown())).status).toBe('stopped')
        }
      })
    }, 20_000)
  })
}
