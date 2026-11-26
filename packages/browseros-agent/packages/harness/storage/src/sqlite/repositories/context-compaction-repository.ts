/** 私有检查点与公共事件、模型账本共享同一 SQLite 事务。 */
import { isDeepStrictEqual } from 'node:util'
import {
  captureJson,
  contextCheckpointRevision,
  parseBoundary,
  parseContextCompactionCheckpoint,
} from '@browseros/harness-context/data'
import {
  type ContextCompactionCheckpoint,
  MODEL_HISTORY_PROJECTOR_VERSION,
} from '@browseros/harness-core-api/ports/context'
import { modelCount } from '@browseros/harness-core-api/ports/model-data'
import type {
  PersistenceReadView,
  PersistenceTransaction,
} from '@browseros/harness-core-api/ports/persistence'
import { type SqliteAccessScope, sqliteIdentity } from '../access-scope'
import type { LeasedDatabase } from '../connection-lease'
import { readSqliteEventHead } from '../event-store'
import type { SqliteTransactionContext } from '../transaction-context'

type Reader = PersistenceReadView['contextCompactions']
type Repository = PersistenceTransaction['contextCompactions']

interface CheckpointRow {
  readonly profile_id: string
  readonly thread_id: string
  readonly compaction_id: string
  readonly revision: string
  readonly source_through_seq: bigint
  readonly source_projector_version: bigint
  readonly source_revision: string
  readonly checkpoint_json: string
  readonly boundary_seq: bigint | null
}

const selectCheckpoint = `SELECT c.*, e.seq AS boundary_seq
  FROM harness_context_compactions AS c
  LEFT JOIN harness_events AS e ON e.profile_id = c.profile_id
    AND e.thread_id = c.thread_id AND e.seq = c.source_through_seq`

/** 生产和读取使用同一摘要与版本规则。 */
function captureCheckpoint(raw: unknown): ContextCompactionCheckpoint {
  const checkpoint = parseContextCompactionCheckpoint(captureJson(raw))
  if (checkpoint.revision !== contextCheckpointRevision(checkpoint))
    throw new Error('SQLite 压缩检查点 revision 与内容不一致')
  return checkpoint
}

function decodeCheckpoint(row: CheckpointRow): ContextCompactionCheckpoint {
  if (row.boundary_seq === null)
    throw new Error('SQLite 压缩检查点缺少原边界事实')
  const checkpoint = captureCheckpoint(JSON.parse(row.checkpoint_json))
  const { source } = checkpoint
  if (
    source.profileId !== row.profile_id ||
    source.threadId !== row.thread_id ||
    BigInt(source.throughSeq) !== row.source_through_seq ||
    BigInt(source.projectorVersion) !== row.source_projector_version ||
    source.revision !== row.source_revision ||
    checkpoint.compactionId !== row.compaction_id ||
    checkpoint.revision !== row.revision
  )
    throw new Error('SQLite 压缩检查点 JSON 与索引不一致')
  return checkpoint
}

/** 按持久写入顺序验证区间检查点，供有效历史折叠替代关系。 */
export function* iterateHistoryCheckpoints(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  threadId: string,
) {
  const filter = scope.whereThread(threadId, 'c')
  const rows = db
    .query<CheckpointRow, string[]>(
      `${selectCheckpoint} WHERE ${filter.sql} AND c.subject_id = ? ORDER BY c.ordinal`,
    )
    .iterate(
      ...filter.bindings,
      sqliteIdentity(scope.scope.principal.subjectId),
    )
  for (const row of rows) yield decodeCheckpoint(row)
}

export function createSqliteContextCompactionReader(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
): Reader {
  const { principal } = scope.scope
  return Object.freeze<Reader>({
    read: (target) =>
      context.run(() => {
        const source = parseBoundary(captureJson(target.source))
        const filter = scope.whereThread(source.threadId, 'c')
        if (source.profileId !== principal.profileId) return null
        const compactionId = sqliteIdentity(target.compactionId)
        const revision = sqliteIdentity(target.revision)
        const row = db
          .query<CheckpointRow, string[]>(
            `${selectCheckpoint} WHERE ${filter.sql}
              AND c.subject_id COLLATE BINARY = ? AND c.compaction_id COLLATE BINARY = ?`,
          )
          .get(
            ...filter.bindings,
            sqliteIdentity(principal.subjectId),
            compactionId,
          )
        if (row === null) return null
        const checkpoint = decodeCheckpoint(row)
        return checkpoint.revision === revision &&
          isDeepStrictEqual(checkpoint.source, source)
          ? checkpoint
          : null
      }),
    list: (threadId, maxRecords) =>
      context.run(() => {
        const filter = scope.whereThread(threadId, 'c')
        const limit = modelCount(maxRecords, 1)
        const rows = db
          .query<CheckpointRow, (string | bigint)[]>(
            `${selectCheckpoint} WHERE ${filter.sql} AND c.subject_id COLLATE BINARY = ?
              ORDER BY c.ordinal LIMIT ?`,
          )
          .all(
            ...filter.bindings,
            sqliteIdentity(principal.subjectId),
            BigInt(limit) + 1n,
          )
        if (rows.length > limit)
          throw new Error('SQLite 压缩检查点超过读取记录上限')
        return Object.freeze(rows.map(decodeCheckpoint))
      }),
  })
}

export function createSqliteContextCompactionRepository(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
): Repository {
  const { principal } = scope.scope
  return Object.freeze<Repository>({
    ...createSqliteContextCompactionReader(db, scope, context),
    insert: (input) =>
      context.run(() => {
        const checkpoint = captureCheckpoint(input)
        const { source } = checkpoint
        scope.assertThreadWrite(source.profileId, source.threadId)
        if (source.projectorVersion !== MODEL_HISTORY_PROJECTOR_VERSION)
          throw new Error('SQLite 压缩检查点使用未知历史投影版本')
        // 事件水位从本次写事务的日志核对；完整有效历史 revision 由 Core 复核。
        if (
          source.throughSeq === 0 ||
          source.throughSeq !==
            readSqliteEventHead(db, scope.whereThread(source.threadId))
        )
          return false
        const inserted = db
          .query(
            `INSERT INTO harness_context_compactions (
              profile_id, thread_id, subject_id, compaction_id, revision,
              source_through_seq, source_projector_version, source_revision, checkpoint_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT DO NOTHING`,
          )
          .run(
            principal.profileId,
            source.threadId,
            sqliteIdentity(principal.subjectId),
            sqliteIdentity(checkpoint.compactionId),
            checkpoint.revision,
            source.throughSeq,
            source.projectorVersion,
            sqliteIdentity(source.revision),
            JSON.stringify(checkpoint),
          )
        return inserted.changes === 1
      }),
  })
}
