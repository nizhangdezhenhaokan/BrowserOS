import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import type {
  WorkflowReceipt,
  WorkflowStatus,
} from '@browseros/harness-protocol/domain/workflow'
import {
  type CoreBootstrap,
  createCoreBootstrap,
} from '../../../boot/src/core-bootstrap'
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
import { sequentialWorkflowRequest } from '../fixtures/workflow-request'

const child = join(
  import.meta.dir,
  '../fixtures/sqlite-sequential-workflow-crash-child.ts',
)

function readDatabase<T>(path: string, read: (db: Database) => T) {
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

async function close(boot: CoreBootstrap) {
  expect(
    await boot.shutdown({
      signal: AbortSignal.timeout(5_000),
      deadlineAt: Date.now() + 5_000,
    }),
  ).toMatchObject({ status: 'stopped' })
}

async function waitFor(
  boot: CoreBootstrap,
  host: string,
  receipt: Parameters<typeof target>[0],
  status: WorkflowStatus,
) {
  const deadlineAt = performance.now() + 4_000
  do {
    const snapshot = requireSuccess(
      await workflows(boot).read(caller(host), target(receipt)),
    )
    if (snapshot.status === status) return snapshot
    await Bun.sleep(5)
  } while (performance.now() < deadlineAt)
  throw new Error(`顺序 Workflow 未进入 ${status}`)
}

function durableLinks(path: string) {
  return readDatabase(path, (db) =>
    db
      .query<
        {
          workflowRunId: string
          threadId: string
          jobId: string | null
          turnId: string | null
          input: string | null
          sourceTurnId: string | null
        },
        []
      >(`
    SELECT node.run_id AS workflowRunId, node.thread_id AS threadId, node.job_id AS jobId,
      job.turn_id AS turnId, job.request_json AS input, node.source_turn_id AS sourceTurnId
      FROM harness_workflow_nodes node
      LEFT JOIN harness_jobs job USING (profile_id, subject_id, thread_id, job_id, job_request_id)
     ORDER BY node.position
  `)
      .all(),
  )
}

describe.each(['static', 'cordis'] as const)(
  '%s 顺序 Workflow',
  (composition) => {
    const bootstrap =
      composition === 'static' ? createCoreBootstrap : createPluginBootstrap

    test('A 成功后原子绑定已提交的助手 Item 并只派发一次 B', async () => {
      await withSqliteFile(async (path) => {
        const host = 'sequential-success'
        const entered = Promise.withResolvers<void>()
        const release = Promise.withResolvers<void>()
        const resultA = 'A 的公开结果 {"变量": 42}'
        let modelCalls = 0
        const model = modelFixture({
          finalStep: 1,
          finalText: () => (modelCalls === 1 ? resultA : 'B 已审阅'),
          beforeStep: () => release.promise,
          onExecute: () => {
            modelCalls += 1
            entered.resolve()
          },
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
          const input = sequentialWorkflowRequest(thread.threadId)
          const receipt = requireSuccess(
            await workflows(boot).submit(who, input),
          )
          await entered.promise
          const initial = requireSuccess(
            await workflows(boot).read(who, target(receipt)),
          )
          expect(initial.nodes).toMatchObject([
            { nodeId: 'summarize', status: 'running' },
            { nodeId: 'review', status: 'waiting', jobId: null },
          ])
          expect(
            readDatabase(path, (db) =>
              db.query('SELECT count(*) AS n FROM harness_jobs').get(),
            ),
          ).toEqual({ n: 1 })
          release.resolve()
          const done = await waitFor(boot, host, receipt, 'completed')
          const [first, next] = durableLinks(path)
          if (!first?.turnId || !next?.turnId || !next.input)
            throw new Error('缺少两个节点的原 Turn')
          expect(next.turnId).not.toBe(first.turnId)
          expect(next.sourceTurnId).toBe(first.turnId)
          expect(JSON.parse(next.input).input).toEqual([
            { type: 'text', text: '审阅前一节点的结果' },
            {
              type: 'text',
              text: JSON.stringify({
                sourceNodeId: 'summarize',
                assistantText: resultA,
              }),
            },
          ])
          expect(done.nodes).toMatchObject([
            { turnId: first.turnId, status: 'completed', jobSeq: 4 },
            {
              turnId: next.turnId,
              status: 'completed',
              inputCheckpoint: { turnId: first.turnId, jobSeq: 4 },
            },
          ])
          expect(JSON.stringify(model.requests[1]?.input)).toContain(
            'sourceNodeId',
          )
          expect(model.requests).toHaveLength(2)
          expect(
            requireSuccess(await workflows(boot).submit(who, input)),
          ).toEqual(receipt)
        } finally {
          release.resolve()
          await close(boot)
        }
      })
    })

    test('A 完成与 B 接纳之间提交取消时，B 保持未入队', async () => {
      await withSqliteFile(async (path) => {
        const host = 'sequential-cancel'
        const entered = Promise.withResolvers<void>()
        const release = Promise.withResolvers<void>()
        const finishedLookup = Promise.withResolvers<void>()
        let submitted = false
        const model = modelFixture({ finalStep: 1 })
        const fixture = loopFixture(path, model, false, undefined, host)
        const jobSetup = jobOptions(host)
        const boot = await bootstrap({
          ...fixture.options,
          jobs: {
            ...jobSetup,
            async resolveScope(request, signal) {
              if (submitted && request.operation === 'submit') {
                entered.resolve()
                await release.promise
                finishedLookup.resolve()
              }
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
          const receipt = requireSuccess(
            await workflows(boot).submit(
              who,
              sequentialWorkflowRequest(thread.threadId),
            ),
          )
          submitted = true
          await entered.promise
          const snapshot = requireSuccess(
            await workflows(boot).cancel(who, target(receipt)),
          )
          expect(snapshot.status).toBe('cancelled')
          expect(snapshot.nodes).toMatchObject([
            { status: 'completed' },
            { status: 'skipped', jobId: null },
          ])
          release.resolve()
          await finishedLookup.promise
          await waitFor(boot, host, receipt, 'cancelled')
          expect(durableLinks(path).map(({ jobId }) => jobId)).toEqual([
            receipt.jobId,
            null,
          ])
          expect(model.requests).toHaveLength(1)
        } finally {
          release.resolve()
          await close(boot)
        }
      })
    })

    test('A 没有可绑定的公开助手文本时，记录失败并停止推进', async () => {
      await withSqliteFile(async (path) => {
        const host = 'sequential-missing'
        const model = modelFixture({ finalStep: 1, finalText: () => ' ' })
        const fixture = loopFixture(path, model, false, undefined, host)
        const boot = await bootstrap({
          ...fixture.options,
          jobs: jobOptions(host),
        })
        try {
          await boot.start()
          const who = caller(host)
          const { thread } = requireSuccess(
            await boot.facade.createThread(who, {}),
          )
          const receipt = requireSuccess(
            await workflows(boot).submit(
              who,
              sequentialWorkflowRequest(thread.threadId),
            ),
          )
          const stopped = await waitFor(boot, host, receipt, 'failed')
          expect(stopped.nodes).toMatchObject([
            { status: 'completed' },
            {
              status: 'failed',
              jobId: null,
              failureCode: 'WORKFLOW_INPUT_MISSING',
            },
          ])
          expect(model.requests).toHaveLength(1)
        } finally {
          await close(boot)
        }
      })
    })

    test('B 已被接纳时，取消沿 B 的原 Turn 传播并等待退出', async () => {
      await withSqliteFile(async (path) => {
        const host = 'sequential-cancel-second'
        const entered = Promise.withResolvers<AbortSignal>()
        const release = Promise.withResolvers<void>()
        let calls = 0
        const model = modelFixture({
          finalStep: 1,
          beforeStep: () => (calls === 2 ? release.promise : undefined),
          onExecute: (_snapshot, input) => {
            if (++calls === 2) entered.resolve(input.signal)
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
          const { thread } = requireSuccess(
            await boot.facade.createThread(who, {}),
          )
          const receipt = requireSuccess(
            await workflows(boot).submit(
              who,
              sequentialWorkflowRequest(thread.threadId),
            ),
          )
          const signal = await entered.promise
          const cancelling = requireSuccess(
            await workflows(boot).cancel(who, target(receipt)),
          )
          expect(cancelling).toMatchObject({
            status: 'cancelling',
            nodes: [{ status: 'completed' }, { status: 'cancelling' }],
          })
          expect(signal.aborted).toBe(true)
          release.resolve()
          const cancelled = await waitFor(boot, host, receipt, 'cancelled')
          expect(cancelled.nodes).toMatchObject([
            { status: 'completed' },
            { status: 'cancelled' },
          ])
          expect(model.requests).toHaveLength(2)
        } finally {
          release.resolve()
          await close(boot)
        }
      })
    })

    test('接纳 B 前按原主体复核授权，撤权时保留 A 的终态', async () => {
      await withSqliteFile(async (path) => {
        const host = 'sequential-revoked'
        let submitted = false
        const jobSetup = jobOptions(host)
        const model = modelFixture({ finalStep: 1 })
        const fixture = loopFixture(path, model, false, undefined, host)
        const boot = await bootstrap({
          ...fixture.options,
          jobs: {
            ...jobSetup,
            async resolveScope(request, signal) {
              if (submitted && request.operation === 'submit') return null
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
          const receipt = requireSuccess(
            await workflows(boot).submit(
              who,
              sequentialWorkflowRequest(thread.threadId),
            ),
          )
          submitted = true
          const failed = await waitFor(boot, host, receipt, 'failed')
          expect(failed.nodes).toMatchObject([
            { status: 'completed' },
            { status: 'failed', jobId: null, failureCode: 'PERMISSION_DENIED' },
          ])
          expect(model.requests).toHaveLength(1)
        } finally {
          await close(boot)
        }
      })
    })

    for (const boundary of [
      'before-advance',
      'advance-receipt-lost',
      'unknown-effect',
    ] as const) {
      test(`从持久检查点恢复 ${boundary}`, async () => {
        await withSqliteFile(async (path) => {
          await killSqliteHostAt(child, boundary, path, composition)
          const [firstBefore, nextBefore] = durableLinks(path)
          if (!firstBefore?.turnId || !firstBefore.jobId || !nextBefore)
            throw new Error('缺少旧 Workflow 节点')
          const host = 'sequential-recovery'
          const model = modelFixture({ finalStep: 1 })
          const fixture = loopFixture(path, model, false, undefined, host)
          let isolated = false
          const recovery = createBootStartupRecovery({
            clock: { now: Date.now },
            maxTargets: 5,
            maxRecoveryFacts: 20,
            async resolveScope() {
              return scope(host, 'write')
            },
            async verifyRecovery() {
              expect(isolated).toBe(true)
              return { ok: true, value: null }
            },
          })
          const boot = await bootstrap({
            ...fixture.options,
            jobs: jobOptions(host),
            storage: {
              ...fixture.options.storage,
              async verifyPreviousHost(previous) {
                isolated = previous.hostEpoch === 'sequential-old'
                return isolated
              },
            },
            core: {
              ...fixture.options.core,
              checkStartup: recovery.checkStartup,
            },
          })
          try {
            await boot.start()
            expect(isolated).toBe(true)
            const unknown = boundary === 'unknown-effect'
            const done = await waitFor(
              boot,
              host,
              firstBefore,
              unknown ? 'interrupted' : 'completed',
            )
            const [first, next] = durableLinks(path)
            expect(first?.turnId).toBe(firstBefore.turnId)
            expect(done.nodes?.[0].jobId).toBe(firstBefore.jobId)
            if (unknown) {
              expect(done.nodes?.[1]).toMatchObject({
                status: 'skipped',
                jobId: null,
              })
              expect(model.requests).toHaveLength(0)
              expect(
                readDatabase(path, (db) =>
                  db
                    .query(
                      'SELECT dispatch_claimed FROM harness_tool_invocations',
                    )
                    .all(),
                ),
              ).toEqual([{ dispatch_claimed: 1 }])
            } else {
              expect(model.requests).toHaveLength(1)
              expect(next?.sourceTurnId).toBe(firstBefore.turnId)
              expect(done.nodes?.[1]).toMatchObject({
                status: 'completed',
                jobId: next?.jobId,
              })
              if (boundary === 'advance-receipt-lost') {
                if (!nextBefore.jobId) throw new Error('B 的原 Job 未持久化')
                expect(next?.jobId).toBe(nextBefore.jobId)
              }
            }
            expect(
              readDatabase(path, (db) =>
                db.query('SELECT count(*) AS n FROM harness_turns').get(),
              ),
            ).toEqual({ n: unknown ? 1 : 2 })
          } finally {
            await close(boot)
          }
        })
      }, 20_000)
    }
  },
)
