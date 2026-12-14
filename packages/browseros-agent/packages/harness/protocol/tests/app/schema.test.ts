import { describe, expect, expectTypeOf, test } from 'bun:test'
import { z } from 'zod'
import type {
  HarnessClientNotification,
  HarnessClientNotificationMethod,
  HarnessNotification,
  HarnessNotificationMethod,
  HarnessRequest,
  HarnessRequestMethod,
  HarnessResponse,
  HarnessServerNotification,
  HarnessServerNotificationMethod,
} from '../../src/app/methods'
import {
  createHarnessResponseSchema,
  HarnessClientNotificationSchema,
  HarnessClientNotificationSchemas,
  HarnessNotificationMethodSchema,
  HarnessNotificationSchema,
  HarnessNotificationSchemas,
  HarnessRequestMethodSchema,
  HarnessRequestSchema,
  HarnessRequestSchemas,
  HarnessServerNotificationSchema,
  HarnessServerNotificationSchemas,
  HarnessSuccessResponseSchemas,
  parseHarnessRequest,
} from '../../src/app/schema'
import { JSON_RPC_ERROR_CODES } from '../../src/rpc/errors'
import {
  JsonRpcErrorResponseSchema,
  JsonRpcSuccessResponseSchema,
  parseJsonRpcMessage,
} from '../../src/rpc/schema'
import approvalFixture from './fixtures/approval.json'
import { browserTurnFixture } from './fixtures/browser-turn'
import capabilitiesFixture from './fixtures/capabilities.json'
import diagnosticsFixture from './fixtures/diagnostics.json'
import diagnosticsExportFixture from './fixtures/diagnostics-export.json'
import eventFixture from './fixtures/event-stream.json'
import healthFixture from './fixtures/health.json'
import historyFixture from './fixtures/history.json'
import initializeFixture from './fixtures/initialize.json'
import modelFixture from './fixtures/model.json'
import pluginsFixture from './fixtures/plugins.json'
import rolloutFixture from './fixtures/rollout.json'
import fixtures from './fixtures/schema.json'
import threadFixture from './fixtures/thread.json'
import turnFixture from './fixtures/turn.json'
import { workspaceReadFixture } from './fixtures/workspace-read'

/** 复用既有 wire 样例，所有请求与结果必须能通过统一入口。 */
const messages = {
  initialize: initializeFixture,
  'health/ping': healthFixture,
  'capabilities/read': capabilitiesFixture,
  'model/list': modelFixture,
  'plugins/snapshot': pluginsFixture,
  'rollout/export': rolloutFixture,
  'diagnostics/export': diagnosticsExportFixture,
  'diagnostics/read': diagnosticsFixture,
  'thread/create': threadFixture.create,
  'thread/read': threadFixture.read,
  'thread/list': threadFixture.list,
  'thread/resume': threadFixture.resume,
  'turn/start': turnFixture.start,
  'browser/turn/thread/create': browserTurnFixture.create,
  'browser/turn/start': browserTurnFixture.start,
  'browser/turn/approval/read': browserTurnFixture.approval,
  'browser/turn/approval/receipt/read': browserTurnFixture.approvalReceipt,
  'browser/turn/result/read': browserTurnFixture.result,
  'workspace/read/grant/current': workspaceReadFixture.grant,
  'workspace/read/grant/watch': workspaceReadFixture.watch,
  'workspace/read/thread/create': workspaceReadFixture.create,
  'workspace/read/start': workspaceReadFixture.start,
  'workspace/read/admission': workspaceReadFixture.admission,
  'workspace/read/result': workspaceReadFixture.result,
  'turn/read': turnFixture.read,
  'turn/interrupt': turnFixture.interrupt,
  'approval/respond': approvalFixture,
  'events/read': eventFixture.read,
  'thread/subscribe': eventFixture.subscribe,
  'thread/unsubscribe': eventFixture.unsubscribe,
  'history/read': historyFixture,
} satisfies Record<
  HarnessRequestMethod,
  { request: unknown; response: unknown }
>

