import { isDeepStrictEqual } from 'node:util'
import type {
  InitialToolInvocation,
  PersistedModelHistoryFacts,
  PersistedToolObservation,
  PersistenceReadView,
  PersistenceTransaction,
} from '@browseros/harness-core-api/ports/persistence'
import type { ToolInvocationSnapshot } from '@browseros/harness-core-api/ports/tool-executor'
import {
  ItemErrorSchema,
  ToolInvocationStatusSchema,
} from '@browseros/harness-protocol/app/item'
import { ThreadOriginSchema } from '@browseros/harness-protocol/app/thread'
import { JsonValueSchema } from '@browseros/harness-protocol/rpc/schema'
import type { JsonValue } from '@browseros/harness-protocol/rpc/types'
import { type SqliteAccessScope, sqliteIdentity } from '../access-scope'
import type { LeasedDatabase } from '../connection-lease'
import type {
  SqliteTransactionContext,
  SqliteWriteTransactionContext,
} from '../transaction-context'
import { readSqliteAdmission } from './admission-repository'
import { consumeSqliteToolApproval } from './approval-repository'
import {
  delegationBudgetBalance,
  delegationRootLimits,
} from './delegation-budget'
import { readSqliteTurn } from './turn-repository'

/** 核对原 Turn 是否留下结果未知、或已认领但尚未结算的工具效果。 */
export function hasUnknownTurnToolEffect(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  threadId: string,
  turnId: string,
) {
  const filter = scope.whereThread(threadId)
  return (
    db
      .query(`
    SELECT 1 FROM harness_tool_invocations WHERE ${filter.sql} AND turn_id = ?
      AND (json_extract(snapshot_json, '$.status') = 'indeterminate' OR
        (dispatch_claimed = 1 AND json_extract(snapshot_json, '$.status') IN ('authorized', 'dispatched')))
    LIMIT 1
  `)
      .get(...filter.bindings, sqliteIdentity(turnId)) !== null
  )
}

/** 严格限制私有记录字段，防止把活动句柄或额外参数带入接纳快照。 */
function fields<Key extends string>(
  value: JsonValue,
  expected: readonly Key[],
): Record<Key, JsonValue> {
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== expected.length ||
    expected.some((key) => !Object.hasOwn(value, key))
  )
    throw new Error('SQLite 工具调用记录字段不符合持久契约')
  return value as Record<Key, JsonValue>
}

function reference(value: JsonValue): string {
  if (typeof value !== 'string' || value.length === 0)
    throw new Error('SQLite 工具调用引用必须为非空字符串')
  return value
}

function timestamp(value: JsonValue): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new Error('SQLite 工具调用时间必须为非负安全整数')
  return value
}

/** 保留实际执行实例及委派关联，公共 Thread 来源继续用协议 Schema 校验。 */
function captureLineage(
  input: JsonValue,
): Exclude<
  InitialToolInvocation['origin'],
  { source: 'external-mcp' }
>['lineage'] {
  if (input === null || typeof input !== 'object' || Array.isArray(input))
    throw new Error('SQLite 工具调用缺少 Turn 来源')
  const { parentTurnId, parentItemId, parentInvocationId, ...threadOrigin } =
    input
  const lineage = ThreadOriginSchema.parse(threadOrigin)
  if (lineage.type === 'root') {
    fields(input, ['type'])
    return lineage
  }
  const parent = fields(input, [
    'type',
    'delegationId',
    'parentThreadId',
    'parentTurnId',
    'parentItemId',
    'parentInvocationId',
  ])
  return {
    ...lineage,
    parentTurnId: reference(parent.parentTurnId),
    parentItemId: reference(parent.parentItemId),
    parentInvocationId: reference(parent.parentInvocationId),
  }
}

