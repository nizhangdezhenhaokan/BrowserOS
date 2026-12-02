import type { SqliteStorageOptions } from '../api'
import { createSqliteEventReader, createSqliteEventStore } from './event-store'
import {
  createSqliteHistoryCursor,
  createSqliteThreadListCursor,
} from './pagination-cursor'
import { createSqliteHistoryQuery } from './queries/history-query'
import {
  createSqliteAdmissionReader,
  createSqliteAdmissionRepository,
} from './repositories/admission-repository'
import {
  createSqliteApprovalReader,
  createSqliteApprovalRepository,
} from './repositories/approval-repository'
import {
  createSqliteCheckpointReader,
  createSqliteCheckpointRepository,
} from './repositories/checkpoint-repository'
import {
  createSqliteContextCompactionReader,
  createSqliteContextCompactionRepository,
} from './repositories/context-compaction-repository'
import {
  createSqliteDelegationReader,
  createSqliteDelegationRepository,
} from './repositories/delegation-repository'
import {
  createSqliteExpertTaskReader,
  createSqliteExpertTaskRepository,
} from './repositories/expert-task-repository'
import {
  createSqliteItemReader,
  createSqliteItemRepository,
  readSqliteItems,
} from './repositories/item-repository'
import {
  createSqliteModelAttemptReader,
  createSqliteModelAttemptRepository,
} from './repositories/model-attempt-repository'
import {
  createSqliteThreadReader,
  createSqliteThreadRepository,
  readSqliteThreadSnapshot,
} from './repositories/thread-repository'
import {
  createSqliteToolInvocationReader,
  createSqliteToolInvocationRepository,
} from './repositories/tool-invocation-repository'
import {
  createSqliteTurnReader,
  createSqliteTurnRepository,
  readSqliteTurn,
} from './repositories/turn-repository'
import type { createSqliteUnitOfWork } from './unit-of-work'
import type { createSqliteCommitValidator } from './validate-commit'

type Views = Pick<
  Parameters<typeof createSqliteUnitOfWork>[0],
  'createReadView' | 'createWriteView'
>

/** 同一实例共用游标签名器，每次借用在实际事务上下文内创建仓储。 */
export function createSqliteRepositoryViews(
  {
    projector,
    now,
    nextEventId,
    limits,
  }: Pick<SqliteStorageOptions, 'projector' | 'now' | 'nextEventId' | 'limits'>,
  createValidator: typeof createSqliteCommitValidator,
  cursorClock?: () => number,
): Views {
  const { maxPageSize } = limits
  const eventOptions = { now, nextEventId, limits }
  const threadOptions = {
    maxPageSize,
    listCursor: createSqliteThreadListCursor(cursorClock),
  }
  const historyOptions = {
    projector,
    cursor: createSqliteHistoryCursor(cursorClock),
    maxPageSize,
  }
  return {
    createReadView: (db, scope, context) => ({
      projectorVersion: projector.version,
      events: createSqliteEventReader(db, scope, context, maxPageSize),
      threads: createSqliteThreadReader(db, scope, context, threadOptions),
      turns: createSqliteTurnReader(db, scope, context),
      items: {
        ...createSqliteItemReader(db, scope, context),
        history: createSqliteHistoryQuery(db, scope, context, historyOptions),
      },
      admissions: createSqliteAdmissionReader(db, scope, context),
      delegations: createSqliteDelegationReader(db, scope, context),
      expertTasks: createSqliteExpertTaskReader(db, scope, context),
      modelAttempts: createSqliteModelAttemptReader(db, scope, context),
      contextCompactions: createSqliteContextCompactionReader(
        db,
        scope,
        context,
      ),
      // 私有账本与现有仓储共用快照和已解析的访问范围。
      toolInvocations: createSqliteToolInvocationReader(db, scope, context),
      toolApprovals: createSqliteApprovalReader(db, scope, context),
      checkpoints: createSqliteCheckpointReader(db, scope, context),
    }),
    createWriteView: (db, scope, context) => {
      const validator = createValidator(
        db,
        scope,
        context,
        projector,
        maxPageSize,
      )
      const writeContext = validator.context
      const { events, appendedEvents } = createSqliteEventStore(
        db,
        scope,
        writeContext,
        eventOptions,
      )
      return {
        transaction: {
          readTurnProjection: (threadId, turnId) =>
            context.run(() => {
              const snapshot = readSqliteThreadSnapshot(db, scope, threadId)
              if (!snapshot) throw new Error('SQLite 写入投影缺少 Thread')
              const ids = new Set([turnId])
              if (snapshot.activeTurnId !== null) ids.add(snapshot.activeTurnId)
              const turns = [...ids].flatMap(
                (id) => readSqliteTurn(db, scope, threadId, id) ?? [],
              )
              return {
                turns,
                items: readSqliteItems(db, scope, threadId, turnId),
              }
            }),
          projectorVersion: projector.version,
          events,
          threads: createSqliteThreadRepository(
            db,
            scope,
            writeContext,
            threadOptions,
          ),
          turns: createSqliteTurnRepository(db, scope, writeContext),
          items: {
            ...createSqliteItemRepository(db, scope, writeContext, {
              appendedEvents,
              projectItemEvent: projector.projectItemEvent,
            }),
            history: createSqliteHistoryQuery(
              db,
              scope,
              writeContext,
              historyOptions,
            ),
          },
          admissions: createSqliteAdmissionRepository(
            db,
            scope,
            writeContext,
            appendedEvents,
          ),
          delegations: createSqliteDelegationReader(db, scope, writeContext),
          expertTasks: createSqliteExpertTaskReader(db, scope, writeContext),
          writeExpertTasks: createSqliteExpertTaskRepository(
            db,
            scope,
            writeContext,
          ),
          insertLocalDelegation: createSqliteDelegationRepository(
            db,
            scope,
            writeContext,
            validator.recordDelegation,
          ),
          // 模型记录共用原连接和访问范围，保持私有写入独立于公共投影。
          modelAttempts: createSqliteModelAttemptRepository(
            db,
            scope,
            writeContext,
          ),
          contextCompactions: createSqliteContextCompactionRepository(
            db,
            scope,
            writeContext,
          ),
          toolInvocations: createSqliteToolInvocationRepository(
            db,
            scope,
            writeContext,
          ),
          toolApprovals: createSqliteApprovalRepository(
            db,
            scope,
            writeContext,
            appendedEvents,
          ),
          checkpoints: createSqliteCheckpointRepository(
            db,
            scope,
            writeContext,
            projector.version,
          ),
        },
        validateCommit: () => validator.validateCommit(appendedEvents()),
      }
    },
  }
}
