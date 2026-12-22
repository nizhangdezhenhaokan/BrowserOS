import type {
  PersistenceReadView,
  PersistenceTransaction,
} from '@browseros/harness-core-api/ports/persistence'
import { PaginationLimitSchema } from '@browseros/harness-protocol/app/common'
import {
  BACKGROUND_AGENT,
  EXPERT_TASK_CONTROL_AGENT,
  EXPERT_TASK_READ_AGENT,
  isDirectoryThread,
  ThreadListParamsSchema,
  ThreadListResultSchema,
  ThreadSchema,
  type ThreadSnapshot,
  ThreadSnapshotSchema,
  WORKFLOW_TOOL_AGENT,
} from '@browseros/harness-protocol/app/thread'
import { ThreadEventCursorSchema } from '@browseros/harness-protocol/events/envelope'
import type { SqliteStorageLimits } from '../../api'
import {
  isRootHistoryAccess,
  type SqliteAccessScope,
  sqliteIdentity,
} from '../access-scope'
import type { LeasedDatabase } from '../connection-lease'
import type { SqliteThreadListCursor } from '../pagination-cursor'
import type {
  SqliteTransactionContext,
  SqliteWriteTransactionContext,
} from '../transaction-context'

interface ThreadReaderOptions {
  readonly maxPageSize: SqliteStorageLimits['maxPageSize']
  readonly listCursor: SqliteThreadListCursor
}

interface ThreadRow {
  readonly profile_id: string
  readonly thread_id: string
  readonly archived: bigint
  readonly origin_kind: string
  readonly updated_at: bigint
  readonly through_seq: bigint
  readonly active_turn_id: string | null
  readonly thread_json: string
}

/** 还原同一行的快照，核对决定授权、排序和筛选的索引列。 */
function decodeSnapshot(row: ThreadRow): ThreadSnapshot {
  const snapshot = ThreadSnapshotSchema.parse({
    thread: JSON.parse(row.thread_json),
    throughSeq: Number(row.through_seq),
    activeTurnId:
      row.active_turn_id === null ? null : sqliteIdentity(row.active_turn_id),
  })
  const { thread } = snapshot
  if (
    thread.profileId !== row.profile_id ||
    sqliteIdentity(thread.threadId) !== row.thread_id ||
    BigInt(thread.archived) !== row.archived ||
    thread.origin.type !== row.origin_kind ||
    BigInt(thread.updatedAt) !== row.updated_at
  )
    throw new Error('SQLite Thread JSON 与索引列不一致')
  return snapshot
}

/** 原接纳点查与定位共用完全相同的主体、执行及接纳证明。 */
export const rootAdmissionProof = `
AND json_extract(a.admission_json, '$.request.threadId') = r.thread_id
        AND json_extract(a.admission_json, '$.request.clientRequestId') = r.client_request_id
        AND json_extract(a.admission_json, '$.receipt.status') = 'created'
        AND json_extract(a.admission_json, '$.receipt.acceptedSeq') = r.accepted_seq
        AND json_extract(a.admission_json, '$.receipt.turnId') = r.turn_id
        AND json_extract(a.admission_json, '$.receipt.threadId') = r.thread_id
        AND json_extract(a.admission_json, '$.context.execution.threadId') = r.thread_id
        AND json_extract(a.admission_json, '$.context.execution.turnId') = r.turn_id
        AND json_extract(a.admission_json, '$.context.lineage.type') = 'root'
        AND json_extract(a.admission_json, '$.context.principal.profileId') = t.profile_id
        AND json_extract(a.admission_json, '$.context.principal.subjectId') = ?`

