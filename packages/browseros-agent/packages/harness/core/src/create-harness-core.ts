/** 可信启动检查后开放命令、查询和持久事件读取。 */
import {
  type AdmissionPlanResolver,
  createAdmissionResolver,
} from './access/admission-resolver'
import type { CallerAccessResolver } from './access/caller-access'
import type { CoreDependencies } from './core-dependencies'
import {
  type CoreOwner,
  type CoreOwnerDependencies,
  createCoreOwner,
} from './core-owner'
import { readDependencyMember } from './dependency-member'
import {
  createDriverRegistry,
  type DriverRegistry,
} from './drivers/driver-registry'
import { createThreadEvents } from './events/thread-events'
import {
  createHistoryService,
  type HistoryServiceDependencies,
} from './history/history-service'
import { createCommitReconciliation } from './persistence/commit-reconciliation'
import {
  createLocalDelegation,
  type LocalDelegation,
  rejectLocalDelegation,
} from './runtime/local-delegation'
import {
  type CoreRuntimeFacade,
  createRuntimeFacade,
  type RuntimeFacadeHandle,
} from './runtime/runtime-facade'
import {
  createThreadService,
  type ThreadServiceDependencies,
} from './runtime/thread-service'
import { createTurnAdmission } from './runtime/turn-admission'
import {
  createTurnController,
  type TurnController,
  type TurnControllerDependencies,
  type TurnControllerOwner,
} from './runtime/turn-controller'
import {
  createScopeRegistry,
  type ScopeRegistry,
} from './scopes/scope-registry'

/** 由 Core 持有的独立启动 signal，不来自连接、查询或任一已接纳 Turn。 */
export interface HarnessCoreStartupContext {
  readonly hostEpoch: CoreDependencies['hostEpoch']
  readonly signal: AbortSignal
}

/**
 * boot 必需的可信接线：确认 Storage/Host 资格和恢复，原生 Promise 完成前收尾本次准备。
 * 不返回长寿资源，不等待本 Core 的 start/shutdown；后者会形成自我排空环。
 */
export type HarnessCoreStartupCheck = (
  context: HarnessCoreStartupContext,
) => Promise<void>

/** 当前实际消费的窄构造参数；八项基础类型保持原形，直接构造可省略观察面。 */
export type HarnessCoreDependencies = Pick<
  CoreDependencies,
  'hostEpoch' | 'callerAccess' | 'persistence' | 'clock' | 'ids' | 'drivers'
> &
  Pick<ThreadServiceDependencies, 'resolveBinding'> &
  Pick<
    TurnControllerDependencies,
    | 'resolveOwnerScope'
    | 'scopeRegistry'
    | 'hooks'
    | 'observability'
    | 'authorizeDispatch'
    | 'verifySettlement'
    | 'verifyWait'
    | 'scheduleDeadline'
    | 'limits'
  > & {
    /** 内部统一用同一 CallerAccess 构造 AdmissionResolver，不接受另一实例混接。 */
    readonly resolveAdmissionPlan: AdmissionPlanResolver
    readonly checkStartup: HarnessCoreStartupCheck
    /** 公共历史查询的页大小与上限。 */
    readonly historyLimits: HistoryServiceDependencies['limits']
    readonly maxFacadeCalls: number
    readonly maxShutdownWaiters: CoreOwnerDependencies['maxShutdownWaiters']
  }

/** 直接复用运行门面，审批由 Boot 提供。 */
export type HarnessCoreFacade = CoreRuntimeFacade

