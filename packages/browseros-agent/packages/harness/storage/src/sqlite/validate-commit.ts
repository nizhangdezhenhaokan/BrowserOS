import { isDeepStrictEqual } from 'node:util'
import type {
  PersistedLocalDelegation,
  PersistedToolApproval,
  ThreadProjectionCheckpoint,
} from '@browseros/harness-core-api/ports/persistence'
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
import { readSqliteToolApproval } from './repositories/approval-repository'
import {
  CHECKPOINT_INTERVAL,
  captureSqliteCheckpointProjector,
  findLatestSqliteCheckpoint,
  lastCheckpointSeq,
  projectSqliteCheckpoint,
  pruneSqliteCheckpoints,
  type SqliteCheckpointProjector,
  storeSqliteCheckpoint,
} from './repositories/checkpoint-repository'
import {
  readSqliteDelegationSettlement,
  readSqliteLocalDelegation,
} from './repositories/delegation-repository'
import { findItem, readSqliteItems } from './repositories/item-repository'
import { readSqliteThreadSnapshot } from './repositories/thread-repository'
import { readSqliteToolInvocation } from './repositories/tool-invocation-repository'
import { readSqliteTurn, readSqliteTurns } from './repositories/turn-repository'
import type {
  SqliteTransactionContext,
  SqliteWriteTransactionContext,
} from './transaction-context'

type StoredFact = Parameters<SqliteCheckpointProjector['projectEvent']>[1]
type ApprovalFact = Extract<
  StoredFact,
  {
    type:
      | 'approval/requested'
      | 'approval/decided'
      | 'approval/expired'
      | 'approval/cancelled'
  }
>

/** 每类审批事实都引用相应的权威字段。 */
function requireApprovalFact(
  fact: ApprovalFact,
  approval: PersistedToolApproval,
) {
  switch (fact.type) {
    case 'approval/requested':
      if (approval.requestedSeq !== fact.seq)
        throw new Error('SQLite 审批请求序号不一致')
      break
    case 'approval/decided':
      if (!isDeepStrictEqual(approval.decision, fact.payload.result))
        throw new Error('SQLite 审批决定与同批事实不一致')
      break
    case 'approval/expired':
    case 'approval/cancelled':
      if (`approval/${approval.closed}` !== fact.type)
        throw new Error('SQLite 审批撤回与同批事实不一致')
      break
  }
}

type StoredTurn = NonNullable<ReturnType<typeof readSqliteTurn>>
type StoredItem = NonNullable<ReturnType<typeof findItem>>
interface ThreadWrite {
  readonly snapshot: ThreadProjectionCheckpoint['snapshot'] | null
  readonly turns: Map<string, StoredTurn | null>
  readonly items: Map<string, StoredItem | null>
  readonly checkpoints: Set<number>
  readonly invocations: Set<string>
}