/** 根 Thread 元数据与单轮执行共用可见性过滤，筛选在分页前完成。 */
export function directoryFilter(scope: SqliteAccessScope) {
  const access = scope.threadAccess
  const history = isRootHistoryAccess(access)
  // 一页可能涵盖多轮。存在其他主体的接纳时整条拒绝，不能先把混合正文取出再过滤。
  const owner = history
    ? ` AND NOT EXISTS (
      SELECT 1 FROM harness_admissions AS a
      WHERE a.profile_id = t.profile_id AND a.thread_id = t.thread_id
        AND json_extract(a.admission_json, '$.context.principal.subjectId') IS NOT ?
    )`
    : ''
  // 精确绑定原接纳和水位。缺失接纳的历史导入行不能充当当前执行。
  const turn =
    access.type === 'root-turn'
      ? ` AND t.thread_id = ? AND t.through_seq >= ?
    AND EXISTS (
      SELECT 1 FROM harness_turns AS r
      JOIN harness_admissions AS a ON a.profile_id = r.profile_id AND a.thread_id = r.thread_id
        AND a.client_request_id = r.client_request_id
      WHERE r.profile_id = t.profile_id AND r.thread_id = t.thread_id AND r.turn_id = ?
        AND r.accepted_seq <= ?
                ${rootAdmissionProof}
    )`
      : ''
  return {
    sql: `t.profile_id COLLATE BINARY = ? AND t.origin_kind = 'root'
      AND json_extract(t.thread_json, '$.agentDefinitionId') NOT IN (?, ?, ?, ?)${owner}${turn}`,
    bindings: [
      scope.scope.principal.profileId,
      EXPERT_TASK_READ_AGENT,
      EXPERT_TASK_CONTROL_AGENT,
      BACKGROUND_AGENT,
      WORKFLOW_TOOL_AGENT,
      ...(history ? [scope.scope.principal.subjectId] : []),
      ...(access.type === 'root-turn'
        ? [
            access.threadId,
            BigInt(access.throughSeq),
            access.turnId,
            BigInt(access.throughSeq),
            scope.scope.principal.subjectId,
          ]
        : []),
    ],
  }
}

/** 点查和提交检查共用同一项归属与索引校验。 */
export function readSqliteThreadSnapshot(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  threadId: string,
): ThreadSnapshot | null {
  const { threadAccess } = scope
  const exact =
    isRootHistoryAccess(threadAccess) ||
    threadAccess.type === 'root-turn' ||
    threadAccess.type === 'root-locator'
  if (exact && threadAccess.threadId !== threadId) return null
  const directory = threadAccess.type === 'root-metadata' || exact
  const filter = directory
    ? directoryFilter(scope)
    : scope.whereThread(threadId)
  const row = db
    .query<ThreadRow, (string | bigint)[]>(
      `SELECT t.* FROM harness_threads AS t WHERE ${filter.sql}${directory ? ' AND t.thread_id COLLATE BINARY = ?' : ''}`,
    )
    .get(...filter.bindings, ...(directory ? [sqliteIdentity(threadId)] : []))
  if (row === null) return null
  const value = decodeSnapshot(row)
  return directory && !isDirectoryThread(value.thread) ? null : value
}

/** 按字面匹配标题或当前投影中公开的用户和助手正文。 */
const textFilter = `(
  instr(json_extract(t.thread_json, '$.title'), json_extract(?, '$')) > 0
  OR EXISTS (
    SELECT 1 FROM harness_items AS i
    WHERE i.profile_id = t.profile_id AND i.thread_id = t.thread_id
      AND i.last_seq <= t.through_seq
      AND json_type(i.item_json, '$.profileId') = 'text'
      AND json_type(i.item_json, '$.threadId') = 'text'
      AND json_extract(i.item_json, '$.profileId') = i.profile_id
      AND json_extract(i.item_json, '$.threadId') = i.thread_id
      AND (
        (json_extract(i.item_json, '$.payload.type') = 'assistant_message'
          AND json_type(i.item_json, '$.payload.text') = 'text'
          AND instr(json_extract(i.item_json, '$.payload.text'), json_extract(?, '$')) > 0)
        OR (json_extract(i.item_json, '$.payload.type') = 'user_message'
          AND json_type(i.item_json, '$.payload.content') = 'array'
          AND EXISTS (
            SELECT 1 FROM json_each(i.item_json, '$.payload.content') AS part
            WHERE json_extract(i.item_json, part.fullkey || '.type') = 'text'
              AND json_type(i.item_json, part.fullkey || '.text') = 'text'
              AND instr(json_extract(i.item_json, part.fullkey || '.text'), json_extract(?, '$')) > 0
          ))
      )
  )
)`

