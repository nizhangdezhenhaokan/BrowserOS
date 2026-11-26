/** 仅供 tsc 的装配消费者；此文件不作为运行时测试执行。 */

import {
  createHarnessCore,
  type HarnessCore,
  type HarnessCoreDependencies,
  type HarnessCoreFacade,
  type HarnessCoreOwner,
  type HarnessCoreStartupCheck,
} from '@browseros/harness-core/create-harness-core'
import type { RuntimeFacade } from '@browseros/harness-core-api/runtime-facade'
import type { AdmissionPlanResolver } from '../src/access/admission-resolver'
import type { CoreDependencies } from '../src/core-dependencies'
import type { CoreOwner } from '../src/core-owner'
import type { ThreadServiceDependencies } from '../src/runtime/thread-service'
import type { TurnControllerDependencies } from '../src/runtime/turn-controller'

/** 公共方法沿用既有契约；生命周期与未消费领域服务分离。 */
type Assert<T extends true> = T
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
export type HarnessCoreCoverage = [
  Assert<Same<ReturnType<typeof createHarnessCore>, HarnessCore>>,
  Assert<
    Same<
      HarnessCoreFacade,
      Pick<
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
      >
    >
  >,
  Assert<Same<ReturnType<HarnessCore['start']>, Promise<void>>>,
  Assert<HarnessCoreOwner extends CoreOwner ? true : false>,
  Assert<
    Same<
      HarnessCoreDependencies['resolveBinding'],
      ThreadServiceDependencies['resolveBinding']
    >
  >,
  Assert<
    Same<HarnessCoreDependencies['resolveAdmissionPlan'], AdmissionPlanResolver>
  >,
  Assert<
    Same<
      HarnessCoreDependencies['authorizeDispatch'],
      TurnControllerDependencies['authorizeDispatch']
    >
  >,
  Assert<
    Same<
      HarnessCoreDependencies['persistence'],
      CoreDependencies['persistence']
    >
  >,
  Assert<
    Same<HarnessCoreDependencies['checkStartup'], HarnessCoreStartupCheck>
  >,
  Assert<
    Same<
      ReturnType<HarnessCoreOwner['pendingThreadCreations']>,
      readonly string[]
    >
  >,
]

/** 不把窄 facade、配置解析或 void 启动检查冒充完整后端和生命周期权限。 */
export function rejectInvalidAssembly(
  dependencies: HarnessCoreDependencies,
  core: HarnessCore,
): void {
  createHarnessCore(dependencies)
  // @ts-expect-error 历史服务的页大小接线必需，不能隐式使用默认限制。
  createHarnessCore({ ...dependencies, historyLimits: undefined })
  // @ts-expect-error 可信启动检查必需，不能默认宣称恢复已完成。
  createHarnessCore({ ...dependencies, checkStartup: undefined })
  // @ts-expect-error 必须显式注入 Thread 绑定。
  createHarnessCore({ ...dependencies, resolveBinding: undefined })
  // @ts-expect-error 接纳方案必须可信解析，不默认构造模型/授权。
  createHarnessCore({ ...dependencies, resolveAdmissionPlan: undefined })
  // @ts-expect-error 派发前核对不能省略。
  createHarnessCore({ ...dependencies, authorizeDispatch: undefined })
  // @ts-expect-error 独立收尾写范围不能省略。
  createHarnessCore({ ...dependencies, resolveOwnerScope: undefined })
  // @ts-expect-error 不接受通用容器。
  createHarnessCore({ ...dependencies, container: {} })
  // @ts-expect-error 当前构造不消费观察服务，更不索取后端关闭控制器。
  createHarnessCore({ ...dependencies, observability: {} })
  // @ts-expect-error 不能另接第二个、可能绕过方法访问的 AdmissionResolver。
  createHarnessCore({ ...dependencies, admissionResolver: {} })
  // @ts-expect-error 运行门面仍不包含 Boot 审批或资源恢复。
  const full: RuntimeFacade = core.facade
  void full
  // @ts-expect-error facade 不公开启动。
  core.facade.start()
  // @ts-expect-error facade 不公开停止。
  core.facade.owner.stop()
  // @ts-expect-error 审批由 Boot 提供，不在 Core 门面上。
  core.facade.respondApproval()
  // @ts-expect-error 当前启动检查不移交资源对象。
  const check: HarnessCoreStartupCheck = async () => ({ dispose() {} })
  void check
  // @ts-expect-error owner 不接管借用 Driver 关闭。
  core.owner.dispose()
  // @ts-expect-error 未决定位只读，不能用删除登记伪造已核对。
  core.owner.pendingThreadCreations().pop()
  // @ts-expect-error 生命周期句柄不可替换。
  core.owner = {} as HarnessCoreOwner
}