function captureOrigin(input: JsonValue): InitialToolInvocation['origin'] {
  if (input === null || typeof input !== 'object' || Array.isArray(input))
    throw new Error('SQLite 工具调用缺少来源')
  const { source } = input
  if (source === 'external-mcp') {
    const data = fields(input, ['source', 'clientId', 'auditId'])
    return {
      source,
      clientId: sqliteIdentity(data.clientId),
      auditId: sqliteIdentity(data.auditId),
    }
  }
  if (source !== 'model' && source !== 'tool-task')
    throw new Error('SQLite 工具调用接纳需要已有 Thread 和 Turn')
  const common = ['source', 'turn', 'lineage', 'itemId'] as const
  const origin = fields(
    input,
    source === 'model' ? [...common, 'call', 'modelCallId'] : common,
  )
  const turn = fields(origin.turn, ['threadId', 'turnId', 'agentInstanceId'])
  const bound = {
    turn: {
      threadId: sqliteIdentity(turn.threadId),
      turnId: sqliteIdentity(turn.turnId),
      agentInstanceId: reference(turn.agentInstanceId),
    },
    lineage: captureLineage(origin.lineage),
    itemId: reference(origin.itemId),
  }
  if (source === 'tool-task') return { source, ...bound }

  const call = fields(origin.call, ['modelRequestId', 'attempt', 'purpose'])
  const purpose = fields(call.purpose, ['type', 'step'])
  const attempt = timestamp(call.attempt)
  const step = timestamp(purpose.step)
  if (purpose.type !== 'step' || attempt === 0 || step === 0)
    throw new Error('SQLite 工具调用模型来源必须为有效的普通 step')
  return {
    source,
    ...bound,
    call: {
      modelRequestId: reference(call.modelRequestId),
      attempt,
      purpose: { type: 'step', step },
    },
    modelCallId: reference(origin.modelCallId),
  }
}

/** 写入和读回共用接纳校验，准备快照只包含已物化的 JSON 数据。 */
function captureInitial(input: unknown): InitialToolInvocation {
  const data = fields(JsonValueSchema.parse(input), [
    'invocationId',
    'origin',
    'tool',
    'revision',
    'requestedAt',
    'updatedAt',
    'status',
    'intent',
    'authorization',
  ])
  if (
    data.status !== 'prepared' ||
    data.intent !== null ||
    data.authorization !== null
  )
    throw new Error('SQLite 工具调用接纳只允许未授权的准备快照')
  const tool = fields(data.tool, ['registrationId', 'revision', 'toolName'])
  return {
    invocationId: sqliteIdentity(data.invocationId),
    origin: captureOrigin(data.origin),
    tool: {
      registrationId: reference(tool.registrationId),
      revision: reference(tool.revision),
      toolName: reference(tool.toolName),
    },
    revision: reference(data.revision),
    requestedAt: timestamp(data.requestedAt),
    updatedAt: timestamp(data.updatedAt),
    status: 'prepared',
    intent: null,
    authorization: null,
  }
}

interface InvocationRow {
  profile_id: string
  subject_id: string
  thread_id: string | null
  turn_id: string | null
  host_epoch: string
  recovered_revision: string | null
  snapshot_json: string
  dispatch_claimed: bigint
}

function readRow(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  target: string | { readonly auditId: string; readonly clientId: string },
): (InvocationRow & { invocation_id: string }) | null {
  const grant = scope.threadAccess
  const byAudit = typeof target !== 'string'
  if (
    byAudit &&
    (grant.type !== 'mcp-audit' || grant.clientId !== target.clientId)
  )
    return null
  const filter =
    grant.type === 'mcp-audit'
      ? {
          sql: "i.source = 'external-mcp' AND i.profile_id = ? AND i.client_id = ?",
          bindings: [scope.scope.principal.profileId, grant.clientId],
        }
      : scope.whereThreads('i')
  const column = byAudit ? 'i.audit_id' : 'i.invocation_id'
  // 普通 Profile 授权也必须排除独立行；审计访问始终另外核对客户端和主体。
  return db
    .query<InvocationRow & { invocation_id: string }, string[]>(
      `SELECT i.* FROM harness_tool_invocations AS i WHERE ${filter.sql}
     AND i.subject_id = ? AND ${column} = ? ${grant.type === 'mcp-audit' ? '' : 'AND i.thread_id IS NOT NULL'}`,
    )
    .get(
      ...filter.bindings,
      sqliteIdentity(scope.scope.principal.subjectId),
      sqliteIdentity(byAudit ? target.auditId : target),
    )
}

