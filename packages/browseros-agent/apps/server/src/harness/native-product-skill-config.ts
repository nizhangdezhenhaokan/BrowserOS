import { isAbsolute } from 'node:path'
import type { SkillDirectoryOptions } from '@browseros/harness-boot/factories/skill-directory'
import { SKILL_ID_PATTERN } from '@browseros/harness-protocol/app/skill'
import {
  type NativeProfileBinding,
  NativeProfileBindingSchema,
} from '@browseros/harness-protocol/native/profile-binding'
import { z } from 'zod'
import { readProfileManifest } from './native-product-manifest'

const manifest = NativeProfileBindingSchema.extend({
  roots: z
    .array(
      z.strictObject({
        path: z.string().min(1).max(2048).refine(isAbsolute),
        source: z.enum(['user', 'bundled']),
      }),
    )
    .min(1)
    .max(8),
  grants: z
    .array(
      z.strictObject({
        skillId: z.string().regex(SKILL_ID_PATTERN),
        read: z.boolean(),
      }),
    )
    .max(32),
}).refine(
  ({ grants }) =>
    new Set(grants.map((row) => row.skillId)).size === grants.length,
)

export async function readNativeProductSkills(
  environment: Readonly<Record<string, string | undefined>>,
  principal: NativeProfileBinding,
): Promise<SkillDirectoryOptions | undefined> {
  const source = await readProfileManifest(
    environment.HARNESS_NATIVE_SKILL_CONFIG,
    principal,
    (input) => manifest.parse(input),
  )
  if (!source) return
  const { roots, grants } = source.config
  return {
    principal,
    roots,
    grants,
    valid: source.valid,
    onRevoke: source.onRevoke,
  }
}
