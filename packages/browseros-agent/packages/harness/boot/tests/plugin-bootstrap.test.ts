import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { defineStaticPlugin } from '@browseros/harness-cordis/loader/static-plugins'
import {
  caller,
  requireSuccess,
  withSqliteFile,
} from '../../storage/tests/fixtures/core-sqlite-harness'
import {
  loopFixture,
  modelFixture,
} from '../../storage/tests/fixtures/native-loop'
import { createCoreBootstrap } from '../src/core-bootstrap'
import { createPluginBootstrap } from '../src/plugin-bootstrap'
import {
  CORE_SERVICE,
  type CorePluginServices,
  getCoreServices,
} from '../src/plugins/core-plugin'
import { toolPlugin } from '../../storage/tests/fixtures/tool-plugin'

const closing = (timeout = 5000) => ({
  signal: new AbortController().signal,
  deadlineAt: Date.now() + timeout,
})

function owner(path: string) {
  const db = new Database(path, { readonly: true })
  try {
    return db.query('SELECT host_epoch FROM harness_host_ownership').get()
  } finally {
    db.close()
  }
}

test('同一 Core 服务只构造一次，执行排空、插件释放和 SQLite 关闭依次完成', async () => {
  await withSqliteFile(async (path) => {
    const executing = Promise.withResolvers<void>()
    const finishModel = Promise.withResolvers<void>()
    const disposing = Promise.withResolvers<void>()
    const finishDisposal = Promise.withResolvers<void>()
    const fixture = loopFixture(
      path,
      modelFixture({
        onExecute: () => executing.resolve(),
        beforeStep: () => finishModel.promise,
        finished: finishModel.promise,
      }),
      false,
      undefined,
      'native-loop-sqlite',
      'plugin',
    )
    const tool = toolPlugin(fixture)
    let services: CorePluginServices | undefined
    let released = false
    let driverFactories = 0
    const tools = fixture.options.tools
    if (!tools) throw new Error('测试需要工具装配')
    const config = {
      ...fixture.options,
      tools: {
        ...tools,
        createDrivers(...args: Parameters<typeof tools.createDrivers>) {
          driverFactories++
          return tools.createDrivers(...args)
        },
      },
    }
    const consumer = defineStaticPlugin({
      id: 'consumer',
      inject: [CORE_SERVICE],
      schema: { parse: () => null },
      apply(ctx) {
        services = getCoreServices(ctx)
        ctx.effect(() => async () => {
          disposing.resolve()
          await finishDisposal.promise
          released = true
        })
      },
    })
    const boot = await createPluginBootstrap(config, {
      ...tool,
      catalog: [...tool.catalog, consumer],
      afterCore: [
        { id: 'consumer', ownerId: 'consumer', scopeId: 'host', config: null },
      ],
    })
    try {
      expect(driverFactories).toBe(1)
      expect(services?.facade).toBe(boot.facade)
      expect(services?.approvals).toBe(boot.approvals)
      expect(services?.respondApproval).toBe(boot.respondApproval)
      expect(services?.driverDescriptors).toBe(boot.driverDescriptors)
      await boot.start()
      const who = caller(config.hostEpoch)
      const { thread } = requireSuccess(await boot.facade.createThread(who, {}))
      requireSuccess(
        await boot.facade.startTurn(who, {
          threadId: thread.threadId,
          clientRequestId: 'shutdown',
          input: [{ type: 'text', text: '等待关闭' }],
        }),
      )
      await executing.promise
      expect(await boot.shutdown(closing(20))).toMatchObject({
        status: 'incomplete',
      })
      expect(released).toBe(false)
      expect(
        fixture.tool.registry.find('native-tools', 'echo-count'),
      ).toBeDefined()
      finishModel.resolve()
      const pending = boot.shutdown(closing(30))
      await disposing.promise
      expect(await pending).toMatchObject({
        status: 'incomplete',
        reason: 'deadline',
      })
      expect(owner(path)).toEqual({ host_epoch: config.hostEpoch })
      await expect(createCoreBootstrap(config)).rejects.toThrow('已有 Host')
      const cancelled = new AbortController()
      cancelled.abort()
      expect(
        await boot.shutdown({ ...closing(), signal: cancelled.signal }),
      ).toMatchObject({
        status: 'incomplete',
        reason: 'cancelled',
      })
    } finally {
      finishModel.resolve()
      finishDisposal.resolve()
      expect(await boot.shutdown(closing())).toMatchObject({
        status: 'stopped',
      })
    }
    expect(released).toBe(true)
    expect(
      fixture.tool.registry.find('native-tools', 'echo-count'),
    ).toBeUndefined()
    expect(owner(path)).toEqual({ host_epoch: null })
    expect(driverFactories).toBe(1)
  })
})

test.each(['before', 'after'] as const)(
  '%s Core 构造的插件失败，回收原注册和数据库资格',
  async (phase) => {
    await withSqliteFile(async (path) => {
      const f = loopFixture(
        path,
        modelFixture(),
        false,
        undefined,
        'native-loop-sqlite',
        'plugin',
      )
      const tool = toolPlugin(f)
      const entered = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      let resource = true
      const broken = defineStaticPlugin({
        id: 'broken',
        schema: { parse: () => null },
        apply(ctx) {
          ctx.effect(() => async () => {
            entered.resolve()
            await release.promise
            resource = false
          })
          throw new Error('测试插件启动失败')
        },
      })
      const instance = {
        id: 'broken',
        ownerId: 'broken',
        scopeId: 'host',
        config: null,
      }
      let settled = false
      const failed = createPluginBootstrap(f.options, {
        ...tool,
        catalog: [...tool.catalog, broken],
        beforeCore: [
          ...tool.beforeCore,
          ...(phase === 'before' ? [instance] : []),
        ],
        afterCore: phase === 'after' ? [instance] : [],
      }).catch((error) => {
        settled = true
        return error
      })
      try {
        await entered.promise
        expect(settled).toBe(false)
        if (phase === 'after')
          expect(owner(path)).toEqual({ host_epoch: f.options.hostEpoch })
      } finally {
        release.resolve()
      }
      expect(await failed).toBeInstanceOf(Error)
      expect(resource).toBe(false)
      expect(f.tool.registry.find('native-tools', 'echo-count')).toBeUndefined()
      const reopened = await createPluginBootstrap(f.options, tool)
      expect(await reopened.shutdown(closing())).toMatchObject({
        status: 'stopped',
      })
      expect(owner(path)).toEqual({ host_epoch: null })
    })
  },
)
