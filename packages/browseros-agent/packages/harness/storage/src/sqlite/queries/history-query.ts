import { isDeepStrictEqual } from 'node:util'
import type { PersistenceReadView } from '@browseros/harness-core-api/ports/persistence'
import { PaginationLimitSchema } from '@browseros/harness-protocol/app/common'
import {
  HistoryReadParamsSchema,
  HistoryReadResultSchema,
} from '@browseros/harness-protocol/app/history'
import type { SqliteStorageLimits } from '../../api'
import type { SqliteAccessScope } from '../access-scope'
import type { LeasedDatabase } from '../connection-lease'
import { iterateSqliteEventWindow, readSqliteEventPage } from '../event-store'
import type { SqliteHistoryCursor } from '../pagination-cursor'
import {
  captureSqliteCheckpointProjector,
  findLatestSqliteCheckpoint,
  projectSqliteCheckpoint,
  type SqliteCheckpointProjector,
} from '../repositories/checkpoint-repository'
import { readSqliteThreadSnapshot } from '../repositories/thread-repository'
import type { SqliteTransactionContext } from '../transaction-context'

interface HistoryQueryOptions {
  readonly projector: SqliteCheckpointProjector
  readonly cursor: SqliteHistoryCursor
  readonly maxPageSize: SqliteStorageLimits['maxPageSize']
}

/** 在同一授权快照内重建固定历史，按 Item 创建位置签发续页。 */
export function createSqliteHistoryQuery(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
  { projector: configuredProjector, cursor, maxPageSize }: HistoryQueryOptions,
): PersistenceReadView['items']['history'] {
  const maximum = PaginationLimitSchema.parse(maxPageSize)
  const projector = captureSqliteCheckpointProjector(configuredProjector)
  const { version } = projector

  function replayHistory(threadId: string, throughSeq: number) {
    let state = findLatestSqliteCheckpoint(
      db,
      scope,
      threadId,
      throughSeq,
      version,
    )
    const afterSeq = state?.snapshot.throughSeq ?? 0
    if (afterSeq > 0) {
      // 即使检查点恰好位于目标水位，也要检查锚点事实的格式和索引。
      readSqliteEventPage(
        db,
        scope,
        { threadId, afterSeq: afterSeq - 1, throughSeq: afterSeq },
        1,
      )
    }
    for (const fact of iterateSqliteEventWindow(
      db,
      scope,
      { threadId, afterSeq, throughSeq },
      maximum,
    )) {
      state = projectSqliteCheckpoint(projector, state, fact)
    }
    if ((state?.snapshot.throughSeq ?? 0) !== throughSeq)
      throw new Error('SQLite 历史投影未到达固定边界')
    return state
  }

  return (input) =>
    context.run(() => {
      const params = HistoryReadParamsSchema.parse(input)
      const { threadId } = params
      const current = readSqliteThreadSnapshot(db, scope, threadId)
      if (current === null) throw new Error('SQLite 历史 Thread 不存在或已失效')
      const page = cursor.page(scope, params, version, current.throughSeq)
      const { throughSeq, afterCreatedSeq } = page
      if (throughSeq > current.throughSeq)
        throw new Error('SQLite 历史边界超出当前 Thread 投影水位')

      const state = replayHistory(threadId, throughSeq)
      if (
        state !== null &&
        throughSeq === current.throughSeq &&
        !isDeepStrictEqual(state.snapshot, current)
      )
        throw new Error('SQLite 历史投影与当前 Thread 快照不一致')

      const history = state?.items ?? []
      // 续页从上一页末项之后开始，水位内找不到原位置时明确失败。
      const start =
        afterCreatedSeq === 0
          ? 0
          : history.findIndex((item) => item.createdSeq === afterCreatedSeq) + 1
      if (afterCreatedSeq !== 0 && (start === 0 || start === history.length))
        throw new Error('SQLite 历史游标位置已不可读')
      const limit = Math.min(params.limit ?? maximum, maximum)
      const end = start + Math.min(limit, history.length - start)
      const items = history.slice(start, end)
      const last = items.at(-1)
      return HistoryReadResultSchema.parse({
        profileId: current.thread.profileId,
        threadId,
        throughSeq,
        items,
        nextCursor:
          last !== undefined && end < history.length
            ? page.next(last.createdSeq)
            : null,
      })
    })
}
