import { describe, expect, test } from 'bun:test'
import {
  HARNESS_ERROR_CODES,
  HARNESS_RPC_ERROR_CODE,
  type HarnessErrorData,
  type HarnessRpcError,
  JSON_RPC_ERROR_CODES,
} from '../../src/rpc/errors'
import {
  HarnessErrorDataSchema,
  HarnessRpcErrorSchema,
  JsonRpcErrorSchema,
  JsonRpcIdSchema,
  JsonRpcMessageSchema,
  JsonRpcNotificationSchema,
  JsonRpcParamsSchema,
  JsonRpcRequestSchema,
  JsonRpcResponseSchema,
  JsonValueSchema,
  parseJsonRpcMessage,
} from '../../src/rpc/schema'
import fixtures from './fixtures/messages.json'

/** 持久 fixtures 验证消息格式和 JSON 文本往返。 */
describe('RPC 消息 fixtures', () => {
  test.each(fixtures.valid)('$name 可校验并保持序列化内容', ({ message }) => {
    const parsed = JsonRpcMessageSchema.parse(message)
    expect<unknown>(parsed).toEqual(message)
    expect<unknown>(parseJsonRpcMessage(JSON.stringify(parsed))).toEqual({
      success: true,
      data: message,
    })
  })

  test.each(fixtures.invalid)('$name 被拒绝', ({ message }) => {
    expect(JsonRpcMessageSchema.safeParse(message).success).toBe(false)
    expect(parseJsonRpcMessage(JSON.stringify(message))).toMatchObject({
      success: false,
      error: {
        code: JSON_RPC_ERROR_CODES.INVALID_REQUEST,
        message: 'Invalid Request',
      },
    })
  })
})

/** 解析错误与协议格式错误使用不同数字码。 */
describe('JSON 文本解析', () => {
  test.each(['', '{', '{"id":1,}', 'undefined', 'null false'])(
    '非法 JSON 文本 %s 返回解析错误',
    (text) => {
      expect(parseJsonRpcMessage(text)).toEqual({
        success: false,
        id: null,
        error: {
          code: JSON_RPC_ERROR_CODES.PARSE_ERROR,
          message: 'Parse error',
        },
      })
    },
  )

  test.each(['null', '1', 'true', '"text"', '1e400'])(
    '合法 JSON %s 不构成 RPC 消息',
    (text) => {
      const result = parseJsonRpcMessage(text)
      expect(result.success).toBe(false)
      if (!result.success) {
        expect(result.error.code).toBe(JSON_RPC_ERROR_CODES.INVALID_REQUEST)
        expect(result.id).toBeNull()
      }
    },
  )

  test('方法名与字符串内容原样保留，未知方法留给应用层处理', () => {
    const message = {
      jsonrpc: '2.0' as const,
      id: '',
      method: 'Example/Unknown',
      params: { text: '  中文内容  ' },
    }
    expect(parseJsonRpcMessage(JSON.stringify(message))).toEqual({
      success: true,
      data: message,
    })
  })

  test.each([
    { input: { jsonrpc: '2.0', id: 0, method: 42 }, id: 0 },
    { input: { jsonrpc: '2.0', id: 'ui:bad', method: 42 }, id: 'ui:bad' },
    {
      input: { jsonrpc: '2.0', id: Number.MAX_SAFE_INTEGER + 1, method: 42 },
      id: null,
    },
    { input: [{ jsonrpc: '2.0', id: 1, method: 'health/ping' }], id: null },
  ])('格式错误时返回可识别的请求 ID $id', ({ input, id }) => {
    const result = parseJsonRpcMessage(JSON.stringify(input))
    expect(result.success).toBe(false)
    if (!result.success) expect(result.id).toBe(id)
  })
})

/** 数字 ID 要能在 JavaScript 与原生端之间准确对应。 */
describe('ID 与可选字段', () => {
  test.each(['', 'ui:1', 0, -1, Number.MAX_SAFE_INTEGER])(
    '接受字符串或安全整数 ID %s',
    (id) => expect(JsonRpcIdSchema.parse(id)).toBe(id),
  )

  test.each([null, true, 0.5, Number.MAX_SAFE_INTEGER + 1, NaN, Infinity])(
    '拒绝无效 ID %s',
    (id) => expect(JsonRpcIdSchema.safeParse(id).success).toBe(false),
  )

  test('显式 undefined 不能代替省略字段或必填结果', () => {
    expect(
      JsonRpcRequestSchema.safeParse({
        jsonrpc: '2.0',
        id: 1,
        method: 'health/ping',
        params: undefined,
      }).success,
    ).toBe(false)
    expect(
      JsonRpcNotificationSchema.safeParse({
        jsonrpc: '2.0',
        method: 'initialized',
        id: undefined,
      }).success,
    ).toBe(false)
    expect(
      JsonRpcResponseSchema.safeParse({
        jsonrpc: '2.0',
        id: 1,
        result: undefined,
      }).success,
    ).toBe(false)
  })

  test('通知 Schema 拒绝带 ID 的对象，请求 Schema 仍可识别它', () => {
    const request = { jsonrpc: '2.0', id: 0, method: 'health/ping' }
    expect(JsonRpcNotificationSchema.safeParse(request).success).toBe(false)
    expect(JsonRpcRequestSchema.safeParse(request).success).toBe(true)
  })
})

