import { describe, expect, mock, test } from 'bun:test'
import type {
  CoreOwnerDependencies,
  CoreShutdownOptions,
} from '../src/core-owner'
import { createCoreOwner } from '../src/core-owner'
import type { TurnAdmissionPending } from '../src/runtime/turn-admission'
import type {
  TurnControllerObservation,
  TurnControllerWaitReport,
} from '../src/runtime/turn-controller'

/** 只控制本次观察的顺序，测试不借助墙钟 sleep。 */
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (cause: unknown) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}
async function until(check: () => boolean) {
  for (let step = 0; step < 100 && !check(); step++) await Promise.resolve()
  expect(check()).toBe(true)
}
function drained(): TurnControllerWaitReport {
  return { accepting: false, preparing: 0, executions: [], admissions: [] }
}
function execution(): TurnControllerObservation {
  return {
    target: {
      hostEpoch: 'host-1',
      principal: { profileId: 'profile-1', subjectId: 'subject-1' },
      execution: {
        threadId: 'thread-1',
        turnId: 'turn-1',
        agentInstanceId: 'instance-1',
      },
    },
    dispatched: true,
    commitPending: false,
    exitPending: true,
    controlPending: false,
    settlementBlocked: false,
    indeterminateInvocationIds: [],
  }
}
function admission(): TurnAdmissionPending {
  return {
    hostEpoch: 'host-1',
    principal: { profileId: 'profile-1', subjectId: 'subject-1' },
    request: {
      threadId: 'thread-1',
      clientRequestId: 'request-1',
      input: [{ type: 'text', text: '完整原输入' }],
    },
    proposedExecution: {
      threadId: 'thread-1',
      turnId: 'turn-1',
      agentInstanceId: 'instance-1',
    },
  }
}
function options(deadlineAt = 1000): CoreShutdownOptions {
  return { signal: new AbortController().signal, deadlineAt }
}

/** Controller 只替换停止/等待面；不存在默认 Policy、模型、Storage 或后端 disposer。 */
function harness() {
  const pending = deferred<TurnControllerWaitReport>()
  const stop = mock(() => {})
  const wait = mock<CoreOwnerDependencies['turns']['wait']>(
    () => pending.promise,
  )
  const now = mock(() => 100)
  const timers: {
    at: number
    callback: () => void
    cancel: ReturnType<typeof mock<() => void>>
  }[] = []
  const schedule = mock<CoreOwnerDependencies['scheduleDeadline']>(
    (at, callback) => {
      const cancel = mock(() => {})
      timers.push({ at, callback, cancel })
      return cancel
    },
  )
  const dependencies: {
    -readonly [K in keyof CoreOwnerDependencies]: CoreOwnerDependencies[K]
  } = {
    hostEpoch: 'host-1',
    clock: { now },
    turns: { hostEpoch: 'host-1', stop, wait },
    scheduleDeadline: schedule,
    maxShutdownWaiters: 4,
  }
  return {
    pending,
    stop,
    wait,
    now,
    timers,
    schedule,
    dependencies,
    create: () => createCoreOwner(dependencies),
  }
}

