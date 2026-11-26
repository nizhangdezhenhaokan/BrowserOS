/** 装配与启动恢复两处真实消费的事务替身；这里只模拟提交/回放，不证明 SQLite。 */
import type {
  HarnessPersistence,
  PersistedTurnAdmission,
  PersistenceReadView,
  PersistenceScope,
  PersistenceTransaction,
  ThreadProjectionCheckpoint,
} from '@browseros/harness-core-api/ports/persistence'
import {
  type HarnessLifecycleEvent,
  HarnessLifecycleEventSchema,
} from '@browseros/harness-protocol/events/lifecycle'

/** 用显式握手串行暂存写入，不以墙钟 sleep 制造事务时序。 */
function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}
async function unused(): Promise<never> {
  throw new Error('不应消费此端口')
}
type Data = {
  snapshots: Record<string, ThreadProjectionCheckpoint['snapshot']>
  checkpoints: Record<string, ThreadProjectionCheckpoint>
  events: HarnessLifecycleEvent[]
  turns: ThreadProjectionCheckpoint['turns'][number][]
  items: ThreadProjectionCheckpoint['items'][number][]
  admissions: PersistedTurnAdmission[]
}
type ReadonlyData<T> = T extends readonly (infer I)[]
  ? readonly ReadonlyData<I>[]
  : T extends object
    ? { readonly [K in keyof T]: ReadonlyData<T[K]> }
    : T

/**
 * 当前组合需要空库创建和多 Thread；既有单服务私有替身没有这一消费面。
 * 此本地替身暂存同事务变更并串行提交，只验证装配调用，不证明 SQLite/CAS/真实授权。
 */
