import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import type {
  WorkflowRunTarget,
  WorkflowSequentialSubmit,
  WorkflowStatus,
} from '@browseros/harness-protocol/domain/workflow'
import {
  type CoreBootstrap,
  createCoreBootstrap,
} from '../../../boot/src/core-bootstrap'
import { createBootStartupRecovery } from '../../../boot/src/lifecycle/startup-recovery'
import { createPluginBootstrap } from '../../../boot/src/plugin-bootstrap'
import { createCallerAccess } from '../../../core/src/access/caller-access'
import {
  caller,
  requireSuccess,
  scope,
  withSqliteFile,
} from '../fixtures/core-sqlite-harness'
import {
  assistantText,
  mixedToolNode,
  mixedWorkflowFixture,
  mixedWorkflowRequest,
} from '../fixtures/mixed-workflow'
import { killSqliteHostAt } from '../fixtures/sqlite-crash-process'

const child = join(
  import.meta.dir,
  '../fixtures/sqlite-mixed-workflow-crash-child.ts',
)
const host = 'mixed-owner'
const who = caller(host)
const bootstraps = {
  static: createCoreBootstrap,
  cordis: createPluginBootstrap,
}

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
  const deadlineAt = performance.now() + 4_000
  let snapshot = requireSuccess(await workflow(boot).read(who, target(receipt)))
  while (snapshot.status !== status && performance.now() < deadlineAt) {
    await Bun.sleep(5)
    snapshot = requireSuccess(await workflow(boot).read(who, target(receipt)))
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
          thread_id: string
          tool_thread_id: string
          turn_id: string | null
          source_job_seq: number | null
          source_turn_id: string | null
          source_item_id: string | null
          source_item_seq: number | null
        },
        []
      >(`
      SELECT thread_id, tool_thread_id, turn_id, source_job_seq, source_turn_id, source_item_id, source_item_seq
      FROM harness_workflow_nodes WHERE position = 1
    `)
      .get(),
    turns: db
      .query(
        'SELECT thread_id, turn_id, status FROM harness_turns ORDER BY thread_id',
      )
      .all(),
    tools: db
      .query(
        'SELECT thread_id, turn_id, source, dispatch_claimed, snapshot_json FROM harness_tool_invocations',
      )
      .all(),
    observations: db.query('SELECT 1 FROM harness_tool_observations').all(),
  }))
}