test('固定 Browser Turn 只收原授予和文本，拒绝身份、路由与预算覆盖', () => {
  const start = browserTurnFixture.start.request
  for (const override of [
    { grantId: 'selected-tab' },
    { tabId: 1 },
    { profileId: 'foreign' },
    { budget: {} },
    { model: 'other' },
    { input: [{ type: 'image' }] },
  ]) {
    expect(
      HarnessRequestSchema.safeParse({
        ...start,
        params: { ...start.params, ...override },
      }).success,
    ).toBe(false)
  }
  expect(
    HarnessRequestSchema.safeParse({
      ...browserTurnFixture.create.request,
      params: {},
    }).success,
  ).toBe(false)
})

test('Browser 审批读取只绑定原 Turn 与同一快照', () => {
  const { request, response } = browserTurnFixture.approval
  expect(
    HarnessRequestSchema.safeParse({
      ...request,
      params: { ...request.params, approvalId: 'other' },
    }).success,
  ).toBe(false)
  const { threadId, turnId } = response.result.snapshot.turn
  const schema = HarnessSuccessResponseSchemas['browser/turn/approval/read']
  const pending = {
    ...approvalFixture.pending,
    threadId,
    turnId,
    toolName: 'delegate_agent',
  }
  expect(
    schema.safeParse({
      ...response,
      result: { ...response.result, pendingApproval: pending },
    }).success,
  ).toBe(true)
  expect(
    schema.safeParse({
      ...response,
      result: {
        ...response.result,
        pendingApproval: { ...pending, turnId: 'other' },
      },
    }).success,
  ).toBe(false)
})

test('Browser 审批回执查询只接受原身份并允许明确的空决定', () => {
  const { request, response } = browserTurnFixture.approvalReceipt
  for (const params of [
    { ...request.params, decision: 'approve_once' },
    { ...request.params, profileId: 'foreign' },
    { ...request.params, invocationId: '' },
  ])
    expect(HarnessRequestSchema.safeParse({ ...request, params }).success).toBe(
      false,
    )
  const schema =
    HarnessSuccessResponseSchemas['browser/turn/approval/receipt/read']
  expect(
    schema.safeParse({ ...response, result: { receipt: null } }).success,
  ).toBe(true)
  expect(
    schema.safeParse({
      ...response,
      result: { receipt: { ...response.result.receipt, decision: 'reject' } },
    }).success,
  ).toBe(true)
  expect(schema.safeParse({ ...response, result: {} }).success).toBe(false)
})

test('Browser 正文只交付有界的原助手文本和读水位', () => {
  const { request, response } = browserTurnFixture.result
  const { summary } = response.result
  const schema = HarnessSuccessResponseSchemas['browser/turn/result/read']
  expect(
    HarnessRequestSchema.safeParse({
      ...request,
      params: { ...request.params, itemId: 'other-item' },
    }).success,
  ).toBe(false)
  expect(
    schema.safeParse({ ...response, result: { summary: null } }).success,
  ).toBe(true)
  for (const fields of [
    { itemSeq: summary.acceptedSeq },
    { throughSeq: summary.itemSeq - 1 },
    { text: ' ' },
    { text: '页'.repeat(22_000) },
    { rawSnapshot: 'private' },
  ])
    expect(
      schema.safeParse({
        ...response,
        result: { summary: { ...summary, ...fields } },
      }).success,
    ).toBe(false)
})

test('固定读取拒绝调用方身份、原生根路径及工具覆盖', () => {
  const start = workspaceReadFixture.start.request
  for (const fields of [
    { root: 'C:/private' },
    { workspaceId: 'C:/private' },
    { principal: { profileId: 'foreign' } },
    { tool: 'other-tool' },
    { path: '' },
  ]) {
    expect(
      HarnessRequestSchema.safeParse({
        ...start,
        params: { ...start.params, ...fields },
      }).success,
    ).toBe(false)
  }
  expect(
    HarnessRequestSchema.safeParse({
      ...workspaceReadFixture.create.request,
      params: {},
    }).success,
  ).toBe(false)
})

test('当前授予查询由 Host 定位，只返回原 UUID 或明确的 null', () => {
  const { request, response } = workspaceReadFixture.grant
  for (const params of [{}, { profileId: 'foreign' }, response.result])
    expect(HarnessRequestSchema.safeParse({ ...request, params }).success).toBe(
      false,
    )
  const schema = HarnessSuccessResponseSchemas['workspace/read/grant/current']
  expect(
    schema.parse({ ...response, result: { workspaceId: null } }).result,
  ).toEqual({ workspaceId: null })
  for (const result of [
    {},
    { workspaceId: 'C:/private' },
    { ...response.result, root: 'C:/private' },
    { ...response.result, hostEpoch: 'another-epoch' },
  ])
    expect(schema.safeParse({ ...response, result }).success).toBe(false)
})

