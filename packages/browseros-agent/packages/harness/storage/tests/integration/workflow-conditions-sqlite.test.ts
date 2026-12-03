import { Database } from 'bun:sqlite'
import { describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import type { HarnessPersistence } from '@browseros/harness-core-api/ports/persistence'
import type {
  WorkflowConditionResult,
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
  withAssistantCondition,
} from '../fixtures/mixed-workflow'
import { killSqliteHostAt } from '../fixtures/sqlite-crash-process'

const child = join(
  import.meta.dir,
  '../fixtures/sqlite-mixed-workflow-crash-child.ts',
)
const host = 'workflow-condition-owner'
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
  const read = async () =>
    requireSuccess(await workflow(boot).read(who, target(receipt)))
  const deadlineAt = performance.now() + 4_000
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
          condition_result: WorkflowConditionResult | null
          turn_id: string | null
          source_job_seq: number | null
          source_turn_id: string | null
          source_item_id: string | null
          source_item_seq: number | null
        },
        []
      >(`
      SELECT condition_result, turn_id, source_job_seq, source_turn_id, source_item_id, source_item_seq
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
        'SELECT thread_id, turn_id, source, dispatch_claimed FROM harness_tool_invocations',
      )
      .all(),
  }))
}

async function submission(
  boot: CoreBootstrap,
  reference: ReturnType<typeof mixedWorkflowFixture>['reference'],
  value: string,
) {
  return withAssistantCondition(
    await mixedWorkflowRequest(boot, host, reference),
    value,
  )
}

describe.each(['static', 'cordis'] as const)(
  '%s Workflow 单条件推进',
  (composition) => {
    const bootstrap = bootstraps[composition]
    test.each(['matched', 'not_matched'] as const)(
      '%s 保留原判定和输入证据，并按原请求去重',
      (decision) =>
        withSqliteFile(async (path) => {
          const fixture = mixedWorkflowFixture(path, host)
          const boot = await bootstrap(fixture.options)
          try {
            await boot.start()
            const matched = decision === 'matched'
            const request = await submission(
              boot,
              fixture.reference,
              matched ? assistantText : `${assistantText} `,
            )
            const service = workflow(boot)
            const [first, repeat] = await Promise.all([
              service.submit(who, request),
              service.submit(who, request),
            ])
            const receipt = requireSuccess(first)
            expect(requireSuccess(repeat)).toEqual(receipt)
            const result = await waitForStatus(boot, receipt, 'completed')
            const previous = result.nodes?.[0]
            const node = result.nodes?.[1]
            if (
              !previous ||
              node?.kind !== 'tool-task' ||
              !node.inputCheckpoint
            )
              throw new Error('缺少条件输入检查点')
            expect(node).toMatchObject({
              conditionResult: decision,
              status: matched ? 'completed' : 'skipped',
              failureCode: null,
            })
            expect(node.inputCheckpoint).toMatchObject({
              turnId: previous.turnId,
              jobSeq: previous.jobSeq,
            })
            const stored = evidence(path)
            expect(stored.node).toEqual({
              condition_result: decision,
              turn_id: node.turnId,
              source_job_seq: node.inputCheckpoint.jobSeq,
              source_turn_id: node.inputCheckpoint.turnId,
              source_item_id: node.inputCheckpoint.itemId,
              source_item_seq: node.inputCheckpoint.itemSeq,
            })
            expect(stored.turns).toHaveLength(matched ? 2 : 1)
            expect(stored.tools).toHaveLength(matched ? 1 : 0)
            expect(fixture.calls).toEqual(
              matched ? [{ assistantText, mode: 'read' }] : [],
            )
            expect(fixture.model.requests).toHaveLength(1)
            expect(requireSuccess(await service.submit(who, request))).toEqual(
              receipt,
            )
            expect(
              await service.submit(
                who,
                withAssistantCondition(request, '不同条件'),
              ),
            ).toMatchObject({
              ok: false,
              error: { data: { code: 'REQUEST_ID_CONFLICT' } },
            })
            expect(
              requireSuccess(await service.cancel(who, target(receipt))),
            ).toEqual(result)
            expect(evidence(path)).toEqual(stored)
          } finally {
            expect(await close(boot)).toMatchObject({ status: 'stopped' })
          }
        }),
    )

    test('取消先提交时，已观察的未匹配判定仍须回滚', () =>
      withSqliteFile(async (path) => {
        const entered = Promise.withResolvers<void>()
        const release = Promise.withResolvers<void>()
        const persistence = Promise.withResolvers<HarnessPersistence>()
        const fixture = mixedWorkflowFixture(path, host)
        let nodeThreadId: string | undefined
        let toolSubmits = 0
        const boot = await bootstrap({
          ...fixture.options,
          core: {
            ...fixture.options.core,
            async checkStartup(context, port, scanStartupTurns) {
              await fixture.options.core.checkStartup(
                context,
                port,
                scanStartupTurns,
              )
              persistence.resolve(port)
            },
          },
          jobs: {
            ...fixture.options.jobs,
            async resolveScope(request, signal) {
              if (
                request.threadId === nodeThreadId &&
                request.operation === 'submit' &&
                ++toolSubmits === 2
              ) {
                entered.resolve()
                await release.promise
              }
              return fixture.options.jobs.resolveScope(request, signal)
            },
          },
        })
        try {
          await boot.start()
          const request = await submission(boot, fixture.reference, '不匹配')
          nodeThreadId = mixedToolNode(request).threadId
          const receipt = requireSuccess(
            await workflow(boot).submit(who, request),
          )
          await entered.promise
          const store = await persistence.promise
          const key = target(receipt)
          const writeScope = scope(host, 'write')
          const original = await store.read(writeScope, async (view) =>
            view.workflows?.prepareTool(key),
          )
          if (original?.status !== 'skipped') throw new Error('缺少未匹配预判')
          const cancelled = requireSuccess(
            await workflow(boot).cancel(who, key),
          )
          expect(cancelled.status).toBe('cancelled')
          const stale = await store.write(writeScope, async (tx) => {
            if (!tx.writeWorkflows) throw new Error('缺少 Workflow 写端口')
            const changed = await tx.writeWorkflows.skipToolNode(
              key,
              original.checkpoint,
            )
            return { action: changed ? 'commit' : 'rollback', value: changed }
          })
          expect(stale).toEqual({
            status: 'rolled-back',
            value: false,
            events: [],
          })
          release.resolve()
          expect(
            (await waitForStatus(boot, receipt, 'cancelled')).nodes?.[1]
              ?.status,
          ).toBe('skipped')
          expect(evidence(path).node).toMatchObject({
            condition_result: null,
            source_item_id: null,
            turn_id: null,
          })
          expect(fixture.calls).toEqual([])
        } finally {
          release.resolve()
          expect(await close(boot)).toMatchObject({ status: 'stopped' })
        }
      }))

    test.each(['missing-input', 'indeterminate-input'] as const)(
      '%s 保留原失败原因，条件未判定',
      (input) =>
        withSqliteFile(async (path) => {
          const missing = input === 'missing-input'
          const fixture = mixedWorkflowFixture(
            path,
            host,
            missing
              ? { finalStep: 1, finalText: () => '   ' }
              : { finalStep: 2 },
            async () => {
              throw new Error('首 Agent 的工具效果未确认')
            },
          )
          const boot = await bootstrap(fixture.options)
          try {
            await boot.start()
            const request = await submission(boot, fixture.reference, '不匹配')
            const receipt = requireSuccess(
              await workflow(boot).submit(who, request),
            )
            const result = await waitForStatus(
              boot,
              receipt,
              missing ? 'failed' : 'interrupted',
            )
            expect(result.nodes?.[1]).toMatchObject({
              kind: 'tool-task',
              turnId: null,
              failureCode: missing
                ? 'WORKFLOW_INPUT_MISSING'
                : 'WORKFLOW_INPUT_INDETERMINATE',
            })
            expect(evidence(path).node).toMatchObject({
              condition_result: null,
              source_item_id: null,
              turn_id: null,
            })
            expect(fixture.calls).toEqual(missing ? [] : [1])
          } finally {
            expect(await close(boot)).toMatchObject({ status: 'stopped' })
          }
        }),
    )

    test.each([
      'before-condition-decision',
      'skip-ack-lost',
      'matched-binding-ack-lost',
    ] as const)(
      '%s 硬退出后按原检查点恢复',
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
          const fixture = mixedWorkflowFixture(
            path,
            host,
            undefined,
            undefined,
            true,
          )
          const recovery = createBootStartupRecovery({
            clock: fixture.options.core.clock,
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
            ...fixture.options,
            storage: {
              ...fixture.options.storage,
              async verifyPreviousHost(oldOwner) {
                return (
                  oldOwner.hostEpoch === 'mixed-old' &&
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
            const matched = boundary === 'matched-binding-ack-lost'
            const result = await waitForStatus(
              boot,
              receipt,
              matched ? 'interrupted' : 'completed',
            )
            expect(result.nodes?.[1]).toMatchObject({
              conditionResult: matched ? 'matched' : 'not_matched',
              status: matched ? 'interrupted' : 'skipped',
              inputCheckpoint: { turnId: result.node.turnId },
            })
            const after = evidence(path)
            if (boundary !== 'before-condition-decision')
              expect(after.node).toEqual(before.node)
            expect(after.turns).toHaveLength(matched ? 2 : 1)
            expect(after.tools).toEqual([])
            expect(fixture.calls).toEqual([])
            expect(fixture.model.requests).toEqual([])
          } finally {
            expect(await close(boot)).toMatchObject({ status: 'stopped' })
          }
        }),
      30_000,
    )
  },
)
