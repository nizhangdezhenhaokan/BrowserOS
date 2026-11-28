import { expect, test } from 'bun:test'
import { createHookRegistry } from '@browseros/harness-core/hooks/hook-registry'
import { registerPluginHook } from '../src/bindings/hook-registration'
import { defineStaticPlugin } from '../src/loader/static-plugins'
import { startPluginRuntime } from '../src/plugin-manager/plugin-runtime'
import { HOOK_REGISTRY_SERVICE } from '../src/services/hook-registry-service'

const definition = {
  hookName: 'tool/before-execute' as const,
  handlerId: 'counter',
  profileId: 'profile',
  priority: 0,
  timeoutMs: 100,
  capabilities: [],
}
const instance = {
  id: 'hooks',
  ownerId: 'hook-owner',
  scopeId: 'tools',
  config: null,
}

test.each(['hook-owner', 'provider-owner'])(
  '卸载 %s 在释放任何 Fiber 资源前等待原 Turn，包含依赖连带卸载',
  async (ownerId) => {
    const hooks = createHookRegistry({
      hostEpoch: 'host',
      maxRegistrations: 4,
      maxPendingObservers: 1,
    })
    const released: string[] = []
    const provider = defineStaticPlugin({
      id: 'provider',
      schema: { parse: () => null },
      apply(ctx) {
        ctx.provide('hookProbe', true)
        ctx.effect(() => () => {
          released.push('provider')
        })
      },
    })
    const plugin = defineStaticPlugin({
      id: 'hooks',
      schema: { parse: () => null },
      inject: [HOOK_REGISTRY_SERVICE, 'hookProbe'],
      apply(ctx, _config, owner) {
        registerPluginHook(
          ctx,
          owner,
          definition,
          ({ arguments: value }) => value,
        )
        ctx.effect(() => () => {
          released.push('hooks')
        })
      },
    })
    const runtime = await startPluginRuntime({
      hookRegistry: hooks,
      catalog: [provider, plugin],
      plugins: [
        {
          id: 'provider',
          ownerId: 'provider-owner',
          scopeId: 'tools',
          config: null,
        },
        instance,
      ],
    })
    const snapshot = hooks.captureTurn(new AbortController().signal)
    let done = false
    const unloading = runtime.unload(ownerId).then(() => {
      done = true
    })
    try {
      await Bun.sleep(10)
      expect(released).toEqual([])
      expect(done).toBe(false)
      expect(() => hooks.captureTurn(new AbortController().signal)).toThrow(
        '暂停',
      )
    } finally {
      snapshot.dispose()
    }
    await unloading
    expect(released).toContain('hooks')
    await runtime.close()
    expect(released.filter((value) => value === 'hooks')).toHaveLength(1)
    expect(released.filter((value) => value === 'provider')).toHaveLength(1)
  },
)

test('Hook 注册后的启动失败撤销原条目，允许同一范围重新注册', async () => {
  const hooks = createHookRegistry({
    hostEpoch: 'host',
    maxRegistrations: 1,
    maxPendingObservers: 1,
  })
  const plugin = defineStaticPlugin({
    id: 'hooks',
    schema: { parse: () => null },
    inject: [HOOK_REGISTRY_SERVICE],
    apply(ctx, _config, owner) {
      registerPluginHook(
        ctx,
        owner,
        definition,
        ({ arguments: value }) => value,
      )
      throw new Error('测试启动失败')
    },
  })
  await expect(
    startPluginRuntime({
      hookRegistry: hooks,
      catalog: [plugin],
      plugins: [instance],
    }),
  ).rejects.toThrow()
  const registration = hooks.register(
    { ...definition, ownerId: instance.ownerId, scopeId: instance.scopeId },
    ({ arguments: value }) => value,
  )
  await registration.dispose()
})
