import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type {
  DiagnosticsExportQuery,
  DiagnosticsReadQuery,
  ModelListQuery,
  PluginsSnapshotQuery,
  RolloutExportQuery,
  RuntimeFacade,
  RuntimeReadOptions,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import type { InitializeResult } from '@browseros/harness-protocol/app/initialize'
import type {
  HarnessRequestParams,
  HarnessRequestResult,
} from '@browseros/harness-protocol/app/methods'
import {
  HarnessRequestMethodSchema,
  HarnessRequestSchema,
  HarnessSuccessResponseSchemas,
} from '@browseros/harness-protocol/app/schema'
import {
  HARNESS_ERROR_CODES,
  HARNESS_RPC_ERROR_CODE,
  JSON_RPC_ERROR_CODES,
} from '@browseros/harness-protocol/rpc/errors'
import type {
  JsonRpcRequest,
  JsonRpcResponse,
} from '@browseros/harness-protocol/rpc/messages'
import { JsonRpcErrorResponseSchema } from '@browseros/harness-protocol/rpc/schema'
import { JSON_RPC_VERSION } from '@browseros/harness-protocol/rpc/version'
import type { createThreadSubscriptions } from '../subscriptions/thread-subscriptions'

export type AppRuntime = Pick<
  RuntimeFacade,
  | 'createThread'
  | 'readThread'
  | 'listThreads'
  | 'startTurn'
  | 'readTurn'
  | 'interruptTurn'
  | 'readHistory'
  | 'readEvents'
  | 'openThreadEvents'
> &
  Partial<Pick<RuntimeFacade, 'resumeThread' | 'respondApproval'>> & {
    readonly listModels?: ModelListQuery
    readonly readPlugins?: PluginsSnapshotQuery
    readonly readDiagnostics?: DiagnosticsReadQuery
    readonly exportDiagnostics?: DiagnosticsExportQuery
    readonly exportRollout?: RolloutExportQuery
  }

/** 签名连接通过 Host 绑定访问固定 Browser Turn。 */
export interface BrowserTurnControl {
  createThread(): Promise<RuntimeResult<HarnessRequestResult<'thread/create'>>>
  start(
    params: HarnessRequestParams<'browser/turn/start'>,
  ): Promise<RuntimeResult<HarnessRequestResult<'turn/start'>>>
  readApproval?(
    params: HarnessRequestParams<'browser/turn/approval/read'>,
    options: RuntimeReadOptions,
  ): Promise<
    RuntimeResult<{
      readonly data: HarnessRequestResult<'browser/turn/approval/read'>
      readonly canDeliver: () => boolean
    }>
  >
  respondApproval?(
    params: HarnessRequestParams<'approval/respond'>,
  ): Promise<RuntimeResult<HarnessRequestResult<'approval/respond'>>>
  readApprovalReceipt?(
    params: HarnessRequestParams<'browser/turn/approval/receipt/read'>,
    options: RuntimeReadOptions,
  ): Promise<
    RuntimeResult<HarnessRequestResult<'browser/turn/approval/receipt/read'>>
  >
  readResult?(
    params: HarnessRequestParams<'browser/turn/result/read'>,
    options: RuntimeReadOptions,
  ): Promise<RuntimeResult<HarnessRequestResult<'browser/turn/result/read'>>>
}

/** 宿主按已认证连接提供该固定入口，RPC 不能传入内部身份。 */
export interface WorkspaceReadControl {
  readonly watchGrantChanges?: (onChange: () => void) => () => void
  readonly openThreadEvents?: (
    params: Readonly<HarnessRequestParams<'thread/subscribe'>>,
    options?: RuntimeReadOptions,
  ) => ReturnType<RuntimeFacade['openThreadEvents']>
  readCurrentGrant(): RuntimeResult<{
    readonly grant: HarnessRequestResult<'workspace/read/grant/current'>
    readonly canDeliver: () => boolean
  }>
  createThread(): Promise<RuntimeResult<HarnessRequestResult<'thread/create'>>>
  start(
    params: HarnessRequestParams<'workspace/read/start'>,
  ): Promise<RuntimeResult<HarnessRequestResult<'turn/start'>>>
  readAdmission(
    params: HarnessRequestParams<'workspace/read/admission'>,
    options: { readonly signal: AbortSignal },
  ): Promise<RuntimeResult<HarnessRequestResult<'workspace/read/admission'>>>
  readResult(
    params: HarnessRequestParams<'workspace/read/result'>,
    options: { readonly signal: AbortSignal },
  ): Promise<
    RuntimeResult<{
      readonly preview: HarnessRequestResult<'workspace/read/result'>
      readonly canDeliver: () => boolean
    }>
  >
  readTurn(
    params: HarnessRequestParams<'turn/read'>,
    options: { readonly signal: AbortSignal },
  ): Promise<RuntimeResult<HarnessRequestResult<'turn/read'>>>
  interruptTurn(
    params: HarnessRequestParams<'turn/interrupt'>,
  ): Promise<RuntimeResult<HarnessRequestResult<'turn/interrupt'>>>
}

type GuardedWorkspaceRead =
  | ReturnType<WorkspaceReadControl['readCurrentGrant']>
  | Awaited<ReturnType<WorkspaceReadControl['readResult']>>

/** 单写入者在发送首帧前核对，撤权时以同一 RPC ID 替换响应。 */
export type ReplaceRevokedResponse = () => JsonRpcResponse | undefined

interface RequestContext {
  readonly runtime: AppRuntime
  readonly caller: CallerContext
  readonly signal: AbortSignal
  readonly initialization: InitializeResult
  readonly subscriptions: ReturnType<typeof createThreadSubscriptions>
  readonly watchWorkspaceGrant?: (
    reply: (
      result: RuntimeResult<HarnessRequestResult<'workspace/read/grant/watch'>>,
    ) => Promise<boolean>,
  ) => Promise<void>
  readonly workspaceRead?: WorkspaceReadControl
  readonly browserTurn?: BrowserTurnControl
  readonly send: (
    response: JsonRpcResponse,
    replaceRevoked?: ReplaceRevokedResponse,
  ) => Promise<boolean>
}

const unsupported = {
  ok: false,
  error: {
    message: 'Capability unavailable',
    data: {
      code: HARNESS_ERROR_CODES.CAPABILITY_UNSUPPORTED,
      retryable: false,
    },
  },
} as const

type BrowserApprovalRead = Awaited<
  ReturnType<NonNullable<BrowserTurnControl['readApproval']>>
>

/** 当前授予及原预览在同一写出边界复核，以原 RPC ID 报告失效。 */
function replaceStaleWorkspace(
  id: JsonRpcRequest['id'],
  canDeliver: () => boolean,
  message: string,
): ReplaceRevokedResponse {
  return () =>
    canDeliver()
      ? undefined
      : {
          jsonrpc: JSON_RPC_VERSION,
          id,
          error: {
            code: HARNESS_RPC_ERROR_CODE,
            message,
            data: {
              code: HARNESS_ERROR_CODES.STALE_RESOURCE,
              retryable: false,
            },
          },
        }
}

/** 复用协议表校验方法与完整响应；原始异常在连接入口统一脱敏。 */
export async function dispatchRequest(
  request: JsonRpcRequest,
  {
    runtime,
    caller,
    signal,
    initialization,
    subscriptions,
    watchWorkspaceGrant = async (reply) => {
      await reply(unsupported)
    },
    workspaceRead,
    browserTurn,
    send,
  }: RequestContext,
) {
  const { id } = request
  const envelope = { jsonrpc: JSON_RPC_VERSION, id }
  if (!HarnessRequestMethodSchema.safeParse(request.method).success) {
    await send({
      ...envelope,
      error: {
        code: JSON_RPC_ERROR_CODES.METHOD_NOT_FOUND,
        message: 'Method not found',
      },
    })
    return
  }
  const parsed = HarnessRequestSchema.safeParse(request)
  if (!parsed.success) {
    await send({
      ...envelope,
      error: {
        code: JSON_RPC_ERROR_CODES.INVALID_PARAMS,
        message: 'Invalid params',
      },
    })
    return
  }
  const { method, params } = parsed.data
  const options = { signal }
  function reply(
    result: RuntimeResult<unknown>,
    replaceRevoked?: ReplaceRevokedResponse,
  ): Promise<boolean> {
    return result.ok
      ? send(
          HarnessSuccessResponseSchemas[method].parse({
            ...envelope,
            result: result.value,
          }),
          replaceRevoked,
        )
      : send(
          JsonRpcErrorResponseSchema.parse({
            ...envelope,
            error: { code: HARNESS_RPC_ERROR_CODE, ...result.error },
          }),
        )
  }

  function replyWorkspaceRead(result: GuardedWorkspaceRead, message: string) {
    if (!result.ok) return reply(result)
    const { value } = result
    return reply(
      { ok: true, value: 'grant' in value ? value.grant : value.preview },
      replaceStaleWorkspace(id, value.canDeliver, message),
    )
  }

  function replyBrowserApproval(result: BrowserApprovalRead) {
    if (!result.ok) return reply(result)
    const { data, canDeliver } = result.value
    return reply({ ok: true, value: data }, () =>
      canDeliver()
        ? undefined
        : HarnessSuccessResponseSchemas['browser/turn/approval/read'].parse({
            ...envelope,
            result: { snapshot: data.snapshot, pendingApproval: null },
          }),
    )
  }

  // 签名 Browser 对等端使用固定入口，通用审批仍按连接主体鉴权。
  function respondApproval(params: HarnessRequestParams<'approval/respond'>) {
    return browserTurn
      ? (browserTurn.respondApproval?.(params) ?? unsupported)
      : (runtime.respondApproval?.(caller, params) ?? unsupported)
  }

  switch (method) {
    case 'health/ping':
      return reply({
        ok: true,
        value: { status: 'ok', hostEpoch: initialization.hostEpoch },
      })
    case 'capabilities/read':
      return reply({ ok: true, value: initialization.capabilities })
    // 目录读取沿用原连接身份和本次查询取消信号。
    case 'model/list':
      return reply(
        runtime.listModels
          ? await runtime.listModels(caller, params, options)
          : unsupported,
      )
    case 'plugins/snapshot':
      return reply(
        runtime.readPlugins
          ? await runtime.readPlugins(caller, params, options)
          : unsupported,
      )
    case 'rollout/export':
      return reply(
        runtime.exportRollout
          ? await runtime.exportRollout(caller, params, options)
          : unsupported,
      )
    case 'diagnostics/export':
      return reply(
        runtime.exportDiagnostics
          ? await runtime.exportDiagnostics(caller, params, options)
          : unsupported,
      )
    case 'diagnostics/read':
      return reply(
        runtime.readDiagnostics
          ? await runtime.readDiagnostics(caller, params, options)
          : unsupported,
      )
    case 'thread/create':
      return reply(await runtime.createThread(caller, params))
    case 'thread/read':
      return reply(await runtime.readThread(caller, params, options))
    case 'thread/list':
      return reply(await runtime.listThreads(caller, params, options))
    case 'thread/resume':
      return reply(
        runtime.resumeThread
          ? await runtime.resumeThread(caller, params)
          : unsupported,
      )
    case 'turn/start':
      return reply(await runtime.startTurn(caller, params))
    case 'browser/turn/thread/create':
      return reply(await (browserTurn?.createThread() ?? unsupported))
    case 'browser/turn/start':
      return reply(await (browserTurn?.start(params) ?? unsupported))
    case 'browser/turn/approval/read':
      return replyBrowserApproval(
        await (browserTurn?.readApproval?.(params, options) ?? unsupported),
      )
    case 'browser/turn/approval/receipt/read':
      return reply(
        await (browserTurn?.readApprovalReceipt?.(params, options) ??
          unsupported),
      )
    case 'browser/turn/result/read':
      return reply(
        await (browserTurn?.readResult?.(params, options) ?? unsupported),
      )
    case 'workspace/read/grant/current':
      return replyWorkspaceRead(
        workspaceRead?.readCurrentGrant() ?? unsupported,
        '当前工作区授权已变更',
      )
    case 'workspace/read/grant/watch':
      return await watchWorkspaceGrant(reply)
    case 'workspace/read/thread/create':
      return reply(
        workspaceRead ? await workspaceRead.createThread() : unsupported,
      )
    case 'workspace/read/start':
      return reply(
        workspaceRead ? await workspaceRead.start(params) : unsupported,
      )
    case 'workspace/read/admission':
      return reply(
        await (workspaceRead?.readAdmission(params, options) ?? unsupported),
      )
    case 'workspace/read/result':
      return replyWorkspaceRead(
        await (workspaceRead?.readResult(params, options) ?? unsupported),
        '工作区读取结果不可用',
      )
    case 'turn/read':
      return reply(
        workspaceRead
          ? await workspaceRead.readTurn(params, options)
          : await runtime.readTurn(caller, params, options),
      )
    case 'turn/interrupt':
      return reply(
        workspaceRead
          ? await workspaceRead.interruptTurn(params)
          : await runtime.interruptTurn(caller, params),
      )
    case 'approval/respond':
      return reply(await respondApproval(params))
    case 'events/read':
      return reply(await runtime.readEvents(caller, params, options))
    case 'history/read':
      return reply(await runtime.readHistory(caller, params, options))
    case 'thread/subscribe':
      if (!initialization.capabilities.transport.subscriptions)
        return reply(unsupported)
      return await subscriptions.subscribe(params, reply)
    case 'thread/unsubscribe':
      return reply({ ok: true, value: await subscriptions.unsubscribe(params) })
    case 'initialize':
      throw new Error('握手由连接入口处理')
  }
}
