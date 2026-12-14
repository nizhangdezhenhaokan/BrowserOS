import type {
  PersistenceReadView,
  PersistenceTransaction,
  ThreadProjectionCheckpoint,
} from '@browseros/harness-core-api/ports/persistence'
import {
  type ThreadItem,
  ThreadItemSchema,
} from '@browseros/harness-protocol/app/item'
import { ThreadEventSeqSchema } from '@browseros/harness-protocol/events/envelope'
import { HARNESS_LIFECYCLE_EVENT_TYPES } from '@browseros/harness-protocol/events/lifecycle'
import type { StorageProjector } from '../../api'
import { type SqliteAccessScope, sqliteIdentity } from '../access-scope'
import type { LeasedDatabase } from '../connection-lease'
import type { createSqliteEventStore } from '../event-store'
import {
  requireSqliteSync,
  type SqliteTransactionContext,
  type SqliteWriteTransactionContext,
} from '../transaction-context'

type ItemRead = Omit<PersistenceReadView['items'], 'history'>
type ItemWrite = Omit<PersistenceTransaction['items'], 'history'>
type AppendedEvents = ReturnType<
  typeof createSqliteEventStore
>['appendedEvents']
type ItemFact = Parameters<StorageProjector['projectItemEvent']>[1]

interface ItemRepositoryOptions
  extends Pick<StorageProjector, 'projectItemEvent'> {
  /** 与此仓储使用同一写事务的事件追加批次。 */
  readonly appendedEvents: AppendedEvents
}

interface ItemRow {
  readonly profile_id: string
  readonly thread_id: string
  readonly item_id: string
  readonly turn_id: string | null
  readonly created_seq: bigint
  readonly last_seq: bigint
  readonly item_json: string
}

const itemSelection = `SELECT profile_id, thread_id, item_id, turn_id,
         created_seq, last_seq, item_json FROM harness_items`

/** 从授权复合键读取当前投影，索引列须与已校验的 JSON 一致。 */
export function findItem(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  threadId: string,
  itemId: string,
): ThreadItem | null {
  const filter = scope.whereThread(threadId)
  const row = db
    .query<ItemRow, string[]>(
      `${itemSelection} WHERE ${filter.sql} AND item_id COLLATE BINARY = ?`,
    )
    .get(...filter.bindings, sqliteIdentity(itemId))
  return row === null ? null : decodeItem(row)
}

function decodeItem(row: ItemRow): ThreadItem {
  const item = ThreadItemSchema.parse(JSON.parse(row.item_json))
  if (
    item.profileId !== row.profile_id ||
    item.threadId !== row.thread_id ||
    item.itemId !== row.item_id ||
    (item.turnId === null ? null : sqliteIdentity(item.turnId)) !==
      row.turn_id ||
    BigInt(item.createdSeq) !== row.created_seq ||
    BigInt(item.lastSeq) !== row.last_seq
  )
    throw new Error('SQLite Item JSON 与索引列不一致')
  if (item.createdSeq < 2)
    throw new Error('SQLite Item 创建不能占用 Thread 创建序号')
  return item
}

/** 按创建顺序读取指定 Turn 或完整 Thread，沿用点查的行校验。 */
export function readSqliteItems(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  threadId: string,
  turnId?: string,
): readonly ThreadItem[] {
  const filter = scope.whereThread(threadId)
  return db
    .query<ItemRow, string[]>(
      `${itemSelection} WHERE ${filter.sql} ${turnId === undefined ? '' : 'AND turn_id = ?'} ORDER BY created_seq`,
    )
    .all(
      ...filter.bindings,
      ...(turnId === undefined ? [] : [sqliteIdentity(turnId)]),
    )
    .map(decodeItem)
}

/** 编排证据取指定 Turn 最后一条已完成的公开助手文本。 */
export function readLastAssistantMessage(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  threadId: string,
  turnId: string,
) {
  const filter = scope.whereThread(threadId)
  const row = db
    .query<ItemRow, string[]>(`
    ${itemSelection} WHERE ${filter.sql} AND turn_id = ?
      AND json_extract(item_json, '$.payload.type') = 'assistant_message'
      AND json_extract(item_json, '$.payload.status') = 'completed'
    ORDER BY created_seq DESC LIMIT 1
  `)
    .get(...filter.bindings, sqliteIdentity(turnId))
  if (!row) return null
  const item = decodeItem(row)
  if (
    item.payload.type !== 'assistant_message' ||
    item.payload.status !== 'completed'
  )
    throw new Error('助手消息投影无效')
  return { itemId: item.itemId, itemSeq: item.lastSeq, text: item.payload.text }
}

