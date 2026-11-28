import { isDeepStrictEqual } from 'node:util'
import type { SqliteAccessScope } from './access-scope'
import type { LeasedDatabase } from './connection-lease'
import { readSqliteEventHead } from './event-store'
import {
  replaySqliteProjection,
  type SqliteCheckpointProjector,
} from './repositories/checkpoint-repository'
import {
  insertSqliteItemRow,
  readSqliteItems,
} from './repositories/item-repository'
import { readSqliteThreadSnapshot } from './repositories/thread-repository'
import { readSqliteTurns } from './repositories/turn-repository'

/** 扫描本次写范围内所有 Thread（含归档、已完成和内部 Thread），只补缺失的物理行。 */
export function rebuildSqliteItemProjections(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  projector: SqliteCheckpointProjector,
  maximum: number,
) {
  const filter = scope.whereThreads()
  const threads = db
    .query<{ thread_id: string }, string[]>(
      `SELECT thread_id FROM harness_threads WHERE ${filter.sql} ORDER BY thread_id`,
    )
    .iterate(...filter.bindings)
  for (const { thread_id: threadId } of threads) {
    scope.assertThreadWrite(scope.scope.principal.profileId, threadId)
    const head = readSqliteEventHead(db, scope.whereThread(threadId))
    const state = replaySqliteProjection(
      db,
      scope,
      projector,
      threadId,
      head,
      maximum,
    )
    if (
      !state ||
      !isDeepStrictEqual(
        state.snapshot,
        readSqliteThreadSnapshot(db, scope, threadId),
      ) ||
      !isDeepStrictEqual(state.turns, readSqliteTurns(db, scope, threadId))
    )
      throw new Error('SQLite 投影恢复的日志与 Thread/Turn 不一致')
    const existing = new Map(
      readSqliteItems(db, scope, threadId).map((item) => [item.itemId, item]),
    )
    for (const expected of state.items) {
      const row = existing.get(expected.itemId)
      if (!row) insertSqliteItemRow(db, expected, JSON.stringify(expected))
      else if (!isDeepStrictEqual(row, expected))
        throw new Error('SQLite 现存 Item 与回放不一致')
      existing.delete(expected.itemId)
    }
    if (existing.size) throw new Error('SQLite 存在缺少对应事实的 Item')
  }
}