describe('Core owner 的停止与共享等待', () => {
  test('构造不代表就绪，也不消费任何服务或关闭权', () => {
    const h = harness(),
      owner = h.create()
    expect(owner.inspect()).toMatchObject({
      hostEpoch: 'host-1',
      phase: 'open',
      report: null,
      waitPending: false,
      observers: 0,
    })
    expect(h.stop).not.toHaveBeenCalled()
    expect(h.wait).not.toHaveBeenCalled()
    expect(h.schedule).not.toHaveBeenCalled()
    expect(h.now).not.toHaveBeenCalled()
    expect(Object.keys(owner).sort()).toEqual(['inspect', 'shutdown', 'stop'])
  })

  test('先同步停止，再只等一个 Controller 报告，收尾后缓存 stopped', async () => {
    const h = harness(),
      owner = h.create()
    const task = owner.shutdown(options())
    expect(h.stop).toHaveBeenCalledTimes(1)
    expect(owner.inspect().phase).toBe('stopping')
    await until(() => h.wait.mock.calls.length === 1)
    expect(h.wait.mock.calls[0]).toEqual([])
    h.pending.resolve(drained())
    expect(await task).toMatchObject({
      status: 'stopped',
      snapshot: {
        phase: 'stopped',
        waitPending: false,
        observers: 0,
        cleanupPending: 0,
      },
    })
    expect(h.timers[0]?.cancel).toHaveBeenCalledTimes(1)
    owner.stop()
    expect((await owner.shutdown(options(0))).status).toBe('stopped')
    expect(h.stop).toHaveBeenCalledTimes(1)
    expect(h.wait).toHaveBeenCalledTimes(1)
    expect(h.schedule).toHaveBeenCalledTimes(1)
  })

  test('并发关闭共享原等待，先释放全部观察句柄再报告完成', async () => {
    const h = harness(),
      owner = h.create()
    const tasks = [
      owner.shutdown(options(500)),
      owner.shutdown(options(800)),
      owner.shutdown(options(1000)),
    ]
    await until(() => h.wait.mock.calls.length === 1)
    expect(owner.inspect().observers).toBe(3)
    h.pending.resolve(drained())
    const results = await Promise.all(tasks)
    expect(
      results.every(
        (value) => value.status === 'stopped' && value.snapshot.observers === 0,
      ),
    ).toBe(true)
    expect(
      h.timers.every((timer) => timer.cancel.mock.calls.length === 1),
    ).toBe(true)
    expect(h.stop).toHaveBeenCalledTimes(1)
  })

  test('一个观察取消不改变另一观察的期限或原等待', async () => {
    const h = harness(),
      owner = h.create(),
      abort = new AbortController()
    const first = owner.shutdown({ signal: abort.signal, deadlineAt: 500 }),
      second = owner.shutdown(options(1000))
    abort.abort(new Error('原始原因不可泄露'))
    expect(await first).toMatchObject({
      status: 'incomplete',
      reason: 'cancelled',
      snapshot: { waitPending: true, observers: 1 },
    })
    expect(JSON.stringify(await first)).not.toContain('原始原因')
    h.pending.resolve(drained())
    expect((await second).status).toBe('stopped')
    expect(h.wait).toHaveBeenCalledTimes(1)
  })

  test('期限到达只结束当前观察，晚到退出仍由原 owner 接收', async () => {
    const h = harness(),
      owner = h.create(),
      task = owner.shutdown(options(200))
    h.now.mockReturnValue(200)
    h.timers[0]?.callback()
    expect(await task).toMatchObject({
      status: 'incomplete',
      reason: 'deadline',
      snapshot: { phase: 'stopping', waitPending: true, report: null },
    })
    expect(h.timers[0]?.cancel).toHaveBeenCalledTimes(1)
    const second = owner.shutdown(options(1000))
    h.pending.resolve(drained())
    expect((await second).status).toBe('stopped')
    expect(h.wait).toHaveBeenCalledTimes(1)
  })

  test('观察者全部离开后仍保留等待，原等待晚到后可确认 stopped', async () => {
    const h = harness(),
      owner = h.create(),
      abort = new AbortController(),
      task = owner.shutdown({ signal: abort.signal, deadlineAt: 1000 })
    abort.abort()
    await task
    expect(owner.inspect()).toMatchObject({
      waitPending: true,
      observers: 0,
      report: null,
    })
    h.pending.resolve(drained())
    await until(() => owner.inspect().phase === 'stopped')
    expect(h.wait).toHaveBeenCalledTimes(1)
  })

  test.each(['cancelled', 'deadline'] as const)(
    '预先 %s 的关闭仍请求停止，但不创建计时器',
    async (kind) => {
      const h = harness(),
        owner = h.create(),
        abort = new AbortController()
      if (kind === 'cancelled') abort.abort()
      const value = await owner.shutdown({
        signal: abort.signal,
        deadlineAt: kind === 'deadline' ? 100 : 1000,
      })
      expect(value).toMatchObject({ status: 'incomplete', reason: kind })
      expect(h.stop).toHaveBeenCalledTimes(1)
      expect(h.schedule).not.toHaveBeenCalled()
      h.pending.resolve(drained())
      await until(() => owner.inspect().phase === 'stopped')
    },
  )

  test('提前唤醒或墙钟倒退释放旧计时器并重排', async () => {
    const h = harness(),
      owner = h.create(),
      task = owner.shutdown(options(200))
    h.now.mockReturnValue(50)
    h.timers[0]?.callback()
    expect(h.timers).toHaveLength(2)
    expect(h.timers[0]?.cancel).toHaveBeenCalledTimes(1)
    expect(owner.inspect().observers).toBe(1)
    h.now.mockReturnValue(200)
    h.timers[1]?.callback()
    expect(await task).toMatchObject({
      status: 'incomplete',
      reason: 'deadline',
    })
    expect(h.timers[1]?.cancel).toHaveBeenCalledTimes(1)
  })

  test('反复限时观察不反复调用挂起的 Controller.wait，也不积累活动观察者', async () => {
    const h = harness(),
      owner = h.create()
    for (let index = 0; index < 12; index++) {
      const abort = new AbortController()
      const task = owner.shutdown({ signal: abort.signal, deadlineAt: 1000 })
      abort.abort()
      await task
      expect(owner.inspect().observers).toBe(0)
    }
    expect(h.wait).toHaveBeenCalledTimes(1)
    expect(h.stop).toHaveBeenCalledTimes(1)
    h.pending.resolve(drained())
    await until(() => owner.inspect().phase === 'stopped')
  })

  test('容量拒绝额外观察，不丢弃原观察或等待句柄', async () => {
    const h = harness()
    h.dependencies.maxShutdownWaiters = 1
    const owner = h.create()
    const first = owner.shutdown(options())
    expect(await owner.shutdown(options())).toMatchObject({
      status: 'incomplete',
      reason: 'capacity',
      snapshot: { observers: 1 },
    })
    expect(h.schedule).toHaveBeenCalledTimes(1)
    h.pending.resolve(drained())
    expect((await first).status).toBe('stopped')
  })
})

