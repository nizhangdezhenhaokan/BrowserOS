/** 固定边界的公共 Item 历史查询；不组装模型历史、修复投影或启动执行。 */
import type { PersistenceScope } from '@browseros/harness-core-api/ports/persistence'
import type {
  RuntimeFacade,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import {
  HISTORY_READ_METHOD,
  HistoryReadParamsSchema,
  HistoryReadResultSchema,
} from '@browseros/harness-protocol/app/history'
import { ThreadSnapshotSchema } from '@browseros/harness-protocol/app/thread'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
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
import { readDependencyMember } from '../dependency-member'
import { CORE_PROJECTOR_VERSION } from '../events/project-event'

/** 精确复用已有门面签名，只公开公共展示历史的读取。 */
export type HistoryService = Pick<RuntimeFacade, 'readHistory'>

/** 只借用当前实际消费的读取面；默认页大小和上限由可信装配显式确定。 */
export type HistoryServiceDependencies = Pick<
  CoreDependencies,
  'hostEpoch' | 'callerAccess'
> & {
  readonly persistence: Pick<CoreDependencies['persistence'], 'read'>
  readonly limits: {
    readonly defaultPageSize: number
    readonly maxPageSize: number
  }
}

/** 实例方法来自原对象，保留 this，不读取关闭权或其他仓储方法。 */
function method<T extends (...args: never[]) => unknown>(
  input: object,
  name: string,
): T {
  const value = readDependencyMember(input, name)
  if (typeof value !== 'function') throw new Error('历史服务缺少必需方法')
  return value.bind(input) as T
}

/** 无记录和不可读的未来边界均是明确拒绝，不伪造成功空页。 */
function stale(threadId: string, message: string): RuntimeResult<never> {
  return freeze({
    ok: false,
    error: {
      message,
      data: {
        code: HARNESS_ERROR_CODES.STALE_RESOURCE,
        retryable: false,
        threadId,
      },
    },
  })
}

/**
 * 每次调用重新授权，单次 read 内捕获 Thread 水位并读取历史版本。
 * cursor 的真实性、范围/版本/位置绑定和历史完整性由 items.history 的实现保证。
 */
export function createHistoryService(
  dependencies: HistoryServiceDependencies,
): HistoryService {
  // 根接线只取数据属性；不能通过构造 getter 隐式取得资源或替换端口。
  const hostEpoch = identity(readDependencyMember(dependencies, 'hostEpoch'))
  const callerAccess = readDependencyMember(
    dependencies,
    'callerAccess',
  ) as HistoryServiceDependencies['callerAccess']
  if (readDependencyMember(callerAccess, 'hostEpoch') !== hostEpoch)
    throw new Error('HistoryService 与 CallerAccess 必须绑定同一 Host')
  const authorize = method<typeof callerAccess.resolve>(callerAccess, 'resolve')
  const persistence = readDependencyMember(
    dependencies,
    'persistence',
  ) as HistoryServiceDependencies['persistence']
  const read = method<typeof persistence.read>(persistence, 'read')
  const limits = record(readDependencyMember(dependencies, 'limits'))
  keys(limits, ['defaultPageSize', 'maxPageSize'])
  const { defaultPageSize, maxPageSize } = limits
  if (
    typeof defaultPageSize !== 'number' ||
    !Number.isSafeInteger(defaultPageSize) ||
    defaultPageSize < 1 ||
    typeof maxPageSize !== 'number' ||
    !Number.isSafeInteger(maxPageSize) ||
    maxPageSize < defaultPageSize
  )
    throw new Error('历史页大小必须为正安全整数，且默认值不超过上限')

  return Object.freeze({
    readHistory: async (inputCaller, inputParams, inputOptions) => {
      // 在首次 await 前捕获独立只读 DTO；选项只捕获 signal，不冻结原句柄。
      const caller = freeze(captureCaller(inputCaller))
      const request = freeze({
        method: HISTORY_READ_METHOD,
        params: HistoryReadParamsSchema.parse(inputParams),
      })
      const options = readOptions(inputOptions)
      options?.signal?.throwIfAborted()
      const rawAccess = await authorize(caller, request, options)
      options?.signal?.throwIfAborted()
      const access = captureResult(rawAccess, (value) =>
        captureScope(value, caller, request, hostEpoch, (_, params) =>
          HistoryReadParamsSchema.parse(params),
        ),
      )
      if (!access.ok) return access
      const scope: PersistenceScope = access.value
      const limit = Math.min(
        request.params.limit ?? defaultPageSize,
        maxPageSize,
      )
      let callbacks = 0
      let result: Awaited<ReturnType<HistoryService['readHistory']>> | undefined
      await read(
        scope,
        async (view) => {
          if (++callbacks !== 1) throw new Error('历史读取回调不能重跑')
          options?.signal?.throwIfAborted()
          if (view.projectorVersion !== CORE_PROJECTOR_VERSION)
            throw new Error('HistoryService 不支持当前持久投影版本')
          const rawThread = await view.threads.read(request.params.threadId)
          options?.signal?.throwIfAborted()
          if (rawThread === null) {
            result = stale(request.params.threadId, '线程已失效或不存在')
            return result
          }
          const snapshot = ThreadSnapshotSchema.parse(rawThread)
          if (
            snapshot.thread.profileId !== scope.principal.profileId ||
            snapshot.thread.threadId !== request.params.threadId ||
            snapshot.throughSeq < 1
          )
            throw new Error('历史 Thread 的归属、目标或持久边界不一致')
          if (
            request.params.throughSeq !== undefined &&
            request.params.throughSeq > snapshot.throughSeq
          ) {
            result = stale(request.params.threadId, '请求的历史边界尚不可读')
            return result
          }
          // 有 cursor 且未显式给边界时保留省略，由存储读取原绑定；不能套用当前水位。
          const throughSeq =
            request.params.throughSeq ??
            (request.params.cursor === undefined
              ? snapshot.throughSeq
              : undefined)
          const params = freeze({
            ...request.params,
            limit,
            ...(throughSeq === undefined ? {} : { throughSeq }),
          })
          const rawPage = await view.items.history(params)
          options?.signal?.throwIfAborted()
          const page = HistoryReadResultSchema.parse(rawPage)
          if (
            page.profileId !== scope.principal.profileId ||
            page.threadId !== request.params.threadId ||
            page.throughSeq > snapshot.throughSeq ||
            (throughSeq !== undefined && page.throughSeq !== throughSeq) ||
            page.items.length > limit ||
            (request.params.cursor !== undefined &&
              page.nextCursor === request.params.cursor)
          )
            throw new Error(
              '历史页越过授权范围、固定边界、页大小或续页进展约束',
            )
          // 只带出严格校验的物化副本，不泄漏读取视图，也不对坏页裁剪/重排/修复。
          result = freeze({ ok: true, value: page })
          return result
        },
        options,
      )
      // 等待原 read 的 finally 收尾；取消不使用 race 丢弃查询，也不影响已接纳 Turn。
      options?.signal?.throwIfAborted()
      if (callbacks !== 1 || result === undefined)
        throw new Error('历史读取必须完成一次原快照回调')
      return result
    },
  })
}
