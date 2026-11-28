import type {
  PersistenceReadView,
  PersistenceTransaction,
  ThreadProjectionCheckpoint,
} from '@browseros/harness-core-api/ports/persistence'
import { ThreadItemSchema } from '@browseros/harness-protocol/app/item'
import { ThreadSnapshotSchema } from '@browseros/harness-protocol/app/thread'
import {
  isTerminalTurnStatus,
  TurnSnapshotSchema,
} from '@browseros/harness-protocol/app/turn'
import {
  ThreadEventCursorSchema,
  ThreadEventSeqSchema,
} from '@browseros/harness-protocol/events/envelope'
import { JsonValueSchema } from '@browseros/harness-protocol/rpc/schema'
import type { StorageProjector } from '../../api'
import { type SqliteAccessScope, sqliteIdentity } from '../access-scope'
import type { LeasedDatabase } from '../connection-lease'
import { iterateSqliteEventWindow, readSqliteEventPage } from '../event-store'
import {
  requireSqliteSync,
  type SqliteTransactionContext,
  type SqliteWriteTransactionContext,
} from '../transaction-context'

export type SqliteCheckpointProjector = Pick<
  StorageProjector,
  'version' | 'projectEvent'
>

function captureVersion(input: unknown): number {
  if (typeof input !== 'number' || !Number.isSafeInteger(input) || input < 1)
    throw new Error('SQLite 检查点投影版本必须为正安全整数')
  return input
}

/** 固定本次装配使用的投影版本和方法，同时保留方法的接收者。 */
export function captureSqliteCheckpointProjector(
  projector: SqliteCheckpointProjector,
): SqliteCheckpointProjector {
  const projectEvent = projector.projectEvent
  if (typeof projectEvent !== 'function')
    throw new TypeError('SQLite 配置 projectEvent 必须为函数')
  return Object.freeze({
    version: captureVersion(projector.version),
    projectEvent: projectEvent.bind(projector),
  })
}

/** 核对同一边界内的公开引用、创建位置和活跃槽位。 */
function assertRelations({
  snapshot,
  turns,
  items,
}: ThreadProjectionCheckpoint): void {
  const { thread, throughSeq } = snapshot
  const acceptedByTurn = new Map<string, number>()
  const requestIds = new Set<string>()
  // 序号 1 归 Thread 创建事实。
  const creationSeqs = new Set([1])
  let activeTurnId: string | null = null
  for (const turn of turns) {
    const turnId = sqliteIdentity(turn.turnId)
    const requestId = sqliteIdentity(turn.clientRequestId)
    if (
      turn.threadId !== thread.threadId ||
      turn.driver !== thread.driver ||
      acceptedByTurn.has(turnId) ||
      requestIds.has(requestId) ||
      creationSeqs.has(turn.acceptedSeq)
    )
      throw new Error('SQLite 检查点 Turn 归属、接纳序号或标识冲突')
    acceptedByTurn.set(turnId, turn.acceptedSeq)
    requestIds.add(requestId)
    creationSeqs.add(turn.acceptedSeq)
    if (!isTerminalTurnStatus(turn.status)) {
      if (activeTurnId !== null)
        throw new Error('SQLite 检查点包含多个活跃 Turn')
      activeTurnId = turnId
    }
  }
  if (activeTurnId !== snapshot.activeTurnId)
    throw new Error('SQLite 检查点活跃槽位与 Turn 不一致')

  const itemIds = new Set<string>()
  let previousCreatedSeq = 1
  for (const item of items) {
    const itemId = sqliteIdentity(item.itemId)
    if (
      item.profileId !== thread.profileId ||
      item.threadId !== thread.threadId ||
      item.createdSeq <= previousCreatedSeq ||
      item.lastSeq > throughSeq ||
      itemIds.has(itemId) ||
      creationSeqs.has(item.createdSeq)
    )
      throw new Error('SQLite 检查点 Item 归属、创建顺序或事件边界冲突')
    if (item.turnId !== null) {
      const acceptedSeq = acceptedByTurn.get(item.turnId)
      if (acceptedSeq === undefined || acceptedSeq >= item.createdSeq)
        throw new Error('SQLite 检查点 Item 缺少此前已接纳的所属 Turn')
    }
    itemIds.add(itemId)
    previousCreatedSeq = item.createdSeq
  }
}

