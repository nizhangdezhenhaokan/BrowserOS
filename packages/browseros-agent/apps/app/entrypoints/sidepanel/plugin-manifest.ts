import type { ClientPluginModule } from '@browseros/harness-client-ui/plugins'
import { expertResultBindings } from '@/screens/sidepanel/index/ExpertResultContribution'
import { expertTabBindings } from '@/screens/sidepanel/index/ExpertSkillsContribution'

// 只解析本次 WXT 构建内的工厂。组件由所属 Shell 注册、卸载，模块顶层不注册。
export const clientPluginManifest: readonly ClientPluginModule[] = [
  ...expertResultBindings.map((renderer) => ({
    pluginId: renderer.pluginId,
    version: '1',
    apiVersion: 1 as const,
    slot: 'sidebar.expert-result' as const,
    expertId: renderer.expertId,
    key: renderer.key,
    schemaVersion: renderer.schemaVersion,
    activate: () => ({ renderer, dispose() {} }),
  })),
  ...expertTabBindings.map((tab) => ({
    pluginId: tab.pluginId,
    version: '1',
    apiVersion: 1 as const,
    slot: 'sidebar.expert-tabs' as const,
    expertId: 'reports',
    key: 'skills',
    schemaVersion: 1,
    activate: () => ({ tab, dispose() {} }),
  })),
]
