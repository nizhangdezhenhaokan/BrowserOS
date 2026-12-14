/** Core 执行面的关闭协调；借用 Controller owner，不接管 Driver、Storage 或观察后端。 */
import type { RuntimeReadOptions } from '@browseros/harness-core-api/runtime-facade'
import { TurnStartParamsSchema } from '@browseros/harness-protocol/app/turn'
import { JsonValueSchema } from '@browseros/harness-protocol/rpc/schema'
import type { CoreDependencies } from './core-dependencies'
import { readDependencyMember as member } from './dependency-member'
import type {
  TurnControllerDependencies,
  TurnControllerOwner,
  TurnControllerWaitReport,
} from './runtime/turn-controller'
import { requireSynchronousCompletion } from './synchronous-completion'

/** open 只表示本 owner 尚未请求停止，不是恢复完成或外部服务已就绪。 */
export type CoreOwnerPhase = 'open' | 'stopping' | 'stopped'

/** 只消费现有停止/等待面；没有实例 disposer 列表或通用服务容器。 */
export type CoreOwnerDependencies = Pick<
  CoreDependencies,
  'hostEpoch' | 'clock'
> & {
  readonly turns: Pick<TurnControllerOwner, 'hostEpoch' | 'stop' | 'wait'>
  /** 复用本轮已有期限调度契约；抛错前须回收尚未移交的准备资源。 */
  readonly scheduleDeadline: TurnControllerDependencies['scheduleDeadline']
  /** 同时观察者和待重试计时器释放各占一个名额，不静默建立无界等待。 */
  readonly maxShutdownWaiters: number
}

/** 由可信 Host 提供独立收尾信号；不能沿用已经取消的 Turn 或连接信号。 */
export interface CoreShutdownOptions {
  readonly signal: AbortSignal
  readonly deadlineAt: number
}

/** 有限原因不包含原始异常、signal.reason、用户输入或后端凭据。 */
export type CoreShutdownReason =
  | 'deadline'
  | 'cancelled'
  | 'unsettled'
  | 'capacity'
  | 'stop-failed'
  | 'wait-failed'
  | 'invalid-report'
  | 'clock-failed'
  | 'timer-failed'
  | 'cleanup-failed'

/** report 是最近一次已收齐的 Controller 报告，null/等待中不能当作零活动。 */
export interface CoreOwnerSnapshot {
  readonly hostEpoch: CoreDependencies['hostEpoch']
  readonly phase: CoreOwnerPhase
  readonly stopFailed: boolean
  readonly waitPending: boolean
  readonly waitFailure: 'wait-failed' | 'invalid-report' | null
  readonly observers: number
  readonly cleanupPending: number
  /** 计时器违反移交契约且没有可释放句柄时，不能伪造资源已关闭。 */
  readonly cleanupUnknown: boolean
  readonly report: TurnControllerWaitReport | null
}

/** stopped 只确认本执行面和本协调器自有句柄，不确认整个 Host 已关闭。 */
export type CoreShutdownResult =
  | {
      readonly status: 'stopped'
      readonly snapshot: CoreOwnerSnapshot & { readonly phase: 'stopped' }
    }
  | {
      readonly status: 'incomplete'
      readonly reason: CoreShutdownReason
      readonly snapshot: CoreOwnerSnapshot
    }

/** 只交给 boot/Host；App Server 仍只取得独立 facade。 */
export interface CoreOwner {
  /** 同步请求一次停止；失败保留并重复抛出原 cause，不能据此关闭借用服务。 */
  readonly stop: () => void
  readonly inspect: () => CoreOwnerSnapshot
  /** 并发调用共享原等待，但各自期限/取消独立；未决和超时都不抛弃 Controller。 */
  readonly shutdown: (
    options: CoreShutdownOptions,
  ) => Promise<CoreShutdownResult>
}

/** 只记录一个有界观察；结束后不在共享等待 Promise 上留下独立 then 闭包。 */
interface Waiter {
  readonly options: CoreShutdownOptions
  readonly resolve: (result: CoreShutdownResult) => void
  active: boolean
  cancelTimer: (() => void) | null
  removeAbort: (() => void) | null
}