/** 读写采用同一份协议校验，物化为只包含公共数据的新快照。 */
export function captureSqliteCheckpoint(
  input: unknown,
): ThreadProjectionCheckpoint {
  const value = JsonValueSchema.parse(input)
  if (
    value === null ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== 4 ||
    !['projectorVersion', 'snapshot', 'turns', 'items'].every((key) =>
      Object.hasOwn(value, key),
    ) ||
    !Array.isArray(value.turns) ||
    !Array.isArray(value.items)
  )
    throw new Error(
      'SQLite 检查点必须包含版本、Thread 快照及完整 Turn/Item 数组',
    )
  const projectorVersion = captureVersion(value.projectorVersion)
  const snapshot = ThreadSnapshotSchema.parse(value.snapshot)
  const throughSeq = ThreadEventSeqSchema.parse(snapshot.throughSeq)
  const checkpoint = {
    projectorVersion,
    snapshot,
    turns: value.turns.map(
      (turn) => TurnSnapshotSchema.parse({ turn, throughSeq }).turn,
    ),
    items: value.items.map((item) => ThreadItemSchema.parse(item)),
  }
  assertRelations(checkpoint)
  return checkpoint
}

/** 提交检查和历史回放使用同一个纯同步投影器及输出核对。 */
export function projectSqliteCheckpoint(
  projector: SqliteCheckpointProjector,
  state: ThreadProjectionCheckpoint | null,
  fact: Parameters<SqliteCheckpointProjector['projectEvent']>[1],
): ThreadProjectionCheckpoint {
  const result = requireSqliteSync(
    projector.projectEvent(state, fact),
    'SQLite 回放要求投影器同步返回',
  )
  const next = captureSqliteCheckpoint(result)
  if (
    next.projectorVersion !== projector.version ||
    next.snapshot.thread.profileId !== fact.profileId ||
    next.snapshot.thread.threadId !== fact.threadId ||
    next.snapshot.throughSeq !== fact.seq
  )
    throw new Error('SQLite 投影器返回了错误的版本、归属或事件边界')
  return next
}

/** 先在复合索引定位唯一候选，再核对所指事实和持久 JSON。 */
export function findLatestSqliteCheckpoint(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  threadId: string,
  throughSeq: number,
  projectorVersion: number,
): ThreadProjectionCheckpoint | null {
  const filter = scope.whereThread(threadId, 'c')
  const row = db
    .query<
      {
        checkpoint_json: string
        through_seq: bigint
        boundary_seq: bigint | null
      },
      (string | number)[]
    >(
      `SELECT c.checkpoint_json, c.through_seq, e.seq AS boundary_seq
       FROM harness_checkpoints AS c
       LEFT JOIN harness_events AS e ON e.profile_id = c.profile_id
         AND e.thread_id = c.thread_id AND e.seq = c.through_seq
       WHERE ${filter.sql} AND c.projector_version = ? AND c.through_seq <= ?
       ORDER BY c.through_seq DESC LIMIT 1`,
    )
    .get(...filter.bindings, projectorVersion, throughSeq)
  if (row === null) return null
  if (row.boundary_seq === null)
    throw new Error('SQLite 检查点缺少所属边界事实')
  const checkpoint = captureSqliteCheckpoint(JSON.parse(row.checkpoint_json))
  const { snapshot } = checkpoint
  if (
    snapshot.thread.profileId !== scope.scope.principal.profileId ||
    snapshot.thread.threadId !== threadId ||
    BigInt(snapshot.throughSeq) !== row.through_seq ||
    checkpoint.projectorVersion !== projectorVersion
  )
    throw new Error('SQLite 检查点 JSON 与归属、版本或边界索引不一致')
  return checkpoint
}

