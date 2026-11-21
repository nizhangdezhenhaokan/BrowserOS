/** Thread 创建与受控查询；不创建 Turn、恢复资源或启动 Driver。 */
import type {
  CallerContext,
  ExecutionPrincipal,
} from '@browseros/harness-core-api/execution-context'
import type {
  PersistenceReadView,
  PersistenceScope,
  PersistenceWriteResult,
} from '@browseros/harness-core-api/ports/persistence'
import type {
  RuntimeFacade,
  RuntimeReadOptions,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import {
  type DriverDescriptor,
  DriverDescriptorSchema,
} from '@browseros/harness-protocol/app/capabilities'
import {
  type Thread,
  type ThreadCreateParams,
  ThreadCreateParamsSchema,
  ThreadCreateResultSchema,
  type ThreadListParams,
  ThreadListParamsSchema,
  ThreadListResultSchema,
  ThreadReadParamsSchema,
  ThreadReadResultSchema,
  ThreadSchema,
} from '@browseros/harness-protocol/app/thread'
import {
  type ThreadCreatedEvent,
  ThreadCreatedEventSchema,
} from '@browseros/harness-protocol/events/lifecycle'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import type { JsonValue } from '@browseros/harness-protocol/rpc/types'
import type { CallerAccessRequest } from '../access/caller-access'
// 历史查询已有相同消费，直接复用原捕获规则，避免维护两套边界校验。
import {
  captureCaller,
  captureResult,
  captureScope,
  freeze,
  identity,
  keys,
  readOptions,
  record,
} from '../access/service-boundary'
import type { CoreDependencies } from '../core-dependencies'
import type { DriverRegistry } from '../drivers/driver-registry'
import { CORE_PROJECTOR_VERSION, projectEvent } from '../events/project-event'

/** 仅处理有限 DTO，不转换仓储、函数或取消句柄。 */
type ReadonlyData<T> = T extends readonly (infer I)[]
  ? readonly ReadonlyData<I>[]
  : T extends object
    ? { readonly [K in keyof T]: ReadonlyData<T[K]> }
    : T

/** 复用门面精确签名；资源恢复尚无 owner，不伪装成 readThread。 */
export type ThreadService = Pick<
  RuntimeFacade,
  'createThread' | 'readThread' | 'listThreads'
>

/** 创建时只固定 Thread 的 Agent/Driver 绑定，本轮模型/版本仍由接纳解析器另行确定。 */
export interface ThreadBinding {
  readonly agentDefinitionId: Thread['agentDefinitionId']
  readonly driver: ReadonlyData<DriverDescriptor>
}

/** 最小可信选择输入；可选 agentDefinitionId 是请求，委托仍须检查定义归属、权限和可用性。 */
export type ThreadBindingRequest = Readonly<
  Pick<PersistenceScope, 'hostEpoch' | 'principal'>
> &
  Readonly<Pick<ThreadCreateParams, 'agentDefinitionId'>>

/** 必需的可信解析委托，只解析已有绑定，不取得资源、写库或触发模型/工具/Driver。 */
export type ThreadBindingResolver = (
  request: ThreadBindingRequest,
) => Promise<RuntimeResult<ThreadBinding>>

/** 本服务实际消费的窄接线；不是完整 Core 构造参数，不要求观察、模型或工具服务。 */
export type ThreadServiceDependencies = Pick<
  CoreDependencies,
  'hostEpoch' | 'callerAccess' | 'persistence' | 'clock'
> & {
  readonly ids: Pick<CoreDependencies['ids'], 'nextThreadId'>
  readonly driverRegistry: DriverRegistry
  readonly resolveBinding: ThreadBindingResolver
}

/** 各窄 Schema 捕获后的字段顺序固定，比较完整请求，不能由授权器换目标或筛选条件。 */
function requestParams(
  request: CallerAccessRequest,
  value: unknown,
): JsonValue {
  switch (request.method) {
    case 'thread/create':
      return ThreadCreateParamsSchema.parse(value)
    case 'thread/read':
      return ThreadReadParamsSchema.parse(value)
    case 'thread/list':
      return ThreadListParamsSchema.parse(value)
    default:
      throw new Error('此方法不属于当前 ThreadService')
  }
}

/** 绑定只含 Agent 身份和现有 Driver 描述，不复制完整配置或接受原生授权。 */
function captureBinding(input: unknown): ThreadBinding {
  const value = record(input)
  keys(value, ['agentDefinitionId', 'driver'])
  return freeze({
    agentDefinitionId: identity(value.agentDefinitionId),
    driver: DriverDescriptorSchema.parse(value.driver),
  })
}

/** 不以当前算法解读其他版本的存储投影，也不在普通查询中修复。 */
function assertVersion(view: PersistenceReadView): void {
  if (view.projectorVersion !== CORE_PROJECTOR_VERSION)
    throw new Error('ThreadService 不支持当前持久投影版本')
}

/** 普通持久读取不能返回同事务内部的零水位暂存行。 */
function captureSnapshot(
  input: unknown,
  principal: ExecutionPrincipal,
  threadId: string,
) {
  const snapshot = ThreadReadResultSchema.parse(input)
  if (
    snapshot.thread.profileId !== principal.profileId ||
    snapshot.thread.threadId !== threadId ||
    snapshot.throughSeq < 1
  )
    throw new Error('Thread 读取结果的归属、目标或持久边界不一致')
  return freeze(snapshot)
}

/** Storage 必须先过滤再分页；坏结果直接拒绝，不能客户端式裁剪后破坏游标。 */
function capturePage(
  input: unknown,
  principal: ExecutionPrincipal,
  params: ReadonlyData<ThreadListParams>,
) {
  const page = ThreadListResultSchema.parse(input)
  if (params.limit !== undefined && page.items.length > params.limit)
    throw new Error('Thread 列表超出请求页大小')
  for (const thread of page.items) {
    if (
      thread.profileId !== principal.profileId ||
      thread.archived !== (params.archived ?? false) ||
      (!params.includeInternal && thread.origin.type !== 'root')
    )
      throw new Error('Thread 列表越过授权范围或筛选边界')
  }
  return freeze(page)
}

/** 无创建幂等键，提交未确认必须保留已分配定位，禁止自动重跑或返回假成功。 */
function unconfirmed(threadId: string): RuntimeResult<never> {
  return freeze({
    ok: false,
    error: {
      message: 'Thread 创建提交结果尚未确认，请核对原线程',
      data: {
        code: HARNESS_ERROR_CODES.RESULT_INDETERMINATE,
        retryable: false,
        threadId,
      },
    },
  })
}

/**
 * 必需端口显式注入；构造只借用，不注册资源或创建具体服务。
 * 绑定解析在事务外完成，实际存储范围/当前授权和 Host fencing 仍由写入点最终核对。
 */
export function createThreadService(
  dependencies: ThreadServiceDependencies,
): ThreadService {
  const hostEpoch = identity(dependencies.hostEpoch)
  if (dependencies.callerAccess.hostEpoch !== hostEpoch)
    throw new Error('ThreadService 与 CallerAccess 必须绑定同一 Host')
  const authorize = dependencies.callerAccess.resolve.bind(
    dependencies.callerAccess,
  )
  const read = dependencies.persistence.read.bind(dependencies.persistence)
  const write = dependencies.persistence.write.bind(dependencies.persistence)
  const now = dependencies.clock.now.bind(dependencies.clock)
  const nextThreadId = dependencies.ids.nextThreadId.bind(dependencies.ids)
  const resolveDriver = dependencies.driverRegistry.resolve.bind(
    dependencies.driverRegistry,
  )
  if (typeof dependencies.resolveBinding !== 'function')
    throw new Error('ThreadService 必须注入可信绑定解析器')
  const resolveBinding = dependencies.resolveBinding.bind(dependencies)

  /** 方法授权后只移交已核对的范围；调用者参数均在 await 前捕获。 */
  async function scopeFor(
    caller: CallerContext,
    request: CallerAccessRequest,
    options?: RuntimeReadOptions,
  ): Promise<RuntimeResult<PersistenceScope>> {
    options?.signal?.throwIfAborted()
    const result = await authorize(caller, request, options)
    options?.signal?.throwIfAborted()
    return captureResult(result, (value) =>
      captureScope(value, caller, request, hostEpoch, requestParams),
    )
  }

  return Object.freeze({
    createThread: async (inputCaller, params) => {
      const caller = captureCaller(inputCaller)
      const request = freeze({
        method: 'thread/create' as const,
        params: ThreadCreateParamsSchema.parse(params),
      })
      const access = await scopeFor(caller, request)
      if (!access.ok) return access
      const scope = access.value
      if (scope.access !== 'write') throw new Error('Thread 创建必须使用写范围')
      const selection = freeze({
        hostEpoch,
        principal: scope.principal,
        ...(request.params.agentDefinitionId === undefined
          ? {}
          : { agentDefinitionId: request.params.agentDefinitionId }),
      })
      const resolved = captureResult(
        await resolveBinding(selection),
        captureBinding,
      )
      if (!resolved.ok) return resolved
      const binding = resolved.value
      if (
        request.params.agentDefinitionId !== undefined &&
        binding.agentDefinitionId !== request.params.agentDefinitionId
      )
        throw new Error('绑定解析不能替换显式请求的 Agent')
      const driver = resolveDriver(
        binding.driver.kind,
        binding.driver.capabilities,
      )
      if (!driver.ok) return driver
      const threadId = identity(nextThreadId())
      const createdAt = now()
      const thread = freeze(
        ThreadSchema.parse({
          threadId,
          profileId: scope.principal.profileId,
          agentDefinitionId: binding.agentDefinitionId,
          driver: binding.driver.kind,
          title: request.params.title ?? '',
          archived: false,
          origin: { type: 'root' },
          createdAt,
          updatedAt: createdAt,
        }),
      )
      let callbacks = 0
      let snapshot:
        | ReturnType<typeof ThreadCreateResultSchema.parse>
        | undefined
      let outcome: PersistenceWriteResult<
        ReturnType<typeof ThreadCreateResultSchema.parse>
      >
      try {
        outcome = await write(scope, async (transaction) => {
          if (++callbacks !== 1) throw new Error('Thread 创建事务回调不能重跑')
          assertVersion(transaction)
          await transaction.threads.insert(thread)
          let factories = 0
          let created: ThreadCreatedEvent | undefined
          const appended = await transaction.events.append(
            threadId,
            0,
            (position) => {
              if (++factories !== 1)
                throw new Error('Thread 创建事件工厂不能重跑')
              const data = record(position)
              keys(data, [
                'schemaVersion',
                'eventId',
                'profileId',
                'threadId',
                'seq',
                'occurredAt',
              ])
              if (
                data.profileId !== thread.profileId ||
                data.threadId !== threadId
              )
                throw new Error('创建事件分配位置不能替换 Profile 或 Thread')
              created = freeze(
                ThreadCreatedEventSchema.parse({
                  ...data,
                  type: 'thread/created',
                  payload: { thread },
                }),
              )
              return created
            },
          )
          const event = ThreadCreatedEventSchema.parse(appended)
          if (
            factories !== 1 ||
            created === undefined ||
            JSON.stringify(event) !== JSON.stringify(created)
          )
            throw new Error('持久化 append 必须原样返回本次创建事实')
          const checkpoint = freeze(projectEvent(null, event))
          await transaction.threads.save(checkpoint.snapshot, 0)
          await transaction.checkpoints.insert(checkpoint)
          snapshot = freeze(ThreadCreateResultSchema.parse(checkpoint.snapshot))
          return { action: 'commit', value: snapshot }
        })
      } catch {
        // 意外 reject 不证明回滚；没有事务确认时，保留原定位而不是重试创建。
        return unconfirmed(threadId)
      }
      switch (outcome.status) {
        case 'committed':
          if (callbacks !== 1 || snapshot === undefined)
            throw new Error('存储确认提交前必须完成本次创建回调')
          // 返回回调内已校验的稳定快照；提交后的取消/观察故障不改写已确认事实。
          return freeze({ ok: true, value: snapshot })
        case 'indeterminate':
          return unconfirmed(threadId)
        case 'failed':
          throw outcome.cause
        case 'rolled-back':
          throw new Error('Thread 创建仅请求提交，存储不能伪造主动回滚结果')
      }
    },
    readThread: async (inputCaller, params, inputOptions) => {
      const caller = captureCaller(inputCaller)
      const request = freeze({
        method: 'thread/read' as const,
        params: ThreadReadParamsSchema.parse(params),
      })
      const options = readOptions(inputOptions)
      const access = await scopeFor(caller, request, options)
      if (!access.ok) return access
      const result = await read(
        access.value,
        async (view) => {
          assertVersion(view)
          const value = await view.threads.read(request.params.threadId)
          if (value === null)
            return freeze({
              ok: false as const,
              error: {
                message: '线程已失效或不存在',
                data: {
                  code: HARNESS_ERROR_CODES.STALE_RESOURCE,
                  retryable: false,
                  threadId: request.params.threadId,
                },
              },
            })
          return freeze({
            ok: true as const,
            value: captureSnapshot(
              value,
              access.value.principal,
              request.params.threadId,
            ),
          })
        },
        options,
      )
      options?.signal?.throwIfAborted()
      return result
    },
    listThreads: async (inputCaller, params, inputOptions) => {
      const caller = captureCaller(inputCaller)
      const request = freeze({
        method: 'thread/list' as const,
        params: ThreadListParamsSchema.parse(params),
      })
      const options = readOptions(inputOptions)
      const access = await scopeFor(caller, request, options)
      if (!access.ok) return access
      const result = await read(
        access.value,
        async (view) => {
          assertVersion(view)
          return freeze({
            ok: true as const,
            value: capturePage(
              await view.threads.list(request.params),
              access.value.principal,
              request.params,
            ),
          })
        },
        options,
      )
      options?.signal?.throwIfAborted()
      return result
    },
  })
}
