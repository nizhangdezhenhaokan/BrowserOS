import { describe, expect, mock, test } from 'bun:test'
import type { TurnExecutionLineage } from '@browseros/harness-core-api/execution-context'
import type {
  ToolExecutionRequest,
  ToolOutput,
} from '@browseros/harness-core-api/ports/tool-executor'
import {
  prepareToolIntent,
  type ToolIntentPreparationInput,
} from '../../src/tools/tool-intent'
import {
  createToolRegistry,
  type ToolRegistrationDefinition,
} from '../../src/tools/tool-registry'

/** 使用真实静态注册表和独立取消信号，观察是否错误调用工具或动作解析器。 */
function fixture(overrides: Partial<ToolRegistrationDefinition> = {}) {
  const registry = createToolRegistry()
  const scopeId = 'catalog-scope'
  const definition: ToolRegistrationDefinition = {
    toolName: 'counter',
    revision: 'counter-r1',
    ownerId: 'owner-1',
    namespace: 'demo',
    scopeId,
    schemaVersion: 1,
    description: '虚拟计数器',
    inputSchema: {},
    outputSchema: {},
    effects: ['read', 'write'],
    requiredCapabilities: ['counter'],
    timeoutMs: 50,
    concurrencyKey: null,
    idempotency: 'none',
    ...overrides,
  }
  const execute = mock(async (): Promise<ToolOutput> => {
    throw new Error('准备 intent 不能进入工具实现')
  })
  const registration = registry.register(definition, { execute })
  const controller = new AbortController()
  const contextController = new AbortController()
  const context = {
    hostEpoch: 'host-1',
    principal: { profileId: 'profile-1', subjectId: 'subject-1' },
    authorization: {
      scopeId: 'authorization-scope',
      policyRevision: 'p1',
      readOnly: false,
    },
    budget: {
      accountId: 'budget-1',
      limits: {
        maxSteps: null,
        maxModelAttempts: null,
        maxToolCalls: 4,
        maxInputTokens: null,
        maxOutputTokens: null,
        timeoutMs: null,
        maxConcurrency: 1,
        maxArtifactBytes: 0,
      },
    },
    resources: {
      scopeId: 'resource-scope',
      workspace: null,
      references: [{ namespace: 'counter', resourceId: 'before' }],
    },
    deadlineAt: 180,
    signal: contextController.signal,
  }
  const request = {
    source: 'external-mcp',
    clientId: 'client-1',
    auditId: 'audit-1',
    invocationId: 'invocation-1',
    context,
    tool: registration.descriptor.reference,
    arguments: { action: 'read', target: 'before' },
    signal: controller.signal,
    deadlineAt: 170,
    limits: {
      maxArgumentsBytes: 100_000,
      maxResultBytes: 4096,
      maxModelContentBytes: 512,
      maxArtifacts: 0,
      maxResourceEffects: 8,
    },
  } satisfies ToolExecutionRequest<'external-mcp'>
  const resolveAction = mock<ToolIntentPreparationInput['resolveAction']>(
    () => ({ effects: ['read'], resources: [] }),
  )
  const input = {
    registry,
    scopeId,
    request,
    finalArguments: request.arguments,
    startedAt: 100,
    now: () => 110,
    resolveAction,
  }
  return {
    input,
    registry,
    registration,
    definition,
    request,
    context,
    resolveAction,
    execute,
    controller,
    contextController,
  }
}

function prepare(input: ToolIntentPreparationInput) {
  const result = prepareToolIntent(input)
  if (!result.ok) throw new Error(result.error.message)
  return result.intent
}

function errorCode(input: ToolIntentPreparationInput) {
  const result = prepareToolIntent(input)
  if (result.ok) throw new Error('本次准备应被拒绝')
  return result.error.code
}

