import { baseBundle } from '@browseros/harness-bundle/base'
import { defineStaticPlugin } from '@browseros/harness-cordis/loader/static-plugins'
import type { Context } from '@deepseek-ai/cordis'
import {
  type CoreBootstrap,
  type CoreBootstrapOptions,
  createCoreBootstrap,
} from '../core-bootstrap'
import { registerCordisDelegateAgent } from './delegate-agent'
import { mountOptionalTool } from './optional-tool'

export const CORE_PLUGIN_ID = baseBundle.core.id
export const CORE_SERVICE = 'harnessCore'
export type CorePluginServices = Readonly<
  Pick<
    CoreBootstrap,
    'facade' | 'approvals' | 'respondApproval' | 'driverDescriptors'
  >
>

/** 插件只借用公开服务，启动与关闭句柄留给 Boot。 */
export function getCoreServices(ctx: Context): CorePluginServices {
  const services = (ctx as Context & { harnessCore?: CorePluginServices })
    .harnessCore
  if (!services) throw new Error('当前插件缺少 Core 服务')
  return services
}

/** 此 Fiber 构造唯一 Core/SQLite，Boot 在排空后触发 Cordis 撤销服务。 */
export function createCorePlugin(
  options: CoreBootstrapOptions,
  owner: {
    readonly created: (boot: CoreBootstrap) => void
    readonly beforeStorageClose: () => Promise<void>
  },
) {
  return defineStaticPlugin({
    id: CORE_PLUGIN_ID,
    schema: {
      parse(value: unknown) {
        if (value !== baseBundle.core.config)
          throw new Error('Core 插件配置由 Base 声明')
        return baseBundle.core.config
      },
    },
    async apply(ctx) {
      let drained = false
      let current: CoreBootstrap | undefined
      await ctx.effect(async () => {
        const boot = await createCoreBootstrap(
          options,
          async () => {
            drained = true
            await owner.beforeStorageClose()
          },
          options.delegateAgent ? registerCordisDelegateAgent(ctx) : undefined,
          mountOptionalTool,
        )
        current = boot
        // 构造成功即移交清理。发布服务失败仍能回收原实例。
        return async () => {
          if (drained) return
          const result = await boot.shutdown({
            signal: new AbortController().signal,
            deadlineAt: Math.min(
              options.core.clock.now() + 30_000,
              Number.MAX_SAFE_INTEGER,
            ),
          })
          if (result.status !== 'stopped')
            throw new Error('Core 插件构造回滚未完成')
        }
      })
      // created 回调仅移交私有生命周期，服务在同一 Fiber 内发布。
      const boot = current
      if (!boot) throw new Error('Core 插件未取得实例')
      owner.created(boot)
      ctx.provide(
        CORE_SERVICE,
        Object.freeze({
          facade: boot.facade,
          approvals: boot.approvals,
          respondApproval: boot.respondApproval,
          driverDescriptors: boot.driverDescriptors,
        }),
      )
    },
  })
}
