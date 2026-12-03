import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import type {
  GoalSnapshot,
  GoalTarget,
} from '@browseros/harness-protocol/domain/goal'
import { GoalEventSchema } from '@browseros/harness-protocol/events/domain'
import {
  type CoreBootstrap,
  createCoreBootstrap,
} from '../../../boot/src/core-bootstrap'
import {
  createHostLifecycle,
  type HostControlPlaneContext,
  type HostLifecycle,
} from '../../../boot/src/lifecycle/host-lifecycle'
import { createBootStartupRecovery } from '../../../boot/src/lifecycle/startup-recovery'
import { createPluginBootstrap } from '../../../boot/src/plugin-bootstrap'
import {
  caller,
  loseSqliteCommitAcknowledgement,
  requireSuccess,
  scope,
  withSqliteFile,
} from '../fixtures/core-sqlite-harness'
import { goalRequest, goalText } from '../fixtures/goal-request'
import { jobOptions } from '../fixtures/job-options'
import { loopFixture, modelFixture } from '../fixtures/native-loop'
import { killSqliteHostAt } from '../fixtures/sqlite-crash-process'

const child = join(import.meta.dir, '../fixtures/sqlite-job-crash-child.ts')

function target({ threadId, goalId }: GoalTarget) {
  return { threadId, goalId }
}

function goals(boot: CoreBootstrap) {
  if (!boot.goals) throw new Error('Goal 未装配')
  return boot.goals
}

function readDb<T>(path: string, read: (db: Database) => T): T {
  using db = new Database(path, { readonly: true })
  return read(db)
}

function counts(path: string) {
  return readDb(path, (db) =>
    db
      .query(`
    SELECT (SELECT count(*) FROM harness_goals) AS goals,
           (SELECT count(*) FROM harness_goal_events) AS goalEvents,
           (SELECT count(*) FROM harness_jobs) AS jobs,
           (SELECT count(*) FROM harness_job_events) AS jobEvents,
           (SELECT count(*) FROM harness_turns) AS turns
  `)
      .get(),
  )
}

async function close(boot: Pick<HostLifecycle, 'shutdown'>) {
  expect(
    await boot.shutdown({
      signal: AbortSignal.timeout(5_000),
      deadlineAt: Date.now() + 5_000,
    }),
  ).toMatchObject({ status: 'stopped' })
}

async function waitFor(
  service: NonNullable<CoreBootstrap['goals']>,
  host: string,
  goal: GoalTarget,
  status: GoalSnapshot['status'],
) {
  const limit = performance.now() + 5_000
  let value: GoalSnapshot
  do {
    value = requireSuccess(await service.read(caller(host), target(goal)))
    if (value.status === status) return value
    if (
      ['succeeded', 'failed', 'cancelled', 'interrupted'].includes(value.status)
    )
      break
    await Bun.sleep(10)
  } while (performance.now() < limit)
  throw new Error(`Goal 未进入 ${status}：${JSON.stringify(value)}`)
}

