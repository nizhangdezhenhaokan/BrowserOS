import { createHash } from 'node:crypto'
import type { PluginDirectoryOptions } from '@browseros/harness-boot/factories/plugin-directory'
import {
  type NativeProfileBinding,
  NativeProfileBindingSchema,
} from '@browseros/harness-protocol/native/profile-binding'
import { z } from 'zod'
import { readProfileManifest } from './native-product-manifest'

const manifest = NativeProfileBindingSchema.extend({
  revision: z.string().regex(/^[a-zA-Z0-9_.-]{1,64}$/u),
  observe: z.boolean().default(false),
  client: z
    .strictObject({
      enabled: z.boolean().default(false),
      manage: z.boolean().default(false),
      bind: z.boolean().default(false),
    })
    .optional(),
  outline: z
    .strictObject({
      enabled: z.boolean().default(false),
      manage: z.boolean().default(false),
      discover: z.boolean().default(false),
      execute: z.boolean().default(false),
      readResult: z.boolean().default(false),
    })
    .optional(),
}).refine((config) => !!config.outline || !!config.client)

/** 本地策略可以选择固定能力，但不能指定模块、URL、工具或注册身份。 */
export async function readNativeProductPlugins(
  env: Readonly<Record<string, string | undefined>>,
  principal: NativeProfileBinding,
): Promise<PluginDirectoryOptions | undefined> {
  const source = await readProfileManifest(
    env.HARNESS_NATIVE_PLUGINS_CONFIG,
    principal,
    manifest.parse,
  )
  if (!source) return
  const { config, valid, onRevoke } = source
  return {
    principal,
    observe: config.observe,
    ...(config.client && { client: config.client }),
    ...(config.outline && { outline: config.outline }),
    configRevision: createHash('sha256')
      .update(JSON.stringify(config))
      .digest('hex'),
    valid,
    onRevoke,
  }
}

/** 区分没有受管策略与已指定但无法核验的清单。后者不能恢复旧的静态展示。 */
export async function resolveNativePluginPolicy(
  env: Readonly<Record<string, string | undefined>>,
  principal: NativeProfileBinding,
): Promise<{ plugins?: PluginDirectoryOptions | null }> {
  if (env.HARNESS_NATIVE_PLUGINS_CONFIG === undefined) return {}
  const plugins = await readNativeProductPlugins(env, principal).catch(
    () => undefined,
  )
  return { plugins: plugins ?? null }
}
