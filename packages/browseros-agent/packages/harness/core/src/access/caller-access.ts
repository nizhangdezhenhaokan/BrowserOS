/** Caller 的方法访问入口；授权器由可信 owner 注入，不认证业务参数或执行工具。 */

import type {
  CallerContext,
  ExecutionPrincipal,
} from '@browseros/harness-core-api/execution-context'
import type { PersistenceScope } from '@browseros/harness-core-api/ports/persistence'
import type {
  RuntimeReadOptions,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import {
  ApprovalRespondParamsSchema,
  type ApprovalTarget,
  ApprovalTargetSchema,
} from '@browseros/harness-protocol/app/approval'
import {
  DiagnosticsExportParamsSchema,
  type DiagnosticsReadParams,
  DiagnosticsReadParamsSchema,
} from '@browseros/harness-protocol/app/diagnostics'
import {
  EventsReadParamsSchema,
  ThreadSubscribeParamsSchema,
} from '@browseros/harness-protocol/app/event-stream'
import { HistoryReadParamsSchema } from '@browseros/harness-protocol/app/history'
import { InitializeSessionSchema } from '@browseros/harness-protocol/app/initialize'
import type {
  HarnessRequestMethod,
  HarnessRequestParams,
} from '@browseros/harness-protocol/app/methods'
import {
  type ModelListParams,
  ModelListParamsSchema,
} from '@browseros/harness-protocol/app/model'
import {
  type PluginsSnapshotParams,
  PluginsSnapshotParamsSchema,
} from '@browseros/harness-protocol/app/plugins'
import {
  type RolloutExportParams,
  RolloutExportParamsSchema,
} from '@browseros/harness-protocol/app/rollout'
import {
  ThreadCreateParamsSchema,
  ThreadListParamsSchema,
  ThreadReadParamsSchema,
  ThreadResumeParamsSchema,
} from '@browseros/harness-protocol/app/thread'
import {
  TurnInterruptParamsSchema,
  type TurnReadParams,
  TurnReadParamsSchema,
  TurnStartParamsSchema,
} from '@browseros/harness-protocol/app/turn'
import {
  type WorkspaceReadStartParams,
  WorkspaceReadStartParamsSchema,
} from '@browseros/harness-protocol/app/workspace-read'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { JsonValueSchema } from '@browseros/harness-protocol/rpc/schema'
import type { JsonValue } from '@browseros/harness-protocol/rpc/types'

import { captureResult, captureScope } from './service-boundary'

/** 覆盖 Core 和目录访问方法；恢复资源按写命令处理，订阅准备只申请持久读取。 */
const methodAccess = Object.freeze({
  'model/list': 'read', // Profile 来自认证 Caller。
  'plugins/snapshot': 'read',
  'diagnostics/read': 'read',
  'diagnostics/export': 'read',
  'rollout/export': 'read',
  'thread/create': 'write',
  'thread/read': 'read',
  'thread/list': 'read',
  'thread/resume': 'write',
  'turn/start': 'write',
  'turn/read': 'read',
  'browser/turn/approval/read': 'read',
  'browser/turn/approval/receipt/read': 'read',
  'browser/turn/result/read': 'read',
  'workspace/read/admission': 'read',
  'workspace/read/result': 'read',
  'turn/interrupt': 'write',
  'approval/respond': 'write',
  'events/read': 'read',
  'history/read': 'read',
  'thread/subscribe': 'read',
} as const satisfies Partial<
  Record<HarnessRequestMethod, PersistenceScope['access']>
>)

/** 已明确接线的访问方法，不接管初始化、健康、能力或精确取消订阅。 */
export type CallerAccessMethod = keyof typeof methodAccess

/** 仅转换有限协议 DTO，不对 signal、函数或服务句柄做 JSON 映射。 */
type ReadonlyData<T> = T extends readonly (infer TItem)[]
  ? readonly ReadonlyData<TItem>[]
  : T extends object
    ? { readonly [TKey in keyof T]: ReadonlyData<T[TKey]> }
    : T

/** 方法与参数保持 protocol 配对，不增加 RPC ID 或可选的自报身份。 */
export type CallerAccessRequest = {
  [TMethod in CallerAccessMethod]: {
    readonly method: TMethod
    readonly params: ReadonlyData<HarnessRequestParams<TMethod>>
  }
}[CallerAccessMethod]

/** 授权器只取得方法目标，不读取文本、分页 cursor、预算或审批决定内容。 */
export type CallerAccessTarget = {
  [TMethod in CallerAccessMethod]: {
    readonly method: TMethod
    readonly target: Readonly<
      Pick<
        HarnessRequestParams<TMethod>,
        Extract<
          keyof HarnessRequestParams<TMethod>,
          'threadId' | 'turnId' | 'approvalId' | 'invocationId'
        >
      >
    >
  }
}[CallerAccessMethod]

/** 可信授权器的本次输入；内部入口同样必须核对当前权限与真实归属。 */
export interface CallerAuthorizationRequest {
  readonly caller: CallerContext
  readonly operation: CallerAccessTarget
  /** 这是持久化访问种类，不是工具资源的 readOnly 或派发许可。 */
  readonly access: PersistenceScope['access']
}

/** 只返回权威范围引用，授权器不能替换 Caller、目标或自行提升访问种类。 */
export type CallerAccessDecision =
  | { readonly allowed: false; readonly authorization?: never }
  | {
      readonly allowed: true
      readonly authorization: PersistenceScope['authorization']
    }

/** 每次解析均调用；必须核对连接有效性、主体/目标归属和当前策略，不缓存永久放行。 */
export type CallerAccessAuthorizer = (
  request: CallerAuthorizationRequest,
  options?: RuntimeReadOptions,
) => Promise<CallerAccessDecision>

/** 本次访问的冻结快照，不是可长期缓存或跨目标复用的授权凭据。 */
export interface ResolvedCallerAccess {
  readonly caller: CallerContext
  readonly request: CallerAccessRequest
  readonly scope: PersistenceScope
}

/** 注入 Core 命令/查询的窄解析面，不持有连接订阅表或资源派发能力。 */
export interface CallerAccessResolver {
  /** 构造 owner 须与 Core 当前 Host 核对，字段本身不证明写入资格或实时存活。 */
  readonly hostEpoch: CallerContext['hostEpoch']
  readonly resolve: (
    caller: CallerContext,
    request: CallerAccessRequest,
    options?: RuntimeReadOptions,
  ) => Promise<RuntimeResult<ResolvedCallerAccess>>
}

/** 先检查整个 JSON 对象图，保证后续读取不会执行 getter。 */
function record(input: unknown): Record<string, JsonValue> {
  const value = JsonValueSchema.parse(input)
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new Error('访问边界要求普通 JSON 对象')
  return value
}

/** 内部数据同样严格限定自身字段，不接受隐藏的替代身份或权限字段。 */
function keys(
  value: Record<string, JsonValue>,
  expected: readonly string[],
): void {
  if (
    Object.keys(value).length !== expected.length ||
    !expected.every((key) => Object.hasOwn(value, key))
  )
    throw new Error('访问边界字段不匹配')
}

/** 不 trim 身份，不把空字符串或其他值转换成有效身份。 */
function identity(value: unknown): string {
  const parsed = JsonValueSchema.parse(value)
  if (typeof parsed !== 'string' || parsed.length === 0)
    throw new Error('访问身份或范围引用必须是非空字符串')
  return parsed
}

/** 捕获连接或内部 Caller 的独立副本；结构通过不证明身份已认证。 */
function captureCaller(caller: CallerContext): CallerContext {
  const value = record(caller)
  const hostEpoch = identity(value.hostEpoch)
  if (value.type === 'connection') {
    keys(value, ['type', 'hostEpoch', 'session'])
    return {
      type: 'connection',
      hostEpoch,
      session: InitializeSessionSchema.parse(value.session),
    }
  }
  if (value.type === 'internal') {
    keys(value, ['type', 'hostEpoch', 'principal'])
    const data = record(value.principal)
    keys(data, ['profileId', 'subjectId'])
    return {
      type: 'internal',
      hostEpoch,
      principal: {
        profileId: identity(data.profileId),
        subjectId: identity(data.subjectId),
      },
    }
  }
  throw new Error('未知 Caller 入口')
}

/** 参数直接交给本项目的窄 Schema，不合成示意 RPC 或重复公共 DTO。 */
function captureRequest(request: CallerAccessRequest): CallerAccessRequest {
  const value = record(request)
  keys(value, ['method', 'params'])
  switch (value.method) {
    case 'model/list':
      return {
        method: value.method,
        params: ModelListParamsSchema.parse(value.params),
      }
    case 'plugins/snapshot':
      return {
        method: value.method,
        params: PluginsSnapshotParamsSchema.parse(value.params),
      }
    case 'rollout/export':
      return {
        method: value.method,
        params: RolloutExportParamsSchema.parse(value.params),
      }
    case 'diagnostics/export':
    case 'diagnostics/read':
      return {
        method: value.method,
        params: DiagnosticsReadParamsSchema.parse(value.params),
      }
    case 'thread/create':
      return {
        method: value.method,
        params: ThreadCreateParamsSchema.parse(value.params),
      }
    case 'thread/read':
      return {
        method: value.method,
        params: ThreadReadParamsSchema.parse(value.params),
      }
    case 'thread/list':
      return {
        method: value.method,
        params: ThreadListParamsSchema.parse(value.params),
      }
    case 'thread/resume':
      return {
        method: value.method,
        params: ThreadResumeParamsSchema.parse(value.params),
      }
    case 'turn/start':
      return {
        method: value.method,
        params: TurnStartParamsSchema.parse(value.params),
      }
    case 'workspace/read/admission':
      return {
        method: value.method,
        params: WorkspaceReadStartParamsSchema.parse(value.params),
      }
    case 'browser/turn/approval/read':
    case 'browser/turn/result/read':
    case 'workspace/read/result':
    case 'turn/read':
      return {
        method: value.method,
        params: TurnReadParamsSchema.parse(value.params),
      }
    case 'turn/interrupt':
      return {
        method: value.method,
        params: TurnInterruptParamsSchema.parse(value.params),
      }
    case 'browser/turn/approval/receipt/read':
      return {
        method: value.method,
        params: ApprovalTargetSchema.parse(value.params),
      }
    case 'approval/respond':
      return {
        method: value.method,
        params: ApprovalRespondParamsSchema.parse(value.params),
      }
    case 'events/read':
      return {
        method: value.method,
        params: EventsReadParamsSchema.parse(value.params),
      }
    case 'history/read':
      return {
        method: value.method,
        params: HistoryReadParamsSchema.parse(value.params),
      }
    case 'thread/subscribe':
      return {
        method: value.method,
        params: ThreadSubscribeParamsSchema.parse(value.params),
      }
    default:
      throw new Error('此方法不属于 Core 访问入口')
  }
}

/** 最小目标来自已解析参数；Profile/subject/connection 从不取自业务参数。 */
function targetOf(request: CallerAccessRequest): CallerAccessTarget {
  switch (request.method) {
    case 'model/list':
    case 'plugins/snapshot':
    case 'thread/create':
    case 'thread/list':
      return { method: request.method, target: {} }
    case 'browser/turn/approval/read':
    case 'browser/turn/result/read':
    case 'workspace/read/result':
    case 'turn/read':
    case 'turn/interrupt':
      return {
        method: request.method,
        target: {
          threadId: request.params.threadId,
          turnId: request.params.turnId,
        },
      }
    case 'approval/respond':
    case 'browser/turn/approval/receipt/read':
      return {
        method: request.method,
        target: {
          threadId: request.params.threadId,
          turnId: request.params.turnId,
          approvalId: request.params.approvalId,
          invocationId: request.params.invocationId,
        },
      }
    default:
      return {
        method: request.method,
        target: { threadId: request.params.threadId },
      }
  }
}

/** 只冻结已经严格解析的有限 JSON 副本，不冻结调用者原对象或 AbortSignal。 */
function freeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child)
    Object.freeze(value)
  }
  return value
}