/** Core 验证完整领域快照，Storage 另核对阶段、索引及私有归属。 */
function captureSnapshot(input: unknown): ToolInvocationSnapshot {
  const value = JsonValueSchema.parse(input)
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new Error('SQLite 工具调用记录字段不符合持久契约')
  const phase = ToolInvocationStatusSchema.safeParse(value.status)
  if (!phase.success) throw new Error('SQLite 工具调用记录字段不符合持久契约')
  const status = phase.data
  const active =
    status === 'prepared' || status === 'authorized' || status === 'dispatched'
  const data = fields(value, [
    'invocationId',
    'origin',
    'tool',
    'revision',
    'requestedAt',
    'updatedAt',
    'status',
    'intent',
    'authorization',
    ...(!active ? ['dispatch', 'output', 'error'] : []),
  ])
  if (status === 'prepared' && data.intent === null)
    return captureInitial(value)
  const { invocationId, origin, tool, revision, requestedAt, updatedAt } = data
  captureInitial({
    invocationId,
    origin,
    tool,
    revision,
    requestedAt,
    updatedAt,
    status: 'prepared',
    intent: null,
    authorization: null,
  })
  if (
    (status === 'prepared' && data.authorization !== null) ||
    ((status === 'authorized' || status === 'dispatched') &&
      (data.intent === null || data.authorization === null)) ||
    (!active &&
      !['not-dispatched', 'dispatched', 'unknown'].includes(
        String(data.dispatch),
      )) ||
    (!active &&
      data.dispatch !== 'not-dispatched' &&
      (data.intent === null || data.authorization === null))
  )
    throw new Error('SQLite 工具调用阶段与证据不一致')
  return JSON.parse(JSON.stringify(value)) as ToolInvocationSnapshot
}

function decodeRow(
  row: InvocationRow,
  invocationId: string,
): ToolInvocationSnapshot {
  const snapshot = captureSnapshot(JSON.parse(row.snapshot_json))
  if (
    snapshot.invocationId !== invocationId ||
    (snapshot.origin.source === 'external-mcp'
      ? row.thread_id !== null || row.turn_id !== null
      : snapshot.origin.turn.threadId !== row.thread_id ||
        snapshot.origin.turn.turnId !== row.turn_id) ||
    (snapshot.intent !== null &&
      (snapshot.intent.context.hostEpoch !== row.host_epoch ||
        snapshot.intent.context.principal.profileId !== row.profile_id ||
        snapshot.intent.context.principal.subjectId !== row.subject_id))
  )
    throw new Error('SQLite 工具快照与调用或 Turn 索引不一致')
  return snapshot
}

/** 专家任务和人机提问复核同一条权威派发核销。 */
export function readSqliteClaimedRevision(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  invocationId: string,
) {
  const { profileId, subjectId } = scope.scope.principal
  return (
    db
      .query<{ claimed_revision: string | null }, [string, string, string]>(`
    SELECT claimed_revision FROM harness_tool_invocations
    WHERE profile_id = ? AND subject_id = ? AND invocation_id = ? AND dispatch_claimed = 1
  `)
      .get(profileId, subjectId, sqliteIdentity(invocationId))
      ?.claimed_revision ?? null
  )
}

/** 提交检查和读视图共用授权点查与索引核对。 */
export function readSqliteToolInvocation(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  target: string,
) {
  const row = readRow(db, scope, target)
  return row === null ? null : decodeRow(row, row.invocation_id)
}

