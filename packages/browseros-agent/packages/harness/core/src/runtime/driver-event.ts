/** 监督器与结算规划共用 Driver 数据捕获；不证明退出、提交或副作用状态。 */
import type {
  DriverEvent,
  DriverResult,
} from '@browseros/harness-core-api/execution-driver'
import { AssistantMessageItemPayloadSchema } from '@browseros/harness-protocol/app/item'
import {
  TurnErrorSchema,
  TurnStatusSchema,
  TurnTerminalStatusSchema,
} from '@browseros/harness-protocol/app/turn'
import { JsonValueSchema } from '@browseros/harness-protocol/rpc/schema'
import type { JsonValue } from '@browseros/harness-protocol/rpc/types'

/** Driver 进展是有限 JSON；复用 protocol 的拒绝 getter/非法原型等对象图规则。 */
function record(input: unknown): Record<string, JsonValue> {
  const value = JsonValueSchema.parse(input)
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Driver 事件要求普通 JSON 对象')
  return value
}

/** 进程内事件也必须闭合，不接受持久 envelope 或另一套身份/权限字段。 */
function keys(value: Record<string, JsonValue>, expected: readonly string[]) {
  if (
    Object.keys(value).length !== expected.length ||
    !expected.every((name) => Object.hasOwn(value, name))
  )
    throw new Error('Driver 事件字段不匹配')
}

/** 不 trim ID/文本，不将空增量或数值转换成有效数据。 */
function text(input: unknown): string {
  if (typeof input !== 'string' || input.length === 0)
    throw new Error('Driver 标识与增量必须为非空字符串')
  return input
}

/** 只冻结已经捕获的 JSON 副本；不能对 Error、服务或 Promise 做深冻结。 */
function freezeData<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freezeData(child)
    Object.freeze(value)
  }
  return value
}

/** 四种业务终态直接复用现有 Schema；调用引用仅验证数据，不推导工具结果。 */
export function captureDriverResult(input: unknown): DriverResult {
  const value = record(input)
  keys(value, ['status', 'error', 'indeterminateInvocationIds'])
  const status = TurnTerminalStatusSchema.parse(value.status)
  const error = value.error === null ? null : TurnErrorSchema.parse(value.error)
  if (!Array.isArray(value.indeterminateInvocationIds))
    throw new Error('Driver 未知调用引用必须为数组')
  const indeterminateInvocationIds = value.indeterminateInvocationIds.map(text)
  switch (status) {
    case 'completed':
    case 'cancelled':
      if (error !== null) throw new Error('完成/取消结果的 error 必须为 null')
      return freezeData({ status, error: null, indeterminateInvocationIds })
    case 'failed':
      if (error === null) throw new Error('失败结果必须给出错误摘要')
      return freezeData({ status, error, indeterminateInvocationIds })
    case 'interrupted':
      return freezeData({ status, error, indeterminateInvocationIds })
  }
}

/** 只适配 DriverEvent 的窄字段；公共载荷和状态取值不另建 Schema。 */
export function captureDriverEvent(input: unknown): DriverEvent {
  const value = record(input)
  switch (value.type) {
    case 'status': {
      keys(value, ['type', 'status'])
      const status = TurnStatusSchema.parse(value.status)
      if (
        status !== 'running' &&
        status !== 'waiting_approval' &&
        status !== 'waiting_remote'
      )
        throw new Error('Driver 普通进展只能为运行或等待状态')
      return freezeData({ type: 'status', status })
    }
    case 'assistant/started':
      keys(value, ['type', 'itemId'])
      return freezeData({
        type: 'assistant/started',
        itemId: text(value.itemId),
      })
    case 'assistant/text-delta':
      keys(value, ['type', 'itemId', 'delta'])
      return freezeData({
        type: 'assistant/text-delta',
        itemId: text(value.itemId),
        delta: text(value.delta),
      })
    case 'assistant/settled': {
      keys(value, ['type', 'itemId', 'message'])
      const message = AssistantMessageItemPayloadSchema.parse(value.message)
      if (message.status === 'in_progress')
        throw new Error('助手收敛不能保持 in_progress')
      return freezeData({
        type: 'assistant/settled',
        itemId: text(value.itemId),
        message: { ...message, status: message.status },
      })
    }
    case 'settled':
      keys(value, ['type', 'result'])
      return freezeData({
        type: 'settled',
        result: captureDriverResult(value.result),
      })
    default:
      throw new Error('未知 Driver 进展类型')
  }
}
