import { z } from 'zod'
import { NativeProfileBindingSchema } from './profile-binding'

export const NATIVE_WORKSPACE_GRANT_CAPABILITY = 'workspace-read-grant/v1'
export const NATIVE_WORKSPACE_GRANT = 'native/workspace.grant'
export const NATIVE_WORKSPACE_REVOKE = 'native/workspace.revoke'

const hostEpoch = z.uuid()
const workspaceId = z.uuid()
const revision = z.int().min(1).max(2_147_483_647)
const binding = { hostEpoch, profileBinding: NativeProfileBindingSchema }

/** 目录和 FILE_ID_INFO 的 24 字节只经过 Chromium 与 Host 的私有管道。 */
export const NativeWorkspaceGrantSchema = z.strictObject({
  ...binding,
  revision,
  root: z
    .string()
    .max(8192)
    .regex(/^[a-z]:[\\/][^\0]+$/i),
  directoryIdentity: z.string().regex(/^[0-9a-f]{48}$/),
})
export type NativeWorkspaceGrant = z.infer<typeof NativeWorkspaceGrantSchema>

export const NativeWorkspaceGrantReceiptSchema = z.strictObject({
  hostEpoch,
  revision,
  workspaceId,
})

export const NativeWorkspaceRevokeSchema = z.strictObject({
  ...binding,
  workspaceId,
})
export type NativeWorkspaceRevoke = z.infer<typeof NativeWorkspaceRevokeSchema>

export const NativeWorkspaceRevokeReceiptSchema = z.strictObject({
  hostEpoch,
  workspaceId,
  revoked: z.boolean(),
})
