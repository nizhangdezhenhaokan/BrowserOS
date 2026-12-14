import { isDeepStrictEqual } from 'node:util'
import type {
  PersistedToolApproval,
  PersistenceReadView,
  PersistenceTransaction,
} from '@browseros/harness-core-api/ports/persistence'
import type { ToolDispatchAuthorization } from '@browseros/harness-core-api/ports/tool-executor'
import {
  ApprovalRespondResultSchema,
  PendingApprovalSchema,
} from '@browseros/harness-protocol/app/approval'
import { type SqliteAccessScope, sqliteIdentity } from '../access-scope'
import type { LeasedDatabase } from '../connection-lease'
import type { createSqliteEventStore } from '../event-store'
import type { SqliteTransactionContext } from '../transaction-context'

type AppendedEvents = ReturnType<
  typeof createSqliteEventStore
>['appendedEvents']
type ApprovalRow = {
  approval_id: string
  invocation_id: string
  profile_id: string
  thread_id: string
  turn_id: string
  item_id: string
  requested_seq: bigint
  intent_revision: string
  request_json: string
  decision_json: string | null
  closed: PersistedToolApproval['closed']
  consumption_id: string | null
  consumed_at: bigint | null
}

/** 按真实调用归属过滤，历史查询可以读到原 Host 的证据。 */
export function readSqliteToolApproval(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  invocationId: string,
  ownerOnly = false,
): PersistedToolApproval | null {
  const filter = scope.whereThreads('i')
  const { hostEpoch, principal } = scope.scope
  const row = db
    .query<ApprovalRow, string[]>(
      `SELECT a.*, i.profile_id, i.thread_id, i.turn_id
       FROM harness_tool_approvals AS a
       JOIN harness_tool_invocations AS i ON i.invocation_id = a.invocation_id
       WHERE ${filter.sql} AND i.subject_id = ? AND a.invocation_id = ?
         ${ownerOnly ? 'AND i.host_epoch = ?' : ''}`,
    )
    .get(
      ...filter.bindings,
      sqliteIdentity(principal.subjectId),
      sqliteIdentity(invocationId),
      ...(ownerOnly ? [hostEpoch] : []),
    )
  if (row === null) return null
  return decodeApproval(row)
}

/** 点查与当前待决查询沿用原请求、决定和消费校验。 */
function decodeApproval(row: ApprovalRow): PersistedToolApproval {
  const request = PendingApprovalSchema.parse(JSON.parse(row.request_json))
  const decision =
    row.decision_json === null
      ? null
      : ApprovalRespondResultSchema.parse(JSON.parse(row.decision_json))
  if (
    request.approvalId !== row.approval_id ||
    request.invocationId !== row.invocation_id ||
    request.profileId !== row.profile_id ||
    request.threadId !== row.thread_id ||
    request.turnId !== row.turn_id ||
    (decision !== null && !matchesDecision(request, decision))
  )
    throw new Error('SQLite 审批与原调用或决定的绑定不一致')

  let consumption: PersistedToolApproval['consumption'] = null
  if (row.consumption_id !== null) {
    const consumedAt = Number(row.consumed_at)
    if (
      row.consumed_at === null ||
      decision?.decision !== 'approve_once' ||
      consumedAt < decision.decidedAt ||
      consumedAt >= request.expiresAt
    )
      throw new Error('SQLite 审批消费时间或决定无效')
    consumption = {
      consumptionId: row.consumption_id,
      decision: { ...decision, decision: 'approve_once' },
      intentRevision: row.intent_revision,
      consumedAt,
    }
  }
  return {
    request,
    itemId: row.item_id,
    requestedSeq: Number(row.requested_seq),
    intentRevision: row.intent_revision,
    decision,
    closed: row.closed,
    consumption,
  }
}