export function createFakePersistence() {
  const state: Data = {
    snapshots: {},
    checkpoints: {},
    events: [],
    turns: [],
    items: [],
    admissions: [],
  }
  const control = {
    unknown: false,
    commitUnknown: false,
    failed: false,
    rejectBefore: false,
    rejectAfter: false,
    wrongConfirmation: false,
    repeatRead: false,
    repeatWrite: false,
    version: 1,
    pageSize: Number.MAX_SAFE_INTEGER,
    faultAt: null as
      | 'append'
      | 'turn'
      | 'item'
      | 'thread'
      | 'checkpoint'
      | null,
    mutatePage: undefined as
      | ((page: Record<string, unknown>) => void)
      | undefined,
    beforeCommit: undefined as (() => Promise<void>) | undefined,
    afterCommit: undefined as (() => void) | undefined,
    beforeRead: undefined as (() => Promise<void>) | undefined,
  }
  const calls = {
    reads: 0,
    writes: 0,
    callbacks: 0,
    scopes: [] as PersistenceScope[],
    pages: [] as unknown[],
  }
  function view(data: Data): PersistenceReadView {
    return {
      projectorVersion: control.version,
      threads: {
        read: async (id) => data.snapshots[id] ?? null,
        list: async () => ({
          items: Object.values(data.snapshots).map((s) => s.thread),
          nextCursor: null,
        }),
      },
      turns: {
        read: async (id, turnId) => {
          const turn = data.turns.find(
            (t) => t.threadId === id && t.turnId === turnId,
          )
          return turn
            ? { turn, throughSeq: data.snapshots[id]?.throughSeq ?? 0 }
            : null
        },
      },
      items: {
        read: async (id, itemId) =>
          data.items.find((i) => i.threadId === id && i.itemId === itemId) ??
          null,
        history: unused,
      },
      admissions: {
        find: async (id, requestId) =>
          data.admissions.find(
            (a) =>
              a.request.threadId === id &&
              a.request.clientRequestId === requestId,
          ) ?? null,
      },
      // 本用例不访问私有模型记录。
      modelAttempts: { read: unused, history: unused, remainingBudget: unused },
      contextCompactions: { read: unused, list: unused },
      toolInvocations: { read: unused, evidence: unused },
      toolApprovals: { read: unused },
      checkpoints: { latest: async (id) => data.checkpoints[id] ?? null },
      events: {
        read: async (request) => {
          const throughSeq =
            request.throughSeq ??
            data.snapshots[request.threadId]?.throughSeq ??
            0
          const events = data.events
            .filter(
              (e) =>
                e.threadId === request.threadId &&
                e.seq > request.afterSeq &&
                e.seq <= throughSeq,
            )
            .slice(0, control.pageSize)
          const last = events.at(-1)?.seq ?? request.afterSeq
          calls.pages.push(structuredClone(request))
          const page = {
            profileId: 'profile-1',
            threadId: request.threadId,
            afterSeq: request.afterSeq,
            throughSeq,
            events,
            nextAfterSeq: last < throughSeq ? last : null,
          }
          control.mutatePage?.(page)
          return page
        },
      },
    }
  }
  function transaction(
    data: Data,
    scope: PersistenceScope,
  ): PersistenceTransaction {
    const base = view(data)
    return {
      ...base,
      threads: {
        ...base.threads,
        insert: async (thread) => {
          if (data.snapshots[thread.threadId])
            throw new Error('Thread 唯一键冲突')
          data.snapshots[thread.threadId] = {
            thread: structuredClone(thread),
            throughSeq: 0,
            activeTurnId: null,
          }
        },
        save: async (snapshot, expected) => {
          if (control.faultAt === 'thread') throw new Error('Thread 保存失败')
          if (data.snapshots[snapshot.thread.threadId]?.throughSeq !== expected)
            throw new Error('Thread CAS 冲突')
          data.snapshots[snapshot.thread.threadId] = structuredClone(snapshot)
        },
      },
      turns: {
        ...base.turns,
        insert: async (turn) => {
          data.turns.push(structuredClone(turn))
        },
        save: async (turn, expected) => {
          if (control.faultAt === 'turn') throw new Error('Turn 保存失败')
          const i = data.turns.findIndex(
            (t) => t.turnId === turn.turnId && t.threadId === turn.threadId,
          )
          if (i < 0 || data.turns[i]?.status !== expected)
            throw new Error('Turn CAS 冲突')
          data.turns[i] = structuredClone(turn)
        },
      },
      items: {
        ...base.items,
        insert: async (item) => {
          data.items.push(structuredClone(item))
        },
        save: async (item, expected) => {
          if (control.faultAt === 'item') throw new Error('Item 保存失败')
          const i = data.items.findIndex(
            (v) => v.threadId === item.threadId && v.itemId === item.itemId,
          )
          if (i < 0 || data.items[i]?.lastSeq !== expected)
            throw new Error('Item CAS 冲突')
          data.items[i] = structuredClone(item)
        },
      },
      admissions: {
        ...base.admissions,
        insert: async (admission) => {
          if (
            data.admissions.some(
              (a) =>
                a.request.threadId === admission.request.threadId &&
                a.request.clientRequestId === admission.request.clientRequestId,
            )
          )
            throw new Error('接纳唯一键冲突')
          data.admissions.push(structuredClone(admission))
        },
      },
      // 本用例不访问私有模型记录。
      modelAttempts: {
        read: unused,
        history: unused,
        remainingBudget: unused,
        admit: unused,
        settle: unused,
      },
      contextCompactions: { read: unused, list: unused, insert: unused },
      toolInvocations: {
        read: unused,
        evidence: unused,
        admit: unused,
        advance: unused,
        claim: unused,
        withinDispatchBudget: unused,
        retain: unused,
      },
      toolApprovals: {
        read: unused,
        insert: unused,
        decide: unused,
        close: unused,
      },
      checkpoints: {
        ...base.checkpoints,
        insert: async (checkpoint) => {
          if (control.faultAt === 'checkpoint')
            throw new Error('检查点保存失败')
          data.checkpoints[checkpoint.snapshot.thread.threadId] =
            structuredClone(checkpoint)
        },
      },
      events: {
        ...base.events,
        append: async (id, expected, create) => {
          if (control.faultAt === 'append') throw new Error('事实追加失败')
          const last =
            data.events.filter((e) => e.threadId === id).at(-1)?.seq ?? 0
          if (last !== expected) throw new Error('事件 CAS 冲突')
          const event = create({
            schemaVersion: 1,
            eventId: `event-${id}-${expected + 1}`,
            profileId: scope.principal.profileId,
            threadId: id,
            seq: expected + 1,
            occurredAt: '2026-11-16T00:00:00.000Z',
          })
          data.events.push(HarnessLifecycleEventSchema.parse(event))
          return structuredClone(event) as ReadonlyData<typeof event>
        },
      },
    }
  }
  let tail = Promise.resolve()
  const port: HarnessPersistence = {
    read: async (scope, work, options) => {
      calls.reads++
      calls.scopes.push(scope)
      await control.beforeRead?.()
      options?.signal?.throwIfAborted()
      const result = await work(view(structuredClone(state)))
      if (control.repeatRead) await work(view(structuredClone(state)))
      return result
    },
    write: async (scope, work, options) => {
      calls.writes++
      calls.scopes.push(scope)
      const previous = tail,
        release = deferred()
      tail = release.promise
      await previous
      try {
        if (control.rejectBefore) throw new Error('写端口意外拒绝')
        const staged = structuredClone(state),
          before = staged.events.length
        let decision: Awaited<ReturnType<typeof work>>
        try {
          calls.callbacks++
          const tx = transaction(staged, scope)
          decision = await work(tx)
          if (control.repeatWrite) await work(tx)
        } catch (cause) {
          return { status: 'failed', cause }
        }
        if (decision.action === 'rollback')
          return { status: 'rolled-back', value: decision.value, events: [] }
        await control.beforeCommit?.()
        if (options?.signal?.aborted)
          return { status: 'failed', cause: new Error('提交前已取消') }
        if (control.failed)
          return { status: 'failed', cause: new Error('确认未提交') }
        if (!control.unknown || control.commitUnknown)
          Object.assign(state, staged)
        control.afterCommit?.()
        if (control.rejectAfter) throw new Error('提交后确认意外拒绝')
        if (control.unknown)
          return { status: 'indeterminate', cause: new Error('提交确认丢失') }
        if (control.wrongConfirmation)
          return { status: 'rolled-back', value: decision.value, events: [] }
        return {
          status: 'committed',
          value: decision.value,
          events: staged.events.slice(before),
        }
      } finally {
        release.resolve()
      }
    },
  }
  return { state, control, calls, port }
}
