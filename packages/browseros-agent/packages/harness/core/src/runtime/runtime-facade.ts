/** 首期七方法门面；复用工厂原有门禁、在途排空与未知创建保留。 */
import type {
  RuntimeFacade,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { readDependencyMember } from '../dependency-member'

/** 只组合已有能力，未实现的恢复资源、审批、事件页/原子流不进入方法面。 */
export type CoreRuntimeFacade = Pick<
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

/** 显式窄服务与同步停止通知；不取得 Storage、Driver 或生命周期后端。 */
export interface RuntimeFacadeDependencies {
  readonly threads: Pick<
    CoreRuntimeFacade,
    'createThread' | 'readThread' | 'listThreads'
  >
  readonly turns: Pick<
    CoreRuntimeFacade,
    'startTurn' | 'readTurn' | 'interruptTurn'
  >
  readonly history: Pick<CoreRuntimeFacade, 'readHistory'>
  readonly events: Pick<CoreRuntimeFacade, 'readEvents' | 'openThreadEvents'>
  readonly maxCalls: number
  /** 未确认创建已保留定位、封门后通知完整 Core owner 停止。 */
  readonly onUnconfirmedThread: () => void
}

/** 仅给装配 owner，不能注入 App Server；wait 只是调用排空，不能证明 Turn 或后端退出。 */
export interface RuntimeFacadeOwner {
  readonly open: () => void
  readonly stop: () => void
  /** 先停止再等待，关门后无新调用；不会因观察者取消丢弃原工作。 */
  readonly wait: () => Promise<void>
  readonly pendingThreadCreations: () => readonly string[]
}

/** facade 与控制面分别移交，调用层只取得 facade。 */
export interface RuntimeFacadeHandle {
  readonly facade: CoreRuntimeFacade
  readonly owner: RuntimeFacadeOwner
}

/** 原实例方法只捕获一次，保留 this，拒绝 getter，不读取额外 disposer。 */
function method<T>(source: object, name: string): T {
  const value = readDependencyMember(source, name)
  if (typeof value !== 'function') throw new Error('门面依赖成员必须可调用')
  return Function.prototype.bind.call(value, source) as T
}

/** 门禁拒绝不进入业务服务，也不泄漏内部启动异常。 */
function unavailable(): Extract<RuntimeResult<never>, { ok: false }> {
  return Object.freeze({
    ok: false,
    error: Object.freeze({
      message: 'Core 尚未启动、已停止或调用容量已满',
      data: Object.freeze({
        code: HARNESS_ERROR_CODES.HOST_UNAVAILABLE,
        retryable: false,
      }),
    }),
  })
}

/** 同步构造、初始封门；可信启动检查由外部 owner 完成后显式开放。 */
export function createRuntimeFacade(
  input: RuntimeFacadeDependencies,
): RuntimeFacadeHandle {
  const rawMaxCalls = readDependencyMember(input, 'maxCalls')
  if (
    typeof rawMaxCalls !== 'number' ||
    !Number.isSafeInteger(rawMaxCalls) ||
    rawMaxCalls < 1
  )
    throw new Error('门面调用容量必须为正安全整数')
  const maxCalls = rawMaxCalls
  const threads = readDependencyMember(
    input,
    'threads',
  ) as RuntimeFacadeDependencies['threads']
  const turns = readDependencyMember(
    input,
    'turns',
  ) as RuntimeFacadeDependencies['turns']
  const history = readDependencyMember(
    input,
    'history',
  ) as RuntimeFacadeDependencies['history']
  const events = readDependencyMember(
    input,
    'events',
  ) as RuntimeFacadeDependencies['events']
  const createThread = method<CoreRuntimeFacade['createThread']>(
    threads,
    'createThread',
  )
  const readThread = method<CoreRuntimeFacade['readThread']>(
    threads,
    'readThread',
  )
  const listThreads = method<CoreRuntimeFacade['listThreads']>(
    threads,
    'listThreads',
  )
  const startTurn = method<CoreRuntimeFacade['startTurn']>(turns, 'startTurn')
  const readTurn = method<CoreRuntimeFacade['readTurn']>(turns, 'readTurn')
  const interruptTurn = method<CoreRuntimeFacade['interruptTurn']>(
    turns,
    'interruptTurn',
  )
  const readHistory = method<CoreRuntimeFacade['readHistory']>(
    history,
    'readHistory',
  )
  const readEvents = method<CoreRuntimeFacade['readEvents']>(
    events,
    'readEvents',
  )
  const openThreadEvents = method<CoreRuntimeFacade['openThreadEvents']>(
    events,
    'openThreadEvents',
  )
  const onUnconfirmed = method<
    RuntimeFacadeDependencies['onUnconfirmedThread']
  >(input, 'onUnconfirmedThread')
  let gate: 'created' | 'running' | 'closed' = 'created'
  let calls = 0
  let cancelling = false
  let idle: { promise: Promise<void>; resolve: () => void } | null = null
  const pendingThreads: string[] = []
  let waitTask: Promise<void> | null = null

  /** 同步进入原方法，确保原服务首次 await 前捕获 Caller/DTO；finally 归还容量。 */
  async function enter<T>(
    invoke: () => Promise<RuntimeResult<T>>,
    control = false,
  ): Promise<RuntimeResult<T>> {
    if (gate !== 'running' || (control ? cancelling : calls >= maxCalls))
      return unavailable()
    if (control) cancelling = true
    else calls++
    try {
      return await invoke()
    } finally {
      if (control) cancelling = false
      else calls--
      if (calls === 0 && !cancelling && idle) {
        const complete = idle
        idle = null
        complete.resolve()
      }
    }
  }
  const facade: CoreRuntimeFacade = Object.freeze({
    createThread: (caller, params) =>
      enter(async () => {
        const result = await createThread(caller, params)
        if (
          !result.ok &&
          result.error.data.code === HARNESS_ERROR_CODES.RESULT_INDETERMINATE
        ) {
          // 在通知 owner 前先封门；即使通知抛错也不能再接纳新请求。
          gate = 'closed'
          const threadId = result.error.data.threadId
          if (typeof threadId !== 'string' || !threadId) {
            unlocated = true
            onUnconfirmed()
            throw new Error('未确认创建必须保留原 Thread 定位')
          }
          pendingThreads.push(threadId)
          onUnconfirmed()
        }
        return result
      }),
    readThread: (caller, params, options) =>
      enter(() => readThread(caller, params, options)),
    listThreads: (caller, params, options) =>
      enter(() => listThreads(caller, params, options)),
    startTurn: (caller, params) => enter(() => startTurn(caller, params)),
    readTurn: (caller, params, options) =>
      enter(() => readTurn(caller, params, options)),
    interruptTurn: (caller, params) =>
      enter(() => interruptTurn(caller, params), true),
    readHistory: (caller, params, options) =>
      enter(() => readHistory(caller, params, options)),
    readEvents: (caller, params, options) =>
      enter(() => readEvents(caller, params, options)),
    openThreadEvents: (caller, params, options) =>
      enter(() => openThreadEvents(caller, params, options)),
  })
  // 违约缺失定位时同样保留监督事实，不能把排空误报为可安全关闭。
  let unlocated = false
  const owner: RuntimeFacadeOwner = Object.freeze({
    open: () => {
      if (gate !== 'created') throw new Error('门面只能从初始状态开放一次')
      gate = 'running'
    },
    stop: () => {
      gate = 'closed'
    },
    wait: () => {
      if (gate !== 'closed')
        return Promise.reject(new Error('门面排空前必须停止接纳'))
      if (waitTask) return waitTask
      if ((calls !== 0 || cancelling) && !idle) {
        let resolve!: () => void
        const promise = new Promise<void>((done) => {
          resolve = done
        })
        idle = { promise, resolve }
      }
      waitTask = (idle?.promise ?? Promise.resolve()).then(() => {
        if (unlocated) throw new Error('未知创建缺少定位')
      })
      // 多次观察复用原屏障，避免给永不退出的调用挂无界回调。
      void waitTask.catch(() => {})
      return waitTask
    },
    pendingThreadCreations: () => Object.freeze([...pendingThreads]),
  })
  return Object.freeze({ facade, owner })
}
