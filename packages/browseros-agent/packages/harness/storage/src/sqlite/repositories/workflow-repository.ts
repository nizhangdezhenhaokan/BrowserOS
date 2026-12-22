import { isDeepStrictEqual } from 'node:util'
import {
  type PersistedWorkflow,
  type WorkflowContinuation,
  type WorkflowContinuationTarget,
  type WorkflowOwnerTarget,
  type WorkflowReader,
  type WorkflowToolPreparation,
  type WorkflowWriter,
  workflowAgentJobRequest,
  workflowNodeJobRequestId,
  workflowToolTask,
  workflowToolTurnRequestId,
} from '@browseros/harness-core-api/ports/workflow'
import {
  BACKGROUND_AGENT,
  WORKFLOW_TOOL_AGENT,
} from '@browseros/harness-protocol/app/thread'
import type { AgentJobRequest } from '@browseros/harness-protocol/domain/job'
import {
  type WorkflowConditionResult,
  WorkflowDefinitionSchema,
  type WorkflowInputCheckpoint,
  type WorkflowRequest,
  type WorkflowRunTarget,
  WorkflowRunTargetSchema,
  WorkflowSubmitSchema,
  workflowNodes,
} from '@browseros/harness-protocol/domain/workflow'
import { EventTimestampSchema } from '@browseros/harness-protocol/events/envelope'
import { type SqliteAccessScope, sqliteIdentity } from '../access-scope'
import type { LeasedDatabase } from '../connection-lease'
import type { BackgroundCursor } from '../pagination-cursor'
import type { SqliteTransactionContext } from '../transaction-context'
import {
  readSqliteAdmission,
  requireSqliteAdmissionInputFact,
} from './admission-repository'
import { readLastAssistantMessage } from './item-repository'
import { readSqliteThreadSnapshot } from './thread-repository'
import {
  hasUnknownTurnToolEffect,
  readSqliteTaskInvocations,
} from './tool-invocation-repository'
import { readSqliteTurn } from './turn-repository'

interface WorkflowRow {
  readonly profile_id: string
  readonly thread_id: string
  readonly run_id: string
  readonly request_id: string
  readonly workflow_id: string
  readonly revision: string
  readonly node_id: string
  readonly job_id: string | null
  readonly kind: 'agent' | 'tool-task'
  readonly tool_thread_id: string | null
  readonly tool_turn_id: string | null
  readonly tool_turn_request_id: string | null
  readonly tool_failure_code: string | null
  readonly created_at: string
  readonly definition_json: string
  readonly cancel_requested: bigint
  readonly next_node_id: string | null
  readonly next_kind: 'agent' | 'tool-task' | null
  readonly next_tool_thread_id: string | null
  readonly next_turn_id: string | null
  readonly next_turn_request_id: string | null
  readonly next_job_id: string | null
  readonly next_job_thread_id: string | null
  readonly next_failure_code: string | null
  readonly next_condition_result: WorkflowConditionResult | null
  readonly source_job_seq: bigint | null
  readonly source_turn_id: string | null
  readonly source_item_id: string | null
  readonly source_item_seq: bigint | null
  readonly source_invocation_id: string | null
  readonly source_invocation_revision: string | null
}

const selectWorkflow = `
  SELECT run.*,run.rowid AS ordinal, node.job_id, node.kind, node.tool_thread_id, node.turn_id AS tool_turn_id,
    node.turn_request_id AS tool_turn_request_id, node.failure_code AS tool_failure_code,
    definition.definition_json, next.node_id AS next_node_id, next.kind AS next_kind,
    next.tool_thread_id AS next_tool_thread_id, next.turn_id AS next_turn_id,
    next.turn_request_id AS next_turn_request_id,
    next.job_id AS next_job_id, next.job_thread_id AS next_job_thread_id, next.failure_code AS next_failure_code,
    next.condition_result AS next_condition_result,
    next.source_job_seq, next.source_turn_id, next.source_item_id, next.source_item_seq,
    next.source_invocation_id, next.source_invocation_revision
  FROM harness_workflow_runs AS run
  JOIN harness_workflow_definitions AS definition USING (profile_id, subject_id, workflow_id, revision)
  JOIN harness_workflow_nodes AS node USING (profile_id, subject_id, thread_id, run_id, node_id)
  LEFT JOIN harness_workflow_nodes AS next ON next.profile_id = run.profile_id
    AND next.run_id = run.run_id AND next.position = 1
`

