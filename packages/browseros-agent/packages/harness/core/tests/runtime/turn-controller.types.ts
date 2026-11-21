/** 仅供 tsc 编译的控制器消费者，不执行此文件。 */
import {
  createTurnController,
  type TurnController,
  type TurnControllerDependencies,
  type TurnControllerObservation,
  type TurnControllerWaitReport,
  type TurnDispatchCheck,
  type TurnSettlementCheck,
} from '@browseros/harness-core/runtime/turn-controller'
import type { DriverExecutionTarget } from '@browseros/harness-core-api/execution-driver'
import type { RuntimeFacade } from '@browseros/harness-core-api/runtime-facade'
import type { DriverRunReport } from '../../src/runtime/driver-run-supervisor'
import type { TurnAdmissionPending } from '../../src/runtime/turn-admission'

/** 复用原门面与实际执行身份，等待报告不得省略接纳未决记录。 */
type Assert<T extends true> = T
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
export type ControllerCoverage = [
  Assert<
    Same<
      TurnController['facade'],
      Pick<RuntimeFacade, 'startTurn' | 'readTurn' | 'interruptTurn'>
    >
  >,
  Assert<Same<TurnControllerObservation['target'], DriverExecutionTarget>>,
  Assert<
    Same<
      Awaited<ReturnType<TurnController['owner']['wait']>>,
      TurnControllerWaitReport
    >
  >,
  Assert<
    Same<
      TurnControllerWaitReport['admissions'],
      readonly TurnAdmissionPending[]
    >
  >,
  Assert<Same<TurnSettlementCheck['report'], DriverRunReport | null>>,
  Assert<
    Same<
      TurnDispatchCheck['context'],
      Parameters<TurnControllerDependencies['authorizeDispatch']>[0]['context']
    >
  >,
]

/** facade 与 owner 分开，调用者不能借命令入口取得实例关闭权或自行发布进展。 */
export function rejectInvalidController(
  dependencies: TurnControllerDependencies,
  controller: TurnController,
  observation: TurnControllerObservation,
): void {
  createTurnController(dependencies)
  createTurnController({
    ...dependencies,
    limits: { ...dependencies.limits, maxControlTasks: 1 },
  })
  createTurnController({
    ...dependencies,
    // @ts-expect-error 每轮控制容量必须显式提供，不能隐式回退无界尾链。
    limits: {
      maxOwnedTurns: 1,
      maxAssistantItems: 1,
      maxAssistantTextLength: 1,
    },
  })
  // @ts-expect-error 派发前检查不可省略，不能使用默认放行。
  createTurnController({ ...dependencies, authorizeDispatch: undefined })
  // @ts-expect-error 领域收尾核对不可省略，空调用列表不能证明已记账。
  createTurnController({ ...dependencies, verifySettlement: undefined })
  // @ts-expect-error 收尾写范围不从历史上下文或工具 Policy 推导。
  createTurnController({ ...dependencies, resolveOwnerScope: undefined })
  // @ts-expect-error 期限调度在实际消费点显式注入。
  createTurnController({ ...dependencies, scheduleDeadline: undefined })
  // @ts-expect-error Client 门面不能停止 Controller。
  controller.facade.stop()
  // @ts-expect-error 不允许 Client 发送 Driver 进展。
  controller.facade.progress({ type: 'status', status: 'running' })
  // @ts-expect-error 不提供任意写库入口。
  controller.facade.persistence.write()
  // @ts-expect-error 单轮 owner 不持有共享 Driver dispose。
  controller.owner.dispose()
  // @ts-expect-error 恢复观察不能重跑历史 Driver。
  controller.owner.execute(observation.target)
  void controller.facade.startTurn(
    {
      type: 'internal',
      hostEpoch: 'host',
      principal: { profileId: 'profile', subjectId: 'subject' },
    },
    {
      threadId: 'thread',
      clientRequestId: 'request',
      input: [{ type: 'text', text: 'hello' }],
    },
    // @ts-expect-error 执行命令没有连接取消参数。
    { signal: new AbortController().signal },
  )
  // @ts-expect-error 观察只读，不允许伪造提交确认。
  observation.commitPending = false
  // @ts-expect-error 真正取消必须绑定完整执行身份。
  void controller.owner.reconcileCommit({ threadId: 'thread', turnId: 'turn' })
}