/** 调用方先核验正常提交事实或同一写事务内的完整回放结果。 */
export function insertSqliteItemRow(
  db: LeasedDatabase,
  item: ThreadProjectionCheckpoint['items'][number],
  json: string,
) {
  db.query(
    `INSERT INTO harness_items
          (profile_id, thread_id, item_id, turn_id, created_seq, last_seq, item_json)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    item.profileId,
    item.threadId,
    sqliteIdentity(item.itemId),
    item.turnId === null ? null : sqliteIdentity(item.turnId),
    item.createdSeq,
    item.lastSeq,
    json,
  )
}

function isItemFact(
  event: ReturnType<AppendedEvents>[number],
): event is ItemFact {
  switch (event.type) {
    case HARNESS_LIFECYCLE_EVENT_TYPES.ITEM_CREATED:
    case HARNESS_LIFECYCLE_EVENT_TYPES.ITEM_UPDATED:
    case HARNESS_LIFECYCLE_EVENT_TYPES.ITEM_TEXT_DELTA:
    case HARNESS_LIFECYCLE_EVENT_TYPES.ITEM_COMPLETED:
      return true
    default:
      return false
  }
}

/** 重放本次追加的目标 Item 事实，复用 Core 的增量和载荷规则核对待写快照。 */
function assertProjection(
  { appendedEvents, projectItemEvent }: ItemRepositoryOptions,
  previous: ThreadItem | null,
  item: ThreadItem,
  json: string,
): void {
  let projected = previous
  const afterSeq = previous?.lastSeq ?? item.createdSeq - 1
  for (const fact of appendedEvents()) {
    if (
      !isItemFact(fact) ||
      fact.profileId !== item.profileId ||
      fact.threadId !== item.threadId ||
      fact.itemId !== item.itemId ||
      fact.seq <= afterSeq ||
      fact.seq > item.lastSeq
    )
      continue
    if ((fact.turnId ?? null) !== item.turnId)
      throw new Error('SQLite Item 事实与 Turn 归属不一致')
    if (
      projected === null &&
      (fact.type !== HARNESS_LIFECYCLE_EVENT_TYPES.ITEM_CREATED ||
        fact.seq !== item.createdSeq)
    )
      throw new Error('SQLite Item 缺少匹配的创建事实')
    projected = ThreadItemSchema.parse(
      requireSqliteSync(
        projectItemEvent(projected, fact),
        'SQLite Item 投影器必须同步返回',
      ),
    )
    if (projected.lastSeq !== fact.seq)
      throw new Error('SQLite Item 投影水位与事实不一致')
  }
  if (projected === null || JSON.stringify(projected) !== json)
    throw new Error('SQLite Item 投影与本事务追加的事实不一致')
}

/** 点查当前投影，同一快照可定位原 Turn 的最终助手正文。 */
export function createSqliteItemReader(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
): ItemRead {
  return Object.freeze<ItemRead>({
    read: (threadId, itemId) =>
      context.run(() => findItem(db, scope, threadId, itemId)),
    lastCompletedAssistant: (threadId, turnId) =>
      context.run(() => readLastAssistantMessage(db, scope, threadId, turnId)),
  })
}

/** 在共享事务内保存 Core 投影，固定创建身份并按旧 lastSeq 比较更新。 */
export function createSqliteItemRepository(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteWriteTransactionContext,
  options: ItemRepositoryOptions,
): ItemWrite {
  return Object.freeze<ItemWrite>({
    ...createSqliteItemReader(db, scope, context),
    insert: (input) =>
      context.run(() => {
        const item = ThreadItemSchema.parse(input)
        scope.assertThreadWrite(item.profileId, item.threadId)
        const turnId = item.turnId === null ? null : sqliteIdentity(item.turnId)
        if (turnId !== null) {
          const filter = scope.whereThread(item.threadId)
          const accepted = db
            .query<{ accepted_seq: bigint }, string[]>(
              `SELECT accepted_seq FROM harness_turns
           WHERE ${filter.sql} AND turn_id COLLATE BINARY = ?`,
            )
            .get(...filter.bindings, turnId)
          if (
            accepted === null ||
            accepted.accepted_seq >= BigInt(item.createdSeq)
          )
            throw new Error('SQLite Item 必须关联同一范围内先接纳的 Turn')
        }
        const json = JSON.stringify(item)
        assertProjection(options, null, item, json)
        context.recordRows(item.threadId, item.turnId, item.itemId)
        insertSqliteItemRow(db, item, json)
      }),
    save: (input, expectedLastSeq) =>
      context.run(() => {
        const item = ThreadItemSchema.parse(input)
        scope.assertThreadWrite(item.profileId, item.threadId)
        const expected = ThreadEventSeqSchema.parse(expectedLastSeq)
        const previous = findItem(db, scope, item.threadId, item.itemId)
        if (previous === null || previous.lastSeq !== expected)
          throw new Error('SQLite Item 不存在或旧 lastSeq 不一致')
        if (item.lastSeq <= expected)
          throw new Error('SQLite Item lastSeq 必须推进')
        if (
          item.turnId !== previous.turnId ||
          item.createdSeq !== previous.createdSeq ||
          item.createdAt !== previous.createdAt
        )
          throw new Error('SQLite Item 创建字段不能改写')
        const json = JSON.stringify(item)
        assertProjection(options, previous, item, json)
        const filter = scope.whereThread(item.threadId)
        context.recordRows(item.threadId, item.turnId, item.itemId)
        const { changes } = db
          .query(
            `UPDATE harness_items SET last_seq = ?, item_json = ?
         WHERE ${filter.sql} AND item_id COLLATE BINARY = ? AND last_seq = ?`,
          )
          .run(item.lastSeq, json, ...filter.bindings, item.itemId, expected)
        if (changes !== 1) throw new Error('SQLite Item 旧 lastSeq 不一致')
      }),
  })
}
