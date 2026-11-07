import { describe, expect, test } from 'bun:test'
import {
  EventsReadResultSchema,
  ThreadEventNotificationSchema,
} from '../../src/app/event-stream'
import { HistoryReadResultSchema } from '../../src/app/history'
import {
  ThreadCreateResultSchema,
  ThreadSnapshotSchema,
} from '../../src/app/thread'
import { TurnSnapshotSchema } from '../../src/app/turn'
import { HarnessEventSchema } from '../../src/events/envelope'
import {
  DelegationSettledEventSchema,
  HARNESS_LIFECYCLE_EVENT_TYPES,
  HarnessLifecycleEventSchema,
  ItemTextDeltaEventSchema,
  ThreadCreatedEventSchema,
} from '../../src/events/lifecycle'
import approvalFixtures from '../app/fixtures/approval.json'
import itemFixtures from '../app/fixtures/item.json'
import fixtures from './fixtures/audit.json'
import events from './fixtures/lifecycle.json'

/** 业务错误不能借基础格式或 app 的读取/通知入口绕过。 */
function expectRejectedAcrossLayers(event: Record<string, unknown>) {
  expect(HarnessLifecycleEventSchema.safeParse(event).success).toBe(false)
  expect(
    ThreadEventNotificationSchema.safeParse({
      jsonrpc: '2.0',
      method: 'thread/event',
      params: { subscriptionId: 'audit-subscription', afterSeq: 0, event },
    }).success,
  ).toBe(false)
  expect(
    EventsReadResultSchema.safeParse({
      profileId: event.profileId,
      threadId: event.threadId,
      afterSeq: 0,
      throughSeq: event.seq,
      events: [event],
      nextAfterSeq: null,
    }).success,
  ).toBe(false)
}

/** 不依赖运行时存储，也能验证单条事件的版本和 DTO 组合。 */
describe('全部已知事件与 app 的组合', () => {
  test('样例恰好覆盖十五个已知事实', () => {
    expect(new Set(Object.values(events).map((event) => event.type))).toEqual(
      new Set(Object.values(HARNESS_LIFECYCLE_EVENT_TYPES)),
    )
  })

  for (const event of Object.values(events)) {
    test(`${event.type} 可通过具体业务与 app 边界`, () => {
      const parsed = HarnessLifecycleEventSchema.parse(event)
      expect<number>(parsed.schemaVersion).toBe(fixtures.supportedVersion)
      expect<unknown>(
        ThreadEventNotificationSchema.parse({
          jsonrpc: '2.0',
          method: 'thread/event',
          params: {
            subscriptionId: 'audit-subscription',
            afterSeq: 0,
            event: parsed,
          },
        }).params.event,
      ).toEqual(event)
      expect<unknown>(
        EventsReadResultSchema.parse({
          profileId: event.profileId,
          threadId: event.threadId,
          afterSeq: 0,
          throughSeq: event.seq,
          events: [parsed],
          nextAfterSeq: null,
        }).events[0],
      ).toEqual(event)
    })

    test(`${event.type} 不会从 app 入口接受错版`, () => {
      for (const schemaVersion of fixtures.unsupportedVersions) {
        expectRejectedAcrossLayers({ ...event, schemaVersion })
      }
    })
  }
})

/** 首个序号属于 Thread 创建，执行/Item 创建及引用不能占用它。 */
describe('Thread 首个事实与引用序号', () => {
  const seq = fixtures.reservedCreationSeq
  const invalidEvents = [
    {
      ...events.turnCreated,
      seq,
      payload: {
        turn: { ...events.turnCreated.payload.turn, acceptedSeq: seq },
      },
    },
    {
      ...events.itemCreated,
      seq,
      payload: {
        item: {
          ...events.itemCreated.payload.item,
          createdSeq: seq,
          lastSeq: seq,
        },
      },
    },
    ...[
      events.approvalRequested,
      events.approvalExpired,
      events.approvalCancelled,
    ].map((event) => ({ ...event, seq })),
    {
      ...events.approvalDecided,
      seq,
      payload: {
        result: { ...events.approvalDecided.payload.result, decidedSeq: seq },
      },
    },
    ...[events.delegationCreated, events.delegationSettled].map((event) => ({
      ...event,
      seq,
    })),
  ]

  test.each(invalidEvents)('非 Thread 创建事实不能使用 seq=1 %#', (event) => {
    expect(HarnessEventSchema.safeParse(event).success).toBe(true)
    expectRejectedAcrossLayers(event)
  })

  test.each([events.turnStarted, events.turnStatusChanged, events.turnSettled])(
    'Turn 事实不能引用序号 1 的接纳 %#',
    (event) => {
      expectRejectedAcrossLayers({
        ...event,
        payload: { turn: { ...event.payload.turn, acceptedSeq: seq } },
      })
    },
  )

  test.each([events.itemUpdated, events.itemCompleted])(
    '完整 Item 不能引用序号 1 的创建 %#',
    (event) => {
      expectRejectedAcrossLayers({
        ...event,
        payload: { item: { ...event.payload.item, createdSeq: seq } },
      })
    },
  )

  test('文本不能把 Thread 创建事件当作上一个 Item 事件', () => {
    expectRejectedAcrossLayers({
      ...events.itemTextDelta,
      payload: { ...events.itemTextDelta.payload, previousSeq: seq },
    })
  })

  test('合法的早期接纳和线程级 Item 仍可使用序号 2', () => {
    expect(
      HarnessLifecycleEventSchema.safeParse({
        ...events.turnCreated,
        seq: 2,
        payload: {
          turn: { ...events.turnCreated.payload.turn, acceptedSeq: 2 },
        },
      }).success,
    ).toBe(true)
    const { turnId: _turnId, ...event } = events.itemCreated
    expect(
      HarnessLifecycleEventSchema.safeParse({
        ...event,
        seq: 2,
        payload: {
          item: {
            ...event.payload.item,
            turnId: null,
            createdSeq: 2,
            lastSeq: 2,
            payload: itemFixtures.payloads.userMessage,
          },
        },
      }).success,
    ).toBe(true)
  })
})

