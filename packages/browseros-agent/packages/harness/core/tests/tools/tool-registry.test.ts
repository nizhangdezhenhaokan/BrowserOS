import { describe, expect, mock, test } from 'bun:test'
import type {
  ToolDescriptor,
  ToolEffect,
  ToolInvocationIntent,
  ToolOutput,
} from '@browseros/harness-core-api/ports/tool-executor'
import {
  createToolRegistry,
  type ToolImplementation,
  type ToolRegistrationDefinition,
} from '../../src/tools/tool-registry'

/** 每项注册使用独立的可变输入，便于核对目录保存的副本。 */
function definition() {
  return {
    toolName: 'counter',
    revision: 'counter-v1',
    namespace: 'test',
    ownerId: 'fake-owner',
    scopeId: 'tools-scope',
    schemaVersion: 1,
    description: '返回计数',
    inputSchema: {
      type: 'object',
      properties: { amount: { type: 'integer' } },
    },
    outputSchema: { type: 'number' },
    effects: ['read'] as [ToolEffect, ...ToolEffect[]],
    requiredCapabilities: ['counter.read'],
    timeoutMs: 5000,
    concurrencyKey: null,
    idempotency: 'none' as const,
  } satisfies ToolRegistrationDefinition
}

const output: ToolOutput = {
  value: 1,
  modelContent: [],
  artifactIds: [],
  delegation: null,
  effects: { coverage: 'complete', resources: [] },
}

/** 可独立观察真实进入工具实现与 owner 清理的次数。 */
function fakeTool() {
  return {
    execute: mock(
      async (_intent: ToolInvocationIntent, _signal: AbortSignal) => output,
    ),
    dispose: mock(() => {}),
  }
}

