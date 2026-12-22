import { describe, expect, expectTypeOf, test } from 'bun:test'
import type { z } from 'zod'
import {
  createPaginationResultSchema,
  type PaginationResult,
} from '../../src/app/common'
import {
  ThreadEventNotificationSchema,
  ThreadSubscribeParamsSchema,
} from '../../src/app/event-stream'
import {
  HISTORY_READ_METHOD,
  type HistoryReadParams,
  HistoryReadParamsSchema,
  type HistoryReadRequest,
  HistoryReadRequestSchema,
  type HistoryReadResult,
  HistoryReadResultSchema,
  type HistoryReadSuccessResponse,
  HistoryReadSuccessResponseSchema,
  HistoryWatchParamsSchema,
  HistoryWatchRequestSchema,
  HistoryWatchSuccessResponseSchema,
} from '../../src/app/history'
import { InitializeResultSchema } from '../../src/app/initialize'
import { type ThreadItem, ThreadItemSchema } from '../../src/app/item'
import { HARNESS_ERROR_CODES } from '../../src/rpc/errors'
import {
  JsonRpcErrorResponseSchema,
  parseJsonRpcMessage,
} from '../../src/rpc/schema'
import fixtures from './fixtures/history.json'
import initializeFixture from './fixtures/initialize.json'
import itemFixture from './fixtures/item.json'

/** RPC 外层保持独立请求和成功响应，不把读取失败折成空历史。 */
describe('history/read RPC', () => {
  test.each([
    { request: fixtures.request, response: fixtures.response },
    { request: fixtures.nextRequest, response: fixtures.nextResponse },
  ])('首个请求和续页消息可以 JSON 往返 %#', ({ request, response }) => {
    const input = HistoryReadRequestSchema.parse(request)
    const output = HistoryReadSuccessResponseSchema.parse(response)
    expect(input.method).toBe(HISTORY_READ_METHOD)
    expect(output.id).toBe(input.id)
    for (const message of [input, output]) {
      expect<unknown>(parseJsonRpcMessage(JSON.stringify(message))).toEqual({
        success: true,
        data: message,
      })
    }
  })

  test.each([0, 'ui:history:1', Number.MAX_SAFE_INTEGER])(
    '保留有效请求 ID %s',
    (id) => {
      expect(
        HistoryReadRequestSchema.parse({ ...fixtures.request, id }).id,
      ).toBe(id)
      expect(
        HistoryReadSuccessResponseSchema.parse({ ...fixtures.response, id }).id,
      ).toBe(id)
    },
  )

  test('请求必须提供 id 和 params，响应必须提供 result', () => {
    const { id: _id, ...withoutId } = fixtures.request
    const { params: _params, ...withoutParams } = fixtures.request
    const { result: _result, ...withoutResult } = fixtures.response
    expect(HistoryReadRequestSchema.safeParse(withoutId).success).toBe(false)
    expect(HistoryReadRequestSchema.safeParse(withoutParams).success).toBe(
      false,
    )
    expect(
      HistoryReadSuccessResponseSchema.safeParse(withoutResult).success,
    ).toBe(false)
  })

  test.each([
    { jsonrpc: '1.0' },
    { id: null },
    { id: 0.5 },
    { method: 'thread/read' },
    { params: undefined },
    { params: [] },
    { result: {} },
    { error: { code: -32603, message: 'Failure' } },
    { profileId: 'other-profile' },
  ])('拒绝非法或混合请求 envelope %#', (changes) => {
    expect(
      HistoryReadRequestSchema.safeParse({ ...fixtures.request, ...changes })
        .success,
    ).toBe(false)
  })

  test.each([
    { jsonrpc: '1.0' },
    { id: null },
    { result: null },
    { method: 'history/read' },
    { params: {} },
    { error: { code: -32603, message: 'Failure' } },
  ])('拒绝非法或混合成功响应 envelope %#', (changes) => {
    expect(
      HistoryReadSuccessResponseSchema.safeParse({
        ...fixtures.response,
        ...changes,
      }).success,
    ).toBe(false)
  })
})

