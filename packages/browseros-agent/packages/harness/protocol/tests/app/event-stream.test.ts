import { describe, expect, expectTypeOf, test } from 'bun:test'
import {
  EVENTS_READ_METHOD,
  type EventsReadParams,
  EventsReadParamsSchema,
  EventsReadRequestSchema,
  EventsReadResultSchema,
  EventsReadSuccessResponseSchema,
  type THREAD_EVENT_METHOD,
  THREAD_SUBSCRIBE_METHOD,
  THREAD_UNSUBSCRIBE_METHOD,
  type ThreadEventNotification,
  ThreadEventNotificationSchema,
  ThreadEventParamsSchema,
  ThreadSubscribeParamsSchema,
  ThreadSubscribeRequestSchema,
  ThreadSubscribeResultSchema,
  ThreadSubscribeSuccessResponseSchema,
  ThreadUnsubscribeParamsSchema,
  ThreadUnsubscribeRequestSchema,
  ThreadUnsubscribeResultSchema,
  ThreadUnsubscribeSuccessResponseSchema,
} from '../../src/app/event-stream'
import { InitializeResultSchema } from '../../src/app/initialize'
import { HarnessLifecycleEventSchema } from '../../src/events/lifecycle'
import { HARNESS_ERROR_CODES } from '../../src/rpc/errors'
import {
  JsonRpcErrorResponseSchema,
  parseJsonRpcMessage,
} from '../../src/rpc/schema'
import fixtures from './fixtures/event-stream.json'
import initializeFixture from './fixtures/initialize.json'

/** 三种方法都是独立请求，不以通知提交订阅命令。 */
const methods = [
  {
    name: 'read',
    method: EVENTS_READ_METHOD,
    request: EventsReadRequestSchema,
    response: EventsReadSuccessResponseSchema,
  },
  {
    name: 'subscribe',
    method: THREAD_SUBSCRIBE_METHOD,
    request: ThreadSubscribeRequestSchema,
    response: ThreadSubscribeSuccessResponseSchema,
  },
  {
    name: 'unsubscribe',
    method: THREAD_UNSUBSCRIBE_METHOD,
    request: ThreadUnsubscribeRequestSchema,
    response: ThreadUnsubscribeSuccessResponseSchema,
  },
] as const

for (const { name, method, request, response } of methods) {
  describe(`${method} RPC`, () => {
    const fixture = fixtures[name]

    test('请求与成功响应可以 JSON 往返并通过通用 RPC 解析', () => {
      const input = request.parse(fixture.request)
      const output = response.parse(fixture.response)
      expect(input.method).toBe(method)
      expect(output.id).toBe(input.id)
      for (const message of [input, output]) {
        expect<unknown>(parseJsonRpcMessage(JSON.stringify(message))).toEqual({
          success: true,
          data: message,
        })
      }
    })

    test.each([0, 'ui:stream:1'])('保留请求 ID %s', (id) => {
      expect(request.parse({ ...fixture.request, id }).id).toBe(id)
      expect(response.parse({ ...fixture.response, id }).id).toBe(id)
    })

    test('请求不能省略 id 或 params', () => {
      const { id: _id, ...withoutId } = fixture.request
      const { params: _params, ...withoutParams } = fixture.request
      expect(request.safeParse(withoutId).success).toBe(false)
      expect(request.safeParse(withoutParams).success).toBe(false)
    })

    test.each([
      { jsonrpc: '1.0' },
      { id: null },
      { method: 'unknown/method' },
      { params: undefined },
      { params: [] },
      { result: {} },
      { profileId: 'other-profile' },
    ])('拒绝错误或混合请求 envelope %#', (changes) => {
      expect(
        request.safeParse({ ...fixture.request, ...changes }).success,
      ).toBe(false)
    })

    test.each([
      { jsonrpc: '1.0' },
      { id: null },
      { result: null },
      { method: 'thread/event' },
      { params: {} },
      { error: { code: -32603, message: 'Failure' } },
    ])('拒绝错误或混合成功响应 envelope %#', (changes) => {
      expect(
        response.safeParse({ ...fixture.response, ...changes }).success,
      ).toBe(false)
    })
  })
}

