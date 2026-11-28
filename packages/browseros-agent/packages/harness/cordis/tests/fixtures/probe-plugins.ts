import assert from 'node:assert/strict'
import { createToolRegistry } from '@browseros/harness-core/tools/tool-registry'
import type { Context } from '@deepseek-ai/cordis'
import { registerPluginTool } from '../../src/bindings/tool-registration'
import { defineStaticPlugin } from '../../src/loader/static-plugins'
import { startPluginRuntime } from '../../src/plugin-manager/plugin-runtime'
import {
  getToolRegistry,
  TOOL_REGISTRY_SERVICE,
} from '../../src/services/tool-registry-service'

declare module '@deepseek-ai/cordis' {
  interface Events {
    'harness/probe'(): void
  }
  interface Context {
    harnessProbeValue: string
  }
}

/** 配置决定是否在取得资源后模拟启动失败，供两个运行入口共用。 */
const schema = {
  parse(value: unknown) {
    if (typeof value !== 'boolean') throw new TypeError('探针需要布尔值配置')
    return value
  },
}

export function probeInstance(
  ownerId: string,
  scopeId: string,
  config = false,
) {
  return { id: 'probe', ownerId, scopeId, config }
}

export function createProbeFixture(
  waitForRelease?: (ownerId: string) => Promise<void>,
) {
  const registry = createToolRegistry()
  const applied: string[] = []
  const released: string[] = []
  const events: string[] = []
  let root: Context | undefined
  const probe = defineStaticPlugin({
    id: 'probe',
    schema,
    inject: [TOOL_REGISTRY_SERVICE],
    async apply(ctx, fail, owner) {
      assert.equal(getToolRegistry(ctx), registry)
      root = ctx.root
      applied.push(owner.ownerId)
      ctx.on('harness/probe', () => {
        events.push(owner.ownerId)
      })
      registerPluginTool(
        ctx,
        owner,
        {
          toolName: 'counter',
          revision: 'v1',
          namespace: 'test',
          schemaVersion: 1,
          description: '读取常量',
          inputSchema: { type: 'object' },
          outputSchema: { type: 'integer' },
          effects: ['read'],
          requiredCapabilities: [],
          timeoutMs: 1000,
          concurrencyKey: null,
          idempotency: 'none',
        },
        {
          execute: async () => ({
            value: 1,
            modelContent: [],
            artifactIds: [],
            delegation: null,
            effects: { coverage: 'complete', resources: [] },
          }),
        },
      )
      ctx.effect(() => async () => {
        await waitForRelease?.(owner.ownerId)
        released.push(owner.ownerId)
      })
      if (fail) throw new Error('探针已取得资源，模拟启动失败')
    },
  })
  return {
    registry,
    probe,
    applied,
    released,
    start(plugins: ReturnType<typeof probeInstance>[]) {
      return startPluginRuntime({
        catalog: [probe],
        toolRegistry: registry,
        plugins,
      })
    },
    dispatch() {
      assert.ok(root)
      events.length = 0
      root.emit('harness/probe')
      return [...events].sort()
    },
  }
}

/** 共享实际断言，确保 Windows 编译产物也会等待异步释放。 */
export async function verifyScopeDisposal() {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const f = createProbeFixture(async (owner) => {
    if (owner === 'a') {
      entered.resolve()
      await release.promise
    }
  })
  const runtime = await f.start([
    probeInstance('a', 'left'),
    probeInstance('b', 'right'),
  ])
  try {
    const left = f.registry.find('left', 'counter')
    const right = f.registry.find('right', 'counter')
    assert.equal(left?.ownerId, 'a')
    assert.equal(right?.ownerId, 'b')
    assert.ok(left && right)
    assert.notEqual(
      left.reference.registrationId,
      right.reference.registrationId,
    )
    assert.equal(f.registry.resolve('right', left.reference), undefined)
    assert.deepEqual(f.dispatch(), ['a', 'b'])
    let completed = false
    const unloaded = runtime.unload('a').then(() => {
      completed = true
    })
    await entered.promise
    await Bun.sleep(0)
    assert.equal(completed, false)
    release.resolve()
    await unloaded
    assert.equal(f.registry.find('left', 'counter'), undefined)
    assert.equal(f.registry.find('right', 'counter'), right)
    assert.deepEqual(f.dispatch(), ['b'])
  } finally {
    release.resolve()
    await runtime.close()
  }
  assert.equal(f.registry.find('right', 'counter'), undefined)
  assert.deepEqual(f.dispatch(), [])
  assert.deepEqual(f.released.sort(), ['a', 'b'])
}