/** 翻页位置与事件边界分别表达，游标内容由服务端解释。 */
describe('历史读取参数', () => {
  test.each([
    { threadId: 'thr_1' },
    { threadId: 'thr_1', throughSeq: 0 },
    { threadId: 'thr_1', cursor: 'opaque-history-page-2' },
    { threadId: 'thr_1', cursor: '6', throughSeq: 6, limit: 1 },
    {
      threadId: 'imported-thread',
      throughSeq: Number.MAX_SAFE_INTEGER,
      limit: Number.MAX_SAFE_INTEGER,
    },
  ])('接受可选边界且不填充默认分页值 %#', (params) => {
    expect<unknown>(HistoryReadParamsSchema.parse(params)).toEqual(params)
  })

  test.each([
    { threadId: '' },
    { threadId: undefined },
    { threadId: 1 },
    { limit: 0 },
    { limit: -1 },
    { limit: 1.5 },
    { limit: '1' },
    { limit: undefined },
    { limit: Number.MAX_SAFE_INTEGER + 1 },
    { cursor: '' },
    { cursor: 6 },
    { cursor: null },
    { cursor: undefined },
    { throughSeq: -1 },
    { throughSeq: 0.5 },
    { throughSeq: '6' },
    { throughSeq: undefined },
    { throughSeq: Number.MAX_SAFE_INTEGER + 1 },
    { afterSeq: 0 },
    { turnId: 'turn_1' },
    { profileId: 'other-profile' },
    { subjectId: 'other-subject' },
    { path: 'private-history.json' },
    { types: ['assistant_message'] },
    { sortDirection: 'desc' },
  ])('拒绝错误分页、数字边界和范围覆盖 %#', (changes) => {
    expect(
      HistoryReadParamsSchema.safeParse({
        ...fixtures.request.params,
        ...changes,
      }).success,
    ).toBe(false)
  })
})

/** 一页历史必须属于同一范围，并保持创建顺序与快照边界。 */
describe('历史投影页', () => {
  const first = fixtures.response.result
  const last = fixtures.nextResponse.result
  const full = {
    ...first,
    items: [...first.items, ...last.items],
    nextCursor: null,
  }

  test.each([first, last, fixtures.newerResult])(
    '固定边界和新边界的历史均可 JSON 往返 %#',
    (page) => {
      expect<unknown>(
        HistoryReadResultSchema.parse(JSON.parse(JSON.stringify(page))),
      ).toEqual(page)
    },
  )

  test.each([0, 6])('允许在边界 %s 返回空的完成页', (throughSeq) => {
    const page = { ...first, throughSeq, items: [], nextCursor: null }
    expect<unknown>(HistoryReadResultSchema.parse(page)).toEqual(page)
  })

  test.each([
    { profileId: '' },
    { profileId: 'other-profile' },
    { threadId: '' },
    { threadId: 'other-thread' },
    { throughSeq: 0 },
    { throughSeq: -1 },
    { throughSeq: 1.5 },
    { throughSeq: '6' },
    { throughSeq: undefined },
    { throughSeq: Number.MAX_SAFE_INTEGER + 1 },
    { items: null },
    { items: [] },
    { nextCursor: '' },
    { nextCursor: 6 },
    { nextCursor: undefined },
    { afterSeq: 0 },
    { hasMore: true },
    { events: [] },
  ])('拒绝范围混用、越界 Item 和错误分页声明 %#', (changes) => {
    expect(
      HistoryReadResultSchema.safeParse({ ...first, ...changes }).success,
    ).toBe(false)
  })

  test('结果字段均必填，不能用省略 nextCursor 表示末页', () => {
    for (const key of Object.keys(first)) {
      const page: Record<string, unknown> = { ...first }
      delete page[key]
      expect(HistoryReadResultSchema.safeParse(page).success).toBe(false)
    }
  })

  test('按创建序号排序，拒绝倒序或不同 Item 共用创建序号', () => {
    expect(
      HistoryReadResultSchema.safeParse({
        ...full,
        items: [...full.items].reverse(),
      }).success,
    ).toBe(false)
    expect(
      HistoryReadResultSchema.safeParse({
        ...full,
        items: [first.items[0], { ...last.items[0], createdSeq: 3 }],
      }).success,
    ).toBe(false)
  })

  test('itemId 重复不能借助不同创建序号混入同一页', () => {
    const result = HistoryReadResultSchema.safeParse({
      ...full,
      items: [
        first.items[0],
        { ...last.items[0], itemId: first.items[0].itemId },
      ],
    })
    expect(result.success).toBe(false)
    if (!result.success)
      expect(
        result.error.issues.some(
          (issue) => issue.path.join('.') === 'items.1.itemId',
        ),
      ).toBe(true)
  })

  test('最后更新和时间戳不作为排序键，事件序号也不必相邻', () => {
    const page = HistoryReadResultSchema.parse({
      ...full,
      items: [
        {
          ...first.items[0],
          lastSeq: 6,
          createdAt: 1793491200900,
          updatedAt: 1793491201000,
        },
        { ...last.items[0], lastSeq: 5 },
      ],
    })
    expect(page.items.map((item) => item.createdSeq)).toEqual([3, 5])
    expect(page.items.map((item) => item.lastSeq)).toEqual([6, 5])
  })

  test('快照水位可以高于所有 Item 的最后更新，不从末 Item 推断水位', () => {
    const page = HistoryReadResultSchema.parse({ ...full, throughSeq: 9 })
    expect(Math.max(...page.items.map((item) => item.lastSeq))).toBe(6)
    expect(page.throughSeq).toBe(9)
  })

  test.each(Object.values(itemFixture.payloads))(
    '直接复用公共 Item 的 %s 载荷',
    (payload) => {
      const item = { ...itemFixture.base, payload }
      const page = HistoryReadResultSchema.parse({
        ...first,
        throughSeq: item.lastSeq,
        items: [item],
        nextCursor: null,
      })
      expect<unknown>(page.items[0]).toEqual(ThreadItemSchema.parse(item))
    },
  )

  test('允许未完成文本和没有 Turn 关联的导入消息', () => {
    const page = HistoryReadResultSchema.parse({
      ...full,
      items: full.items.map((item) => ({ ...item, turnId: null })),
    })
    expect(page.items.every((item) => item.turnId === null)).toBe(true)
    expect(page.items[1].payload.type).toBe('assistant_message')
  })

  test('工具结果未知保留错误摘要，不伪造成功或回滚', () => {
    const page = HistoryReadResultSchema.parse({
      ...first,
      throughSeq: itemFixture.base.lastSeq,
      items: [
        {
          ...itemFixture.base,
          payload: {
            ...itemFixture.payloads.toolCall,
            status: 'indeterminate',
            error: { code: 'HOST_INTERRUPTED', message: '调用结果无法确认' },
          },
        },
      ],
      nextCursor: null,
    })
    const payload = page.items[0].payload
    if (payload.type !== 'tool_call') throw new Error('Expected tool call')
    expect(payload.status).toBe('indeterminate')
    expect(payload.error).not.toBeNull()
  })

  test.each([
    { ...first.items[0], payload: { type: 'unknown_item' } },
    { ...first.items[0], createdSeq: 0 },
    { ...last.items[0], lastSeq: 7 },
    { ...last.items[0], rawModelRequest: {} },
  ])('公共 Item 的严格校验在历史中仍生效 %#', (item) => {
    expect(
      HistoryReadResultSchema.safeParse({ ...first, items: [item] }).success,
    ).toBe(false)
  })
})

