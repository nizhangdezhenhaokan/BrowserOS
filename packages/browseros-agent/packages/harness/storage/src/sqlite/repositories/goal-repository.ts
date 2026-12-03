import { isDeepStrictEqual } from 'node:util'
import {
  type GoalReader,
  type GoalWriter,
  goalAgentJobRequest,
  type PersistedGoal,
} from '@browseros/harness-core-api/ports/goal'
import type {
  JobReader,
  PersistedAgentJob,
} from '@browseros/harness-core-api/ports/job-execution'
import {
  type GoalCreate,
  GoalCreateSchema,
  type GoalSnapshot,
  GoalSnapshotSchema,
  GoalTargetSchema,
} from '@browseros/harness-protocol/domain/goal'
import { GoalEventSchema } from '@browseros/harness-protocol/events/domain'
import { type SqliteAccessScope, sqliteIdentity } from '../access-scope'
import type { LeasedDatabase } from '../connection-lease'
import type { SqliteTransactionContext } from '../transaction-context'
import { readLastAssistantMessage } from './item-repository'
import { hasUnknownTurnToolEffect } from './tool-invocation-repository'
import { readSqliteTurn } from './turn-repository'

interface GoalRow {
  profile_id: string
  subject_id: string
  thread_id: string
  goal_id: string
  request_id: string
  job_id: string
  job_request_id: string
  revision: bigint
  job_seq: bigint
  turn_id: string | null
  item_id: string | null
  item_seq: bigint | null
  request_json: string
  snapshot_json: string
}

function decode(row: GoalRow): PersistedGoal {
  const request = GoalCreateSchema.parse(JSON.parse(row.request_json))
  const snapshot = GoalSnapshotSchema.parse(JSON.parse(row.snapshot_json))
  const { threadId, goalId, jobId, createdAt, requestId, source } = snapshot
  if (
    threadId !== row.thread_id ||
    threadId !== request.threadId ||
    requestId !== row.request_id ||
    requestId !== request.requestId ||
    jobId !== row.job_id ||
    goalId !== row.goal_id ||
    snapshot.profileId !== row.profile_id ||
    snapshot.deadlineAt !== request.deadlineAt ||
    !isDeepStrictEqual(snapshot.budget, request.budget) ||
    !isDeepStrictEqual(snapshot.successCondition, request.successCondition) ||
    snapshot.revision !== Number(row.revision) ||
    source.jobSeq !== Number(row.job_seq) ||
    source.turnId !== row.turn_id ||
    (source.item?.itemId ?? null) !== row.item_id ||
    (source.item ? BigInt(source.item.itemSeq) : null) !== row.item_seq
  )
    throw new Error('Goal 投影与原请求或证据索引不一致')
  return {
    request,
    snapshot,
    receipt: { threadId, goalId, jobId, createdAt, requestId, revision: 1 },
  }
}

export function createSqliteGoalReader(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
): GoalReader {
  const subjectId = scope.scope.principal.subjectId
  return {
    read: (target) =>
      context.run(() => {
        const { threadId, goalId } = GoalTargetSchema.parse(target)
        const filter = scope.whereThread(threadId)
        const row = db
          .query<GoalRow, string[]>(`
        SELECT * FROM harness_goals WHERE ${filter.sql} AND subject_id = ? AND goal_id = ?
      `)
          .get(...filter.bindings, subjectId, goalId)
        return row && decode(row)
      }),
    atRevision: (target, revision) =>
      context.run(() => {
        const { threadId, goalId } = GoalTargetSchema.parse(target)
        const filter = scope.whereThread(threadId, 'g')
        const row = db
          .query<{ event_json: string }, (string | number)[]>(`
        SELECT event.event_json FROM harness_goals AS g
        JOIN harness_goal_events AS event USING (profile_id, goal_id)
        WHERE ${filter.sql} AND g.subject_id = ? AND g.goal_id = ? AND event.seq = ?
      `)
          .get(...filter.bindings, subjectId, goalId, revision)
        if (!row) return null
        const event = GoalEventSchema.parse(JSON.parse(row.event_json))
        if (
          event.aggregateId !== goalId ||
          event.profileId !== scope.scope.principal.profileId ||
          event.seq !== revision ||
          event.snapshot.threadId !== threadId
        )
          throw new Error('Goal 事件与原版本索引不一致')
        return event.snapshot
      }),
    find: (requestId) =>
      context.run(() => {
        const filter = scope.whereThreads()
        const row = db
          .query<GoalRow, string[]>(`
        SELECT * FROM harness_goals WHERE ${filter.sql} AND subject_id = ? AND request_id = ?
      `)
          .get(...filter.bindings, subjectId, sqliteIdentity(requestId))
        return row && decode(row)
      }),
  }
}

