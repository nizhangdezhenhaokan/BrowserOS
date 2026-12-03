import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import type {
  PlanConfirmation,
  PlanSnapshot,
  PlanTarget,
} from '@browseros/harness-protocol/domain/plan'
import type { WorkflowStatus } from '@browseros/harness-protocol/domain/workflow'
import { PlanEventSchema } from '@browseros/harness-protocol/events/domain'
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
import { jobOptions } from '../fixtures/job-options'
import { loopFixture, modelFixture } from '../fixtures/native-loop'
import { planRequest } from '../fixtures/plan-request'
import { killSqliteHostAt } from '../fixtures/sqlite-crash-process'

const child = join(import.meta.dir, '../fixtures/sqlite-job-crash-child.ts')
type Plans = NonNullable<CoreBootstrap['plans']>

function target({ threadId, planId }: PlanTarget) {
  return { threadId, planId }
}

function plans(boot: CoreBootstrap) {
  if (!boot.plans) throw new Error('Plan 未装配')
  return boot.plans
}

function readDb<T>(path: string, read: (db: Database) => T): T {
  using db = new Database(path, { readonly: true })
  return read(db)
}

function counts(path: string) {
  return readDb(path, (db) =>
    db
      .query(`
    SELECT (SELECT count(*) FROM harness_plans) AS plans,
           (SELECT count(*) FROM harness_plan_events) AS planEvents,
           (SELECT count(*) FROM harness_workflow_runs) AS workflows,
           (SELECT count(*) FROM harness_workflow_definitions) AS definitions,
           (SELECT count(*) FROM harness_jobs) AS jobs,
           (SELECT count(*) FROM harness_job_events) AS jobEvents,
           (SELECT count(*) FROM harness_turns) AS turns
  `)
      .get(),
  )
}

const emptyExecution = {
  workflows: 0,
  definitions: 0,
  jobs: 0,
  jobEvents: 0,
  turns: 0,
}

async function close(host: Pick<HostLifecycle, 'shutdown'>) {
  expect(
    await host.shutdown({
      signal: AbortSignal.timeout(5_000),
      deadlineAt: Date.now() + 5_000,
    }),
  ).toMatchObject({ status: 'stopped' })
}

async function waitFor(
  service: Plans,
  host: string,
  plan: PlanTarget,
  status: WorkflowStatus,
) {
  const deadline = performance.now() + 5_000
  let snapshot: PlanSnapshot
  do {
    snapshot = requireSuccess(await service.read(caller(host), target(plan)))
    if (snapshot.workflow?.status === status) return snapshot
    await Bun.sleep(10)
  } while (performance.now() < deadline)
  throw new Error(`原 Workflow 未进入 ${status}: ${JSON.stringify(snapshot)}`)
}

/** 从独立连接核对确认事件、单节点和真正进入 Core 的输入。 */
function assertCompleted(
  path: string,
  receipt: PlanConfirmation,
  snapshot: PlanSnapshot,
  text: string,
) {
  expect(snapshot.workflow?.node.turnId).toEqual(expect.any(String))
  expect(snapshot.workflow?.node.jobSeq).toEqual(expect.any(Number))
  readDb(path, (db) => {
    expect(
      db
        .query(`
      SELECT p.revision, w.revision AS workflowRevision, p.confirmation_id AS requestId,
             w.run_id AS workflowRunId, n.job_id AS jobId, j.seq AS jobSeq,
             t.turn_id AS turnId, t.status, json_extract(a.admission_json, '$.request.input[0].text') AS input,
             json_extract(a.admission_json, '$.context.budget.limits.maxModelAttempts') AS maxAttempts
      FROM harness_plans p
      JOIN harness_workflow_runs w ON w.profile_id = p.profile_id AND w.subject_id = p.subject_id
        AND w.thread_id = p.thread_id AND w.run_id = p.workflow_run_id
      JOIN harness_workflow_nodes n ON n.profile_id = w.profile_id AND n.run_id = w.run_id
      JOIN harness_jobs j ON j.profile_id = n.profile_id AND j.job_id = n.job_id AND j.thread_id = p.thread_id
      JOIN harness_turns t ON t.profile_id = j.profile_id AND t.thread_id = j.thread_id AND t.turn_id = j.turn_id
        AND t.client_request_id = j.turn_request_id
      JOIN harness_admissions a ON a.profile_id = t.profile_id AND a.thread_id = t.thread_id
        AND a.client_request_id = t.client_request_id
      WHERE p.plan_id = ?
    `)
        .all(receipt.planId),
    ).toEqual([
      {
        revision: receipt.revision,
        workflowRevision: String(receipt.revision),
        requestId: receipt.requestId,
        workflowRunId: receipt.workflowRunId,
        jobId: receipt.jobId,
        jobSeq: snapshot.workflow?.node.jobSeq,
        turnId: snapshot.workflow?.node.turnId,
        status: 'completed',
        input: text,
        maxAttempts: 1,
      },
    ])
    const events = db
      .query<{ event_json: string }, [string]>(`
      SELECT event_json FROM harness_plan_events WHERE plan_id = ? ORDER BY seq
    `)
      .all(receipt.planId)
      .map(({ event_json }) => PlanEventSchema.parse(JSON.parse(event_json)))
    expect(events.map(({ seq }) => seq)).toEqual(
      Array.from({ length: snapshot.seq }, (_, i) => i + 1),
    )
    expect(events.at(-1)?.snapshot.phase).toEqual({
      status: 'submitted',
      confirmation: receipt,
    })
    expect(db.query('PRAGMA foreign_key_check').all()).toEqual([])
  })
}