/** 选项含原生 signal，单独核对字段描述符，不以 JSON 规则处理句柄。 */
function captureOptions(
  options?: RuntimeReadOptions,
): RuntimeReadOptions | undefined {
  if (options === undefined) return undefined
  if (
    options === null ||
    typeof options !== 'object' ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(options))
  )
    throw new Error('访问读取选项必须是普通对象')
  const names = Reflect.ownKeys(options)
  if (names.length === 0) return Object.freeze({})
  const descriptor = Object.getOwnPropertyDescriptor(options, 'signal')
  if (
    names.length !== 1 ||
    names[0] !== 'signal' ||
    descriptor === undefined ||
    !descriptor.enumerable ||
    !Object.hasOwn(descriptor, 'value') ||
    !(descriptor.value instanceof AbortSignal)
  )
    throw new Error('访问读取选项只接受原生 signal')
  return Object.freeze({ signal: descriptor.value })
}

/** 授权结果也先校验并捕获，拒绝第二份主体、目标、访问种类或附加执行许可。 */
function captureDecision(decision: CallerAccessDecision): CallerAccessDecision {
  const value = record(decision)
  if (value.allowed === false) {
    keys(value, ['allowed'])
    return { allowed: false }
  }
  if (value.allowed !== true) throw new Error('授权结果必须明确允许或拒绝')
  keys(value, ['allowed', 'authorization'])
  const authorization = record(value.authorization)
  keys(authorization, ['scopeId', 'policyRevision'])
  return {
    allowed: true,
    authorization: {
      scopeId: identity(authorization.scopeId),
      policyRevision: identity(authorization.policyRevision),
    },
  }
}

