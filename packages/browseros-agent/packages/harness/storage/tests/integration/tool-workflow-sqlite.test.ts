import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import type {
  WorkflowRunTarget,
  WorkflowStatus,
  WorkflowToolSubmit,
} from '@browseros/harness-protocol/domain/workflow'
import {
  type CoreBootstrap,
  createCoreBootstrap,
} from '../../../boot/src/core-bootstrap'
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
import { killSqliteHostAt } from '../fixtures/sqlite-crash-process'
import {
  createToolThread,
  toolTaskFixture,
  toolWorkflowRequest,
  waitForValue,
} from '../fixtures/tool-task'

const child = join(
  import.meta.dir,
  '../fixtures/sqlite-tool-workflow-crash-child.ts',
)
const host = 'workflow-tool-owner'
const who = caller(host)
const compositions = {
  static: createCoreBootstrap,
  cordis: createPluginBootstrap,
}

function readDatabase<T>(path: string, read: (db: Database) => T) {
  const db = new Database(path, { readonly: true })
  try {
    return read(db)
  } finally {
    db.close()
  }
}

function workflow(boot: CoreBootstrap) {
  if (!boot.workflows) throw new Error('Workflow 未装配')
  return boot.workflows
}

function close(boot: CoreBootstrap) {
  return boot.shutdown({
    signal: AbortSignal.timeout(5_000),
    deadlineAt: Date.now() + 5_000,
  })
}

function target({ workflowRunId, threadId }: WorkflowRunTarget) {
  return { workflowRunId, threadId }
}

function waitForWorkflow(
  boot: CoreBootstrap,
  receipt: WorkflowRunTarget,
  status: WorkflowStatus,
) {
  return waitForValue(async () => {
    const snapshot = requireSuccess(
      await workflow(boot).read(who, target(receipt)),
    )
    return snapshot.status === status ? snapshot : undefined
  })
}

function durable(path: string) {
  return readDatabase(path, (db) => ({
    nodes: db
      .query<
        {
          kind: string
          job_id: string | null
          turn_id: string | null
          turn_request_id: string
        },
        []
      >(
        'SELECT kind, job_id, turn_id, turn_request_id FROM harness_workflow_nodes',
      )
      .all(),
    turns: db.query('SELECT turn_id, status FROM harness_turns').all(),
    admissions: db
      .query('SELECT client_request_id FROM harness_admissions')
      .all(),
    jobs: db.query('SELECT job_id FROM harness_jobs').all(),
    models: db.query('SELECT 1 FROM harness_model_attempts').all(),
    tools: db
      .query(
        'SELECT source, dispatch_claimed, snapshot_json FROM harness_tool_invocations',
      )
      .all(),
    observations: db.query('SELECT 1 FROM harness_tool_observations').all(),
  }))
}

