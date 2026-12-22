import type { HookRegistry } from '@browseros/harness-core/hooks/hook-types'
import type {
  ToolImplementation,
  ToolRegistrationDefinition,
  ToolRegistry,
} from '@browseros/harness-core/tools/tool-registry'
import type { ToolRegistrationReference } from '@browseros/harness-core-api/ports/tool-executor'
import type { PluginEntry } from '@browseros/harness-protocol/app/plugins'
import type { BundledPluginContribution } from './plugin-catalog'

export interface PluginDefinition {
  readonly pluginId: string
  readonly version: string
  readonly displayName: string
  readonly apiVersion: number
  readonly requires: readonly string[]
}
export type OptionalMount = (options: {
  id: string
  registry: ToolRegistry
  hooks?: HookRegistry
  definition: ToolRegistrationDefinition
  implementation: ToolImplementation
}) => Promise<() => Promise<void>>

const staticMount: OptionalMount = async ({
  registry,
  hooks,
  definition,
  implementation,
}) => {
  const registration = registry.register(definition, implementation)
  return async () => {
    const resume = await hooks?.retireOwner(definition.ownerId)
    try {
      registration.dispose()
    } finally {
      resume?.()
    }
  }
}

/** 清单只决定本地激活顺序。缺失的运行时依赖会阻断该项及其依赖方。 */
export function checkPluginDependencies(
  plugins: readonly PluginDefinition[],
  provided: ReadonlySet<string>,
) {
  const entries = new Map(plugins.map((p) => [p.pluginId, p]))
  if (entries.size !== plugins.length) throw new Error('重复插件')
  const waiting = new Set<string>()
  const ready = new Map<string, boolean>()
  function check(id: string): boolean {
    const state = ready.get(id)
    if (state !== undefined) return state
    const plugin = entries.get(id)
    if (!plugin) return provided.has(id)
    if (waiting.has(id)) throw new Error('插件依赖成环')
    waiting.add(id)
    const supported =
      plugin.requires.map(check).every(Boolean) && plugin.apiVersion === 1
    waiting.delete(id)
    ready.set(id, supported)
    return supported
  }
  for (const id of entries.keys()) check(id)
  return ready
}

interface Instance {
  generation: string
  ownerId: string
  scopeId: string
  reference?: ToolRegistrationReference
  release?: () => Promise<void>
  operations: Set<Promise<unknown>>
  retiring?: Promise<void>
}
export interface PluginRuntimeContext {
  readonly mount?: OptionalMount
  readonly hooks?: HookRegistry
}
export function createOptionalTool(
  options: {
    manifest: PluginDefinition
    registry: ToolRegistry
    definition: Omit<ToolRegistrationDefinition, 'ownerId' | 'scopeId'>
    create: (valid: () => boolean) => ToolImplementation
    valid: () => boolean
    publish: (contribution?: BundledPluginContribution) => void
    changed: () => void
  } & PluginRuntimeContext,
) {
  const { manifest, registry, publish, changed } = options
  let phase: PluginEntry['phase'] = 'disabled'
  let generation: string = crypto.randomUUID()
  let current: Instance | undefined
  const releasing = new Set<Promise<void>>()
  let releaseError: unknown
  function update(next: PluginEntry['phase']) {
    phase = next
    generation = crypto.randomUUID()
    changed()
  }
  function live(instance: Instance) {
    return (
      current === instance &&
      phase === 'active' &&
      options.valid() &&
      !!instance.reference &&
      !!registry.resolve(instance.scopeId, instance.reference)
    )
  }
  function release(instance: Instance) {
    if (instance.retiring) return instance.retiring
    const done = Promise.resolve().then(async () => {
      // 已进入后端的调用按原执行收尾。停止可见性不能代替实际退出。
      await Promise.allSettled([...instance.operations])
      await instance.release?.()
    })
    instance.retiring = done
    releasing.add(done)
    void done.then(
      () => {
        releasing.delete(done)
        if (phase === 'draining' && !current && !releasing.size)
          update('disabled')
      },
      (error: unknown) => {
        releaseError = error
        releasing.delete(done)
        update('failed')
      },
    )
    return done
  }
  function disable() {
    const old = current
    if (!old) return
    current = undefined
    phase = 'draining'
    if (old.reference) publish()
    update('draining')
    if (old.release) void release(old)
  }
  async function enable(available: boolean) {
    if (current || releasing.size || releaseError)
      throw new Error('原实例尚未退出')
    if (!available) {
      update('blocked')
      return
    }
    update('loading')
    const token = crypto.randomUUID()
    const slot: Instance = {
      generation: token,
      ownerId: `${manifest.pluginId}:${token}`,
      scopeId: `optional:${token}`,
      operations: new Set(),
    }
    current = slot
    try {
      const tool = options.create(() => live(slot))
      const definition = {
        ...options.definition,
        ownerId: slot.ownerId,
        scopeId: slot.scopeId,
      }
      slot.release = await (options.mount ?? staticMount)({
        id: manifest.pluginId,
        registry,
        definition,
        ...(options.hooks && { hooks: options.hooks }),
        implementation: {
          ...(tool.reportsDispatch && { reportsDispatch: true }),
          async execute(intent, signal) {
            if (!live(slot)) throw new Error('原插件已撤下')
            const work = tool.execute(intent, signal)
            slot.operations.add(work)
            try {
              return await work
            } finally {
              slot.operations.delete(work)
            }
          },
        },
      })
      const item = registry.find(slot.scopeId, definition.toolName)
      if (
        !item ||
        item.ownerId !== slot.ownerId ||
        !options.valid() ||
        current !== slot
      )
        throw new Error('插件未就绪')
      slot.reference = item.reference
      const { pluginId, displayName, version } = manifest
      publish({
        pluginId,
        displayName,
        version,
        apiVersion: 1,
        ownerId: slot.ownerId,
        tools: [{ scopeId: slot.scopeId, reference: item.reference }],
      })
      update('active')
    } catch {
      if (current === slot) current = undefined
      await release(slot)
      update('failed')
    }
  }
  return {
    apply(enabled: boolean, available: boolean) {
      if (enabled) return enable(available)
      if (current) disable()
      else if (!releasing.size && !releaseError) update('disabled')
      return Promise.resolve()
    },
    state: () => ({ generation, phase }),
    selectable: () =>
      phase !== 'loading' && phase !== 'draining' && !releaseError,
    selected() {
      if (!current || !live(current) || !current.reference) return
      return {
        scopeId: current.scopeId,
        reference: current.reference,
        instance: current.generation,
      }
    },
    stop: disable,
    async drain() {
      await Promise.all([...releasing])
      if (releaseError) throw releaseError
    },
  }
}