/** 只验证普通数据字段，不执行 getter；JSON 图另由既有 Schema 严格检查。 */
function fields(
  input: unknown,
  expected: readonly string[],
): Record<string, unknown> {
  if (
    input === null ||
    typeof input !== 'object' ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(input))
  )
    throw new Error('Core owner 要求普通数据对象')
  const names = Reflect.ownKeys(input)
  if (
    names.length !== expected.length ||
    !expected.every((name) => names.includes(name))
  )
    throw new Error('Core owner 数据字段不匹配')
  const result: Record<string, unknown> = Object.create(null)
  for (const name of expected) {
    const field = Object.getOwnPropertyDescriptor(input, name)
    if (!field?.enumerable || !Object.hasOwn(field, 'value'))
      throw new Error('Core owner 数据不能使用访问器或隐藏属性')
    result[name] = field.value
  }
  return result
}

/** 身份和安全整数不作隐式转换，墙钟不能代替事实水位。 */
function identity(input: unknown): string {
  if (typeof input !== 'string' || !input)
    throw new Error('Core owner 身份必须为非空字符串')
  return input
}
function integer(input: unknown, minimum = 0): number {
  if (
    typeof input !== 'number' ||
    !Number.isSafeInteger(input) ||
    input < minimum
  )
    throw new Error('Core owner 时间或容量必须为安全整数')
  return input
}

/** 只冻结自有数据，原对象、signal、Promise 和 cause 不进入此函数。 */
function freeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const item of Object.values(value)) freeze(item)
    Object.freeze(value)
  }
  return value
}

/** 报告标签必须属于本 Host；标签核对本身不授予任何持久写权限。 */
function target(input: unknown, hostEpoch: string) {
  const value = fields(input, ['hostEpoch', 'principal', 'execution'])
  if (value.hostEpoch !== hostEpoch)
    throw new Error('Core owner 报告属于其他 Host')
  const principal = fields(value.principal, ['profileId', 'subjectId'])
  identity(principal.profileId)
  identity(principal.subjectId)
  const execution = fields(value.execution, [
    'threadId',
    'turnId',
    'agentInstanceId',
  ])
  identity(execution.threadId)
  identity(execution.turnId)
  identity(execution.agentInstanceId)
  return execution
}

/** 直接消费既有 Controller 报告；非法报告不能被裁剪成空数组或假排空。 */
function captureReport(
  input: TurnControllerWaitReport,
  hostEpoch: string,
): TurnControllerWaitReport {
  JsonValueSchema.parse(input)
  const captured = structuredClone(input)
  const value = fields(captured, [
    'accepting',
    'preparing',
    'executions',
    'admissions',
  ])
  if (typeof value.accepting !== 'boolean')
    throw new Error('Controller 接纳状态必须明确')
  integer(value.preparing)
  if (!Array.isArray(value.executions) || !Array.isArray(value.admissions))
    throw new Error('Controller 未决记录必须为数组')
  for (const entry of value.executions) {
    const record = fields(entry, [
      'target',
      'dispatched',
      'commitPending',
      'exitPending',
      'controlPending',
      'settlementBlocked',
      'indeterminateInvocationIds',
    ])
    target(record.target, hostEpoch)
    for (const name of [
      'dispatched',
      'commitPending',
      'exitPending',
      'controlPending',
      'settlementBlocked',
    ]) {
      if (typeof record[name] !== 'boolean')
        throw new Error('Controller 执行观察必须明确')
    }
    if (!Array.isArray(record.indeterminateInvocationIds))
      throw new Error('未知调用引用必须为数组')
    record.indeterminateInvocationIds.forEach(identity)
  }
  for (const entry of value.admissions) {
    const toolTask =
      entry !== null &&
      typeof entry === 'object' &&
      Object.hasOwn(entry, 'toolTaskFingerprint')
    const browser =
      entry !== null &&
      typeof entry === 'object' &&
      Object.hasOwn(entry, 'browserGrantFingerprint')
    const record = fields(entry, [
      'hostEpoch',
      'principal',
      'request',
      'proposedExecution',
      ...(toolTask ? ['toolTaskFingerprint'] : []),
      ...(browser ? ['browserGrantFingerprint'] : []),
    ])
    // 私有摘要参与未决接纳核对，保持与 Controller 报告形状一致。
    if (
      toolTask &&
      (typeof record.toolTaskFingerprint !== 'string' ||
        !/^[a-f0-9]{64}$/.test(record.toolTaskFingerprint))
    )
      throw new Error('工具任务接纳摘要无效')
    if (
      browser &&
      (toolTask ||
        typeof record.browserGrantFingerprint !== 'string' ||
        !/^[a-f0-9]{64}$/.test(record.browserGrantFingerprint))
    )
      throw new Error('Browser Tab 接纳摘要无效')
    const execution = target(
      {
        hostEpoch: record.hostEpoch,
        principal: record.principal,
        execution: record.proposedExecution,
      },
      hostEpoch,
    )
    if (
      TurnStartParamsSchema.parse(record.request).threadId !==
      execution.threadId
    )
      throw new Error('接纳定位的 Thread 不一致')
  }
  return freeze(captured)
}