/** 未确认的 Thread 创建只有定位信息；核对时仍须重新解析当前可信访问范围。 */
export interface HarnessCoreOwner extends CoreOwner {
  readonly agentJobs: TurnControllerOwner['agentJobs']
  readonly toolTasks: TurnControllerOwner['toolTasks']
  readonly startChatTurn: TurnControllerOwner['startChatTurn']
  readonly startExpertTurn: TurnControllerOwner['startExpertTurn']
  readonly startBrowserTurn: TurnControllerOwner['startBrowserTurn']
  /** 工具和 Host 的内部委派命令，普通 RuntimeFacade 不暴露。 */
  readonly admitLocalDelegation: TurnControllerOwner['admitLocalDelegation']
  readonly collectLocalDelegation: TurnControllerOwner['collectLocalDelegation']
  readonly reconcileLocalDelegation: LocalDelegation['reconcile']
  readonly pendingThreadCreations: () => readonly string[]
  /** 可信检查违反 Promise<void> 移交约定时，无法证明启动工作/意外资源已收尾。 */
  readonly startupUnconfirmed: () => boolean
}

/** 只将 facade 注入调用层；启动与关闭能力由 boot/Host 保留。 */
export interface HarnessCore {
  /** Host 公告使用注册时捕获的描述，不取得 Driver 执行句柄。 */
  readonly driverDescriptors: DriverRegistry['descriptors']
  readonly facade: HarnessCoreFacade
  readonly owner: HarnessCoreOwner
  /** 启动检查至多一次；失败、停止后的实例不能再次开启。 */
  readonly start: () => Promise<void>
}

/** 根接线只读数据属性；不 JSON 遍历服务资源图，不接受未知构造选项或 getter。 */
function capture(input: HarnessCoreDependencies) {
  if (
    input === null ||
    typeof input !== 'object' ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(input))
  )
    throw new Error('Core 构造参数必须为普通数据对象')
  const required = [
    'hostEpoch',
    'callerAccess',
    'persistence',
    'clock',
    'ids',
    'drivers',
    'resolveBinding',
    'resolveAdmissionPlan',
    'checkStartup',
    'resolveOwnerScope',
    'authorizeDispatch',
    'verifySettlement',
    'scheduleDeadline',
    'limits',
    'maxFacadeCalls',
    'historyLimits',
    'maxShutdownWaiters',
  ] as const
  const names = Reflect.ownKeys(input)
  if (
    !required.every((name) => names.includes(name)) ||
    names.some(
      (name) =>
        typeof name !== 'string' ||
        (!required.includes(name as (typeof required)[number]) &&
          name !== 'verifyWait' &&
          name !== 'scopeRegistry' &&
          name !== 'observability' &&
          name !== 'hooks'),
    )
  )
    throw new Error('Core 构造参数字段不匹配')
  const result: Record<string, unknown> = Object.create(null)
  for (const name of names) {
    const descriptor = Object.getOwnPropertyDescriptor(input, name)
    if (
      typeof name !== 'string' ||
      !descriptor?.enumerable ||
      !Object.hasOwn(descriptor, 'value')
    )
      throw new Error('Core 构造参数不能使用访问器或隐藏属性')
    result[name] = descriptor.value
  }
  return Object.freeze(result)
}

/** 非空 Host 与显式容量不进行类型转换或默认放行。 */
function identity(value: unknown): string {
  if (typeof value !== 'string' || !value)
    throw new Error('Core Host 必须为非空字符串')
  return value
}
function capacity(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)
    throw new Error('Core 容量必须为正安全整数')
  return value
}

/** 只恢复已声明窄端口签名；绑定原实例，额外 disposer 和内部资源不读取。 */
function bind<T>(value: unknown, receiver: unknown): T {
  if (typeof value !== 'function') throw new Error('Core 依赖成员必须可调用')
  return Function.prototype.bind.call(value, receiver) as T
}
function object(value: unknown): object {
  if (value === null || typeof value !== 'object')
    throw new Error('Core 必须显式提供服务对象')
  return value
}
function method<T>(source: object, name: string): T {
  return bind<T>(readDependencyMember(source, name), source)
}