export function selectSqliteWorkflowContinuation(
  db: LeasedDatabase,
  after?: WorkflowOwnerTarget,
): WorkflowContinuationTarget | null {
  const row = db
    .query<
      {
        profile_id: string
        subject_id: string
        thread_id: string
        run_id: string
        job_thread_id: string
      },
      [string | null, string, string]
    >(`
    SELECT run.profile_id, run.subject_id, run.thread_id, run.run_id, next.job_thread_id
      FROM harness_workflow_nodes next
      JOIN harness_workflow_runs run USING (profile_id, subject_id, thread_id, run_id)
      JOIN harness_workflow_nodes first ON first.profile_id = run.profile_id
        AND first.run_id = run.run_id AND first.position = 0
      LEFT JOIN harness_jobs job ON job.profile_id = first.profile_id AND job.job_id = first.job_id
      LEFT JOIN harness_turns turn ON turn.profile_id = first.profile_id
        AND turn.thread_id = first.tool_thread_id AND turn.turn_id = first.turn_id
     WHERE next.kind = 'agent' AND next.position = 1 AND next.job_id IS NULL AND next.failure_code IS NULL
       AND run.cancel_requested = 0
       AND (job.status = 'completed' OR (first.kind = 'tool-task' AND turn.status = 'completed'))
       AND (? IS NULL OR (run.profile_id, run.run_id) > (?, ?))
     ORDER BY run.profile_id, run.run_id LIMIT 1
  `)
    .get(
      after?.principal.profileId ?? null,
      after?.principal.profileId ?? '',
      after?.workflowRunId ?? '',
    )
  return (
    row && {
      principal: { profileId: row.profile_id, subjectId: row.subject_id },
      threadId: row.thread_id,
      workflowRunId: row.run_id,
      jobThreadId: row.job_thread_id,
    }
  )
}

export function selectSqliteWorkflowToolNode(
  db: LeasedDatabase,
  after?: WorkflowOwnerTarget,
): WorkflowOwnerTarget | null {
  const row = db
    .query<
      {
        profile_id: string
        subject_id: string
        thread_id: string
        run_id: string
      },
      [string | null, string, string]
    >(`
    SELECT run.profile_id, run.subject_id, run.thread_id, run.run_id
      FROM harness_workflow_nodes node
      JOIN harness_workflow_runs run USING (profile_id, subject_id, thread_id, run_id)
      LEFT JOIN harness_workflow_nodes first ON first.profile_id = run.profile_id
        AND first.run_id = run.run_id AND first.position = 0 AND node.position = 1
      LEFT JOIN harness_jobs job ON job.profile_id = first.profile_id AND job.job_id = first.job_id
      LEFT JOIN harness_turns turn ON turn.profile_id = node.profile_id
        AND turn.thread_id = node.tool_thread_id AND turn.turn_id = node.turn_id
     WHERE node.kind = 'tool-task' AND node.failure_code IS NULL
       AND node.condition_result IS NOT 'not_matched'
       AND ((run.cancel_requested = 0 AND node.turn_id IS NULL
              AND (node.position = 0 OR job.status = 'completed'))
         OR (run.cancel_requested = 1 AND turn.status IN
           ('created', 'running', 'waiting_approval', 'waiting_remote', 'cancelling')))
       AND (? IS NULL OR (run.profile_id, run.run_id) > (?, ?))
     ORDER BY run.profile_id, run.run_id LIMIT 1
  `)
    .get(
      after?.principal.profileId ?? null,
      after?.principal.profileId ?? '',
      after?.workflowRunId ?? '',
    )
  return (
    row && {
      principal: { profileId: row.profile_id, subjectId: row.subject_id },
      threadId: row.thread_id,
      workflowRunId: row.run_id,
    }
  )
}

function readToolOutputCheckpoint(row: WorkflowRow, toolIsFirst: boolean) {
  const {
    source_turn_id: turnId,
    source_invocation_id: invocationId,
    source_invocation_revision: invocationRevision,
  } = row
  if (toolIsFirst && row.next_job_id !== null) {
    if (
      !turnId ||
      !invocationId ||
      !invocationRevision ||
      turnId !== row.tool_turn_id
    )
      throw new Error('Workflow 后续 Job 与原工具检查点不一致')
    return { turnId, invocationId, invocationRevision }
  }
  if (invocationId || invocationRevision)
    throw new Error('Workflow 后续 Job 与原工具检查点不一致')
  return null
}

