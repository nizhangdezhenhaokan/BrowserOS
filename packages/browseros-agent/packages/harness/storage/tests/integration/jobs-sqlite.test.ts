import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import type {
  JobSnapshot,
  JobTarget,
} from '@browseros/harness-protocol/domain/job'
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
  loseSqliteCommitAcknowledgement,
  requireSuccess,
  scope,
  withSqliteFile,
} from '../fixtures/core-sqlite-harness'
import { jobOptions } from '../fixtures/job-options'
import { loopFixture, modelFixture } from '../fixtures/native-loop'
import { killSqliteHostAt } from '../fixtures/sqlite-crash-process'

const child = join(import.meta.dir, '../fixtures/sqlite-job-crash-child.ts')

function dbRead<T>(path: string, read: (db: Database) => T): T {
  const db = new Database(path, { readonly: true })
  try {
    return read(db)
  } finally {
    db.close()
  }
}

function service(boot: CoreBootstrap) {
  if (!boot.jobs) throw new Error('Jobs 未装配')
  return boot.jobs
}

async function close(boot: CoreBootstrap) {
  expect(
    await boot.shutdown({
      signal: AbortSignal.timeout(5_000),
      deadlineAt: Date.now() + 5_000,
    }),
  ).toMatchObject({ status: 'stopped' })
}

function request(threadId: string, jobRequestId = 'agent-job') {
  return {
    threadId,
    jobRequestId,
    input: [{ type: 'text' as const, text: '执行已入队任务' }],
  }
}

async function waitFor(
  boot: CoreBootstrap,
  host: string,
  { jobId, threadId }: JobTarget,
  status: JobSnapshot['status'],
) {
  const deadline = performance.now() + 3_000
  let observed: JobSnapshot | undefined
  do {
    observed = requireSuccess(
      await service(boot).read(caller(host), { jobId, threadId }),
    )
    if (observed.status === status) return observed
    if (
      observed.turnId &&
      ['completed', 'failed', 'cancelled', 'interrupted'].includes(
        observed.status,
      )
    ) {
      const { turn } = requireSuccess(
        await boot.facade.readTurn(caller(host), {
          threadId,
          turnId: observed.turnId,
        }),
      )
      throw new Error(`Job 未进入 ${status}：${JSON.stringify(turn)}`)
    }
    await Bun.sleep(5)
  } while (performance.now() < deadline)
  throw new Error(`Job 未进入 ${status}：${JSON.stringify(observed)}`)
}