test('只读核对要求完整原参数，结果仅含原凭据或 null', () => {
  const { request, response } = workspaceReadFixture.admission
  expect(
    HarnessRequestSchema.safeParse({
      ...request,
      params: {
        threadId: request.params.threadId,
        clientRequestId: request.params.clientRequestId,
      },
    }).success,
  ).toBe(false)
  expect(
    HarnessRequestSchema.safeParse({
      ...request,
      params: { ...request.params, profileId: 'foreign' },
    }).success,
  ).toBe(false)
  const schema = HarnessSuccessResponseSchemas['workspace/read/admission']
  expect(
    schema.parse({ ...response, result: { receipt: null } }).result,
  ).toEqual({
    receipt: null,
  })
  for (const result of [{}, { ...response.result, path: 'private.txt' }])
    expect(schema.safeParse({ ...response, result }).success).toBe(false)
})

test('结果查询只收原 Turn，预览核对 UTF-8 和截断计数', () => {
  const { request, response } = workspaceReadFixture.result
  expect(
    HarnessRequestSchema.safeParse({
      ...request,
      params: { ...request.params, workspaceId: crypto.randomUUID() },
    }).success,
  ).toBe(false)
  const schema = HarnessSuccessResponseSchemas['workspace/read/result']
  for (const result of [
    { ...response.result, omittedBytes: 1 },
    { ...response.result, text: '字'.repeat(3000), bytes: 9000 },
    { ...response.result, path: 'file.txt' },
  ]) {
    expect(schema.safeParse({ ...response, result }).success).toBe(false)
  }
  expect(
    schema.safeParse({
      ...response,
      result: { ...response.result, text: '', bytes: 0 },
    }).success,
  ).toBe(true)
})

/** 泛型 Client 可按等待表中的方法取得准确响应类型。 */
function readResponse<TMethod extends HarnessRequestMethod>(
  method: TMethod,
  value: unknown,
): HarnessResponse<TMethod> {
  return createHarnessResponseSchema(method).parse(value)
}

/** 故意无效的调用只由 tsc 检查，不在运行时执行。 */
function _checkRejectedConsumers() {
  // @ts-expect-error 未知方法不能用于构造响应校验器。
  createHarnessResponseSchema('unknown/method')
  // @ts-expect-error 通知名不属于请求方法。
  createHarnessResponseSchema('thread/event')
  // @ts-expect-error 聚合请求需先按 method 收窄，不能直接断言为历史方法。
  const _specificRequest: HarnessRequest<'history/read'> =
    HarnessRequestSchema.parse(historyFixture.request)
  // @ts-expect-error 历史响应类型不能交给活性探测的等待请求。
  const _wrongResponse: HarnessResponse<'health/ping'> = readResponse(
    'history/read',
    historyFixture.response,
  )
  // @ts-expect-error Host 通知不能作为 Client 通知。
  const _wrongDirection: HarnessClientNotification =
    HarnessServerNotificationSchema.parse(eventFixture.notifications[0])
}

for (const [name, fixture] of Object.entries(messages)) {
  const method = HarnessRequestMethodSchema.parse(name)
  describe(`${method} 统一入口`, () => {
    test('对象和文本请求都得到同一份完整消息', () => {
      expect<unknown>(HarnessRequestSchema.parse(fixture.request)).toEqual(
        fixture.request,
      )
      expect<unknown>(
        parseHarnessRequest(JSON.stringify(fixture.request)),
      ).toEqual({
        success: true,
        data: fixture.request,
      })
    })

    test('按原方法选择成功响应，并复用通用错误响应', () => {
      const schema = createHarnessResponseSchema(method)
      expect<unknown>(schema.parse(fixture.response)).toEqual(fixture.response)
      expect<unknown>(
        schema.parse(approvalFixture.expiredErrorResponse),
      ).toEqual(approvalFixture.expiredErrorResponse)
    })

    test.each([{ params: { unexpected: true } }, { params: [] }])(
      '错误参数由对应方法拒绝 %#',
      ({ params }) => {
        const input = { ...fixture.request, params }
        expect(HarnessRequestSchema.safeParse(input).success).toBe(false)
        const parsed = parseHarnessRequest(JSON.stringify(input))
        expect(parsed.success).toBe(false)
        if (!parsed.success) {
          expect(parsed.id).toBe(fixture.request.id)
          expect(parsed.error.code).toBe(JSON_RPC_ERROR_CODES.INVALID_PARAMS)
        }
      },
    )
  })
}