export async function verifyMissingDependency() {
  const f = createProbeFixture()
  let entered = false
  const missing = defineStaticPlugin({
    id: 'missing',
    inject: ['harnessUnavailableService'],
    schema: { parse: () => null },
    apply() {
      entered = true
    },
  })
  await assert.rejects(
    startPluginRuntime({
      toolRegistry: f.registry,
      catalog: [f.probe, missing],
      plugins: [
        probeInstance('a', 'left'),
        { ...probeInstance('b', 'right'), id: 'missing' },
      ],
    }),
  )
  assert.equal(entered, false)
  assert.deepEqual(f.released, f.applied)
  assert.equal(f.registry.find('left', 'counter'), undefined)
}

/** 同名服务在不同 scope 内独立解析，跨 scope 的依赖缺失必须拒绝。 */
export async function verifyServiceIsolation() {
  const registry = createToolRegistry()
  const seen: string[] = []
  const released: string[] = []
  const provider = defineStaticPlugin({
    id: 'provider',
    schema: { parse: () => null },
    apply(ctx, _config, owner) {
      ctx.provide('harnessProbeValue', owner.scopeId)
      ctx.effect(() => () => {
        released.push(owner.ownerId)
      })
    },
  })
  const consumer = defineStaticPlugin({
    id: 'consumer',
    schema: { parse: () => null },
    inject: ['harnessProbeValue'],
    apply(ctx, _config, owner) {
      assert.equal(ctx.harnessProbeValue, owner.scopeId)
      seen.push(owner.ownerId)
    },
  })
  const options = {
    toolRegistry: registry,
    catalog: [provider, consumer],
    scopedServices: ['harnessProbeValue'],
  }
  const providerLeft = {
    id: 'provider',
    ownerId: 'pl',
    scopeId: 'left',
    config: null,
  }
  const consumerRight = {
    id: 'consumer',
    ownerId: 'cr',
    scopeId: 'right',
    config: null,
  }
  await assert.rejects(
    startPluginRuntime({
      ...options,
      plugins: [providerLeft, consumerRight],
    }),
  )
  assert.deepEqual(seen, [])
  assert.deepEqual(released, ['pl'])
  released.length = 0
  const runtime = await startPluginRuntime({
    ...options,
    plugins: [
      providerLeft,
      { id: 'provider', ownerId: 'pr', scopeId: 'right', config: null },
      { id: 'consumer', ownerId: 'cl', scopeId: 'left', config: null },
      consumerRight,
    ],
  })
  try {
    assert.deepEqual(seen, ['cl', 'cr'])
  } finally {
    await runtime.close()
  }
  assert.deepEqual(released, ['pr', 'pl'])
}

export async function verifyStartupRollback() {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const f = createProbeFixture(async (owner) => {
    if (owner === 'failed') {
      entered.resolve()
      await release.promise
    }
  })
  const first = probeInstance('first', 'left')
  const failed = probeInstance('failed', 'right', true)
  let settled = false
  const rejected = assert.rejects(f.start([first, failed])).then(() => {
    settled = true
  })
  try {
    await entered.promise
    await Bun.sleep(0)
    assert.equal(settled, false)
  } finally {
    release.resolve()
    await rejected
  }
  assert.deepEqual(f.applied, ['first', 'failed'])
  assert.deepEqual(f.released.sort(), ['failed', 'first'])
  assert.deepEqual(f.dispatch(), [])
  assert.equal(f.registry.find('left', 'counter'), undefined)
  assert.equal(f.registry.find('right', 'counter'), undefined)
  const retry = await f.start([first, { ...failed, config: false }])
  try {
    assert.deepEqual(f.dispatch(), ['failed', 'first'])
  } finally {
    await retry.close()
  }
}