/** 事件读取是数字范围查询，不接受 Profile 选择或不透明列表游标。 */
describe('事件读取参数', () => {
  test.each([
    { threadId: 'thr_1', afterSeq: 0 },
    { threadId: 'thr_1', afterSeq: 4, throughSeq: 4 },
    { threadId: 'thr_1', afterSeq: 4, throughSeq: 6, limit: 2 },
  ])('接受显式边界且不填充默认页大小 %#', (params) => {
    expect<unknown>(EventsReadParamsSchema.parse(params)).toEqual(params)
  })

  test.each([
    { threadId: '' },
    { afterSeq: undefined },
    { afterSeq: -1 },
    { afterSeq: 1.5 },
    { afterSeq: '0' },
    { throughSeq: undefined },
    { throughSeq: -1 },
    { limit: 0 },
    { limit: '20' },
    { limit: undefined },
    { cursor: 'page-2' },
    { profileId: 'other-profile' },
    { subjectId: 'other-subject' },
    { types: ['turn/settled'] },
  ])('拒绝非法边界、分页或范围覆盖 %#', (changes) => {
    expect(
      EventsReadParamsSchema.safeParse({
        ...fixtures.read.request.params,
        ...changes,
      }).success,
    ).toBe(false)
  })

  test('读取上界不能早于起点，但数值策略不内置业务上限', () => {
    expect(
      EventsReadParamsSchema.safeParse({
        threadId: 'thr_1',
        afterSeq: 5,
        throughSeq: 4,
      }).success,
    ).toBe(false)
    expect(
      EventsReadParamsSchema.parse({
        threadId: 'thr_1',
        afterSeq: Number.MAX_SAFE_INTEGER,
        limit: Number.MAX_SAFE_INTEGER,
      }).afterSeq,
    ).toBe(Number.MAX_SAFE_INTEGER)
  })
})

/** 返回页的 Profile/Thread、顺序和继续边界必须自洽。 */
describe('固定窗口事件页', () => {
  const first = fixtures.read.response.result

  test.each([first, fixtures.middlePage, fixtures.lastPage])(
    '事件页可以通过 JSON 往返 %#',
    (input) => {
      expect<unknown>(
        EventsReadResultSchema.parse(JSON.parse(JSON.stringify(input))),
      ).toEqual(input)
    },
  )

  test('后续页保持同一窗口，续读最终显式结束', () => {
    const pages = [first, fixtures.middlePage, fixtures.lastPage].map((page) =>
      EventsReadResultSchema.parse(page),
    )
    expect(pages[0].nextAfterSeq).toBe(pages[1].afterSeq)
    expect(pages[1].nextAfterSeq).toBe(pages[2].afterSeq)
    expect(pages[2].nextAfterSeq).toBeNull()
    expect(pages.every((page) => page.throughSeq === 6)).toBe(true)
    expect(
      pages.flatMap((page) => page.events.map((event) => event.seq)),
    ).toEqual([1, 2, 3, 4, 5, 6])
  })

  test.each([
    {
      profileId: 'profile-1',
      threadId: 'thr_1',
      afterSeq: 0,
      throughSeq: 0,
      events: [],
      nextAfterSeq: null,
    },
    {
      profileId: 'profile-1',
      threadId: 'thr_1',
      afterSeq: 4,
      throughSeq: 6,
      events: [],
      nextAfterSeq: null,
    },
  ])('空的已完成窗口不自动制造更多页 %#', (page) => {
    expect<unknown>(EventsReadResultSchema.parse(page)).toEqual(page)
  })

  test.each([
    { profileId: '' },
    { threadId: '' },
    { profileId: 'other-profile' },
    { threadId: 'other-thread' },
    { afterSeq: 1 },
    { throughSeq: 1, nextAfterSeq: null },
    { events: [] },
    { events: [...first.events].reverse() },
    { nextAfterSeq: 0 },
    { nextAfterSeq: 1 },
    { nextAfterSeq: 6 },
    { nextAfterSeq: undefined },
    { hasMore: true },
  ])('拒绝混合范围、乱序和错误续读声明 %#', (changes) => {
    expect(
      EventsReadResultSchema.safeParse({ ...first, ...changes }).success,
    ).toBe(false)
  })

  test('事件 seq 重复或同一 eventId 出现在不同位置都被拒绝', () => {
    const started = fixtures.middlePage.events[0]
    const created = fixtures.middlePage.events[1]
    expect(
      EventsReadResultSchema.safeParse({
        ...fixtures.middlePage,
        events: [started, { ...started, eventId: 'different-id' }],
      }).success,
    ).toBe(false)
    const result = EventsReadResultSchema.safeParse({
      ...fixtures.middlePage,
      events: [started, { ...created, eventId: started.eventId }],
    })
    expect(result.success).toBe(false)
    if (!result.success)
      expect(
        result.error.issues.some(
          (issue) => issue.path.join('.') === 'events.1.eventId',
        ),
      ).toBe(true)
  })

  test('允许严格递增但非相邻的序号，不将序号差自动当成空数组长度', () => {
    const event = fixtures.middlePage.events[0]
    const page = EventsReadResultSchema.parse({
      ...fixtures.middlePage,
      events: [event],
      throughSeq: 6,
      nextAfterSeq: event.seq,
    })
    expect(page.afterSeq).toBe(2)
    expect(page.nextAfterSeq).toBe(3)
    expect(
      EventsReadResultSchema.parse({ ...page, afterSeq: 0, events: [event] })
        .events[0].seq,
    ).toBe(3)
  })

  test('未知控制事件不能借事件页的 JSON 数组透传', () => {
    expect(
      EventsReadResultSchema.safeParse({
        ...first,
        events: [{ ...first.events[0], type: 'unknown/control' }],
      }).success,
    ).toBe(false)
  })

  test('返回字段完整且范围上界不能倒退', () => {
    for (const key of Object.keys(first)) {
      const page: Record<string, unknown> = { ...first }
      delete page[key]
      expect(EventsReadResultSchema.safeParse(page).success).toBe(false)
    }
    expect(
      EventsReadResultSchema.safeParse({
        ...first,
        afterSeq: 6,
        throughSeq: 5,
        events: [],
        nextAfterSeq: null,
      }).success,
    ).toBe(false)
  })
})