describe('封闭方法表与 JSON 防护', () => {
  test('注册表冻结且请求/结果恰好覆盖全部已知方法', () => {
    expect(Object.keys(HarnessRequestSchemas).sort()).toEqual(
      Object.keys(messages).sort(),
    )
    expect(Object.keys(HarnessSuccessResponseSchemas).sort()).toEqual(
      Object.keys(messages).sort(),
    )
    for (const registry of [
      HarnessRequestSchemas,
      HarnessSuccessResponseSchemas,
      HarnessClientNotificationSchemas,
      HarnessServerNotificationSchemas,
      HarnessNotificationSchemas,
    ]) {
      expect(Object.isFrozen(registry)).toBe(true)
    }
    expectTypeOf<
      keyof typeof HarnessRequestSchemas
    >().toEqualTypeOf<HarnessRequestMethod>()
    expectTypeOf<
      keyof typeof HarnessSuccessResponseSchemas
    >().toEqualTypeOf<HarnessRequestMethod>()
  })

  test.each(fixtures.unknownMethods)(
    '未知或继承的方法 %s 不会被派发',
    (method) => {
      const input = { jsonrpc: '2.0', id: 0, method }
      expect(HarnessRequestMethodSchema.safeParse(method).success).toBe(false)
      expect(HarnessRequestSchema.safeParse(input).success).toBe(false)
      const parsed = parseHarnessRequest(JSON.stringify(input))
      expect(parsed.success).toBe(false)
      if (!parsed.success) {
        expect(parsed.id).toBe(0)
        expect(parsed.error.code).toBe(JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND)
      }
      expect(() =>
        Reflect.apply(createHarnessResponseSchema, undefined, [method]),
      ).toThrow(z.ZodError)
    },
  )

  test.each([null, 1, {}, [], undefined].map((method) => ({ method })))(
    '方法名不接受非字符串 %#',
    ({ method }) => {
      expect(HarnessRequestMethodSchema.safeParse(method).success).toBe(false)
      expect(HarnessNotificationMethodSchema.safeParse(method).success).toBe(
        false,
      )
    },
  )

  test('合法 JSON 的 null 原型对象仍可作为请求', () => {
    const request = Object.assign(Object.create(null), healthFixture.request)
    expect<unknown>(HarnessRequestSchema.parse(request)).toEqual(
      healthFixture.request,
    )
  })

  test.each(['method', 'params'])(
    '读取 %s 前拒绝 getter，且不执行它',
    (field) => {
      let reads = 0
      const input = { ...historyFixture.request }
      Object.defineProperty(input, field, {
        enumerable: true,
        get() {
          reads += 1
          return field === 'method'
            ? 'history/read'
            : historyFixture.request.params
        },
      })
      expect(HarnessRequestSchema.safeParse(input).success).toBe(false)
      expect(reads).toBe(0)
    },
  )

  test('具体方法的参数错误路径不会被聚合入口吞掉', () => {
    const result = HarnessRequestSchema.safeParse({
      ...eventFixture.read.request,
      params: { threadId: 'thr_1', afterSeq: 5, throughSeq: 4 },
    })
    expect(result.success).toBe(false)
    if (!result.success)
      expect(
        result.error.issues.some(
          (issue) => issue.path.join('.') === 'params.throughSeq',
        ),
      ).toBe(true)
  })

  test('查询参数中的 Profile 覆盖仍按原 Schema 拒绝', () => {
    const request = {
      ...historyFixture.request,
      params: { ...historyFixture.request.params, profileId: 'other-profile' },
    }
    expect(HarnessRequestSchema.safeParse(request).success).toBe(false)
    expect(parseHarnessRequest(JSON.stringify(request))).toMatchObject({
      success: false,
      id: historyFixture.request.id,
      error: { code: JSON_RPC_ERROR_CODES.INVALID_PARAMS },
    })
  })
})

