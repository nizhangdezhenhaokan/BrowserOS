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
import {
  jobOptions,
  sequentialWorkflowJobRequest,
} from '../fixtures/job-options'
import { loopFixture, modelFixture } from '../fixtures/native-loop'
import { killSqliteHostAt } from '../fixtures/sqlite-crash-process'

const host = 'workflow-job-sequence'
const who = caller(host)
const options = { ...jobOptions(host), maxQueuedPerProfile: 1 }
const child = join(
  import.meta.dir,
  '../fixtures/sqlite-sequential-workflow-crash-child.ts',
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

async function readParent(boot: CoreBootstrap, target: JobTarget) {
  const record = requireSuccess(
    await services(boot).jobs.read(who, key(target)),
  )
  if (record.kind !== 'workflow' || !record.workflowRunId)
    throw new Error('缺少父 Job 的 Workflow 关联')
  return { ...record, workflowRunId: record.workflowRunId }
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
      parent: db
        .query<
          {
            job_id: string
            thread_id: string
            workflow_run_id: string
            status: string
            claim_token: string | null
          },
          []
        >(`
        SELECT job_id, thread_id, workflow_run_id, status, claim_token
        FROM harness_jobs WHERE kind = 'workflow'
      `)
        .get(),
      nodes: db
        .query<
          {
            job_id: string | null
            turn_id: string | null
            status: string | null
            source_turn_id: string | null
            source_item_id: string | null
            source_item_seq: number | null
            source_job_seq: number | null
          },
          []
        >(`
        SELECT node.job_id, job.turn_id, job.status, node.source_turn_id, node.source_item_id, node.source_item_seq, node.source_job_seq
        FROM harness_workflow_nodes AS node LEFT JOIN harness_jobs AS job ON job.profile_id = node.profile_id AND job.job_id = node.job_id
        ORDER BY node.position
      `)
        .all(),
      jobs: db
        .query(
          'SELECT job_id, kind, status, claim_token IS NOT NULL AS active FROM harness_jobs ORDER BY ordinal',
        )
        .all(),
      runs: db
        .query('SELECT run_id, cancel_requested FROM harness_workflow_runs')
        .all(),
      turns: db
        .query(
          'SELECT turn_id, status FROM harness_turns ORDER BY accepted_seq',
        )
        .all(),
      calls: db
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
  '%s 顺序双 Agent Workflow Job',
  (composition) => {
    const bootstrap =
      composition === 'static' ? createCoreBootstrap : createPluginBootstrap

    test.each(['complete', 'cancel-job', 'cancel-workflow'] as const)(
      '第二 Agent 取得唯一槽位并驱动父 Job %s',
      (mode) =>
        withSqliteFile(async (path) => {
          const entered = Promise.withResolvers<AbortSignal>()
          const release = Promise.withResolvers<void>()
          const firstText = '首 Agent 已提交的摘要'
          const model = modelFixture({
            finalStep: 1,
            finalText: () => firstText,
            beforeStep: () =>
              model.requests.length === 2 ? release.promise : undefined,
            onExecute: (_snapshot, input) => {
              if (model.requests.length === 2) entered.resolve(input.signal)
            },
          })
          const fixture = loopFixture(path, model, false, undefined, host)
          const boot = await bootstrap({ ...fixture.options, jobs: options })
          try {
            await boot.start()
            const { thread } = requireSuccess(
              await boot.facade.createThread(who, {}),
            )
            const { jobs, workflows } = services(boot)
            const request = sequentialWorkflowJobRequest(thread.threadId)
            const [a, b] = await Promise.all([
              jobs.submit(who, request),
              jobs.submit(who, { ...request, priority: 0 }),
            ])
            const receipt = requireSuccess(a)
            expect(requireSuccess(b)).toEqual(receipt)
            const signal = await entered.promise
            const parent = await readParent(boot, receipt)
            const target = {
              threadId: parent.threadId,
              workflowRunId: parent.workflowRunId,
            }
            expect(parent).toMatchObject({ status: 'running', turnId: null })
            const active = evidence(path)
            const [first, second] = active.nodes
            if (!first?.turn_id || !second?.turn_id)
              throw new Error('缺少已接纳的两个 Turn')
            expect(active.jobs).toEqual([
              {
                job_id: receipt.jobId,
                kind: 'workflow',
                status: 'running',
                active: 0,
              },
              {
                job_id: first.job_id,
                kind: 'agent',
                status: 'completed',
                active: 0,
              },
              {
                job_id: second.job_id,
                kind: 'agent',
                status: 'running',
                active: 1,
              },
            ])
            expect(
              requireSuccess(await workflows.read(who, target)),
            ).toMatchObject({
              status: 'running',
              nodes: [
                { turnId: first.turn_id },
                {
                  turnId: second.turn_id,
                  inputCheckpoint: {
                    turnId: first.turn_id,
                    jobSeq: 4,
                    itemId: second.source_item_id,
                    itemSeq: second.source_item_seq,
                  },
                },
              ],
            })
            expect(
              model.requests[1]?.input.messages.flatMap(
                (message) => message.content,
              ),
            ).toContainEqual({
              type: 'text',
              text: JSON.stringify({
                sourceNodeId: 'summarize',
                assistantText: firstText,
              }),
            })
            if (mode === 'cancel-job')
              expect(
                requireSuccess(await jobs.cancel(who, key(receipt))).status,
              ).toBe('cancelling')
            if (mode === 'cancel-workflow')
              expect(
                requireSuccess(await workflows.cancel(who, target)).status,
              ).toBe('cancelling')
            if (mode !== 'complete') {
              expect(signal.aborted).toBe(true)
              expect((await readParent(boot, receipt)).status).toBe(
                'cancelling',
              )
              expect(evidence(path).jobs[2]).toMatchObject({
                status: 'cancelling',
                active: 1,
              })
            }
            release.resolve()
            const terminal = mode === 'complete' ? 'completed' : 'cancelled'
            expect(await waitFor(boot, receipt, terminal)).toMatchObject({
              workflowRunId: parent.workflowRunId,
            })
            expect(
              requireSuccess(await workflows.read(who, target)),
            ).toMatchObject({
              status: terminal,
              nodes: [
                { status: 'completed' },
                { status: terminal, turnId: second.turn_id },
              ],
            })
            const events = requireSuccess(
              await jobs.readEvents(who, key(receipt), 0, 10),
            )
            const statuses: JobSnapshot['status'][] = [
              'queued',
              'claimed',
              'running',
            ]
            if (mode !== 'complete') statuses.push('cancelling')
            statuses.push(terminal)
            expect(events.map(({ snapshot }) => snapshot.status)).toEqual(
              statuses,
            )
            expect(model.requests).toHaveLength(2)
            expect(evidence(path).turns).toHaveLength(2)
          } finally {
            release.resolve()
            await close(boot)
          }
        }),
      12_000,
    )

    test.each(['cancel', 'revoke'] as const)(
      '两节点间 %s 时关闭待接纳节点并结算父 Job',
      (mode) =>
        withSqliteFile(async (path) => {
          const entered = Promise.withResolvers<void>()
          const release = Promise.withResolvers<void>()
          const model = modelFixture({ finalStep: 1 })
          const fixture = loopFixture(path, model, false, undefined, host)
          let submits = 0
          const boot = await bootstrap({
            ...fixture.options,
            jobs: {
              ...options,
              async resolveScope(input, signal) {
                if (input.operation === 'submit' && ++submits === 3) {
                  entered.resolve()
                  await release.promise
                  if (mode === 'revoke') return null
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
            const { jobs, workflows } = services(boot)
            const receipt = requireSuccess(
              await jobs.submit(
                who,
                sequentialWorkflowJobRequest(thread.threadId),
              ),
            )
            await entered.promise
            const parent = await readParent(boot, receipt)
            expect(parent.status).toBe('running')
            expect(evidence(path).nodes).toMatchObject([
              { status: 'completed' },
              { job_id: null },
            ])
            if (mode === 'cancel')
              expect(
                requireSuccess(await jobs.cancel(who, key(receipt))).status,
              ).toBe('cancelled')
            release.resolve()
            const terminal = mode === 'cancel' ? 'cancelled' : 'failed'
            expect(await waitFor(boot, receipt, terminal)).toMatchObject({
              failureCode: mode === 'cancel' ? null : 'PERMISSION_DENIED',
            })
            expect(
              requireSuccess(
                await workflows.read(who, {
                  threadId: parent.threadId,
                  workflowRunId: parent.workflowRunId,
                }),
              ),
            ).toMatchObject({
              status: terminal,
              nodes: [
                { status: 'completed' },
                {
                  status: mode === 'cancel' ? 'skipped' : 'failed',
                  jobId: null,
                },
              ],
            })
            expect(evidence(path).jobs).toHaveLength(2)
            expect(model.requests).toHaveLength(1)
          } finally {
            release.resolve()
            await close(boot)
          }
        }),
      12_000,
    )

    test.each([
      ['first-failed', 'failed', 'failed', null, 0],
      ['second-failed', 'failed', 'completed', null, 1],
      ['no-text', 'failed', 'completed', 'WORKFLOW_INPUT_MISSING', 1],
      [
        'indeterminate-effect',
        'interrupted',
        'completed',
        'WORKFLOW_INPUT_INDETERMINATE',
        2,
      ],
    ] as const)(
      '出现 %s 时父 Job 沿原结果收尾',
      (mode, terminal, firstStatus, failureCode, modelCalls) =>
        withSqliteFile(async (path) => {
          const unknown = mode === 'indeterminate-effect'
          const model = modelFixture({
            finalStep: unknown ? 2 : 1,
            ...(mode === 'no-text' && { finalText: () => ' ' }),
          })
          const fixture = loopFixture(
            path,
            model,
            false,
            undefined,
            host,
            'static',
            {
              inputSchema: { type: 'integer' },
              async execute() {
                throw new Error('工具实际派发后结果未确认')
              },
            },
          )
          const boot = await bootstrap({ ...fixture.options, jobs: options })
          try {
            await boot.start()
            const { thread } = requireSuccess(
              await boot.facade.createThread(who, {}),
            )
            const { jobs, workflows } = services(boot)
            const input = sequentialWorkflowJobRequest(thread.threadId)
            const [first, second] = input.definition.nodes
            const budget = { maxSteps: 0 }
            const request = {
              ...input,
              definition: {
                ...input.definition,
                nodes: [
                  mode === 'first-failed' ? { ...first, budget } : first,
                  mode === 'second-failed' ? { ...second, budget } : second,
                ] as const,
              },
            }
            const receipt = requireSuccess(await jobs.submit(who, request))
            await waitFor(boot, receipt, terminal)
            const parent = await readParent(boot, receipt)
            expect(parent.failureCode).toBe(failureCode)
            expect(
              requireSuccess(
                await workflows.read(who, {
                  threadId: parent.threadId,
                  workflowRunId: parent.workflowRunId,
                }),
              ),
            ).toMatchObject({
              status: terminal,
              nodes: [
                { status: firstStatus },
                mode === 'second-failed'
                  ? { status: 'failed', jobId: expect.any(String) }
                  : { jobId: null },
              ],
            })
            const rows = evidence(path)
            const turns = mode === 'second-failed' ? 2 : 1
            expect(rows.jobs).toHaveLength(turns + 1)
            expect(rows.turns).toHaveLength(turns)
            expect(model.requests).toHaveLength(modelCalls)
            if (unknown)
              expect(rows.calls).toEqual([
                expect.objectContaining({ dispatch_claimed: 1 }),
              ])
          } finally {
            await close(boot)
          }
        }),
      12_000,
    )

    test.each([
      'before-advance',
      'advance-receipt-lost',
      'unknown-effect',
    ] as const)(
      '硬退出恢复 %s',
      (boundary) =>
        withSqliteFile(async (path) => {
          await killSqliteHostAt(
            child,
            boundary,
            path,
            composition === 'static' ? 'cordis' : 'static',
            'workflow-job',
          )
          const before = evidence(path)
          const original = before.parent
          const [first, second] = before.nodes
          if (!original || !first?.turn_id || !second)
            throw new Error('缺少原父 Job 和节点')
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
              expect(admission.hostEpoch).toBe('sequential-old')
              expect(admission.proposedExecution).toMatchObject({
                turnId: first.turn_id,
              })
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
                  owner.hostEpoch === 'sequential-old' &&
                  owner.generation === 1n
                )
              },
            },
          })
          try {
            await boot.start()
            const { jobs, workflows } = services(boot)
            const receipt = requireSuccess(
              await jobs.submit(
                who,
                sequentialWorkflowJobRequest(original.thread_id),
              ),
            )
            expect(receipt.jobId).toBe(original.job_id)
            const unknown = boundary === 'unknown-effect'
            const terminal = unknown ? 'interrupted' : 'completed'
            expect(await waitFor(boot, receipt, terminal)).toMatchObject({
              workflowRunId: original.workflow_run_id,
            })
            const after = evidence(path)
            expect(after.jobs).toHaveLength(unknown ? 2 : 3)
            expect(after.runs).toHaveLength(1)
            expect(after.turns).toHaveLength(unknown ? 1 : 2)
            expect(after.nodes[0]).toMatchObject({
              job_id: first.job_id,
              turn_id: first.turn_id,
            })
            expect(model.requests).toHaveLength(unknown ? 0 : 1)
            if (unknown) {
              expect(after.calls).toEqual(before.calls)
              expect(after.nodes[1]?.job_id).toBeNull()
            } else {
              expect(after.nodes[1]).toMatchObject({
                source_turn_id: first.turn_id,
                source_job_seq: 4,
              })
              if (boundary === 'advance-receipt-lost')
                expect(after.nodes[1]).toMatchObject({
                  job_id: second.job_id,
                  source_item_id: second.source_item_id,
                  source_item_seq: second.source_item_seq,
                })
            }
            expect(
              requireSuccess(
                await workflows.read(who, {
                  threadId: receipt.threadId,
                  workflowRunId: original.workflow_run_id,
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
