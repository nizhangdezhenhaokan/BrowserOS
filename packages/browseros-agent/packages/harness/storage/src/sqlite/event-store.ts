import type {
  PersistenceEventPosition,
  PersistenceReadView,
  PersistenceTransaction,
} from '@browseros/harness-core-api/ports/persistence'
import { PaginationLimitSchema } from '@browseros/harness-protocol/app/common'
import {
  EventsReadParamsSchema,
  type EventsReadResult,
  EventsReadResultSchema,
} from '@browseros/harness-protocol/app/event-stream'
import {
  EventTimestampSchema,
  HARNESS_EVENT_SCHEMA_VERSION,
  ThreadEventCursorSchema,
  ThreadEventSeqSchema,
} from '@browseros/harness-protocol/events/envelope'
import { HarnessLifecycleEventSchema } from '@browseros/harness-protocol/events/lifecycle'
import { JsonValueSchema } from '@browseros/harness-protocol/rpc/schema'
import type { SqliteStorageLimits, SqliteStorageOptions } from '../api'
import { type SqliteAccessScope, sqliteIdentity } from './access-scope'
import type { LeasedDatabase } from './connection-lease'
import {
  requireSqliteSync,
  type SqliteTransactionContext,
  type SqliteWriteTransactionContext,
} from './transaction-context'

type ReadEvents = PersistenceReadView['events']
type WriteEvents = PersistenceTransaction['events']
type AppendedEvent = Awaited<ReturnType<WriteEvents['append']>>
type EventRow = {
  readonly seq: bigint
  readonly event_id: string
  readonly schema_version: bigint
  readonly event_json: string
}

interface EventStoreOptions
  extends Pick<SqliteStorageOptions, 'now' | 'nextEventId'> {
  readonly limits: Pick<
    SqliteStorageLimits,
    'maxPageSize' | 'maxEventsPerWrite'
  >
}

/** 日志头来自事件表，写事务可见暂存事实。投影水位由 Thread 仓储单独维护。 */
export function readSqliteEventHead(
  db: LeasedDatabase,
  filter: ReturnType<SqliteAccessScope['whereThread']>,
): number {
  const row = db
    .query<{ seq: bigint }, string[]>(
      `SELECT seq FROM harness_events WHERE ${filter.sql} ORDER BY seq DESC LIMIT 1`,
    )
    .get(...filter.bindings)
  return row === null ? 0 : ThreadEventSeqSchema.parse(Number(row.seq))
}

/** 读视图和提交检查共用固定窗口的 SQL 与事实校验。 */
export function readSqliteEventPage(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  input: Parameters<ReadEvents['read']>[0],
  maximum: SqliteStorageLimits['maxPageSize'],
): EventsReadResult {
  const {
    threadId,
    afterSeq,
    limit,
    throughSeq: requestedEnd,
  } = EventsReadParamsSchema.parse(input)
  const filter = scope.whereThread(threadId)
  const head = readSqliteEventHead(db, filter)
  const throughSeq = requestedEnd ?? head
  if (afterSeq > throughSeq || throughSeq > head)
    throw new RangeError('SQLite 事件读取边界超出当前日志')

  // 序号连续，页末和下一页起点可直接由固定窗口算出。
  const count = Math.min(throughSeq - afterSeq, limit ?? maximum, maximum)
  const lastSeq = afterSeq + count
  const rows =
    count === 0
      ? []
      : db
          .query<EventRow, (string | number)[]>(
            `SELECT seq, event_id, schema_version, event_json FROM harness_events
       WHERE ${filter.sql} AND seq > ? AND seq <= ? ORDER BY seq LIMIT ?`,
          )
          .all(...filter.bindings, afterSeq, throughSeq, count)
  if (rows.length !== count) throw new Error('SQLite 事件日志缺少窗口内的事实')
  const page = EventsReadResultSchema.parse({
    profileId: scope.scope.principal.profileId,
    threadId,
    afterSeq,
    throughSeq,
    events: rows.map((row, index) => {
      if (row.seq !== BigInt(afterSeq + index + 1))
        throw new Error('SQLite 事件日志序号不连续')
      if (row.schema_version !== BigInt(HARNESS_EVENT_SCHEMA_VERSION))
        throw new Error('SQLite 事件使用了不支持的格式版本')
      return JSON.parse(row.event_json)
    }),
    nextAfterSeq: lastSeq < throughSeq ? lastSeq : null,
  })
  for (const [index, event] of page.events.entries()) {
    const row = rows[index]
    if (!row || BigInt(event.seq) !== row.seq || event.eventId !== row.event_id)
      throw new Error('SQLite 事件 JSON 与索引列不一致')
  }
  return page
}

