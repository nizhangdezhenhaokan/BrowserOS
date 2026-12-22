import { isDeepStrictEqual } from 'node:util'
import type {
  JobClaim,
  JobOwnerTarget,
  JobReader,
  JobWriter,
  PersistedAgentJob,
  PersistedJob,
} from '@browseros/harness-core-api/ports/job-execution'
import { workflowJobRunRequest } from '@browseros/harness-core-api/ports/job-execution'
import { workflowAgentContinuationStatus } from '@browseros/harness-core-api/ports/workflow'
import {
  isTerminalTurnStatus,
  type TurnTerminalStatus,
} from '@browseros/harness-protocol/app/turn'
import {
  JobRequestSchema,
  type JobSnapshot,
  JobSnapshotSchema,
  type JobTarget,
  JobTargetSchema,
} from '@browseros/harness-protocol/domain/job'
import type {
  WorkflowRequest,
  WorkflowRunTarget,
} from '@browseros/harness-protocol/domain/workflow'
import { JobEventSchema } from '@browseros/harness-protocol/events/domain'
import type { SqliteStorageOptions } from '../../api'
import { type SqliteAccessScope, sqliteIdentity } from '../access-scope'
import type { LeasedDatabase } from '../connection-lease'
import type { createSqliteEventStore } from '../event-store'
import type { BackgroundCursor } from '../pagination-cursor'
import type { SqliteTransactionContext } from '../transaction-context'
import { readSqliteAdmission } from './admission-repository'
import { readSqliteThreadSnapshot } from './thread-repository'
import { readSqliteTurn } from './turn-repository'
import { readSqliteWorkflow } from './workflow-repository'

type JobRow = {
  ordinal: bigint
  job_id: string
  job_request_id: string
  profile_id: string
  subject_id: string
  thread_id: string
  kind: JobSnapshot['kind']
  turn_request_id: string | null
  workflow_run_id: string | null
  request_json: string
  priority: bigint
  status: JobSnapshot['status']
  claim_token: string | null
  eligible_at: bigint
  seq: bigint
  created_at: string
  updated_at: string
  turn_id: string | null
  failure_code: string | null
}

type JobLocator = Pick<
  JobRow,
  'profile_id' | 'subject_id' | 'thread_id' | 'job_id'
>

const activeJobs = 'claim_token IS NOT NULL'

/** Boot 只发现定位。读取输入或修改状态仍需授权范围。 */
export function selectSqliteJob(
  db: LeasedDatabase,
  now: number,
  includeQueued: boolean,
  after?: JobOwnerTarget,
): JobOwnerTarget | null {
  let row = db
    .query<JobLocator, []>(`
    SELECT profile_id, subject_id, thread_id, job_id FROM harness_jobs
    WHERE ${activeJobs}
  `)
    .get()
  if (!row && includeQueued)
    row = db
      .query<JobLocator, [string | null, string | null, number, number]>(`
      SELECT job.profile_id, job.subject_id, job.thread_id, job.job_id
      FROM harness_jobs AS job
      JOIN harness_threads AS thread USING (profile_id, thread_id)
      LEFT JOIN harness_jobs AS cursor ON cursor.profile_id = ? AND cursor.job_id = ?
      WHERE job.status = 'queued' AND job.eligible_at <= ?
        AND (thread.active_turn_id IS NULL OR json_extract(job.request_json, '$.deadlineAt') <= ?)
        AND (cursor.ordinal IS NULL OR job.priority < cursor.priority
          OR (job.priority = cursor.priority AND job.ordinal > cursor.ordinal))
      ORDER BY job.priority DESC, job.ordinal LIMIT 1
    `)
      .get(after?.principal.profileId ?? null, after?.jobId ?? null, now, now)
  return (
    row && {
      principal: { profileId: row.profile_id, subjectId: row.subject_id },
      threadId: row.thread_id,
      jobId: row.job_id,
    }
  )
}