const scopedReadSchemas = {
  'model/list': ModelListParamsSchema,
  'plugins/snapshot': PluginsSnapshotParamsSchema,
  'diagnostics/read': DiagnosticsReadParamsSchema,
  'diagnostics/export': DiagnosticsExportParamsSchema,
  'rollout/export': RolloutExportParamsSchema,
  'workspace/read/admission': WorkspaceReadStartParamsSchema,
  'workspace/read/result': TurnReadParamsSchema,
  'browser/turn/approval/read': TurnReadParamsSchema,
  'browser/turn/approval/receipt/read': ApprovalTargetSchema,
  'browser/turn/result/read': TurnReadParamsSchema,
}

type ScopedReadRequest = Extract<
  CallerAccessRequest,
  { method: keyof typeof scopedReadSchemas }
>

/** 独立控制面读取共同核对原授权结果及调用身份。 */
async function authorizeScopedRead(
  access: CallerAccessResolver,
  input: CallerContext,
  requested: ScopedReadRequest,
  options?: RuntimeReadOptions,
): Promise<RuntimeResult<PersistenceScope>> {
  const caller = freeze(captureCaller(input))
  const request = freeze(captureRequest(requested))
  const reads = captureOptions(options)
  reads?.signal?.throwIfAborted()
  const result = await access.resolve(caller, request, reads)
  reads?.signal?.throwIfAborted()
  return captureResult(result, (value) =>
    captureScope(value, caller, request, access.hostEpoch, (_, raw) =>
      scopedReadSchemas[requested.method].parse(raw),
    ),
  )
}

