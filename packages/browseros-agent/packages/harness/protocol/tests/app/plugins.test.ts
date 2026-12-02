import { expect, test } from 'bun:test'
import {
  MAX_CATALOG_PLUGINS,
  MAX_CATALOG_TOOLS,
  MAX_TOOLS_PER_PLUGIN,
  PluginsSnapshotRequestSchema,
  PluginsSnapshotResultSchema,
} from '../../src/app/plugins'
import fixture from './fixtures/plugins.json'

const result = fixture.response.result
const [plugin] = result.plugins
if (!plugin) throw new Error('缺少插件协议样例')
const [tool] = plugin.contributions
if (!tool) throw new Error('缺少工具贡献协议样例')

test('只读快照要求空参数并逐层拒绝私有字段', () => {
  for (const params of [
    undefined,
    { profileId: 'guest' },
    { subjectId: 's' },
    { force: true },
  ])
    expect(
      PluginsSnapshotRequestSchema.safeParse({ ...fixture.request, params })
        .success,
    ).toBe(false)
  for (const snapshot of [
    { ...result, hostEpoch: 'private' },
    { ...result, plugins: [{ ...plugin, ownerId: 'private' }] },
    { ...result, plugins: [{ ...plugin, module: '/private/file' }] },
    {
      ...result,
      plugins: [
        { ...plugin, contributions: [{ ...tool, registrationId: 'private' }] },
      ],
    },
  ])
    expect(PluginsSnapshotResultSchema.safeParse(snapshot).success).toBe(false)
})

test('快照拒绝重复身份、非法版本以及各层容量超限', () => {
  const tools = Array.from({ length: MAX_TOOLS_PER_PLUGIN }, (_, i) => ({
    ...tool,
    toolName: `tool-${i}`,
  }))
  for (const snapshot of [
    { ...result, catalogRevision: -1 },
    { ...result, catalogRevision: 0 },
    { ...result, plugins: [plugin, { ...plugin, version: '2' }] },
    { ...result, plugins: [{ ...plugin, apiVersion: 2 }] },
    { ...result, plugins: [{ ...plugin, pluginId: 'C:/private' }] },
    {
      ...result,
      plugins: [
        { ...plugin, contributions: [tool, { ...tool, revision: '2' }] },
      ],
    },
    { ...result, plugins: [{ ...plugin, contributions: [...tools, tool] }] },
    {
      ...result,
      plugins: Array.from({ length: MAX_CATALOG_PLUGINS + 1 }, (_, i) => ({
        ...plugin,
        pluginId: `plugin-${i}`,
        contributions: [],
      })),
    },
    {
      ...result,
      plugins: Array.from(
        { length: Math.floor(MAX_CATALOG_TOOLS / MAX_TOOLS_PER_PLUGIN) + 1 },
        (_, i) => ({
          ...plugin,
          pluginId: `plugin-${i}`,
          contributions: tools,
        }),
      ),
    },
  ])
    expect(PluginsSnapshotResultSchema.safeParse(snapshot).success).toBe(false)
})
