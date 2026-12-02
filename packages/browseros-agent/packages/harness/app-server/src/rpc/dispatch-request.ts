import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type {
  DiagnosticsExportQuery,
  DiagnosticsReadQuery,
  ModelListQuery,
  PluginsSnapshotQuery,
  RolloutExportQuery,
  RuntimeFacade,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import type { InitializeResult } from '@browseros/harness-protocol/app/initialize'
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

interface RequestContext {
  readonly runtime: AppRuntime
  readonly caller: CallerContext
  readonly signal: AbortSignal
  readonly initialization: InitializeResult
  readonly subscriptions: ReturnType<typeof createThreadSubscriptions>
  readonly send: (response: JsonRpcResponse) => Promise<boolean>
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

/** 复用协议表校验方法与完整响应；原始异常在连接入口统一脱敏。 */
export async function dispatchRequest(
  request: JsonRpcRequest,
  {
    runtime,
    caller,
    signal,
    initialization,
    subscriptions,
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
  function reply(result: RuntimeResult<unknown>): Promise<boolean> {
    return result.ok
      ? send(
          HarnessSuccessResponseSchemas[method].parse({
            ...envelope,
            result: result.value,
          }),
        )
      : send(
          JsonRpcErrorResponseSchema.parse({
            ...envelope,
            error: { code: HARNESS_RPC_ERROR_CODE, ...result.error },
          }),
        )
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
    case 'turn/read':
      return reply(await runtime.readTurn(caller, params, options))
    case 'turn/interrupt':
      return reply(await runtime.interruptTurn(caller, params))
    case 'approval/respond':
      return reply(
        runtime.respondApproval
          ? await runtime.respondApproval(caller, params)
          : unsupported,
      )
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
