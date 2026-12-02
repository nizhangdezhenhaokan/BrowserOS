/** 仅供 tsc 编译的服务消费者，不执行这些函数或 .types.ts 文件。 */

import type { CoreDependencies } from '@browseros/harness-core/core-dependencies'
import {
  createThreadService,
  type ThreadBindingRequest,
  type ThreadService,
  type ThreadServiceDependencies,
} from '@browseros/harness-core/runtime/thread-service'
import type { RuntimeFacade } from '@browseros/harness-core-api/runtime-facade'

/** 精确复用公共门面签名，并限制本服务的真实消费面。 */
type Assert<T extends true> = T
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
export type ThreadServiceCoverage = [
  Assert<Same<ThreadService['createThread'], RuntimeFacade['createThread']>>,
  Assert<Same<ThreadService['readThread'], RuntimeFacade['readThread']>>,
  Assert<Same<ThreadService['listThreads'], RuntimeFacade['listThreads']>>,
  Assert<
    Same<keyof ThreadService, 'createThread' | 'readThread' | 'listThreads'>
  >,
  Assert<
    Same<
      ThreadServiceDependencies['ids'],
      Pick<CoreDependencies['ids'], 'nextThreadId'>
    >
  >,
  Assert<Same<ThreadServiceDependencies['clock'], CoreDependencies['clock']>>,
  Assert<
    Same<
      keyof ThreadBindingRequest,
      'hostEpoch' | 'principal' | 'agentDefinitionId' | 'source'
    >
  >,
]

/** 缺少可信绑定/范围和把查询取消混进创建命令都应在消费处拒绝。 */
export function rejectInvalidService(
  dependencies: ThreadServiceDependencies,
): void {
  const service: ThreadService = createThreadService(dependencies)
  const caller = {
    type: 'internal' as const,
    hostEpoch: 'host-1',
    principal: { profileId: 'p', subjectId: 's' },
  }
  void service.createThread(caller, {})
  void service.readThread(
    caller,
    { threadId: 't' },
    { signal: new AbortController().signal },
  )
  void service.listThreads(caller, {})
  // @ts-expect-error 本文件没有资源恢复 owner，不能把读取冒充 resume。
  void service.resumeThread(caller, { threadId: 't' })
  // @ts-expect-error 本服务不启动 Turn 或暴露 Driver 句柄。
  void service.startTurn(caller, {})
  void service.createThread(
    caller,
    {},
    // @ts-expect-error 创建命令不接收查询/连接取消选项。
    { signal: new AbortController().signal },
  )
  // @ts-expect-error Profile 来自可信 Caller，不能从业务参数选择。
  void service.createThread(caller, { profileId: 'other' })
  // @ts-expect-error 不能由公共创建参数声明委派来源。
  void service.createThread(caller, { origin: { type: 'root' } })
  // @ts-expect-error 不能由公共创建参数覆盖 Driver。
  void service.createThread(caller, { driver: 'acp' })
  // @ts-expect-error 窄服务不暴露持久化端口。
  void service.persistence
  // @ts-expect-error 窄服务不持有 Core 或外部实例关闭权。
  void service.dispose()
  // @ts-expect-error 不能替换服务方法。
  service.listThreads = () =>
    Promise.resolve({
      ok: false,
      error: {
        message: 'bad',
        data: { code: 'STALE_RESOURCE', retryable: false },
      },
    })
  // @ts-expect-error 绑定解析器必需，不允许默认放行或隐式默认配置。
  createThreadService({
    hostEpoch: dependencies.hostEpoch,
    callerAccess: dependencies.callerAccess,
    persistence: dependencies.persistence,
    clock: dependencies.clock,
    ids: dependencies.ids,
    driverRegistry: dependencies.driverRegistry,
  })
}