/** 确定性 Turn 的交接要求恰好一条原调用。最多读取两条以检出歧义。 */
export function readSqliteTaskInvocations(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  threadId: string,
  turnId: string,
) {
  const filter = scope.whereThread(threadId, 'i')
  const rows = db
    .query<
      InvocationRow & {
        invocation_id: string
        claimed_revision: string | null
      },
      string[]
    >(`
      SELECT i.* FROM harness_tool_invocations AS i
       WHERE ${filter.sql} AND i.subject_id = ? AND i.turn_id = ?
       LIMIT 2
    `)
    .all(
      ...filter.bindings,
      scope.scope.principal.subjectId,
      sqliteIdentity(turnId),
    )
  return rows.map((row) => ({
    snapshot: decodeRow(row, row.invocation_id),
    claimed: row.dispatch_claimed === 1n,
    claimedRevision: row.claimed_revision,
  }))
}

/** 在内部历史读取的同一事务中借用原工具快照解码和主体隔离。 */
export function readSqliteModelInvocations(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  threadId: string,
  limit: bigint,
  coveredModels: string,
): PersistedModelHistoryFacts['tools'] {
  const filter = scope.whereThread(threadId, 'i')
  return db
    .query<
      InvocationRow & { invocation_id: string; covered: bigint },
      (string | bigint)[]
    >(
      `WITH model_tools AS (
         SELECT i.invocation_id, i.profile_id, i.subject_id, i.thread_id, i.turn_id, i.host_epoch, i.recovered_revision, i.snapshot_json, i.dispatch_claimed,
                json_array(i.turn_id, json_extract(i.snapshot_json, '$.origin.call.modelRequestId'),
                           json_extract(i.snapshot_json, '$.origin.call.attempt'))
                    IN (SELECT value FROM json_each(?)) AS covered
         FROM harness_tool_invocations AS i
         WHERE ${filter.sql} AND i.subject_id COLLATE BINARY = ?
           AND json_extract(i.snapshot_json, '$.origin.source') = 'model'
       )
       SELECT * FROM model_tools WHERE covered = 0 OR json_extract(snapshot_json, '$.status') = 'indeterminate'
       ORDER BY invocation_id LIMIT ?`,
    )
    .all(
      coveredModels,
      ...filter.bindings,
      sqliteIdentity(scope.scope.principal.subjectId),
      limit,
    )
    .map((row) => {
      if (row.covered) throw new Error('压缩检查点覆盖了结果未知的工具调用')
      const snapshot = decodeRow(row, row.invocation_id)
      if (snapshot.origin.source !== 'model')
        throw new Error('SQLite 模型历史工具来源不一致')
      return { ...snapshot, origin: snapshot.origin }
    })
}