/** 文本位置的数值精度与实际历史接续分别检查。 */
describe('文本增量安全整数边界', () => {
  test.each(fixtures.overflowDeltas)(
    '结束位置溢出的追加不能发布 %#',
    (changes) => {
      const event = {
        ...events.itemTextDelta,
        payload: { ...events.itemTextDelta.payload, ...changes },
      }
      const parsed = ItemTextDeltaEventSchema.safeParse(event)
      expect(parsed.success).toBe(false)
      if (!parsed.success) {
        expect(
          parsed.error.issues.some(
            (issue) => issue.path.join('.') === 'payload.textOffset',
          ),
        ).toBe(true)
      }
      expectRejectedAcrossLayers(event)
    },
  )

  test('UTF-16 结束位置刚好是安全整数上界时仍可表示', () => {
    const event = ItemTextDeltaEventSchema.parse({
      ...events.itemTextDelta,
      payload: {
        ...events.itemTextDelta.payload,
        textOffset: Number.MAX_SAFE_INTEGER - 2,
        delta: '😀',
      },
    })
    expect(event.payload.textOffset + event.payload.delta.length).toBe(
      Number.MAX_SAFE_INTEGER,
    )
  })
})

/** 子线程结算要包含自身必要事实，序号仍与父线程相互独立。 */
describe('子执行结算边界', () => {
  test.each(fixtures.invalidChildBoundaries)(
    '子结算不能停在 %s',
    (childThroughSeq) => {
      expectRejectedAcrossLayers({
        ...events.delegationSettled,
        payload: { ...events.delegationSettled.payload, childThroughSeq },
      })
    },
  )

  test.each(fixtures.validChildBoundaries)(
    '合法子边界 %s 不受父序号限制',
    (childThroughSeq) => {
      const event = DelegationSettledEventSchema.parse({
        ...events.delegationSettled,
        payload: { ...events.delegationSettled.payload, childThroughSeq },
      })
      expect(event.seq).toBe(30)
      expect(event.payload.childThroughSeq).toBe(childThroughSeq)
    },
  )
})

/** 各事件直接复用最新 DTO，不把内部来源或决定凭据错误解释为另一种业务。 */
describe('app DTO 复用与边界防护', () => {
  test('内部线程创建事实仍合法，公共创建 RPC 的 root 限制不外溢', () => {
    const event = ThreadCreatedEventSchema.parse({
      ...events.threadCreated,
      payload: {
        thread: {
          ...events.threadCreated.payload.thread,
          origin: {
            type: 'delegation',
            delegationId: 'audit-delegation',
            parentThreadId: 'parent-other',
          },
        },
      },
    })
    const snapshot = {
      thread: event.payload.thread,
      activeTurnId: null,
      throughSeq: event.seq,
    }
    expect(ThreadSnapshotSchema.safeParse(snapshot).success).toBe(true)
    expect(ThreadCreateResultSchema.safeParse(snapshot).success).toBe(false)
  })

  test.each([
    events.turnCreated,
    events.turnStarted,
    events.turnStatusChanged,
    events.turnSettled,
  ])('Turn 事实可形成进度一致的 app 快照 %#', (event) => {
    expect(
      TurnSnapshotSchema.safeParse({
        turn: event.payload.turn,
        throughSeq: event.seq,
      }).success,
    ).toBe(true)
  })

  test.each([events.itemCreated, events.itemUpdated, events.itemCompleted])(
    '完整 Item 事实可作为相同边界的历史项目 %#',
    (event) => {
      expect(
        HistoryReadResultSchema.safeParse({
          profileId: event.profileId,
          threadId: event.threadId,
          throughSeq: event.seq,
          items: [event.payload.item],
          nextCursor: null,
        }).success,
      ).toBe(true)
    },
  )

  test('审批决定早于卡片创建时，事件和 app 入口共同拒绝', () => {
    const item = {
      ...itemFixtures.base,
      payload: {
        ...itemFixtures.payloads.approval,
        status: 'decided',
        resolution: {
          ...approvalFixtures.response.result,
          decidedSeq: itemFixtures.base.createdSeq,
        },
      },
    }
    expectRejectedAcrossLayers({
      ...events.itemUpdated,
      itemId: item.itemId,
      seq: item.lastSeq,
      payload: { item },
    })
  })

  test.each(['unknown/control', 'turn/start', 'jobs/created'])(
    '基础格式可读的 %s 不成为已知事实',
    (type) => {
      const event = { ...events.threadCreated, type }
      expect(HarnessEventSchema.safeParse(event).success).toBe(true)
      expectRejectedAcrossLayers(event)
    },
  )

  test.each(['schemaVersion', 'payload'])('读取 %s 前拒绝 getter', (field) => {
    let reads = 0
    const event = { ...events.threadCreated }
    Object.defineProperty(event, field, {
      enumerable: true,
      get() {
        reads += 1
        return 'unsafe'
      },
    })
    expect(HarnessEventSchema.safeParse(event).success).toBe(false)
    expect(HarnessLifecycleEventSchema.safeParse(event).success).toBe(false)
    expect(
      ThreadEventNotificationSchema.safeParse({
        jsonrpc: '2.0',
        method: 'thread/event',
        params: { subscriptionId: 'audit', afterSeq: 0, event },
      }).success,
    ).toBe(false)
    expect(reads).toBe(0)
  })
})
