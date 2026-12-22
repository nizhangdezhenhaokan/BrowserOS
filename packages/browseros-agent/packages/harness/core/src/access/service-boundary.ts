/** Thread 与公开查询服务共用的边界捕获；不认证、不读库或取得资源。 */
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type { PersistenceScope } from '@browseros/harness-core-api/ports/persistence'
import type {
  RuntimeReadOptions,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import { InitializeSessionSchema } from '@browseros/harness-protocol/app/initialize'
import {
  HarnessErrorDataSchema,
  JsonValueSchema,
} from '@browseros/harness-protocol/rpc/schema'
import type { JsonValue } from '@browseros/harness-protocol/rpc/types'
import type { CallerAccessRequest } from './caller-access'

/** 所有 DTO 读取前先校验对象图，不能执行 getter 或接受隐藏的身份字段。 */
export function record(input: unknown): Record<string, JsonValue> {
  const value = JsonValueSchema.parse(input)
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Thread 边界要求普通 JSON 对象')
  return value
}

/** 内部 DTO 同样明确字段，不接受第二套主体、目标或授权。 */
export function keys(
  value: Record<string, JsonValue>,
  expected: readonly string[],
): void {
  if (
    Object.keys(value).length !== expected.length ||
    !expected.every((key) => Object.hasOwn(value, key))
  )
    throw new Error('Thread 边界字段不匹配')
}

/** 不 trim 或转换身份与范围。 */
export function identity(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0)
    throw new Error('Thread 身份或范围必须为非空字符串')
  return value
}

/** 只冻结捕获的有限 JSON 副本，不触碰调用者对象或 AbortSignal。 */
export function freeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child)
    Object.freeze(value)
  }
  return value
}

/** 捕获 Caller 后才能跨 await 使用；结构校验本身不执行认证。 */
export function captureCaller(input: unknown): CallerContext {
  const value = record(input)
  const hostEpoch = identity(value.hostEpoch)
  if (value.type === 'connection') {
    keys(value, ['type', 'hostEpoch', 'session'])
    return freeze({
      type: 'connection',
      hostEpoch,
      session: InitializeSessionSchema.parse(value.session),
    })
  }
  if (value.type !== 'internal') throw new Error('未知 Thread Caller')
  keys(value, ['type', 'hostEpoch', 'principal'])
  const principal = record(value.principal)
  keys(principal, ['profileId', 'subjectId'])
  return freeze({
    type: 'internal',
    hostEpoch,
    principal: {
      profileId: identity(principal.profileId),
      subjectId: identity(principal.subjectId),
    },
  })
}

/** 明确结果也先捕获，坏后端数据与未知异常继续交给入口隔离。 */
export function captureResult<T>(
  input: unknown,
  capture: (value: unknown) => T,
): RuntimeResult<T> {
  const value = record(input)
  if (value.ok === true) {
    keys(value, ['ok', 'value'])
    return { ok: true, value: capture(value.value) }
  }
  if (value.ok !== false) throw new Error('Thread 委托必须返回明确结果')
  keys(value, ['ok', 'error'])
  const error = record(value.error)
  keys(error, ['message', 'data'])
  return freeze({
    ok: false,
    error: {
      message: identity(error.message),
      data: HarnessErrorDataSchema.parse(error.data),
    },
  })
}

