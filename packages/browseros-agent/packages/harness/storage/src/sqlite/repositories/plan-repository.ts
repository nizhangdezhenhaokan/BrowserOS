import { isDeepStrictEqual } from 'node:util'
import {
  type PersistedPlan,
  type PlanReader,
  type PlanWriter,
  planWorkflowRequest,
} from '@browseros/harness-core-api/ports/plan'
import {
  PlanConfirmSchema,
  PlanCreateSchema,
  PlanEditSchema,
  type PlanRevisionTarget,
  PlanRevisionTargetSchema,
  type PlanState,
  PlanStateSchema,
  type PlanTarget,
  PlanTargetSchema,
} from '@browseros/harness-protocol/domain/plan'
import { PlanEventSchema } from '@browseros/harness-protocol/events/domain'
import { type SqliteAccessScope, sqliteIdentity } from '../access-scope'
import type { LeasedDatabase } from '../connection-lease'
import type { SqliteTransactionContext } from '../transaction-context'
import { readSqliteWorkflow } from './workflow-repository'

interface PlanRow {
  profile_id: string
  thread_id: string
  plan_id: string
  request_id: string
  revision: bigint
  seq: bigint
  status: string
  confirmation_id: string | null
  workflow_run_id: string | null
  original_json: string
  state_json: string
}

function decode(row: PlanRow): PersistedPlan {
  const original = PlanCreateSchema.parse(JSON.parse(row.original_json))
  const state = PlanStateSchema.parse(JSON.parse(row.state_json))
  const { threadId, planId, requestId, createdAt, phase } = state
  const confirmation = phase.status === 'submitted' ? phase.confirmation : null
  if (
    state.profileId !== row.profile_id ||
    threadId !== row.thread_id ||
    threadId !== original.threadId ||
    planId !== row.plan_id ||
    requestId !== row.request_id ||
    requestId !== original.requestId ||
    state.revision !== Number(row.revision) ||
    state.seq !== Number(row.seq) ||
    phase.status !== row.status ||
    (confirmation?.requestId ?? null) !== row.confirmation_id ||
    (confirmation?.workflowRunId ?? null) !== row.workflow_run_id
  )
    throw new Error('Plan 投影与原请求或执行关联不一致')
  return {
    original,
    state,
    receipt: { threadId, planId, requestId, revision: 1, createdAt },
  }
}

function readPlan(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  target: PlanTarget,
) {
  const { threadId, planId } = PlanTargetSchema.parse(target)
  const filter = scope.whereThread(threadId)
  const row = db
    .query<PlanRow, string[]>(`
    SELECT * FROM harness_plans WHERE ${filter.sql} AND subject_id = ? AND plan_id = ?
  `)
    .get(...filter.bindings, scope.scope.principal.subjectId, planId)
  return row && decode(row)
}

export function createSqlitePlanReader(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
): PlanReader {
  function find(column: 'request_id' | 'confirmation_id', requestId: string) {
    const filter = scope.whereThreads()
    const row = db
      .query<PlanRow, string[]>(`
      SELECT * FROM harness_plans WHERE ${filter.sql} AND subject_id = ? AND ${column} = ?
    `)
      .get(
        ...filter.bindings,
        scope.scope.principal.subjectId,
        sqliteIdentity(requestId),
      )
    return row && decode(row)
  }

  return {
    read: (target) => context.run(() => readPlan(db, scope, target)),
    find: (requestId) => context.run(() => find('request_id', requestId)),
    findConfirmation: (requestId) =>
      context.run(() => find('confirmation_id', requestId)),
  }
}

