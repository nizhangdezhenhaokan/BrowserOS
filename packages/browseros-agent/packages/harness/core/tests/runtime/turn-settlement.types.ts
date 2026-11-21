/** 仅供 tsc 检查的结算消费者，不执行此文件。 */
import {
  planTurnSettlement,
  type TurnSettlementFactFactory,
  type TurnSettlementInput,
  type TurnSettlementPlan,
} from '@browseros/harness-core/runtime/turn-settlement'
import type { DriverResult } from '@browseros/harness-core-api/execution-driver'
import type { PersistenceEventPosition } from '@browseros/harness-core-api/ports/persistence'
import type { TurnSnapshot } from '@browseros/harness-protocol/app/turn'
import type {
  ItemCompletedEvent,
  TurnSettledEvent,
  TurnStatusChangedEvent,
} from '@browseros/harness-protocol/events/lifecycle'
import type { TurnProjectionScope } from '../../src/events/projectors/turn-projector'
import type { DriverRunReport } from '../../src/runtime/driver-run-supervisor'

/** 输入、候选和事实均复用已有契约，工厂保持同步且不自行分配位置。 */
type Assert<T extends true> = T
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
export type SettlementCoverage = [
  Assert<Same<TurnSettlementInput['scope'], TurnProjectionScope>>,
  Assert<Same<TurnSettlementInput['snapshot'], Readonly<TurnSnapshot>>>,
  Assert<Same<TurnSettlementInput['report'], DriverRunReport | null>>,
  Assert<Same<TurnSettlementPlan['result'], DriverResult>>,
  Assert<
    Same<TurnSettlementPlan['facts'], readonly TurnSettlementFactFactory[]>
  >,
  Assert<
    Same<Parameters<TurnSettlementFactFactory>[0], PersistenceEventPosition>
  >,
  Assert<
    Same<
      ReturnType<TurnSettlementFactFactory>,
      TurnStatusChangedEvent | ItemCompletedEvent | TurnSettledEvent
    >
  >,
  Assert<Same<ReturnType<typeof planTurnSettlement>, TurnSettlementPlan>>,
]

/** 候选不是提交凭据，也不能取得 owner、授权、执行或实例关闭权。 */
export function rejectInvalidSettlement(
  input: TurnSettlementInput,
  position: PersistenceEventPosition,
): void {
  const plan = planTurnSettlement(input)
  // @ts-expect-error 没有新输入就不能自行构造执行结算。
  planTurnSettlement()
  // @ts-expect-error 原控制器独有的写入或 signal 不能加入规划参数。
  planTurnSettlement({ ...input, write: () => {} })
  // @ts-expect-error 结果不是已提交 TurnSnapshot。
  const snapshot: TurnSnapshot = plan.result
  void snapshot
  // @ts-expect-error 结算规划不提交或回滚事务。
  plan.commit()
  // @ts-expect-error 不持有 Driver 实例关闭权。
  plan.dispose()
  // @ts-expect-error 不能重新执行旧 Turn。
  plan.execute()
  // @ts-expect-error 候选结果只读，不能覆盖状态。
  plan.result.status = 'completed'
  // @ts-expect-error 计划顺序不可由消费者追加/替换。
  plan.facts.push(() => {
    throw new Error('无权追加')
  })
  const create = plan.facts[0]
  if (create) {
    // @ts-expect-error Clock 读数必须显式传入，不使用默认系统时钟。
    create(position)
    // @ts-expect-error 原生 Promise 不能代替 Storage 实际分配的位置。
    create(Promise.resolve(position), 100)
  }
}