/** 从访问结果核对本次 Host、主体、方法、参数和读写种类，不把执行授权混入存储。 */
export function captureScope(
  input: unknown,
  caller: CallerContext,
  request: CallerAccessRequest,
  hostEpoch: string,
  requestParams: (request: CallerAccessRequest, value: unknown) => JsonValue,
): PersistenceScope {
  if (
    ![
      'agent/list',
      'expert/task/read',
      'expert/task/refresh',
      'expert/task/cancel',
      'expert/task/cancel/approval/respond',
      'chat/turn/thread/create',
      'chat/turn/start',
      'chat/turn/admission',
      'expert/turn/capability',
      'expert/turn/thread/create',
      'expert/turn/start',
      'expert/turn/admission',
      'expert/turn/read',
      'expert/turn/watch',
      'expert/turn/approval/respond',
      'expert/turn/interrupt',
      'agent/expert/skills/read',
      'agent/discovery/refresh',
      'agent/expert/candidates/read',
      'agent/expert/register',
      'agent/expert/registration/read',
      'agent/expert/registration/list',
      'agent/expert/unregister',
      'agent/expert/unregistration/read',
      'agent/expert/config/candidates/read',
      'agent/expert/config/change',
      'agent/expert/config/change/read',
      'agent/expert/settings/read',
      'agent/expert/enabled/set',
      'model/list',
      'mcp/list',
      'mcp/discover',
      'skill/list',
      'skill/read',
      'diagnostics/access',
      'context/read',
      'artifact/read',
      'artifact/release',
      'workflow/list',
      'workflow/read',
      'workflow/submit',
      'workflow/admission/read',
      'workflow/cancel',
      'jobs/list',
      'jobs/read',
      'jobs/events/read',
      'jobs/submit',
      'jobs/admission/read',
      'jobs/cancel',
      'jobs/watch',
      'service/catalog/watch',
      'preset/list',
      'ui/contributions/read',
      'ui/presentation/set',
      'plugins/settings/read',
      'plugins/enabled/set',
      'plugins/mutation/read',
      'plugins/snapshot',
      'diagnostics/read',
      'diagnostics/export',
      'rollout/export',
      'workspace/read/admission',
      'workspace/read/result',
      'browser/turn/admission',
      'browser/turn/approval/read',
      'browser/turn/approval/receipt/read',
      'browser/turn/delegation/read',
      'browser/turn/delegation/watch',
      'browser/turn/outline/read',
      'browser/turn/result/read',
      'thread/create',
      'thread/read',
      'thread/list',
      'thread/list/watch',
      'agent/execution/read',
      'thread/turn/read',
      'thread/turn/locate',
      'history/read',
      'history/watch',
      'events/read',
      'thread/subscribe',
    ].includes(request.method)
  )
    throw new Error('共享范围捕获不支持此方法')
  const value = record(input)
  keys(value, ['caller', 'request', 'scope'])
  if (JSON.stringify(captureCaller(value.caller)) !== JSON.stringify(caller))
    throw new Error('访问解析不能替换 Thread Caller')
  const returnedRequest = record(value.request)
  keys(returnedRequest, ['method', 'params'])
  if (
    returnedRequest.method !== request.method ||
    JSON.stringify(requestParams(request, returnedRequest.params)) !==
      JSON.stringify(request.params)
  )
    throw new Error('访问解析不能替换 Thread 请求')
  const scope = record(value.scope)
  keys(scope, ['hostEpoch', 'principal', 'authorization', 'access'])
  const principal = record(scope.principal)
  keys(principal, ['profileId', 'subjectId'])
  const source =
    caller.type === 'connection' ? caller.session : caller.principal
  const access =
    request.method === 'thread/create' ||
    request.method === 'chat/turn/thread/create' ||
    request.method === 'chat/turn/start' ||
    request.method === 'expert/turn/thread/create' ||
    request.method === 'expert/task/refresh' ||
    request.method === 'expert/task/cancel' ||
    request.method === 'expert/task/cancel/approval/respond' ||
    request.method === 'expert/turn/start' ||
    request.method === 'expert/turn/approval/respond' ||
    request.method === 'expert/turn/interrupt' ||
    request.method === 'workflow/submit' ||
    request.method === 'workflow/cancel' ||
    request.method === 'jobs/submit' ||
    request.method === 'jobs/cancel' ||
    request.method === 'ui/presentation/set' ||
    request.method === 'plugins/enabled/set' ||
    request.method === 'mcp/discover' ||
    request.method === 'agent/discovery/refresh' ||
    request.method === 'agent/expert/register' ||
    request.method === 'agent/expert/unregister' ||
    request.method === 'agent/expert/config/change' ||
    request.method === 'agent/expert/enabled/set'
      ? 'write'
      : 'read'
  if (
    caller.hostEpoch !== hostEpoch ||
    scope.hostEpoch !== hostEpoch ||
    principal.profileId !== source.profileId ||
    principal.subjectId !== source.subjectId ||
    scope.access !== access
  )
    throw new Error('Thread 持久化范围与已授权入口不一致')
  const authorization = record(scope.authorization)
  keys(authorization, ['scopeId', 'policyRevision'])
  return freeze({
    hostEpoch,
    principal: {
      profileId: identity(principal.profileId),
      subjectId: identity(principal.subjectId),
    },
    authorization: {
      scopeId: identity(authorization.scopeId),
      policyRevision: identity(authorization.policyRevision),
    },
    access,
  })
}

/** 读取选项包含句柄，按描述符单独捕获，不经过 JSON 或深冻结。 */
export function readOptions(
  input?: RuntimeReadOptions,
): RuntimeReadOptions | undefined {
  if (input === undefined) return undefined
  if (
    input === null ||
    typeof input !== 'object' ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(input))
  )
    throw new Error('Thread 读取选项必须是普通对象')
  const names = Reflect.ownKeys(input)
  if (names.length === 0) return Object.freeze({})
  const signal = Object.getOwnPropertyDescriptor(input, 'signal')
  if (
    names.length !== 1 ||
    names[0] !== 'signal' ||
    signal === undefined ||
    !signal.enumerable ||
    !Object.hasOwn(signal, 'value') ||
    !(signal.value instanceof AbortSignal)
  )
    throw new Error('Thread 读取选项只接受原生 signal')
  return Object.freeze({ signal: signal.value })
}
