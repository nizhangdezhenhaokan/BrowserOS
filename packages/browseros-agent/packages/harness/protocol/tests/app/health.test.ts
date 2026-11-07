import { describe, expect, test } from 'bun:test'
import {
  HealthPingRequestSchema,
  HealthPingResultSchema,
  HealthPingSuccessResponseSchema,
} from '../../src/app/health'
import { InitializeResultSchema } from '../../src/app/initialize'
import { parseJsonRpcMessage } from '../../src/rpc/schema'
import fixtures from './fixtures/health.json'
import initialize from './fixtures/initialize.json'

/** 探测消息复用 RPC 格式，并保留有效请求标识。 */
describe('health/ping 消息', () => {
  test.each([
    ['request', HealthPingRequestSchema],
    ['response', HealthPingSuccessResponseSchema],
  ] as const)('%s 可以校验并通过 JSON 文本往返', (name, schema) => {
    const input = fixtures[name]
    const message = schema.parse(input)
    expect(message.id).toBe(0)
    expect<unknown>(parseJsonRpcMessage(JSON.stringify(message))).toEqual({
      success: true,
      data: input,
    })
  })

  test('支持字符串 ID，成功结果与初始化共用 hostEpoch 语义', () => {
    const request = HealthPingRequestSchema.parse({
      ...fixtures.request,
      id: 'ui:ping:1',
    })
    const initialized = InitializeResultSchema.parse(initialize.response.result)
    const response = HealthPingSuccessResponseSchema.parse({
      ...fixtures.response,
      id: request.id,
      result: { status: 'ok', hostEpoch: initialized.hostEpoch },
    })
    expect(response.id).toBe(request.id)
    expect(response.result.hostEpoch).toBe(initialized.hostEpoch)
  })

  test('活性结果不依赖驱动、模型或浏览器状态字段', () => {
    expect<unknown>(
      HealthPingResultSchema.parse(fixtures.response.result),
    ).toEqual({
      status: 'ok',
      hostEpoch: 'host-1',
    })
  })
})

/** 请求省略参数，认证及调用准入由 Host 处理。 */
describe('活性探测请求边界', () => {
  test.each([
    { jsonrpc: '2.0', method: 'health/ping' },
    { ...fixtures.request, id: null },
    { ...fixtures.request, method: 'capabilities/read' },
    { ...fixtures.request, jsonrpc: '1.0' },
    { ...fixtures.request, params: {} },
    { ...fixtures.request, params: undefined },
    { ...fixtures.request, profileId: 'other-profile' },
    { ...fixtures.request, result: {} },
  ])('拒绝无效探测请求 %#', (request) => {
    expect(HealthPingRequestSchema.safeParse(request).success).toBe(false)
  })
})

/** 成功结果必须提供明确活性标识和实际 Host 启动标识。 */
describe('活性探测结果边界', () => {
  test.each([
    {},
    { status: 'ok' },
    { hostEpoch: 'host-1' },
    { status: 'error', hostEpoch: 'host-1' },
    { status: true, hostEpoch: 'host-1' },
    { status: 'ok', hostEpoch: '' },
    { status: 'ok', hostEpoch: null },
    { status: 'ok', hostEpoch: undefined },
    { status: 'ok', hostEpoch: 'host-1', cdpConnected: true },
  ])('拒绝缺失、错误或扩展的结果字段 %#', (result) => {
    expect(HealthPingResultSchema.safeParse(result).success).toBe(false)
  })

  test.each([
    { jsonrpc: '2.0', id: 0 },
    { ...fixtures.response, id: null },
    { ...fixtures.response, result: null },
    { ...fixtures.response, result: undefined },
    { ...fixtures.response, method: 'health/ping' },
    { ...fixtures.response, params: {} },
    { ...fixtures.response, error: { code: -32603, message: 'Failure' } },
  ])('拒绝无效成功响应 %#', (response) => {
    expect(HealthPingSuccessResponseSchema.safeParse(response).success).toBe(
      false,
    )
  })
})