/** 原生信号单独捕获；即使已到期/已取消，合法 shutdown 仍会先请求停止。 */
function options(input: CoreShutdownOptions): CoreShutdownOptions {
  const value = fields(input, ['signal', 'deadlineAt'])
  if (!(value.signal instanceof AbortSignal))
    throw new Error('Core shutdown 必须使用原生 signal')
  aborted(value.signal)
  return Object.freeze({
    signal: value.signal,
    deadlineAt: integer(value.deadlineAt),
  })
}

/** 使用原生品牌读取信号，避免原生句柄上的同名 getter 改变观察语义。 */
function aborted(signal: AbortSignal): boolean {
  const getter = Object.getOwnPropertyDescriptor(
    AbortSignal.prototype,
    'aborted',
  )?.get
  if (!getter) throw new Error('缺少原生 AbortSignal 读取入口')
  return Reflect.apply(getter, signal, [])
}

/** 报告的三组未决全部为空且接纳已关闭，才有本执行面的排空证据。 */
function drained(report: TurnControllerWaitReport | null) {
  return (
    report !== null &&
    !report.accepting &&
    report.preparing === 0 &&
    report.executions.length === 0 &&
    report.admissions.length === 0
  )
}

/** 只绑定已有 Controller；构造不启动恢复、开服务或取得后端关闭权。 */
export function createCoreOwner(
  dependencies: CoreOwnerDependencies,
): CoreOwner {
  const hostEpoch = identity(member(dependencies, 'hostEpoch'))
  const maxWaiters = integer(member(dependencies, 'maxShutdownWaiters'), 1)
  const turns = member(dependencies, 'turns')
  const clock = member(dependencies, 'clock')
  if (
    !turns ||
    typeof turns !== 'object' ||
    !clock ||
    typeof clock !== 'object'
  )
    throw new Error('Core owner 必须提供 Controller 和 Clock')
  if (member(turns, 'hostEpoch') !== hostEpoch)
    throw new Error('Core owner 与 Controller 必须属于同一 Host')
  const stop = member(turns, 'stop'),
    wait = member(turns, 'wait'),
    now = member(clock, 'now'),
    schedule = member(dependencies, 'scheduleDeadline')
  if ([stop, wait, now, schedule].some((value) => typeof value !== 'function'))
    throw new Error('Core owner 接线必须可调用')
  // 捕获成员后只通过原实例调用，不依赖后续可变属性或关闭整个资源图。
  const readTime = () => integer(Reflect.apply(now as () => number, clock, []))
  let phase: CoreOwnerPhase = 'open'
  let stopFailed = false
  let stopCause: unknown
  let waitPending = false
  let pendingWait: Promise<void> | null = null
  let waitFailure: CoreOwnerSnapshot['waitFailure'] = null
  let report: TurnControllerWaitReport | null = null
  let cleanupUnknown = false
  const waiters = new Set<Waiter>()
  const retained = new Set<() => void>()
  const unconfirmedReturns: unknown[] = []

  /** void 回调意外返回异步工作时持续观察但不冒充同步退出，也不再次调用原回调。 */
  function requireSynchronous(value: unknown) {
    // 与每轮计时器使用同一规则，仍由各自 owner 保存未确认事实。
    requireSynchronousCompletion(value, (returned) => {
      cleanupUnknown = true
      unconfirmedReturns.push(returned)
    })
  }

  /** 快照只发布已观察到的事实；尚未返回的等待不按空活动处理。 */
  function inspect(): CoreOwnerSnapshot {
    return Object.freeze({
      hostEpoch,
      phase,
      stopFailed,
      waitPending,
      waitFailure,
      observers: waiters.size,
      cleanupPending: retained.size,
      cleanupUnknown,
      report,
    })
  }
  /** 停止、排空和本协调器资源释放三者全部确认，才提升为 stopped。 */
  function updatePhase() {
    if (
      phase === 'stopping' &&
      !stopFailed &&
      !waitPending &&
      waitFailure === null &&
      waiters.size === 0 &&
      retained.size === 0 &&
      !cleanupUnknown &&
      drained(report)
    )
      phase = 'stopped'
  }
  /** 本次观察原因与全局已观察阶段分开，晚到完成不覆盖原超时结果。 */
  function result(reason: CoreShutdownReason | null): CoreShutdownResult {
    const snapshot = inspect()
    return phase === 'stopped' && reason === null
      ? Object.freeze({
          status: 'stopped',
          snapshot: Object.freeze({ ...snapshot, phase: 'stopped' as const }),
        })
      : Object.freeze({
          status: 'incomplete',
          reason: reason ?? 'unsettled',
          snapshot,
        })
  }

  /** 幂等停止不重试未知效果；异常供可信调用方隔离，后续仍保留失败事实。 */
  function requestStop() {
    if (phase !== 'open') {
      if (stopFailed) throw stopCause
      return
    }
    phase = 'stopping'
    try {
      requireSynchronous(Reflect.apply(stop as () => void, turns, []))
    } catch (cause) {
      stopFailed = true
      stopCause = cause
      throw cause
    }
  }

  /** 每个已取得句柄只尝试释放一次；失败交后续显式 shutdown 再核对。 */
  function releaseTimer(waiter: Waiter): CoreShutdownReason | null {
    const cancel = waiter.cancelTimer
    waiter.cancelTimer = null
    return cancel ? release(cancel) : null
  }
  /** 返回过异步工作的释放函数不再重调；原返回句柄由本 owner 持有并观察。 */
  function release(cancel: () => void): CoreShutdownReason | null {
    let returned = false
    try {
      const value = cancel()
      returned = true
      requireSynchronous(value)
      retained.delete(cancel)
      return null
    } catch {
      if (returned) retained.delete(cancel)
      else retained.add(cancel)
      return 'cleanup-failed'
    }
  }
  /** 逆序释放本次实际取得的计时器和监听，失败句柄留在 owner。 */
  function detach(waiter: Waiter) {
    waiter.active = false
    waiters.delete(waiter)
    const issue = releaseTimer(waiter)
    waiter.removeAbort?.()
    waiter.removeAbort = null
    return issue
  }
  /** 独立结束一个观察，既不取消共享等待，也不影响其他观察者。 */
  function finish(waiter: Waiter, reason: CoreShutdownReason) {
    if (!waiter.active) return
    const issue = detach(waiter)
    updatePhase()
    waiter.resolve(result(issue ?? reason))
  }

  /** 时间/取消只约束当前观察，不向原 Controller 等待或 Turn 传播。 */
  function boundary(waiter: Waiter): CoreShutdownReason | null {
    if (aborted(waiter.options.signal)) return 'cancelled'
    try {
      return readTime() >= waiter.options.deadlineAt ? 'deadline' : null
    } catch {
      return 'clock-failed'
    }
  }

  /** 一次集中交付，先释放本批全部观察句柄，再据完整快照判断是否 stopped。 */
  function notify(issue: CoreOwnerSnapshot['waitFailure']) {
    const completed = [...waiters].map((waiter) => ({
      waiter,
      reason:
        boundary(waiter) ??
        issue ??
        ((drained(report) ? null : 'unsettled') as CoreShutdownReason | null),
    }))
    for (const item of completed)
      item.reason = detach(item.waiter) ?? item.reason
    updatePhase()
    for (const item of completed)
      item.waiter.resolve(
        result(
          item.reason ??
            (retained.size || cleanupUnknown ? 'cleanup-failed' : null),
        ),
      )
  }

  /** 始终只保留一个原始等待；超时观察者被删除，不在挂起 Promise 上积累 then。 */
  function observeController() {
    if (pendingWait || waitPending || phase === 'stopped') return
    waitPending = true
    waitFailure = null
    const task = Promise.resolve().then(async () => {
      try {
        const pending = Reflect.apply(
          wait as (
            options?: RuntimeReadOptions,
          ) => Promise<TurnControllerWaitReport>,
          turns,
          [],
        )
        const received = await new Promise<TurnControllerWaitReport>(
          (resolve, reject) => {
            Promise.prototype.then.call(pending, resolve, reject)
          },
        )
        try {
          report = captureReport(received, hostEpoch)
        } catch {
          waitFailure = 'invalid-report'
        }
      } catch {
        waitFailure = 'wait-failed'
      }
      waitPending = false
      pendingWait = null
      notify(waitFailure)
    })
    pendingWait = task
    // 任务处理路径本身也被观察；不让异常报告处理变成未处理拒绝或假成功。
    void task.catch(() => {
      waitPending = false
      pendingWait = null
      waitFailure = 'invalid-report'
      notify(waitFailure)
    })
  }

  /** 提前通知或时钟倒退时先释放旧句柄再重排；回调不访问已结束观察。 */
  function arm(waiter: Waiter) {
    const ended = boundary(waiter)
    if (ended) {
      finish(waiter, ended)
      return
    }
    let registering = true,
      synchronous = false
    try {
      const cancel = Reflect.apply(
        schedule as TurnControllerDependencies['scheduleDeadline'],
        dependencies,
        [
          waiter.options.deadlineAt,
          () => {
            if (registering) {
              synchronous = true
              return
            }
            if (!waiter.active) return
            const issue = releaseTimer(waiter)
            if (issue) finish(waiter, issue)
            else arm(waiter)
          },
        ],
      )
      if (typeof cancel !== 'function') {
        cleanupUnknown = true
        throw new Error('期限调度缺少释放句柄')
      }
      waiter.cancelTimer = cancel
      registering = false
      if (synchronous) finish(waiter, 'timer-failed')
    } catch {
      registering = false
      finish(waiter, 'timer-failed')
    }
  }

  /** 显式新一轮关闭只重试本协调器已取得的释放句柄，不重试执行或数据库回调。 */
  function retryCleanup() {
    for (const cancel of [...retained]) release(cancel)
    updatePhase()
  }

  return Object.freeze({
    stop: requestStop,
    inspect,
    shutdown: async (
      input: CoreShutdownOptions,
    ): Promise<CoreShutdownResult> => {
      const captured = options(input)
      try {
        requestStop()
      } catch {
        return result('stop-failed')
      }
      retryCleanup()
      if (phase === 'stopped') return result(null)
      if (retained.size || cleanupUnknown) return result('cleanup-failed')
      observeController()
      if (waiters.size + retained.size >= maxWaiters) return result('capacity')
      return new Promise<CoreShutdownResult>((resolve) => {
        const waiter: Waiter = {
          options: captured,
          resolve,
          active: true,
          cancelTimer: null,
          removeAbort: null,
        }
        waiters.add(waiter)
        const abort = () => finish(waiter, 'cancelled')
        EventTarget.prototype.addEventListener.call(
          captured.signal,
          'abort',
          abort,
          { once: true },
        )
        waiter.removeAbort = () => {
          EventTarget.prototype.removeEventListener.call(
            captured.signal,
            'abort',
            abort,
          )
        }
        arm(waiter)
      })
    },
  })
}