describe('通知方向与业务载荷', () => {
  const initialized = initializeFixture.initialized
  const event = eventFixture.notifications[0]

  test('合并表的通知各自只属于一个发送方向', () => {
    expect(Object.keys(HarnessNotificationSchemas).sort()).toEqual([
      'initialized',
      'thread/event',
      'workspace/read/grant/changed',
    ])
    expect(Object.keys(HarnessClientNotificationSchemas)).toEqual([
      'initialized',
    ])
    expect(Object.keys(HarnessServerNotificationSchemas)).toEqual([
      'thread/event',
      'workspace/read/grant/changed',
    ])
    expectTypeOf<
      keyof typeof HarnessNotificationSchemas
    >().toEqualTypeOf<HarnessNotificationMethod>()
    expectTypeOf<
      keyof typeof HarnessClientNotificationSchemas
    >().toEqualTypeOf<HarnessClientNotificationMethod>()
    expectTypeOf<
      keyof typeof HarnessServerNotificationSchemas
    >().toEqualTypeOf<HarnessServerNotificationMethod>()
  })

  test('授予变更不携带授予数据、参数或请求 ID', () => {
    const { changed } = workspaceReadFixture.watch
    expect(HarnessServerNotificationSchema.parse(changed)).toEqual(changed)
    expect(HarnessClientNotificationSchema.safeParse(changed).success).toBe(
      false,
    )
    for (const extra of [
      { params: {} },
      { workspaceId: crypto.randomUUID() },
      { id: 1 },
    ])
      expect(
        HarnessServerNotificationSchema.safeParse({ ...changed, ...extra })
          .success,
      ).toBe(false)
  })

  test('两个方向的合法通知可组合并 JSON 往返', () => {
    expect<unknown>(HarnessClientNotificationSchema.parse(initialized)).toEqual(
      initialized,
    )
    expect<unknown>(HarnessServerNotificationSchema.parse(event)).toEqual(event)
    for (const input of [initialized, event]) {
      const notification = HarnessNotificationSchema.parse(input)
      expect<unknown>(notification).toEqual(input)
      expect<unknown>(
        parseJsonRpcMessage(JSON.stringify(notification)),
      ).toEqual({
        success: true,
        data: input,
      })
    }
  })

  test('对端方向的通知被拒绝，并标明 method 位置', () => {
    for (const result of [
      HarnessClientNotificationSchema.safeParse(event),
      HarnessServerNotificationSchema.safeParse(initialized),
    ]) {
      expect(result.success).toBe(false)
      if (!result.success)
        expect(
          result.error.issues.some(
            (issue) => issue.path.join('.') === 'method',
          ),
        ).toBe(true)
    }
  })

  test.each([
    'constructor',
    '__proto__',
    'approval/requested',
    'item/text_delta',
    'turn/start',
  ])('拒绝非通知方法 %s', (method) => {
    expect(HarnessNotificationMethodSchema.safeParse(method).success).toBe(
      false,
    )
    expect(
      HarnessNotificationSchema.safeParse({ ...event, method }).success,
    ).toBe(false)
  })

  test.each([
    { ...initialized, id: 0 },
    { ...initialized, params: {} },
    { ...initialized, params: undefined },
    { ...event, id: 0 },
    { ...event, result: {} },
    { ...event, params: undefined },
  ])('通知不能混入请求/响应或错误参数字段 %#', (input) => {
    expect(HarnessNotificationSchema.safeParse(input).success).toBe(false)
  })

  test('已知通知仍检查订阅边界和持久事件版本', () => {
    const result = HarnessServerNotificationSchema.safeParse({
      ...event,
      params: { ...event.params, afterSeq: event.params.event.seq },
    })
    expect(result.success).toBe(false)
    if (!result.success)
      expect(
        result.error.issues.some(
          (issue) => issue.path.join('.') === 'params.event.seq',
        ),
      ).toBe(true)
    expect(
      HarnessServerNotificationSchema.safeParse({
        ...event,
        params: {
          ...event.params,
          event: { ...event.params.event, schemaVersion: 2 },
        },
      }).success,
    ).toBe(false)
  })

  test('入口输出保持对应方向和事件判别类型', () => {
    expectTypeOf<
      z.infer<typeof HarnessClientNotificationSchema>
    >().toEqualTypeOf<HarnessClientNotification>()
    expectTypeOf<
      z.infer<typeof HarnessServerNotificationSchema>
    >().toEqualTypeOf<HarnessServerNotification>()
    expectTypeOf<
      z.infer<typeof HarnessNotificationSchema>
    >().toEqualTypeOf<HarnessNotification>()
    const notification = HarnessServerNotificationSchema.parse(event)
    if (
      notification.method !== 'thread/event' ||
      notification.params.event.type !== 'item/text_delta'
    )
      throw new Error('Expected delta')
    expectTypeOf(
      notification.params.event.payload.delta,
    ).toEqualTypeOf<string>()
    expect(notification.params.event.payload.delta).toBe('A😀')
  })
})

