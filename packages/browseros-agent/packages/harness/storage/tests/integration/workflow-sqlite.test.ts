import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import type {
  WorkflowReceipt,
  WorkflowRunSnapshot,
  WorkflowStatus,
} from '@browseros/harness-protocol/domain/workflow'
import {
  type CoreBootstrap,
  createCoreBootstrap,
} from '../../../boot/src/core-bootstrap'
import {
  createHostLifecycle,
  type HostControlPlaneContext,
} from '../../../boot/src/lifecycle/host-lifecycle'
import { createBootStartupRecovery } from '../../../boot/src/lifecycle/startup-recovery'
import { createPluginBootstrap } from '../../../boot/src/plugin-bootstrap'
import {
  caller,
  requireSuccess,
  scope,
  withSqliteFile,
} from '../fixtures/core-sqlite-harness'
import { jobOptions } from '../fixtures/job-options'
import { loopFixture, modelFixture } from '../fixtures/native-loop'
import { killSqliteHostAt } from '../fixtures/sqlite-crash-process'
import { workflowRequest } from '../fixtures/workflow-request'

const child = join(
  import.meta.dir,
  '../fixtures/sqlite-workflow-crash-child.ts',
)

function dbRead<T>(path: string, read: (db: Database) => T): T {
  const db = new Database(path, { readonly: true })
  try {
    return read(db)
  } finally {
    db.close()
  }
}

function workflows(boot: CoreBootstrap) {
  if (!boot.workflows) throw new Error('Workflow 未装配')
  return boot.workflows
}

function target({
  workflowRunId,
  threadId,
}: Pick<WorkflowReceipt, 'workflowRunId' | 'threadId'>) {
  return { workflowRunId, threadId }
}

function stopOptions() {
  return { signal: AbortSignal.timeout(5_000), deadlineAt: Date.now() + 5_000 }
}

async function close(boot: CoreBootstrap) {
  expect(await boot.shutdown(stopOptions())).toMatchObject({
    status: 'stopped',
  })
}

async function waitFor(
  boot: CoreBootstrap,
  host: string,
  receipt: Pick<WorkflowReceipt, 'workflowRunId' | 'threadId'>,
  status: WorkflowStatus,
) {
  const deadlineAt = performance.now() + 3_000
  let latest: WorkflowRunSnapshot
  do {
    latest = requireSuccess(
      await workflows(boot).read(caller(host), target(receipt)),
    )
    if (latest.status === status) return latest
    await Bun.sleep(5)
  } while (performance.now() < deadlineAt)
  throw new Error(`Workflow 未进入 ${status}：${JSON.stringify(latest)}`)
}

function durableLinks(path: string) {
  return dbRead(path, (db) =>
    db
      .query<
        {
          workflowRunId: string
          threadId: string
          jobId: string
          turnId: string | null
          jobStatus: string
        },
        []
      >(`
    SELECT node.run_id AS workflowRunId, node.thread_id AS threadId, node.job_id AS jobId,
      job.turn_id AS turnId, job.status AS jobStatus
    FROM harness_workflow_nodes AS node
    JOIN harness_jobs AS job USING (profile_id, subject_id, thread_id, job_id, job_request_id)
    ORDER BY job.ordinal
  `)
      .all(),
  )
}