export function createSqlitePlanWriter(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
  { now, nextEventId }: { now: () => string; nextEventId: () => string },
  isNewWorkflow: (workflowRunId: string) => boolean,
): PlanWriter {
  const { profileId, subjectId } = scope.scope.principal

  function append(state: PlanState) {
    const event = PlanEventSchema.parse({
      schemaVersion: 1,
      aggregateType: 'plan',
      aggregateId: state.planId,
      profileId,
      seq: state.seq,
      eventId: sqliteIdentity(nextEventId()),
      occurredAt: state.updatedAt,
      snapshot: state,
    })
    db.query(`
      INSERT INTO harness_plan_events (profile_id, plan_id, seq, event_id, event_json)
      VALUES (?, ?, ?, ?, ?)
    `).run(
      profileId,
      state.planId,
      state.seq,
      event.eventId,
      JSON.stringify(event),
    )
  }

  function currentDraft({
    threadId,
    planId,
    expectedRevision,
  }: PlanRevisionTarget) {
    scope.assertThreadWrite(profileId, threadId)
    const state = readPlan(db, scope, { threadId, planId })?.state
    return state?.phase.status === 'draft' &&
      state.revision === expectedRevision
      ? state
      : null
  }

  /** 同一原 Plan 的内容版本和事件序号分别核对。 */
  function update(
    current: PlanState,
    changes: Pick<PlanState, 'revision' | 'phase' | 'node'>,
  ) {
    const at = now()
    const state = {
      ...current,
      ...changes,
      seq: current.seq + 1,
      updatedAt: at < current.updatedAt ? current.updatedAt : at,
    }
    const confirmation =
      state.phase.status === 'submitted' ? state.phase.confirmation : null
    const result = db
      .query(`
      UPDATE harness_plans
      SET revision = ?, seq = ?, status = ?, confirmation_id = ?, workflow_run_id = ?, state_json = ?
      WHERE profile_id = ? AND subject_id = ? AND thread_id = ? AND plan_id = ?
        AND revision = ? AND seq = ? AND status = 'draft'
    `)
      .run(
        state.revision,
        state.seq,
        state.phase.status,
        confirmation?.requestId ?? null,
        confirmation?.workflowRunId ?? null,
        JSON.stringify(state),
        profileId,
        subjectId,
        state.threadId,
        state.planId,
        current.revision,
        current.seq,
      )
    if (result.changes !== 1) throw new Error('Plan 比较更新未命中原版本')
    append(state)
    return state
  }

  return {
    insert: (input, id) =>
      context.run(() => {
        const original = PlanCreateSchema.parse(input)
        const { threadId, planId } = PlanTargetSchema.parse({
          threadId: original.threadId,
          planId: id,
        })
        scope.assertThreadWrite(profileId, threadId)
        const at = now()
        const state: PlanState = {
          planId,
          threadId,
          requestId: original.requestId,
          node: original.node,
          profileId,
          revision: 1,
          seq: 1,
          createdAt: at,
          updatedAt: at,
          phase: { status: 'draft' },
        }
        const row = db
          .query<PlanRow, string[]>(`
        INSERT INTO harness_plans (profile_id, subject_id, thread_id, plan_id, request_id,
          revision, seq, status, original_json, state_json)
        VALUES (?, ?, ?, ?, ?, 1, 1, 'draft', ?, ?)
        ON CONFLICT (profile_id, request_id) DO NOTHING RETURNING *
      `)
          .get(
            profileId,
            subjectId,
            threadId,
            planId,
            state.requestId,
            JSON.stringify(original),
            JSON.stringify(state),
          )
        if (!row) return 'conflict'
        append(state)
        return decode(row)
      }),
    edit: (input) =>
      context.run(() => {
        const request = PlanEditSchema.parse(input)
        const current = currentDraft(request)
        return (
          current &&
          update(current, {
            phase: current.phase,
            node: request.node,
            revision: current.revision + 1,
          })
        )
      }),
    confirm: (input, workflowRunId) =>
      context.run(() => {
        const request = PlanConfirmSchema.parse(input)
        const current = currentDraft(request)
        if (!current) return null
        if (
          db
            .query(
              'SELECT 1 FROM harness_plans WHERE profile_id = ? AND confirmation_id = ?',
            )
            .get(profileId, request.requestId)
        )
          return 'conflict'
        const workflow = readSqliteWorkflow(db, scope, {
          threadId: request.threadId,
          workflowRunId,
        })
        if (
          !workflow?.receipt.jobId ||
          !isNewWorkflow(workflowRunId) ||
          workflow.profileId !== profileId ||
          !isDeepStrictEqual(workflow.request, planWorkflowRequest(current))
        )
          throw new Error('Plan 只能绑定同事务接纳的原单节点 Workflow')
        const { threadId, planId, revision } = current
        return update(current, {
          revision: current.revision,
          node: current.node,
          phase: {
            status: 'submitted',
            confirmation: {
              threadId,
              planId,
              revision,
              requestId: request.requestId,
              workflowRunId,
              jobId: workflow.receipt.jobId,
            },
          },
        })
      }),
    cancelDraft: (input) =>
      context.run(() => {
        const current = currentDraft(PlanRevisionTargetSchema.parse(input))
        return (
          current &&
          update(current, {
            revision: current.revision,
            node: current.node,
            phase: { status: 'cancelled' },
          })
        )
      }),
  }
}
