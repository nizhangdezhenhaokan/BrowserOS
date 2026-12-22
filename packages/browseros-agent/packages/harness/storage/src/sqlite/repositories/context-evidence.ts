/** 签名投影只查接纳身份、来源统计、用量与公开压缩条目。没有任何私有请求、摘要或输出列。 */
import type { PersistenceReadView } from '@browseros/harness-core-api/ports/persistence'
import {
  type ContextAttempt,
  ContextEvidenceSchema,
  type InspectionTarget,
  inspectionResults,
  type PublicCompaction,
} from '@browseros/harness-protocol/app/inspection'
import { ThreadItemSchema } from '@browseros/harness-protocol/app/item'
import type { SqliteAccessScope } from '../access-scope'
import type { LeasedDatabase } from '../connection-lease'
import { readSqliteEventHead } from '../event-store'
import type { SqliteTransactionContext } from '../transaction-context'
import { rootAdmissionProof } from './thread-repository'

type Target = InspectionTarget & { throughSeq: number }
type Projection = NonNullable<PersistenceReadView['inspection']>
type Args = (string | number | null)[]
type AttemptRow = {
  turn_id: string
  accepted_seq: bigint
  model_request_id: string
  attempt: bigint
  recorded_at: bigint
  context_evidence_json: string | null
  input_upper_bound_tokens: bigint | null
  used_input: bigint | null
  used_output: bigint | null
  has_usage: bigint
}
function nullable(value: bigint | null) {
  return value === null ? null : Number(value)
}

/** Thread 级别必须验证前缀内的每个接纳。执行级别不能借用同一线程另一请求的权限。 */
function owns(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  { threadId, throughSeq, execution }: Target,
) {
  const filter = scope.whereThread(threadId, 't')
  if (
    !Number.isSafeInteger(throughSeq) ||
    throughSeq < 1 ||
    throughSeq > readSqliteEventHead(db, scope.whereThread(threadId))
  )
    return false
  const result = db
    .query<{ total: bigint; matched: bigint }, Args>(
      `SELECT count(*) AS total,count(CASE WHEN
        json_extract(a.admission_json,'$.configuration.agent.agentDefinitionId')=json_extract(t.thread_json,'$.agentDefinitionId')
        ${rootAdmissionProof} THEN 1 END) AS matched
      FROM harness_threads t JOIN harness_turns r USING(profile_id,thread_id)
      LEFT JOIN harness_admissions a ON a.profile_id=r.profile_id AND a.thread_id=r.thread_id AND a.client_request_id=r.client_request_id
      WHERE ${filter.sql} AND t.origin_kind='root' AND r.accepted_seq<=? AND (? IS NULL OR (r.turn_id=? AND r.accepted_seq=?))`,
    )
    .get(
      scope.scope.principal.subjectId,
      ...filter.bindings,
      throughSeq,
      execution?.turnId ?? null,
      execution?.turnId ?? null,
      execution?.acceptedSeq ?? null,
    )
  return !!result && result.total > 0n && result.total === result.matched
}

function latest(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  target: Target,
  head: number,
): ContextAttempt | null {
  const filter = scope.whereThread(target.threadId, 'm')
  // 旧尝试没有组装水位，不能把它关联到更早的固定前缀。
  const row = db
    .query<
      AttemptRow,
      Args
    >(`SELECT m.turn_id,t.accepted_seq,m.model_request_id,m.attempt,m.recorded_at,
    m.context_evidence_json,m.input_upper_bound_tokens,
    json_type(m.settlement_json,'$.result.usage') IS 'object' AS has_usage,
    json_extract(m.settlement_json,'$.result.usage.inputTokens') AS used_input,
    json_extract(m.settlement_json,'$.result.usage.outputTokens') AS used_output
    FROM harness_model_attempts m JOIN harness_turns t USING(profile_id,thread_id,turn_id)
    JOIN harness_admissions a USING(profile_id,thread_id,client_request_id)
    WHERE ${filter.sql} AND m.subject_id=? AND (? IS NULL OR m.turn_id=?) AND t.accepted_seq<=?
      AND json_extract(a.admission_json,'$.context.execution.agentInstanceId')=m.agent_instance_id
      AND ((m.context_evidence_json IS NULL AND ?=?) OR json_extract(m.context_evidence_json,'$.throughSeq')<=?)
    ORDER BY t.accepted_seq DESC, m.rowid DESC LIMIT 1`)
    .get(
      ...filter.bindings,
      scope.scope.principal.subjectId,
      target.execution?.turnId ?? null,
      target.execution?.turnId ?? null,
      target.throughSeq,
      target.throughSeq,
      head,
      target.throughSeq,
    )
  if (!row) return null
  const evidence =
    row.context_evidence_json === null
      ? null
      : ContextEvidenceSchema.parse(JSON.parse(row.context_evidence_json))
  if (evidence && evidence.throughSeq < Number(row.accepted_seq))
    throw Error('上下文早于原接纳')
  return {
    turnId: row.turn_id,
    acceptedSeq: Number(row.accepted_seq),
    modelRequestId: row.model_request_id,
    attempt: Number(row.attempt),
    recordedAt: Number(row.recorded_at),
    evidence,
    upperBoundTokens: nullable(row.input_upper_bound_tokens),
    usage:
      row.has_usage === 1n
        ? {
            inputTokens: nullable(row.used_input),
            outputTokens: nullable(row.used_output),
          }
        : null,
  }
}