describe.each(['static', 'cordis'] as const)(
  '%s 单 ToolTask Workflow',
  (composition) => {
    const bootstrap = compositions[composition]

    test('同一 Host 核对丢失的接纳和结算确认，原工具零派发', () =>
      withSqliteFile(async (path) => {
        const fixture = toolTaskFixture(path, host)
        const boot = await bootstrap({
          ...fixture.options,
          jobs: jobOptions(host),
        })
        try {
          await boot.start()
          const threadId = await createToolThread(boot, host)
          using admission = loseSqliteCommitAcknowledgement(
            'SELECT 1 FROM harness_workflow_nodes WHERE turn_id IS NOT NULL',
          )
          using settlement = loseSqliteCommitAcknowledgement(
            "SELECT 1 FROM harness_turns WHERE status = 'interrupted'",
          )
          const receipt = requireSuccess(
            await workflow(boot).submit(
              who,
              toolWorkflowRequest(threadId, fixture.toolReference),
            ),
          )
          const result = await waitForWorkflow(boot, receipt, 'interrupted')
          expect(admission.lost()).toBe(true)
          expect(settlement.lost()).toBe(true)
          expect(durable(path)).toMatchObject({
            turns: [{ turn_id: result.node.turnId, status: 'interrupted' }],
            tools: [],
            models: [],
          })
        } finally {
          expect(await close(boot)).toMatchObject({ status: 'stopped' })
        }
      }))

    test('并发提交只关联一个原 Turn，结果来自统一工具账本', () =>
      withSqliteFile(async (path) => {
        const fixture = toolTaskFixture(path, host)
        const boot = await bootstrap({
          ...fixture.options,
          jobs: jobOptions(host),
        })
        try {
          await boot.start()
          const request = toolWorkflowRequest(
            await createToolThread(boot, host),
            fixture.toolReference,
            -0,
          )
          const service = workflow(boot)
          const [a, b] = await Promise.all([
            service.submit(who, request),
            service.submit(who, request),
          ])
          const receipt = requireSuccess(a)
          expect(requireSuccess(b)).toEqual(receipt)
          expect(receipt.jobId).toBeNull()
          const snapshot = await waitForWorkflow(boot, receipt, 'completed')
          expect(snapshot.node).toMatchObject({
            kind: 'tool-task',
            status: 'completed',
            jobId: null,
            jobSeq: null,
            failureCode: null,
          })
          expect(requireSuccess(await service.submit(who, request))).toEqual(
            receipt,
          )
          expect(
            await service.submit(who, {
              ...request,
              definition: {
                ...request.definition,
                node: { ...request.definition.node, arguments: 43 },
              },
            }),
          ).toMatchObject({
            ok: false,
            error: { data: { code: 'REQUEST_ID_CONFLICT' } },
          })
          const rows = durable(path)
          expect(rows.nodes).toEqual([
            {
              kind: 'tool-task',
              job_id: null,
              turn_id: snapshot.node.turnId,
              turn_request_id: `workflow-tool:${receipt.workflowRunId}:${receipt.nodeId}`,
            },
          ])
          expect(rows.turns).toEqual([
            { turn_id: snapshot.node.turnId, status: 'completed' },
          ])
          expect(rows.admissions).toEqual([
            { client_request_id: rows.nodes[0]?.turn_request_id },
          ])
          expect(rows.jobs).toEqual([])
          expect(rows.models).toEqual([])
          expect(rows.tools).toHaveLength(1)
          expect(rows.tools[0]).toMatchObject({
            source: 'tool-task',
            dispatch_claimed: 1,
          })
          expect(fixture.values).toEqual([0])
          expect(fixture.model.requests).toEqual([])
        } finally {
          expect(await close(boot)).toMatchObject({ status: 'stopped' })
        }
      }))

    test('取消在接纳事务之前提交，Core 回滚原 Turn', () =>
      withSqliteFile(async (path) => {
        const fixture = toolTaskFixture(path, host)
        const entered = Promise.withResolvers<void>()
        const release = Promise.withResolvers<void>()
        const boot = await bootstrap({
          ...fixture.options,
          jobs: jobOptions(host),
          core: {
            ...fixture.options.core,
            async resolveAdmissionPlan(request, signal) {
              entered.resolve()
              await release.promise
              return fixture.options.core.resolveAdmissionPlan(request, signal)
            },
          },
        })
        try {
          await boot.start()
          const request = toolWorkflowRequest(
            await createToolThread(boot, host),
            fixture.toolReference,
          )
          const receipt = requireSuccess(
            await workflow(boot).submit(who, request),
          )
          await entered.promise
          expect(
            requireSuccess(await workflow(boot).cancel(who, target(receipt))),
          ).toMatchObject({
            status: 'cancelled',
            node: { kind: 'tool-task', turnId: null },
          })
          release.resolve()
          await waitForWorkflow(boot, receipt, 'cancelled')
        } finally {
          release.resolve()
          expect(await close(boot)).toMatchObject({ status: 'stopped' })
        }
        expect(durable(path)).toMatchObject({
          turns: [],
          admissions: [],
          tools: [],
          jobs: [],
        })
      }))

    test('取消已绑定的 Turn，等待工具退出并保留未知效果', () =>
      withSqliteFile(async (path) => {
        const entered = Promise.withResolvers<AbortSignal>()
        const release = Promise.withResolvers<void>()
        const fixture = toolTaskFixture(path, host, {
          inputSchema: { type: 'integer' },
          async execute(_intent, signal) {
            entered.resolve(signal)
            await release.promise
            throw new Error('测试工具未确认结果')
          },
        })
        const boot = await bootstrap({
          ...fixture.options,
          jobs: jobOptions(host),
        })
        try {
          await boot.start()
          const request = toolWorkflowRequest(
            await createToolThread(boot, host),
            fixture.toolReference,
          )
          const receipt = requireSuccess(
            await workflow(boot).submit(who, request),
          )
          const signal = await entered.promise
          const running = await waitForWorkflow(boot, receipt, 'running')
          expect(
            requireSuccess(await workflow(boot).cancel(who, target(receipt))),
          ).toMatchObject({
            status: 'cancelling',
            node: { turnId: running.node.turnId },
          })
          await waitForValue(() => (signal.aborted ? true : undefined))
          release.resolve()
          expect(
            (await waitForWorkflow(boot, receipt, 'cancelled')).node.turnId,
          ).toBe(running.node.turnId)
          const [tool] = readDatabase(path, (db) =>
            db
              .query<{ snapshot_json: string }, []>(
                'SELECT snapshot_json FROM harness_tool_invocations',
              )
              .all(),
          )
          expect(JSON.parse(tool?.snapshot_json ?? 'null')).toMatchObject({
            status: 'indeterminate',
            dispatch: 'unknown',
          })
        } finally {
          release.resolve()
          expect(await close(boot)).toMatchObject({ status: 'stopped' })
        }
      }))

    test('推进前撤权，持久节点失败且零接纳', () =>
      withSqliteFile(async (path) => {
        const fixture = toolTaskFixture(path, host)
        const permitScan = Promise.withResolvers<void>()
        let maySubmit = true
        const jobs = jobOptions(host)
        const boot = await bootstrap({
          ...fixture.options,
          jobs: {
            ...jobs,
            async resolveScope(request, signal) {
              if (request.operation === 'maintain') await permitScan.promise
              if (request.operation === 'submit' && !maySubmit) return null
              return jobs.resolveScope(request, signal)
            },
          },
        })
        try {
          await boot.start()
          const request = toolWorkflowRequest(
            await createToolThread(boot, host),
            fixture.toolReference,
          )
          const receipt = requireSuccess(
            await workflow(boot).submit(who, request),
          )
          maySubmit = false
          permitScan.resolve()
          expect(
            (await waitForWorkflow(boot, receipt, 'failed')).node,
          ).toMatchObject({
            turnId: null,
            failureCode: 'PERMISSION_DENIED',
          })
          expect(durable(path)).toMatchObject({
            turns: [],
            admissions: [],
            tools: [],
          })
        } finally {
          permitScan.resolve()
          expect(await close(boot)).toMatchObject({ status: 'stopped' })
        }
      }))

    test.each(['pending', 'admission-receipt-lost', 'dispatched'] as const)(
      '%s 硬退出后按原节点和接纳恢复',
      (boundary) =>
        withSqliteFile(async (path) => {
          await killSqliteHostAt(
            child,
            boundary,
            path,
            composition === 'static' ? 'cordis' : 'static',
          )
          const before = durable(path)
          expect(before.nodes).toHaveLength(1)
          const old = before.nodes[0]
          if (!old) throw new Error('缺少原节点')
          const original = readDatabase(path, (db) =>
            db
              .query<
                {
                  run_id: string
                  thread_id: string
                  request_id: string
                  definition_json: string
                },
                []
              >(
                'SELECT run_id, thread_id, request_id, definition_json FROM harness_workflow_runs JOIN harness_workflow_definitions USING (profile_id, subject_id, workflow_id, revision)',
              )
              .get(),
          )
          if (!original) throw new Error('缺少原 Workflow')
          const request: WorkflowToolSubmit = {
            threadId: original.thread_id,
            requestId: original.request_id,
            definition: JSON.parse(original.definition_json),
          }
          const fixture = toolTaskFixture(path, host)
          const recovery = createBootStartupRecovery({
            clock: fixture.options.core.clock,
            maxTargets: 1,
            maxRecoveryFacts: 4,
            async resolveScope() {
              return scope(host, 'write')
            },
            async verifyRecovery({ admission }) {
              if (!old.turn_id) throw new Error('缺少原接纳 Turn')
              expect(admission.hostEpoch).toBe('workflow-tool-old')
              expect(admission.proposedExecution.turnId).toBe(old.turn_id)
              expect(admission.request.clientRequestId).toBe(
                old.turn_request_id,
              )
              return { ok: true, value: null }
            },
          })
          const boot = await bootstrap({
            ...fixture.options,
            jobs: jobOptions(host),
            storage: {
              ...fixture.options.storage,
              async verifyPreviousHost(oldOwner) {
                return (
                  oldOwner.hostEpoch === 'workflow-tool-old' &&
                  oldOwner.generation === 1n
                )
              },
            },
            core: {
              ...fixture.options.core,
              checkStartup: recovery.checkStartup,
            },
          })
          try {
            await boot.start()
            const receipt = requireSuccess(
              await workflow(boot).submit(who, request),
            )
            expect(receipt.workflowRunId).toBe(original.run_id)
            const snapshot = await waitForWorkflow(
              boot,
              receipt,
              boundary === 'pending' ? 'failed' : 'interrupted',
            )
            const after = durable(path)
            expect(after.turns).toHaveLength(1)
            expect(after.admissions).toHaveLength(1)
            if (boundary === 'pending') {
              // 原注册是 Host 临时身份。新 Host 同名注册不能取代该身份。
              expect(snapshot.node.failureCode).toBe('tool-unavailable')
              expect(after.tools[0]).toMatchObject({ dispatch_claimed: 0 })
            } else {
              expect(snapshot.node.turnId).toBe(old.turn_id)
              expect(after.nodes).toEqual(before.nodes)
              expect(after.admissions).toEqual(before.admissions)
              expect(after.tools).toEqual(before.tools)
              expect(after.observations).toEqual(before.observations)
            }
            expect(fixture.values).toEqual([])
            expect(fixture.model.requests).toEqual([])
          } finally {
            expect(await close(boot)).toMatchObject({ status: 'stopped' })
          }
        }),
      30_000,
    )
  },
)