function requireAdvance(
  original: ToolInvocationSnapshot,
  next: ToolInvocationSnapshot,
  claimed: boolean,
  scope: SqliteAccessScope,
) {
  const { principal, hostEpoch } = scope.scope
  const { intent, authorization } = next
  if (
    next.invocationId !== original.invocationId ||
    !isDeepStrictEqual(next.origin, original.origin) ||
    !isDeepStrictEqual(next.tool, original.tool) ||
    next.requestedAt !== original.requestedAt ||
    next.updatedAt < original.updatedAt ||
    next.revision === original.revision ||
    (original.intent !== null && !isDeepStrictEqual(intent, original.intent)) ||
    (original.authorization !== null &&
      !isDeepStrictEqual(authorization, original.authorization)) ||
    (intent !== null &&
      (intent.invocationId !== next.invocationId ||
        !isDeepStrictEqual(intent.origin, next.origin) ||
        !isDeepStrictEqual(intent.descriptor.reference, next.tool) ||
        !isDeepStrictEqual(intent.context.principal, principal) ||
        intent.context.hostEpoch !== hostEpoch)) ||
    (authorization !== null &&
      (intent === null ||
        authorization.invocationId !== next.invocationId ||
        authorization.intentRevision !== intent.revision ||
        authorization.scopeId !== intent.context.authorization.scopeId ||
        authorization.authorizedAt >= intent.deadlineAt))
  )
    throw new Error('SQLite 工具调用不能更改原身份、版本或执行绑定')

  switch (next.status) {
    case 'prepared':
      if (
        original.status === 'prepared' &&
        original.intent === null &&
        intent !== null
      )
        return
      break
    case 'authorized':
      if (original.status === 'prepared' && !claimed) return
      break
    case 'dispatched':
      if (original.status === 'authorized' && claimed) return
      break
    default:
      if (
        (original.status === 'prepared' &&
          next.dispatch === 'not-dispatched' &&
          authorization === null &&
          (next.status === 'failed' || next.status === 'cancelled')) ||
        (original.status === 'authorized' &&
          (claimed ||
            (next.dispatch === 'not-dispatched' &&
              (next.status === 'failed' || next.status === 'cancelled')))) ||
        ((original.status === 'dispatched' ||
          original.status === 'indeterminate') &&
          claimed &&
          next.dispatch !== 'not-dispatched')
      )
        return
  }
  throw new Error('SQLite 工具调用阶段迁移无效')
}

/** 效果由 Core 限额，仓储保留已物化的证据和原阶段。 */
function captureObservation(input: unknown): PersistedToolObservation {
  const value = JsonValueSchema.parse(input)
  const data = fields(value, [
    'ok',
    'observedStatus',
    'dispatch',
    'error',
    'effects',
  ])
  if (
    data.ok !== false ||
    !['succeeded', 'failed', 'cancelled', 'indeterminate'].includes(
      String(data.observedStatus),
    ) ||
    !['not-dispatched', 'dispatched', 'unknown'].includes(String(data.dispatch))
  )
    throw new Error('SQLite 工具观察阶段无效')
  ItemErrorSchema.parse(data.error)
  return JSON.parse(JSON.stringify(value)) as PersistedToolObservation
}

/** 仅在 SQL 授权范围内取单行。原 Host 和当前策略版本相互独立。 */
export function createSqliteToolInvocationReader(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
): PersistenceReadView['toolInvocations'] {
  function evidence(
    row: InvocationRow,
    invocationId: string,
    revision: string,
  ) {
    const observation = db
      .query<{ observation_json: string }, [string, string]>(
        'SELECT observation_json FROM harness_tool_observations WHERE invocation_id = ? AND revision = ?',
      )
      .get(invocationId, sqliteIdentity(revision))
    return {
      claimed: row.dispatch_claimed === 1n,
      observation:
        observation === null
          ? null
          : captureObservation(JSON.parse(observation.observation_json)),
    }
  }
  return Object.freeze<PersistenceReadView['toolInvocations']>({
    read: (input) =>
      context.run(() => readSqliteToolInvocation(db, scope, input)),
    // 与 Workflow 交接共用原调用定位、主体范围和快照解码。
    readTask: (threadId, turnId) =>
      context.run(() => readSqliteTaskInvocations(db, scope, threadId, turnId)),
    readAudit: (target, revision) =>
      context.run(() => {
        if (
          scope.threadAccess.type !== 'mcp-audit' ||
          !target ||
          typeof target !== 'object'
        )
          return null
        const row = readRow(db, scope, target)
        if (!row) return null
        const snapshot = decodeRow(row, row.invocation_id)
        // 原证据属于原快照版本。恢复后显式返回该版本，不重新标记证据。
        const evidenceRevision =
          revision ?? row.recovered_revision ?? snapshot.revision
        return {
          hostEpoch: row.host_epoch,
          snapshot,
          evidenceRevision,
          evidence: evidence(row, row.invocation_id, evidenceRevision),
        }
      }),
    evidence: (invocationId, revision) =>
      context.run(() => {
        const row = readRow(db, scope, invocationId)
        return row === null ? null : evidence(row, invocationId, revision)
      }),
  })
}

