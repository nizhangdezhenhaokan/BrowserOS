import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { defineStaticPlugin } from '../src/loader/static-plugins'
import { startPluginRuntime } from '../src/plugin-manager/plugin-runtime'
import {
  createProbeFixture,
  probeInstance,
  verifyMissingDependency,
  verifyScopeDisposal,
  verifyServiceIsolation,
  verifyStartupRollback,
} from './fixtures/probe-plugins'

test('单独卸载工具、监听器及异步资源，仅清理对应实例', verifyScopeDisposal)
test('Cordis 服务按作用域隔离并拒绝跨域依赖', verifyServiceIsolation)
test(
  '启动失败后等待异步回滚，全部资源可在同一注册表重新申请',
  verifyStartupRollback,
)

// 配置与静态表先验证整批输入，后面的无效项不应触发前一插件的 apply。
test.each([
  { ...probeInstance('b', 'right'), id: '../external/plugin' },
  { ...probeInstance('b', 'right'), config: { name: 'unexpected' } },
  probeInstance('a', 'right'),
])('拒绝未知入口、无效配置和重复实例 %#', async (invalid) => {
  const f = createProbeFixture()
  await assert.rejects(
    startPluginRuntime({
      catalog: [f.probe],
      plugins: [probeInstance('a', 'left'), invalid],
      toolRegistry: f.registry,
    }),
  )
  assert.deepEqual(f.applied, [])
})

test('必需服务未就绪时启动失败，并回收已启动的实例', verifyMissingDependency)

test('卸载与关闭并发时，每份资源只释放一次', async () => {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const f = createProbeFixture(async () => {
    entered.resolve()
    await release.promise
  })
  const runtime = await f.start([probeInstance('a', 'left')])
  const unload = runtime.unload('a')
  await entered.promise
  let closed = false
  const close = runtime.close().then(() => {
    closed = true
  })
  try {
    await Bun.sleep(0)
    assert.equal(closed, false)
  } finally {
    release.resolve()
    await Promise.all([unload, close])
  }
  await runtime.close()
  assert.deepEqual(f.released, ['a'])
  assert.equal(f.registry.find('left', 'counter'), undefined)
})

test('异步清理抛错时关闭明确失败，其余实例仍完成释放', async () => {
  const f = createProbeFixture(async (owner) => {
    if (owner === 'b') throw new Error('测试释放故障')
  })
  const runtime = await f.start([
    probeInstance('a', 'left'),
    probeInstance('b', 'right'),
  ])
  await assert.rejects(runtime.close(), /资源释放失败/)
  await assert.rejects(runtime.close(), /资源释放失败/)
  assert.equal(f.registry.find('left', 'counter'), undefined)
  assert.equal(f.registry.find('right', 'counter'), undefined)
  assert.deepEqual(f.released, ['a'])
  assert.deepEqual(f.dispatch(), [])
})

test('后续插件撤销已加载服务时，启动失败并清理全部实例', async () => {
  const f = createProbeFixture()
  let revoke: (() => void) | undefined
  const provider = defineStaticPlugin({
    id: 'provider',
    schema: { parse: () => null },
    apply(ctx) {
      revoke = ctx.provide('harnessProbeValue', 'value')
    },
  })
  const consumer = defineStaticPlugin({
    id: 'consumer',
    inject: ['harnessProbeValue'],
    schema: { parse: () => null },
    apply() {},
  })
  const revoker = defineStaticPlugin({
    id: 'revoker',
    schema: { parse: () => null },
    apply() {
      revoke?.()
    },
  })
  await assert.rejects(
    startPluginRuntime({
      toolRegistry: f.registry,
      catalog: [f.probe, provider, consumer, revoker],
      plugins: [
        probeInstance('a', 'left'),
        ...['provider', 'consumer', 'revoker'].map((id) => ({
          id,
          ownerId: id,
          scopeId: 'left',
          config: null,
        })),
      ],
    }),
    /依赖在启动期间失效/,
  )
  assert.deepEqual(f.released, ['a'])
  assert.equal(f.registry.find('left', 'counter'), undefined)
})
