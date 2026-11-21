import { describe, expect, mock, test } from 'bun:test'
import type {
  DriverExecutionRequest,
  DriverExecutionTarget,
  DriverInterruptResult,
  DriverRun,
} from '@browseros/harness-core-api/execution-driver'
import type {
  DriverCapabilities,
  DriverKind,
} from '@browseros/harness-protocol/app/capabilities'
import type { CoreDriver } from '../../src/core-dependencies'
import { createDriverRegistry } from '../../src/drivers/driver-registry'

/** 本地能力夹具只用于静态注册测试，不表示真实驱动已接入。 */
function capabilities(): DriverCapabilities {
  return {
    interrupt: true,
    resume: false,
    steer: false,
    approvalBridge: false,
    contextInspection: 'full',
  }
}

/** 可观察的单轮返回值；注册器不读取 events，也不等待 finished。 */
function run(): DriverRun {
  return {
    events: {
      async *[Symbol.asyncIterator]() {
        yield {
          type: 'settled' as const,
          result: {
            status: 'completed' as const,
            error: null,
            indeterminateInvocationIds: [],
          },
        }
      },
    },
    finished: Promise.resolve(),
  }
}

/** boot 持有的实例包含 dispose；测试可分辨注册器是否误取关闭权。 */
function driver<TKind extends DriverKind>(kind: TKind) {
  return {
    kind,
    capabilities: capabilities(),
    execute: mock(
      (_request: DriverExecutionRequest<TKind>): DriverRun => run(),
    ),
    interrupt: mock(
      (_target: DriverExecutionTarget): Promise<DriverInterruptResult> =>
        Promise.resolve('requested'),
    ),
    dispose: mock(async () => {}),
  }
}

/** 只是可信调用形状；本测试没有持久接纳事务或实际模型/工具执行。 */
function nativeRequest(): DriverExecutionRequest<'native-loop'> {
  return {
    kind: 'native-loop',
    context: {
      hostEpoch: 'host-1',
      principal: { profileId: 'profile-1', subjectId: 'subject-1' },
      execution: {
        threadId: 'thread-1',
        turnId: 'turn-1',
        agentInstanceId: 'instance-1',
      },
      lineage: { type: 'root' },
      authorization: {
        scopeId: 'scope-1',
        policyRevision: 'policy-1',
        readOnly: true,
      },
      budget: {
        accountId: 'account-1',
        limits: {
          maxSteps: null,
          maxModelAttempts: null,
          maxToolCalls: null,
          maxInputTokens: null,
          maxOutputTokens: null,
          timeoutMs: null,
          maxConcurrency: null,
          maxArtifactBytes: null,
        },
      },
      resources: {
        scopeId: 'resource-owner-1',
        workspace: null,
        references: [],
      },
      signal: new AbortController().signal,
      deadlineAt: null,
    },
    configuration: {
      profileId: 'profile-1',
      revision: 'config-v1',
      agent: { agentDefinitionId: 'agent-1', revision: 'agent-v1' },
      driver: {
        kind: 'native-loop',
        capabilities: capabilities(),
        model: {
          providerId: 'provider-1',
          providerRevision: 'provider-v1',
          modelId: 'model-1',
        },
      },
    },
    input: { type: 'turn', input: [{ type: 'text', text: '原输入' }] },
  }
}