/** 绑定由当前已认证连接创建，客户端只选择 Thread 和接续起点。 */
describe('建立与取消订阅', () => {
  test.each([
    { afterSeq: -1 },
    { afterSeq: undefined },
    { afterSeq: '4' },
    { subscriptionId: 'client-chosen-id' },
    { profileId: 'other-profile' },
    { connectionId: 'other-connection' },
    { cursor: 'page-2' },
    { throughSeq: 6 },
    { limit: 20 },
  ])('订阅参数拒绝无效游标和宿主绑定覆盖 %#', (changes) => {
    expect(
      ThreadSubscribeParamsSchema.safeParse({
        ...fixtures.subscribe.request.params,
        ...changes,
      }).success,
    ).toBe(false)
  })

  test('可以从 0 接续，订阅凭据水位与客户端已应用边界分别表达', () => {
    expect(
      ThreadSubscribeParamsSchema.parse({ threadId: 'thr_1', afterSeq: 0 })
        .afterSeq,
    ).toBe(0)
    const result = ThreadSubscribeResultSchema.parse(
      fixtures.subscribe.response.result,
    )
    expect(result.afterSeq).toBe(4)
    expect(result.throughSeq).toBe(6)
    expect(result.status).toBe('subscribed')
  })

  test.each([
    { subscriptionId: '' },
    { profileId: '' },
    { threadId: '' },
    { throughSeq: 3 },
    { status: 'running' },
    { events: [] },
  ])('订阅结果拒绝错误绑定、倒退水位和执行状态 %#', (changes) => {
    expect(
      ThreadSubscribeResultSchema.safeParse({
        ...fixtures.subscribe.response.result,
        ...changes,
      }).success,
    ).toBe(false)
  })

  test.each([
    {},
    { threadId: 'thr_1' },
    { subscriptionId: 'subscription_1' },
    { threadId: 'thr_1', subscriptionId: '' },
    {
      threadId: 'thr_1',
      subscriptionId: 'subscription_1',
      connectionId: 'other-connection',
    },
    { threadId: 'thr_1', subscriptionId: 'subscription_1', turnId: 'turn_1' },
  ])('取消订阅必须提供精确的当前连接绑定目标 %#', (params) => {
    expect(ThreadUnsubscribeParamsSchema.safeParse(params).success).toBe(false)
  })

  test.each(['unsubscribed', 'not_found'])('取消绑定确认允许 %s', (status) => {
    expect(
      ThreadUnsubscribeResultSchema.parse({
        ...fixtures.unsubscribe.response.result,
        status,
      }).status,
    ).toBe(status)
  })

  test.each([
    { threadId: '' },
    { subscriptionId: '' },
    { status: 'cancelled' },
    { turnId: 'turn_1' },
  ])('取消订阅确认不混入执行取消或其他身份 %#', (changes) => {
    expect(
      ThreadUnsubscribeResultSchema.safeParse({
        ...fixtures.unsubscribe.response.result,
        ...changes,
      }).success,
    ).toBe(false)
  })
})