/** 构造可信输入形状，供测试直接调用借用的执行面。 */
function intent(descriptor: ToolDescriptor): ToolInvocationIntent {
  const deadlineAt = 1000
  return {
    invocationId: 'invocation-1',
    revision: 'intent-1',
    origin: {
      source: 'external-mcp',
      clientId: 'test-client',
      auditId: 'test-audit',
    },
    context: {
      hostEpoch: 'host-1',
      principal: { profileId: 'profile-1', subjectId: 'test-subject' },
      authorization: {
        scopeId: 'authorization-scope',
        policyRevision: 'p1',
        readOnly: true,
      },
      budget: {
        accountId: 'budget-1',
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
      resources: { scopeId: 'resource-scope', workspace: null, references: [] },
      deadlineAt,
    },
    descriptor,
    arguments: { amount: 1 },
    argumentsDigest: 'test-digest',
    effects: ['read'],
    resources: [],
    deadlineAt,
    limits: {
      maxArgumentsBytes: 256,
      maxResultBytes: 256,
      maxModelContentBytes: 128,
      maxArtifacts: 0,
      maxResourceEffects: 0,
    },
  }
}

describe('静态工具注册', () => {
  test('名称返回纯描述，固定引用解析执行面，查找本身无工具调用', async () => {
    const registry = createToolRegistry()
    const data = definition()
    const implementation = fakeTool()
    const { descriptor } = registry.register(data, implementation)
    const visible = registry.find(data.scopeId, data.toolName)
    expect(visible).toBe(descriptor)
    expect(descriptor).toMatchObject({
      ownerId: data.ownerId,
      scopeId: data.scopeId,
      reference: { toolName: data.toolName, revision: data.revision },
    })
    expect(descriptor.reference.registrationId).not.toBe('')
    expect(visible).not.toHaveProperty('execute')

    const tool = registry.resolve(data.scopeId, { ...descriptor.reference })
    if (!tool) throw new Error('应解析到原注册')
    expect(tool.descriptor).toBe(descriptor)
    expect(tool).not.toHaveProperty('dispose')
    expect(implementation.execute).not.toHaveBeenCalled()
    expect(implementation.dispose).not.toHaveBeenCalled()

    const invocation = intent(descriptor)
    const signal = new AbortController().signal
    expect(await tool.execute(invocation, signal)).toBe(output)
    expect(implementation.execute).toHaveBeenCalledTimes(1)
    expect(implementation.execute).toHaveBeenCalledWith(invocation, signal)
  })

  test('重复名称在同 scope 内冲突，拒绝后继续返回原条目', () => {
    const registry = createToolRegistry()
    const data = definition()
    const implementation = fakeTool()
    const { descriptor } = registry.register(data, implementation)
    expect(() => registry.register(data, implementation)).toThrow('重复注册')
    expect(() =>
      registry.register(
        {
          ...data,
          namespace: 'another-namespace',
          ownerId: 'another-owner',
          revision: 'counter-v2',
        },
        fakeTool(),
      ),
    ).toThrow('重复注册')
    expect(
      registry.resolve(data.scopeId, descriptor.reference)?.descriptor,
    ).toBe(descriptor)
    expect(implementation.execute).not.toHaveBeenCalled()
    expect(implementation.dispose).not.toHaveBeenCalled()
  })

  test('分别核对精确 scope、名称、身份和版本，独立注册表也不会接收旧引用', () => {
    const registry = createToolRegistry()
    const data = definition()
    const { descriptor } = registry.register(data, fakeTool())
    const otherScope = registry.register(
      { ...data, scopeId: 'other-scope' },
      fakeTool(),
    )
    const otherName = registry.register(
      { ...data, toolName: 'other-tool' },
      fakeTool(),
    )
    const reference = descriptor.reference

    expect(registry.find('other-scope', data.toolName)).toBe(
      otherScope.descriptor,
    )
    expect(registry.find('missing', data.toolName)).toBeUndefined()
    expect(registry.find(data.scopeId, 'missing')).toBeUndefined()
    expect(registry.resolve('other-scope', reference)).toBeUndefined()
    expect(
      registry.resolve(data.scopeId, { ...reference, toolName: 'other-tool' }),
    ).toBeUndefined()
    expect(
      registry.resolve(data.scopeId, { ...reference, revision: 'counter-v2' }),
    ).toBeUndefined()
    expect(
      registry.resolve(data.scopeId, {
        ...reference,
        registrationId: otherName.descriptor.reference.registrationId,
      }),
    ).toBeUndefined()

    const independent = createToolRegistry()
    independent.register(data, fakeTool())
    expect(independent.resolve(data.scopeId, reference)).toBeUndefined()
  })

  test('稳定注册跨 Host 恢复精确版本，并拒绝本注册表重用已释放版本', () => {
    const data = definition()
    const key = 'durable-reader'
    const before = createToolRegistry()
    const first = before.register(data, fakeTool(), key)
    const reference = first.descriptor.reference
    first.dispose()
    expect(() => before.register(data, fakeTool(), key)).toThrow('已签发')
    const nextVersion = before.register(
      { ...data, revision: 'new-version' },
      fakeTool(),
      key,
    )
    expect(nextVersion.descriptor.reference.registrationId).not.toBe(
      reference.registrationId,
    )
    expect(before.resolve(data.scopeId, reference)).toBeUndefined()
    const reopened = createToolRegistry()
    const restored = reopened.register(data, fakeTool(), key)
    expect(restored.descriptor.reference).toEqual(reference)
    expect(reopened.resolve(data.scopeId, reference)?.descriptor).toBe(
      restored.descriptor,
    )
    expect(reopened.resolve('other-scope', reference)).toBeUndefined()
  })

  test.each(['counter-v1', 'counter-v2'])(
    '释放后同名重注册（%s）保留新身份，旧句柄重复释放无效',
    async (revision) => {
      const registry = createToolRegistry()
      const data = definition()
      const firstImpl = fakeTool()
      const first = registry.register(data, firstImpl)
      const borrowed = registry.resolve(
        data.scopeId,
        first.descriptor.reference,
      )
      if (!borrowed) throw new Error('应解析到原注册')

      first.dispose()
      expect(registry.find(data.scopeId, data.toolName)).toBeUndefined()
      expect(
        registry.resolve(data.scopeId, first.descriptor.reference),
      ).toBeUndefined()
      const replacement = registry.register({ ...data, revision }, fakeTool())
      first.dispose()
      expect(replacement.descriptor.reference.registrationId).not.toBe(
        first.descriptor.reference.registrationId,
      )
      expect(
        registry.resolve(data.scopeId, first.descriptor.reference),
      ).toBeUndefined()
      expect(
        registry.resolve(data.scopeId, replacement.descriptor.reference)
          ?.descriptor,
      ).toBe(replacement.descriptor)
      await expect(
        borrowed.execute(
          intent(first.descriptor),
          new AbortController().signal,
        ),
      ).rejects.toThrow('已释放')
      expect(firstImpl.execute).not.toHaveBeenCalled()
      expect(firstImpl.dispose).not.toHaveBeenCalled()
    },
  )

  test('单次释放只影响该条注册，已进入工具的调用仍可完成', async () => {
    const registry = createToolRegistry()
    const data = definition()
    const pending = Promise.withResolvers<ToolOutput>()
    const implementation = fakeTool()
    implementation.execute.mockImplementation(() => pending.promise)
    const first = registry.register(data, implementation)
    const sibling = registry.register(
      { ...data, toolName: 'sibling' },
      fakeTool(),
    )
    const tool = registry.resolve(data.scopeId, first.descriptor.reference)
    if (!tool) throw new Error('应解析到原注册')
    const signal = new AbortController().signal
    const running = tool.execute(intent(first.descriptor), signal)
    first.dispose()

    expect(registry.find(data.scopeId, 'sibling')).toBe(sibling.descriptor)
    expect(
      registry.resolve(data.scopeId, first.descriptor.reference),
    ).toBeUndefined()
    pending.resolve(output)
    expect(await running).toBe(output)
    expect(implementation.execute).toHaveBeenCalledTimes(1)
    expect(implementation.dispose).not.toHaveBeenCalled()
    expect(signal.aborted).toBe(false)
  })

  test('冻结目录副本，保留已捕获实现的方法和实例 this', async () => {
    class Counter implements ToolImplementation {
      #count = 0

      async execute() {
        return { ...output, value: ++this.#count }
      }
    }

    const registry = createToolRegistry()
    const data = definition()
    const implementation = new Counter()
    const { descriptor } = registry.register(data, implementation)
    data.inputSchema.properties.amount.type = 'string'
    data.effects[0] = 'write'
    data.requiredCapabilities[0] = 'counter.write'
    data.scopeId = 'unrelated'
    implementation.execute = async () => ({ ...output, value: 99 })

    expect(descriptor.inputSchema).toEqual({
      type: 'object',
      properties: { amount: { type: 'integer' } },
    })
    expect(descriptor.effects).toEqual(['read'])
    expect(descriptor.requiredCapabilities).toEqual(['counter.read'])
    expect(Object.isFrozen(descriptor)).toBe(true)
    expect(Object.isFrozen(descriptor.reference)).toBe(true)
    expect(Object.isFrozen(descriptor.inputSchema.properties)).toBe(true)
    expect(Object.isFrozen(descriptor.effects)).toBe(true)
    expect(Object.isFrozen(data.inputSchema)).toBe(false)
    const tool = registry.resolve(descriptor.scopeId, descriptor.reference)
    if (!tool) throw new Error('应解析到原注册')
    expect(
      (await tool.execute(intent(descriptor), new AbortController().signal))
        .value,
    ).toBe(1)
  })

  test('拒绝无效注册内容和访问器，失败不会预占条目', () => {
    const registry = createToolRegistry()
    const data = definition()
    const implementation = fakeTool()
    const getter = mock(() => implementation.execute)
    const schemaGetter = mock(() => 'integer')
    const badSchema = {
      get type() {
        return schemaGetter()
      },
    }
    const badImplementation = {
      get execute() {
        return getter()
      },
    }

    expect(() =>
      registry.register({ ...data, ownerId: '' }, implementation),
    ).toThrow()
    expect(() =>
      registry.register({ ...data, schemaVersion: 1.5 }, implementation),
    ).toThrow()
    expect(() =>
      registry.register({ ...data, timeoutMs: 0 }, implementation),
    ).toThrow()
    expect(() =>
      registry.register({ ...data, inputSchema: badSchema }, implementation),
    ).toThrow()
    expect(() => registry.register(data, badImplementation)).toThrow()
    expect(schemaGetter).not.toHaveBeenCalled()
    expect(getter).not.toHaveBeenCalled()
    expect(registry.find(data.scopeId, data.toolName)).toBeUndefined()

    const { descriptor } = registry.register(data, implementation)
    const readRevision = mock(() => data.revision)
    const malformed = {
      ...descriptor.reference,
      get revision() {
        return readRevision()
      },
    }
    expect(registry.resolve(data.scopeId, malformed)).toBeUndefined()
    expect(readRevision).not.toHaveBeenCalled()
    expect(
      registry.resolve(data.scopeId, descriptor.reference)?.descriptor,
    ).toBe(descriptor)
  })
})