/** 从独立连接核对事件、公用 Item 和原 Turn 私有接纳。 */
function assertEvidence(
  path: string,
  snapshot: GoalSnapshot,
  text: string,
  effectiveAttempts = snapshot.budget.maxModelAttempts,
) {
  readDb(path, (db) => {
    const events = db
      .query<{ event_json: string }, [string]>(`
      SELECT event_json FROM harness_goal_events WHERE goal_id = ? ORDER BY seq
    `)
      .all(snapshot.goalId)
      .map(({ event_json }) => GoalEventSchema.parse(JSON.parse(event_json)))
    expect(events.map(({ seq }) => seq)).toEqual(
      Array.from({ length: snapshot.revision }, (_, i) => i + 1),
    )
    expect(events[0]?.snapshot).toMatchObject({
      status: 'queued',
      revision: 1,
      source: { jobSeq: 1, turnId: null },
    })
    expect(events.at(-1)?.snapshot).toEqual(snapshot)
    expect(
      db
        .query(`
      SELECT job.job_id AS jobId, j.seq AS jobSeq, turn.turn_id AS turnId,
             i.item_id AS itemId, i.last_seq AS itemSeq, json_extract(i.item_json, '$.payload.text') AS text,
             json_extract(a.admission_json, '$.context.deadlineAt') AS deadline,
             json_extract(a.admission_json, '$.context.budget.limits.maxModelAttempts') AS attempts,
             json_extract(m.settlement_json, '$.result.usage.inputTokens') AS inputTokens,
             json_extract(m.settlement_json, '$.result.usage.outputTokens') AS outputTokens
      FROM harness_goals AS g
      JOIN harness_jobs AS job USING (profile_id, subject_id, thread_id, job_id)
      JOIN harness_job_events AS j ON j.profile_id = g.profile_id AND j.job_id = g.job_id AND j.seq = g.job_seq
      JOIN harness_admissions AS a ON a.profile_id = g.profile_id AND a.thread_id = g.thread_id
        AND a.client_request_id = job.turn_request_id
      JOIN harness_turns AS turn ON turn.profile_id = g.profile_id AND turn.thread_id = g.thread_id
        AND turn.client_request_id = a.client_request_id AND turn.turn_id = job.turn_id AND turn.turn_id = g.turn_id
      JOIN harness_items AS i ON i.profile_id = g.profile_id AND i.thread_id = g.thread_id
        AND i.turn_id = turn.turn_id AND i.item_id = g.item_id AND i.last_seq = g.item_seq
      JOIN harness_model_attempts AS m ON m.profile_id = g.profile_id AND m.thread_id = g.thread_id
        AND m.turn_id = turn.turn_id
      WHERE g.goal_id = ?
    `)
        .get(snapshot.goalId),
    ).toEqual({
      jobId: snapshot.jobId,
      jobSeq: snapshot.source.jobSeq,
      turnId: snapshot.source.turnId,
      itemId: snapshot.source.item?.itemId,
      itemSeq: snapshot.source.item?.itemSeq,
      text,
      deadline: snapshot.deadlineAt,
      attempts: effectiveAttempts,
      inputTokens: 30,
      outputTokens: 10,
    })
    expect(db.query('PRAGMA foreign_key_check').all()).toEqual([])
  })
}