/** 读历史和修复物理行共用固定边界、锚点校验及纯投影。 */
export function replaySqliteProjection(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  projector: SqliteCheckpointProjector,
  threadId: string,
  throughSeq: number,
  maximum: number,
) {
  let state = findLatestSqliteCheckpoint(
    db,
    scope,
    threadId,
    throughSeq,
    projector.version,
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

/** 当前授权范围内只选择指定版本及给定边界前的检查点。 */
export function createSqliteCheckpointReader(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
): PersistenceReadView['checkpoints'] {
  return Object.freeze<PersistenceReadView['checkpoints']>({
    latest: (threadId, throughSeq, projectorVersion) =>
      context.run(() =>
        findLatestSqliteCheckpoint(
          db,
          scope,
          threadId,
          ThreadEventCursorSchema.parse(throughSeq),
          captureVersion(projectorVersion),
        ),
      ),
  })
}

/** 当前头最多回放 31 条事件。每个版本独立保留最近三份完整投影。 */
export const CHECKPOINT_INTERVAL = 32
export const CHECKPOINT_RETENTION = 3

/** 检查点已通过投影校验，复用同键幂等及内容冲突检查。 */
export function storeSqliteCheckpoint(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  checkpoint: ThreadProjectionCheckpoint,
) {
  const {
    projectorVersion,
    snapshot: {
      thread: { profileId, threadId },
      throughSeq,
    },
  } = checkpoint
  const json = JSON.stringify(checkpoint)
  const { changes } = db
    .query(
      `INSERT INTO harness_checkpoints
       (profile_id, thread_id, projector_version, through_seq, checkpoint_json)
     VALUES (?, ?, ?, ?, ?) ON CONFLICT(profile_id, thread_id, projector_version, through_seq) DO NOTHING`,
    )
    .run(profileId, threadId, projectorVersion, throughSeq, json)
  if (changes === 1) return
  const previous = findLatestSqliteCheckpoint(
    db,
    scope,
    threadId,
    throughSeq,
    projectorVersion,
  )
  if (JSON.stringify(previous) !== json)
    throw new Error('SQLite 同版本、同边界检查点内容冲突')
}

/** 查到上一水位即可决定间隔，常规事务不取检查点正文。 */
export function lastCheckpointSeq(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  threadId: string,
  version: number,
  throughSeq: number,
) {
  const filter = scope.whereThread(threadId)
  const row = db
    .query<{ through_seq: bigint }, (string | number)[]>(
      `SELECT through_seq FROM harness_checkpoints WHERE ${filter.sql} AND projector_version = ?
     AND through_seq <= ? ORDER BY through_seq DESC LIMIT 1`,
    )
    .get(...filter.bindings, version, throughSeq)
  return Number(row?.through_seq ?? 0)
}

/** 所有同批检查点核对成功后，按同一 Thread 与版本进行轮转。 */
export function pruneSqliteCheckpoints(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  threadId: string,
  version: number,
) {
  const filter = scope.whereThread(threadId)
  db.query(`DELETE FROM harness_checkpoints WHERE ${filter.sql} AND projector_version = ?
    AND through_seq < (SELECT through_seq FROM harness_checkpoints WHERE ${filter.sql} AND projector_version = ?
      ORDER BY through_seq DESC LIMIT 1 OFFSET ?)`).run(
    ...filter.bindings,
    version,
    ...filter.bindings,
    version,
    CHECKPOINT_RETENTION - 1,
  )
}

/** 写入仅接受当前投影版本，事件外键随同一写事务生效。 */
export function createSqliteCheckpointRepository(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteWriteTransactionContext,
  version: ThreadProjectionCheckpoint['projectorVersion'],
): PersistenceTransaction['checkpoints'] {
  const currentVersion = captureVersion(version)
  return Object.freeze<PersistenceTransaction['checkpoints']>({
    ...createSqliteCheckpointReader(db, scope, context),
    insert: (input) =>
      context.run(() => {
        const checkpoint = captureSqliteCheckpoint(input)
        const { projectorVersion, snapshot } = checkpoint
        const {
          thread: { profileId, threadId },
          throughSeq,
        } = snapshot
        scope.assertThreadWrite(profileId, threadId)
        if (projectorVersion !== currentVersion)
          throw new Error('SQLite 检查点与当前写入投影版本不一致')

        context.recordWrite(threadId, throughSeq)
        storeSqliteCheckpoint(db, scope, checkpoint)
      }),
  })
}
