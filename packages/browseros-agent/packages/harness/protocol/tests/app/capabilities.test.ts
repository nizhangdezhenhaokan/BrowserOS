import { describe, expect, test } from 'bun:test'
import {
  CapabilitiesReadRequestSchema,
  CapabilitiesReadResultSchema,
  CapabilitiesReadSuccessResponseSchema,
} from '../../src/app/capabilities'
import { InitializeResultSchema } from '../../src/app/initialize'
import { parseJsonRpcMessage } from '../../src/rpc/schema'
import fixtures from './fixtures/capabilities.json'
import initialize from './fixtures/initialize.json'

/** 查询消息可复用 RPC 传输，结果与初始化采用同一能力格式。 */
describe('capabilities/read 查询', () => {
  test('请求和成功响应通过 JSON 文本往返，保留 ID 0', () => {
    const request = CapabilitiesReadRequestSchema.parse(fixtures.request)
    const response = CapabilitiesReadSuccessResponseSchema.parse(
      fixtures.response,
    )
    expect(request.id).toBe(0)
    expect(response.id).toBe(request.id)
    for (const message of [request, response]) {
      expect<unknown>(parseJsonRpcMessage(JSON.stringify(message))).toEqual({
        success: true,
        data: message,
      })
    }
  })

  test('也支持字符串请求 ID', () => {
    expect(
      CapabilitiesReadRequestSchema.parse({
        ...fixtures.request,
        id: 'ui:cap:1',
      }).id,
    ).toBe('ui:cap:1')
  })

  test('能力查询结果可直接用于初始化结果', () => {
    const capabilities = CapabilitiesReadResultSchema.parse(
      fixtures.response.result,
    )
    const result = InitializeResultSchema.parse({
      ...initialize.response.result,
      capabilities,
    })
    expect(result.capabilities).toEqual(capabilities)
  })

  test('控制面尚无执行驱动时可以返回空列表', () => {
    const result = { ...fixtures.response.result, drivers: [] }
    expect<unknown>(
      CapabilitiesReadSuccessResponseSchema.parse({
        ...fixtures.response,
        result,
      }).result,
    ).toEqual(result)
  })
})

/** 查询范围来自连接，禁止通过参数或额外字段更换身份。 */
describe('能力查询请求边界', () => {
  test.each([
    { jsonrpc: '2.0', method: 'capabilities/read' },
    { ...fixtures.request, id: null },
    { ...fixtures.request, params: {} },
    { ...fixtures.request, params: undefined },
    { ...fixtures.request, params: { profileId: 'other-profile' } },
    { ...fixtures.request, profileId: 'other-profile' },
    { ...fixtures.request, subjectId: 'other-subject' },
    { ...fixtures.request, method: 'initialize' },
    { ...fixtures.request, result: {} },
    { ...fixtures.request, jsonrpc: '1.0' },
  ])('拒绝无效查询请求 %#', (request) => {
    expect(CapabilitiesReadRequestSchema.safeParse(request).success).toBe(false)
  })
})

/** 查询只返回能力快照，失败响应由通用 RPC 错误类型表达。 */
describe('能力查询成功响应边界', () => {
  test.each([
    { jsonrpc: '2.0', id: 0 },
    { ...fixtures.response, id: null },
    { ...fixtures.response, result: null },
    { ...fixtures.response, result: undefined },
    { ...fixtures.response, params: {} },
    { ...fixtures.response, error: { code: -32603, message: 'Failure' } },
    {
      ...fixtures.response,
      result: {
        ...fixtures.response.result,
        session: initialize.response.result.session,
      },
    },
    {
      ...fixtures.response,
      result: { drivers: fixtures.response.result.drivers },
    },
    {
      ...fixtures.response,
      result: {
        ...fixtures.response.result,
        drivers: [
          {
            kind: 'acp',
            capabilities: {
              interrupt: 'true',
              resume: false,
              steer: false,
              approvalBridge: true,
              contextInspection: 'opaque',
            },
          },
        ],
      },
    },
    {
      ...fixtures.response,
      result: {
        ...fixtures.response.result,
        drivers: [
          {
            kind: 'acp',
            capabilities: {
              interrupt: true,
              resume: false,
              steer: false,
              approvalBridge: true,
              contextInspection: 'unknown',
            },
          },
        ],
      },
    },
  ])('拒绝无效查询成功响应 %#', (response) => {
    expect(
      CapabilitiesReadSuccessResponseSchema.safeParse(response).success,
    ).toBe(false)
  })
})