function capture(row: WorkflowRow): PersistedWorkflow {
  const request = WorkflowSubmitSchema.parse({
    requestId: row.request_id,
    threadId: row.thread_id,
    definition: JSON.parse(row.definition_json),
  })
  const { workflowId, revision } = request.definition
  const [node, next] = workflowNodes(request.definition)
  const toolNode =
    next?.kind === 'tool-task' ? next : node.kind === 'tool-task' ? node : null
  const toolThreadId =
    next?.kind === 'tool-task' ? row.next_tool_thread_id : row.tool_thread_id
  const toolTurnRequestId =
    next?.kind === 'tool-task'
      ? row.next_turn_request_id
      : row.tool_turn_request_id
  const inputCheckpoint =
    row.source_job_seq !== null &&
    row.source_turn_id &&
    row.source_item_id &&
    row.source_item_seq !== null
      ? {
          jobSeq: Number(row.source_job_seq),
          turnId: row.source_turn_id,
          itemId: row.source_item_id,
          itemSeq: Number(row.source_item_seq),
        }
      : null
  const conditionResult = row.next_condition_result
  const conditional = next?.kind === 'tool-task' && next.when !== undefined
  const toolOutputCheckpoint = readToolOutputCheckpoint(
    row,
    node.kind === 'tool-task',
  )
  const jobThreadId =
    next?.kind === 'agent'
      ? 'threadId' in next
        ? next.threadId
        : row.thread_id
      : null
  if (
    workflowId !== row.workflow_id ||
    jobThreadId !== row.next_job_thread_id ||
    revision !== row.revision ||
    node.nodeId !== row.node_id ||
    (next?.nodeId ?? null) !== row.next_node_id ||
    (next?.kind ?? null) !== row.next_kind ||
    node.kind !== row.kind ||
    (node.kind === 'agent') !== (row.job_id !== null) ||
    (conditionResult !== null && (!conditional || !inputCheckpoint)) ||
    (conditional &&
      row.next_turn_id !== null &&
      conditionResult !== 'matched') ||
    (toolNode &&
      (toolThreadId !==
        (next?.kind === 'tool-task' ? next.threadId : row.thread_id) ||
        toolTurnRequestId !==
          workflowToolTurnRequestId(row.run_id, toolNode.nodeId)))
  )
    throw new Error('Workflow 定义与原运行索引不一致')
  return {
    profileId: row.profile_id,
    request,
    cancelRequested: row.cancel_requested === 1n,
    ...(toolNode &&
      toolThreadId !== null &&
      toolTurnRequestId !== null && {
        tool: {
          nodeId: toolNode.nodeId,
          threadId: toolThreadId,
          turnRequestId: toolTurnRequestId,
          turnId:
            next?.kind === 'tool-task' ? row.next_turn_id : row.tool_turn_id,
          failureCode:
            next?.kind === 'tool-task'
              ? row.next_failure_code
              : row.tool_failure_code,
          inputCheckpoint,
          conditionResult,
        },
      }),
    receipt: {
      workflowRunId: row.run_id,
      threadId: row.thread_id,
      workflowId,
      revision,
      nodeId: node.nodeId,
      jobId: row.job_id,
      createdAt: EventTimestampSchema.parse(row.created_at),
    },
    ...(jobThreadId !== null && {
      next: {
        threadId: jobThreadId,
        jobId: row.next_job_id,
        failureCode: row.next_failure_code,
        inputCheckpoint,
        toolOutputCheckpoint,
      },
    }),
  }
}

export function readSqliteWorkflow(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  input: WorkflowRunTarget,
) {
  const { threadId, workflowRunId } = WorkflowRunTargetSchema.parse(input)
  const scoped = scope.whereThread(threadId, 'run')
  const row = db
    .query<WorkflowRow, string[]>(`
    ${selectWorkflow} WHERE ${scoped.sql} AND run.subject_id = ? AND run.run_id = ?
  `)
    .get(...scoped.bindings, scope.scope.principal.subjectId, workflowRunId)
  return row && capture(row)
}

function completedAgentInput(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  record: PersistedWorkflow,
) {
  const { threadId, jobId } = record.receipt
  if (jobId === null) return null
  const { profileId, subjectId } = scope.scope.principal
  const first = db
    .query<{ seq: bigint; turn_id: string | null }, string[]>(`
    SELECT seq, turn_id FROM harness_jobs
     WHERE profile_id = ? AND subject_id = ? AND thread_id = ? AND job_id = ?
       AND status = 'completed'
  `)
    .get(profileId, subjectId, threadId, jobId)
  if (!first) return null
  const thread = readSqliteThreadSnapshot(db, scope, threadId)
  if (!thread || thread.thread.archived)
    return { status: 'blocked', code: 'STALE_RESOURCE' } as const
  const turnId = first.turn_id
  if (
    !turnId ||
    readSqliteTurn(db, scope, threadId, turnId)?.status !== 'completed'
  )
    throw new Error('Workflow 缺少第一节点已完成的 Turn')
  if (
    hasUnknownTurnToolEffect(db, scope, threadId, turnId) &&
    (record.tool ||
      db
        .query(`
      SELECT 1 FROM harness_jobs
      WHERE profile_id = ? AND thread_id = ? AND subject_id = ? AND workflow_run_id = ?
    `)
        .get(profileId, threadId, subjectId, record.receipt.workflowRunId))
  )
    return { status: 'blocked', code: 'WORKFLOW_INPUT_INDETERMINATE' } as const
  const message = readLastAssistantMessage(db, scope, threadId, turnId)
  if (!message?.text.trim())
    return { status: 'blocked', code: 'WORKFLOW_INPUT_MISSING' } as const
  return {
    status: 'ready',
    text: message.text,
    checkpoint: {
      jobSeq: Number(first.seq),
      turnId,
      itemId: message.itemId,
      itemSeq: message.itemSeq,
    },
  } as const
}