/** 读写视图共享同一套 Thread 快照与列表查询。 */
export function createSqliteThreadReader(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
  { maxPageSize, listCursor }: ThreadReaderOptions,
): PersistenceReadView['threads'] {
  const maximum = PaginationLimitSchema.parse(maxPageSize)
  return Object.freeze<PersistenceReadView['threads']>({
    read: (threadId) =>
      context.run(() => readSqliteThreadSnapshot(db, scope, threadId)),
    list: (input) =>
      context.run(() => {
        const params = ThreadListParamsSchema.parse(input)
        const directory = scope.threadAccess.type === 'root-metadata'
        if (directory && (params.includeInternal || params.query !== undefined))
          throw new Error('会话目录不允许检索正文或内部线程')
        const limit = Math.min(params.limit ?? maximum, maximum)
        const cursor = listCursor.page(scope, params)
        const filter = directory
          ? directoryFilter(scope)
          : scope.whereThreads('t')
        const clauses = [filter.sql, 't.archived = ?']
        const bindings: (string | number | bigint)[] = [
          ...filter.bindings,
          Number(params.archived ?? false),
        ]
        if (!directory && !params.includeInternal)
          clauses.push("t.origin_kind = 'root'")
        if (params.query !== undefined) {
          // 用 JSON 字符串绑定原文，保留 NUL 与孤立 UTF-16 单元。
          const query = JSON.stringify(params.query)
          clauses.push(textFilter)
          bindings.push(query, query, query)
        }
        if (cursor.after) {
          const { updatedAt, threadId } = cursor.after
          // 与现有复合索引的排序一致，同一毫秒按 Thread 标识接续。
          clauses.push(
            't.updated_at <= ? AND (t.updated_at <> ? OR t.thread_id COLLATE BINARY > ?)',
          )
          bindings.push(updatedAt, updatedAt, threadId)
        }

        const rows = db
          .query<ThreadRow, typeof bindings>(
            `SELECT t.* FROM harness_threads AS t WHERE ${clauses.join(' AND ')}
         ORDER BY t.updated_at DESC, t.thread_id COLLATE BINARY ASC LIMIT ?`,
          )
          .all(...bindings, BigInt(limit) + 1n)
        const items = rows
          .slice(0, limit)
          .map((row) => decodeSnapshot(row).thread)
        if (directory && !items.every(isDirectoryThread))
          throw new Error('会话目录包含内部线程')
        const last = items.at(-1)
        return ThreadListResultSchema.parse({
          items,
          nextCursor: rows.length > limit && last ? cursor.next(last) : null,
        })
      }),
  })
}

/** 创建与投影更新只写当前事务，事件和活跃槽位的一致性在提交时核对。 */
export function createSqliteThreadRepository(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteWriteTransactionContext,
  options: ThreadReaderOptions,
): PersistenceTransaction['threads'] {
  return Object.freeze<PersistenceTransaction['threads']>({
    ...createSqliteThreadReader(db, scope, context, options),
    insert: (input) =>
      context.run(() => {
        const thread = ThreadSchema.parse(input)
        scope.assertThreadWrite(thread.profileId, thread.threadId)
        context.recordWrite(thread.threadId)
        db.query(
          `INSERT INTO harness_threads
          (profile_id, thread_id, archived, origin_kind, updated_at, through_seq, active_turn_id, thread_json)
         VALUES (?, ?, ?, ?, ?, 0, NULL, ?)`,
        ).run(
          thread.profileId,
          thread.threadId,
          Number(thread.archived),
          thread.origin.type,
          thread.updatedAt,
          JSON.stringify(thread),
        )
      }),
    save: (input, expectedThroughSeq) =>
      context.run(() => {
        const { thread, throughSeq, activeTurnId } =
          ThreadSnapshotSchema.parse(input)
        scope.assertThreadWrite(thread.profileId, thread.threadId)
        const expected = ThreadEventCursorSchema.parse(expectedThroughSeq)
        if (throughSeq < expected)
          throw new Error('SQLite Thread 投影水位不能倒退')
        const filter = scope.whereThread(thread.threadId)
        context.recordWrite(thread.threadId)
        const { changes } = db
          .query(
            `UPDATE harness_threads SET archived = ?, origin_kind = ?, updated_at = ?,
           through_seq = ?, active_turn_id = ?, thread_json = ?
         WHERE ${filter.sql} AND through_seq = ?`,
          )
          .run(
            Number(thread.archived),
            thread.origin.type,
            thread.updatedAt,
            throughSeq,
            activeTurnId === null ? null : sqliteIdentity(activeTurnId),
            JSON.stringify(thread),
            ...filter.bindings,
            expected,
          )
        if (changes !== 1)
          throw new Error('SQLite Thread 不存在或旧投影水位不一致')
      }),
  })
}