export async function authorizeModelList(
  access: CallerAccessResolver,
  caller: CallerContext,
  params: Readonly<ModelListParams>,
  options?: RuntimeReadOptions,
): Promise<RuntimeResult<ExecutionPrincipal>> {
  const result = await authorizeScopedRead(
    access,
    caller,
    { method: 'model/list', params },
    options,
  )
  return result.ok ? { ok: true, value: result.value.principal } : result
}

export function authorizePluginSnapshot(
  access: CallerAccessResolver,
  caller: CallerContext,
  params: Readonly<PluginsSnapshotParams>,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedRead(
    access,
    caller,
    { method: 'plugins/snapshot', params },
    options,
  )
}

export function authorizeDiagnosticsRead(
  access: CallerAccessResolver,
  caller: CallerContext,
  params: Readonly<DiagnosticsReadParams>,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedRead(
    access,
    caller,
    { method: 'diagnostics/read', params },
    options,
  )
}

/** 导出独立授权，读取窗口的权限不隐含导出权限。 */
export function authorizeDiagnosticsExport(
  access: CallerAccessResolver,
  caller: CallerContext,
  params: Readonly<DiagnosticsReadParams>,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedRead(
    access,
    caller,
    { method: 'diagnostics/export', params },
    options,
  )
}

/** 会话日志导出单独按目标 Thread 授权。 */
export function authorizeRolloutExport(
  access: CallerAccessResolver,
  caller: CallerContext,
  params: Readonly<RolloutExportParams>,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedRead(
    access,
    caller,
    { method: 'rollout/export', params },
    options,
  )
}

