import type { HookRegistry } from '@browseros/harness-core/hooks/hook-types'
import type { ToolRegistry } from '@browseros/harness-core/tools/tool-registry'
import { Context, type Fiber, FiberState } from '@deepseek-ai/cordis'
import {
  type PluginInstance,
  prepareStaticPlugins,
  type StaticPlugin,
} from '../loader/static-plugins'
import {
  HOOK_REGISTRY_SERVICE,
  provideHookRegistry,
} from '../services/hook-registry-service'
import {
  provideToolRegistry,
  TOOL_REGISTRY_SERVICE,
} from '../services/tool-registry-service'

export interface PluginRuntime {
  readonly unload: (ownerId: string) => Promise<void>
  readonly close: () => Promise<void>
}

/** 按 Boot 提供的依赖顺序挂载。每个 owner 对应一个 Cordis Fiber。 */
export async function startPluginRuntime(options: {
  readonly toolRegistry?: ToolRegistry
  readonly hookRegistry?: HookRegistry
  readonly catalog: readonly StaticPlugin[]
  readonly plugins: readonly PluginInstance[]
  /** Boot 指定按 scopeId 隔离的业务服务，其余服务在 Host 内共享。 */
  readonly scopedServices?: readonly string[]
}): Promise<PluginRuntime> {
  const instances = prepareStaticPlugins(options.catalog, options.plugins)
  const root = new Context()
  const scopedServices = [...new Set(options.scopedServices ?? [])]
  for (const service of scopedServices) {
    if (
      !service.trim() ||
      service === TOOL_REGISTRY_SERVICE ||
      service === HOOK_REGISTRY_SERVICE ||
      service in root
    )
      throw new Error(`无法隔离保留或空服务名: ${service}`)
  }
  const scopes = new Map<string, Context>()
  const fibers = new Map<string, { fiber: Fiber; draining?: Promise<void> }>()
  let closing: Promise<void> | undefined
  let cleanupFailure: Error | undefined

  // 此版本 Cordis 将 disposer 异常交给 logger；保留清理失败供宿主关闭判定。
  root.logger.exporter({
    export(message) {
      if (
        message.type === 'error' &&
        message.fiber?.deref()?.state === FiberState.UNLOADING
      )
        cleanupFailure ??= new Error('Cordis 插件资源清理失败', {
          cause: message.args[0],
        })
    },
  })

  function scopedContext(scopeId: string): Context {
    let ctx = scopes.get(scopeId)
    if (!ctx) {
      ctx = root
      for (const service of scopedServices) ctx = ctx.isolate(service)
      scopes.set(scopeId, ctx)
    }
    return ctx
  }

  async function unload(ownerId: string): Promise<void> {
    const instance = fibers.get(ownerId)
    if (!instance) return
    // Cordis 的撤销句柄只执行一次，并发调用须共享首次释放的完成时机。
    instance.draining ??= Promise.resolve().then(async () => {
      // 先等待冻结该 owner 的 Turn 和原 Hook 任务，再允许 Fiber 释放任何依赖资源。
      const resume = await options.hookRegistry?.retireOwner(ownerId)
      try {
        await instance.fiber.dispose()
      } finally {
        resume?.()
      }
      if (cleanupFailure) throw cleanupFailure
    })
    await instance.draining
    fibers.delete(ownerId)
  }

  async function drainAll() {
    const errors: unknown[] = []
    for (const ownerId of [...fibers.keys()].reverse()) {
      try {
        await unload(ownerId)
      } catch (error) {
        errors.push(error)
      }
    }
    try {
      await root.fiber.dispose()
    } catch (error) {
      errors.push(error)
    }
    scopes.clear()
    if (cleanupFailure && !errors.includes(cleanupFailure))
      errors.push(cleanupFailure)
    if (errors.length)
      throw new AggregateError(errors, 'Cordis 插件资源释放失败')
  }

  function close() {
    closing ??= drainAll()
    return closing
  }

  try {
    if (options.toolRegistry) provideToolRegistry(root, options.toolRegistry)
    if (options.hookRegistry) provideHookRegistry(root, options.hookRegistry)
    for (const { id, ownerId, scopeId, plugin } of instances) {
      const fiber = scopedContext(scopeId).plugin(plugin)
      fibers.set(ownerId, { fiber })
      // 使用 thenable 返回的真实 Fiber。等待结束后 PENDING 表示必需依赖仍缺失。
      const ready = await fiber
      if (ready.state !== FiberState.ACTIVE)
        throw new Error(
          `插件 ${id} 未就绪，请检查必需服务: ${Object.keys(ready.inject).join(', ')}`,
        )
    }
    // 后续插件可能撤销前面的依赖，发布运行时前再次核对整批就绪状态。
    for (const { fiber } of fibers.values()) {
      await fiber.await()
      if (fiber.state !== FiberState.ACTIVE)
        throw new Error('插件依赖在启动期间失效')
    }
  } catch (error) {
    try {
      await close()
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Cordis 启动与回滚失败')
    }
    throw error
  }
  return Object.freeze({ unload, close })
}
