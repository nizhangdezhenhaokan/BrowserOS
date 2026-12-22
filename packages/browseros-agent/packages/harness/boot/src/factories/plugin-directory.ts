import { isDeepStrictEqual } from 'node:util'
import type { BrowserService } from '@browseros/harness-browser/service'
import {
  createPageOutlineTool,
  outlineDefinition,
} from '@browseros/harness-browser/tools/page-outline'
import {
  optionalPlugins,
  outlinePlugin,
} from '@browseros/harness-bundle/optional-plugins'
import type { ToolRegistry } from '@browseros/harness-core/tools/tool-registry'
import type {
  HarnessPersistence,
  PersistenceScope,
} from '@browseros/harness-core-api/ports/persistence'
import type {
  PluginMutation,
  PluginReceipt,
  PluginSettings,
} from '@browseros/harness-protocol/app/plugins'
import {
  type NativeProfileBinding,
  sameNativeProfileBinding,
} from '@browseros/harness-protocol/native/profile-binding'
import { createPluginCatalog } from '../catalog/plugin-catalog'
import {
  checkPluginDependencies,
  createOptionalTool,
  type PluginRuntimeContext,
} from '../catalog/plugin-lifecycle'
import {
  createPluginSettings,
  pluginStorageScope,
  stalePlugin,
} from '../catalog/plugin-settings'

import {
  type ClientPluginPolicy,
  createExpertPresentation,
  type PresentationDirectory,
} from './expert-presentation'

export type { PresentationDirectory } from './expert-presentation'
export interface PluginDirectoryOptions {
  readonly client?: ClientPluginPolicy
  readonly principal: NativeProfileBinding
  readonly configRevision: string
  readonly observe: boolean
  readonly outline?: Readonly<{
    enabled: boolean
    manage: boolean
    discover: boolean
    execute: boolean
    readResult: boolean
  }>
  readonly valid: () => boolean
  readonly onRevoke: (notify: () => void) => () => void
}
type Access = Pick<PersistenceScope, 'principal' | 'authorization'>
const scope = (name: string) => ({
  scopeId: `native-plugins-${name}`,
  policyRevision: '1',
})
const snapshotScope = scope('snapshot')
const settingsScope = scope('directory')
const controlScope = scope('control')
const receiptScope = scope('receipt')
const presentationScope = scope('presentation')
const displayScope = scope('display')

