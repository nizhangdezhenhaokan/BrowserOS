import { isDeepStrictEqual } from 'node:util'
import type { ThreadProjectionCheckpoint } from '@browseros/harness-core-api/ports/persistence'
import { PaginationLimitSchema } from '@browseros/harness-protocol/app/common'
import { HARNESS_LIFECYCLE_EVENT_TYPES } from '@browseros/harness-protocol/events/lifecycle'
import type { SqliteStorageLimits } from '../api'
import type { SqliteAccessScope } from './access-scope'
import type { LeasedDatabase } from './connection-lease'
import {
  iterateSqliteEventWindow,
  readSqliteEventHead,
  readSqliteEventPage,
} from './event-store'
import {
  readSqliteAdmission,
  requireSqliteAdmissionInputFact,
} from './repositories/admission-repository'
import {
  captureSqliteCheckpoint,
  captureSqliteCheckpointProjector,
  findLatestSqliteCheckpoint,
  projectSqliteCheckpoint,
  type SqliteCheckpointProjector,
} from './repositories/checkpoint-repository'
import { readSqliteItems } from './repositories/item-repository'
import { readSqliteThreadSnapshot } from './repositories/thread-repository'
import { readSqliteTurns } from './repositories/turn-repository'
import type {
  SqliteTransactionContext,
  SqliteWriteTransactionContext,
} from './transaction-context'

type StoredFact = Parameters<SqliteCheckpointProjector['projectEvent']>[1]

interface ThreadWrite {
  readonly before: ThreadProjectionCheckpoint | null
  readonly checkpoints: Set<number>
}

/** 前态取自实际落盘的投影行，并与写入前的日志头核对。 */
function readProjection(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  threadId: string,
  projectorVersion: number,
  head: number,
): ThreadProjectionCheckpoint | null {
  const snapshot = readSqliteThreadSnapshot(db, scope, threadId)
  if (snapshot === null && head === 0) return null
  if (snapshot === null || head === 0 || snapshot.throughSeq !== head)
    throw new Error('SQLite Thread 投影水位与事件日志头不一致')
  return captureSqliteCheckpoint({
    projectorVersion,
    snapshot,
    turns: readSqliteTurns(db, scope, threadId),
    items: readSqliteItems(db, scope, threadId),
  })
}