function completedToolInput(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  record: PersistedWorkflow,
) {
  const [node] = workflowNodes(record.request.definition)
  const { threadId } = record.receipt
  const turnId = record.tool?.turnId
  if (node.kind !== 'tool-task' || !turnId) return null
  const thread = readSqliteThreadSnapshot(db, scope, threadId)
  if (!thread || thread.thread.archived)
    return { status: 'blocked', code: 'STALE_RESOURCE' } as const
  const turn = readSqliteTurn(db, scope, threadId, turnId)
  if (turn?.status !== 'completed') return null
  if (
    turn.driver !== 'tool-task' ||
    turn.clientRequestId !== record.tool?.turnRequestId
  )
    throw new Error('Workflow 缺少首工具节点的原 Turn')
  const invocations = readSqliteTaskInvocations(db, scope, threadId, turnId)
  const original = invocations[0]
  if (!original)
    return { status: 'blocked', code: 'WORKFLOW_INPUT_MISSING' } as const
  const { snapshot, claimed } = original
  if (
    invocations.length !== 1 ||
    !claimed ||
    snapshot.status !== 'succeeded' ||
    snapshot.dispatch !== 'dispatched' ||
    snapshot.origin.source !== 'tool-task' ||
    !isDeepStrictEqual(snapshot.tool, node.tool)
  )
    return { status: 'blocked', code: 'WORKFLOW_INPUT_INDETERMINATE' } as const
  const content = snapshot.output?.modelContent
  if (
    !Array.isArray(content) ||
    !content.every(
      (part) => part?.type === 'text' && typeof part.text === 'string',
    ) ||
    !content.some((part) => part.text.trim())
  )
    return { status: 'blocked', code: 'WORKFLOW_INPUT_MISSING' } as const
  return {
    status: 'ready',
    modelContent: content.map(({ text }) => ({ type: 'text' as const, text })),
    checkpoint: {
      turnId,
      invocationId: snapshot.invocationId,
      invocationRevision: snapshot.revision,
    },
  } as const
}

function canAccessThread(scope: SqliteAccessScope, threadId: string) {
  const { threadAccess } = scope
  return (
    threadAccess.type === 'profile' ||
    (threadAccess.type === 'threads' &&
      threadAccess.threadIds.includes(threadId))
  )
}

function prepareTool(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  target: WorkflowRunTarget,
): WorkflowToolPreparation | null {
  if (!canAccessThread(scope, target.threadId))
    return { status: 'blocked', code: 'PERMISSION_DENIED' }
  const record = readSqliteWorkflow(db, scope, target)
  if (
    !record?.tool ||
    record.cancelRequested ||
    record.tool.failureCode !== null ||
    record.tool.turnId !== null ||
    record.tool.conditionResult !== null
  )
    return null
  const [first, next] = workflowNodes(record.request.definition)
  const principal = scope.scope.principal
  if (first.kind === 'tool-task')
    return {
      status: 'ready',
      task: workflowToolTask(target, first, principal),
      checkpoint: null,
      conditionResult: null,
    }
  if (next?.kind !== 'tool-task') throw new Error('Workflow 缺少原工具定义')
  if (!canAccessThread(scope, next.threadId))
    return { status: 'blocked', code: 'PERMISSION_DENIED' }
  const source = completedAgentInput(db, scope, record)
  if (source?.status !== 'ready') return source
  if (next.when && source.text !== next.when.value)
    return { status: 'skipped', checkpoint: source.checkpoint }
  const toolThread = readSqliteThreadSnapshot(db, scope, next.threadId)
  if (
    !toolThread ||
    toolThread.thread.archived ||
    toolThread.thread.origin.type !== 'root' ||
    toolThread.thread.driver !== 'tool-task'
  )
    return { status: 'blocked', code: 'STALE_RESOURCE' }
  return {
    status: 'ready',
    task: workflowToolTask(
      target,
      { ...next, arguments: { ...next.arguments, assistantText: source.text } },
      principal,
      next.threadId,
    ),
    checkpoint: source.checkpoint,
    conditionResult: next.when ? 'matched' : null,
  }
}

function checkpointFields(checkpoint: WorkflowInputCheckpoint | null) {
  return [
    checkpoint?.jobSeq ?? null,
    checkpoint?.turnId ?? null,
    checkpoint?.itemId ?? null,
    checkpoint?.itemSeq ?? null,
  ] as const
}