describe('静态注册与精确能力选择', () => {
  test('只需一个 FakeDriver，构造和查找均不开始或关闭执行', () => {
    const source = driver('native-loop')
    const registry = createDriverRegistry([source])
    const selected = registry.resolve('native-loop', capabilities())
    expect(selected.ok).toBe(true)
    if (!selected.ok) throw new Error('应找到已注册 Driver')
    expect(Object.keys(selected.value).sort()).toEqual([
      'capabilities',
      'execute',
      'interrupt',
      'kind',
    ])
    expect(Object.keys(registry).sort()).toEqual(['descriptors', 'resolve'])
    expect(selected.value).not.toBe(source)
    expect(Object.isFrozen(registry)).toBe(true)
    expect(Object.isFrozen(selected.value)).toBe(true)
    expect(Object.isFrozen(source)).toBe(false)
    expect(Object.isFrozen(source.capabilities)).toBe(false)
    expect(source.execute).not.toHaveBeenCalled()
    expect(source.interrupt).not.toHaveBeenCalled()
    expect(source.dispose).not.toHaveBeenCalled()
  })

  test('三类 Driver 按注入顺序描述，查找不受顺序影响', () => {
    const registry = createDriverRegistry([
      driver('tool-task'),
      driver('native-loop'),
      driver('acp'),
    ])
    expect(registry.descriptors.map((entry) => entry.kind)).toEqual([
      'tool-task',
      'native-loop',
      'acp',
    ])
    for (const kind of ['native-loop', 'acp', 'tool-task'] as const) {
      const result = registry.resolve(kind, capabilities())
      expect(result.ok && result.value.kind).toBe(kind)
    }
  })

  test('空注册支持只读组合；缺失种类不回退到其他已注册 Driver', () => {
    for (const registry of [
      createDriverRegistry([]),
      createDriverRegistry([driver('native-loop')]),
    ]) {
      const result = registry.resolve('acp', capabilities())
      expect(result).toEqual({
        ok: false,
        error: {
          message: '所选执行驱动未注册',
          data: { code: 'CAPABILITY_UNSUPPORTED', retryable: false },
        },
      })
      expect(Object.isFrozen(result)).toBe(true)
      if (result.ok) throw new Error('应拒绝未注册种类')
      expect(Object.isFrozen(result.error.data)).toBe(true)
    }
  })

  test('捕获独立能力与列表，原对象后改不更换已注册种类或方法', async () => {
    const source = driver('native-loop')
    const originalExecute = source.execute
    const originalInterrupt = source.interrupt
    const inputs: CoreDriver[] = [source]
    const registry = createDriverRegistry(inputs)
    inputs.length = 0
    Object.assign(source, {
      kind: 'acp',
      execute: mock(() => run()),
      interrupt: mock(async () => 'unsupported'),
    })
    source.capabilities.contextInspection = 'opaque'
    const result = registry.resolve('native-loop', capabilities())
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('应沿用捕获注册')
    expect(result.value.capabilities.contextInspection).toBe('full')
    expect(registry.descriptors[0]?.kind).toBe('native-loop')
    expect(Object.isFrozen(registry.descriptors)).toBe(true)
    expect(Object.isFrozen(registry.descriptors[0]?.capabilities)).toBe(true)
    const request = nativeRequest()
    result.value.execute(request)
    await result.value.interrupt(request.context)
    expect(originalExecute).toHaveBeenCalledWith(request)
    expect(originalInterrupt).toHaveBeenCalledWith(request.context)
    expect(source.execute).not.toHaveBeenCalled()
    expect(source.interrupt).not.toHaveBeenCalled()
    expect(source.dispose).not.toHaveBeenCalled()
  })

  // 两个方向都检查，固定快照 false 也不是“忽略此项”的通配符。
  const mismatches: {
    name: string
    actual: DriverCapabilities
    expected: DriverCapabilities
  }[] = []
  for (const key of [
    'interrupt',
    'resume',
    'steer',
    'approvalBridge',
  ] as const) {
    for (const enabled of [false, true]) {
      mismatches.push({
        name: `${key}=${enabled}`,
        actual: { ...capabilities(), [key]: enabled },
        expected: { ...capabilities(), [key]: !enabled },
      })
    }
  }
  for (const actual of ['full', 'partial', 'opaque'] as const) {
    for (const expected of ['full', 'partial', 'opaque'] as const) {
      if (actual !== expected)
        mismatches.push({
          name: `${actual}/${expected}`,
          actual: { ...capabilities(), contextInspection: actual },
          expected: { ...capabilities(), contextInspection: expected },
        })
    }
  }
  test.each(mismatches)(
    '能力差异返回失效结果：$name',
    ({ actual, expected }) => {
      const source = driver('native-loop')
      source.capabilities = actual
      const registry = createDriverRegistry([source])
      const result = registry.resolve('native-loop', expected)
      expect(!result.ok && result.error.data.code).toBe('STALE_RESOURCE')
      expect(source.execute).not.toHaveBeenCalled()
      expect(registry.resolve('native-loop', actual).ok).toBe(true)
      expect(expected).not.toBe(source.capabilities)
    },
  )

  test('只核对 Driver 能力，模型/ACP 版本不由注册器改写或解析', () => {
    const fixed = nativeRequest().configuration
    const registry = createDriverRegistry([driver('native-loop')])
    const selection = registry.resolve(
      fixed.driver.kind,
      fixed.driver.capabilities,
    )
    expect(selection.ok && selection.value.kind).toBe(fixed.driver.kind)
    expect(fixed.driver.model).toEqual({
      providerId: 'provider-1',
      providerRevision: 'provider-v1',
      modelId: 'model-1',
    })
  })
})

