import type {
  PersistenceReadView,
  PersistenceTransaction,
} from '@browseros/harness-core-api/ports/persistence'
import {
  isTerminalTurnStatus,
  type Turn,
  TurnSchema,
  TurnSnapshotSchema,
  TurnStatusSchema,
} from '@browseros/harness-protocol/app/turn'
import { TurnCreatedEventSchema } from '@browseros/harness-protocol/events/lifecycle'
import type { StartupTurnCursor, StartupTurnTarget } from '../../api'
import { type SqliteAccessScope, sqliteIdentity } from '../access-scope'
import type { LeasedDatabase } from '../connection-lease'
import type {
  SqliteTransactionContext,
  SqliteWriteTransactionContext,
} from '../transaction-context'

import { directoryFilter, rootAdmissionProof } from './thread-repository'

interface TurnRow {
  readonly thread_id: string
  readonly turn_id: string
  readonly client_request_id: string
  readonly accepted_seq: bigint
  readonly status: string
  readonly turn_json: string
  readonly through_seq: bigint | null
}

const turnSelection = `SELECT u.thread_id, u.turn_id, u.client_request_id,
         u.accepted_seq, u.status, u.turn_json, t.through_seq
  FROM harness_turns AS u
  LEFT JOIN harness_threads AS t
    ON t.profile_id = u.profile_id AND t.thread_id = u.thread_id`

/** 复用每个 Profile/Thread 至多一条非终态 Turn 的部分索引。 */
export function scanSqliteStartupTurns(
  db: LeasedDatabase,
  after: StartupTurnCursor | undefined,
  limit: number,
) {
  const position = after
    ? [sqliteIdentity(after.profileId), sqliteIdentity(after.threadId)]
    : []
  const rows = db
    .query<StartupTurnTarget, (string | bigint)[]>(`
    SELECT profile_id AS profileId, thread_id AS threadId, turn_id AS turnId, client_request_id AS clientRequestId
    FROM harness_turns
    WHERE status IN ('created', 'running', 'waiting_approval', 'waiting_remote', 'cancelling')
    ${after ? 'AND (profile_id, thread_id) > (?, ?)' : ''}
    ORDER BY profile_id, thread_id LIMIT ?`)
    .all(...position, BigInt(limit) + 1n)
  const last = rows.length > limit ? rows[limit - 1] : undefined
  return {
    targets: rows.slice(0, limit),
    next: last ? { profileId: last.profileId, threadId: last.threadId } : null,
  }
}

/** 用现有范围绑定精确定位 Turn，同时取得所属 Thread 的投影水位。 */
function findTurn(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  threadId: string,
  turnId: string,
): TurnRow | null {
  const access = scope.threadAccess
  if (
    access.type === 'root-turn' &&
    (access.threadId !== threadId || access.turnId !== turnId)
  )
    return null
  const filter =
    access.type === 'root-turn'
      ? directoryFilter(scope)
      : scope.whereThread(threadId, 'u')
  return db
    .query<TurnRow, (string | bigint)[]>(
      `${turnSelection} WHERE ${filter.sql} AND u.turn_id COLLATE BINARY = ?`,
    )
    .get(...filter.bindings, sqliteIdentity(turnId))
}

/** 持久 JSON 与用于定位、去重和状态比较的列必须一致。 */
function decodeTurn(row: TurnRow): Turn {
  if (row.through_seq === null)
    throw new Error('SQLite Turn 缺少所属 Thread 投影')
  const turn = TurnSchema.parse(JSON.parse(row.turn_json))
  if (
    turn.threadId !== row.thread_id ||
    turn.turnId !== row.turn_id ||
    sqliteIdentity(turn.clientRequestId) !== row.client_request_id ||
    BigInt(turn.acceptedSeq) !== row.accepted_seq ||
    turn.status !== row.status
  )
    throw new Error('SQLite Turn JSON 与索引列不一致')
  if (turn.acceptedSeq < 2)
    throw new Error('SQLite Turn 接纳不能占用 Thread 创建序号')
  return turn
}

/** 提交检查只取事件或仓储写入涉及的 Turn 行。 */
export function readSqliteTurn(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  threadId: string,
  turnId: string,
) {
  const row = findTurn(db, scope, threadId, turnId)
  return row === null ? null : decodeTurn(row)
}

/** 提交检查读取同一 Thread 的完整 Turn 投影，按接纳位置恢复其顺序。 */
export function readSqliteTurns(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  threadId: string,
): readonly Turn[] {
  const filter = scope.whereThread(threadId, 'u')
  return db
    .query<TurnRow, string[]>(
      `${turnSelection} WHERE ${filter.sql} ORDER BY u.accepted_seq`,
    )
    .all(...filter.bindings)
    .map(decodeTurn)
}

