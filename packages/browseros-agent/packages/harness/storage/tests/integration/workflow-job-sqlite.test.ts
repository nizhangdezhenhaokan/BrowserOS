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
import { createBootStartupRecovery } from '../../../boot/src/lifecycle/startup-recovery'
import { createPluginBootstrap } from '../../../boot/src/plugin-bootstrap'
import {
  caller,
  requireSuccess,
  scope,
  withSqliteFile,
} from '../fixtures/core-sqlite-harness'
import { jobOptions, workflowJobRequest } from '../fixtures/job-options'
import { loopFixture, modelFixture } from '../fixtures/native-loop'
import { killSqliteHostAt } from '../fixtures/sqlite-crash-process'

const host = 'workflow-job-owner'
const who = caller(host)
const childScript = join(
  import.meta.dir,
  '../fixtures/sqlite-workflow-job-crash-child.ts',
)

function services(boot: CoreBootstrap) {
  if (!boot.jobs || !boot.workflows)
    throw new Error('Jobs 和 Workflow 需要同时装配')
  return { jobs: boot.jobs, workflows: boot.workflows }
}

async function close(boot: CoreBootstrap) {
  expect(
    await boot.shutdown({
      signal: AbortSignal.timeout(5_000),
      deadlineAt: Date.now() + 5_000,
    }),
  ).toMatchObject({ status: 'stopped' })
}

function key({ threadId, jobId }: JobTarget) {
  return { threadId, jobId }
}

async function waitFor(
  boot: CoreBootstrap,
  target: JobTarget,
  status: JobSnapshot['status'],
) {
  const { jobs } = services(boot)
  const deadlineAt = performance.now() + 4_000
  let last: JobSnapshot
  do {
    last = requireSuccess(await jobs.read(who, key(target)))
    if (last.status === status) return last
    await Bun.sleep(5)
  } while (performance.now() < deadlineAt)
  throw new Error(`父 Job 未达到 ${status}：${JSON.stringify(last)}`)
}

function evidence(path: string) {
  const db = new Database(path, { readonly: true })
  try {
    return {
      jobs: db
        .query<
          {
            job_id: string
            thread_id: string
            status: string
            kind: string
            turn_id: string | null
            workflow_run_id: string | null
            claim_token: string | null
            job_request_id: string
          },
          []
        >(`
        SELECT job_id, thread_id, status, kind, turn_id, workflow_run_id, claim_token, job_request_id
        FROM harness_jobs ORDER BY ordinal
      `)
        .all(),
      runs: db
        .query('SELECT run_id, cancel_requested FROM harness_workflow_runs')
        .all(),
      turns: db
        .query<{ turn_id: string; status: string }, []>(
          'SELECT turn_id, status FROM harness_turns',
        )
        .all(),
      toolCalls: db
        .query(
          'SELECT invocation_id, dispatch_claimed, snapshot_json FROM harness_tool_invocations',
        )
        .all(),
    }
  } finally {
    db.close()
  }
}