describe.each(['static', 'cordis'] as const)('%s Jobs', (composition) => {
  const bootstrap =
    composition === 'static' ? createCoreBootstrap : createPluginBootstrap

  test('可信 Host 生命周期只在就绪期发布 Jobs', async () => {
    await withSqliteFile(async (path) => {
      const host = 'job-host'
      const model = modelFixture({ finalStep: 1 })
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
      expect(lifecycle.jobs).toBeNull()
      try {
        await lifecycle.start()
        const services = (await control.promise).getServices()
        if (!services || !lifecycle.jobs) throw new Error('Host 服务未就绪')
        expect(Object.hasOwn(services, 'jobs')).toBe(false)
        const who = caller(host)
        const { thread } = requireSuccess(
          await services.facade.createThread(who, {}),
        )
        requireSuccess(
          await lifecycle.jobs.submit(who, request(thread.threadId)),
        )
        const deadline = performance.now() + 3_000
        while (model.requests.length === 0 && performance.now() < deadline)
          await Bun.sleep(5)
        expect(model.requests).toHaveLength(1)
      } finally {
        expect(
          await lifecycle.shutdown({
            signal: AbortSignal.timeout(5_000),
            deadlineAt: Date.now() + 5_000,
          }),
        ).toMatchObject({ status: 'stopped' })
        expect(lifecycle.jobs).toBeNull()
      }
    })
  })

  test('并发幂等请求只接纳一个原 Turn，三个模型步骤和两个工具沿用 Native Loop', async () => {
    await withSqliteFile(async (path) => {
      const host = 'job-main'
      const links: unknown[] = []
      const model = modelFixture({
        onExecute() {
          links.push(
            dbRead(path, (db) =>
              db
                .query(`
            SELECT job.status, job.turn_id AS jobTurn, turn.turn_id AS turnId
            FROM harness_jobs AS job
            JOIN harness_turns AS turn USING (profile_id, thread_id, turn_id)
            JOIN harness_admissions AS admission USING (profile_id, thread_id, client_request_id)
            WHERE job.turn_request_id = admission.client_request_id
          `)
                .get(),
            ),
          )
        },
      })
      const fixture = loopFixture(path, model, false, undefined, host)
      const boot = await bootstrap({
        ...fixture.options,
        jobs: jobOptions(host),
      })
      const jobs = service(boot)
      try {
        await boot.start()
        const who = caller(host)
        const { thread } = requireSuccess(
          await boot.facade.createThread(who, {}),
        )
        const input = {
          ...request(thread.threadId),
          priority: -0,
          budget: { maxArtifactBytes: -0 },
        }
        const [left, right] = (
          await Promise.all([
            jobs.submit(who, input),
            jobs.submit(who, {
              ...input,
              priority: 0,
              budget: { maxArtifactBytes: 0 },
            }),
          ])
        ).map(requireSuccess)
        expect(left).toEqual(right)
        if (!left) throw new Error('缺少 Job 接纳凭据')
        const { jobId, threadId } = left
        expect(
          await jobs.submit(who, { ...input, priority: 100 }),
        ).toMatchObject({
          ok: false,
          error: { data: { code: 'REQUEST_ID_CONFLICT' } },
        })
        expect(
          await jobs.read(
            {
              ...who,
              type: 'internal',
              principal: { profileId: 'other', subjectId: 'other' },
            },
            { jobId, threadId },
          ),
        ).toMatchObject({
          ok: false,
          error: { data: { code: 'PERMISSION_DENIED' } },
        })
        const done = await waitFor(boot, host, left, 'completed')
        if (!done.turnId) throw new Error('Job 缺少原 Turn')
        expect(links).toEqual(
          Array.from({ length: 3 }, () => ({
            status: 'running',
            jobTurn: done.turnId,
            turnId: done.turnId,
          })),
        )
        expect(fixture.values).toEqual([1, 2])
        expect(
          requireSuccess(
            await boot.facade.readTurn(who, {
              threadId,
              turnId: done.turnId,
            }),
          ).turn.status,
        ).toBe('completed')
        const events = requireSuccess(
          await jobs.readEvents(who, { jobId, threadId }, 0, 10),
        )
        expect(
          events.map(({ seq, snapshot }) => [seq, snapshot.status]),
        ).toEqual([
          [1, 'queued'],
          [2, 'claimed'],
          [3, 'running'],
          [4, 'completed'],
        ])
        expect(
          requireSuccess(await jobs.readEvents(who, { jobId, threadId }, 2, 1)),
        ).toEqual(events.slice(2, 3))
        expect(requireSuccess(await jobs.submit(who, input))).toEqual(left)
        expect(
          dbRead(path, (db) =>
            db.query('SELECT count(*) AS n FROM harness_turns').get(),
          ),
        ).toEqual({ n: 1 })
      } finally {
        await close(boot)
      }
    })
  })

  test('原接纳回执丢失时结算原 Turn，后续 Job 仍能派发', () =>
    withSqliteFile(async (path) => {
      const host = 'job-live-admission-loss'
      const model = modelFixture({ finalStep: 1 })
      const { options } = loopFixture(path, model, false, undefined, host)
      const boot = await bootstrap({ ...options, jobs: jobOptions(host) })
      try {
        await boot.start()
        const who = caller(host)
        const jobs = service(boot)
        const first = requireSuccess(await boot.facade.createThread(who, {}))
        const next = requireSuccess(await boot.facade.createThread(who, {}))
        using commit = loseSqliteCommitAcknowledgement(
          "SELECT 1 FROM harness_jobs WHERE status = 'running'",
        )
        const original = requireSuccess(
          await jobs.submit(who, request(first.thread.threadId, 'lost')),
        )
        const later = requireSuccess(
          await jobs.submit(who, request(next.thread.threadId, 'later')),
        )
        const interrupted = await waitFor(boot, host, original, 'interrupted')
        await waitFor(boot, host, later, 'completed')
        expect(commit.lost()).toBe(true)
        expect(model.requests).toHaveLength(1)
        expect(
          dbRead(path, (db) =>
            db
              .query(
                'SELECT turn_id, status FROM harness_turns WHERE thread_id = ?',
              )
              .all(original.threadId),
          ),
        ).toEqual([{ turn_id: interrupted.turnId, status: 'interrupted' }])
      } finally {
        await close(boot)
      }
    }))

  test('已知未接纳的准备异常释放认领，之后沿原 Job 重试', () =>
    withSqliteFile(async (path) => {
      const host = 'job-preparation-failure'
      const model = modelFixture({ finalStep: 1 })
      const { options } = loopFixture(path, model, false, undefined, host)
      let failedThread: string | undefined
      let failed = false
      const boot = await bootstrap({
        ...options,
        jobs: jobOptions(host),
        core: {
          ...options.core,
          async resolveAdmissionPlan(input, signal) {
            if (!failed && input.thread.thread.threadId === failedThread) {
              failed = true
              throw new Error('模拟接纳准备失败')
            }
            return options.core.resolveAdmissionPlan(input, signal)
          },
        },
      })
      try {
        await boot.start()
        const who = caller(host)
        const jobs = service(boot)
        const first = requireSuccess(await boot.facade.createThread(who, {}))
        const next = requireSuccess(await boot.facade.createThread(who, {}))
        failedThread = first.thread.threadId
        const original = requireSuccess(
          await jobs.submit(who, request(failedThread, 'failed-prepare')),
        )
        const later = requireSuccess(
          await jobs.submit(who, request(next.thread.threadId, 'later')),
        )
        await waitFor(boot, host, later, 'completed')
        await waitFor(boot, host, original, 'completed')
        const { jobId, threadId } = original
        const events = requireSuccess(
          await jobs.readEvents(who, { jobId, threadId }, 0, 10),
        )
        expect(events.map(({ snapshot }) => snapshot.status)).toEqual([
          'queued',
          'claimed',
          'queued',
          'claimed',
          'running',
          'completed',
        ])
        expect(model.requests).toHaveLength(2)
      } finally {
        await close(boot)
      }
    }))

  test('维护被拒的队首任务让位，授权恢复后可再次取得认领', () =>
    withSqliteFile(async (path) => {
      const host = 'job-maintenance-denied'
      const model = modelFixture({ finalStep: 1 })
      const { options } = loopFixture(path, model, false, undefined, host)
      const setup = jobOptions(host)
      let deniedThread: string | undefined
      const boot = await bootstrap({
        ...options,
        jobs: {
          ...setup,
          async resolveScope(input, signal) {
            if (
              input.threadId === deniedThread &&
              input.operation === 'maintain'
            )
              return null
            return setup.resolveScope(input, signal)
          },
        },
      })
      try {
        await boot.start()
        const who = caller(host)
        const jobs = service(boot)
        const first = requireSuccess(await boot.facade.createThread(who, {}))
        const next = requireSuccess(await boot.facade.createThread(who, {}))
        deniedThread = first.thread.threadId
        const denied = requireSuccess(
          await jobs.submit(who, {
            ...request(deniedThread, 'denied'),
            priority: 100,
          }),
        )
        const later = requireSuccess(
          await jobs.submit(who, request(next.thread.threadId, 'later')),
        )
        await waitFor(boot, host, later, 'completed')
        const { jobId, threadId } = denied
        expect(
          requireSuccess(await jobs.read(who, { jobId, threadId })),
        ).toMatchObject({
          status: 'queued',
          turnId: null,
        })
        deniedThread = undefined
        await waitFor(boot, host, denied, 'completed')
        expect(model.requests).toHaveLength(2)
      } finally {
        await close(boot)
      }
    }))

  test('认领期间取消先提交时，原 Job 不创建 Turn', async () => {
    await withSqliteFile(async (path) => {
      const host = 'job-pre-cancel'
      const entered = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      const model = modelFixture({ finalStep: 1 })
      const fixture = loopFixture(path, model, false, undefined, host)
      const boot = await bootstrap({
        ...fixture.options,
        jobs: jobOptions(host),
        core: {
          ...fixture.options.core,
          async resolveAdmissionPlan(...args) {
            entered.resolve()
            await release.promise
            return fixture.options.core.resolveAdmissionPlan(...args)
          },
        },
      })
      try {
        await boot.start()
        const who = caller(host)
        const { thread } = requireSuccess(
          await boot.facade.createThread(who, {}),
        )
        const jobs = service(boot)
        const first = requireSuccess(
          await jobs.submit(who, request(thread.threadId, 'cancelled')),
        )
        await entered.promise
        expect(
          requireSuccess(
            await jobs.cancel(who, {
              jobId: first.jobId,
              threadId: first.threadId,
            }),
          ),
        ).toMatchObject({ status: 'cancelled', turnId: null })
        const second = requireSuccess(
          await jobs.submit(who, request(thread.threadId, 'next')),
        )
        release.resolve()
        await waitFor(boot, host, second, 'completed')
        expect(model.requests).toHaveLength(1)
        expect(
          dbRead(path, (db) =>
            db.query('SELECT count(*) AS n FROM harness_turns').get(),
          ),
        ).toEqual({ n: 1 })
      } finally {
        release.resolve()
        await close(boot)
      }
    })
  })

  test('已接纳的取消等待物理退出，期间保留唯一派发槽', async () => {
    await withSqliteFile(async (path) => {
      const host = 'job-live-cancel'
      const entered = Promise.withResolvers<AbortSignal>()
      const release = Promise.withResolvers<void>()
      const model = modelFixture({
        finalStep: 1,
        beforeStep: () => release.promise,
        finished: release.promise,
        onExecute: (_snapshot, input) => entered.resolve(input.signal),
      })
      const fixture = loopFixture(path, model, false, undefined, host)
      const boot = await bootstrap({
        ...fixture.options,
        jobs: { ...jobOptions(host), maxQueuedPerProfile: 1 },
      })
      try {
        await boot.start()
        const who = caller(host)
        const { thread } = requireSuccess(
          await boot.facade.createThread(who, {}),
        )
        const other = requireSuccess(
          await boot.facade.createThread(who, {}),
        ).thread
        const jobs = service(boot)
        const first = requireSuccess(
          await jobs.submit(who, request(thread.threadId, 'first')),
        )
        const signal = await entered.promise
        const second = requireSuccess(
          await jobs.submit(who, request(other.threadId, 'second')),
        )
        expect(
          await jobs.submit(who, request(other.threadId, 'full')),
        ).toMatchObject({
          ok: false,
          error: { data: { code: 'RESOURCE_EXHAUSTED' } },
        })
        expect(
          requireSuccess(
            await jobs.cancel(who, {
              jobId: first.jobId,
              threadId: first.threadId,
            }),
          ).status,
        ).toBe('cancelling')
        expect(signal.aborted).toBe(true)
        await waitFor(boot, host, second, 'queued')
        expect(model.requests).toHaveLength(1)
        release.resolve()
        await waitFor(boot, host, first, 'cancelled')
        await waitFor(boot, host, second, 'completed')
        expect(model.requests).toHaveLength(2)
      } finally {
        release.resolve()
        await close(boot)
      }
    })
  })

  test('队列按优先级及同优先级入队顺序派发', async () => {
    await withSqliteFile(async (path) => {
      const host = 'job-order'
      const entered = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      let heldThread: string | undefined
      const starts: string[] = []
      const model = modelFixture({
        finalStep: 1,
        beforeStep: (_step, { context }) =>
          context.execution.threadId === heldThread
            ? release.promise
            : undefined,
        onExecute(_snapshot, { context }) {
          const { threadId } = context.execution
          starts.push(threadId)
          if (threadId === heldThread) entered.resolve()
        },
      })
      const fixture = loopFixture(path, model, false, undefined, host)
      const boot = await bootstrap({
        ...fixture.options,
        jobs: jobOptions(host),
      })
      try {
        await boot.start()
        const who = caller(host)
        const thread = async () =>
          requireSuccess(await boot.facade.createThread(who, {})).thread
            .threadId
        heldThread = await thread()
        const low = await thread()
        const high = await thread()
        const highNext = await thread()
        const jobs = service(boot)
        requireSuccess(await jobs.submit(who, request(heldThread, 'hold')))
        await entered.promise
        const last = requireSuccess(await jobs.submit(who, request(low, 'low')))
        requireSuccess(
          await jobs.submit(who, { ...request(high, 'high'), priority: 8 }),
        )
        requireSuccess(
          await jobs.submit(who, { ...request(highNext, 'fifo'), priority: 8 }),
        )
        release.resolve()
        await waitFor(boot, host, last, 'completed')
        expect(starts).toEqual([heldThread, high, highNext, low])
      } finally {
        release.resolve()
        await close(boot)
      }
    })
  })

  test('Core 在实际派发前拒绝许可时，Agent Job 保留原 Turn 且零模型调用', async () => {
    await withSqliteFile(async (path) => {
      const host = 'job-revoked'
      const model = modelFixture({ finalStep: 1 })
      const fixture = loopFixture(path, model, false, undefined, host)
      let checks = 0
      const boot = await bootstrap({
        ...fixture.options,
        jobs: jobOptions(host),
        core: {
          ...fixture.options.core,
          async authorizeDispatch() {
            if (++checks === 1) return { ok: true, value: null }
            return {
              ok: false,
              error: {
                message: '授权已撤回',
                data: { code: 'PERMISSION_DENIED', retryable: false },
              },
            }
          },
        },
      })
      try {
        await boot.start()
        const who = caller(host)
        const { thread } = requireSuccess(
          await boot.facade.createThread(who, {}),
        )
        const job = requireSuccess(
          await service(boot).submit(who, request(thread.threadId)),
        )
        const done = await waitFor(boot, host, job, 'interrupted')
        expect(done.turnId).not.toBeNull()
        expect(checks).toBe(2)
        expect(model.requests).toEqual([])
      } finally {
        await close(boot)
      }
    })
  })

  for (const boundary of [
    'claimed',
    'confirmation-lost',
    'tool-dispatched',
    'turn-settled',
  ] as const) {
    test(`硬退出恢复原 Job：${boundary}`, async () => {
      await withSqliteFile(async (path) => {
        await killSqliteHostAt(child, boundary, path, composition)
        const before = dbRead(path, (db) =>
          db
            .query<
              {
                jobId: string
                threadId: string
                turnId: string | null
              },
              []
            >(
              'SELECT job_id AS jobId, thread_id AS threadId, turn_id AS turnId FROM harness_jobs',
            )
            .get(),
        )
        if (!before) throw new Error('缺少旧 Job')
        const host = 'job-recovery'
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
          expect(fenced).toBe(true)
          const status =
            boundary === 'claimed' || boundary === 'turn-settled'
              ? 'completed'
              : 'interrupted'
          const result = await waitFor(boot, host, before, status)
          expect(
            dbRead(path, (db) =>
              db.query('SELECT count(*) AS n FROM harness_turns').get(),
            ),
          ).toEqual({ n: 1 })
          if (boundary === 'claimed') {
            expect(model.requests).toHaveLength(1)
            expect(result.turnId).not.toBeNull()
          } else {
            expect(result.turnId).toBe(before.turnId)
            expect(model.requests).toHaveLength(0)
            expect(fixture.values).toEqual([])
          }
          if (boundary === 'tool-dispatched') {
            expect(
              dbRead(path, (db) =>
                db
                  .query(`
              SELECT dispatch_claimed AS claimed,
                (SELECT count(*) FROM harness_tool_observations) AS observations
              FROM harness_tool_invocations
            `)
                  .all(),
              ),
            ).toEqual([{ claimed: 1, observations: 0 }])
          }
        } finally {
          await close(boot)
        }
      })
    }, 20_000)
  }
})
