/** 只供编译的消费者；不作为运行时测试执行。 */

import type { CallerAccessResolver } from '@browseros/harness-core/access/caller-access'
import {
  createHistoryService,
  type HistoryService,
  type HistoryServiceDependencies,
} from '@browseros/harness-core/history/history-service'
import type { HarnessPersistence } from '@browseros/harness-core-api/ports/persistence'
import type { RuntimeFacade } from '@browseros/harness-core-api/runtime-facade'

/** 门面签名与只读仓储从既有契约派生，不另造公共历史 DTO。 */
type Assert<T extends true> = T
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
export type HistoryServiceCoverage = [
  Assert<Same<HistoryService['readHistory'], RuntimeFacade['readHistory']>>,
  Assert<Same<keyof HistoryService, 'readHistory'>>,
  Assert<
    Same<
      HistoryServiceDependencies['persistence'],
      Pick<HarnessPersistence, 'read'>
    >
  >,
  Assert<
    Same<HistoryServiceDependencies['callerAccess'], CallerAccessResolver>
  >,
  Assert<
    Same<
      keyof HistoryServiceDependencies,
      'hostEpoch' | 'callerAccess' | 'persistence' | 'limits'
    >
  >,
  Assert<Same<ReturnType<typeof createHistoryService>, HistoryService>>,
]

/** 只有读取能力也能构造；没有任何模型、工具、写事务或关闭权要求。 */
export function consumeHistory(dependencies: HistoryServiceDependencies): void {
  const service = createHistoryService(dependencies)
  const caller = {
    type: 'internal' as const,
    hostEpoch: 'host-1',
    principal: { profileId: 'profile-1', subjectId: 'subject-1' },
  }
  void service.readHistory(
    caller,
    { threadId: 't' },
    { signal: new AbortController().signal },
  )
  void service.readHistory(caller, {
    threadId: 't',
    cursor: 'opaque',
    throughSeq: 5,
    limit: 2,
  })
  // @ts-expect-error 业务参数不能选择 Profile。
  void service.readHistory(caller, { threadId: 't', profileId: 'other' })
  // @ts-expect-error 不透明游标不能作为数字序号传入。
  void service.readHistory(caller, { threadId: 't', cursor: 5 })
  void service.readHistory(caller, {
    threadId: 't',
    // @ts-expect-error 查询取消与协议业务参数分开。
    signal: new AbortController().signal,
  })
  // @ts-expect-error 纯历史服务不启动 Turn。
  void service.startTurn(caller, {})
  // @ts-expect-error 纯历史服务不持有订阅句柄。
  void service.openThreadEvents(caller, { threadId: 't' })
  // @ts-expect-error 纯历史服务不公开持久化端口。
  void service.persistence
  // @ts-expect-error 不持有关闭整个 Core 或后端的权限。
  void service.dispose()
  // @ts-expect-error 方法面保持只读。
  service.readHistory = async () => ({
    ok: false,
    error: {
      message: '拒绝',
      data: { code: 'STALE_RESOURCE', retryable: false },
    },
  })
  // @ts-expect-error 最小依赖只提供 read，不授予 write。
  void dependencies.persistence.write
  // @ts-expect-error 页大小必须显式接线，没有隐式默认配置。
  createHistoryService({
    hostEpoch: dependencies.hostEpoch,
    callerAccess: dependencies.callerAccess,
    persistence: dependencies.persistence,
  })
  // @ts-expect-error 嵌套页大小配置也是只读。
  dependencies.limits.maxPageSize = 10
}