describe.each(['static', 'cordis'] as const)('%s Goal', (composition) => {
  const bootstrap =
    composition === 'static' ? createCoreBootstrap : createPluginBootstrap

  test('可信 Host 并发接纳一个 Goal，与原 Turn 最后一条助手文本精确比较', () =>
    withSqliteFile(async (path) => {
      const host = 'goal-host'
      const model = modelFixture({ finalStep: 1, finalText: () => goalText })
      const { options } = loopFixture(path, model, false, undefined, host)
      const control = Promise.withResolvers<HostControlPlaneContext>()
      const lifecycle = await createHostLifecycle({
        composition,
        bootstrap: { ...options, jobs: jobOptions(host) },
        startupRollbackTimeoutMs: 5_000,
        controlPlane: {
          async start(context) {
            control.resolve(context)
          },
          async close() {},
        },
      })
      expect(lifecycle.goals).toBeNull()
      try {
        await lifecycle.start()
        const services = (await control.promise).getServices()
        const service = lifecycle.goals
        if (!services || !service) throw new Error('可信 Host Goal 未就绪')
        expect(Object.hasOwn(services, 'goals')).toBe(false)
        const who = caller(host)
        const { thread } = requireSuccess(
          await services.facade.createThread(who, {}),
        )
        const input = goalRequest(thread.threadId)
        const [first, second] = await Promise.all([
          service.create(who, input),
          service.create(who, structuredClone(input)),
        ])
        const receipt = requireSuccess(first)
        expect(requireSuccess(second)).toEqual(receipt)
        expect(receipt.revision).toBe(1)
        const mismatch = {
          ...input,
          successCondition: { ...input.successCondition, text: `${goalText} ` },
        }
        expect(await service.create(who, mismatch)).toMatchObject({
          ok: false,
          error: { data: { code: 'REQUEST_ID_CONFLICT' } },
        })
        const succeeded = await waitFor(service, host, receipt, 'succeeded')
        assertEvidence(path, succeeded, goalText)
        expect(
          await service.cancel(who, { ...target(receipt), revision: 1 }),
        ).toMatchObject({
          ok: false,
          error: { data: { code: 'STALE_RESOURCE' } },
        })
        expect(requireSuccess(await service.create(who, input))).toEqual(
          receipt,
        )
        const unmatched = requireSuccess(
          await service.create(who, {
            ...mismatch,
            requestId: 'mismatch',
            budget: { ...input.budget, maxModelAttempts: 2 },
          }),
        )
        const failed = await waitFor(service, host, unmatched, 'failed')
        expect(failed.failureCode).toBe('GOAL_CONDITION_NOT_MET')
        expect(failed.source.turnId).not.toBe(succeeded.source.turnId)
        assertEvidence(path, failed, goalText)
        expect(model.requests).toHaveLength(2)
        expect(counts(path)).toMatchObject({ goals: 2, jobs: 2, turns: 2 })
      } finally {
        await close(lifecycle)
        expect(lifecycle.goals).toBeNull()
      }
    }))

  test('Goal 写入回滚清除 Job 与事件，提交确认丢失只返回原凭据', () =>
    withSqliteFile(async (path) => {
      const host = 'goal-ack'
      const model = modelFixture({ finalStep: 1, finalText: () => goalText })
      const { options } = loopFixture(path, model, false, undefined, host)
      const boot = await bootstrap({ ...options, jobs: jobOptions(host) })
      try {
        await boot.start()
        const service = goals(boot)
        const who = caller(host)
        const { thread } = requireSuccess(
          await boot.facade.createThread(who, {}),
        )
        const input = goalRequest(thread.threadId)
        using db = new Database(path)
        db.exec(
          "CREATE TRIGGER goal_test_rollback BEFORE INSERT ON harness_goal_events BEGIN SELECT RAISE(ABORT, 'goal test'); END;",
        )
        expect(await service.create(who, input)).toMatchObject({ ok: false })
        expect(counts(path)).toEqual({
          goals: 0,
          goalEvents: 0,
          jobs: 0,
          jobEvents: 0,
          turns: 0,
        })
        db.exec('DROP TRIGGER goal_test_rollback')
        using commit = loseSqliteCommitAcknowledgement(
          'SELECT 1 FROM harness_goals WHERE revision = 1',
        )
        const receipt = requireSuccess(await service.create(who, input))
        expect(commit.lost()).toBe(true)
        expect(requireSuccess(await service.create(who, input))).toEqual(
          receipt,
        )
        assertEvidence(
          path,
          await waitFor(service, host, receipt, 'succeeded'),
          goalText,
        )
        expect(counts(path)).toMatchObject({ goals: 1, jobs: 1, turns: 1 })
      } finally {
        await close(boot)
      }
    }))

  test('跨 Profile 拒绝创建、读取和取消，撤权后的原 Goal 零派发', () =>
    withSqliteFile(async (path) => {
      const host = 'goal-revoke'
      const model = modelFixture({ finalStep: 1 })
      const { options } = loopFixture(path, model, false, undefined, host)
      const grant = jobOptions(host)
      const ready = Promise.withResolvers<void>()
      const proceed = Promise.withResolvers<void>()
      let revoked = false
      let checks = 0
      const boot = await bootstrap({
        ...options,
        jobs: {
          ...grant,
          resolveScope(request, signal) {
            if (
              revoked &&
              (request.operation === 'submit' || request.operation === 'cancel')
            )
              return Promise.resolve(null)
            return grant.resolveScope(request, signal)
          },
        },
        core: {
          ...options.core,
          async authorizeDispatch() {
            if (++checks === 1) {
              ready.resolve()
              await proceed.promise
              return { ok: true, value: null }
            }
            return revoked
              ? {
                  ok: false,
                  error: {
                    message: '授权已撤回',
                    data: { code: 'PERMISSION_DENIED', retryable: false },
                  },
                }
              : { ok: true, value: null }
          },
        },
      })
      try {
        await boot.start()
        const service = goals(boot)
        const who = caller(host)
        const foreign = {
          ...who,
          principal: {
            profileId: 'foreign',
            subjectId: who.principal.subjectId,
          },
        }
        const { thread } = requireSuccess(
          await boot.facade.createThread(who, {}),
        )
        const input = goalRequest(thread.threadId)
        const denied = {
          ok: false,
          error: { data: { code: 'PERMISSION_DENIED' } },
        }
        expect(await service.create(foreign, input)).toMatchObject(denied)
        expect(counts(path)).toMatchObject({ jobs: 0, turns: 0 })
        const receipt = requireSuccess(await service.create(who, input))
        expect(await service.read(foreign, target(receipt))).toMatchObject(
          denied,
        )
        expect(
          await service.cancel(foreign, { ...target(receipt), revision: 1 }),
        ).toMatchObject(denied)
        await ready.promise
        revoked = true
        proceed.resolve()
        expect(await service.create(who, input)).toMatchObject(denied)
        const result = await waitFor(service, host, receipt, 'interrupted')
        expect(
          await service.cancel(who, {
            ...target(receipt),
            revision: result.revision,
          }),
        ).toMatchObject(denied)
        expect(result.source).toMatchObject({
          jobStatus: 'interrupted',
          item: null,
        })
        expect(result.source.turnId).not.toBeNull()
        expect(model.requests).toHaveLength(0)
      } finally {
        proceed.resolve()
        await close(boot)
      }
    }))

  test('排队期限及 Core 预算限制原执行，过期 Goal 零接纳', () =>
    withSqliteFile(async (path) => {
      const host = 'goal-budget'
      const entered = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const model = modelFixture({
        finalStep: 1,
        finalText: () => goalText,
        onExecute: () => entered.resolve(),
        beforeStep: () => release.promise,
      })
      const { options } = loopFixture(path, model, false, undefined, host)
      const boot = await bootstrap({
        ...options,
        jobs: jobOptions(host),
        core: {
          ...options.core,
          async resolveAdmissionPlan(input, signal) {
            const result = await options.core.resolveAdmissionPlan(
              input,
              signal,
            )
            if (!result.ok) return result
            const { budget } = result.value
            return {
              ok: true,
              value: {
                ...result.value,
                budget: {
                  ...budget,
                  limits: { ...budget.limits, maxModelAttempts: 1 },
                },
              },
            }
          },
        },
      })
      try {
        await boot.start()
        const service = goals(boot)
        const who = caller(host)
        const { thread } = requireSuccess(
          await boot.facade.createThread(who, {}),
        )
        const initial = {
          ...goalRequest(thread.threadId),
          budget: { maxModelAttempts: 4 },
        }
        expect(
          await service.create(who, { ...initial, deadlineAt: Date.now() - 1 }),
        ).toMatchObject({
          ok: false,
          error: { data: { code: 'STALE_RESOURCE' } },
        })
        const blocker = requireSuccess(await service.create(who, initial))
        await entered.promise
        const deadlineAt = Date.now() + 400
        const expires = requireSuccess(
          await service.create(who, {
            ...initial,
            requestId: 'expires',
            deadlineAt,
          }),
        )
        expect(
          requireSuccess(await service.read(who, target(expires))).status,
        ).toBe('queued')
        await Bun.sleep(Math.max(0, deadlineAt - Date.now() + 20))
        release.resolve()
        assertEvidence(
          path,
          await waitFor(service, host, blocker, 'succeeded'),
          goalText,
          1,
        )
        const expired = await waitFor(service, host, expires, 'failed')
        expect(expired).toMatchObject({
          failureCode: 'GOAL_DEADLINE_EXCEEDED',
          source: { turnId: null, item: null },
        })
        const capped = requireSuccess(
          await service.create(who, {
            ...initial,
            requestId: 'capped',
            budget: { maxModelAttempts: 0 },
          }),
        )
        const failed = await waitFor(service, host, capped, 'failed')
        expect(failed.source.turnId).not.toBeNull()
        expect(failed.source.item).toBeNull()
        expect(failed.failureCode).toBe('native-loop-budget-exhausted')
        expect(model.requests).toHaveLength(1)
        expect(counts(path)).toMatchObject({ goals: 3, jobs: 3, turns: 2 })
      } finally {
        release.resolve()
        await close(boot)
      }
    }))

  test('接纳准备跨过 Goal 绝对期限时零 Turn、零模型调用', () =>
    withSqliteFile(async (path) => {
      const host = 'goal-admission-expiry'
      const model = modelFixture({ finalStep: 1 })
      const { options } = loopFixture(path, model, false, undefined, host)
      // 只在接纳准备完成后推进同一个 Host 时钟，消除计时抖动。
      let advanceBy = 0
      const boot = await bootstrap({
        ...options,
        jobs: jobOptions(host),
        core: {
          ...options.core,
          clock: { now: () => Date.now() + advanceBy },
          async resolveAdmissionPlan(input, signal) {
            const plan = await options.core.resolveAdmissionPlan(input, signal)
            advanceBy = 120_000
            return plan
          },
        },
      })
      try {
        await boot.start()
        const who = caller(host)
        const { thread } = requireSuccess(
          await boot.facade.createThread(who, {}),
        )
        const service = goals(boot)
        const receipt = requireSuccess(
          await service.create(who, goalRequest(thread.threadId)),
        )
        const result = await waitFor(service, host, receipt, 'failed')
        expect(result.source).toMatchObject({
          turnId: null,
          jobStatus: 'failed',
        })
        expect(model.requests).toHaveLength(0)
        expect(counts(path)).toMatchObject({ goals: 1, jobs: 1, turns: 0 })
      } finally {
        advanceBy = 0
        await close(boot)
      }
    }))

  test('取消回执丢失仍交接原 Turn，物理退出前保持 cancelling', () =>
    withSqliteFile(async (path) => {
      const host = 'goal-cancel'
      const entered = Promise.withResolvers<AbortSignal>()
      const release = Promise.withResolvers<void>()
      const model = modelFixture({
        finalStep: 1,
        onExecute: (_snapshot, input) => entered.resolve(input.signal),
        beforeStep: () => release.promise,
        finished: release.promise,
      })
      const { options } = loopFixture(path, model, false, undefined, host)
      const boot = await bootstrap({ ...options, jobs: jobOptions(host) })
      try {
        await boot.start()
        const who = caller(host)
        const service = goals(boot)
        const { thread } = requireSuccess(
          await boot.facade.createThread(who, {}),
        )
        const receipt = requireSuccess(
          await service.create(who, goalRequest(thread.threadId)),
        )
        const signal = await entered.promise
        const running = await waitFor(service, host, receipt, 'running')
        using commit = loseSqliteCommitAcknowledgement(
          "SELECT 1 FROM harness_jobs WHERE status = 'cancelling'",
        )
        const cancelling = requireSuccess(
          await service.cancel(who, {
            ...target(receipt),
            revision: running.revision,
          }),
        )
        expect(commit.lost()).toBe(true)
        expect(signal.aborted).toBe(true)
        expect(cancelling).toMatchObject({
          status: 'cancelling',
          source: { turnId: running.source.turnId },
        })
        expect(await waitFor(service, host, receipt, 'cancelling')).toEqual(
          cancelling,
        )
        release.resolve()
        const cancelled = await waitFor(service, host, receipt, 'cancelled')
        expect(cancelled).toMatchObject({
          source: {
            turnId: running.source.turnId,
            jobStatus: 'cancelled',
            item: null,
          },
        })
        expect(counts(path)).toMatchObject({ goals: 1, jobs: 1, turns: 1 })
      } finally {
        release.resolve()
        await close(boot)
      }
    }))

  for (const boundary of [
    'claimed',
    'turn-settled',
    'tool-dispatched',
    'confirmation-lost',
  ] as const) {
    test(
      `硬退出后恢复原 Goal、Job 和 Turn：${boundary}`,
      () =>
        withSqliteFile(async (path) => {
          await killSqliteHostAt(child, boundary, path, composition, 'goal')
          const before = readDb(path, (db) =>
            db
              .query<{ snapshot_json: string }, []>(
                'SELECT snapshot_json FROM harness_goals',
              )
              .get(),
          )
          if (!before) throw new Error('旧 Host 缺少持久 Goal')
          const original: GoalSnapshot = JSON.parse(before.snapshot_json)
          const host = 'goal-recovered'
          const model = modelFixture({
            finalStep: 1,
            finalText: () => goalText,
          })
          const fixture = loopFixture(path, model, false, undefined, host)
          let fenced = false
          const recovery = createBootStartupRecovery({
            clock: { now: Date.now },
            maxTargets: 5,
            maxRecoveryFacts: 20,
            async resolveScope() {
              return scope(host, 'write')
            },
            async verifyRecovery() {
              expect(fenced).toBe(true)
              return { ok: true, value: null }
            },
          })
          const boot = await bootstrap({
            ...fixture.options,
            jobs: jobOptions(host),
            storage: {
              ...fixture.options.storage,
              async verifyPreviousHost(previous) {
                fenced = previous.hostEpoch === 'job-old'
                return fenced
              },
            },
            core: {
              ...fixture.options.core,
              checkStartup: recovery.checkStartup,
            },
          })
          try {
            await boot.start()
            expect(fenced).toBe(true)
            const status =
              boundary === 'claimed' || boundary === 'turn-settled'
                ? 'succeeded'
                : 'interrupted'
            const result = await waitFor(goals(boot), host, original, status)
            expect(result.jobId).toBe(original.jobId)
            if (boundary !== 'claimed')
              expect(result.source.turnId).toBe(original.source.turnId)
            expect(result.revision).toBeGreaterThan(original.revision)
            expect(model.requests).toHaveLength(boundary === 'claimed' ? 1 : 0)
            expect(counts(path)).toMatchObject({ goals: 1, jobs: 1, turns: 1 })
            if (status === 'succeeded') assertEvidence(path, result, goalText)
            else {
              expect(result.source).toMatchObject({
                jobStatus: 'interrupted',
                item: null,
              })
              expect(fixture.values).toEqual([])
            }
          } finally {
            await close(boot)
          }
        }),
      20_000,
    )
  }
})
