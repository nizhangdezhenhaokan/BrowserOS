/** 事件、仓储及历史查询共用的真实 SQLite 测试装配。 */
import {
  CORE_PROJECTOR_VERSION,
  projectEvent,
} from '../../../core/src/events/project-event'
import { projectItemEvent } from '../../../core/src/events/projectors/item-projector'
import type { SqliteStorageOptions } from '../../src/api'
import { openSqliteConnection } from '../../src/sqlite/connection'
import { createConnectionLease } from '../../src/sqlite/connection-lease'
import { acquireSqliteHostOwnership } from '../../src/sqlite/host-ownership'
import { migrateSqliteStorage } from '../../src/sqlite/migrate'
import { createSqliteRepositoryViews } from '../../src/sqlite/repository-views'
import { createSqliteUnitOfWork } from '../../src/sqlite/unit-of-work'
import { createSqliteCommitValidator } from '../../src/sqlite/validate-commit'

interface TestOptions
  extends Pick<SqliteStorageOptions, 'hostEpoch' | 'resolveAccess'>,
    Partial<Pick<SqliteStorageOptions, 'now' | 'nextEventId'>> {
  readonly path?: string
  readonly maxPageSize?: number
  readonly maxEventsPerWrite?: number
  readonly cursorClock?: () => number
  /** 验证 JavaScript 接线违反同步投影契约时的事务收尾。 */
  readonly projectItemEvent?: SqliteStorageOptions['projector']['projectItemEvent']
  /** 单仓储用例可只验证自身约束，组合验证启用完整提交检查。 */
  readonly validateCommits?: boolean
}

export async function openThreadEventStorage({
  hostEpoch,
  resolveAccess,
  path = ':memory:',
  now = () => '2026-11-19T00:00:00.123Z',
  nextEventId,
  maxPageSize = 2,
  maxEventsPerWrite = 8,
  cursorClock,
  projectItemEvent: itemProjector = projectItemEvent,
  validateCommits = false,
}: TestOptions) {
  const connection = await openSqliteConnection({
    path,
    journalMode: 'wal',
    busyTimeoutMs: 0,
  })
  try {
    const { db } = connection
    migrateSqliteStorage(connection)
    const hostOwnership = await acquireSqliteHostOwnership(
      connection,
      hostEpoch,
    )
    const lease = createConnectionLease(connection, 2)
    let next = 0
    const views = createSqliteRepositoryViews(
      {
        now,
        nextEventId: nextEventId ?? (() => `event-${++next}`),
        limits: { maxPageSize, maxEventsPerWrite, maxPendingOperations: 2 },
        projector: {
          version: CORE_PROJECTOR_VERSION,
          projectEvent,
          projectItemEvent: itemProjector,
        },
      },
      validateCommits
        ? createSqliteCommitValidator
        : (_db, _scope, context) => ({
            context: {
              run: context.run,
              recordWrite: () => {},
              recordRows: () => {},
              recordToolInvocation: () => {},
            },
            recordDelegation() {
              throw new Error('测试替身不接纳委派')
            },
            validateCommit: (batch) => batch,
          }),
      cursorClock,
    )
    const persistence = createSqliteUnitOfWork({
      lease,
      hostOwnership,
      resolveAccess,
      ...views,
    })
    return {
      db,
      ...persistence,
      async close() {
        await lease.stopAndDrain()
        try {
          if (db.inTransaction) db.query('ROLLBACK').run()
          hostOwnership.release()
        } finally {
          connection.close()
        }
      },
    }
  } catch (error) {
    connection.close()
    throw error
  }
}