describe.each(['static', 'cordis'] as const)(
  '%s 单 Agent Workflow Job',
  (composition) => {
    const bootstrap =
      composition === 'static' ? createCoreBootstrap : createPluginBootstrap
    const options = { ...jobOptions(host), maxQueuedPerProfile: 1 }

    test(
      '队列容量为 1 时以唯一派发槽完成同一个父 Job、Workflow 与子 Turn',
      () =>
        withSqliteFile(async (path) => {
          const entered = Promise.withResolvers<void>()
          const release = Promise.withResolvers<void>()
          const model = modelFixture({
            finalStep: 1,
            onExecute: () => entered.resolve(),
            beforeStep: () => release.promise,
          })
          const fixture = loopFixture(path, model, false, undefined, host)
          const boot = await bootstrap({ ...fixture.options, jobs: options })
          try {
            await boot.start()
            const { thread } = requireSuccess(
              await boot.facade.createThread(who, {}),
            )
            const input = workflowJobRequest(thread.threadId)
            const { jobs, workflows } = services(boot)
            const [a, b] = await Promise.all([
              jobs.submit(who, {
                ...input,
                priority: -0,
                definition: {
                  ...input.definition,
                  node: { ...input.definition.node, priority: -0 },
                },
              }),
              jobs.submit(who, input),
            ])
            const receipt = requireSuccess(a)
            expect(requireSuccess(b)).toEqual(receipt)
            expect(
              await jobs.submit(who, { ...input, priority: 10 }),
            ).toMatchObject({
              ok: false,
              error: { data: { code: 'REQUEST_ID_CONFLICT' } },
            })
            await entered.promise
            const parent = requireSuccess(await jobs.read(who, key(receipt)))
            if (parent.kind !== 'workflow' || !parent.workflowRunId)
              throw new Error('缺少原 Workflow 关联')
            const workflowTarget = {
              workflowRunId: parent.workflowRunId,
              threadId: input.threadId,
            }
            expect(parent).toMatchObject({ status: 'running', turnId: null })
            const rows = evidence(path)
            expect(rows.jobs).toEqual([
              expect.objectContaining({
                job_id: parent.jobId,
                kind: 'workflow',
                workflow_run_id: parent.workflowRunId,
                turn_id: null,
                claim_token: null,
              }),
              expect.objectContaining({
                kind: 'agent',
                status: 'running',
                thread_id: input.threadId,
                claim_token: expect.any(String),
              }),
            ])
            const run = requireSuccess(
              await workflows.read(who, workflowTarget),
            )
            expect(run).toMatchObject({
              status: 'running',
              node: {
                jobId: rows.jobs[1]?.job_id,
                turnId: rows.jobs[1]?.turn_id,
              },
            })
            expect(
              model.requests[0]?.input.messages.find(
                ({ role }) => role === 'user',
              )?.content,
            ).toEqual(input.definition.node.input)
            release.resolve()
            expect(await waitFor(boot, receipt, 'completed')).toMatchObject({
              workflowRunId: parent.workflowRunId,
              turnId: null,
            })
            expect(
              requireSuccess(await workflows.read(who, workflowTarget)).status,
            ).toBe('completed')
            const events = requireSuccess(
              await jobs.readEvents(who, key(receipt), 0, 10),
            )
            expect(
              events.map((event) => [event.seq, event.snapshot.status]),
            ).toEqual([
              [1, 'queued'],
              [2, 'claimed'],
              [3, 'running'],
              [4, 'completed'],
            ])
            expect(events[3]?.snapshot).toMatchObject({
              kind: 'workflow',
              workflowRunId: parent.workflowRunId,
            })
            expect(requireSuccess(await jobs.submit(who, input))).toEqual(
              receipt,
            )
            expect(model.requests).toHaveLength(1)
          } finally {
            release.resolve()
            await close(boot)
          }
        }),
      12_000,
    )

    test.each(['cancel', 'revoke'] as const)(
      '认领后交接前 %s 时不创建子 Workflow',
      (boundary) =>
        withSqliteFile(async (path) => {
          const entered = Promise.withResolvers<void>()
          const release = Promise.withResolvers<void>()
          let submits = 0
          const model = modelFixture({ finalStep: 1 })
          const fixture = loopFixture(path, model, false, undefined, host)
          const boot = await bootstrap({
            ...fixture.options,
            jobs: {
              ...options,
              async resolveScope(input, signal) {
                if (input.operation === 'submit' && ++submits === 2) {
                  entered.resolve()
                  await release.promise
                  if (boundary === 'revoke') return null
                }
                return options.resolveScope(input, signal)
              },
            },
          })
          try {
            await boot.start()
            const { thread } = requireSuccess(
              await boot.facade.createThread(who, {}),
            )
            const { jobs } = services(boot)
            const receipt = requireSuccess(
              await jobs.submit(who, workflowJobRequest(thread.threadId)),
            )
            await entered.promise
            if (boundary === 'cancel')
              expect(
                requireSuccess(await jobs.cancel(who, key(receipt))).status,
              ).toBe('cancelled')
            release.resolve()
            expect(
              await waitFor(
                boot,
                receipt,
                boundary === 'cancel' ? 'cancelled' : 'failed',
              ),
            ).toMatchObject({
              workflowRunId: null,
              failureCode: boundary === 'revoke' ? 'PERMISSION_DENIED' : null,
            })
            const rows = evidence(path)
            expect(rows.runs).toEqual([])
            expect(rows.jobs).toHaveLength(1)
            expect(rows.turns).toEqual([])
            expect(model.requests).toEqual([])
          } finally {
            release.resolve()
            await close(boot)
          }
        }),
      12_000,
    )

    test(
      '取消已交接的父 Job 等待原 Agent Turn 实际退出',
      () =>
        withSqliteFile(async (path) => {
          const entered = Promise.withResolvers<AbortSignal>()
          const release = Promise.withResolvers<void>()
          const model = modelFixture({
            finalStep: 1,
            beforeStep: () => release.promise,
            finished: release.promise,
            onExecute: (_snapshot, input) => entered.resolve(input.signal),
          })
          const fixture = loopFixture(path, model, false, undefined, host)
          const boot = await bootstrap({ ...fixture.options, jobs: options })
          try {
            await boot.start()
            const { thread } = requireSuccess(
              await boot.facade.createThread(who, {}),
            )
            const { jobs, workflows } = services(boot)
            const receipt = requireSuccess(
              await jobs.submit(who, workflowJobRequest(thread.threadId)),
            )
            const signal = await entered.promise
            const parent = requireSuccess(await jobs.cancel(who, key(receipt)))
            if (parent.kind !== 'workflow' || !parent.workflowRunId)
              throw new Error('缺少原 Workflow 关联')
            expect(parent.status).toBe('cancelling')
            expect(signal.aborted).toBe(true)
            expect(
              evidence(path).jobs.map(({ status, claim_token }) => [
                status,
                claim_token !== null,
              ]),
            ).toEqual([
              ['cancelling', false],
              ['cancelling', true],
            ])
            release.resolve()
            expect(await waitFor(boot, receipt, 'cancelled')).toMatchObject({
              workflowRunId: parent.workflowRunId,
            })
            expect(
              requireSuccess(
                await workflows.read(who, {
                  threadId: thread.threadId,
                  workflowRunId: parent.workflowRunId,
                }),
              ).status,
            ).toBe('cancelled')
            const rows = evidence(path)
            const turnId = rows.jobs[1]?.turn_id
            if (!turnId) throw new Error('缺少原 Agent Turn')
            expect(rows.turns).toEqual([
              { turn_id: turnId, status: 'cancelled' },
            ])
          } finally {
            release.resolve()
            await close(boot)
          }
        }),
      12_000,
    )

    test(
      '固定定义版本冲突时整个交接回滚并结束原父 Job',
      () =>
        withSqliteFile(async (path) => {
          const model = modelFixture({ finalStep: 1 })
          const fixture = loopFixture(path, model, false, undefined, host)
          const boot = await bootstrap({ ...fixture.options, jobs: options })
          try {
            await boot.start()
            const { thread } = requireSuccess(
              await boot.facade.createThread(who, {}),
            )
            const { jobs } = services(boot)
            const input = workflowJobRequest(thread.threadId)
            const first = requireSuccess(await jobs.submit(who, input))
            await waitFor(boot, first, 'completed')
            const second = requireSuccess(
              await jobs.submit(who, {
                ...input,
                jobRequestId: 'conflicting-version',
                definition: {
                  ...input.definition,
                  node: {
                    ...input.definition.node,
                    input: [{ type: 'text', text: '该版本的新输入' }],
                  },
                },
              }),
            )
            expect(await waitFor(boot, second, 'failed')).toMatchObject({
              workflowRunId: null,
              failureCode: 'REQUEST_ID_CONFLICT',
            })
            const rows = evidence(path)
            expect(rows.jobs).toHaveLength(3)
            expect(rows.runs).toHaveLength(1)
            expect(rows.turns).toHaveLength(1)
            expect(model.requests).toHaveLength(1)
          } finally {
            await close(boot)
          }
        }),
      12_000,
    )

    test.each([
      'before-handoff',
      'handoff-ack-lost',
      'child-turn-settled',
      'child-tool-dispatched',
    ] as const)(
      '硬退出恢复 %s',
      (boundary) =>
        withSqliteFile(async (path) => {
          await killSqliteHostAt(
            childScript,
            boundary,
            path,
            composition === 'static' ? 'cordis' : 'static',
          )
          const before = evidence(path)
          const original = before.jobs[0]
          if (!original) throw new Error('缺少原 Workflow Job')
          const model = modelFixture({ finalStep: 1 })
          const fixture = loopFixture(path, model, false, undefined, host)
          const recovery = createBootStartupRecovery({
            clock: fixture.options.core.clock,
            maxTargets: 2,
            maxRecoveryFacts: 4,
            async resolveScope() {
              return scope(host, 'write')
            },
            async verifyRecovery({ admission }) {
              expect(admission.hostEpoch).toBe('workflow-job-old')
              expect(admission.proposedExecution.turnId).toBe(
                before.jobs[1]?.turn_id ?? '',
              )
              return { ok: true, value: null }
            },
          })
          const boot = await bootstrap({
            ...fixture.options,
            jobs: options,
            core: {
              ...fixture.options.core,
              checkStartup: recovery.checkStartup,
            },
            storage: {
              ...fixture.options.storage,
              async verifyPreviousHost(owner) {
                return (
                  owner.hostEpoch === 'workflow-job-old' &&
                  owner.generation === 1n
                )
              },
            },
          })
          try {
            await boot.start()
            const { jobs, workflows } = services(boot)
            const input = workflowJobRequest(
              original.thread_id,
              original.job_request_id,
            )
            const receipt = requireSuccess(await jobs.submit(who, input))
            expect(receipt.jobId).toBe(original.job_id)
            const terminal =
              boundary === 'child-tool-dispatched' ? 'interrupted' : 'completed'
            const result = await waitFor(boot, receipt, terminal)
            if (result.kind !== 'workflow' || !result.workflowRunId)
              throw new Error('缺少恢复后的 Workflow')
            const after = evidence(path)
            expect(after.jobs).toHaveLength(2)
            expect(after.runs).toHaveLength(1)
            expect(after.turns).toHaveLength(1)
            expect(after.jobs.map(({ status }) => status)).toEqual([
              terminal,
              terminal,
            ])
            if (original.workflow_run_id)
              expect(result.workflowRunId).toBe(original.workflow_run_id)
            if (before.jobs[1])
              expect(after.jobs[1]?.job_id).toBe(before.jobs[1].job_id)
            if (before.turns[0])
              expect(after.turns[0]?.turn_id).toBe(before.turns[0].turn_id)
            expect(after.toolCalls).toEqual(before.toolCalls)
            expect(model.requests).toHaveLength(before.turns.length ? 0 : 1)
            expect(
              requireSuccess(
                await workflows.read(who, {
                  threadId: receipt.threadId,
                  workflowRunId: result.workflowRunId,
                }),
              ).status,
            ).toBe(terminal)
          } finally {
            await close(boot)
          }
        }),
      30_000,
    )
  },
)