/** 目录查询在 LIMIT 前同时校验主根与混合节点归属，排除受其他业务管理的普通流程。 */
function workflowDirectory(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
  cursor: BackgroundCursor,
  maximum: number,
) {
  const root = scope.whereThreads('run'),
    member = scope.whereThreads('owner')
  const { subjectId } = scope.scope.principal
  type Row = WorkflowRow & { ordinal: bigint }
  const sql = `${selectWorkflow}
 WHERE ${root.sql} AND run.subject_id = ?
 AND NOT EXISTS (
  SELECT 1 FROM harness_workflow_nodes n
  LEFT JOIN harness_threads owner ON owner.profile_id=n.profile_id
   AND owner.thread_id=coalesce(n.job_thread_id,n.tool_thread_id)
  WHERE n.profile_id=run.profile_id AND n.run_id=run.run_id AND
  (owner.thread_id IS NULL OR NOT ${member.sql} OR owner.origin_kind!='root'
   OR n.subject_id!=run.subject_id OR n.thread_id!=run.thread_id
   OR json_extract(owner.thread_json,'$.agentDefinitionId') IS NOT (CASE n.kind WHEN 'agent' THEN ? ELSE ? END)
   OR json_extract(owner.thread_json,'$.driver') IS NOT (CASE n.kind WHEN 'agent' THEN 'native-loop' ELSE 'tool-task' END))
 )`
  const bindings = [
    ...root.bindings,
    subjectId,
    ...member.bindings,
    BACKGROUND_AGENT,
    WORKFLOW_TOOL_AGENT,
  ]
  function entry(row: Row) {
    const parents = db
      .query<{ job_id: string }, string[]>(`SELECT job_id FROM harness_jobs
   WHERE profile_id=? AND subject_id=? AND thread_id=? AND workflow_run_id=? AND kind='workflow' LIMIT 2`)
      .all(row.profile_id, subjectId, row.thread_id, row.run_id)
    if (parents.length > 1) throw Error('工作流父任务归属不唯一')
    return { record: capture(row), parentJobId: parents[0]?.job_id ?? null }
  }
  return {
    listRoots: (params) =>
      context.run(() => {
        const range = cursor(scope, 'workflow', BACKGROUND_AGENT, params.cursor)
        const size = Math.min(params.limit ?? 6, maximum)
        if (!Number.isSafeInteger(size) || size <= 0) throw Error('无效分页')
        const before = range.before
        const rows = db
          .query<Row, (string | number)[]>(
            `${sql} ${before === null ? '' : 'AND run.rowid < ?'} ORDER BY run.rowid DESC LIMIT ?`,
          )
          .all(...bindings, ...(before === null ? [] : [before]), size + 1)
        const items = rows.slice(0, size)
        const last = items.at(-1)
        return {
          items: items.map(entry),
          nextCursor:
            last && rows.length > size ? range.next(last.ordinal) : null,
        }
      }),
    readRoot: (target) =>
      context.run(() => {
        const row = db
          .query<Row, string[]>(`${sql} AND run.thread_id=? AND run.run_id=?`)
          .get(
            ...bindings,
            sqliteIdentity(target.threadId),
            sqliteIdentity(target.workflowRunId),
          )
        return row && entry(row)
      }),
    verifyCheckpoints: (target) =>
      context.run(() => {
        const record = readSqliteWorkflow(db, scope, target)
        if (!record) return false
        const input =
          record.next?.inputCheckpoint ?? record.tool?.inputCheckpoint
        if (input) {
          const actual = completedAgentInput(db, scope, record)
          if (
            actual?.status !== 'ready' ||
            !isDeepStrictEqual(input, actual.checkpoint)
          )
            return false
          const [, tail] = workflowNodes(record.request.definition)
          if (
            tail?.kind === 'tool-task' &&
            tail.when &&
            record.tool?.conditionResult !==
              (tail.when.value === actual.text ? 'matched' : 'not_matched')
          )
            return false
        }
        const output = record.next?.toolOutputCheckpoint
        if (output) {
          const actual = completedToolInput(db, scope, record)
          if (
            actual?.status !== 'ready' ||
            !isDeepStrictEqual(output, actual.checkpoint)
          )
            return false
        }
        return true
      }),
  } satisfies Pick<
    WorkflowReader,
    'listRoots' | 'readRoot' | 'verifyCheckpoints'
  >
}
export function createSqliteWorkflowReader(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
  cursor: BackgroundCursor,
  maximum: number,
): WorkflowReader {
  const { subjectId } = scope.scope.principal
  return {
    ...workflowDirectory(db, scope, context, cursor, maximum),
    read: (input) => context.run(() => readSqliteWorkflow(db, scope, input)),
    prepareTool: (input) => context.run(() => prepareTool(db, scope, input)),
    find: (requestId) =>
      context.run(() => {
        const scoped = scope.whereThreads('run')
        const row = db
          .query<WorkflowRow, string[]>(`
        ${selectWorkflow} WHERE ${scoped.sql} AND run.subject_id = ? AND run.request_id = ?
      `)
          .get(...scoped.bindings, subjectId, sqliteIdentity(requestId))
        return row && capture(row)
      }),
  }
}