function readSqlitePendingToolApprovals(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  threadId: string,
  turnId: string,
  toolName: string,
  now: number,
) {
  const filter = scope.whereThread(threadId, 'i')
  const { hostEpoch, principal } = scope.scope
  return db
    .query<ApprovalRow, (string | number)[]>(`
    SELECT a.*, i.profile_id, i.thread_id, i.turn_id
    FROM harness_tool_invocations AS i
    JOIN harness_tool_approvals AS a ON a.invocation_id = i.invocation_id
    WHERE ${filter.sql} AND i.turn_id = ? AND i.subject_id = ?
      AND i.host_epoch = ? AND i.source = 'model' AND i.dispatch_claimed = 0
      AND json_extract(i.snapshot_json, '$.tool.toolName') = ?
      AND json_extract(i.snapshot_json, '$.status') = 'prepared'
      AND a.decision_json IS NULL AND a.closed IS NULL AND a.consumption_id IS NULL
      AND json_extract(a.request_json, '$.expiresAt') > ?
    LIMIT 2`)
    .all(
      ...filter.bindings,
      sqliteIdentity(turnId),
      sqliteIdentity(principal.subjectId),
      hostEpoch,
      toolName,
      now,
    )
    .map(decodeApproval)
}

function matchesDecision(
  request: PersistedToolApproval['request'],
  result: NonNullable<PersistedToolApproval['decision']>,
) {
  return (
    result.approvalId === request.approvalId &&
    result.threadId === request.threadId &&
    result.turnId === request.turnId &&
    result.invocationId === request.invocationId &&
    result.decidedAt >= request.requestedAt &&
    result.decidedAt < request.expiresAt
  )
}

/** 仅由调用仓储的授权更新调用，消费失败时整个授权事务回滚。 */
export function consumeSqliteToolApproval(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  authorization: ToolDispatchAuthorization,
): void {
  const approval = readSqliteToolApproval(
    db,
    scope,
    authorization.invocationId,
    true,
  )
  const {
    approval: proposed,
    authorizedAt,
    intentRevision,
    policyRevision,
  } = authorization
  if (approval === null && proposed === null) return
  if (
    approval === null ||
    proposed === null ||
    approval.closed !== null ||
    approval.consumption !== null ||
    approval.decision?.decision !== 'approve_once' ||
    !isDeepStrictEqual(approval.decision, proposed.decision) ||
    approval.intentRevision !== intentRevision ||
    intentRevision !== proposed.intentRevision ||
    approval.request.policyRevision !== policyRevision ||
    !Number.isSafeInteger(proposed.consumedAt) ||
    proposed.consumedAt < approval.decision.decidedAt ||
    proposed.consumedAt > authorizedAt ||
    authorizedAt >= approval.request.expiresAt
  )
    throw new Error('SQLite 审批授权缺少未消费且有效的原决定')
  const { changes } = db
    .query(
      `UPDATE harness_tool_approvals SET consumption_id = ?, consumed_at = ?
     WHERE approval_id = ? AND consumption_id IS NULL`,
    )
    .run(
      sqliteIdentity(proposed.consumptionId),
      proposed.consumedAt,
      approval.request.approvalId,
    )
  if (changes !== 1) throw new Error('SQLite 审批消费冲突')
}

export function createSqliteApprovalReader(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
): PersistenceReadView['toolApprovals'] {
  return Object.freeze<PersistenceReadView['toolApprovals']>({
    read: (invocationId) =>
      context.run(() => readSqliteToolApproval(db, scope, invocationId)),
    pendingForTurn: (threadId, turnId, toolName, now) =>
      context.run(() =>
        readSqlitePendingToolApprovals(
          db,
          scope,
          threadId,
          turnId,
          toolName,
          now,
        ),
      ),
  })
}