describe.each(['static', 'cordis'] as const)('%s Plan', (composition) => {
  const bootstrap =
    composition === 'static' ? createCoreBootstrap : createPluginBootstrap

  test('可信 Host 只有确认最新 revision 才能并发接纳一次原 Workflow', () =>
    withSqliteFile(async (path) => {
      const host = 'plan-main'
      const model = modelFixture({ finalStep: 1 })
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
      expect(lifecycle.plans).toBeNull()
      try {
        await lifecycle.start()
        const services = (await control.promise).getServices()
        const service = lifecycle.plans
        if (!services || !service) throw new Error('Plan Host 未就绪')
        expect(Object.hasOwn(services, 'plans')).toBe(false)
        const who = caller(host)
        const { thread } = requireSuccess(
          await services.facade.createThread(who, {}),
        )
        const input = planRequest(thread.threadId)
        const draft = requireSuccess(await service.create(who, input))
        const text = '执行第二版计划'
        const node = { ...input.node, input: [{ type: 'text' as const, text }] }
        const edit = requireSuccess(
          await service.edit(who, {
            ...target(draft),
            expectedRevision: 1,
            node,
          }),
        )
        expect(edit).toMatchObject({
          revision: 2,
          seq: 2,
          phase: { status: 'draft' },
        })
        expect(requireSuccess(await service.create(who, input))).toEqual(draft)
        expect(await service.create(who, { ...input, node })).toMatchObject({
          ok: false,
          error: { data: { code: 'REQUEST_ID_CONFLICT' } },
        })
        const approval = {
          ...target(draft),
          requestId: 'approve',
          expectedRevision: 2,
        }
        expect(
          await service.confirm(who, { ...approval, expectedRevision: 1 }),
        ).toMatchObject({
          ok: false,
          error: { data: { code: 'STALE_RESOURCE' } },
        })
        expect(counts(path)).toEqual({
          plans: 1,
          planEvents: 2,
          ...emptyExecution,
        })
        const [left, right] = await Promise.all([
          service.confirm(who, approval),
          service.confirm(who, approval),
        ])
        const receipt = requireSuccess(left)
        expect(requireSuccess(right)).toEqual(receipt)
        const completed = await waitFor(service, host, receipt, 'completed')
        expect(completed).toMatchObject({ revision: 2, seq: 3 })
        assertCompleted(path, receipt, completed, text)
        expect(requireSuccess(await service.confirm(who, approval))).toEqual(
          receipt,
        )
        expect(
          await service.confirm(who, {
            ...approval,
            requestId: 'different-key',
          }),
        ).toMatchObject({
          ok: false,
          error: { data: { code: 'REQUEST_ID_CONFLICT' } },
        })
        expect(
          await service.edit(who, {
            ...target(draft),
            expectedRevision: 2,
            node: input.node,
          }),
        ).toMatchObject({
          ok: false,
          error: { data: { code: 'STALE_RESOURCE' } },
        })
        const other = requireSuccess(
          await service.create(who, planRequest(thread.threadId, 'other')),
        )
        expect(
          await service.confirm(who, {
            ...target(other),
            expectedRevision: 1,
            requestId: approval.requestId,
          }),
        ).toMatchObject({
          ok: false,
          error: { data: { code: 'REQUEST_ID_CONFLICT' } },
        })
        const cancelled = requireSuccess(
          await service.cancel(who, { ...target(other), expectedRevision: 1 }),
        )
        expect(cancelled).toMatchObject({
          revision: 1,
          seq: 2,
          phase: { status: 'cancelled' },
          workflow: null,
        })
        expect(
          await service.confirm(who, {
            ...target(other),
            expectedRevision: 1,
            requestId: 'cancelled',
          }),
        ).toMatchObject({
          ok: false,
          error: { data: { code: 'STALE_RESOURCE' } },
        })
        expect(counts(path)).toMatchObject({
          plans: 2,
          planEvents: 5,
          workflows: 1,
          jobs: 1,
          turns: 1,
        })
        expect(model.requests).toHaveLength(1)
      } finally {
        await close(lifecycle)
        expect(lifecycle.plans).toBeNull()
      }
    }))

  test('编辑与确认竞争时，只能按实际胜出的版本派发', () =>
    withSqliteFile(async (path) => {
      const host = 'plan-revision-race'
      const model = modelFixture({ finalStep: 1 })
      const { options } = loopFixture(path, model, false, undefined, host)
      const boot = await bootstrap({ ...options, jobs: jobOptions(host) })
      try {
        await boot.start()
        const who = caller(host)
        const service = plans(boot)
        const { thread } = requireSuccess(
          await boot.facade.createThread(who, {}),
        )
        const original = planRequest(thread.threadId)
        const draft = requireSuccess(await service.create(who, original))
        const request = {
          ...target(draft),
          expectedRevision: 1,
          requestId: 'race',
        }
        const changedText = '竞争编辑后的计划'
        const node = {
          ...original.node,
          input: [{ type: 'text' as const, text: changedText }],
        }
        const [edited, confirmed] = await Promise.all([
          service.edit(who, { ...target(draft), expectedRevision: 1, node }),
          service.confirm(who, request),
        ])
        const oldInput = original.node.input[0]
        if (oldInput?.type !== 'text') throw new Error('缺少原计划文本')
        const stale = { ok: false, error: { data: { code: 'STALE_RESOURCE' } } }
        let receipt: PlanConfirmation
        if (edited.ok) {
          expect(confirmed).toMatchObject(stale)
          expect(counts(path)).toEqual({
            plans: 1,
            planEvents: 2,
            ...emptyExecution,
          })
          receipt = requireSuccess(
            await service.confirm(who, {
              ...request,
              expectedRevision: edited.value.revision,
            }),
          )
        } else {
          expect(edited).toMatchObject(stale)
          receipt = requireSuccess(confirmed)
        }
        expect(receipt.revision).toBe(edited.ok ? 2 : 1)
        const completed = await waitFor(service, host, receipt, 'completed')
        assertCompleted(
          path,
          receipt,
          completed,
          edited.ok ? changedText : oldInput.text,
        )
        expect(counts(path)).toMatchObject({ workflows: 1, jobs: 1, turns: 1 })
      } finally {
        await close(boot)
      }
    }))

  test('回滚清除运行和 Job，提交回执丢失核对原版本与运行', () =>
    withSqliteFile(async (path) => {
      const host = 'plan-ack'
      const model = modelFixture({ finalStep: 1 })
      const { options } = loopFixture(path, model, false, undefined, host)
      const boot = await bootstrap({ ...options, jobs: jobOptions(host) })
      try {
        await boot.start()
        const who = caller(host)
        const service = plans(boot)
        const { thread } = requireSuccess(
          await boot.facade.createThread(who, {}),
        )
        const request = planRequest(thread.threadId)
        const draft = requireSuccess(await service.create(who, request))
        const approval = {
          ...target(draft),
          requestId: 'confirm',
          expectedRevision: 1,
        }
        using db = new Database(path)
        db.exec(
          "CREATE TRIGGER plan_test_rollback BEFORE INSERT ON harness_plan_events WHEN NEW.seq = 2 BEGIN SELECT RAISE(ABORT, 'test'); END;",
        )
        expect(await service.confirm(who, approval)).toMatchObject({
          ok: false,
        })
        expect(counts(path)).toEqual({
          plans: 1,
          planEvents: 1,
          ...emptyExecution,
        })
        expect(
          requireSuccess(await service.read(who, target(draft))).phase,
        ).toEqual({ status: 'draft' })
        db.exec('DROP TRIGGER plan_test_rollback')
        using commit = loseSqliteCommitAcknowledgement(
          "SELECT 1 FROM harness_plans WHERE status = 'submitted'",
        )
        const receipt = requireSuccess(await service.confirm(who, approval))
        expect(commit.lost()).toBe(true)
        expect(requireSuccess(await service.confirm(who, approval))).toEqual(
          receipt,
        )
        const completed = await waitFor(service, host, receipt, 'completed')
        const input = request.node.input[0]
        if (input?.type !== 'text') throw new Error('缺少计划文本')
        assertCompleted(path, receipt, completed, input.text)
        expect(model.requests).toHaveLength(1)
      } finally {
        await close(boot)
      }
    }))

  test('跨 Profile 及目标 Thread 拒绝访问，确认前撤权与派发前撤权均零模型执行', () =>
    withSqliteFile(async (path) => {
      const host = 'plan-access'
      const model = modelFixture({ finalStep: 1 })
      const { options } = loopFixture(path, model, false, undefined, host)
      const grant = jobOptions(host)
      const entered = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const dispatchDenied = {
        ok: false as const,
        error: {
          message: '授权已撤回',
          data: { code: 'PERMISSION_DENIED' as const, retryable: false },
        },
      }
      let revoked = false
      let checks = 0
      const boot = await bootstrap({
        ...options,
        jobs: {
          ...grant,
          resolveScope(request, signal) {
            if (revoked && request.operation === 'submit')
              return Promise.resolve(null)
            return grant.resolveScope(request, signal)
          },
        },
        core: {
          ...options.core,
          async authorizeDispatch() {
            if (++checks === 1) {
              entered.resolve()
              await release.promise
              return { ok: true, value: null }
            }
            return revoked ? dispatchDenied : { ok: true, value: null }
          },
        },
      })
      try {
        await boot.start()
        const who = caller(host)
        const foreign = {
          ...who,
          principal: { ...who.principal, profileId: 'another-profile' },
        }
        const service = plans(boot)
        const { thread } = requireSuccess(
          await boot.facade.createThread(who, {}),
        )
        const other = requireSuccess(
          await boot.facade.createThread(who, {}),
        ).thread
        const request = planRequest(thread.threadId)
        const denied = {
          ok: false,
          error: { data: { code: 'PERMISSION_DENIED' } },
        }
        expect(await service.create(foreign, request)).toMatchObject(denied)
        const draft = requireSuccess(await service.create(who, request))
        const approval = {
          ...target(draft),
          requestId: 'approve',
          expectedRevision: 1,
        }
        expect(await service.read(foreign, target(draft))).toMatchObject(denied)
        expect(await service.confirm(foreign, approval)).toMatchObject(denied)
        expect(
          await service.edit(foreign, {
            ...target(draft),
            expectedRevision: 1,
            node: request.node,
          }),
        ).toMatchObject(denied)
        expect(
          await service.cancel(foreign, {
            ...target(draft),
            expectedRevision: 1,
          }),
        ).toMatchObject(denied)
        expect(
          await service.confirm(who, { ...approval, threadId: other.threadId }),
        ).toMatchObject({
          ok: false,
          error: { data: { code: 'STALE_RESOURCE' } },
        })
        revoked = true
        expect(await service.confirm(who, approval)).toMatchObject(denied)
        expect(counts(path)).toEqual({
          plans: 1,
          planEvents: 1,
          ...emptyExecution,
        })
        revoked = false
        const receipt = requireSuccess(await service.confirm(who, approval))
        await entered.promise
        revoked = true
        release.resolve()
        const result = await waitFor(service, host, receipt, 'interrupted')
        expect(result.workflow?.jobId).toBe(receipt.jobId)
        expect(result.workflow?.node.turnId).toEqual(expect.any(String))
        expect(model.requests).toHaveLength(0)
      } finally {
        release.resolve()
        await close(boot)
      }
    }))

  test('取消确认丢失仍中断原 Turn，实际退出前保留 cancelling', () =>
    withSqliteFile(async (path) => {
      const host = 'plan-cancel'
      const entered = Promise.withResolvers<AbortSignal>()
      const release = Promise.withResolvers<void>()
      const model = modelFixture({
        finalStep: 1,
        beforeStep: () => release.promise,
        finished: release.promise,
        onExecute: (_snapshot, request) => entered.resolve(request.signal),
      })
      const { options } = loopFixture(path, model, false, undefined, host)
      const boot = await bootstrap({ ...options, jobs: jobOptions(host) })
      try {
        await boot.start()
        const service = plans(boot)
        const who = caller(host)
        const { thread } = requireSuccess(
          await boot.facade.createThread(who, {}),
        )
        const draft = requireSuccess(
          await service.create(who, planRequest(thread.threadId)),
        )
        const receipt = requireSuccess(
          await service.confirm(who, {
            ...target(draft),
            requestId: 'confirm',
            expectedRevision: 1,
          }),
        )
        const signal = await entered.promise
        const running = await waitFor(service, host, receipt, 'running')
        using ack = loseSqliteCommitAcknowledgement(
          "SELECT 1 FROM harness_jobs WHERE status = 'cancelling'",
        )
        const cancelling = requireSuccess(
          await service.cancel(who, {
            ...target(receipt),
            expectedRevision: 1,
          }),
        )
        expect(ack.lost()).toBe(true)
        expect(cancelling.workflow).toMatchObject({
          status: 'cancelling',
          node: { turnId: running.workflow?.node.turnId },
        })
        expect(signal.aborted).toBe(true)
        expect(
          (await waitFor(service, host, receipt, 'cancelling')).workflow?.jobId,
        ).toBe(receipt.jobId)
        release.resolve()
        const cancelled = await waitFor(service, host, receipt, 'cancelled')
        expect(cancelled.workflow?.node.turnId).toBe(
          running.workflow?.node.turnId,
        )
        expect(counts(path)).toMatchObject({
          plans: 1,
          planEvents: 2,
          workflows: 1,
          jobs: 1,
          turns: 1,
        })
      } finally {
        release.resolve()
        await close(boot)
      }
    }))

  for (const boundary of [
    'claimed',
    'turn-settled',
    'confirmation-lost',
  ] as const) {
    test(
      `硬退出恢复已确认的原版本和原 Workflow：${boundary}`,
      () =>
        withSqliteFile(async (path) => {
          await killSqliteHostAt(child, boundary, path, composition, 'plan')
          const original = readDb(path, (db) =>
            db
              .query<PlanConfirmation & { turnId: string | null }, []>(`
          SELECT p.plan_id AS planId, p.thread_id AS threadId, p.revision, p.confirmation_id AS requestId,
                 p.workflow_run_id AS workflowRunId, n.job_id AS jobId, j.turn_id AS turnId
          FROM harness_plans p
          JOIN harness_workflow_nodes n ON n.profile_id = p.profile_id AND n.run_id = p.workflow_run_id
          JOIN harness_jobs j ON j.profile_id = n.profile_id AND j.job_id = n.job_id
        `)
              .get(),
          )
          if (!original) throw new Error('旧 Host 尚未确认 Plan')
          const host = 'plan-recovered'
          const model = modelFixture({ finalStep: 1 })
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
            const service = plans(boot)
            const receipt = requireSuccess(
              await service.confirm(caller(host), {
                ...target(original),
                requestId: original.requestId,
                expectedRevision: original.revision,
              }),
            )
            const { turnId, ...expected } = original
            expect(receipt).toEqual(expected)
            const status =
              boundary === 'confirmation-lost' ? 'interrupted' : 'completed'
            const settled = await waitFor(service, host, original, status)
            if (boundary !== 'claimed')
              expect(settled.workflow?.node.turnId).toBe(turnId)
            expect(model.requests).toHaveLength(boundary === 'claimed' ? 1 : 0)
            expect(counts(path)).toMatchObject({
              plans: 1,
              planEvents: 2,
              workflows: 1,
              jobs: 1,
              turns: 1,
            })
          } finally {
            await close(boot)
          }
        }),
      20_000,
    )
  }
})