/** 只从原 Job 已绑定的 Turn 推导结果，沿用 Workflow 的助手 Item 查询。 */
function project(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  request: GoalCreate,
  job: PersistedAgentJob,
): Pick<GoalSnapshot, 'status' | 'source' | 'failureCode'> {
  const {
    threadId,
    turnId,
    status: jobStatus,
    seq: jobSeq,
    failureCode,
  } = job.snapshot
  const source: GoalSnapshot['source'] = {
    jobSeq,
    jobStatus,
    turnId,
    item: null,
  }
  if (
    jobStatus === 'claimed' ||
    jobStatus === 'queued' ||
    jobStatus === 'running' ||
    jobStatus === 'cancelling'
  )
    return {
      status: jobStatus === 'claimed' ? 'queued' : jobStatus,
      source,
      failureCode,
    }
  const turn =
    turnId === null ? null : readSqliteTurn(db, scope, threadId, turnId)
  if (
    turnId !== null &&
    (!turn ||
      turn.status !== jobStatus ||
      turn.driver !== 'native-loop' ||
      turn.clientRequestId !== job.turnRequestId)
  )
    throw new Error('Goal 结算必须使用原 Job 的终态 Turn')
  if (jobStatus !== 'completed')
    return {
      status: jobStatus,
      source,
      failureCode: failureCode ?? turn?.error?.code ?? null,
    }
  if (!turn || turn.completedAt === null)
    throw new Error('Goal 缺少已完成的原 Turn')
  if (hasUnknownTurnToolEffect(db, scope, threadId, turn.turnId))
    return {
      status: 'interrupted',
      source,
      failureCode: 'RESULT_INDETERMINATE',
    }
  const message = readLastAssistantMessage(db, scope, threadId, turn.turnId)
  if (message)
    source.item = { itemId: message.itemId, itemSeq: message.itemSeq }
  if (turn.completedAt >= request.deadlineAt)
    return { status: 'failed', source, failureCode: 'GOAL_DEADLINE_EXCEEDED' }
  if (message?.text === request.successCondition.text)
    return { status: 'succeeded', source, failureCode: null }
  return {
    status: 'failed',
    source,
    failureCode: message ? 'GOAL_CONDITION_NOT_MET' : 'GOAL_EVIDENCE_MISSING',
  }
}

