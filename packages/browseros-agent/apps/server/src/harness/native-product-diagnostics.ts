import type { CoreBootstrapOptions } from '@browseros/harness-boot/core-bootstrap'
import type { CallerAccessMethod } from '@browseros/harness-core/access/caller-access'
import {
  type NativeProfileBinding,
  NativeProfileBindingSchema,
} from '@browseros/harness-protocol/native/profile-binding'
import { z } from 'zod'
import { readProfileManifest } from './native-product-manifest'

type Policy = NonNullable<CoreBootstrapOptions['inspection']>
type Method = Parameters<Policy['allows']>[0]
const grants = [
  'diagnostics/read',
  'context/read',
  'diagnostics/export',
  'rollout/export',
  'artifact/read',
] as const
const methods: readonly Method[] = ['diagnostics/access', ...grants]
const manifest = NativeProfileBindingSchema.extend({
  revision: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/u),
  grants: z
    .array(z.enum(grants))
    .min(1)
    .max(grants.length)
    .refine((list) => new Set(list).size === list.length),
  retentionMs: z.int().min(100).max(900000).default(900000),
  artifactRetentionMs: z.int().min(100).max(300000).default(300000),
})
export interface NativeInspection extends Policy {
  retentionMs: number
  artifactRetentionMs: number
}
export async function readNativeInspection(
  environment: Readonly<Record<string, string | undefined>>,
  principal: NativeProfileBinding,
): Promise<NativeInspection | undefined> {
  const source = await readProfileManifest(
    environment.HARNESS_NATIVE_DIAGNOSTICS_CONFIG,
    principal,
    (input) => manifest.parse(input),
  )
  if (!source) return
  const { config, valid, onRevoke } = source
  const { revision, retentionMs, artifactRetentionMs } = config
  return {
    principal,
    revision,
    retentionMs,
    artifactRetentionMs,
    onRevoke,
    allows(method) {
      return (
        valid() &&
        (method === 'diagnostics/access' || config.grants.includes(method))
      )
    },
  }
}

export function inspectionGrant(
  policy: NativeInspection | undefined,
  method: CallerAccessMethod,
) {
  // 仅释放本连接已经持有的引用，沿用下载授权，不增加可配置用途。
  if (method === 'artifact/release') method = 'artifact/read'
  if (
    !policy ||
    !methods.includes(method as Method) ||
    !policy.allows(method as Method)
  )
    return
  return {
    scopeId: `native-inspection:${method}`,
    policyRevision: policy.revision,
  }
}
export function inspectionStorage(
  policy: NativeInspection | undefined,
  scope: {
    access: string
    authorization: { scopeId: string; policyRevision: string }
  },
) {
  return (
    scope.access === 'read' &&
    !!policy &&
    scope.authorization.policyRevision === policy.revision &&
    methods.some(
      (method) =>
        scope.authorization.scopeId === `native-inspection:${method}` &&
        policy.allows(method),
    )
  )
}

export function inspectionOptions(inspection?: NativeInspection) {
  if (!inspection) return {}
  const { allows, retentionMs, artifactRetentionMs } = inspection
  const diagnostics = allows('diagnostics/read') || allows('diagnostics/export')
  return {
    inspection,
    ...(diagnostics && {
      observability: {
        recentDiagnostics: {
          retentionMs,
          trackLoss: true,
          includeFailureCategory: true,
        },
      },
    }),
    ...(allows('diagnostics/export') && {
      diagnosticsExport: { retentionMs: artifactRetentionMs },
    }),
    ...(allows('rollout/export') && {
      rolloutExport: { retentionMs: artifactRetentionMs },
    }),
  }
}