/** 在同一事务内迭代已固定的事件窗口，供投影回放逐页读取。 */
export function* iterateSqliteEventWindow(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  window: Required<
    Pick<
      Parameters<ReadEvents['read']>[0],
      'threadId' | 'afterSeq' | 'throughSeq'
    >
  >,
  maxPageSize: SqliteStorageLimits['maxPageSize'],
): Iterable<AppendedEvent> {
  let afterSeq = window.afterSeq
  while (afterSeq < window.throughSeq) {
    const page = readSqliteEventPage(
      db,
      scope,
      { ...window, afterSeq },
      maxPageSize,
    )
    yield* page.events
    if (page.nextAfterSeq === null) return
    afterSeq = page.nextAfterSeq
  }
}

/** 事务里只返回完整的固定窗口页，旧窗口可在下次租用中继续读取。 */
export function createSqliteEventReader(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
  maxPageSize: SqliteStorageLimits['maxPageSize'],
): ReadEvents {
  const maximum = PaginationLimitSchema.parse(maxPageSize)
  return Object.freeze<ReadEvents>({
    read: (input) =>
      context.run(() => readSqliteEventPage(db, scope, input, maximum)),
  })
}

/** 冻结已校验的 JSON 副本，避免回调篡改暂存批次或影响提交检查。 */
function freezeEvent(event: AppendedEvent): void {
  const pending: object[] = [event]
  for (let value = pending.pop(); value !== undefined; value = pending.pop()) {
    for (const child of Object.values(value)) {
      if (typeof child === 'object' && child !== null) pending.push(child)
    }
    Object.freeze(value)
  }
}

/** 每个写事务装配一次，暂存批次供同一连接上的提交检查读取。 */
export function createSqliteEventStore(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteWriteTransactionContext,
  { now, nextEventId, limits }: EventStoreOptions,
) {
  const { read } = createSqliteEventReader(
    db,
    scope,
    context,
    limits.maxPageSize,
  )
  const maximum = PaginationLimitSchema.parse(limits.maxEventsPerWrite)
  const appended: AppendedEvent[] = []
  let appending = false

  const append: WriteEvents['append'] = (
    threadId,
    expectedThroughSeq,
    create,
  ) =>
    context.run(() => {
      if (appending) throw new Error('SQLite 事件追加不能重入')
      appending = true
      try {
        const profileId = scope.scope.principal.profileId
        scope.assertThreadWrite(profileId, threadId)
        if (appended.length >= maximum)
          throw new RangeError('SQLite 写事务追加事件数已达上限')
        const expected = ThreadEventCursorSchema.parse(expectedThroughSeq)
        const head = readSqliteEventHead(db, scope.whereThread(threadId))
        if (expected !== head)
          throw new Error('SQLite 事件日志头与预期序号不一致')
        const seq = ThreadEventSeqSchema.parse(head + 1)
        context.recordWrite(threadId)
        const position = Object.freeze<PersistenceEventPosition>({
          schemaVersion: HARNESS_EVENT_SCHEMA_VERSION,
          profileId,
          threadId,
          seq,
          eventId: sqliteIdentity(
            requireSqliteSync(nextEventId(), 'SQLite 事件标识必须同步分配'),
          ),
          occurredAt: EventTimestampSchema.parse(
            requireSqliteSync(now(), 'SQLite 时钟必须同步返回'),
          ),
        })

        const candidate = requireSqliteSync(
          create(position),
          'SQLite 事件工厂必须同步返回事实',
        )
        // 先拒绝 getter 和非 JSON，再用脱离工厂对象的 JSON 快照做业务校验与写入。
        const created = JsonValueSchema.parse(candidate)
        const event = HarnessLifecycleEventSchema.parse(
          JSON.parse(JSON.stringify(created)),
        )
        if (
          event.schemaVersion !== position.schemaVersion ||
          event.profileId !== position.profileId ||
          event.threadId !== position.threadId ||
          event.seq !== position.seq ||
          event.eventId !== position.eventId ||
          event.occurredAt !== position.occurredAt
        )
          throw new Error('SQLite 事件工厂不能改写已分配的位置')
        if (!db.inTransaction) throw new Error('SQLite 事件写事务已提前结束')

        context.recordRows(
          threadId,
          'turnId' in event ? event.turnId : undefined,
          'itemId' in event ? event.itemId : undefined,
        )
        freezeEvent(event)
        db.query(
          `INSERT INTO harness_events
             (profile_id, thread_id, seq, event_id, schema_version, event_json)
           VALUES (?, ?, ?, ?, ?, ?)`,
        ).run(
          profileId,
          threadId,
          seq,
          event.eventId,
          event.schemaVersion,
          JSON.stringify(event),
        )
        appended.push(event)
        // 工厂返回的同一 lifecycle 成员已校验并物化，保留端口的泛型返回类型。
        return event as Awaited<
          ReturnType<typeof append<ReturnType<typeof create>>>
        >
      } finally {
        appending = false
      }
    })

  const events = Object.freeze<WriteEvents>({ read, append })
  return Object.freeze({
    events,
    appendedEvents: (): readonly AppendedEvent[] =>
      Object.freeze([...appended]),
  })
}
