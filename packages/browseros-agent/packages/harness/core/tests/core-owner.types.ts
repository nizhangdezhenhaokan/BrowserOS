/** 仅供 tsc 检查的 owner 消费者，不作为运行时测试执行。 */
import {
  type CoreOwner,
  type CoreOwnerDependencies,
  type CoreOwnerSnapshot,
  type CoreShutdownResult,
  createCoreOwner,
} from '@browseros/harness-core/core-owner'
import type {
  TurnControllerDependencies,
  TurnControllerOwner,
  TurnControllerWaitReport,
} from '../src/runtime/turn-controller'

/** 直接复用 Controller 生命周期和现有期限调度；返回报告不能消除原未决定位。 */
type Assert<T extends true> = T
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
export type CoreOwnerCoverage = [
  Assert<
    Same<
      CoreOwnerDependencies['turns'],
      Pick<TurnControllerOwner, 'hostEpoch' | 'stop' | 'wait'>
    >
  >,
  Assert<
    Same<
      CoreOwnerDependencies['scheduleDeadline'],
      TurnControllerDependencies['scheduleDeadline']
    >
  >,
  Assert<Same<CoreOwnerSnapshot['report'], TurnControllerWaitReport | null>>,
  Assert<Same<ReturnType<CoreOwner['inspect']>, CoreOwnerSnapshot>>,
  Assert<Same<Awaited<ReturnType<CoreOwner['shutdown']>>, CoreShutdownResult>>,
  Assert<
    Same<
      Extract<CoreShutdownResult, { status: 'stopped' }>['snapshot']['phase'],
      'stopped'
    >
  >,
  Assert<
    Same<
      Extract<CoreShutdownResult, { status: 'incomplete' }>['status'],
      'incomplete'
    >
  >,
  Assert<Same<ReturnType<typeof createCoreOwner>, CoreOwner>>,
]

/** 外层 owner 不能被当成业务 facade、实例 disposer 或执行重试入口。 */
export function rejectInvalidCoreOwner(
  dependencies: CoreOwnerDependencies,
  owner: CoreOwner,
): void {
  createCoreOwner(dependencies)
  // @ts-expect-error 必须显式提供真实期限调度，不默认使用系统时钟/计时器。
  createCoreOwner({ ...dependencies, scheduleDeadline: undefined })
  // @ts-expect-error 容量必须明确，不能默认建立无限观察者。
  createCoreOwner({ ...dependencies, maxShutdownWaiters: undefined })
  // @ts-expect-error 关闭需要独立 Host 信号与期限。
  void owner.shutdown()
  // @ts-expect-error 不能只给已取消 Turn 信号而省略期限。
  void owner.shutdown({ signal: new AbortController().signal })
  // @ts-expect-error owner 不对外提供业务命令。
  owner.startTurn()
  // @ts-expect-error 关闭结果不是恢复执行许可。
  owner.execute()
  // @ts-expect-error 借用 Driver 的实例关闭权仍归 boot。
  owner.dispose()
  // @ts-expect-error 不取得观察后端 shutdown 控制器。
  owner.observability.shutdown()
  // @ts-expect-error 不取得 Storage 关闭权。
  owner.persistence.close()
  // @ts-expect-error 快照只读，不能伪造完成。
  owner.inspect().phase = 'stopped'
  // @ts-expect-error Controller 的 Host 绑定只读。
  dependencies.turns.hostEpoch = 'other-host'
  // @ts-expect-error 不公开内部观察者注册表或收尾回调数组。
  owner.waiters.clear()
}