/** 私有请求、决定和撤回与同批公共事实核对，重复写入交给 Core 判定。 */
export function createSqliteApprovalRepository(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
  appendedEvents: AppendedEvents,
): PersistenceTransaction['toolApprovals'] {
  const { principal, hostEpoch } = scope.scope
  return Object.freeze<PersistenceTransaction['toolApprovals']>({
    ...createSqliteApprovalReader(db, scope, context),
    insert: (record) =>
      context.run(() => {
        const request = PendingApprovalSchema.parse(record.request)
        const { itemId, requestedSeq, intentRevision } = record
        scope.assertThreadWrite(request.profileId, request.threadId)
        if (
          record.decision !== null ||
          record.closed !== null ||
          record.consumption !== null ||
          !appendedEvents().some(
            (event) =>
              event.type === 'approval/requested' &&
              event.seq === requestedSeq &&
              event.itemId === itemId &&
              isDeepStrictEqual(event.payload.approval, request),
          )
        )
          throw new Error('SQLite 审批请求缺少同批原事实')

        const filter = scope.whereThread(request.threadId, 'i')
        const { changes } = db
          .query(
            `INSERT INTO harness_tool_approvals
           (approval_id, invocation_id, item_id, requested_seq, intent_revision, request_json)
         SELECT ?, i.invocation_id, ?, ?, ?, ? FROM harness_tool_invocations AS i
         WHERE ${filter.sql} AND i.turn_id = ? AND i.invocation_id = ?
           AND i.subject_id = ? AND i.host_epoch = ?
           AND json_extract(i.snapshot_json, '$.status') = 'prepared'
           AND json_extract(i.snapshot_json, '$.intent.revision') = ?
           AND json_extract(i.snapshot_json, '$.intent.argumentsDigest') = ?
           AND json_extract(i.snapshot_json, '$.tool.toolName') = ?
           AND json_extract(i.snapshot_json, '$.intent.deadlineAt') >= ?`,
          )
          .run(
            sqliteIdentity(request.approvalId),
            sqliteIdentity(itemId),
            requestedSeq,
            sqliteIdentity(intentRevision),
            JSON.stringify(request),
            ...filter.bindings,
            sqliteIdentity(request.turnId),
            sqliteIdentity(request.invocationId),
            sqliteIdentity(principal.subjectId),
            hostEpoch,
            intentRevision,
            request.argumentsDigest,
            request.toolName,
            request.expiresAt,
          )
        if (changes !== 1) throw new Error('SQLite 审批缺少对应的准备 intent')
      }),
    decide: (input) =>
      context.run(() => {
        const decision = ApprovalRespondResultSchema.parse(input)
        const approval = readSqliteToolApproval(
          db,
          scope,
          decision.invocationId,
          true,
        )
        if (
          approval === null ||
          approval.closed !== null ||
          approval.decision !== null ||
          !matchesDecision(approval.request, decision) ||
          !appendedEvents().some(
            (event) =>
              event.type === 'approval/decided' &&
              event.itemId === approval.itemId &&
              event.profileId === approval.request.profileId &&
              isDeepStrictEqual(event.payload.result, decision),
          )
        )
          throw new Error('SQLite 审批决定缺少有效原请求或同批事实')
        scope.assertThreadWrite(
          approval.request.profileId,
          approval.request.threadId,
        )
        const { changes } = db
          .query(
            `UPDATE harness_tool_approvals SET decision_json = ?
         WHERE approval_id = ? AND decision_json IS NULL AND closed IS NULL`,
          )
          .run(JSON.stringify(decision), decision.approvalId)
        if (changes !== 1) throw new Error('SQLite 审批已结束')
      }),
    close: (invocationId, closed) =>
      context.run(() => {
        const approval = readSqliteToolApproval(db, scope, invocationId, true)
        if (
          approval === null ||
          approval.closed !== null ||
          approval.decision !== null ||
          !appendedEvents().some(
            (event) =>
              ((closed === 'expired' && event.type === 'approval/expired') ||
                (closed === 'cancelled' &&
                  event.type === 'approval/cancelled')) &&
              event.itemId === approval.itemId &&
              isDeepStrictEqual(event.payload.approval, approval.request),
          )
        )
          throw new Error('SQLite 审批撤回缺少有效原请求或同批事实')
        scope.assertThreadWrite(
          approval.request.profileId,
          approval.request.threadId,
        )
        const { changes } = db
          .query(
            `UPDATE harness_tool_approvals SET closed = ?
         WHERE approval_id = ? AND decision_json IS NULL AND closed IS NULL`,
          )
          .run(closed, approval.request.approvalId)
        if (changes !== 1) throw new Error('SQLite 审批已结束')
      }),
  })
}
