import { expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import { outlineDefinition } from '@browseros/harness-browser/tools/page-outline'
import { outlinePlugin } from '@browseros/harness-bundle/optional-plugins'
import { createHookRegistry } from '@browseros/harness-core/hooks/hook-registry'
import { createToolRegistry } from '@browseros/harness-core/tools/tool-registry'
import type {
  ToolDescriptor,
  ToolInvocationIntent,
  ToolOutput,
} from '@browseros/harness-core-api/ports/tool-executor'
import {
  checkPluginDependencies,
  createOptionalTool,
} from '../src/catalog/plugin-lifecycle'
import { mountOptionalTool } from '../src/plugins/optional-tool'

test('本地可信依赖按拓扑校验，拒绝重复、环、未满足的依赖和不兼容 API', () => {
  const parent = {
    ...outlinePlugin,
    pluginId: 'parent',
    requires: [outlinePlugin.pluginId],
  }
  const a = [parent, outlinePlugin]
  expect([
    ...checkPluginDependencies(a, new Set(['browser.snapshot'])),
  ]).toEqual([
    [outlinePlugin.pluginId, true],
    ['parent', true],
  ])
  expect([...checkPluginDependencies(a, new Set()).values()]).toEqual([
    false,
    false,
  ])
  expect(() => checkPluginDependencies([...a, parent], new Set())).toThrow(
    '重复',
  )
  expect(() =>
    checkPluginDependencies(
      [parent, { ...outlinePlugin, requires: ['missing', 'parent'] }],
      new Set(),
    ),
  ).toThrow('成环')
  expect(
    checkPluginDependencies(
      [{ ...outlinePlugin, apiVersion: 2 }],
      new Set(['browser.snapshot']),
    ).get(outlinePlugin.pluginId),
  ).toBe(false)
})

function intent(descriptor: ToolDescriptor): ToolInvocationIntent {
  const deadlineAt = Date.now() + 10000
  return {
    invocationId: 'isolated',
    revision: '1',
    origin: { source: 'external-mcp', clientId: 'test', auditId: 'audit' },
    context: {
      hostEpoch: 'host',
      principal: { profileId: 'profile', subjectId: 'caller' },
      authorization: {
        scopeId: 'caller-scope',
        policyRevision: '1',
        readOnly: true,
      },
      budget: {
        accountId: 'budget',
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
      resources: { scopeId: 'resources', workspace: null, references: [] },
      deadlineAt,
    },
    descriptor,
    arguments: {},
    argumentsDigest: 'fixture',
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

for (const mode of ['static', 'cordis']) {
  test(`${mode} 先撤销可见性与新调用，延迟后端及 Hook 真退出后才释放原注册`, async () => {
    const registry = createToolRegistry()
    const pending = Promise.withResolvers<ToolOutput>()
    const hook = Promise.withResolvers<void>()
    const retiring = Promise.withResolvers<void>()
    const updates: boolean[] = []
    const hooks = createHookRegistry({
      hostEpoch: 'host',
      maxRegistrations: 2,
      maxPendingObservers: 2,
    })
    let count = 0
    const instance = createOptionalTool({
      ...(mode === 'cordis' && { mount: mountOptionalTool }),
      registry,
      hooks: {
        ...hooks,
        async retireOwner(owner) {
          const resume = await hooks.retireOwner(owner)
          retiring.resolve()
          await hook.promise
          return resume
        },
      },
      manifest: outlinePlugin,
      definition: outlineDefinition,
      create: () => ({
        async execute() {
          count++
          return pending.promise
        },
      }),
      valid: () => true,
      changed() {},
      publish: (item) => updates.push(!!item),
    })
    await instance.apply(true, true)
    const old = instance.selected()
    assert(old)
    const leased = registry.resolve(old.scopeId, old.reference)
    assert(leased)
    const signal = new AbortController().signal
    const job = leased.execute(intent(leased.descriptor), signal)
    expect(count).toBe(1)
    instance.stop()
    expect(updates).toEqual([true, false])
    expect(instance.selected()).toBeUndefined()
    await assert.rejects(
      leased.execute(intent(leased.descriptor), signal),
      /撤下/,
    )
    expect(count).toBe(1)
    await assert.rejects(instance.apply(true, true), /尚未退出/)
    let drained = false
    const done = instance.drain().then(() => {
      drained = true
    })
    await Bun.sleep(10)
    expect(leased.lifetime.aborted).toBe(false)
    expect(drained).toBe(false)
    pending.reject(new Error('后端已结算'))
    await assert.rejects(job, /已结算/)
    await retiring.promise
    expect(instance.state().phase).toBe('draining')
    expect(leased.lifetime.aborted).toBe(false)
    hook.resolve()
    await done
    expect(leased.lifetime.aborted).toBe(true)
    expect(instance.state().phase).toBe('disabled')
    await instance.apply(true, true)
    expect(instance.selected()?.reference).not.toEqual(old.reference)
    expect(registry.resolve(old.scopeId, old.reference)).toBeUndefined()
    instance.stop()
    await instance.drain()
    expect(updates).toEqual([true, false, true, false])
  })
  test(`${mode} 发布失败回收本次新增实例，旧实例不会复活`, async () => {
    const registry = createToolRegistry()
    let lifetime: AbortSignal | undefined
    const instance = createOptionalTool({
      ...(mode === 'cordis' && { mount: mountOptionalTool }),
      registry,
      manifest: outlinePlugin,
      definition: outlineDefinition,
      create: () => ({
        async execute() {
          throw new Error('不可达')
        },
      }),
      valid: () => true,
      changed() {},
      publish(item) {
        const tool = item?.tools[0]
        assert(tool)
        lifetime = registry.resolve(tool.scopeId, tool.reference)?.lifetime
        throw new Error('拒绝发布')
      },
    })
    await instance.apply(true, true)
    expect(lifetime?.aborted).toBe(true)
    expect(instance.state().phase).toBe('failed')
    expect(instance.selected()).toBeUndefined()
    await instance.drain()
  })
}