/** 核对接纳回执只申请原 Thread 的当前读取授权。 */
export function authorizeWorkspaceReadAdmission(
  access: CallerAccessResolver,
  caller: CallerContext,
  params: Readonly<WorkspaceReadStartParams>,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedRead(
    access,
    caller,
    { method: 'workspace/read/admission', params },
    options,
  )
}

/** 待决审批按原 Browser Turn 单独核验当前读取授权。 */
export function authorizeBrowserTurnApprovalRead(
  access: CallerAccessResolver,
  caller: CallerContext,
  params: Readonly<TurnReadParams>,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedRead(
    access,
    caller,
    { method: 'browser/turn/approval/read', params },
    options,
  )
}

/** 持久回执查询只申请原调用和审批的读取范围。 */
export function authorizeBrowserTurnApprovalReceiptRead(
  access: CallerAccessResolver,
  caller: CallerContext,
  params: Readonly<ApprovalTarget>,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedRead(
    access,
    caller,
    { method: 'browser/turn/approval/receipt/read', params },
    options,
  )
}

/** 已提交的根 Turn 摘要使用独立的正文读取权限。 */
export function authorizeBrowserTurnResultRead(
  access: CallerAccessResolver,
  caller: CallerContext,
  params: Readonly<TurnReadParams>,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedRead(
    access,
    caller,
    { method: 'browser/turn/result/read', params },
    options,
  )
}

/** 结果预览单独核验原 Thread 和 Turn 的读取授权。 */
export function authorizeWorkspaceReadResult(
  access: CallerAccessResolver,
  caller: CallerContext,
  params: Readonly<TurnReadParams>,
  options?: RuntimeReadOptions,
) {
  return authorizeScopedRead(
    access,
    caller,
    { method: 'workspace/read/result', params },
    options,
  )
}

/**
 * 创建绑定当前 Host 的访问解析器；不提供默认授权器或本地信任捷径。
 * 授权器负责当前认证/撤权及目标归属，Storage 仍须在实际读写点执行范围和 Host fencing。
 */
export function createCallerAccess(
  hostEpoch: CallerContext['hostEpoch'],
  authorize: CallerAccessAuthorizer,
): CallerAccessResolver {
  const epoch = identity(hostEpoch)
  if (typeof authorize !== 'function')
    throw new Error('必须注入可信 Caller 授权器')
  return Object.freeze({
    hostEpoch: epoch,
    resolve: async (
      caller: CallerContext,
      request: CallerAccessRequest,
      options?: RuntimeReadOptions,
    ): Promise<RuntimeResult<ResolvedCallerAccess>> => {
      const capturedCaller = freeze(captureCaller(caller))
      const capturedRequest = freeze(captureRequest(request))
      const readOptions = captureOptions(options)
      readOptions?.signal?.throwIfAborted()
      if (capturedCaller.hostEpoch !== epoch)
        return freeze({
          ok: false,
          error: {
            message: '调用所属 Host 已失效',
            data: {
              code: HARNESS_ERROR_CODES.HOST_UNAVAILABLE,
              retryable: true,
            },
          },
        })
      const access = methodAccess[capturedRequest.method]
      const authorizationRequest = freeze({
        caller: capturedCaller,
        operation: targetOf(capturedRequest),
        access,
      })
      const rawDecision = await authorize(authorizationRequest, readOptions)
      // 等待期间取消不能移交新访问快照；授权器仍负责收尾自己的查询资源。
      readOptions?.signal?.throwIfAborted()
      const decision = captureDecision(rawDecision)
      if (!decision.allowed)
        return freeze({
          ok: false,
          error: {
            message: '当前主体没有此操作权限',
            data: {
              code: HARNESS_ERROR_CODES.PERMISSION_DENIED,
              retryable: false,
            },
          },
        })
      const source =
        capturedCaller.type === 'connection'
          ? capturedCaller.session
          : capturedCaller.principal
      const principal: ExecutionPrincipal = {
        profileId: source.profileId,
        subjectId: source.subjectId,
      }
      return freeze({
        ok: true,
        value: {
          caller: capturedCaller,
          request: capturedRequest,
          scope: {
            hostEpoch: epoch,
            principal,
            authorization: decision.authorization,
            access,
          },
        },
      })
    },
  })
}