/** 每笔写事务装配一次，登记首次写入及检查点边界，收尾时复核同一连接内的记录。 */
export function createSqliteCommitValidator(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  context: SqliteTransactionContext,
  configuredProjector: SqliteCheckpointProjector,
  maxPageSize: SqliteStorageLimits['maxPageSize'],
) {
  const projector = captureSqliteCheckpointProjector(configuredProjector)
  const { version } = projector
  const pageSize = PaginationLimitSchema.parse(maxPageSize)
  const { subjectId } = scope.scope.principal
  const touched = new Map<string, ThreadWrite>()

  const writeContext: SqliteWriteTransactionContext = Object.freeze({
    run: context.run,
    recordWrite(threadId: string, checkpointSeq?: number) {
      let entry = touched.get(threadId)
      if (entry === undefined) {
        const head = readSqliteEventHead(db, scope.whereThread(threadId))
        entry = {
          before: readProjection(db, scope, threadId, version, head),
          checkpoints: new Set(),
        }
        touched.set(threadId, entry)
      }
      if (checkpointSeq !== undefined) entry.checkpoints.add(checkpointSeq)
    },
  })

  /** 每个新增接纳都要核对原凭据和同一批用户输入。 */
  function validateAdmissions(
    thread: ThreadProjectionCheckpoint['snapshot']['thread'],
    appended: readonly StoredFact[],
  ): void {
    for (const fact of appended) {
      if (fact.type !== HARNESS_LIFECYCLE_EVENT_TYPES.TURN_CREATED) continue
      const admission = readSqliteAdmission(
        db,
        scope,
        thread.threadId,
        fact.payload.turn.clientRequestId,
      )
      if (
        admission === null ||
        admission.receipt.turnId !== fact.turnId ||
        admission.receipt.acceptedSeq !== fact.seq ||
        admission.context.hostEpoch !== scope.scope.hostEpoch ||
        admission.context.principal.subjectId !== subjectId ||
        admission.context.lineage.type !== thread.origin.type ||
        admission.configuration.agent.agentDefinitionId !==
          thread.agentDefinitionId
      )
        throw new Error('SQLite Turn 创建缺少一致的接纳记录')
      requireSqliteAdmissionInputFact(admission, appended)
    }
  }

  function checkWrittenCheckpoint(
    state: ThreadProjectionCheckpoint,
    checkpoints: ReadonlySet<number>,
  ): void {
    const { thread, throughSeq } = state.snapshot
    if (!checkpoints.has(throughSeq)) return
    const saved = findLatestSqliteCheckpoint(
      db,
      scope,
      thread.threadId,
      throughSeq,
      version,
    )
    if (!isDeepStrictEqual(saved, state))
      throw new Error('SQLite 检查点与对应事件边界的投影不一致')
  }

  /** 早于前态的检查点共用一次有界分页的事实前缀回放。 */
  function validateEarlierCheckpoints(
    threadId: string,
    checkpoints: ReadonlySet<number>,
    beforeSeq: number,
    head: number,
  ): void {
    let historicalEnd = 0
    for (const seq of checkpoints) {
      if (seq > head) throw new Error('SQLite 检查点超出当前事件日志')
      if (seq < beforeSeq) historicalEnd = Math.max(historicalEnd, seq)
    }
    let historical: ThreadProjectionCheckpoint | null = null
    for (const fact of iterateSqliteEventWindow(
      db,
      scope,
      { threadId, afterSeq: 0, throughSeq: historicalEnd },
      pageSize,
    )) {
      historical = projectSqliteCheckpoint(projector, historical, fact)
      checkWrittenCheckpoint(historical, checkpoints)
    }
  }

  function validateThread(
    threadId: string,
    { before, checkpoints }: ThreadWrite,
    appended: readonly StoredFact[],
  ): void {
    const beforeSeq = before?.snapshot.throughSeq ?? 0
    const stored = readSqliteEventPage(
      db,
      scope,
      { threadId, afterSeq: beforeSeq },
      Math.max(appended.length, 1),
    )
    if (
      stored.throughSeq !== beforeSeq + appended.length ||
      !isDeepStrictEqual(stored.events, appended)
    )
      throw new Error('SQLite 本次追加批次与事件日志不一致')

    validateEarlierCheckpoints(
      threadId,
      checkpoints,
      beforeSeq,
      stored.throughSeq,
    )
    let expected = before
    if (expected !== null) checkWrittenCheckpoint(expected, checkpoints)
    for (const fact of appended) {
      expected = projectSqliteCheckpoint(projector, expected, fact)
      checkWrittenCheckpoint(expected, checkpoints)
    }
    if (expected === null) throw new Error('SQLite Thread 提交缺少创建事实')

    const actual = readProjection(
      db,
      scope,
      threadId,
      version,
      stored.throughSeq,
    )
    if (
      actual === null ||
      !isDeepStrictEqual(actual.snapshot, expected.snapshot)
    )
      throw new Error('SQLite Thread 投影或活跃槽位与事件不一致')
    if (!isDeepStrictEqual(actual.turns, expected.turns))
      throw new Error('SQLite Turn 投影与事件不一致')
    if (!isDeepStrictEqual(actual.items, expected.items))
      throw new Error('SQLite Item 投影与事件不一致')

    validateAdmissions(expected.snapshot.thread, appended)
  }

  function validateCommit(
    events: readonly StoredFact[],
  ): readonly StoredFact[] {
    const byThread = new Map<string, StoredFact[]>()
    for (const event of events) {
      scope.assertThreadWrite(event.profileId, event.threadId)
      if (!touched.has(event.threadId))
        throw new Error('SQLite 追加事实缺少首次写入前态')
      const batch = byThread.get(event.threadId)
      if (batch === undefined) byThread.set(event.threadId, [event])
      else batch.push(event)
    }
    for (const [threadId, entry] of touched)
      validateThread(threadId, entry, byThread.get(threadId) ?? [])
    // 保留跨 Thread 的实际追加顺序，供协调器确认提交后返回。
    return events
  }

  return Object.freeze({ context: writeContext, validateCommit })
}