describe('固定工具 intent', () => {
  test('以变换后的冻结参数解析实际效果和目标，保留真实来源和固定注册', () => {
    const f = fixture()
    const finalArguments = { action: 'write', target: 'after' }
    const resolvedTarget = { namespace: 'counter', resourceId: 'new' }
    f.resolveAction.mockImplementation((descriptor, args, context) => {
      expect(descriptor).toBe(f.registration.descriptor)
      expect(args).toEqual(finalArguments)
      expect(args).not.toBe(finalArguments)
      expect(Object.isFrozen(args)).toBe(true)
      expect(context.resources.references[0]?.resourceId).toBe('before')
      return { effects: ['write'], resources: [resolvedTarget] }
    })

    const intent = prepare({ ...f.input, finalArguments })
    expect(intent.origin).toEqual({
      source: 'external-mcp',
      clientId: 'client-1',
      auditId: 'audit-1',
    })
    expect(intent.invocationId).toBe(f.request.invocationId)
    expect(f.resolveAction.mock.calls[0]?.[1]).toBe(intent.arguments)
    expect(f.resolveAction.mock.calls[0]?.[2]).toBe(intent.context)
    expect(intent.descriptor).toBe(f.registration.descriptor)
    expect(intent.effects).toEqual(['write'])
    expect(intent.context).not.toHaveProperty('signal')
    expect(intent.context).not.toHaveProperty('clientId')
    expect(intent.context.authorization.scopeId).toBe('authorization-scope')
    expect(intent.context.resources.scopeId).toBe('resource-scope')
    expect(intent.descriptor.scopeId).toBe('catalog-scope')
    expect(Object.isFrozen(intent)).toBe(true)
    expect(Object.isFrozen(intent.resources[0])).toBe(true)
    expect(Object.isFrozen(intent.context.budget.limits)).toBe(true)
    expect(Object.isFrozen(intent.limits)).toBe(true)

    finalArguments.target = 'mutated'
    resolvedTarget.resourceId = 'mutated'
    f.context.principal.subjectId = 'mutated'
    f.context.budget.limits.maxToolCalls = 2
    f.request.limits.maxArgumentsBytes = 1
    expect(intent.arguments).toEqual({ action: 'write', target: 'after' })
    expect(intent.resources).toEqual([
      { namespace: 'counter', resourceId: 'new' },
    ])
    expect(intent.context.principal.subjectId).toBe('subject-1')
    expect(intent.context.budget.limits.maxToolCalls).toBe(4)
    expect(intent.limits.maxArgumentsBytes).toBe(100_000)
    expect(f.execute).not.toHaveBeenCalled()
  })

  test('摘要固定键序、数组顺序和 UTF-8 编码，重排对象键不影响摘要', () => {
    const f = fixture()
    const first = {
      z: { b: 2, a: 'a' },
      '2': '雪',
      '10': '十',
      a: [true, null, '😀'],
    }
    const reordered = {
      a: [true, null, '😀'],
      '10': '十',
      '2': '雪',
      z: { a: 'a', b: 2 },
    }
    const firstIntent = prepare({ ...f.input, finalArguments: first })
    const reorderedIntent = prepare({ ...f.input, finalArguments: reordered })
    expect(firstIntent.argumentsDigest).toBe(
      'sha256:v1:8ea05c8472e34a2c29953aa3d3be1b926b37a7f918f7064c76d07073ae044f44',
    )
    expect(reorderedIntent.argumentsDigest).toBe(firstIntent.argumentsDigest)
    expect(reorderedIntent.revision).not.toBe(firstIntent.revision)
    const reorderedArray = prepare({
      ...f.input,
      finalArguments: { ...reordered, a: [null, true, '😀'] },
    })
    expect(reorderedArray.argumentsDigest).not.toBe(firstIntent.argumentsDigest)
  })

  test('摘要绑定 Schema 版本，目标或参数变回原值仍取得新 intent 版本', () => {
    const f = fixture()
    const first = prepare(f.input)
    f.resolveAction.mockImplementation(() => ({
      effects: ['read'],
      resources: [{ namespace: 'counter', resourceId: 'different' }],
    }))
    const differentTarget = prepare(f.input)
    expect(differentTarget.argumentsDigest).toBe(first.argumentsDigest)
    expect(differentTarget.revision).not.toBe(first.revision)
    expect(
      prepare({ ...f.input, finalArguments: 'other' }).argumentsDigest,
    ).not.toBe(first.argumentsDigest)
    expect(prepare(f.input).revision).not.toBe(first.revision)
    const updatedSchema = fixture({ schemaVersion: 2 })
    expect(prepare(updatedSchema.input).argumentsDigest).not.toBe(
      first.argumentsDigest,
    )
  })

  test('按最终参数的紧凑 UTF-8 字节计量，刚好达到上限可通过', () => {
    const f = fixture()
    const finalArguments = { x: '雪' }
    f.request.limits.maxArgumentsBytes = 10
    expect(errorCode({ ...f.input, finalArguments })).toBe(
      'arguments-too-large',
    )
    expect(f.resolveAction).not.toHaveBeenCalled()
    f.request.limits.maxArgumentsBytes = 11
    const intent = prepare({ ...f.input, finalArguments })
    expect(intent.arguments).toEqual(finalArguments)
    f.request.limits.maxArgumentsBytes = 0
    expect(errorCode({ ...f.input, finalArguments: null })).toBe(
      'arguments-too-large',
    )
  })

  test('深层合法参数的摘要不依赖递归序列化', () => {
    const f = fixture()
    let nested: ToolExecutionRequest['arguments'] = null
    for (let depth = 0; depth < 5_000; depth++) nested = [nested]
    expect(
      prepare({ ...f.input, finalArguments: nested }).argumentsDigest,
    ).toMatch(/^sha256:v1:[a-f0-9]{64}$/)
  })

  test('共享子树按每次出现计量并沿用规范摘要', () => {
    const f = fixture()
    const shared = { 雪: ['引号"\n😀', '\uD800', 1e-8, true, null] }
    const finalArguments = { first: shared, second: shared }
    const encoded = JSON.stringify(finalArguments)
    const bytes = new TextEncoder().encode(encoded).byteLength
    f.request.limits.maxArgumentsBytes = bytes - 1
    expect(errorCode({ ...f.input, finalArguments })).toBe(
      'arguments-too-large',
    )
    expect(f.resolveAction).not.toHaveBeenCalled()
    f.request.limits.maxArgumentsBytes = bytes
    const exact = prepare({ ...f.input, finalArguments })
    const unshared = prepare({
      ...f.input,
      finalArguments: JSON.parse(encoded),
    })
    expect(exact.argumentsDigest).toBe(unshared.argumentsDigest)
    expect(exact.arguments).toEqual(finalArguments)
  })

  test('根据精确注册 scope、引用版本及撤销状态阻断准备', () => {
    const f = fixture()
    expect(
      errorCode({ ...f.input, scopeId: f.context.authorization.scopeId }),
    ).toBe('tool-unavailable')
    const badRef = {
      ...f.request,
      tool: { ...f.request.tool, revision: 'other' },
    }
    expect(errorCode({ ...f.input, request: badRef })).toBe('tool-unavailable')
    f.registration.dispose()
    f.registry.register(f.definition, { execute: f.execute })
    expect(errorCode(f.input)).toBe('tool-unavailable')
    expect(f.resolveAction).not.toHaveBeenCalled()
  })

  test('动作解析期间撤销注册也丢弃已准备内容', () => {
    const f = fixture()
    f.resolveAction.mockImplementation(() => {
      f.registration.dispose()
      return { effects: ['read'], resources: [] }
    })
    expect(errorCode(f.input)).toBe('tool-unavailable')
    expect(f.execute).not.toHaveBeenCalled()
  })

  test('错误 Schema、错误最终参数和访问器在动作解析前被拒绝', () => {
    const malformed = fixture({ inputSchema: { $ref: '#/missing' } })
    expect(errorCode(malformed.input)).toBe('invalid-schema')
    expect(malformed.resolveAction).not.toHaveBeenCalled()
    const f = fixture({ inputSchema: { type: 'integer' } })
    expect(errorCode({ ...f.input, finalArguments: '2' })).toBe(
      'invalid-arguments',
    )
    const getter = mock(() => 2)
    const candidate = {
      get value() {
        return getter()
      },
    }
    expect(errorCode({ ...f.input, finalArguments: candidate })).toBe(
      'invalid-arguments',
    )
    expect(getter).not.toHaveBeenCalled()
    expect(f.resolveAction).not.toHaveBeenCalled()
  })

  test('拒绝缺失、非法和异步的动作解析结果', async () => {
    const f = fixture()
    type Action = ReturnType<ToolIntentPreparationInput['resolveAction']>
    const invalidActions: unknown[] = [
      undefined,
      { effects: ['external'], resources: [] },
      { effects: [], resources: [] },
      {
        effects: ['read'],
        resources: [
          { namespace: 'counter', resourceId: 'hit', token: 'secret' },
        ],
      },
      {
        effects: ['read'],
        resources: [{ namespace: 'counter', resourceId: '' }],
      },
    ]
    for (const invalid of invalidActions) {
      f.resolveAction.mockReturnValue(invalid as Action)
      expect(errorCode(f.input)).toBe('invalid-action')
    }
    f.resolveAction.mockImplementation(() => {
      throw new Error('secret')
    })
    expect(prepareToolIntent(f.input)).toEqual({
      ok: false,
      error: {
        code: 'invalid-action',
        message: '无法解析本次工具动作的效果或资源',
      },
    })
    f.resolveAction.mockReturnValue(
      Promise.reject(new Error('不应成为未处理拒绝')) as unknown as Action,
    )
    expect(errorCode(f.input)).toBe('invalid-action')
    await Promise.resolve()
    expect(f.execute).not.toHaveBeenCalled()
  })
})