describe('未决保留与失败事实', () => {
  const reports: readonly [string, TurnControllerWaitReport][] = [
    ['仍接纳', { ...drained(), accepting: true }],
    ['准备中', { ...drained(), preparing: 1 }],
    ['执行未退出', { ...drained(), executions: [execution()] }],
    [
      '操作未知',
      {
        ...drained(),
        executions: [
          {
            ...execution(),
            exitPending: false,
            indeterminateInvocationIds: ['invocation-1'],
          },
        ],
      },
    ],
    [
      '提交未知',
      {
        ...drained(),
        executions: [
          { ...execution(), exitPending: false, commitPending: true },
        ],
      },
    ],
    ['接纳提交未确认', { ...drained(), admissions: [admission()] }],
    [
      '工具任务接纳提交未确认',
      {
        ...drained(),
        admissions: [{ ...admission(), toolTaskFingerprint: 'a'.repeat(64) }],
      },
    ],
  ]
  test.each(reports)('%s 不能成为 stopped', async (_name, received) => {
    const h = harness(),
      owner = h.create(),
      task = owner.shutdown(options())
    h.pending.resolve(received)
    expect(await task).toMatchObject({
      status: 'incomplete',
      reason: 'unsettled',
      snapshot: { phase: 'stopping', report: received },
    })
    expect(h.timers[0]?.cancel).toHaveBeenCalledTimes(1)
  })

  test('显式后续关闭可重新观察已结束的未决报告，不重跑执行', async () => {
    const h = harness(),
      owner = h.create(),
      first = owner.shutdown(options())
    h.pending.resolve({ ...drained(), executions: [execution()] })
    await first
    h.wait.mockResolvedValueOnce(drained())
    expect((await owner.shutdown(options())).status).toBe('stopped')
    expect(h.wait).toHaveBeenCalledTimes(2)
    expect(h.stop).toHaveBeenCalledTimes(1)
  })

  test('停止抛错是持久失败，不反复调用，也不声称已排空', async () => {
    const h = harness(),
      failure = new Error('敏感停止异常')
    h.stop.mockImplementation(() => {
      throw failure
    })
    const owner = h.create()
    expect(() => owner.stop()).toThrow(failure)
    expect(() => owner.stop()).toThrow(failure)
    const value = await owner.shutdown(options())
    expect(value).toMatchObject({
      status: 'incomplete',
      reason: 'stop-failed',
      snapshot: { stopFailed: true, phase: 'stopping' },
    })
    expect(JSON.stringify(value)).not.toContain('敏感')
    expect(h.stop).toHaveBeenCalledTimes(1)
    expect(h.wait).not.toHaveBeenCalled()
  })

  test('stop 返回异步工作不被 void 类型掩盖，拒绝保持观察且不重调', async () => {
    const h = harness(),
      cause = new Error('异步停止失败')
    h.stop.mockImplementation(() => Promise.reject(cause))
    const owner = h.create()
    expect(await owner.shutdown(options())).toMatchObject({
      status: 'incomplete',
      reason: 'stop-failed',
      snapshot: { cleanupUnknown: true },
    })
    expect(h.stop).toHaveBeenCalledTimes(1)
    expect(h.wait).not.toHaveBeenCalled()
  })

  test.each(['reject', 'throw', 'thenable'] as const)(
    '等待 %s 不伪造关闭；后续可显式重读',
    async (mode) => {
      const h = harness()
      const fail: Record<typeof mode, () => Promise<TurnControllerWaitReport>> =
        {
          reject: () => Promise.reject(new Error('后端秘密')),
          throw: () => {
            throw new Error('后端秘密')
          },
          thenable: () =>
            ({
              // biome-ignore lint/suspicious/noThenProperty: 故意验证 thenable 不能充当真实退出等待。
              then: (done: (value: TurnControllerWaitReport) => void) =>
                done(drained()),
            }) as unknown as Promise<TurnControllerWaitReport>,
        }
      h.wait.mockImplementationOnce(fail[mode])
      const owner = h.create()
      const value = await owner.shutdown(options())
      expect(value).toMatchObject({
        status: 'incomplete',
        reason: 'wait-failed',
        snapshot: { phase: 'stopping', waitPending: false },
      })
      expect(JSON.stringify(value)).not.toContain('后端秘密')
      h.wait.mockResolvedValueOnce(drained())
      expect((await owner.shutdown(options())).status).toBe('stopped')
    },
  )

  test('释放失败继续持有原计时器，显式新关闭才重试释放', async () => {
    const h = harness(),
      owner = h.create(),
      first = owner.shutdown(options())
    h.timers[0]?.cancel.mockImplementationOnce(() => {
      throw new Error('释放未确认')
    })
    h.pending.resolve(drained())
    expect(await first).toMatchObject({
      status: 'incomplete',
      reason: 'cleanup-failed',
      snapshot: { phase: 'stopping', cleanupPending: 1 },
    })
    expect((await owner.shutdown(options())).status).toBe('stopped')
    expect(h.timers[0]?.cancel).toHaveBeenCalledTimes(2)
    expect(h.wait).toHaveBeenCalledTimes(1)
  })

  test('异步释放不是同步完成，也不因下次关闭而重调副作用', async () => {
    const h = harness(),
      owner = h.create(),
      task = owner.shutdown(options())
    h.timers[0]?.cancel.mockImplementation(() =>
      Promise.reject(new Error('异步清理未确认')),
    )
    h.pending.resolve(drained())
    expect(await task).toMatchObject({
      status: 'incomplete',
      reason: 'cleanup-failed',
      snapshot: { cleanupUnknown: true },
    })
    expect(await owner.shutdown(options())).toMatchObject({
      status: 'incomplete',
      reason: 'cleanup-failed',
    })
    expect(h.timers[0]?.cancel).toHaveBeenCalledTimes(1)
  })

  test('单个观察的清理失败使整批关闭不能伪造 stopped', async () => {
    const h = harness(),
      owner = h.create(),
      first = owner.shutdown(options()),
      second = owner.shutdown(options())
    h.timers[0]?.cancel.mockImplementation(() => {
      throw new Error('未释放')
    })
    h.pending.resolve(drained())
    expect((await first).status).toBe('incomplete')
    expect((await second).status).toBe('incomplete')
    expect(owner.inspect()).toMatchObject({
      phase: 'stopping',
      observers: 0,
      cleanupPending: 1,
    })
  })

  test('调度失败只结束本观察；仍监督原等待的后续结果', async () => {
    const h = harness()
    h.schedule.mockImplementation(() => {
      throw new Error('调度失败')
    })
    const owner = h.create()
    expect(await owner.shutdown(options())).toMatchObject({
      status: 'incomplete',
      reason: 'timer-failed',
      snapshot: { waitPending: true, observers: 0 },
    })
    h.pending.resolve(drained())
    await until(() => owner.inspect().phase === 'stopped')
  })

  test('同步期限回调违反移交约定时释放已经取得的句柄', async () => {
    const h = harness(),
      cancel = mock(() => {})
    h.schedule.mockImplementation((_at, callback) => {
      callback()
      return cancel
    })
    const owner = h.create()
    expect(await owner.shutdown(options())).toMatchObject({
      status: 'incomplete',
      reason: 'timer-failed',
    })
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  test('丢失调度释放句柄后保留未知清理状态，不伪造 stopped', async () => {
    const h = harness()
    h.schedule.mockImplementation(() => undefined as unknown as () => void)
    const owner = h.create(),
      task = owner.shutdown(options())
    h.pending.resolve(drained())
    expect(await task).toMatchObject({
      status: 'incomplete',
      reason: 'timer-failed',
      snapshot: { cleanupUnknown: true },
    })
    await until(() => !owner.inspect().waitPending)
    expect(owner.inspect().phase).toBe('stopping')
  })
})

describe('可信接线与稳定报告', () => {
  test('构造时先核对 Controller 的真实 Host，不得先停止另一个 Host', () => {
    const h = harness()
    h.dependencies.turns = { ...h.dependencies.turns, hostEpoch: 'other-host' }
    expect(() => h.create()).toThrow('同一 Host')
    expect(h.stop).not.toHaveBeenCalled()
    expect(h.wait).not.toHaveBeenCalled()
  })

  test('不读取借用服务的 disposer 或冻结其循环资源图', async () => {
    const h = harness(),
      disposer = mock(() => {
        throw new Error('不属于 Core 的关闭权')
      })
    Object.defineProperty(h.dependencies.turns, 'dispose', { get: disposer })
    Object.defineProperty(h.dependencies.turns, 'resource', {
      value: h.dependencies.turns,
      enumerable: true,
    })
    const owner = h.create(),
      task = owner.shutdown(options())
    h.pending.resolve(drained())
    expect((await task).status).toBe('stopped')
    expect(disposer).not.toHaveBeenCalled()
    expect(Object.isFrozen(h.dependencies.turns)).toBe(false)
  })
  test('报告深复制冻结，原数据和原生信号不冻结', async () => {
    const h = harness(),
      owner = h.create(),
      source = { ...drained(), admissions: [admission()] },
      option = options(),
      task = owner.shutdown(option)
    h.pending.resolve(source)
    const value = await task
    source.admissions.length = 0
    expect(value.snapshot.report?.admissions).toHaveLength(1)
    expect(
      Object.isFrozen(value.snapshot.report?.admissions[0]?.request.input),
    ).toBe(true)
    expect(Object.isFrozen(source)).toBe(false)
    expect(Object.isFrozen(option.signal)).toBe(false)
  })

  const invalidReports: readonly [string, () => unknown][] = [
    ['缺失列表', () => ({ accepting: false, preparing: 0, executions: [] })],
    ['多余字段', () => ({ ...drained(), repaired: true })],
    ['负准备计数', () => ({ ...drained(), preparing: -1 })],
    ['非有限计数', () => ({ ...drained(), preparing: Infinity })],
    ['伪关闭标志', () => ({ ...drained(), accepting: 0 })],
    ['稀疏执行列表', () => ({ ...drained(), executions: new Array(1) })],
    [
      '跨 Host 执行',
      () => ({
        ...drained(),
        executions: [
          {
            ...execution(),
            target: { ...execution().target, hostEpoch: 'other' },
          },
        ],
      }),
    ],
    [
      '非法观察标志',
      () => ({
        ...drained(),
        executions: [{ ...execution(), commitPending: 'unknown' }],
      }),
    ],
    [
      '空实际实例',
      () => ({
        ...drained(),
        executions: [
          {
            ...execution(),
            target: {
              ...execution().target,
              execution: {
                ...execution().target.execution,
                agentInstanceId: '',
              },
            },
          },
        ],
      }),
    ],
    [
      '空未知调用',
      () => ({
        ...drained(),
        executions: [{ ...execution(), indeterminateInvocationIds: [''] }],
      }),
    ],
    [
      '跨 Host 接纳',
      () => ({
        ...drained(),
        admissions: [{ ...admission(), hostEpoch: 'other' }],
      }),
    ],
    [
      '接纳 Thread 不同',
      () => ({
        ...drained(),
        admissions: [
          {
            ...admission(),
            proposedExecution: {
              ...admission().proposedExecution,
              threadId: 'other',
            },
          },
        ],
      }),
    ],
    [
      '工具任务摘要畸形',
      () => ({
        ...drained(),
        admissions: [{ ...admission(), toolTaskFingerprint: 'invalid' }],
      }),
    ],
    [
      '隐藏属性',
      () => Object.defineProperty(drained(), 'hidden', { value: true }),
    ],
  ]
  test.each(invalidReports)('%s 不得当作已关闭', async (_name, change) => {
    const h = harness(),
      owner = h.create(),
      task = owner.shutdown(options())
    h.pending.resolve(change() as TurnControllerWaitReport)
    expect(await task).toMatchObject({
      status: 'incomplete',
      reason: 'invalid-report',
      snapshot: { phase: 'stopping', report: null },
    })
  })

  test('不执行报告 getter，也不读取 signal 上伪造的 aborted getter', async () => {
    const getter = mock(() => false),
      abort = new AbortController()
    Object.defineProperty(abort.signal, 'aborted', { get: getter })
    const h = harness(),
      owner = h.create(),
      task = owner.shutdown({ signal: abort.signal, deadlineAt: 1000 })
    h.pending.resolve(
      Object.defineProperty(drained(), 'preparing', {
        get: getter,
        enumerable: true,
      }),
    )
    expect(await task).toMatchObject({
      status: 'incomplete',
      reason: 'invalid-report',
    })
    expect(getter).not.toHaveBeenCalled()
  })

  test('输入选项在 await 前捕获，后续修改不改变原期限或信号', async () => {
    const h = harness(),
      owner = h.create(),
      first = new AbortController(),
      second = new AbortController(),
      option = { signal: first.signal, deadlineAt: 1000 },
      task = owner.shutdown(option)
    option.signal = second.signal
    option.deadlineAt = 101
    second.abort()
    expect(owner.inspect().observers).toBe(1)
    first.abort()
    expect(await task).toMatchObject({
      status: 'incomplete',
      reason: 'cancelled',
    })
  })

  test('无效选项在停止前拒绝，选项 getter 不执行', async () => {
    const h = harness(),
      owner = h.create(),
      getter = mock(() => 1000)
    const value = Object.defineProperty(
      { signal: new AbortController().signal },
      'deadlineAt',
      { get: getter, enumerable: true },
    )
    await expect(
      Reflect.apply(owner.shutdown, undefined, [value]),
    ).rejects.toThrow('访问器')
    expect(getter).not.toHaveBeenCalled()
    expect(h.stop).not.toHaveBeenCalled()
  })

  test.each([-1, 1.5, Infinity, Number.NaN])(
    '无效期限 %s 不启动关闭',
    async (deadlineAt) => {
      const h = harness(),
        owner = h.create()
      await expect(
        owner.shutdown({ ...options(), deadlineAt }),
      ).rejects.toThrow('安全整数')
      expect(h.stop).not.toHaveBeenCalled()
    },
  )

  test.each([0, -1, 1.5, Infinity])(
    '非法观察容量 %s 在构造时拒绝',
    (capacity) => {
      const h = harness()
      h.dependencies.maxShutdownWaiters = capacity
      expect(() => h.create()).toThrow('安全整数')
      expect(h.stop).not.toHaveBeenCalled()
    },
  )

  test('非法 Clock 结束观察但不撤销停止，也不补造正常完成', async () => {
    const h = harness()
    h.now.mockReturnValue(-1)
    const owner = h.create()
    expect(await owner.shutdown(options())).toMatchObject({
      status: 'incomplete',
      reason: 'clock-failed',
    })
    expect(h.stop).toHaveBeenCalledTimes(1)
  })

  test('捕获原方法与 this，之后改写依赖不替换实际控制入口', async () => {
    const h = harness()
    class Turns {
      readonly hostEpoch = 'host-1'
      marker = 'original'
      stop() {
        expect(this.marker).toBe('original')
        h.stop()
      }
      wait() {
        expect(this.marker).toBe('original')
        return h.pending.promise
      }
    }
    const turns = new Turns()
    h.dependencies.turns = turns
    const owner = h.create()
    turns.stop = () => {
      throw new Error('不应读取新方法')
    }
    const task = owner.shutdown(options())
    h.pending.resolve(drained())
    expect((await task).status).toBe('stopped')
    expect(h.stop).toHaveBeenCalledTimes(1)
  })
})