/** 验证协议的组合边界，不模拟数据库快照或网络交接。 */
describe('历史与事件接续', () => {
  test('续页固定 throughSeq，返回格式兼容公共分页结果', () => {
    const first = HistoryReadResultSchema.parse(fixtures.response.result)
    const request = HistoryReadRequestSchema.parse(fixtures.nextRequest)
    const last = HistoryReadResultSchema.parse(fixtures.nextResponse.result)
    expect<unknown>(request.params.cursor).toBe(first.nextCursor)
    expect(request.params.throughSeq).toBe(first.throughSeq)
    expect(last.throughSeq).toBe(first.throughSeq)
    expect(last.nextCursor).toBeNull()
    const page: PaginationResult<ThreadItem> = {
      items: [...first.items, ...last.items],
      nextCursor: last.nextCursor,
    }
    expect<unknown>(
      createPaginationResultSchema(ThreadItemSchema).parse(page),
    ).toEqual(page)
  })

  test('边界后的更新不能泄漏进旧页，新的完整读取可以包含它', () => {
    const old = HistoryReadResultSchema.parse(fixtures.nextResponse.result)
    const latest = HistoryReadResultSchema.parse(fixtures.newerResult)
    expect(old.items[0].lastSeq).toBe(6)
    expect(latest.items[1].lastSeq).toBe(7)
    expect(
      HistoryReadResultSchema.safeParse({ ...old, items: [latest.items[1]] })
        .success,
    ).toBe(false)
  })

  test('完整历史后按 throughSeq 订阅，文本增量从已有 UTF-16 位置接续', () => {
    const page = HistoryReadResultSchema.parse(fixtures.nextResponse.result)
    const params = ThreadSubscribeParamsSchema.parse({
      threadId: page.threadId,
      afterSeq: page.throughSeq,
    })
    const { event, afterSeq } = ThreadEventNotificationSchema.parse(
      fixtures.notification,
    ).params
    const item = page.items[0]
    if (
      event.type !== 'item/text_delta' ||
      item.payload.type !== 'assistant_message'
    )
      throw new Error('Expected assistant text delta')
    expect(afterSeq).toBe(params.afterSeq)
    expect(event.profileId).toBe(page.profileId)
    expect(event.threadId).toBe(page.threadId)
    expect(event.itemId).toBe(item.itemId)
    expect(event.payload.previousSeq).toBe(item.lastSeq)
    expect(event.payload.textOffset).toBe(item.payload.text.length)
    expect<unknown>(item.payload.text + event.payload.delta).toBe(
      fixtures.newerResult.items[1].payload.text,
    )
  })

  test('Profile 与初始化归属一致，过期继续使用已有错误格式', () => {
    const initialized = InitializeResultSchema.parse(
      initializeFixture.response.result,
    )
    const page = HistoryReadResultSchema.parse(fixtures.response.result)
    expect(page.profileId).toBe(initialized.session.profileId)
    const error = JsonRpcErrorResponseSchema.parse(
      fixtures.expiredErrorResponse,
    )
    expect(error.error.data).toMatchObject({
      code: HARNESS_ERROR_CODES.CURSOR_EXPIRED,
      retryable: false,
      snapshotThroughSeq: 7,
    })
    expect(HistoryReadSuccessResponseSchema.safeParse(error).success).toBe(
      false,
    )
  })

  test('嵌套历史载荷中的 getter 不会被执行', () => {
    let reads = 0
    const payload = { ...fixtures.nextResponse.result.items[0].payload }
    Object.defineProperty(payload, 'text', {
      enumerable: true,
      get() {
        reads += 1
        return 'private'
      },
    })
    expect(
      HistoryReadResultSchema.safeParse({
        ...fixtures.nextResponse.result,
        items: [{ ...fixtures.nextResponse.result.items[0], payload }],
      }).success,
    ).toBe(false)
    expect(reads).toBe(0)
  })

  test('Schema 单向推导，消息类型与公共分页结构保持一致', () => {
    expectTypeOf<
      z.infer<typeof HistoryReadParamsSchema>
    >().toEqualTypeOf<HistoryReadParams>()
    expectTypeOf<
      z.infer<typeof HistoryReadResultSchema>
    >().toEqualTypeOf<HistoryReadResult>()
    expectTypeOf<
      z.infer<typeof HistoryReadRequestSchema>
    >().toExtend<HistoryReadRequest>()
    expectTypeOf<
      z.infer<typeof HistoryReadSuccessResponseSchema>
    >().toExtend<HistoryReadSuccessResponse>()
    expectTypeOf<HistoryReadResult>().toExtend<PaginationResult<ThreadItem>>()
    expectTypeOf<HistoryReadRequest['method']>().toEqualTypeOf<
      typeof HISTORY_READ_METHOD
    >()
  })
})

test('观察只接受原 Thread 和显式正快照上界，回执只确认已监听', () => {
  const { request, response } = fixtures.watch
  expect<unknown>(HistoryWatchRequestSchema.parse(request)).toEqual(request)
  expect<unknown>(HistoryWatchSuccessResponseSchema.parse(response)).toEqual(
    response,
  )
  const { params } = request
  for (const value of [
    { threadId: params.threadId },
    { throughSeq: params.throughSeq },
    { ...params, threadId: '' },
    ...[0, -0, -1, 0.5, Number.MAX_SAFE_INTEGER + 1].map((throughSeq) => ({
      ...params,
      throughSeq,
    })),
    ...[
      'profileId',
      'subjectId',
      'hostEpoch',
      'limit',
      'cursor',
      'afterSeq',
      'query',
      'includeInternal',
    ].map((key) => ({ ...params, [key]: 'bad' })),
  ])
    expect(HistoryWatchParamsSchema.safeParse(value).success).toBe(false)
  expect(
    HistoryWatchSuccessResponseSchema.safeParse({
      ...response,
      result: { ...response.result, throughSeq: 7 },
    }).success,
  ).toBe(false)
})