/** 通知只携带订阅投递上下文和已知事实，不携带请求 ID。 */
describe('thread/event 通知', () => {
  test.each(fixtures.notifications)(
    '回补和实时通知均可通过 JSON 往返 %#',
    (input) => {
      const notification = ThreadEventNotificationSchema.parse(input)
      expect<unknown>(
        parseJsonRpcMessage(JSON.stringify(notification)),
      ).toEqual({ success: true, data: input })
    },
  )

  test('通知接续边界形成顺序链，允许超过订阅时的回补水位', () => {
    const subscription = ThreadSubscribeResultSchema.parse(
      fixtures.subscribe.response.result,
    )
    const notifications = fixtures.notifications.map((input) =>
      ThreadEventNotificationSchema.parse(input),
    )
    let afterSeq = subscription.afterSeq
    for (const { params } of notifications) {
      expect(params.subscriptionId).toBe(subscription.subscriptionId)
      expect(params.event.profileId).toBe(subscription.profileId)
      expect(params.event.threadId).toBe(subscription.threadId)
      expect(params.afterSeq).toBe(afterSeq)
      afterSeq = params.event.seq
    }
    expect(afterSeq).toBeGreaterThan(subscription.throughSeq)
  })

  test('订阅投递边界与 Item 增量的 previousSeq 是两个层次', () => {
    const event = fixtures.notifications[0].params.event
    const params = ThreadEventParamsSchema.parse({
      subscriptionId: 'subscription_1',
      afterSeq: 19,
      event: { ...event, eventId: 'event_20', seq: 20 },
    })
    if (params.event.type !== 'item/text_delta')
      throw new Error('Expected delta')
    expect(params.afterSeq).toBe(19)
    expect(params.event.payload.previousSeq).toBe(4)
  })

  test.each([
    { id: 0 },
    { id: undefined },
    { jsonrpc: '1.0' },
    { method: 'events/read' },
    { params: undefined },
    { result: {} },
    { error: { code: -32603, message: 'Failure' } },
  ])('通知拒绝请求 ID、响应字段和错误方法 %#', (changes) => {
    expect(
      ThreadEventNotificationSchema.safeParse({
        ...fixtures.notifications[0],
        ...changes,
      }).success,
    ).toBe(false)
  })

  test.each([
    { subscriptionId: '' },
    { afterSeq: -1 },
    { afterSeq: 5 },
    { afterSeq: 6 },
    { event: undefined },
    { threadId: 'other-thread' },
  ])('通知载荷拒绝无效绑定、非前进边界和冗余范围字段 %#', (changes) => {
    expect(
      ThreadEventParamsSchema.safeParse({
        ...fixtures.notifications[0].params,
        ...changes,
      }).success,
    ).toBe(false)
  })

  test('通知只接受已知生命周期事实，事实内不混入传输绑定', () => {
    const input = fixtures.notifications[0]
    expect(
      ThreadEventNotificationSchema.safeParse({
        ...input,
        params: {
          ...input.params,
          event: { ...input.params.event, type: 'unknown/control' },
        },
      }).success,
    ).toBe(false)
    expect(
      HarnessLifecycleEventSchema.safeParse({
        ...input.params.event,
        subscriptionId: input.params.subscriptionId,
      }).success,
    ).toBe(false)
  })
})

/** 现有能力和错误契约可组合；这些测试不模拟服务端订阅状态机。 */
describe('事件流协议组合', () => {
  test('Profile 与初始化绑定一致，订阅能力和限额由服务端读取', () => {
    const initialized = InitializeResultSchema.parse(
      initializeFixture.response.result,
    )
    const result = ThreadSubscribeResultSchema.parse(
      fixtures.subscribe.response.result,
    )
    expect(result.profileId).toBe(initialized.session.profileId)
    expect(initialized.capabilities.transport.subscriptions).toBe(true)
    expect(
      initialized.capabilities.transport.maxSubscriptionsPerConnection,
    ).toBeGreaterThan(0)
  })

  test('游标过期复用已有业务错误，并保留所需快照边界', () => {
    const response = JsonRpcErrorResponseSchema.parse(
      fixtures.expiredErrorResponse,
    )
    expect(response.error.data).toMatchObject({
      code: HARNESS_ERROR_CODES.CURSOR_EXPIRED,
      retryable: false,
      snapshotThroughSeq: 6,
    })
    expect(EventsReadSuccessResponseSchema.safeParse(response).success).toBe(
      false,
    )
  })

  test('JSON 守卫拒绝事件数组 getter，且不触发读取', () => {
    let reads = 0
    const result = { ...fixtures.read.response.result }
    Object.defineProperty(result, 'events', {
      enumerable: true,
      get() {
        reads += 1
        return []
      },
    })
    expect(EventsReadResultSchema.safeParse(result).success).toBe(false)
    expect(reads).toBe(0)
  })

  test('Schema 单向推导、方法字面量与通知载荷收窄保持一致', () => {
    expectTypeOf(
      EventsReadParamsSchema.parse(fixtures.read.request.params),
    ).toEqualTypeOf<EventsReadParams>()
    const notification: ThreadEventNotification =
      ThreadEventNotificationSchema.parse(fixtures.notifications[0])
    expectTypeOf(notification.method).toEqualTypeOf<
      typeof THREAD_EVENT_METHOD
    >()
    if (notification.params.event.type === 'item/text_delta') {
      expectTypeOf(
        notification.params.event.payload.delta,
      ).toEqualTypeOf<string>()
    }
  })
})
