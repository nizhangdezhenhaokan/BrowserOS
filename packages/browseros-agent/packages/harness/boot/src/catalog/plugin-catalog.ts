import { catalogDescription, freezeData } from '@browseros/harness-context/data'
import type { ToolRegistry } from '@browseros/harness-core/tools/tool-registry'
import type { PersistenceScope } from '@browseros/harness-core-api/ports/persistence'
import type { ToolRegistrationReference } from '@browseros/harness-core-api/ports/tool-executor'
import {
  type CatalogPlugin,
  MAX_CATALOG_PLUGINS,
  MAX_CATALOG_TOOLS,
  MAX_TOOLS_PER_PLUGIN,
  type PluginsSnapshotResult,
  PluginsSnapshotResultSchema,
} from '@browseros/harness-protocol/app/plugins'

type CatalogAccess = Pick<PersistenceScope, 'principal' | 'authorization'>
type Metadata = Omit<CatalogPlugin, 'contributions'>

export interface BundledPluginContribution extends Readonly<Metadata> {
  readonly ownerId: string
  readonly tools: readonly Readonly<{
    scopeId: string
    reference: ToolRegistrationReference
  }>[]
}

type Entry = Readonly<{
  metadata: Metadata
  tools: readonly Readonly<{
    scopeId: string
    reference: ToolRegistrationReference
    lifetime: AbortSignal
  }>[]
}>

type Snapshot = Readonly<{
  revision: number
  entries: readonly Entry[]
  detach: () => void
}>

function publicPlugin(
  { metadata, tools }: Entry,
  visible: (tool: Entry['tools'][number]) => boolean,
): CatalogPlugin {
  return {
    ...metadata,
    contributions: tools.filter(visible).map(({ reference }) => ({
      kind: 'tool',
      toolName: reference.toolName,
      revision: reference.revision,
    })),
  }
}

/** 可信 Host 发布清单，工具的实际注册和撤销仍由原 Registry 持有。 */
export function createPluginCatalog(options: {
  readonly hostEpoch: string
  readonly registry: Pick<ToolRegistry, 'resolve'>
  readonly canReadPlugin: (
    access: CatalogAccess,
    plugin: Readonly<Metadata>,
  ) => boolean
  readonly canReadTool: (
    access: CatalogAccess,
    plugin: Readonly<Metadata>,
    tool: Readonly<Pick<ToolRegistrationReference, 'toolName' | 'revision'>>,
  ) => boolean
}) {
  const { registry, canReadPlugin, canReadTool } = options
  const profiles = new Map<string, Snapshot>()
  let stopped = false

  function replace(
    profileId: string,
    revision: number,
    entries: readonly Entry[],
  ) {
    const previous = profiles.get(profileId)
    const lifetime = AbortSignal.any(
      entries.flatMap(({ tools }) => tools.map(({ lifetime }) => lifetime)),
    )
    const retired = () => {
      if (profiles.get(profileId) !== snapshot) return
      // 只撤销已结束的精确注册。部分撤销保留同一插件其余工具。
      const unaffected = entries.flatMap((entry) => {
        const tools = entry.tools.filter(({ lifetime }) => !lifetime.aborted)
        return tools.length > 0 ? [{ ...entry, tools }] : []
      })
      replace(profileId, revision + 1, unaffected)
    }
    const snapshot = {
      revision,
      entries,
      detach: () => lifetime.removeEventListener('abort', retired),
    }
    lifetime.addEventListener('abort', retired, { once: true })
    profiles.set(profileId, snapshot)
    previous?.detach()
  }

  function captureEntries(
    plugins: readonly BundledPluginContribution[],
  ): readonly Entry[] {
    if (plugins.length > MAX_CATALOG_PLUGINS)
      throw new Error('插件目录容量超限')
    const owners = new Set<string>()
    const registrations = new Set<string>()
    return plugins.map(
      ({ pluginId, version, apiVersion, displayName, ownerId, tools }) => {
        if (
          !ownerId?.trim() ||
          owners.has(ownerId) ||
          !Array.isArray(tools) ||
          tools.length === 0 ||
          tools.length > MAX_TOOLS_PER_PLUGIN ||
          registrations.size + tools.length > MAX_CATALOG_TOOLS
        )
          throw new Error('插件目录的归属或贡献数量无效')
        owners.add(ownerId)
        const captured = tools.map(({ scopeId, reference }) => {
          const registered = registry.resolve(scopeId, reference)
          if (
            !registered ||
            registered.descriptor.ownerId !== ownerId ||
            registered.lifetime.aborted ||
            registrations.has(reference.registrationId)
          )
            throw new Error('插件目录的工具引用失效或重复')
          const original = registered.descriptor.reference
          registrations.add(original.registrationId)
          return Object.freeze({
            scopeId,
            reference: original,
            lifetime: registered.lifetime,
          })
        })
        return Object.freeze({
          metadata: freezeData({
            pluginId,
            version,
            apiVersion,
            displayName: catalogDescription(displayName, 96),
          }),
          tools: Object.freeze(captured),
        })
      },
    )
  }

  return Object.freeze({
    hostEpoch: options.hostEpoch,
    registry,
    /** 发布版本属于当前 Host 的 Profile，当前读取授权可独立变化。 */
    publish(
      profileId: string,
      revision: number,
      plugins: readonly BundledPluginContribution[],
    ) {
      const previous = profiles.get(profileId)
      if (
        stopped ||
        !profileId?.trim() ||
        profileId.length > 256 ||
        (!previous && profiles.size >= 128) ||
        !Number.isSafeInteger(revision) ||
        revision <= (previous?.revision ?? 0) ||
        revision > Number.MAX_SAFE_INTEGER - MAX_CATALOG_TOOLS
      )
        throw new Error('插件目录的发布身份或版本无效')
      const entries = captureEntries(plugins)
      PluginsSnapshotResultSchema.parse({
        catalogRevision: revision,
        plugins: entries.map((entry) => publicPlugin(entry, () => true)),
      })
      if (
        entries.some(({ tools }) =>
          tools.some(({ lifetime }) => lifetime.aborted),
        )
      )
        throw new Error('发布期间原工具注册已撤销')
      replace(profileId, revision, entries)
    },

    read(access: CatalogAccess): PluginsSnapshotResult {
      const { profileId } = access.principal
      const snapshot = profiles.get(profileId)
      if (!snapshot) return { catalogRevision: 0, plugins: [] }
      const plugins = snapshot.entries.flatMap((entry) =>
        canReadPlugin(access, entry.metadata) === true
          ? [
              publicPlugin(
                entry,
                ({ scopeId, reference, lifetime }) =>
                  canReadTool(access, entry.metadata, {
                    toolName: reference.toolName,
                    revision: reference.revision,
                  }) === true &&
                  !lifetime.aborted &&
                  registry.resolve(scopeId, reference)?.lifetime === lifetime,
              ),
            ]
          : [],
      )
      if (profiles.get(profileId) !== snapshot)
        throw new Error('读取期间插件目录已变更')
      return { catalogRevision: snapshot.revision, plugins }
    },

    stop() {
      stopped = true
      for (const snapshot of profiles.values()) snapshot.detach()
      profiles.clear()
    },
  })
}
export type PluginCatalog = ReturnType<typeof createPluginCatalog>