export function createSqliteWorkflowWriter(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
  now: () => string,
  stagedJobRequest: (jobId: string) => AgentJobRequest | undefined,
  appendedEvents: () => Parameters<typeof requireSqliteAdmissionInputFact>[1],
  recordNewWorkflow: (workflowRunId: string, request: WorkflowRequest) => void,
  syncWorkflowJob: (target: WorkflowRunTarget) => void,
  touched: (target: WorkflowRunTarget) => void,
): WorkflowWriter {
  const { profileId, subjectId } = scope.scope.principal

  function pending(target: WorkflowRunTarget) {
    scope.assertThreadWrite(profileId, target.threadId)
    const record = readSqliteWorkflow(db, scope, target)
    return record?.next?.jobId === null &&
      record.next.failureCode === null &&
      !record.cancelRequested
      ? record
      : null
  }

  function prepareContinuation(
    target: WorkflowRunTarget,
  ): WorkflowContinuation | null {
    if (!canAccessThread(scope, target.threadId))
      return { status: 'blocked', code: 'PERMISSION_DENIED' }
    const record = pending(target)
    if (!record?.next) return null
    const [, next] = workflowNodes(record.request.definition)
    if (next?.kind !== 'agent')
      throw new Error('Workflow 缺少持久后续节点的定义')
    if ('threadId' in next) {
      if (!canAccessThread(scope, next.threadId))
        return { status: 'blocked', code: 'PERMISSION_DENIED' }
      const thread = readSqliteThreadSnapshot(db, scope, next.threadId)
      if (
        !thread ||
        thread.thread.archived ||
        thread.thread.origin.type !== 'root' ||
        thread.thread.driver !== 'native-loop'
      )
        return { status: 'blocked', code: 'STALE_RESOURCE' }
      const source = completedToolInput(db, scope, record)
      if (source?.status !== 'ready') return source
      return {
        status: 'ready',
        request: workflowAgentJobRequest(
          target,
          next,
          {
            sourceNodeId: record.receipt.nodeId,
            toolModelContent: source.modelContent,
          },
          next.threadId,
        ),
        checkpoint: source.checkpoint,
      }
    }
    const source = completedAgentInput(db, scope, record)
    if (source?.status !== 'ready') return source
    return {
      status: 'ready',
      request: workflowAgentJobRequest(target, next, {
        sourceNodeId: record.receipt.nodeId,
        assistantText: source.text,
      }),
      checkpoint: source.checkpoint,
    }
  }

  function requireStagedJob(jobId: string, request: AgentJobRequest) {
    if (!isDeepStrictEqual(stagedJobRequest(sqliteIdentity(jobId)), request))
      throw new Error('Workflow 节点必须关联同事务创建且输入一致的 Job')
  }

  function firstNodeKeys(
    target: WorkflowRunTarget,
    node: ReturnType<typeof workflowNodes>[0],
    jobId: string | null,
  ) {
    const { workflowRunId } = target
    if (node.kind === 'tool-task') {
      if (jobId !== null) throw new Error('Workflow 工具节点需要原 Core Turn')
      return {
        jobRequestId: null,
        turnRequestId: workflowToolTurnRequestId(workflowRunId, node.nodeId),
      }
    }
    if (jobId === null) throw new Error('Workflow Agent 节点需要 Job')
    requireStagedJob(jobId, workflowAgentJobRequest(target, node))
    return {
      jobRequestId: workflowNodeJobRequestId(workflowRunId, node.nodeId),
      turnRequestId: null,
    }
  }

  function insertNodes(
    target: WorkflowRunTarget,
    [node, next]: ReturnType<typeof workflowNodes>,
    originalJobId: string | null,
  ) {
    const { workflowRunId: runId, threadId } = target
    const { nodeId } = node
    const { jobRequestId, turnRequestId } = firstNodeKeys(
      target,
      node,
      originalJobId,
    )
    const insertNode = db.query(`
    INSERT INTO harness_workflow_nodes
      (profile_id, subject_id, thread_id, run_id, node_id, position, job_id, job_request_id,
       kind, job_thread_id, tool_thread_id, turn_request_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
    insertNode.run(
      profileId,
      subjectId,
      threadId,
      runId,
      nodeId,
      0,
      originalJobId,
      jobRequestId,
      node.kind,
      node.kind === 'agent' ? threadId : null,
      node.kind === 'tool-task' ? threadId : null,
      turnRequestId,
    )
    if (next) {
      const nextThreadId = 'threadId' in next ? next.threadId : threadId
      scope.assertThreadWrite(profileId, nextThreadId)
      insertNode.run(
        profileId,
        subjectId,
        threadId,
        runId,
        next.nodeId,
        1,
        null,
        next.kind === 'agent'
          ? workflowNodeJobRequestId(runId, next.nodeId)
          : null,
        next.kind,
        next.kind === 'agent' ? nextThreadId : null,
        next.kind === 'tool-task' ? nextThreadId : null,
        next.kind === 'tool-task'
          ? workflowToolTurnRequestId(runId, next.nodeId)
          : null,
      )
    }
  }

  return {
    insert: ({ request: input, workflowRunId, jobId }) =>
      context.run(() => {
        const request = WorkflowSubmitSchema.parse(input)
        const { threadId, requestId, definition } = request
        scope.assertThreadWrite(profileId, threadId)
        const { workflowId, revision } = definition
        const nodes = workflowNodes(definition)
        const { nodeId } = nodes[0]
        const runId = sqliteIdentity(workflowRunId)
        const originalJobId = jobId === null ? null : sqliteIdentity(jobId)
        const definitionKey = [
          profileId,
          subjectId,
          workflowId,
          revision,
        ] as const
        db.query(`
        INSERT INTO harness_workflow_definitions (profile_id, subject_id, workflow_id, revision, definition_json)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (profile_id, subject_id, workflow_id, revision) DO NOTHING
      `).run(...definitionKey, JSON.stringify(definition))
        const original = db
          .query<
            { definition_json: string },
            [string, string, string, string]
          >(`
        SELECT definition_json FROM harness_workflow_definitions
        WHERE profile_id = ? AND subject_id = ? AND workflow_id = ? AND revision = ?
      `)
          .get(...definitionKey)
        if (
          !original ||
          !isDeepStrictEqual(
            WorkflowDefinitionSchema.parse(
              JSON.parse(original.definition_json),
            ),
            definition,
          )
        )
          return 'conflict'

        const createdAt = EventTimestampSchema.parse(now())
        const accepted = db
          .query(`
        INSERT INTO harness_workflow_runs
          (profile_id, subject_id, thread_id, run_id, request_id, workflow_id, revision, node_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (profile_id, request_id) DO NOTHING
      `)
          .run(
            profileId,
            subjectId,
            threadId,
            runId,
            requestId,
            workflowId,
            revision,
            nodeId,
            createdAt,
          )
        if (accepted.changes !== 1) return 'conflict'
        insertNodes({ workflowRunId: runId, threadId }, nodes, originalJobId)
        const record = readSqliteWorkflow(db, scope, {
          workflowRunId: runId,
          threadId,
        })
        if (!record) throw new Error('Workflow 接纳记录缺失')
        recordNewWorkflow(runId, record.request)
        touched({ threadId, workflowRunId: runId })
        return record
      }),
    attachToolTurn: (target, admission) =>
      context.run(() => {
        scope.assertThreadWrite(profileId, target.threadId)
        const prepared = prepareTool(db, scope, target)
        const { request, receipt, configuration, context: admitted } = admission
        scope.assertThreadWrite(profileId, request.threadId)
        if (
          prepared?.status !== 'ready' ||
          request.clientRequestId !== prepared.task.clientRequestId ||
          request.threadId !== prepared.task.threadId ||
          configuration.driver.kind !== 'tool-task' ||
          admitted.principal.profileId !== profileId ||
          admitted.principal.subjectId !== subjectId ||
          !isDeepStrictEqual(
            readSqliteAdmission(
              db,
              scope,
              request.threadId,
              request.clientRequestId,
            ),
            admission,
          )
        )
          throw new Error('Workflow 工具节点与原接纳不一致')
        requireSqliteAdmissionInputFact(admission, appendedEvents())
        const result = db
          .query(`
          UPDATE harness_workflow_nodes SET turn_id = ?, source_job_seq = ?,
            source_turn_id = ?, source_item_id = ?, source_item_seq = ?, condition_result = ?
          WHERE profile_id = ? AND subject_id = ? AND thread_id = ? AND run_id = ?
            AND kind = 'tool-task' AND tool_thread_id = ? AND turn_request_id = ? AND turn_id IS NULL
            AND condition_result IS NULL
        `)
          .run(
            receipt.turnId,
            ...checkpointFields(prepared.checkpoint),
            prepared.conditionResult,
            profileId,
            subjectId,
            target.threadId,
            target.workflowRunId,
            request.threadId,
            request.clientRequestId,
          )
        if (result.changes !== 1) throw new Error('Workflow 工具节点关联未提交')
        touched(target)
      }),
    skipToolNode: (target, observedCheckpoint) =>
      context.run(() => {
        scope.assertThreadWrite(profileId, target.threadId)
        const prepared = prepareTool(db, scope, target)
        if (
          prepared?.status !== 'skipped' ||
          !isDeepStrictEqual(prepared.checkpoint, observedCheckpoint)
        )
          return false
        const changed =
          db
            .query(`
          UPDATE harness_workflow_nodes SET condition_result = 'not_matched',
            source_job_seq = ?, source_turn_id = ?, source_item_id = ?, source_item_seq = ?
          WHERE profile_id = ? AND subject_id = ? AND thread_id = ? AND run_id = ?
            AND kind = 'tool-task' AND position = 1 AND turn_id IS NULL
            AND failure_code IS NULL AND condition_result IS NULL
        `)
            .run(
              ...checkpointFields(prepared.checkpoint),
              profileId,
              subjectId,
              target.threadId,
              target.workflowRunId,
            ).changes === 1
        if (changed) touched(target)
        return changed
      }),
    failToolNode: (target, code) =>
      context.run(() => {
        scope.assertThreadWrite(profileId, target.threadId)
        const record = readSqliteWorkflow(db, scope, target)
        if (
          !record?.tool ||
          record.cancelRequested ||
          record.tool.turnId ||
          record.tool.failureCode ||
          record.tool.conditionResult !== null
        )
          return false
        const changed =
          db
            .query(`
          UPDATE harness_workflow_nodes SET failure_code = ?
          WHERE profile_id = ? AND subject_id = ? AND thread_id = ? AND run_id = ?
            AND kind = 'tool-task' AND turn_id IS NULL AND failure_code IS NULL AND condition_result IS NULL
        `)
            .run(
              sqliteIdentity(code),
              profileId,
              subjectId,
              target.threadId,
              target.workflowRunId,
            ).changes === 1
        if (changed) touched(target)
        return changed
      }),
    prepareContinuation: (target) =>
      context.run(() => prepareContinuation(target)),
    attachContinuation: (target, jobId) =>
      context.run(() => {
        const step = prepareContinuation(target)
        if (step?.status !== 'ready')
          throw new Error('Workflow 后续节点尚未达到接纳条件')
        requireStagedJob(jobId, step.request)
        const checkpoint = step.checkpoint
        const agent = 'jobSeq' in checkpoint ? checkpoint : null
        const tool = 'invocationId' in checkpoint ? checkpoint : null
        const result = db
          .query(`
        UPDATE harness_workflow_nodes SET job_id = ?, source_job_seq = ?, source_turn_id = ?,
          source_item_id = ?, source_item_seq = ?, source_invocation_id = ?, source_invocation_revision = ?
        WHERE profile_id = ? AND subject_id = ? AND thread_id = ? AND run_id = ?
          AND position = 1 AND job_thread_id = ? AND job_request_id = ? AND job_id IS NULL
      `)
          .run(
            jobId,
            agent?.jobSeq ?? null,
            checkpoint.turnId,
            agent?.itemId ?? null,
            agent?.itemSeq ?? null,
            tool?.invocationId ?? null,
            tool?.invocationRevision ?? null,
            profileId,
            subjectId,
            target.threadId,
            target.workflowRunId,
            step.request.threadId,
            step.request.jobRequestId,
          )
        if (result.changes !== 1) throw new Error('Workflow 后续节点关联未提交')
        touched(target)
      }),
    failContinuation: (target, code) =>
      context.run(() => {
        if (!pending(target)) return false
        const changed =
          db
            .query(`
        UPDATE harness_workflow_nodes SET failure_code = ?
        WHERE profile_id = ? AND subject_id = ? AND thread_id = ? AND run_id = ? AND position = 1
      `)
            .run(
              sqliteIdentity(code),
              profileId,
              subjectId,
              target.threadId,
              target.workflowRunId,
            ).changes === 1
        if (changed) {
          syncWorkflowJob(target)
          touched(target)
        }
        return changed
      }),
    cancelPending: (target) =>
      context.run(() => {
        scope.assertThreadWrite(profileId, target.threadId)
        const record = readSqliteWorkflow(db, scope, target)
        if (
          record?.cancelRequested ||
          record?.tool?.conditionResult === 'not_matched'
        )
          return
        if (!record?.tool && !pending(target)) return
        db.query(`
        UPDATE harness_workflow_runs SET cancel_requested = 1
        WHERE profile_id = ? AND subject_id = ? AND thread_id = ? AND run_id = ?
      `).run(profileId, subjectId, target.threadId, target.workflowRunId)
        touched(target)
        if (record?.next) syncWorkflowJob(target)
      }),
  }
}