function capture(row: JobRow): PersistedJob {
  const request = JobRequestSchema.parse(JSON.parse(row.request_json))
  if (
    request.threadId !== row.thread_id ||
    request.jobRequestId !== row.job_request_id ||
    request.priority !== Number(row.priority)
  )
    throw new Error('Job 请求与 SQLite 索引不一致')
  const shared = {
    subjectId: row.subject_id,
    claimToken: row.claim_token,
  }
  const workflow = 'kind' in request
  const snapshot = JobSnapshotSchema.parse({
    jobId: row.job_id,
    jobRequestId: row.job_request_id,
    kind: row.kind,
    profileId: row.profile_id,
    threadId: row.thread_id,
    status: row.status,
    seq: Number(row.seq),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    turnId: row.turn_id,
    failureCode: row.failure_code,
    ...(row.kind === 'workflow' && { workflowRunId: row.workflow_run_id }),
  })
  if (workflow && snapshot.kind === 'workflow')
    return { ...shared, kind: 'workflow', snapshot, request }
  if (!workflow && snapshot.kind === 'agent' && row.turn_request_id !== null)
    return {
      ...shared,
      kind: 'agent',
      snapshot,
      request,
      turnRequestId: row.turn_request_id,
    }
  throw new Error('Job 类型与 SQLite 索引不一致')
}

function readJob(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  input: JobTarget,
) {
  const { threadId, jobId } = JobTargetSchema.parse(input)
  const predicate = scope.whereThread(threadId)
  return db
    .query<JobRow, string[]>(`
    SELECT * FROM harness_jobs WHERE ${predicate.sql} AND subject_id = ? AND job_id = ?
  `)
    .get(...predicate.bindings, scope.scope.principal.subjectId, jobId)
}

function findJob(db: LeasedDatabase, scope: SqliteAccessScope, key: string) {
  const predicate = scope.whereThreads()
  return db
    .query<JobRow, string[]>(`
    SELECT * FROM harness_jobs WHERE ${predicate.sql} AND subject_id = ? AND job_request_id = ?
  `)
    .get(
      ...predicate.bindings,
      scope.scope.principal.subjectId,
      sqliteIdentity(key),
    )
}