describe.each(['static', 'cordis'] as const)(
  '%s 顺序 Agent → ToolTask',
  (composition) => {
    const bootstrap = bootstraps[composition]
    test('跨 Thread 绑定原助手检查点，幂等请求只派发一次', () =>
      withSqliteFile(async (path) => {
        const setup = mixedWorkflowFixture(path, host)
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
          const request = await mixedWorkflowRequest(
            boot,
            host,
            setup.reference,
          )
          const toolThreadId = mixedToolNode(request).threadId
          allowedThreads = [request.threadId, toolThreadId]
          const service = workflow(boot)
          const [first, duplicate] = await Promise.all([
            service.submit(who, request),
            service.submit(who, request),
          ])
          const receipt = requireSuccess(first)
          expect(requireSuccess(duplicate)).toEqual(receipt)
          const result = await waitForStatus(boot, receipt, 'completed')
          const previous = result.nodes?.[0]
          const next = result.nodes?.[1]
          if (
            !previous ||
            next?.kind !== 'tool-task' ||
            !next.inputCheckpoint ||
            !next.turnId
          )
            throw new Error('缺少原工具关联或输入检查点')
          expect(next.threadId).toBe(toolThreadId)
          expect(next.inputCheckpoint).toMatchObject({
            turnId: previous.turnId,
            jobSeq: previous.jobSeq,
          })
          const { node, tools } = evidence(path)
          expect(node).toEqual({
            thread_id: request.threadId,
            tool_thread_id: toolThreadId,
            turn_id: next.turnId,
            source_job_seq: next.inputCheckpoint.jobSeq,
            source_turn_id: next.inputCheckpoint.turnId,
            source_item_id: next.inputCheckpoint.itemId,
            source_item_seq: next.inputCheckpoint.itemSeq,
          })
          expect(tools).toHaveLength(1)
          expect(tools[0]).toMatchObject({
            thread_id: toolThreadId,
            turn_id: next.turnId,
            source: 'tool-task',
            dispatch_claimed: 1,
          })
          expect(setup.calls).toEqual([{ assistantText, mode: 'read' }])
          expect(setup.model.requests).toHaveLength(1)
          expect(requireSuccess(await service.submit(who, request))).toEqual(
            receipt,
          )
        } finally {
          expect(await close(boot)).toMatchObject({ status: 'stopped' })
        }
      }))

    test.each(['missing-output', 'unknown-effect'] as const)(
      '%s 时第二节点零接纳',
      (boundary) =>
        withSqliteFile(async (path) => {
          const setup = mixedWorkflowFixture(
            path,
            host,
            boundary === 'missing-output'
              ? { finalStep: 1, finalText: () => '   ' }
              : { finalStep: 2 },
            async () => {
              throw new Error('第一节点工具调用结果未知')
            },
          )
          const boot = await bootstrap(setup.options)
          try {
            await boot.start()
            const request = await mixedWorkflowRequest(
              boot,
              host,
              setup.reference,
            )
            const receipt = requireSuccess(
              await workflow(boot).submit(who, request),
            )
            const result = await waitForStatus(
              boot,
              receipt,
              boundary === 'missing-output' ? 'failed' : 'interrupted',
            )
            expect(result.nodes?.[1]).toMatchObject({
              kind: 'tool-task',
              turnId: null,
              failureCode:
                boundary === 'missing-output'
                  ? 'WORKFLOW_INPUT_MISSING'
                  : 'WORKFLOW_INPUT_INDETERMINATE',
            })
            expect(evidence(path).turns).toHaveLength(1)
            expect(setup.calls).toEqual(
              boundary === 'missing-output' ? [] : [1],
            )
          } finally {
            expect(await close(boot)).toMatchObject({ status: 'stopped' })
          }
        }),
    )

    test('第二 Thread 派发授权撤回时，保留原 Agent 结果且不接纳工具', () =>
      withSqliteFile(async (path) => {
        const entered = Promise.withResolvers<void>()
        const release = Promise.withResolvers<void>()
        const setup = mixedWorkflowFixture(path, host, {
          finalStep: 1,
          async beforeStep() {
            entered.resolve()
            await release.promise
          },
        })
        let revoked: string | undefined
        const boot = await bootstrap({
          ...setup.options,
          jobs: {
            ...setup.options.jobs,
            resolveScope(request, signal) {
              if (
                request.threadId === revoked &&
                request.operation === 'submit'
              )
                return Promise.resolve(null)
              return setup.options.jobs.resolveScope(request, signal)
            },
          },
        })
        try {
          await boot.start()
          const request = await mixedWorkflowRequest(
            boot,
            host,
            setup.reference,
          )
          const receipt = requireSuccess(
            await workflow(boot).submit(who, request),
          )
          await entered.promise
          revoked = mixedToolNode(request).threadId
          release.resolve()
          const result = await waitForStatus(boot, receipt, 'failed')
          expect(result.node.status).toBe('completed')
          expect(result.nodes?.[1]).toMatchObject({
            kind: 'tool-task',
            failureCode: 'PERMISSION_DENIED',
            turnId: null,
          })
          expect(evidence(path).turns).toHaveLength(1)
          expect(setup.calls).toEqual([])
        } finally {
          release.resolve()
          expect(await close(boot)).toMatchObject({ status: 'stopped' })
        }
      }))

    test('Core 仅获目标 Thread 的写范围时拒绝跨 Thread 接纳', () =>
      withSqliteFile(async (path) => {
        const setup = mixedWorkflowFixture(path, host)
        const originalScope = scope(host, 'write')
        const restrictedScopeId = 'mixed-tool-only'
        let restrictedThread: string | undefined
        const boot = await bootstrap({
          ...setup.options,
          core: {
            ...setup.options.core,
            callerAccess: createCallerAccess(
              host,
              async ({ caller: current, operation }) => {
                if (
                  current.type !== 'internal' ||
                  current.principal.profileId !== who.principal.profileId ||
                  current.principal.subjectId !== who.principal.subjectId
                )
                  return { allowed: false }
                const restricted =
                  operation.method === 'turn/start' &&
                  operation.target.threadId === restrictedThread
                return {
                  allowed: true,
                  authorization: restricted
                    ? {
                        ...originalScope.authorization,
                        scopeId: restrictedScopeId,
                      }
                    : originalScope.authorization,
                }
              },
            ),
          },
          storage: {
            ...setup.options.storage,
            async resolveAccess(input, options) {
              if (
                input.authorization.scopeId === restrictedScopeId &&
                restrictedThread
              ) {
                await setup.options.storage.resolveAccess(
                  { ...input, authorization: originalScope.authorization },
                  options,
                )
                return { type: 'threads', threadIds: [restrictedThread] }
              }
              return setup.options.storage.resolveAccess(input, options)
            },
          },
        })
        try {
          await boot.start()
          const request = await mixedWorkflowRequest(
            boot,
            host,
            setup.reference,
          )
          restrictedThread = mixedToolNode(request).threadId
          const receipt = requireSuccess(
            await workflow(boot).submit(who, request),
          )
          const result = await waitForStatus(boot, receipt, 'failed')
          expect(result.nodes?.[1]).toMatchObject({
            failureCode: 'PERMISSION_DENIED',
            turnId: null,
          })
          expect(evidence(path).turns).toHaveLength(1)
          expect(setup.calls).toEqual([])
        } finally {
          expect(await close(boot)).toMatchObject({ status: 'stopped' })
        }
      }))

    test.each(['before-admission', 'running'] as const)(
      '%s 取消与实际第二 Thread 关联',
      (boundary) =>
        withSqliteFile(async (path) => {
          const entered = Promise.withResolvers<void>()
          const release = Promise.withResolvers<void>()
          const setup = mixedWorkflowFixture(
            path,
            host,
            undefined,
            async () => {
              entered.resolve()
              await release.promise
              throw new Error('工具派发已开始，未观察到结果')
            },
          )
          const boot = await bootstrap({
            ...setup.options,
            core: {
              ...setup.options.core,
              async resolveAdmissionPlan(request, signal) {
                if (
                  boundary === 'before-admission' &&
                  request.thread.thread.driver === 'tool-task'
                ) {
                  entered.resolve()
                  await release.promise
                }
                return setup.options.core.resolveAdmissionPlan(request, signal)
              },
            },
          })
          try {
            await boot.start()
            const request = await mixedWorkflowRequest(
              boot,
              host,
              setup.reference,
            )
            const receipt = requireSuccess(
              await workflow(boot).submit(who, request),
            )
            await entered.promise
            const isRunning = boundary === 'running'
            const result = requireSuccess(
              await workflow(boot).cancel(who, target(receipt)),
            )
            expect(result.status).toBe(isRunning ? 'cancelling' : 'cancelled')
            release.resolve()
            const settled = await waitForStatus(boot, receipt, 'cancelled')
            expect(settled.nodes?.[1]?.status).toBe(
              isRunning ? 'cancelled' : 'skipped',
            )
            expect(evidence(path).turns).toHaveLength(isRunning ? 2 : 1)
            expect(setup.calls).toHaveLength(isRunning ? 1 : 0)
          } finally {
            release.resolve()
            expect(await close(boot)).toMatchObject({ status: 'stopped' })
          }
        }),
    )

    test.each([
      'before-tool-admission',
      'binding-ack-lost',
      'tool-dispatched',
    ] as const)(
      '%s 硬退出恢复',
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
          const request: WorkflowSequentialSubmit = {
            threadId: original.thread_id,
            requestId: original.request_id,
            definition: JSON.parse(original.definition_json),
          }
          const resumed = mixedWorkflowFixture(
            path,
            host,
            undefined,
            undefined,
            true,
          )
          const recovery = createBootStartupRecovery({
            clock: resumed.options.core.clock,
            maxTargets: 2,
            maxRecoveryFacts: 4,
            async resolveScope() {
              return scope(host, 'write')
            },
            async verifyRecovery({ admission }) {
              expect(admission.hostEpoch).toBe('mixed-old')
              expect(admission.proposedExecution).toMatchObject({
                threadId: mixedToolNode(request).threadId,
                turnId: before.node?.turn_id,
              })
              return { ok: true, value: null }
            },
          })
          const boot = await bootstrap({
            ...resumed.options,
            storage: {
              ...resumed.options.storage,
              async verifyPreviousHost(oldOwner) {
                return (
                  oldOwner.hostEpoch === 'mixed-old' &&
                  oldOwner.generation === 1n
                )
              },
            },
            core: {
              ...resumed.options.core,
              checkStartup: recovery.checkStartup,
            },
          })
          try {
            await boot.start()
            const receipt = requireSuccess(
              await workflow(boot).submit(who, request),
            )
            expect(receipt.workflowRunId).toBe(original.run_id)
            const willDispatch = boundary === 'before-tool-admission'
            const result = await waitForStatus(
              boot,
              receipt,
              willDispatch ? 'completed' : 'interrupted',
            )
            expect(result.node.status).toBe('completed')
            expect(result.nodes?.[1]).toMatchObject({
              kind: 'tool-task',
              threadId: mixedToolNode(request).threadId,
              inputCheckpoint: { turnId: result.node.turnId },
            })
            const after = evidence(path)
            expect(after.turns).toHaveLength(2)
            if (willDispatch) {
              expect(resumed.calls).toEqual([{ mode: 'read', assistantText }])
              expect(after.tools).toHaveLength(1)
            } else {
              expect(after.node).toEqual(before.node)
              expect(after.tools).toEqual(before.tools)
              expect(after.observations).toEqual(before.observations)
              expect(resumed.calls).toEqual([])
            }
            expect(resumed.model.requests).toEqual([])
          } finally {
            expect(await close(boot)).toMatchObject({ status: 'stopped' })
          }
        }),
      30_000,
    )
  },
)
