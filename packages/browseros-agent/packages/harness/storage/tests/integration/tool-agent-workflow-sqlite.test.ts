import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import type {
  WorkflowRunTarget,
  WorkflowStatus,
  WorkflowToolAgentSubmit,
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
import {
  mixedWorkflowFixture,
  toolAgentModelContent,
  toolAgentWorkflowRequest,
} from '../fixtures/mixed-workflow'
import { killSqliteHostAt } from '../fixtures/sqlite-crash-process'

const child = join(
  import.meta.dir,
  '../fixtures/sqlite-tool-agent-workflow-crash-child.ts',
)
const host = 'tool-agent-owner'
const who = caller(host)
const bootstraps = {
  static: createCoreBootstrap,
  cordis: createPluginBootstrap,
}
const visibleInput = {
  sourceNodeId: 'read',
  toolModelContent: toolAgentModelContent,
}
const output = {
  value: 987654,
  modelContent: toolAgentModelContent,
  artifactIds: [],
  delegation: null,
  effects: { coverage: 'complete', resources: [] },
} as const

function dbRead<T>(path: string, query: (db: Database) => T) {
  const db = new Database(path, { readonly: true })
  try {
    return query(db)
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

async function waitForStatus(
  boot: CoreBootstrap,
  receipt: WorkflowRunTarget,
  status: WorkflowStatus,
) {
  const read = async () =>
    requireSuccess(await workflow(boot).read(who, target(receipt)))
  const deadlineAt = performance.now() + 5_000
  let snapshot = await read()
  while (snapshot.status !== status && performance.now() < deadlineAt) {
    await Bun.sleep(5)
    snapshot = await read()
  }
  if (snapshot.status !== status)
    throw new Error(`预期 Workflow ${status}，实际 ${JSON.stringify(snapshot)}`)
  return snapshot
}

function evidence(path: string) {
  return dbRead(path, (db) => ({
    node: db
      .query<
        {
          job_thread_id: string
          job_id: string | null
          source_turn_id: string | null
          source_invocation_id: string | null
          source_invocation_revision: string | null
        },
        []
      >(`
      SELECT job_thread_id, job_id, source_turn_id, source_invocation_id, source_invocation_revision
      FROM harness_workflow_nodes WHERE position = 1
    `)
      .get(),
    jobs: db
      .query<
        {
          job_id: string
          thread_id: string
          turn_id: string | null
          request_json: string
        },
        []
      >('SELECT job_id, thread_id, turn_id, request_json FROM harness_jobs')
      .all(),
    tools: db
      .query<
        { invocation_id: string; turn_id: string; snapshot_json: string },
        []
      >(
        'SELECT invocation_id, turn_id, snapshot_json FROM harness_tool_invocations',
      )
      .all(),
    turns: db
      .query(
        'SELECT thread_id, turn_id, status FROM harness_turns ORDER BY thread_id',
      )
      .all(),
  }))
}

describe.each(['static', 'cordis'] as const)(
  '%s 顺序 ToolTask → Agent',
  (composition) => {
    const bootstrap = bootstraps[composition]
    test('在指定 Thread 接纳唯一 Agent Job，输入只包含原模型可见输出', () =>
      withSqliteFile(async (path) => {
        const setup = mixedWorkflowFixture(
          path,
          host,
          undefined,
          async () => output,
        )
        let allowedThreads: string[] | undefined
        const boot = await bootstrap({
          ...setup.options,
          storage: {
            ...setup.options.storage,
            async resolveAccess(input, options) {
              const decision = await setup.options.storage.resolveAccess(
                input,
                options,
              )
              return allowedThreads
                ? { type: 'threads', threadIds: allowedThreads }
                : decision
            },
          },
        })
        try {
          await boot.start()
          const request = await toolAgentWorkflowRequest(
            boot,
            host,
            setup.reference,
          )
          const { threadId: agentThreadId } = request.definition.nodes[1]
          allowedThreads = [request.threadId, agentThreadId]
          const service = workflow(boot)
          const [a, b] = await Promise.all([
            service.submit(who, request),
            service.submit(who, request),
          ])
          const receipt = requireSuccess(a)
          expect(requireSuccess(b)).toEqual(receipt)
          const result = await waitForStatus(boot, receipt, 'completed')
          const rows = evidence(path)
          expect(rows.jobs).toHaveLength(1)
          expect(rows.tools).toHaveLength(1)
          expect(rows.turns).toHaveLength(2)
          const job = rows.jobs[0]
          const tool = rows.tools[0]
          if (!job || !tool) throw new Error('缺少原执行记录')
          const checkpoint = {
            turnId: tool.turn_id,
            invocationId: tool.invocation_id,
            invocationRevision: JSON.parse(tool.snapshot_json).revision,
          }
          expect(result.node).toMatchObject({
            kind: 'tool-task',
            threadId: request.threadId,
            turnId: checkpoint.turnId,
          })
          expect(result.nodes?.[1]).toMatchObject({
            kind: 'agent',
            threadId: agentThreadId,
            jobId: job.job_id,
            toolOutputCheckpoint: checkpoint,
          })
          expect(rows.node).toEqual({
            job_thread_id: agentThreadId,
            job_id: job.job_id,
            source_turn_id: checkpoint.turnId,
            source_invocation_id: checkpoint.invocationId,
            source_invocation_revision: checkpoint.invocationRevision,
          })
          expect(job.thread_id).toBe(agentThreadId)
          expect(JSON.parse(job.request_json).input).toEqual([
            ...request.definition.nodes[1].input,
            { type: 'text', text: JSON.stringify(visibleInput) },
          ])
          expect(setup.calls).toEqual([2])
          expect(setup.model.requests).toHaveLength(1)
          expect(
            setup.model.requests[0]?.input.messages.find(
              ({ role }) => role === 'user',
            )?.content,
          ).toContainEqual({ type: 'text', text: JSON.stringify(visibleInput) })
          expect(requireSuccess(await service.submit(who, request))).toEqual(
            receipt,
          )
        } finally {
          expect(await close(boot)).toMatchObject({ status: 'stopped' })
        }
      }))

    test.each(['missing-output', 'failed-tool', 'unknown-tool'] as const)(
      '%s 时无后续 Job',
      (boundary) =>
        withSqliteFile(async (path) => {
          const setup = mixedWorkflowFixture(
            path,
            host,
            undefined,
            async () => {
              if (boundary === 'unknown-tool')
                throw new Error('工具执行结果未知')
              return { ...output, modelContent: [] }
            },
          )
          const boot = await bootstrap(setup.options)
          try {
            await boot.start()
            const request = await toolAgentWorkflowRequest(
              boot,
              host,
              setup.reference,
            )
            const [tool, agent] = request.definition.nodes
            const submitted: WorkflowToolAgentSubmit =
              boundary === 'failed-tool'
                ? {
                    ...request,
                    definition: {
                      ...request.definition,
                      nodes: [{ ...tool, arguments: null }, agent],
                    },
                  }
                : request
            const receipt = requireSuccess(
              await workflow(boot).submit(who, submitted),
            )
            const result = await waitForStatus(
              boot,
              receipt,
              boundary === 'unknown-tool' ? 'interrupted' : 'failed',
            )
            expect(result.nodes?.[1]).toMatchObject({
              kind: 'agent',
              jobId: null,
              status: boundary === 'missing-output' ? 'failed' : 'skipped',
              failureCode:
                boundary === 'missing-output' ? 'WORKFLOW_INPUT_MISSING' : null,
            })
            expect(evidence(path).jobs).toEqual([])
            expect(setup.model.requests).toEqual([])
          } finally {
            expect(await close(boot)).toMatchObject({ status: 'stopped' })
          }
        }),
      15_000,
    )

    test.each(['cancel', 'revoke', 'target-only-grant'] as const)(
      '工具完成后，%s 先于后续 Job 入队',
      (decision) =>
        withSqliteFile(async (path) => {
          const entering = Promise.withResolvers<void>()
          const release = Promise.withResolvers<void>()
          const setup = mixedWorkflowFixture(
            path,
            host,
            undefined,
            async () => output,
          )
          let agentThreadId: string | undefined
          let authorizationCount = 0
          const original = scope(host, 'write').authorization
          const targetOnly = { ...original, scopeId: 'target-only' }
          const boot = await bootstrap({
            ...setup.options,
            storage: {
              ...setup.options.storage,
              async resolveAccess(input, options) {
                if (
                  input.authorization.scopeId === targetOnly.scopeId &&
                  agentThreadId
                ) {
                  await setup.options.storage.resolveAccess(
                    { ...input, authorization: original },
                    options,
                  )
                  return { type: 'threads', threadIds: [agentThreadId] }
                }
                return setup.options.storage.resolveAccess(input, options)
              },
            },
            jobs: {
              ...setup.options.jobs,
              async resolveScope(request, signal) {
                if (
                  request.threadId === agentThreadId &&
                  request.operation === 'submit' &&
                  ++authorizationCount === 2
                ) {
                  entering.resolve()
                  await release.promise
                  if (decision === 'revoke') return null
                  if (decision === 'target-only-grant')
                    return {
                      ...scope(host, 'write'),
                      authorization: targetOnly,
                    }
                }
                return setup.options.jobs.resolveScope(request, signal)
              },
            },
          })
          try {
            await boot.start()
            const request = await toolAgentWorkflowRequest(
              boot,
              host,
              setup.reference,
            )
            agentThreadId = request.definition.nodes[1].threadId
            const receipt = requireSuccess(
              await workflow(boot).submit(who, request),
            )
            await entering.promise
            if (decision === 'cancel')
              expect(
                requireSuccess(
                  await workflow(boot).cancel(who, target(receipt)),
                ).status,
              ).toBe('cancelled')
            release.resolve()
            const result = await waitForStatus(
              boot,
              receipt,
              decision === 'cancel' ? 'cancelled' : 'failed',
            )
            expect(result.node.status).toBe('completed')
            expect(result.nodes?.[1]).toMatchObject({
              jobId: null,
              failureCode: decision === 'cancel' ? null : 'PERMISSION_DENIED',
            })
            expect(evidence(path).jobs).toEqual([])
          } finally {
            release.resolve()
            expect(await close(boot)).toMatchObject({ status: 'stopped' })
          }
        }),
    )

    test('Agent 已绑定时取消其实际目标 Thread 上的 Job 和 Turn', () =>
      withSqliteFile(async (path) => {
        const entered = Promise.withResolvers<void>()
        const release = Promise.withResolvers<void>()
        const setup = mixedWorkflowFixture(
          path,
          host,
          {
            finalStep: 1,
            async beforeStep() {
              entered.resolve()
              await release.promise
            },
          },
          async () => output,
        )
        const boot = await bootstrap(setup.options)
        try {
          await boot.start()
          const request = await toolAgentWorkflowRequest(
            boot,
            host,
            setup.reference,
          )
          const receipt = requireSuccess(
            await workflow(boot).submit(who, request),
          )
          await entered.promise
          expect(
            requireSuccess(await workflow(boot).cancel(who, target(receipt)))
              .status,
          ).toBe('cancelling')
          release.resolve()
          const result = await waitForStatus(boot, receipt, 'cancelled')
          expect(result.node.status).toBe('completed')
          expect(result.nodes?.[1]).toMatchObject({
            kind: 'agent',
            status: 'cancelled',
            threadId: request.definition.nodes[1].threadId,
          })
          expect(evidence(path).turns).toContainEqual({
            thread_id: request.definition.nodes[1].threadId,
            turn_id: result.nodes?.[1]?.turnId,
            status: 'cancelled',
          })
        } finally {
          release.resolve()
          expect(await close(boot)).toMatchObject({ status: 'stopped' })
        }
      }))

    test.each(['tool-dispatched', 'before-agent-job', 'job-ack-lost'] as const)(
      '%s 硬退出后按原账本恢复',
      (boundary) =>
        withSqliteFile(async (path) => {
          await killSqliteHostAt(
            child,
            boundary,
            path,
            composition === 'static' ? 'cordis' : 'static',
          )
          const before = evidence(path)
          const original = dbRead(path, (db) =>
            db
              .query<
                {
                  run_id: string
                  thread_id: string
                  request_id: string
                  definition_json: string
                },
                []
              >(`
        SELECT run_id, thread_id, request_id, definition_json
        FROM harness_workflow_runs JOIN harness_workflow_definitions USING (profile_id, subject_id, workflow_id, revision)
      `)
              .get(),
          )
          if (!original) throw new Error('缺少原 Workflow')
          const request: WorkflowToolAgentSubmit = {
            threadId: original.thread_id,
            requestId: original.request_id,
            definition: JSON.parse(original.definition_json),
          }
          const setup = mixedWorkflowFixture(
            path,
            host,
            undefined,
            async () => output,
          )
          const recovery = createBootStartupRecovery({
            clock: setup.options.core.clock,
            maxTargets: 2,
            maxRecoveryFacts: 4,
            async resolveScope() {
              return scope(host, 'write')
            },
            async verifyRecovery({ admission }) {
              expect(admission.hostEpoch).toBe('tool-agent-old')
              expect(admission.proposedExecution).toMatchObject({
                threadId: request.threadId,
                turnId: before.tools[0]?.turn_id,
              })
              return { ok: true, value: null }
            },
          })
          const boot = await bootstrap({
            ...setup.options,
            storage: {
              ...setup.options.storage,
              async verifyPreviousHost(oldOwner) {
                return (
                  oldOwner.hostEpoch === 'tool-agent-old' &&
                  oldOwner.generation === 1n
                )
              },
            },
            core: {
              ...setup.options.core,
              checkStartup: recovery.checkStartup,
            },
          })
          try {
            await boot.start()
            const receipt = requireSuccess(
              await workflow(boot).submit(who, request),
            )
            expect(receipt.workflowRunId).toBe(original.run_id)
            const unknown = boundary === 'tool-dispatched'
            const result = await waitForStatus(
              boot,
              receipt,
              unknown ? 'interrupted' : 'completed',
            )
            expect(result.node.turnId).toBe(before.tools[0]?.turn_id ?? null)
            const after = evidence(path)
            expect(after.tools).toEqual(before.tools)
            if (boundary === 'job-ack-lost')
              expect(after.node).toEqual(before.node)
            expect(after.jobs).toHaveLength(unknown ? 0 : 1)
            expect(setup.calls).toEqual([])
            expect(setup.model.requests).toHaveLength(unknown ? 0 : 1)
          } finally {
            expect(await close(boot)).toMatchObject({ status: 'stopped' })
          }
        }),
      30_000,
    )
  },
)