/** 在当前 Host 的写事务内接纳，唯一键冲突时保留原值。 */
export function createSqliteToolInvocationRepository(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteWriteTransactionContext,
  onToolClaim?: (threadId: string) => void,
): PersistenceTransaction['toolInvocations'] {
  const { principal, hostEpoch } = scope.scope
  function match(expected: ToolInvocationSnapshot) {
    const snapshot = captureSnapshot(expected)
    const row = readRow(db, scope, snapshot.invocationId)
    if (
      row?.host_epoch !== hostEpoch ||
      !isDeepStrictEqual(snapshot, decodeRow(row, snapshot.invocationId))
    )
      return null
    if (row.thread_id !== null)
      scope.assertThreadWrite(principal.profileId, row.thread_id)
    return { snapshot, row }
  }
  return Object.freeze<PersistenceTransaction['toolInvocations']>({
    ...createSqliteToolInvocationReader(db, scope, context),
    admit: (input) =>
      context.run(() => {
        const snapshot = captureInitial(input)
        const { origin } = snapshot
        const turn = origin.source === 'external-mcp' ? null : origin.turn
        if (origin.source === 'external-mcp') {
          if (
            scope.scope.access !== 'write' ||
            scope.threadAccess.type !== 'mcp-audit' ||
            scope.threadAccess.clientId !== origin.clientId
          )
            throw new Error('独立工具调用超出审计授权')
        } else
          scope.assertThreadWrite(principal.profileId, origin.turn.threadId)
        // 复用 Codex 的定向冲突处理。复合外键仍会拒绝无效的 Turn 归属。
        const { changes } = db
          .query(
            `INSERT INTO harness_tool_invocations
               (invocation_id, profile_id, thread_id, turn_id, subject_id, host_epoch, snapshot_json)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(invocation_id) DO NOTHING`,
          )
          .run(
            snapshot.invocationId,
            principal.profileId,
            turn?.threadId ?? null,
            turn?.turnId ?? null,
            sqliteIdentity(principal.subjectId),
            hostEpoch,
            JSON.stringify(snapshot),
          )
        return changes === 1
      }),
    advance: (previous, next) =>
      context.run(() => {
        const current = match(previous)
        if (current === null) return false
        const snapshot = captureSnapshot(next)
        requireAdvance(
          current.snapshot,
          snapshot,
          current.row.dispatch_claimed === 1n,
          scope,
        )
        if (snapshot.intent !== null && current.row.thread_id !== null)
          context.recordToolInvocation(
            current.row.thread_id,
            snapshot.invocationId,
          )
        if (snapshot.status === 'authorized')
          consumeSqliteToolApproval(db, scope, snapshot.authorization)
        const { changes } = db
          .query(
            `UPDATE harness_tool_invocations SET snapshot_json = ?
         WHERE invocation_id = ? AND host_epoch = ? AND snapshot_json = ?`,
          )
          .run(
            JSON.stringify(snapshot),
            snapshot.invocationId,
            hostEpoch,
            current.row.snapshot_json,
          )
        if (changes !== 1) throw new Error('SQLite 工具调用原版本已变化')
        return true
      }),
    claim: (input) =>
      context.run(() => {
        const current = match(input)
        if (
          current === null ||
          current.snapshot.status !== 'authorized' ||
          current.row.dispatch_claimed === 1n
        )
          return false
        const { changes } = db
          .query(
            `UPDATE harness_tool_invocations SET dispatch_claimed = 1, claimed_revision = ?
         WHERE invocation_id = ? AND host_epoch = ? AND dispatch_claimed = 0
           AND snapshot_json = ? AND (source = 'external-mcp' OR EXISTS (
             SELECT 1 FROM harness_turns AS t
             WHERE t.profile_id = harness_tool_invocations.profile_id
               AND t.thread_id = harness_tool_invocations.thread_id
               AND t.turn_id = harness_tool_invocations.turn_id AND t.status = 'running'
           ))
           AND (source <> 'tool-task' OR NOT EXISTS (
             SELECT 1 FROM harness_workflow_nodes AS node
             JOIN harness_workflow_runs AS run USING (profile_id, subject_id, thread_id, run_id)
             WHERE node.profile_id = harness_tool_invocations.profile_id
               AND node.tool_thread_id = harness_tool_invocations.thread_id
               AND node.turn_id = harness_tool_invocations.turn_id
               AND run.cancel_requested = 1
           ))`,
          )
          .run(
            input.revision,
            input.invocationId,
            hostEpoch,
            current.row.snapshot_json,
          )
        if (
          changes === 1 &&
          current.row.thread_id &&
          current.snapshot.origin.source === 'tool-task'
        )
          onToolClaim?.(current.row.thread_id)
        return changes === 1
      }),
    withinDispatchBudget: (input) =>
      context.run(() => {
        const current = match(input)
        if (
          current?.snapshot.status !== 'authorized' ||
          current.row.dispatch_claimed !== 1n
        )
          return false
        const { accountId, limits } = current.snapshot.intent.context.budget
        const { origin } = current.snapshot
        if (origin.source !== 'external-mcp') {
          const { threadId, turnId } = origin.turn
          const turn = readSqliteTurn(db, scope, threadId, turnId)
          const admission =
            turn &&
            readSqliteAdmission(db, scope, threadId, turn.clientRequestId)
          if (admission) {
            const allocation = admission.context
            if (
              !isDeepStrictEqual(
                allocation.budget,
                current.snapshot.intent.context.budget,
              )
            )
              return false
            const { maxToolCalls } = delegationBudgetBalance(
              db,
              allocation,
              delegationRootLimits(db, allocation),
              ['maxToolCalls'],
            )
            return maxToolCalls === null || maxToolCalls >= 0
          }
        }
        const maximum = limits.maxToolCalls
        if (maximum === null) return true
        if (!Number.isSafeInteger(maximum) || maximum < 0)
          throw new Error('SQLite 工具预算上限无效')
        // 本次占用已经暂存。若还能找到第 maximum + 1 条，原事务须回滚。
        return (
          db
            .query<{ exceeded: number }, [string, string, number]>(
              `SELECT 1 AS exceeded FROM harness_tool_invocations
             WHERE profile_id = ? AND dispatch_claimed = 1
               AND json_extract(snapshot_json, '$.intent.context.budget.accountId') = ?
             LIMIT 1 OFFSET ?`,
            )
            .get(principal.profileId, sqliteIdentity(accountId), maximum) ===
          null
        )
      }),
    retain: (input, observation) =>
      context.run(() => {
        const current = match(input)
        if (
          current === null ||
          current.row.dispatch_claimed !== 1n ||
          !['authorized', 'dispatched', 'indeterminate'].includes(
            current.snapshot.status,
          )
        )
          return false
        const { invocationId, revision } = current.snapshot
        const json = JSON.stringify(captureObservation(observation))
        const { changes } = db
          .query(
            `INSERT INTO harness_tool_observations (invocation_id, revision, observation_json)
         VALUES (?, ?, ?) ON CONFLICT (invocation_id, revision) DO NOTHING`,
          )
          .run(invocationId, revision, json)
        if (changes === 1) return true
        const stored = db
          .query<{ observation_json: string }, [string, string]>(
            'SELECT observation_json FROM harness_tool_observations WHERE invocation_id = ? AND revision = ?',
          )
          .get(invocationId, revision)
        return (
          stored !== null &&
          isDeepStrictEqual(
            JSON.parse(stored.observation_json),
            JSON.parse(json),
          )
        )
      }),
  })
}