describe('方法借用与生命周期边界', () => {
  test('class 原型方法保留 this、原始请求、单轮句柄和 Promise 身份', async () => {
    class TestDriver {
      readonly kind = 'native-loop' as const
      readonly capabilities = capabilities()
      readonly dispose = mock(async () => {})
      readonly returnedRun = run()
      readonly interruptPromise =
        Promise.resolve<DriverInterruptResult>('requested')
      #calls = 0
      request: DriverExecutionRequest<'native-loop'> | null = null
      target: DriverExecutionTarget | null = null
      execute(request: DriverExecutionRequest<'native-loop'>): DriverRun {
        this.#calls++
        this.request = request
        return this.returnedRun
      }
      interrupt(target: DriverExecutionTarget): Promise<DriverInterruptResult> {
        this.#calls++
        this.target = target
        return this.interruptPromise
      }
      count() {
        return this.#calls
      }
    }
    const source = new TestDriver()
    const registry = createDriverRegistry([source])
    const result = registry.resolve('native-loop', capabilities())
    if (!result.ok) throw new Error('应借用 class Driver')
    const input = nativeRequest()
    const execute = result.value.execute
    const interrupt = result.value.interrupt
    expect(execute(input)).toBe(source.returnedRun)
    expect(interrupt(input.context)).toBe(source.interruptPromise)
    expect(source.request).toBe(input)
    expect(source.target).toBe(input.context)
    expect(source.count()).toBe(2)
    expect(Object.isFrozen(source)).toBe(false)
    await source.interruptPromise
    expect(source.dispose).not.toHaveBeenCalled()
  })

  test('不读取无关实例字段、资源图或 dispose 访问器', () => {
    const source = driver('native-loop')
    const getter = mock(() => {
      throw new Error('不应读取')
    })
    Object.defineProperty(source, 'dispose', { get: getter })
    Object.defineProperty(source, 'internal', { get: getter })
    Object.assign(source, { self: source })
    expect(
      createDriverRegistry([source]).resolve('native-loop', capabilities()).ok,
    ).toBe(true)
    expect(getter).not.toHaveBeenCalled()
  })

  test('构造后续项失败不关闭之前借用的实例或发布半成品', () => {
    const first = driver('native-loop')
    const second = driver('native-loop')
    expect(() => createDriverRegistry([first, second])).toThrow('重复注册')
    expect(first.execute).not.toHaveBeenCalled()
    expect(first.dispose).not.toHaveBeenCalled()
    expect(second.dispose).not.toHaveBeenCalled()
    expect(
      createDriverRegistry([first]).resolve('native-loop', capabilities()).ok,
    ).toBe(true)
  })

  test('多个已接纳 Thread 共用同一借用面，不缓存或重做单轮句柄', () => {
    const source = driver('native-loop')
    const result = createDriverRegistry([source]).resolve(
      'native-loop',
      capabilities(),
    )
    if (!result.ok) throw new Error('应找到 Driver')
    const first = nativeRequest()
    const base = nativeRequest()
    const second = {
      ...base,
      context: {
        ...base.context,
        execution: {
          threadId: 'thread-2',
          turnId: 'turn-2',
          agentInstanceId: 'instance-2',
        },
      },
    }
    const a = result.value.execute(first)
    const b = result.value.execute(second)
    expect(a).not.toBe(b)
    expect(source.execute).toHaveBeenNthCalledWith(1, first)
    expect(source.execute).toHaveBeenNthCalledWith(2, second)
    expect(source.dispose).not.toHaveBeenCalled()
  })

  test('实例自身失效、同步 execute 异常及异步 interrupt 拒绝原样交给监督 owner', async () => {
    const fault = new Error('测试实例已关闭')
    const source = driver('native-loop')
    source.execute.mockImplementation(() => {
      throw fault
    })
    source.interrupt.mockImplementation(() => Promise.reject(fault))
    const result = createDriverRegistry([source]).resolve(
      'native-loop',
      capabilities(),
    )
    if (!result.ok) throw new Error('静态查找不探测实例实时存活')
    expect(() => result.value.execute(nativeRequest())).toThrow(fault)
    await expect(result.value.interrupt(nativeRequest().context)).rejects.toBe(
      fault,
    )
    expect(source.execute).toHaveBeenCalledTimes(1)
    expect(source.interrupt).toHaveBeenCalledTimes(1)
    expect(source.dispose).not.toHaveBeenCalled()
  })

  test('execute 只返回句柄，不抢占事件消费或等待 finished', async () => {
    const source = driver('native-loop')
    let release!: () => void
    const started = mock(() => {})
    const handle: DriverRun = {
      events: {
        async *[Symbol.asyncIterator]() {
          started()
          yield { type: 'status', status: 'running' }
        },
      },
      finished: new Promise<void>((done) => {
        release = done
      }),
    }
    source.execute.mockReturnValue(handle)
    const result = createDriverRegistry([source]).resolve(
      'native-loop',
      capabilities(),
    )
    if (!result.ok) throw new Error('应找到 Driver')
    expect(result.value.execute(nativeRequest())).toBe(handle)
    expect(started).not.toHaveBeenCalled()
    release()
    await handle.finished
    expect(source.dispose).not.toHaveBeenCalled()
  })
})