/** 接纳外键核对事实存在，协议 Schema 进一步核对类型和完整接纳投影。 */
function assertCreatedFact(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  turn: Turn,
  json: string,
): void {
  const filter = scope.whereThread(turn.threadId)
  const row = db
    .query<
      { event_id: string; schema_version: bigint; event_json: string },
      (string | number)[]
    >(
      `SELECT event_id, schema_version, event_json FROM harness_events
     WHERE ${filter.sql} AND seq = ?`,
    )
    .get(...filter.bindings, turn.acceptedSeq)
  if (row === null) throw new Error('SQLite Turn 缺少接纳事实')
  const event = TurnCreatedEventSchema.parse(JSON.parse(row.event_json))
  if (
    event.profileId !== scope.scope.principal.profileId ||
    event.seq !== turn.acceptedSeq ||
    event.eventId !== row.event_id ||
    BigInt(event.schemaVersion) !== row.schema_version ||
    JSON.stringify(event.payload.turn) !== json
  )
    throw new Error('SQLite Turn 与接纳事实不一致')
}

/** 读视图与写视图返回同一格式的公共 Turn 快照。 */
export function createSqliteTurnReader(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
): PersistenceReadView['turns'] {
  return Object.freeze<PersistenceReadView['turns']>({
    locate: (threadId, throughSeq) =>
      context.run(() => {
        const access = scope.threadAccess
        if (
          access.type !== 'root-locator' ||
          access.threadId !== threadId ||
          access.throughSeq !== throughSeq
        )
          throw new Error('未授权的执行定位')
        const filter = directoryFilter(scope)
        const row = db
          .query<{ turnId: string; acceptedSeq: bigint }, (string | bigint)[]>(`
        SELECT r.turn_id turnId,r.accepted_seq acceptedSeq
        FROM harness_threads AS t
        JOIN harness_turns AS r ON r.profile_id=t.profile_id AND r.thread_id=t.thread_id
        JOIN harness_admissions AS a ON a.profile_id=r.profile_id AND a.thread_id=r.thread_id
          AND a.client_request_id=r.client_request_id
        WHERE ${filter.sql} AND t.thread_id=? AND t.through_seq>=? AND r.accepted_seq<=?
          ${rootAdmissionProof}
        ORDER BY r.accepted_seq DESC LIMIT 1`)
          .get(
            ...filter.bindings,
            threadId,
            BigInt(throughSeq),
            BigInt(throughSeq),
            scope.scope.principal.subjectId,
          )
        return row
          ? {
              threadId,
              turnId: row.turnId,
              acceptedSeq: Number(row.acceptedSeq),
            }
          : null
      }),
    read: (threadId, turnId) =>
      context.run(() => {
        const row = findTurn(db, scope, threadId, turnId)
        if (row === null) return null
        return TurnSnapshotSchema.parse({
          turn: decodeTurn(row),
          throughSeq: Number(row.through_seq),
        })
      }),
  })
}

/** 复用调用方事务，保存 Core 已计算的 Turn，接纳记录及槽位仍由同事务装配。 */
export function createSqliteTurnRepository(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteWriteTransactionContext,
): PersistenceTransaction['turns'] {
  const { profileId } = scope.scope.principal
  return Object.freeze<PersistenceTransaction['turns']>({
    ...createSqliteTurnReader(db, scope, context),
    insert: (input) =>
      context.run(() => {
        const turn = TurnSchema.parse(input)
        scope.assertThreadWrite(profileId, turn.threadId)
        if (turn.status !== 'created')
          throw new Error('SQLite 只能插入 created Turn')
        const turnId = sqliteIdentity(turn.turnId)
        const requestId = sqliteIdentity(turn.clientRequestId)
        const json = JSON.stringify(turn)
        assertCreatedFact(db, scope, turn, json)
        context.recordRows(turn.threadId, turn.turnId)
        db.query(
          `INSERT INTO harness_turns
            (profile_id, thread_id, turn_id, client_request_id, accepted_seq, status, turn_json)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          profileId,
          turn.threadId,
          turnId,
          requestId,
          turn.acceptedSeq,
          turn.status,
          json,
        )
      }),
    save: (input, expectedStatus) =>
      context.run(() => {
        const turn = TurnSchema.parse(input)
        scope.assertThreadWrite(profileId, turn.threadId)
        const expected = TurnStatusSchema.parse(expectedStatus)
        const row = findTurn(db, scope, turn.threadId, turn.turnId)
        if (row === null || row.status !== expected)
          throw new Error('SQLite Turn 不存在或旧状态不一致')
        const previous = decodeTurn(row)
        if (isTerminalTurnStatus(previous.status))
          throw new Error('SQLite Turn 终态不能更新')
        if (
          turn.clientRequestId !== previous.clientRequestId ||
          turn.acceptedSeq !== previous.acceptedSeq ||
          turn.driver !== previous.driver ||
          turn.createdAt !== previous.createdAt
        )
          throw new Error('SQLite Turn 接纳字段不能改写')

        // 沿用 Codex 的旧状态写入门槛，身份和接纳位置不参与更新。
        const filter = scope.whereThread(turn.threadId)
        context.recordRows(turn.threadId, turn.turnId)
        const { changes } = db
          .query(
            `UPDATE harness_turns SET status = ?, turn_json = ?
           WHERE ${filter.sql} AND turn_id COLLATE BINARY = ? AND status = ?`,
          )
          .run(
            turn.status,
            JSON.stringify(turn),
            ...filter.bindings,
            turn.turnId,
            expected,
          )
        if (changes !== 1) throw new Error('SQLite Turn 旧状态不一致')
      }),
  })
}