/** 业务错误与通用协议错误共享响应格式，但各自校验详情。 */
describe('错误载荷', () => {
  test.each(Object.values(HARNESS_ERROR_CODES))('接受业务错误 %s', (code) => {
    const context = { retryable: false, threadId: 'thr_1' }
    const data: HarnessErrorData =
      code === 'CURSOR_EXPIRED'
        ? { ...context, code, snapshotThroughSeq: 0 }
        : { ...context, code }
    const error: HarnessRpcError = {
      code: HARNESS_RPC_ERROR_CODE,
      message: 'Failure',
      data,
    }
    expect(HarnessErrorDataSchema.parse(data)).toEqual(data)
    expect(HarnessRpcErrorSchema.parse(error)).toEqual(error)
    expect(JsonRpcErrorSchema.parse(error)).toEqual(error)
  })

  test.each([
    { code: 'UNKNOWN', retryable: false },
    { code: 'PERMISSION_DENIED' },
    { code: 'PERMISSION_DENIED', retryable: 'false' },
    { code: 'PERMISSION_DENIED', retryable: false, threadId: '' },
    { code: 'CURSOR_EXPIRED', retryable: false, snapshotThroughSeq: -1 },
    { code: 'CURSOR_EXPIRED', retryable: false, snapshotThroughSeq: 0.5 },
    {
      code: 'CURSOR_EXPIRED',
      retryable: false,
      snapshotThroughSeq: Number.MAX_SAFE_INTEGER + 1,
    },
  ])('拒绝错误业务详情 %j', (data) => {
    expect(
      JsonRpcErrorSchema.safeParse({ code: -32000, message: 'Failure', data })
        .success,
    ).toBe(false)
  })

  test('其他服务端数字码保留合法 JSON data', () => {
    const error = { code: -32001, message: 'Overloaded', data: ['retry', null] }
    expect(JsonRpcErrorSchema.parse(error)).toEqual(error)
  })
})

/** JSON 边界检查防止校验成功后序列化丢值或执行 getter。 */
describe('JSON 值边界', () => {
  test.each([
    undefined,
    NaN,
    Infinity,
    -Infinity,
    1n,
    Symbol('id'),
    () => 1,
    new Date(),
  ])('拒绝非 JSON 值 %s', (value) => {
    expect(JsonValueSchema.safeParse(value).success).toBe(false)
    expect(
      JsonRpcMessageSchema.safeParse({ jsonrpc: '2.0', id: 1, result: value })
        .success,
    ).toBe(false)
  })

  test('拒绝循环引用，允许重复引用同一个无环子对象', () => {
    const cycle: Record<string, unknown> = {}
    cycle.self = cycle
    expect(JsonValueSchema.safeParse(cycle).success).toBe(false)
    const shared = { text: 'shared' }
    expect(JsonValueSchema.parse({ first: shared, second: shared })).toEqual({
      first: shared,
      second: shared,
    })
  })

  test('拒绝 getter 且不会执行它', () => {
    let called = false
    const value = Object.defineProperty({}, 'text', {
      enumerable: true,
      get() {
        called = true
        return 'text'
      },
    })
    expect(JsonValueSchema.safeParse(value).success).toBe(false)
    expect(called).toBe(false)
  })

  test('拒绝稀疏数组、额外属性、符号属性和不可枚举属性', () => {
    const sparse = new Array(2)
    const extra = Object.assign([1], { extra: true })
    const symbol = { [Symbol('extra')]: true }
    const hidden = Object.defineProperty({}, 'secret', { value: 1 })
    for (const value of [sparse, extra, symbol, hidden]) {
      expect(JsonValueSchema.safeParse(value).success).toBe(false)
    }
  })

  test('保留参数中的 __proto__ 数据键，不改写对象原型', () => {
    const params: unknown = JSON.parse('{"__proto__":{"label":"data"}}')
    const parsed = JsonRpcParamsSchema.parse(params)
    expect(JSON.stringify(parsed)).toBe('{"__proto__":{"label":"data"}}')
    expect(Object.getPrototypeOf(parsed)).toBe(Object.prototype)
  })

  test('迭代校验深层 JSON，避免递归调用栈溢出', () => {
    const text = `{"jsonrpc":"2.0","id":1,"result":${'['.repeat(5000)}0${']'.repeat(5000)}}`
    expect(parseJsonRpcMessage(text).success).toBe(true)
  })
})