export function createSqliteJobReader(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
  maxPageSize: number,
  cursor: BackgroundCursor,
): JobReader {
  // 先限定 Profile、主体和原根角色，派生 Job 只能随原工作流或 Goal 读取。
  function roots(agent: string, target?: JobTarget) {
    const filter = target
      ? scope.whereThread(target.threadId, 'j')
      : scope.whereThreads('j')
    return {
      sql: `SELECT j.* FROM harness_jobs j JOIN harness_threads t USING(profile_id,thread_id)
        WHERE ${filter.sql} AND j.subject_id=? AND t.origin_kind='root'
        AND json_extract(t.thread_json,'$.agentDefinitionId')=?
        AND json_extract(t.thread_json,'$.driver')='native-loop'
        AND NOT EXISTS (SELECT 1 FROM harness_workflow_nodes n WHERE n.profile_id=j.profile_id AND n.job_id=j.job_id)
        AND NOT EXISTS (SELECT 1 FROM harness_goals g WHERE g.profile_id=j.profile_id AND g.job_id=j.job_id)`,
      bindings: [
        ...filter.bindings,
        scope.scope.principal.subjectId,
        sqliteIdentity(agent),
      ],
    }
  }
  return {
    listRoots: (agent, params) =>
      context.run(() => {
        const { sql, bindings } = roots(agent)
        const page = cursor(scope, 'jobs', agent, params.cursor)
        const limit = Math.min(params.limit ?? 6, maxPageSize)
        if (!Number.isSafeInteger(limit) || limit < 1)
          throw new Error('目录页大小无效')
        const rows = db
          .query<
            JobRow,
            (string | number)[]
          >(`${sql} ${page.before === null ? '' : 'AND j.ordinal < ?'}
        ORDER BY j.ordinal DESC LIMIT ?`)
          .all(
            ...bindings,
            ...(page.before === null ? [] : [page.before]),
            limit + 1,
          )
        const selected = rows.slice(0, limit)
        const last = selected.at(-1)
        return {
          items: selected.map(capture),
          nextCursor:
            rows.length > limit && last ? page.next(last.ordinal) : null,
        }
      }),
    readRoot: (agent, input) =>
      context.run(() => {
        const target = JobTargetSchema.parse(input)
        const { sql, bindings } = roots(agent, target)
        const row = db
          .query<JobRow, string[]>(`${sql} AND j.job_id=?`)
          .get(...bindings, target.jobId)
        return row && capture(row)
      }),
    canDispatch: (claim, turnId) =>
      context.run(() => {
        const { threadId, jobId } = JobTargetSchema.parse({
          threadId: claim.threadId,
          jobId: claim.jobId,
        })
        const predicate = scope.whereThread(threadId)
        return (
          db
            .query<{ allowed: bigint }, string[]>(`
        SELECT 1 AS allowed FROM harness_jobs WHERE ${predicate.sql}
          AND job_id = ? AND claim_token = ? AND turn_id = ? AND status = 'running'
      `)
            .get(
              ...predicate.bindings,
              jobId,
              sqliteIdentity(claim.token),
              sqliteIdentity(turnId),
            ) !== null
        )
      }),
    read: (target) =>
      context.run(() => {
        const row = readJob(db, scope, target)
        return row && capture(row)
      }),
    find: (key) =>
      context.run(() => {
        const row = findJob(db, scope, key)
        return row && capture(row)
      }),
    events: (target, afterSeq, limit) =>
      context.run(() => {
        if (
          !Number.isSafeInteger(afterSeq) ||
          afterSeq < 0 ||
          !Number.isSafeInteger(limit) ||
          limit < 1
        )
          throw new Error('Job 事件分页参数无效')
        const row = readJob(db, scope, target)
        if (!row) return []
        return db
          .query<{ event_json: string }, [string, string, number, number]>(`
        SELECT event_json FROM harness_job_events
        WHERE profile_id = ? AND job_id = ? AND seq > ? ORDER BY seq LIMIT ?
      `)
          .all(
            row.profile_id,
            row.job_id,
            afterSeq,
            Math.min(limit, maxPageSize),
          )
          .map(({ event_json }) => JobEventSchema.parse(JSON.parse(event_json)))
      }),
  }
}