function compactions(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  target: Target,
  showSummary: boolean,
) {
  const filter = scope.whereThread(target.threadId)
  const rows = db
    .query<
      { item_json: string; created_seq: bigint; item_id: string },
      Args
    >(`SELECT item_json,created_seq,item_id FROM harness_items
    WHERE ${filter.sql} AND last_seq<=? AND (? IS NULL OR turn_id=?)
    AND json_extract(item_json,'$.payload.type')='context_compaction'
    ORDER BY created_seq DESC LIMIT 5`)
    .all(
      ...filter.bindings,
      target.throughSeq,
      target.execution?.turnId ?? null,
      target.execution?.turnId ?? null,
    )
  // 控制整个回复的编码预算，绝不截断 UTF-8 或暴露范围以外的摘要。
  let budget = showSummary ? 1800 : 0
  const items = rows
    .slice(0, 4)
    .map(({ item_json, item_id, created_seq }): PublicCompaction => {
      const item = ThreadItemSchema.parse(JSON.parse(item_json))
      if (
        item.threadId !== target.threadId ||
        item.profileId !== scope.scope.principal.profileId ||
        (target.execution && target.execution.turnId !== item.turnId) ||
        item.itemId !== item_id ||
        item.createdSeq !== Number(created_seq) ||
        item.lastSeq > target.throughSeq ||
        item.payload.type !== 'context_compaction'
      )
        throw Error('公开压缩记录不一致')
      const { fromSeq, throughSeq, projectorVersion, summary } = item.payload
      const bytes = Buffer.byteLength(JSON.stringify(summary))
      const visible = bytes <= budget && summary.length <= 1024
      if (visible) budget -= bytes
      return {
        itemId: item.itemId,
        seq: item.createdSeq,
        fromSeq,
        throughSeq,
        projectorVersion,
        summary: visible ? summary : null,
      }
    })
  const points = target.execution
    ? []
    : db
        .query<
          { source_through_seq: bigint; source_projector_version: bigint },
          Args
        >(
          `SELECT source_through_seq,source_projector_version FROM harness_context_compactions
     WHERE ${filter.sql} AND subject_id=? AND source_through_seq<=? ORDER BY ordinal DESC LIMIT 5`,
        )
        .all(
          ...filter.bindings,
          scope.scope.principal.subjectId,
          target.throughSeq,
        )
  return {
    compactions: items,
    checkpoints: points.slice(0, 4).map((row) => ({
      sourceThroughSeq: Number(row.source_through_seq),
      projectorVersion: Number(row.source_projector_version),
    })),
    hasEarlier: rows.length > 4 || points.length > 4,
  }
}

/** 路径定位只用于随后通过原 Job、Workflow 和节点检查点复核；不作为授权。 */
function background(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  threadId: string,
  turnId: string,
) {
  const { profileId, subjectId } = scope.scope.principal
  if (scope.threadAccess.type !== 'profile') return null
  const rows = db
    .query<
      { thread_id: string; run_id: string },
      string[]
    >(`SELECT n.thread_id,n.run_id FROM harness_workflow_nodes n
    LEFT JOIN harness_jobs j ON j.profile_id=n.profile_id AND j.subject_id=n.subject_id AND j.job_id=n.job_id AND j.thread_id=n.job_thread_id
    WHERE n.profile_id=? AND n.subject_id=? AND ((n.tool_thread_id=? AND n.turn_id=?) OR (j.thread_id=? AND j.turn_id=?)) LIMIT 2`)
    .all(profileId, subjectId, threadId, turnId, threadId, turnId)
  if (rows.length > 1) return null
  const run = rows[0]
  if (run) return { threadId: run.thread_id, workflowRunId: run.run_id }
  const job = db
    .query<{ job_id: string }, string[]>(
      'SELECT job_id FROM harness_jobs WHERE profile_id=? AND subject_id=? AND thread_id=? AND turn_id=? LIMIT 2',
    )
    .all(profileId, subjectId, threadId, turnId)
  return job.length === 1 && job[0] ? { threadId, jobId: job[0].job_id } : null
}

export function createContextProjection(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
): Projection {
  return Object.freeze<Projection>({
    background: (threadId, turnId) =>
      context.run(() => background(db, scope, threadId, turnId)),
    currentHost: (target) =>
      context.run(() => {
        const filter = scope.whereThread(target.threadId, 't')
        return (
          db
            .query<
              { live: bigint },
              Args
            >(`SELECT json_extract(a.admission_json,'$.context.hostEpoch')=? AS live
        FROM harness_turns t JOIN harness_admissions a USING(profile_id,thread_id,client_request_id)
        WHERE ${filter.sql} AND t.accepted_seq<=? AND (? IS NULL OR t.turn_id=?)
        ORDER BY t.accepted_seq DESC LIMIT 1`)
            .get(
              scope.scope.hostEpoch,
              ...filter.bindings,
              target.throughSeq,
              target.execution?.turnId ?? null,
              target.execution?.turnId ?? null,
            )?.live === 1n
        )
      }),
    owns: (target) => context.run(() => owns(db, scope, target)),
    context: (target, latestThroughSeq, publicSummary) =>
      context.run(() => {
        if (
          !owns(db, scope, target) ||
          latestThroughSeq !==
            readSqliteEventHead(db, scope.whereThread(target.threadId))
        )
          throw Error('原始上下文身份不匹配')
        return inspectionResults['context/read'].parse({
          ...target,
          latestThroughSeq,
          latestAttempt: latest(db, scope, target, latestThroughSeq),
          ...compactions(db, scope, target, publicSummary),
        })
      }),
  })
}