describe.each(['static', 'cordis'] as const)('%s Workflow', (composition) => {
  const bootstrap =
    composition === 'static' ? createCoreBootstrap : createPluginBootstrap

  test('就绪后只向可信 Host 发布入口，Agent Job 可获得唯一派发槽', async () => {
    await withSqliteFile(async (path) => {
      const host = 'workflow-host'
      const entered = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const model = modelFixture({
        finalStep: 1,
        beforeStep: () => release.promise,
        onExecute: () => entered.resolve(),
      })
      const fixture = loopFixture(path, model, false, undefined, host)
      const control = Promise.withResolvers<HostControlPlaneContext>()
      const lifecycle = await createHostLifecycle({
        composition,
        bootstrap: { ...fixture.options, jobs: jobOptions(host) },
        startupRollbackTimeoutMs: 5_000,
        controlPlane: {
          start: async (context) => control.resolve(context),
          async close() {},
        },
      })
      expect(lifecycle.workflows).toBeNull()
      try {
        await lifecycle.start()
        const services = (await control.promise).getServices()
        const service = lifecycle.workflows
        if (!services || !service) throw new Error('Workflow Host 未就绪')
        expect(Object.hasOwn(services, 'workflows')).toBe(false)
        const who = caller(host)
        const { thread } = requireSuccess(
          await services.facade.createThread(who, {}),
        )
        const receipt = requireSuccess(
          await service.submit(who, workflowRequest(thread.threadId)),
        )
        await entered.promise
        const snapshot = requireSuccess(
          await service.read(who, target(receipt)),
        )
        expect(snapshot).toMatchObject({
          status: 'running',
          node: { jobId: receipt.jobId, status: 'running' },
        })
        if (snapshot.node.kind !== 'agent') throw new Error('缺少原 Agent 节点')
        expect(durableLinks(path)).toEqual([
          {
            ...target(receipt),
            jobId: snapshot.node.jobId,
            turnId: snapshot.node.turnId,
            jobStatus: 'running',
          },
        ])
        expect(model.requests).toHaveLength(1)
      } finally {
        release.resolve()
        expect(await lifecycle.shutdown(stopOptions())).toMatchObject({
          status: 'stopped',
        })
        expect(lifecycle.workflows).toBeNull()
      }
    })
  })

  test('并发提交和版本冲突只保留原 Job，新版本保留自己的执行', async () => {
    await withSqliteFile(async (path) => {
      const host = 'workflow-submit'
      let held = true
      const jobSetup = jobOptions(host)
      const model = modelFixture({ finalStep: 1 })
      const fixture = loopFixture(path, model, false, undefined, host)
      const boot = await bootstrap({
        ...fixture.options,
        jobs: {
          ...jobSetup,
          resolveScope(request, signal) {
            if (held && request.operation === 'maintain')
              return Promise.resolve(null)
            return jobSetup.resolveScope(request, signal)
          },
        },
      })
      try {
        await boot.start()
        const who = caller(host)
        const { thread } = requireSuccess(
          await boot.facade.createThread(who, {}),
        )
        const baseline = workflowRequest(thread.threadId)
        const input = {
          ...baseline,
          definition: {
            ...baseline.definition,
            node: {
              ...baseline.definition.node,
              priority: -0,
              budget: { maxArtifactBytes: -0 },
            },
          },
        }
        const service = workflows(boot)
        const [left, right] = await Promise.all([
          service.submit(who, input),
          service.submit(who, {
            ...baseline,
            definition: {
              ...baseline.definition,
              node: {
                ...baseline.definition.node,
                budget: { maxArtifactBytes: 0 },
              },
            },
          }),
        ])
        const receipt = requireSuccess(left)
        expect(requireSuccess(right)).toEqual(receipt)
        const changed = {
          ...input,
          definition: {
            ...input.definition,
            node: { ...input.definition.node, priority: 8 },
          },
        }
        for (const request of [
          changed,
          { ...changed, requestId: 'different-run' },
        ])
          expect(await service.submit(who, request)).toMatchObject({
            ok: false,
            error: { data: { code: 'REQUEST_ID_CONFLICT' } },
          })
        expect(
          await service.read(
            {
              ...who,
              principal: { profileId: 'different', subjectId: 'different' },
            },
            target(receipt),
          ),
        ).toMatchObject({
          ok: false,
          error: { data: { code: 'PERMISSION_DENIED' } },
        })
        expect(
          dbRead(path, (db) =>
            db
              .query(`
          SELECT
            (SELECT count(*) FROM harness_jobs) AS jobs,
            (SELECT count(*) FROM harness_job_events) AS events,
            (SELECT count(*) FROM harness_workflow_definitions) AS definitions,
            (SELECT count(*) FROM harness_workflow_runs) AS runs,
            (SELECT count(*) FROM harness_workflow_nodes) AS nodes
        `)
              .get(),
          ),
        ).toEqual({ jobs: 1, events: 1, definitions: 1, runs: 1, nodes: 1 })
        expect(
          requireSuccess(await service.read(who, target(receipt))).status,
        ).toBe('queued')
        held = false
        const snapshot = await waitFor(boot, host, receipt, 'completed')
        expect(snapshot).toMatchObject({
          revision: 'r1',
          node: { jobId: receipt.jobId, jobSeq: 4, status: 'completed' },
        })
        expect(model.requests).toHaveLength(1)
        expect(requireSuccess(await service.submit(who, input))).toEqual(
          receipt,
        )
        const next = requireSuccess(
          await service.submit(who, {
            ...changed,
            requestId: 'new-version',
            definition: { ...changed.definition, revision: 'r2' },
          }),
        )
        expect(next.jobId).not.toBe(receipt.jobId)
        const updated = await waitFor(boot, host, next, 'completed')
        expect(updated.revision).toBe('r2')
        expect(
          requireSuccess(await service.read(who, target(receipt))),
        ).toEqual(snapshot)
        expect(model.requests).toHaveLength(2)
      } finally {
        held = false
        await close(boot)
      }
    })
  })

  test('容量拒绝只保留原 Workflow，取消排队节点零派发，运行节点等待实际退出', async () => {
    await withSqliteFile(async (path) => {
      const host = 'workflow-cancel'
      const entered = Promise.withResolvers<AbortSignal>()
      const release = Promise.withResolvers<void>()
      let held = true
      const jobSetup = jobOptions(host)
      const model = modelFixture({
        finalStep: 1,
        beforeStep: () => release.promise,
        finished: release.promise,
        onExecute: (_snapshot, input) => entered.resolve(input.signal),
      })
      const fixture = loopFixture(path, model, false, undefined, host)
      const boot = await bootstrap({
        ...fixture.options,
        jobs: {
          ...jobSetup,
          maxQueuedPerProfile: 1,
          resolveScope(request, signal) {
            if (held && request.operation === 'maintain')
              return Promise.resolve(null)
            return jobSetup.resolveScope(request, signal)
          },
        },
      })
      try {
        await boot.start()
        const who = caller(host)
        const { thread } = requireSuccess(
          await boot.facade.createThread(who, {}),
        )
        const service = workflows(boot)
        const first = requireSuccess(
          await service.submit(who, workflowRequest(thread.threadId)),
        )
        const next = workflowRequest(thread.threadId, 'second')
        expect(await service.submit(who, next)).toMatchObject({
          ok: false,
          error: { data: { code: 'RESOURCE_EXHAUSTED' } },
        })
        expect(durableLinks(path)).toHaveLength(1)
        expect(
          requireSuccess(await service.cancel(who, target(first))),
        ).toMatchObject({
          status: 'cancelled',
          node: { turnId: null },
        })
        const second = requireSuccess(await service.submit(who, next))
        held = false
        const signal = await entered.promise
        expect(
          requireSuccess(await service.cancel(who, target(second))).status,
        ).toBe('cancelling')
        expect(signal.aborted).toBe(true)
        expect(
          requireSuccess(await service.cancel(who, target(second))).status,
        ).toBe('cancelling')
        release.resolve()
        const terminal = await waitFor(boot, host, second, 'cancelled')
        expect(terminal.node.turnId).not.toBeNull()
        expect(durableLinks(path)).toHaveLength(2)
        expect(model.requests).toHaveLength(1)
      } finally {
        held = false
        release.resolve()
        await close(boot)
      }
    })
  })

  for (const boundary of [
    'receipt-lost',
    'tool-dispatched',
    'terminal',
  ] as const) {
    test(`硬退出后从原 Job 检查点恢复：${boundary}`, async () => {
      await withSqliteFile(async (path) => {
        await killSqliteHostAt(child, boundary, path, composition)
        const [before] = durableLinks(path)
        if (!before) throw new Error('缺少原 Workflow')
        const host = 'workflow-recovery'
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
              fenced = previous.hostEpoch === 'workflow-old'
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
          const result = await waitFor(
            boot,
            host,
            before,
            boundary === 'tool-dispatched' ? 'interrupted' : 'completed',
          )
          const replay = requireSuccess(
            await workflows(boot).submit(
              caller(host),
              workflowRequest(before.threadId),
            ),
          )
          expect(replay).toMatchObject({
            ...target(before),
            jobId: before.jobId,
          })
          expect(result.node.jobId).toBe(before.jobId)
          expect(durableLinks(path)).toHaveLength(1)
          expect(
            dbRead(path, (db) =>
              db.query('SELECT count(*) AS n FROM harness_turns').get(),
            ),
          ).toEqual({ n: 1 })
          if (boundary === 'receipt-lost') {
            expect(model.requests).toHaveLength(1)
            expect(result.node.turnId).not.toBeNull()
          } else {
            expect(model.requests).toHaveLength(0)
            expect(result.node.turnId).toBe(before.turnId)
          }
          if (boundary === 'tool-dispatched')
            expect(
              dbRead(path, (db) =>
                db
                  .query(
                    'SELECT dispatch_claimed FROM harness_tool_invocations',
                  )
                  .all(),
              ),
            ).toEqual([{ dispatch_claimed: 1 }])
        } finally {
          await close(boot)
        }
      })
    }, 20_000)
  }
})
