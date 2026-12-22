import assert from 'node:assert/strict'
import type { PluginSettings } from '@browseros/harness-protocol/app/plugins'
import type { NativeProfileBinding } from '@browseros/harness-protocol/native/profile-binding'
import { readNativeProductPlugins } from '../../../../../apps/server/src/harness/native-product-plugin-config'

export async function seedNativePlugins(
  path: string,
  binding: NativeProfileBinding,
  options: object,
) {
  const file = `${path}.plugins.json`
  const environment = { HARNESS_NATIVE_PLUGINS_CONFIG: file }
  const write = (changes: object) =>
    Bun.write(
      file,
      JSON.stringify({
        ...binding,
        revision: 'test-1',
        observe: true,
        ...options,
        ...changes,
      }),
    )
  await write({})
  return {
    environment,
    revoke: () => write({ revision: 'test-2' }),
    async options(principal = binding) {
      const settings = await readNativeProductPlugins(environment, principal)
      assert(settings)
      return settings
    },
  }
}

export function changePlugin(settings: PluginSettings, index = 0) {
  const entry = settings.entries[index]
  assert(entry)
  const { pluginId, version, side, generation, enabled } = entry
  return {
    pluginId,
    version,
    side,
    generation,
    enabled: !enabled,
    configRevision: settings.configRevision,
    expectedRevision: settings.revision,
    clientRequestId: crypto.randomUUID(),
  }
}