export function createSqliteGoalWriter(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
  nextEventId: () => string,
  jobs: JobReader,
  isNewJob: (jobId: string) => boolean,
) {
  const { profileId, subjectId } = scope.scope.principal

  function append(snapshot: GoalSnapshot) {
    const event = GoalEventSchema.parse({
      schemaVersion: 1,
      aggregateType: 'goal',
      aggregateId: snapshot.goalId,
      profileId,
      seq: snapshot.revision,
      eventId: sqliteIdentity(nextEventId()),
      occurredAt: snapshot.updatedAt,
      snapshot,
    })
    db.query(`
      INSERT INTO harness_goal_events (profile_id, goal_id, seq, event_id, event_json)
      VALUES (?, ?, ?, ?, ?)
    `).run(
      profileId,
      snapshot.goalId,
      event.seq,
      event.eventId,
      JSON.stringify(event),
    )
  }

  const writer: GoalWriter = {
    insert: (input, id, jobId) =>
      context.run(async () => {
        const request = GoalCreateSchema.parse(input)
        const { threadId, requestId, budget, deadlineAt, successCondition } =
          request
        const { goalId } = GoalTargetSchema.parse({ threadId, goalId: id })
        scope.assertThreadWrite(profileId, threadId)
        const job = await jobs.read({ threadId, jobId })
        if (
          job?.kind !== 'agent' ||
          !isNewJob(jobId) ||
          job.snapshot.seq !== 1 ||
          job.snapshot.status !== 'queued' ||
          !isDeepStrictEqual(job.request, goalAgentJobRequest(request, goalId))
        )
          throw new Error('Goal 只能绑定同事务入队的原 Agent Job')
        const snapshot: GoalSnapshot = {
          threadId,
          goalId,
          jobId,
          requestId,
          profileId,
          revision: 1,
          createdAt: job.snapshot.createdAt,
          updatedAt: job.snapshot.updatedAt,
          deadlineAt,
          budget,
          successCondition,
          ...project(db, scope, request, job),
        }
        const row = db
          .query<
            GoalRow,
            [
              string,
              string,
              string,
              string,
              string,
              string,
              string,
              string,
              string,
            ]
          >(`
        INSERT INTO harness_goals (profile_id, subject_id, thread_id, goal_id, request_id,
          job_id, job_request_id, revision, job_seq, request_json, snapshot_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?)
        ON CONFLICT (profile_id, request_id) DO NOTHING RETURNING *
      `)
          .get(
            profileId,
            subjectId,
            threadId,
            goalId,
            requestId,
            jobId,
            job.snapshot.jobRequestId,
            JSON.stringify(request),
            JSON.stringify(snapshot),
          )
        if (!row) return 'conflict'
        append(snapshot)
        return decode(row)
      }),
  }

  // 从 DeepSeek 的 requireNextRevision / applyGoalChange 适配到已绑定的 Job 水位。
  function advanceFromJob(job: PersistedAgentJob) {
    const { threadId, jobId, jobRequestId, seq, updatedAt } = job.snapshot
    const row = db
      .query<GoalRow, string[]>(`
      SELECT * FROM harness_goals
      WHERE profile_id = ? AND subject_id = ? AND thread_id = ? AND job_id = ?
    `)
      .get(profileId, subjectId, threadId, jobId)
    if (!row) return
    scope.assertThreadWrite(profileId, threadId)
    const { request, snapshot } = decode(row)
    const next = {
      ...snapshot,
      ...project(db, scope, request, job),
      revision: snapshot.revision + 1,
      updatedAt:
        updatedAt < snapshot.updatedAt ? snapshot.updatedAt : updatedAt,
    }
    if (
      jobRequestId !== row.job_request_id ||
      seq !== snapshot.source.jobSeq + 1 ||
      (snapshot.source.turnId !== null &&
        snapshot.source.turnId !== next.source.turnId) ||
      (snapshot.status !== 'queued' &&
        snapshot.status !== 'running' &&
        snapshot.status !== 'cancelling')
    )
      throw new Error('Goal 必须沿原 Job 推进一个版本')
    const { turnId, item } = next.source
    const updated = db
      .query(`
      UPDATE harness_goals SET revision = ?, job_seq = ?, turn_id = ?, item_id = ?, item_seq = ?, snapshot_json = ?
      WHERE profile_id = ? AND subject_id = ? AND thread_id = ? AND goal_id = ? AND revision = ?
    `)
      .run(
        next.revision,
        seq,
        turnId,
        item?.itemId ?? null,
        item?.itemSeq ?? null,
        JSON.stringify(next),
        profileId,
        subjectId,
        threadId,
        snapshot.goalId,
        snapshot.revision,
      )
    if (updated.changes !== 1) throw new Error('Goal 比较更新未命中原版本')
    append(next)
  }

  return { writer, advanceFromJob }
}
