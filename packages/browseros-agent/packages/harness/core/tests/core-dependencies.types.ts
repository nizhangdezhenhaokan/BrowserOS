/** 仅由 tsc 验证基础依赖消费者；不得作为运行时测试执行。 */

import type { AdmissionResolver } from '@browseros/harness-core/access/admission-resolver'
import type { CallerAccessResolver } from '@browseros/harness-core/access/caller-access'
import type {
  CoreClock,
  CoreDependencies,
  CoreDriver,
  CoreIdFactory,
} from '@browseros/harness-core/core-dependencies'
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type {
  DriverExecutionRequest,
  DriverExecutionTarget,
  ExecutionDriver,
} from '@browseros/harness-core-api/execution-driver'
import type {
  Observability,
  ObservabilityController,
} from '@browseros/harness-core-api/ports/observability'
import type { HarnessPersistence } from '@browseros/harness-core-api/ports/persistence'
import type { ThreadItem } from '@browseros/harness-protocol/app/item'
import type { Thread } from '@browseros/harness-protocol/app/thread'
import type { Turn } from '@browseros/harness-protocol/app/turn'

/** 双向类型断言不产生运行时行为。 */
type Assert<T extends true> = T
type Same<TLeft, TRight> = [TLeft] extends [TRight]
  ? [TRight] extends [TLeft]
    ? true
    : false
  : false

/** 窄面必须复用实际端口，并保留 Driver 判别联合与参数对应关系。 */
export type DependencyCoverage = [
  Assert<Same<CoreDependencies['hostEpoch'], CallerContext['hostEpoch']>>,
  Assert<Same<CoreDependencies['callerAccess'], CallerAccessResolver>>,
  Assert<Same<CoreDependencies['admissionResolver'], AdmissionResolver>>,
  Assert<Same<CoreDependencies['persistence'], HarnessPersistence>>,
  Assert<Same<CoreDependencies['observability'], Observability>>,
  Assert<Same<ReturnType<CoreClock['now']>, Thread['createdAt']>>,
  Assert<Same<ReturnType<CoreIdFactory['nextThreadId']>, Thread['threadId']>>,
  Assert<Same<ReturnType<CoreIdFactory['nextTurnId']>, Turn['turnId']>>,
  Assert<Same<ReturnType<CoreIdFactory['nextItemId']>, ThreadItem['itemId']>>,
  Assert<Same<CoreDriver['kind'], ExecutionDriver['kind']>>,
  Assert<
    Same<
      Extract<CoreDriver, { kind: 'native-loop' }>['execute'],
      ExecutionDriver<'native-loop'>['execute']
    >
  >,
  Assert<
    Same<
      Extract<CoreDriver, { kind: 'acp' }>['execute'],
      ExecutionDriver<'acp'>['execute']
    >
  >,
  Assert<
    Same<
      Extract<CoreDriver, { kind: 'tool-task' }>['execute'],
      ExecutionDriver<'tool-task'>['execute']
    >
  >,
  Assert<
    Same<keyof CoreDriver, 'kind' | 'capabilities' | 'execute' | 'interrupt'>
  >,
  Assert<
    Same<
      keyof CoreDependencies,
      | 'hostEpoch'
      | 'callerAccess'
      | 'admissionResolver'
      | 'persistence'
      | 'clock'
      | 'ids'
      | 'drivers'
      | 'observability'
    >
  >,
]