describe('严格注册与选择边界', () => {
  test.each(['native-loop', 'acp', 'tool-task'] as const)(
    '重复种类 %s 一律拒绝，不覆盖原实例',
    (kind) => {
      const first = driver(kind)
      const second = driver(kind)
      // 种类为联合时，由各分支的独立夹具组合成受信接口联合。
      const inputs = [first, second] as CoreDriver[]
      expect(() => createDriverRegistry(inputs)).toThrow('重复注册')
      expect(first.dispose).not.toHaveBeenCalled()
      expect(second.dispose).not.toHaveBeenCalled()
    },
  )

  const invalid: [string, () => unknown][] = [
    ['空实例', () => [null]],
    ['非数组', () => ({})],
    ['稀疏数组', () => new Array(1)],
    ['附加属性', () => Object.assign([driver('native-loop')], { extra: 1 })],
    [
      '附加 Symbol',
      () =>
        Object.assign([driver('native-loop')], {
          [Symbol.iterator]: () => {
            throw new Error('不应迭代')
          },
        }),
    ],
    ['数组子类', () => new (class extends Array {})()],
    ['缺成员', () => [{ kind: 'native-loop', capabilities: capabilities() }]],
    ['非法种类', () => [{ ...driver('native-loop'), kind: 'other' }]],
    ['非 execute', () => [{ ...driver('native-loop'), execute: null }]],
    ['非 interrupt', () => [{ ...driver('native-loop'), interrupt: false }]],
    ['缺能力', () => [{ ...driver('native-loop'), capabilities: {} }]],
    [
      '额外能力',
      () => [
        {
          ...driver('native-loop'),
          capabilities: { ...capabilities(), hidden: true },
        },
      ],
    ],
    [
      '非布尔能力',
      () => [
        {
          ...driver('native-loop'),
          capabilities: { ...capabilities(), interrupt: 1 },
        },
      ],
    ],
    [
      '非法可见程度',
      () => [
        {
          ...driver('native-loop'),
          capabilities: { ...capabilities(), contextInspection: 'unknown' },
        },
      ],
    ],
    [
      '隐藏能力属性',
      () => [
        {
          ...driver('native-loop'),
          capabilities: Object.defineProperty(capabilities(), 'hidden', {
            value: 1,
          }),
        },
      ],
    ],
    [
      '能力原型',
      () => [
        {
          ...driver('native-loop'),
          capabilities: Object.assign(
            Object.create({ inherited: true }),
            capabilities(),
          ),
        },
      ],
    ],
  ]
  test.each(invalid)('拒绝非法注册：%s', (_, input) => {
    expect(() =>
      createDriverRegistry(input() as readonly CoreDriver[]),
    ).toThrow()
  })

  test.each(['kind', 'capabilities', 'execute', 'interrupt'])(
    '不执行服务成员 getter：%s',
    (name) => {
      const source = driver('native-loop')
      const getter = mock(() => {
        throw new Error('不应执行')
      })
      Object.defineProperty(source, name, { get: getter })
      expect(() => createDriverRegistry([source])).toThrow('getter')
      expect(getter).not.toHaveBeenCalled()
    },
  )

  test('不执行列表访问器或能力 getter，选择时也使用公共严格 Schema', () => {
    const getter = mock(() => {
      throw new Error('不应执行')
    })
    const inputs: CoreDriver[] = [driver('native-loop')]
    Object.defineProperty(inputs, '0', { get: getter })
    expect(() => createDriverRegistry(inputs)).toThrow('访问器')
    const registry = createDriverRegistry([driver('native-loop')])
    const caps = Object.defineProperty(capabilities(), 'interrupt', {
      enumerable: true,
      get: getter,
    })
    expect(() => registry.resolve('native-loop', caps)).toThrow()
    expect(() =>
      registry.resolve('invalid' as DriverKind, capabilities()),
    ).toThrow()
    expect(() =>
      registry.resolve('native-loop', {} as DriverCapabilities),
    ).toThrow()
    expect(getter).not.toHaveBeenCalled()
  })
})
