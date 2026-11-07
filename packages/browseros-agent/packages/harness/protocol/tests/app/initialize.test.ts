import { describe, expect, test } from 'bun:test'
import {
  HarnessCapabilitiesSchema,
  TransportCapabilitiesSchema,
} from '../../src/app/capabilities'
import {
  InitializedNotificationSchema,
  InitializeParamsSchema,
  InitializeRequestSchema,
  InitializeResultSchema,
  InitializeSessionSchema,
  InitializeSuccessResponseSchema,
} from '../../src/app/initialize'
import { parseJsonRpcMessage } from '../../src/rpc/schema'
import fixtures from './fixtures/initialize.json'

/** 握手请求、成功响应和确认通知共用现有 RPC 消息格式。 */
describe('初始化握手 fixtures', () => {
  test.each([
    ['request', InitializeRequestSchema],
    ['response', InitializeSuccessResponseSchema],
    ['initialized', InitializedNotificationSchema],
  ] as const)('%s 可校验并通过 JSON 文本往返', (name, schema) => {
    const input = fixtures[name]
    expect<unknown>(schema.parse(input)).toEqual(input)
    expect<unknown>(parseJsonRpcMessage(JSON.stringify(input))).toEqual({
      success: true,
      data: input,
    })
  })

  test('请求 ID 和成功响应 ID 可以为 0', () => {
    expect(
      InitializeRequestSchema.parse({ ...fixtures.request, id: 0 }).id,
    ).toBe(0)
    expect(
      InitializeSuccessResponseSchema.parse({ ...fixtures.response, id: 0 }).id,
    ).toBe(0)
  })

  test('可以省略客户端可选能力，不添加隐式默认值', () => {
    const params = {
      protocolVersion: 1,
      clientInfo: { name: 'sdk', version: 'dev' },
    }
    expect<unknown>(InitializeParamsSchema.parse(params)).toEqual(params)
  })
})

/** 客户端只能自报软件与功能信息，不能指定宿主授权身份。 */
describe('初始化请求边界', () => {
  test.each(['profileId', 'subjectId', 'connectionId', 'hostEpoch', 'session'])(
    '拒绝客户端注入身份字段 %s',
    (key) => {
      expect(
        InitializeParamsSchema.safeParse({
          ...fixtures.request.params,
          [key]: 'forged',
        }).success,
      ).toBe(false)
    },
  )

  test.each([0, 2, '1', null])('拒绝不支持的协议版本 %s', (protocolVersion) => {
    expect(
      InitializeParamsSchema.safeParse({
        ...fixtures.request.params,
        protocolVersion,
      }).success,
    ).toBe(false)
  })

  test('通用 RPC 校验和应用协议版本检查分开执行', () => {
    const request = {
      ...fixtures.request,
      params: { ...fixtures.request.params, protocolVersion: 2 },
    }
    expect(parseJsonRpcMessage(JSON.stringify(request)).success).toBe(true)
    const result = InitializeRequestSchema.safeParse(request)
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(
        result.error.issues.some(
          (issue) => issue.path.join('.') === 'params.protocolVersion',
        ),
      ).toBe(true)
    }
  })

  test.each([
    { ...fixtures.request, method: 'thread/create' },
    { ...fixtures.request, id: null },
    { ...fixtures.request, params: undefined },
    { jsonrpc: '2.0', id: 1, method: 'initialize' },
    {
      ...fixtures.request,
      params: { ...fixtures.request.params, capabilities: undefined },
    },
    {
      ...fixtures.request,
      params: {
        ...fixtures.request.params,
        clientInfo: { name: '', version: 'dev' },
      },
    },
    {
      ...fixtures.request,
      params: {
        ...fixtures.request.params,
        clientInfo: { name: 'sdk', version: '' },
      },
    },
    {
      ...fixtures.request,
      params: {
        ...fixtures.request.params,
        capabilities: {
          threadEvents: 'true',
          approvalResponses: true,
          interactionResponses: true,
        },
      },
    },
  ])('拒绝无效初始化请求 %#', (request) => {
    expect(InitializeRequestSchema.safeParse(request).success).toBe(false)
  })
})