export function createSqliteJobWriter(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
  { now, nextEventId }: Pick<SqliteStorageOptions, 'now' | 'nextEventId'>,
  appendedEvents: ReturnType<typeof createSqliteEventStore>['appendedEvents'],
  recordNewJob: (job: PersistedJob) => void,
  recordWorkflowBinding: (
    workflowRunId: string,
    request: WorkflowRequest,
  ) => void,
  advanceGoal: (job: PersistedAgentJob) => void,
  changed: (target: JobTarget) => void,
) {
  const { principal } = scope.scope

  function writable(target: JobTarget) {
    const identity = JobTargetSchema.parse({
      jobId: target.jobId,
      threadId: target.threadId,
    })
    scope.assertThreadWrite(principal.profileId, identity.threadId)
    return readJob(db, scope, identity)
  }

  function claimed(claim: JobClaim) {
    const row = writable(claim)
    return row?.claim_token === sqliteIdentity(claim.token) ? row : null
  }

  function append(row: JobRow) {
    const job = capture(row)
    const { snapshot } = job
    const event = JobEventSchema.parse({
      schemaVersion: 1,
      aggregateType: 'job',
      aggregateId: snapshot.jobId,
      profileId: snapshot.profileId,
      seq: snapshot.seq,
      eventId: sqliteIdentity(nextEventId()),
      occurredAt: snapshot.updatedAt,
      snapshot,
    })
    db.query(`
      INSERT INTO harness_job_events (profile_id, job_id, seq, event_id, event_json)
      VALUES (?, ?, ?, ?, ?)
    `).run(
      row.profile_id,
      row.job_id,
      row.seq,
      event.eventId,
      JSON.stringify(event),
    )
    changed({ threadId: snapshot.threadId, jobId: snapshot.jobId })
    return job
  }

  function move(
    row: JobRow,
    status: JobSnapshot['status'],
    changes: Partial<
      Pick<
        JobRow,
        | 'claim_token'
        | 'eligible_at'
        | 'turn_id'
        | 'failure_code'
        | 'workflow_run_id'
      >
    > = {},
  ) {
    const next = db
      .query<
        JobRow,
        [
          string,
          string | null,
          bigint,
          string | null,
          string | null,
          string | null,
          string,
          string,
          string,
          bigint,
          string | null,
        ]
      >(`
      UPDATE harness_jobs
      SET status = ?, claim_token = ?, eligible_at = ?, turn_id = ?, failure_code = ?, workflow_run_id = ?,
        updated_at = ?, seq = seq + 1
      WHERE profile_id = ? AND job_id = ? AND seq = ? AND claim_token IS ?
      RETURNING *
    `)
      .get(
        status,
        changes.claim_token ?? null,
        changes.eligible_at ?? row.eligible_at,
        changes.turn_id ?? row.turn_id,
        changes.failure_code ?? null,
        changes.workflow_run_id ?? row.workflow_run_id,
        now(),
        row.profile_id,
        row.job_id,
        row.seq,
        row.claim_token,
      )
    if (!next) throw new Error('Job 已变更，未能比较更新')
    const job = append(next)
    if (job.kind === 'agent') advanceGoal(job)
    if (
      row.kind === 'agent' &&
      (status === 'completed' ||
        status === 'failed' ||
        status === 'cancelled' ||
        status === 'interrupted' ||
        status === 'cancelling')
    )
      syncWorkflowJobForNode(next)
    return next
  }

  function syncWorkflowJobForNode(child: JobRow) {
    const node = db
      .query<{ thread_id: string; run_id: string }, string[]>(`
      SELECT node.thread_id, node.run_id FROM harness_workflow_nodes AS node
      WHERE node.profile_id = ? AND node.subject_id = ? AND node.job_thread_id = ?
        AND node.job_id = ?
    `)
      .get(child.profile_id, child.subject_id, child.thread_id, child.job_id)
    if (node)
      syncWorkflowJob({ threadId: node.thread_id, workflowRunId: node.run_id })
  }

  function readAgentNode(threadId: string, jobId: string) {
    const job = readJob(db, scope, { threadId, jobId })
    if (job?.kind !== 'agent') throw new Error('Workflow 缺少原 Agent Job')
    return {
      status: job.status === 'claimed' ? ('running' as const) : job.status,
      failureCode: job.failure_code,
    }
  }

  /** 父事件与使原 Workflow 进入取消中或终态的持久事实同事务提交。 */
  function syncWorkflowJob(target: WorkflowRunTarget) {
    const parent = db
      .query<JobRow, string[]>(`
      SELECT * FROM harness_jobs WHERE profile_id = ? AND subject_id = ? AND thread_id = ?
        AND workflow_run_id = ? AND kind = 'workflow' AND status IN ('running', 'cancelling')
    `)
      .get(
        principal.profileId,
        principal.subjectId,
        target.threadId,
        target.workflowRunId,
      )
    if (!parent) return
    scope.assertThreadWrite(principal.profileId, target.threadId)
    const record = readSqliteWorkflow(db, scope, target)
    if (
      !record?.receipt.jobId ||
      record.tool ||
      (record.next && record.next.threadId !== target.threadId)
    )
      throw new Error('父 Job 缺少原 Agent Workflow')

    const first = readAgentNode(target.threadId, record.receipt.jobId)
    const next = record.next
    const second = next?.jobId ? readAgentNode(next.threadId, next.jobId) : null
    const status = next
      ? workflowAgentContinuationStatus(
          first.status,
          second?.status ?? null,
          next.failureCode,
          record.cancelRequested,
        )
      : first.status
    if (status === 'queued' || status === 'running' || status === parent.status)
      return
    const failureCode = second
      ? second.failureCode
      : first.status === 'completed'
        ? (next?.failureCode ?? first.failureCode)
        : first.failureCode
    move(parent, status, { failure_code: failureCode })
  }

  function priorTurn(row: JobRow) {
    return row.turn_request_id === null
      ? null
      : readSqliteAdmission(db, scope, row.thread_id, row.turn_request_id)
  }

  function terminalTurn(row: JobRow): TurnTerminalStatus | null {
    if (row.turn_id === null) return null
    const turn = readSqliteTurn(db, scope, row.thread_id, row.turn_id)
    if (!turn || turn.clientRequestId !== row.turn_request_id)
      throw new Error('Job 关联的原 Turn 不一致')
    return isTerminalTurnStatus(turn.status) ? turn.status : null
  }

  const writer: JobWriter = {
    enqueue: ({ request: input, jobId, turnRequestId, maxQueued }) =>
      context.run(() => {
        const request = JobRequestSchema.parse(input)
        const kind = 'kind' in request ? 'workflow' : 'agent'
        scope.assertThreadWrite(principal.profileId, request.threadId)
        const existing = findJob(db, scope, request.jobRequestId)
        if (existing) {
          const job = capture(existing)
          return isDeepStrictEqual(job.request, request) ? job : 'conflict'
        }
        const thread = readSqliteThreadSnapshot(db, scope, request.threadId)
        if (
          !thread ||
          thread.thread.archived ||
          thread.thread.origin.type !== 'root' ||
          thread.thread.driver !== 'native-loop'
        )
          throw new Error('Job 需要可执行的 Native Loop 根 Thread')
        if (!Number.isSafeInteger(maxQueued) || maxQueued < 1)
          throw new Error('Profile Job 队列容量无效')
        const limit = db
          .query<{ count: bigint }, [string]>(`
        SELECT count(*) AS count FROM harness_jobs
        WHERE profile_id = ? AND status IN ('queued', 'claimed')
      `)
          .get(principal.profileId)
        if (limit && limit.count >= BigInt(maxQueued)) return 'full'
        const at = now()
        const row = db
          .query<
            JobRow,
            [
              string,
              string,
              string,
              string,
              string,
              string,
              string | null,
              string,
              number,
              string,
              string,
            ]
          >(`
        INSERT INTO harness_jobs
          (profile_id, subject_id, job_id, job_request_id, thread_id, kind, turn_request_id,
           request_json, priority, status, eligible_at, seq, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', 0, 1, ?, ?)
        ON CONFLICT (profile_id, job_request_id) DO NOTHING RETURNING *
      `)
          .get(
            principal.profileId,
            principal.subjectId,
            sqliteIdentity(jobId),
            request.jobRequestId,
            request.threadId,
            kind,
            kind === 'agent' ? sqliteIdentity(turnRequestId) : null,
            JSON.stringify(request),
            request.priority,
            at,
            at,
          )
        if (!row) return 'conflict'
        append(row)
        const job = capture(row)
        recordNewJob(job)
        return job
      }),
    claim: (target, token, at) =>
      context.run(() => {
        const row = writable(target)
        if (
          row?.status !== 'queued' ||
          row.eligible_at > BigInt(at) ||
          db.query(`SELECT 1 FROM harness_jobs WHERE ${activeJobs}`).get()
        )
          return null
        const job = capture(row)
        if (
          job.kind === 'agent' &&
          job.request.deadlineAt !== undefined &&
          at >= job.request.deadlineAt
        ) {
          // 排队期限失效时直接结算原 Job，从未取得执行槽。
          move(row, 'failed', { failure_code: 'GOAL_DEADLINE_EXCEEDED' })
          return null
        }
        const thread = readSqliteThreadSnapshot(db, scope, row.thread_id)
        if (thread?.activeTurnId) return null
        return capture(
          move(row, 'claimed', { claim_token: sqliteIdentity(token) }),
        )
      }),
    cancel: (target) =>
      context.run(() => {
        const row = writable(target)
        if (!row) return null
        if (row.status === 'queued' || row.status === 'claimed')
          return capture(move(row, 'cancelled')).snapshot
        if (row.status === 'running') {
          if (row.kind === 'workflow')
            return capture(move(row, 'cancelling')).snapshot
          const terminal = terminalTurn(row)
          if (terminal) return capture(move(row, terminal)).snapshot
          return capture(
            move(row, 'cancelling', { claim_token: row.claim_token }),
          ).snapshot
        }
        return capture(row).snapshot
      }),
    bind: (claim, admission) =>
      context.run(() => {
        const row = claimed(claim)
        if (
          row?.status !== 'claimed' ||
          row.kind !== 'agent' ||
          admission.context.hostEpoch !== scope.scope.hostEpoch ||
          admission.context.principal.profileId !== row.profile_id ||
          admission.context.principal.subjectId !== row.subject_id ||
          admission.configuration.driver.kind !== 'native-loop' ||
          admission.request.threadId !== row.thread_id ||
          admission.request.clientRequestId !== row.turn_request_id ||
          !isDeepStrictEqual(priorTurn(row), admission)
        )
          throw new Error('接纳必须绑定原 Job、认领和同事务 Turn')
        const { turnId, acceptedSeq } = admission.receipt
        if (
          !appendedEvents().some(
            (event) =>
              event.type === 'turn/created' &&
              event.profileId === row.profile_id &&
              event.threadId === row.thread_id &&
              event.turnId === turnId &&
              event.seq === acceptedSeq,
          )
        )
          throw new Error('Job 关联必须在原 Turn 创建事务中写入')
        const job = capture(row)
        if (job.kind !== 'agent') throw new Error('Turn 只能绑定 Agent Job')
        const { input, budget, deadlineAt } = job.request
        if (
          deadlineAt !== undefined &&
          (admission.context.deadlineAt === null ||
            admission.context.deadlineAt > deadlineAt)
        )
          throw new Error('Turn 的有效期限不能超过原 Job')
        if (
          !isDeepStrictEqual(admission.request.input, input) ||
          !isDeepStrictEqual(admission.request.budget, budget)
        )
          throw new Error('Turn 输入或预算与原 Job 不一致')
        move(row, 'running', {
          claim_token: row.claim_token,
          turn_id: turnId,
        })
      }),
    bindWorkflow: (claim, workflowRunId) =>
      context.run(() => {
        const row = claimed(claim)
        if (row?.status !== 'claimed' || row.kind !== 'workflow') return false
        const job = capture(row)
        if (job.kind !== 'workflow') throw new Error('Workflow 需要原父 Job')
        const runId = sqliteIdentity(workflowRunId)
        recordWorkflowBinding(runId, workflowJobRunRequest(job))
        move(row, 'running', { workflow_run_id: runId })
        return true
      }),
    release: (claim, eligibleAt) =>
      context.run(() => {
        const row = claimed(claim)
        if (row?.status !== 'claimed' || priorTurn(row)) return false
        move(row, 'queued', { eligible_at: BigInt(eligibleAt) })
        return true
      }),
    settle: (claim, admissionFailure) =>
      context.run(() => {
        const row = claimed(claim)
        if (!row) return false
        if (admissionFailure !== undefined) {
          if (row.status !== 'claimed' || priorTurn(row)) return false
          move(row, 'failed', { failure_code: admissionFailure })
          return true
        }
        const terminal = terminalTurn(row)
        if (!terminal) return false
        move(row, terminal)
        return true
      }),
  }
  return { writer, syncWorkflowJob }
}