/** 首次写入和提交时都核对同一连接的事件头与 Thread 水位。 */
function snapshotAt(
  db: LeasedDatabase,
  scope: SqliteAccessScope,
  threadId: string,
  head: number,
) {
  const snapshot = readSqliteThreadSnapshot(db, scope, threadId)
  if (snapshot === null && head === 0) return null
  if (snapshot === null || head === 0 || snapshot.throughSeq !== head)
    throw new Error('SQLite Thread 投影水位与事件日志头不一致')
  return snapshot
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
  const delegations = new Map<string, PersistedLocalDelegation>()

  function recordDelegation(edge: PersistedLocalDelegation) {
    delegations.set(edge.parentInvocationId, edge)
  }

  function threadWrite(threadId: string) {
    let entry = touched.get(threadId)
    if (entry === undefined) {
      const head = readSqliteEventHead(db, scope.whereThread(threadId))
      entry = {
        snapshot: snapshotAt(db, scope, threadId, head),
        turns: new Map(),
        items: new Map(),
        checkpoints: new Set(),
        invocations: new Set(),
      }
      const active = entry.snapshot?.activeTurnId
      if (active)
        entry.turns.set(active, readSqliteTurn(db, scope, threadId, active))
      touched.set(threadId, entry)
    }
    return entry
  }

  function recordRows(
    threadId: string,
    turnId?: string | null,
    itemId?: string,
  ) {
    const entry = threadWrite(threadId)
    if (itemId && !entry.items.has(itemId)) {
      const original = findItem(db, scope, threadId, itemId)
      entry.items.set(itemId, original)
      if (original?.turnId && original.turnId !== turnId)
        recordRows(threadId, original.turnId)
    }
    if (turnId && !entry.turns.has(turnId))
      entry.turns.set(turnId, readSqliteTurn(db, scope, threadId, turnId))
  }

  const writeContext: SqliteWriteTransactionContext = Object.freeze({
    run: context.run,
    recordRows,
    recordWrite(threadId: string, checkpointSeq?: number) {
      const entry = threadWrite(threadId)
      if (checkpointSeq !== undefined) entry.checkpoints.add(checkpointSeq)
    },
    recordToolInvocation(threadId: string, invocationId: string) {
      const original = readSqliteToolInvocation(db, scope, invocationId)
      if (original && original.origin.source !== 'external-mcp')
        recordRows(
          threadId,
          original.origin.turn.turnId,
          original.origin.itemId,
        )
      threadWrite(threadId).invocations.add(invocationId)
    },
  })

  /** 已推进的私有调用与同一事务回放的工具卡一致。 */
  function validateToolInvocations(
    state: ThreadProjectionCheckpoint,
    invocations: ReadonlySet<string>,
  ) {
    for (const invocationId of invocations) {
      const snapshot = readSqliteToolInvocation(db, scope, invocationId)
      if (
        !snapshot?.intent ||
        snapshot.origin.source === 'external-mcp' ||
        snapshot.origin.turn.threadId !== state.snapshot.thread.threadId
      )
        throw new Error('SQLite 工具状态缺少原 Thread 或 intent')
      const { origin } = snapshot
      const item = state.items.find((entry) => entry.itemId === origin.itemId)
      if (
        item?.turnId !== origin.turn.turnId ||
        item.payload.type !== 'tool_call' ||
        item.payload.invocationId !== invocationId ||
        item.payload.status !== snapshot.status ||
        item.payload.toolName !== snapshot.tool.toolName ||
        item.payload.argumentsDigest !== snapshot.intent.argumentsDigest
      )
        throw new Error('SQLite 工具快照与同批展示投影不一致')
    }
  }

  /** 审批事实、私有原凭据与公共展示持有同一个绑定。 */
  function validateApprovalFacts(
    state: ThreadProjectionCheckpoint,
    appended: readonly StoredFact[],
  ) {
    for (const fact of appended) {
      if (
        fact.type !== 'approval/requested' &&
        fact.type !== 'approval/decided' &&
        fact.type !== 'approval/expired' &&
        fact.type !== 'approval/cancelled'
      )
        continue
      const requestOrDecision =
        fact.type === 'approval/decided'
          ? fact.payload.result
          : fact.payload.approval
      const approval = readSqliteToolApproval(
        db,
        scope,
        requestOrDecision.invocationId,
        true,
      )
      const card = state.items.find(
        (entry) => entry.itemId === fact.itemId,
      )?.payload
      if (
        approval === null ||
        approval.itemId !== fact.itemId ||
        card?.type !== 'approval' ||
        !isDeepStrictEqual(card.request, approval.request) ||
        !isDeepStrictEqual(card.resolution, approval.decision) ||
        card.status !==
          (approval.closed ?? (approval.decision ? 'decided' : 'pending'))
      )
        throw new Error('SQLite 审批事实缺少同批私有账本或展示')
      requireApprovalFact(fact, approval)
    }
  }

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
      const { lineage, execution } = admission.context
      if (lineage.type === 'delegation') {
        const edge = delegations.get(lineage.parentInvocationId)
        if (
          !edge ||
          !isDeepStrictEqual(execution, edge.child) ||
          lineage.delegationId !== edge.reference.delegationId ||
          lineage.parentThreadId !== edge.parent.threadId ||
          lineage.parentTurnId !== edge.parent.turnId ||
          lineage.parentItemId !== edge.parentItemId ||
          admission.request.clientRequestId !== edge.childRequestId ||
          thread.agentDefinitionId !== edge.reference.targetAgentId
        )
          throw new Error('SQLite 子接纳缺少同批委派关联')
      }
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

  /** 按事实序号选取边界，长批次跨过间隔时也在准确的中间位置保存。 */
  function dueCheckpoints(
    threadId: string,
    beforeSeq: number,
    appended: readonly StoredFact[],
    explicit: ReadonlySet<number>,
  ) {
    const due = new Set<number>()
    if (!appended.length) return due
    let last = lastCheckpointSeq(db, scope, threadId, version, beforeSeq)
    for (const fact of appended) {
      if (explicit.has(fact.seq)) last = fact.seq
      else if (fact.seq - last >= CHECKPOINT_INTERVAL) {
        due.add(fact.seq)
        last = fact.seq
      }
    }
    return due
  }

  /** 完整快照才合并未触及的行。覆盖首个前像即可还原同批中间水位。 */
  function readBatchProjections(
    threadId: string,
    entry: ThreadWrite,
    head: number,
    complete: boolean,
  ) {
    const snapshot = snapshotAt(db, scope, threadId, head)
    if (!snapshot) throw new Error('SQLite Thread 提交缺少创建事实')
    const actual = {
      projectorVersion: version,
      snapshot,
      turns: complete
        ? readSqliteTurns(db, scope, threadId)
        : [...entry.turns.keys()]
            .flatMap((id) => readSqliteTurn(db, scope, threadId, id) ?? [])
            .sort((a, b) => a.acceptedSeq - b.acceptedSeq),
      items: complete
        ? readSqliteItems(db, scope, threadId)
        : [...entry.items.keys()]
            .flatMap((id) => findItem(db, scope, threadId, id) ?? [])
            .sort((a, b) => a.createdSeq - b.createdSeq),
    }
    const before: ThreadProjectionCheckpoint | null =
      entry.snapshot === null
        ? null
        : {
            projectorVersion: version,
            snapshot: entry.snapshot,
            turns: [
              ...actual.turns.filter((row) => !entry.turns.has(row.turnId)),
              ...[...entry.turns.values()].filter((row) => row !== null),
            ].sort((a, b) => a.acceptedSeq - b.acceptedSeq),
            items: [
              ...actual.items.filter((row) => !entry.items.has(row.itemId)),
              ...[...entry.items.values()].filter((row) => row !== null),
            ].sort((a, b) => a.createdSeq - b.createdSeq),
          }
    return { actual, before }
  }

  function validateDelegationCards(
    threadId: string,
    entry: ThreadWrite,
    appended: readonly StoredFact[],
  ) {
    // 工具结果只能延续已提交的委派引用，首次绑定由当前私有边证明。
    for (const fact of appended) {
      if (
        fact.type !== 'item/created' &&
        fact.type !== 'item/updated' &&
        fact.type !== 'item/completed'
      )
        continue
      const payload = fact.payload.item.payload
      if (payload.type !== 'tool_call' || !payload.delegation) continue
      const before = entry.items.get(fact.itemId)?.payload
      const edge = delegations.get(payload.invocationId)
      if (
        (before?.type !== 'tool_call' ||
          !isDeepStrictEqual(before.delegation, payload.delegation)) &&
        (!edge ||
          edge.parent.threadId !== threadId ||
          edge.parentItemId !== fact.itemId ||
          !isDeepStrictEqual(edge.reference, payload.delegation))
      )
        throw new Error('SQLite 工具卡首次绑定缺少同批委派关联')
    }
  }

  function validateThread(
    threadId: string,
    entry: ThreadWrite,
    appended: readonly StoredFact[],
  ): void {
    const { checkpoints, invocations } = entry
    const beforeSeq = entry.snapshot?.throughSeq ?? 0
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
    // 显式历史检查点需要整线程对照。普通追加只取受影响行的前像和当前行。
    if (entry.snapshot === null && !appended.length)
      throw new Error('SQLite Thread 提交缺少创建事实')
    const due = dueCheckpoints(threadId, beforeSeq, appended, checkpoints)
    const complete = checkpoints.size > 0 || due.size > 0
    const { actual, before } = readBatchProjections(
      threadId,
      entry,
      stored.throughSeq,
      complete,
    )
    let expected = before
    if (expected !== null) checkWrittenCheckpoint(expected, checkpoints)
    for (const fact of appended) {
      expected = projectSqliteCheckpoint(projector, expected, fact)
      checkWrittenCheckpoint(expected, checkpoints)
      if (due.has(fact.seq)) storeSqliteCheckpoint(db, scope, expected)
    }
    if (expected === null) throw new Error('SQLite Thread 提交缺少创建事实')

    if (!isDeepStrictEqual(actual.snapshot, expected.snapshot))
      throw new Error('SQLite Thread 投影或活跃槽位与事件不一致')
    if (!isDeepStrictEqual(actual.turns, expected.turns))
      throw new Error('SQLite Turn 投影与事件不一致')
    if (!isDeepStrictEqual(actual.items, expected.items))
      throw new Error('SQLite Item 投影与事件不一致')

    validateAdmissions(expected.snapshot.thread, appended)
    validateDelegationCards(threadId, entry, appended)
    validateToolInvocations(expected, invocations)
    validateApprovalFacts(expected, appended)
    if (complete) pruneSqliteCheckpoints(db, scope, threadId, version)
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
    // 新增私有边必须有本批父事件和卡片更新，也必须有独立的子接纳。
    const matched = new Set<string>()
    for (const fact of events) {
      if (fact.type === 'delegation/settled') validateDelegationSettlement(fact)
      if (fact.type !== 'delegation/created') continue
      const { invocationId, delegation } = fact.payload
      const edge = delegations.get(invocationId)
      const stored = readSqliteLocalDelegation(
        db,
        scope,
        fact.threadId,
        invocationId,
      )
      const card = byThread
        .get(fact.threadId)
        ?.find((event) => event.seq === fact.seq + 1)
      const child = edge && byThread.get(edge.child.threadId)
      if (
        !edge ||
        !isDeepStrictEqual(stored, edge) ||
        matched.has(invocationId) ||
        edge.parent.threadId !== fact.threadId ||
        edge.parent.turnId !== fact.turnId ||
        edge.parentItemId !== fact.itemId ||
        edge.parentSeq !== fact.seq ||
        !isDeepStrictEqual(edge.reference, delegation) ||
        card?.type !== 'item/updated' ||
        card.itemId !== fact.itemId ||
        card.payload.item.payload.type !== 'tool_call' ||
        !isDeepStrictEqual(card.payload.item.payload.delegation, delegation) ||
        child?.[0]?.type !== 'thread/created' ||
        child[1]?.type !== 'turn/created' ||
        child[1].turnId !== edge.child.turnId
      )
        throw new Error('SQLite 父委派事实、工具卡及子接纳必须同事务保存')
      matched.add(invocationId)
    }
    if (matched.size !== delegations.size)
      throw new Error('SQLite 委派边缺少同批事件')
    // 保留跨 Thread 的实际追加顺序，供协调器确认提交后返回。
    return events
  }

  /** 父结果只能引用原子流已存在的终态，不能用模型声明替代。 */
  function validateDelegationSettlement(
    fact: Extract<StoredFact, { type: 'delegation/settled' }>,
  ) {
    const edge = readSqliteLocalDelegation(
      db,
      scope,
      fact.threadId,
      fact.payload.invocationId,
    )
    if (
      !edge ||
      !isDeepStrictEqual(readSqliteDelegationSettlement(db, scope, edge), fact)
    )
      throw new Error('SQLite 结算缺少唯一的原委派关联')
    const seq = fact.payload.childThroughSeq
    const child = readSqliteEventPage(
      db,
      scope,
      {
        threadId: edge.child.threadId,
        afterSeq: seq - 1,
        throughSeq: seq,
        limit: 1,
      },
      1,
    ).events[0]
    if (
      child?.type !== 'turn/settled' ||
      child.turnId !== edge.child.turnId ||
      child.payload.turn.status !== fact.payload.status ||
      !isDeepStrictEqual(child.payload.turn.error, fact.payload.error)
    )
      throw new Error('SQLite 委派结果缺少真实子终态')
  }

  return Object.freeze({
    context: writeContext,
    recordDelegation,
    validateCommit,
  })
}