/** 成功结果反映 Host 已绑定身份与真实能力，Schema 本身不执行认证。 */
describe('初始化结果边界', () => {
  test.each(['connectionId', 'profileId', 'subjectId'])(
    '身份字段 %s 必须非空',
    (key) => {
      expect(
        InitializeSessionSchema.safeParse({
          ...fixtures.response.result.session,
          [key]: '',
        }).success,
      ).toBe(false)
    },
  )

  test.each([
    { ...fixtures.response.result, protocolVersion: 2 },
    { ...fixtures.response.result, eventSchemaVersion: 0 },
    { ...fixtures.response.result, eventSchemaVersion: 0.5 },
    { ...fixtures.response.result, hostEpoch: '' },
    { ...fixtures.response.result, serverInfo: { name: 'host', version: '' } },
    { ...fixtures.response.result, session: undefined },
    { ...fixtures.response.result, capabilities: undefined },
  ])('拒绝缺失或非法的初始化结果 %#', (result) => {
    expect(InitializeResultSchema.safeParse(result).success).toBe(false)
  })

  test('事件 Schema 版本单独报告，不与应用协议版本混用', () => {
    const result = InitializeResultSchema.parse({
      ...fixtures.response.result,
      eventSchemaVersion: 2,
    })
    expect(result.protocolVersion).toBe(1)
    expect(result.eventSchemaVersion).toBe(2)
  })

  test('没有可用执行驱动时仍可描述控制面能力', () => {
    expect(
      HarnessCapabilitiesSchema.parse({
        ...fixtures.response.result.capabilities,
        drivers: [],
      }).drivers,
    ).toEqual([])
  })

  test('拒绝重复驱动和未声明的驱动类别', () => {
    const driver = fixtures.response.result.capabilities.drivers[0]
    expect(
      HarnessCapabilitiesSchema.safeParse({
        ...fixtures.response.result.capabilities,
        drivers: [driver, driver],
      }).success,
    ).toBe(false)
    expect(
      HarnessCapabilitiesSchema.safeParse({
        ...fixtures.response.result.capabilities,
        drivers: [{ ...driver, kind: 'unknown' }],
      }).success,
    ).toBe(false)
  })

  test.each([
    {
      ...fixtures.response.result.capabilities.transport,
      subscriptions: false,
    },
    {
      ...fixtures.response.result.capabilities.transport,
      maxSubscriptionsPerConnection: 0,
    },
    {
      ...fixtures.response.result.capabilities.transport,
      maxSubscriptionsPerConnection: 0.5,
    },
    { ...fixtures.response.result.capabilities.transport, maxMessageBytes: 0 },
    {
      ...fixtures.response.result.capabilities.transport,
      maxMessageBytes: Number.MAX_SAFE_INTEGER + 1,
    },
    { ...fixtures.response.result.capabilities.transport, kind: 'unknown' },
  ])('拒绝无效或矛盾的传输限制 %#', (transport) => {
    expect(TransportCapabilitiesSchema.safeParse(transport).success).toBe(false)
  })

  test('不支持订阅的连接显式报告零订阅限额', () => {
    const transport = {
      kind: 'stdio',
      subscriptions: false,
      maxMessageBytes: 4096,
      maxSubscriptionsPerConnection: 0,
    }
    expect<unknown>(TransportCapabilitiesSchema.parse(transport)).toEqual(
      transport,
    )
  })
})

/** 客户端确认通知严格省略 ID 和参数。 */
describe('initialized 通知边界', () => {
  test.each([
    { ...fixtures.initialized, id: 1 },
    { ...fixtures.initialized, id: null },
    { ...fixtures.initialized, params: {} },
    { ...fixtures.initialized, params: undefined },
    { ...fixtures.initialized, method: 'initialize' },
    { ...fixtures.initialized, jsonrpc: '1.0' },
  ])('拒绝无效确认通知 %#', (notification) => {
    expect(InitializedNotificationSchema.safeParse(notification).success).toBe(
      false,
    )
  })
})