/** 同步装配不取得借用后端；失败只关闭本次已建立的本地控制和启动信号。 */
export function createHarnessCore(input: HarnessCoreDependencies): HarnessCore {
  const values = capture(input)
  const hostEpoch = identity(values.hostEpoch)
  const maxCalls = capacity(values.maxFacadeCalls)
  const maxShutdownWaiters = capacity(values.maxShutdownWaiters)
  const accessSource = object(values.callerAccess)
  if (readDependencyMember(accessSource, 'hostEpoch') !== hostEpoch)
    throw new Error('Core 与 CallerAccess 必须绑定同一 Host')
  const callerAccess: CallerAccessResolver = Object.freeze({
    hostEpoch,
    resolve: method<CallerAccessResolver['resolve']>(accessSource, 'resolve'),
  })
  const persistenceSource = object(values.persistence)
  const persistence: CoreDependencies['persistence'] = Object.freeze({
    read: method<CoreDependencies['persistence']['read']>(
      persistenceSource,
      'read',
    ),
    ...('watchThreadCommits' in persistenceSource && {
      watchThreadCommits: method<
        NonNullable<CoreDependencies['persistence']['watchThreadCommits']>
      >(persistenceSource, 'watchThreadCommits'),
    }),
    write: method<CoreDependencies['persistence']['write']>(
      persistenceSource,
      'write',
    ),
  })
  const clock = Object.freeze({
    now: method<CoreDependencies['clock']['now']>(object(values.clock), 'now'),
  })
  const idsSource = object(values.ids)
  const ids: CoreDependencies['ids'] = Object.freeze({
    nextThreadId: method<CoreDependencies['ids']['nextThreadId']>(
      idsSource,
      'nextThreadId',
    ),
    nextTurnId: method<CoreDependencies['ids']['nextTurnId']>(
      idsSource,
      'nextTurnId',
    ),
    nextItemId: method<CoreDependencies['ids']['nextItemId']>(
      idsSource,
      'nextItemId',
    ),
    nextAgentInstanceId: method<CoreDependencies['ids']['nextAgentInstanceId']>(
      idsSource,
      'nextAgentInstanceId',
    ),
  })
  const resolveBinding = bind<ThreadServiceDependencies['resolveBinding']>(
    values.resolveBinding,
    input,
  )
  const resolvePlan = bind<AdmissionPlanResolver>(
    values.resolveAdmissionPlan,
    input,
  )
  const checkStartup = bind<HarnessCoreStartupCheck>(values.checkStartup, input)
  const resolveOwnerScope = bind<
    TurnControllerDependencies['resolveOwnerScope']
  >(values.resolveOwnerScope, input)
  const authorizeDispatch = bind<
    TurnControllerDependencies['authorizeDispatch']
  >(values.authorizeDispatch, input)
  const verifySettlement = bind<TurnControllerDependencies['verifySettlement']>(
    values.verifySettlement,
    input,
  )
  const scheduleDeadline = bind<TurnControllerDependencies['scheduleDeadline']>(
    values.scheduleDeadline,
    input,
  )
  const verifyWait = Object.hasOwn(values, 'verifyWait')
    ? bind<NonNullable<TurnControllerDependencies['verifyWait']>>(
        values.verifyWait,
        input,
      )
    : undefined
  const startup = new AbortController()
  let gate: 'created' | 'starting' | 'running' | 'closed' = 'created'
  let startTask: Promise<void> | null = null
  // 启动检查至多一次，异常返回至多保留一个；不擅自关闭未知资源或重调原检查。
  const startupReturns: unknown[] = []
  let runtime: RuntimeFacadeHandle | null = null
  let controller: TurnController | null = null
  try {
    const registry = createDriverRegistry(
      values.drivers as CoreDependencies['drivers'],
    )
    // 只向运行服务移交观察面，关闭和统计留在 Host。
    const observability = values.observability as
      | CoreDependencies['observability']
      | undefined
    const common = { hostEpoch, callerAccess, persistence, clock }
    const admissionResolver = createAdmissionResolver(
      callerAccess,
      clock.now,
      resolvePlan,
    )
    const threads = createThreadService({
      ...common,
      ids,
      driverRegistry: registry,
      resolveBinding,
    })
    const admission = createTurnAdmission({
      ...common,
      ...(observability ? { observability } : {}),
      ids,
      driverRegistry: registry,
      admissionResolver,
    })
    const reconciliation = createCommitReconciliation({
      hostEpoch,
      persistence,
    })
    const localDelegation = createLocalDelegation({
      ...common,
      ids,
      driverRegistry: registry,
      admissionResolver,
      resolveBinding,
      ...(observability ? { observability } : {}),
    })
    const turns = createTurnController({
      ...common,
      ...(observability ? { observability } : {}),
      admission,
      reconciliation,
      localDelegation,
      driverRegistry: registry,
      resolveOwnerScope,
      scopeRegistry: Object.hasOwn(values, 'scopeRegistry')
        ? (object(values.scopeRegistry) as Pick<ScopeRegistry, 'register'>)
        : createScopeRegistry(hostEpoch),
      authorizeDispatch,
      verifySettlement,
      scheduleDeadline,
      limits: values.limits as TurnControllerDependencies['limits'],
      ...(verifyWait ? { verifyWait } : {}),
      ...(values.hooks
        ? {
            hooks: values.hooks as NonNullable<
              TurnControllerDependencies['hooks']
            >,
          }
        : {}),
    })
    controller = turns

    const history = createHistoryService({
      hostEpoch,
      callerAccess,
      persistence,
      limits: values.historyLimits as HistoryServiceDependencies['limits'],
    })
    const events = createThreadEvents(common, startup.signal)
    const runtimeHandle = createRuntimeFacade({
      threads,
      turns: turns.facade,
      history,
      events: events.facade,
      maxCalls,
      onUnconfirmedThread: () => owner.stop(),
    })
    runtime = runtimeHandle

    const owner = createCoreOwner({
      hostEpoch,
      clock,
      scheduleDeadline,
      maxShutdownWaiters,
      turns: {
        hostEpoch: turns.owner.hostEpoch,
        stop: () => {
          gate = 'closed'
          runtimeHandle.owner.stop()
          try {
            startup.abort()
          } finally {
            turns.owner.stop()
          }
        },
        wait: async () => {
          // 不以 Promise.race 丢弃启动检查；失败只关闭入口，收尾仍等原检查实际退出。
          if (startTask) await startTask.catch(() => {})
          await runtimeHandle.owner.wait()
          await events.wait()
          const report = await turns.owner.wait()
          if (startupReturns.length) throw new Error('启动检查收尾尚未确认')
          // ThreadService 没有负面提交证明；保留定位并拒绝“已关闭”，不借用 Turn 未决表。
          if (runtimeHandle.owner.pendingThreadCreations().length)
            throw new Error('Thread 创建仍需核对原提交')
          return report
        },
      },
    })

    const facade = runtimeHandle.facade

    /** 可信启动检查只执行一次；停止或晚到检查结果不能重开已关闭的实例。 */
    function start(): Promise<void> {
      if (startTask) return startTask
      if (gate !== 'created') {
        startTask = Promise.reject(new Error('已停止的 Core 不能启动'))
      } else {
        gate = 'starting'
        startTask = Promise.resolve().then(async () => {
          try {
            startup.signal.throwIfAborted()
            const pending = checkStartup(
              Object.freeze({ hostEpoch, signal: startup.signal }),
            )
            const returned = await new Promise<unknown>((resolve, reject) => {
              try {
                Promise.prototype.then.call(pending, resolve, reject)
              } catch (cause) {
                startupReturns.push(pending)
                reject(cause)
              }
            })
            if (returned !== undefined) {
              startupReturns.push(returned)
              throw new Error('启动检查必须明确完成，不返回资源或替代状态')
            }
            startup.signal.throwIfAborted()
            if (gate !== 'starting') throw new Error('Core 启动期间已经停止')
            runtimeHandle.owner.open()
            gate = 'running'
          } catch (cause) {
            try {
              owner.stop()
            } catch (cleanup) {
              throw new AggregateError(
                [cause, cleanup],
                'Core 启动与本地收尾均未成功',
              )
            }
            throw cause
          }
        })
      }
      // 句柄始终保留，即使调用方不再等待也观察其失败；不自动重试检查或恢复副作用。
      void startTask.catch(() => {})
      return startTask
    }
    const lifecycle = Object.freeze<HarnessCoreOwner>({
      ...owner,
      startChatTurn: (principal, params, isCurrent) =>
        gate === 'running'
          ? turns.owner.startChatTurn(principal, params, isCurrent)
          : Promise.resolve({
              ok: false,
              error: {
                message: 'Core 文本对话入口尚未开放',
                data: { code: 'HOST_UNAVAILABLE', retryable: true },
              },
            }),
      startExpertTurn: (principal, params, isCurrent) =>
        gate === 'running'
          ? turns.owner.startExpertTurn(principal, params, isCurrent)
          : Promise.resolve({
              ok: false,
              error: {
                message: 'Core 专家任务入口尚未开放',
                data: { code: 'HOST_UNAVAILABLE', retryable: true },
              },
            }),
      startBrowserTurn: (principal, params, selection) =>
        gate === 'running'
          ? turns.owner.startBrowserTurn(principal, params, selection)
          : Promise.resolve({
              ok: false,
              error: {
                message: 'Core Browser Turn 入口尚未开放',
                data: { code: 'HOST_UNAVAILABLE', retryable: true },
              },
            }),
      toolTasks: Object.freeze<HarnessCoreOwner['toolTasks']>({
        interruptWorkflow: turns.owner.toolTasks.interruptWorkflow,
        start: (task, workflow) =>
          gate === 'running'
            ? turns.owner.toolTasks.start(task, workflow)
            : Promise.resolve({
                ok: false,
                error: {
                  message: 'Core 工具任务入口尚未开放',
                  data: { code: 'HOST_UNAVAILABLE', retryable: true },
                },
              }),
      }),
      agentJobs: {
        reconcileAdmissions: turns.owner.agentJobs.reconcileAdmissions,
        start: (input) =>
          gate === 'running'
            ? turns.owner.agentJobs.start(input)
            : Promise.resolve({
                ok: false,
                error: {
                  message: 'Core Job 入口尚未开放',
                  data: { code: 'HOST_UNAVAILABLE', retryable: true },
                },
              }),
        interrupt: turns.owner.agentJobs.interrupt,
      },
      admitLocalDelegation: (intent, task) =>
        gate === 'running'
          ? turns.owner.admitLocalDelegation(intent, task)
          : Promise.resolve(
              rejectLocalDelegation(
                'HOST_UNAVAILABLE',
                'Core 委派入口尚未开放',
              ),
            ),
      reconcileLocalDelegation: (caller, request, options) =>
        gate === 'running'
          ? localDelegation.reconcile(caller, request, options)
          : Promise.resolve(
              rejectLocalDelegation(
                'HOST_UNAVAILABLE',
                'Core 委派核对入口尚未开放',
              ),
            ),
      // 已进入工具体的结算由原 Controller 持有，Host stop 也要排空。
      collectLocalDelegation: turns.owner.collectLocalDelegation,
      pendingThreadCreations: runtimeHandle.owner.pendingThreadCreations,
      startupUnconfirmed: () => startupReturns.length > 0,
    })
    return Object.freeze({
      facade,
      owner: lifecycle,
      start,
      driverDescriptors: registry.descriptors,
    })
  } catch (cause) {
    gate = 'closed'
    runtime?.owner.stop()
    try {
      controller?.owner.stop()
    } catch (cleanup) {
      throw new AggregateError([cause, cleanup], 'Core 构造和本地回收均失败')
    } finally {
      startup.abort()
    }
    throw cause
  }
}