describe('来源、期限与取消', () => {
  const turn = {
    threadId: 'child-thread',
    turnId: 'child-turn',
    agentInstanceId: 'agent-1',
  }
  const lineage: TurnExecutionLineage = {
    type: 'delegation',
    delegationId: 'delegate-1',
    parentThreadId: 'parent-thread',
    parentTurnId: 'parent-turn',
    parentItemId: 'parent-item',
    parentInvocationId: 'parent-invocation',
  }

  test('模型及确定性入口捕获同一个真实 Turn 和父委派，保留模型 step 关联', () => {
    const f = fixture()
    const context = {
      ...f.context,
      execution: { ...turn },
      lineage: { ...lineage },
    }
    const task: ToolExecutionRequest<'tool-task'> = {
      ...f.request,
      source: 'tool-task',
      context,
      turn,
      lineage,
      itemId: 'item-1',
    }
    expect(prepare({ ...f.input, request: task }).origin).toEqual({
      source: 'tool-task',
      turn,
      lineage,
      itemId: 'item-1',
    })
    const call = {
      modelRequestId: 'model-1',
      attempt: 2,
      purpose: { type: 'step' as const, step: 3 },
    }
    const model: ToolExecutionRequest<'model'> = {
      ...task,
      source: 'model',
      call,
      modelCallId: 'model-call-1',
    }
    expect(prepare({ ...f.input, request: model }).origin).toEqual({
      source: 'model',
      turn,
      lineage,
      itemId: 'item-1',
      call,
      modelCallId: 'model-call-1',
    })
    const root = { type: 'root' as const }
    expect(
      prepare({
        ...f.input,
        request: {
          ...task,
          lineage: root,
          context: { ...context, lineage: root },
        },
      }).origin,
    ).toEqual({ source: 'tool-task', turn, lineage: root, itemId: 'item-1' })
  })

  test('拒绝错配 Turn、父工具身份和非正常模型 step', () => {
    const f = fixture()
    const context = { ...f.context, execution: turn, lineage }
    const task: ToolExecutionRequest<'tool-task'> = {
      ...f.request,
      source: 'tool-task',
      context,
      turn,
      lineage,
      itemId: 'item-1',
    }
    expect(
      errorCode({
        ...f.input,
        request: { ...task, turn: { ...turn, agentInstanceId: 'another' } },
      }),
    ).toBe('invalid-context')
    expect(
      errorCode({
        ...f.input,
        request: {
          ...task,
          lineage: { ...lineage, parentInvocationId: 'another' },
        },
      }),
    ).toBe('invalid-context')
    const invalidCall = {
      modelRequestId: 'model-1',
      attempt: 0,
      purpose: { type: 'step' as const, step: 1 },
    }
    expect(
      errorCode({
        ...f.input,
        request: {
          ...task,
          source: 'model',
          call: invalidCall,
          modelCallId: 'call-1',
        },
      }),
    ).toBe('invalid-context')
    expect(f.resolveAction).not.toHaveBeenCalled()
  })

  test('独立 MCP 不能带活动 Turn，未投影的字段保持隔离', () => {
    const f = fixture()
    const withTurn = {
      ...f.request,
      context: { ...f.context, execution: turn, lineage },
    }
    expect(
      errorCode({
        ...f.input,
        request: withTurn as unknown as ToolExecutionRequest,
      }),
    ).toBe('invalid-context')
    const getter = mock(() => 'secret')
    const context = {
      ...f.context,
      get secret() {
        return getter()
      },
    }
    const request = {
      ...f.request,
      context,
      get arguments(): never {
        throw new Error('原参数不应再读')
      },
    }
    expect(prepare({ ...f.input, request }).context).not.toHaveProperty(
      'secret',
    )
    expect(getter).not.toHaveBeenCalled()
  })

  test('只读已声明的数据字段，拒绝授权字段访问器和宽松容量', () => {
    const f = fixture()
    const getter = mock(() => f.context.authorization)
    const context = {
      ...f.context,
      get authorization() {
        return getter()
      },
    }
    expect(errorCode({ ...f.input, request: { ...f.request, context } })).toBe(
      'invalid-context',
    )
    expect(getter).not.toHaveBeenCalled()
    f.request.limits.maxResultBytes = -1
    expect(errorCode(f.input)).toBe('invalid-context')
    expect(f.resolveAction).not.toHaveBeenCalled()
  })

  test('截止时间取原调用、上下文和注册超时的最小值，超时从原接纳计起', () => {
    const f = fixture()
    expect(prepare(f.input).deadlineAt).toBe(150)
    expect(
      prepare({ ...f.input, request: { ...f.request, deadlineAt: 130 } })
        .deadlineAt,
    ).toBe(130)
    const context = { ...f.context, deadlineAt: 120 }
    expect(
      prepare({ ...f.input, request: { ...f.request, context } }).deadlineAt,
    ).toBe(120)
    expect(errorCode({ ...f.input, now: () => 150 })).toBe('deadline-exceeded')
  })

  test('动作解析结束时重新检查 deadline，过期丢弃 intent', () => {
    const f = fixture()
    let now = 149
    f.resolveAction.mockImplementation(() => {
      now = 150
      return { effects: ['read'], resources: [] }
    })
    expect(errorCode({ ...f.input, now: () => now })).toBe('deadline-exceeded')
    expect(f.execute).not.toHaveBeenCalled()
  })

  test.each(['controller', 'contextController'] as const)(
    '提前取消 %s 后停止准备',
    (controller) => {
      const f = fixture()
      f[controller].abort()
      expect(errorCode(f.input)).toBe('cancelled')
      expect(f.resolveAction).not.toHaveBeenCalled()
    },
  )

  test('动作解析触发的取消也不会生成 intent', () => {
    const f = fixture()
    f.resolveAction.mockImplementation(() => {
      f.controller.abort()
      return { effects: ['read'], resources: [] }
    })
    expect(errorCode(f.input)).toBe('cancelled')
    expect(f.execute).not.toHaveBeenCalled()
  })
})