describe('按请求方法验证响应', () => {
  const schema = createHarnessResponseSchema('health/ping')

  test('通用 RPC 接受的其他结果不能冒充指定方法的结果', () => {
    expect(
      JsonRpcSuccessResponseSchema.safeParse(historyFixture.response).success,
    ).toBe(true)
    expect(schema.safeParse(historyFixture.response).success).toBe(false)
  })

  test.each([
    { ...healthFixture.response, id: null },
    { ...healthFixture.response, method: 'health/ping' },
    { ...healthFixture.response, error: { code: -32603, message: 'Failure' } },
    { jsonrpc: '2.0', id: 0, error: { code: -32000, message: 'Failure' } },
    { ...healthFixture.response, result: { status: 'ok' } },
  ])('指定响应仍拒绝错误 envelope、缺失字段及非法业务错误 %#', (input) => {
    expect(schema.safeParse(input).success).toBe(false)
  })

  test('标准错误的 null ID 与独立 ID 匹配规则保持现状', () => {
    const error = {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: 'Parse error' },
    }
    expect<unknown>(schema.parse(error)).toEqual(
      JsonRpcErrorResponseSchema.parse(error),
    )
    // 此入口只校验方法对应的格式，不代替等待表核对实际请求 ID。
    expect(
      schema.parse({ ...healthFixture.response, id: 'another-request' }).id,
    ).toBe('another-request')
  })

  test('泛型调用方也能保留精确的方法响应类型', () => {
    expectTypeOf<z.infer<typeof schema>>().toExtend<
      HarnessResponse<'health/ping'>
    >()
    const response = readResponse('health/ping', healthFixture.response)
    if (response.result === undefined) throw new Error('Expected success')
    expect(response.result.status).toBe('ok')
    expectTypeOf<
      z.infer<typeof HarnessRequestSchema>
    >().toEqualTypeOf<HarnessRequest>()
  })
})

describe('请求文本解析的错误分类', () => {
  test.each(fixtures.parseFailures)(
    '按 RPC 层级保留错误码和可识别 ID %#',
    ({ text, id, code }) => {
      const result = parseHarnessRequest(text)
      expect(result.success).toBe(false)
      if (!result.success) {
        expect(result.id).toBe(id)
        expect(result.error.code).toBe(code)
      }
    },
  )

  test('未知请求可以通过通用 RPC 解析，但不能通过 Harness 方法校验', () => {
    const text = JSON.stringify({
      jsonrpc: '2.0',
      id: 0,
      method: 'unknown/method',
    })
    expect(parseJsonRpcMessage(text).success).toBe(true)
    expect(parseHarnessRequest(text)).toMatchObject({
      success: false,
      id: 0,
      error: { code: JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND },
    })
  })

  test('合法通知使用通知入口，不被请求专用解析器接纳为请求', () => {
    expect(
      HarnessClientNotificationSchema.safeParse(initializeFixture.initialized)
        .success,
    ).toBe(true)
    expect(
      parseHarnessRequest(JSON.stringify(initializeFixture.initialized)),
    ).toMatchObject({
      success: false,
      id: null,
      error: { code: JSON_RPC_ERROR_CODES.INVALID_REQUEST },
    })
  })
})