/** 目录实况来自同一注册表。持久配置、Host 内发布修订与实例代彼此独立。 */
export function createPluginDirectory(
  hostEpoch: string,
  registry: ToolRegistry,
  options: PluginDirectoryOptions,
  experts?: PresentationDirectory,
) {
  const { principal, configRevision, outline, client } = options
  const presentation =
    client && createExpertPresentation(client, experts, options.observe)
  let closeExperts: (() => void) | undefined
  let stopped = false
  let started = false
  let closeWatcher: (() => void) | undefined
  const listeners = new Set<() => void>()
  const valid = () => !stopped && options.valid()
  const visible = (access: Access) =>
    valid() &&
    sameNativeProfileBinding(principal, access.principal) &&
    isDeepStrictEqual(access.authorization, snapshotScope)
  const catalog = createPluginCatalog({
    hostEpoch,
    registry,
    canReadPlugin: (access, plugin) =>
      visible(access) &&
      !!outline &&
      plugin.pluginId === outlinePlugin.pluginId &&
      plugin.version === outlinePlugin.version,
    canReadTool: (access, _plugin, tool) =>
      visible(access) &&
      !!outline?.discover &&
      tool.toolName === outlineDefinition.toolName &&
      tool.revision === outlineDefinition.revision,
  })
  const snapshot = () =>
    catalog.read({ principal, authorization: snapshotScope })
  const notify = () => {
    for (const listener of [...listeners]) listener()
  }
  let tool: ReturnType<typeof createOptionalTool> | undefined
  let available = false
  let desired = outline?.enabled ?? false
  let transition = false
  function stop() {
    if (stopped) return
    stopped = true
    closeExperts?.()
    closeWatcher?.()
    closeWatcher = undefined
    tool?.stop()
    notify()
    listeners.clear()
  }
  const isOutline = (target: PluginMutation) =>
    !!outline &&
    target.pluginId === outlinePlugin.pluginId &&
    target.version === outlinePlugin.version &&
    target.side === 'host'
  const permitted = (target: PluginMutation) =>
    target.side === 'host'
      ? isOutline(target) && !!outline?.manage
      : !!presentation?.permitted(target)
  const settings = createPluginSettings({
    scope: { principal, hostEpoch },
    configRevision,
    valid,
    accepts: (target) =>
      target.side === 'client'
        ? !!presentation?.accepts(target)
        : isOutline(target) &&
          !!outline?.manage &&
          !!tool?.selectable() &&
          target.generation === tool.state().generation &&
          target.enabled !== desired &&
          (!target.enabled || available),
    async apply(rows: readonly PluginReceipt[]) {
      let applyHost = !started
      for (const { request } of rows) {
        if (request.side === 'client' && presentation) {
          presentation.apply(request)
          continue
        }
        applyHost = true
        if (!isOutline(request) || !outline?.manage)
          throw new Error('插件配置与受信入口不一致')
        desired = request.enabled
      }
      if (tool && applyHost) await tool.apply(desired, available)
      if (started && !applyHost) notify()
    },
    committing: (command) => {
      transition = !!command && isOutline(command) && !command.enabled
    },
    failClosed: stop,
  })
  function grant(method: string, access: 'read' | 'write') {
    if (!valid() || !started) return
    if (access === 'write') {
      if (method === 'ui/presentation/set' && client?.bind)
        return presentationScope
      return method === 'plugins/enabled/set' &&
        (outline?.manage || client?.manage)
        ? controlScope
        : undefined
    }
    switch (method) {
      case 'plugins/snapshot':
        return snapshotScope
      case 'plugins/settings/read':
        return settingsScope
      case 'plugins/mutation/read':
        return outline?.manage || client?.manage || client?.bind
          ? receiptScope
          : undefined
      case 'ui/contributions/read':
        return presentation ? displayScope : undefined
    }
    return undefined
  }
  function allowed(value: PersistenceScope, method: string) {
    const expected = grant(method, value.access)
    return (
      !!expected &&
      value.hostEpoch === hostEpoch &&
      sameNativeProfileBinding(principal, value.principal) &&
      isDeepStrictEqual(value.authorization, expected)
    )
  }
  const selected = () =>
    valid() && !transition && outline?.discover && outline.execute
      ? tool?.selected()
      : undefined
  // 只对显式请求 Browser 用途的客户端公开当前可执行的固定选择。
  function currentRead() {
    const live = selected()
    if (!live) return
    return {
      ...live,
      definition: outlineDefinition,
      selection: {
        purpose: 'page_outline' as const,
        pluginId: outlinePlugin.pluginId,
        version: outlinePlugin.version,
        schemaVersion: 1 as const,
        generation: live.instance,
        configRevision,
      },
      approval: {
        reason: '确认提取页面提纲',
        argumentsSummary: '仅提取一次页面标题和提纲候选',
        resourceScopeSummary: '只读取本次已授权的原主文档',
      },
    }
  }
  function directory(browserTools = false): PluginSettings {
    const extraction = browserTools ? currentRead()?.selection : undefined
    const { pluginId, displayName, version, side } = outlinePlugin
    const entries = tool
      ? [
          {
            pluginId,
            displayName,
            version,
            side,
            ...tool.state(),
            enabled: desired,
            canChange:
              !!outline?.manage && tool.selectable() && (desired || available),
          },
        ]
      : []
    return {
      pluginApiVersion: 1,
      ...(extraction && { extraction }),
      observable: options.observe,
      configRevision,
      revision: settings.revision(),
      catalogRevision: snapshot().catalogRevision,
      ...(presentation && { uiManaged: true }),
      entries: [...entries, ...(presentation?.entries() ?? [])],
    }
  }
  const canReadResult = (other: NativeProfileBinding) =>
    valid() &&
    !!outline?.readResult &&
    sameNativeProfileBinding(principal, other)
  return {
    hostEpoch,
    catalog,
    grant,
    enabled: () => started && valid() && options.observe,
    valid,
    selected,
    browserRead: outline
      ? {
          name: outlineDefinition.toolName,
          owns: (other: NativeProfileBinding) =>
            sameNativeProfileBinding(principal, other),
          current: currentRead,
          readable: canReadResult,
          // 只通知正在展示的原结果撤权，不授予服务目录的观察权限。
          observable: canReadResult,
          subscribe(listener: () => void) {
            listeners.add(listener)
            return () => {
              listeners.delete(listener)
            }
          },
        }
      : undefined,
    readable: () => valid() && !!outline?.readResult,
    storage(value: PersistenceScope) {
      return (
        valid() &&
        value.hostEpoch === hostEpoch &&
        sameNativeProfileBinding(principal, value.principal) &&
        isDeepStrictEqual(value.authorization, pluginStorageScope(value.access))
      )
    },
    async initialize(
      db: HarnessPersistence,
      browser: BrowserService | undefined,
      ctx: PluginRuntimeContext,
    ) {
      if (!valid() || started) return
      try {
        closeWatcher = options.onRevoke(stop)
        if (presentation && options.observe)
          closeExperts = experts?.watch(notify)
        if (outline) {
          const dependencies = checkPluginDependencies(
            optionalPlugins,
            new Set(browser ? ['browser.snapshot'] : []),
          )
          available = dependencies.get(outlinePlugin.pluginId) === true
          tool = createOptionalTool({
            ...ctx,
            manifest: outlinePlugin,
            registry,
            definition: outlineDefinition,
            create: (current) => {
              if (!browser) throw new Error('缺少浏览器服务')
              return createPageOutlineTool(
                browser,
                () =>
                  current() &&
                  !transition &&
                  outline.discover &&
                  outline.execute,
              )
            },
            valid,
            changed: notify,
            publish: (contribution) =>
              catalog.publish(
                principal.profileId,
                snapshot().catalogRevision + 1,
                contribution ? [contribution] : [],
              ),
          })
        }
        await settings.restore(db)
        started = true
      } catch {
        stop()
      }
    },
    stop,
    async drain() {
      await settings.drain()
      await tool?.drain()
    },
    watchPresentation(access: PersistenceScope, listener: () => void) {
      if (
        !presentation ||
        !options.observe ||
        !valid() ||
        !sameNativeProfileBinding(principal, access.principal) ||
        access.hostEpoch !== hostEpoch
      )
        return
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    watch(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    canDeliverSnapshot: (data: unknown) =>
      valid() && isDeepStrictEqual(data, snapshot()),
    list(access: PersistenceScope, browserTools = false) {
      if (!allowed(access, 'plugins/settings/read')) return
      const data = directory(browserTools)
      return {
        data,
        canDeliver: () =>
          allowed(access, 'plugins/settings/read') &&
          isDeepStrictEqual(data, directory(browserTools)),
      }
    },
    contributions(access: PersistenceScope) {
      if (!presentation || !allowed(access, 'ui/contributions/read')) return
      const read = () => presentation.read(configRevision, settings.revision())
      const data = read()
      return {
        data,
        canDeliver: () =>
          allowed(access, 'ui/contributions/read') &&
          isDeepStrictEqual(data, read()),
      }
    },
    async receipt(access: PersistenceScope, command: PluginMutation) {
      const canDeliver = () =>
        allowed(access, 'plugins/mutation/read') && permitted(command)
      if (!canDeliver()) return stalePlugin()
      const result = await settings.receipt(command)
      return result.ok
        ? { ok: true as const, value: { data: result.value, canDeliver } }
        : result
    },
    async set(
      access: PersistenceScope,
      command: PluginMutation,
      signal?: AbortSignal,
    ) {
      const canDeliver = () =>
        allowed(
          access,
          'slot' in command ? 'ui/presentation/set' : 'plugins/enabled/set',
        ) && permitted(command)
      if (!canDeliver()) return stalePlugin()
      const result = await settings.change(command, signal)
      return result.ok
        ? { ok: true as const, value: { data: result.value, canDeliver } }
        : result
    },
  }
}
export type PluginDirectory = ReturnType<typeof createPluginDirectory>
