import { writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { NativeProfileBinding } from '@browseros/harness-protocol/native/profile-binding'

export const allInspectionGrants = [
  'diagnostics/read',
  'context/read',
  'diagnostics/export',
  'rollout/export',
  'artifact/read',
]
export async function seedDiagnostics(
  path: string,
  principal: NativeProfileBinding,
  grants = allInspectionGrants,
  limits: { retentionMs?: number; artifactRetentionMs?: number } = {},
) {
  const config = join(dirname(path), 'diagnostics.json')
  const publish = async (revision: string) =>
    writeFile(
      config,
      JSON.stringify({ ...principal, revision, grants, ...limits }),
    )
  await publish('inspection-v1')
  return {
    environment: { HARNESS_NATIVE_DIAGNOSTICS_CONFIG: config },
    revoke: () => publish('revoked-v2'),
  }
}