/** 一个已有完整 Driver 可借出执行面；不要求 Model/Context/Executor 或全部 Driver。 */
export function consumeMinimalDependencies(
  callerAccess: CallerAccessResolver,
  admissionResolver: AdmissionResolver,
  persistence: HarnessPersistence,
  observability: Observability,
  native: ExecutionDriver<'native-loop'>,
  request: DriverExecutionRequest<'native-loop'>,
  target: DriverExecutionTarget,
): void {
  const clock: CoreClock = { now: () => 1000 }
  const ids: CoreIdFactory = {
    nextThreadId: () => 'thread-test',
    nextTurnId: () => 'turn-test',
    nextItemId: () => 'item-test',
    nextAgentInstanceId: () => 'instance-test',
  }
  const deps: CoreDependencies = {
    hostEpoch: 'host-test',
    callerAccess,
    admissionResolver,
    persistence,
    clock,
    ids,
    drivers: [native],
    observability,
  }
  const readOnlySetup: CoreDependencies = { ...deps, drivers: [] }
  void readOnlySetup
  const driver = deps.drivers[0]
  if (driver?.kind === 'native-loop') {
    const run = driver.execute(request)
    void run.events
    void run.finished
    void driver.interrupt(target)
    // @ts-expect-error Core 借用面不提供关闭整个 Driver 实例的能力。
    void driver.dispose()
  }
  // @ts-expect-error 基础依赖字段不能重绑。
  deps.hostEpoch = 'other-host'
  // @ts-expect-error 静态列表不允许由 Core 消费者追加注册。
  deps.drivers.push(native)
  // @ts-expect-error IdFactory 的函数属性不可改写。
  deps.ids.nextTurnId = () => 'other-turn'
  // @ts-expect-error 观察面不包含关闭后端的入口。
  void deps.observability.shutdown()
  // @ts-expect-error 事件身份分配归 Storage，不由 Core IdFactory 另发一套。
  void deps.ids.nextEventId()
  // @ts-expect-error Host 写入资格不由 hostEpoch 字符串自动授予。
  void deps.persistence.close()
}

/** 错误组合在编译期拒绝；这些样例不声明任何运行时授权已成立。 */
export function rejectInvalidDependencies(
  deps: CoreDependencies,
  controller: ObservabilityController,
  acp: ExecutionDriver<'acp'>,
  nativeRequest: DriverExecutionRequest<'native-loop'>,
): void {
  // @ts-expect-error Clock 必须同步返回毫秒数字。
  const asyncClock: CoreClock = { now: async () => 1000 }
  const asyncIds: CoreIdFactory = {
    ...deps.ids,
    // @ts-expect-error 身份分配器不能返回 Promise。
    nextThreadId: async () => 'thread-test',
  }
  // @ts-expect-error 必需基础端口不能省略，不能在构造时偷偷补默认观察服务。
  const missingObserver: CoreDependencies = {
    hostEpoch: deps.hostEpoch,
    callerAccess: deps.callerAccess,
    admissionResolver: deps.admissionResolver,
    persistence: deps.persistence,
    clock: deps.clock,
    ids: deps.ids,
    drivers: [],
  }
  // @ts-expect-error Host 观察控制器不是 Core 的观察面。
  const wrongObserver: CoreDependencies = { ...deps, observability: controller }
  // @ts-expect-error 不能将 ACP Driver 声明成 native-loop。
  const wrongDriver: CoreDriver<'native-loop'> = acp
  // @ts-expect-error 不能省略方法访问解析器并隐式放行。
  const missingAccess: CoreDependencies = {
    hostEpoch: deps.hostEpoch,
    admissionResolver: deps.admissionResolver,
    persistence: deps.persistence,
    clock: deps.clock,
    ids: deps.ids,
    drivers: [],
    observability: deps.observability,
  }
  // @ts-expect-error 不能省略接纳解析器并隐式选择配置、授权或预算。
  const missingAdmission: CoreDependencies = {
    hostEpoch: deps.hostEpoch,
    callerAccess: deps.callerAccess,
    persistence: deps.persistence,
    clock: deps.clock,
    ids: deps.ids,
    drivers: [],
    observability: deps.observability,
  }
  const borrowedAcp: CoreDriver<'acp'> = acp
  // @ts-expect-error 借用 ACP 执行面也不接受本地 Loop 的请求配置。
  void borrowedAcp.execute(nativeRequest)
  // @ts-expect-error 新鲜对象不能塞入尚未消费的模型服务。
  const prematureModel: CoreDependencies = { ...deps, model: {} }
  // @ts-expect-error 工具 Policy 不能充当 RuntimeFacade 的访问解析器。
  const prematurePolicy: CoreDependencies = { ...deps, policy: {} }
  // @ts-expect-error 不提供任意按字符串查找服务的容器。
  void deps.get('storage')
  void [
    asyncClock,
    asyncIds,
    missingObserver,
    wrongObserver,
    wrongDriver,
    missingAccess,
    missingAdmission,
    prematureModel,
    prematurePolicy,
  ]
}
