import { z } from 'zod'
import { NativeProfileBindingSchema } from './profile-binding'

// 能力独立于私有 IPC v1 的健康探针，按连接双向协商。
export const NATIVE_BROWSER_GATEWAY = 'browser-snapshot-v1'
export const NATIVE_BROWSER_GRANT = 'native/browser.grant'
export const NATIVE_BROWSER_REVOKE = 'native/browser.revoke'
export const NATIVE_BROWSER_SNAPSHOT = 'native/browser.snapshot'
export const NATIVE_BROWSER_ENTERED = 'native/browser.entered'
export const NATIVE_BROWSER_CANCEL = 'native/browser.cancel'
export const NATIVE_BROWSER_MAX_BYTES = 8 * 1024
export const NATIVE_BROWSER_MAX_GRANT_MS = 60_000

const identity = z.string().min(1).max(256)
const expiresAt = z.int().positive()

export const NativeBrowserGrantSchema = NativeProfileBindingSchema.extend({
  grantId: z.uuid(),
  expiresAt,
})
export type NativeBrowserGrant = z.infer<typeof NativeBrowserGrantSchema>

// 带 ID 的授予请求在 Host 实际登记后返回本代回执。
export const NativeBrowserGrantReceiptSchema = z.strictObject({
  hostEpoch: z.uuid(),
  grantId: NativeBrowserGrantSchema.shape.grantId,
  expiresAt,
})

export const NativeBrowserRevokeSchema = NativeBrowserGrantSchema.pick({
  grantId: true,
})
export const NativeBrowserInvocationSchema = NativeBrowserRevokeSchema.extend({
  invocationId: identity,
})
export type NativeBrowserInvocation = z.infer<
  typeof NativeBrowserInvocationSchema
>

export const NativeBrowserSnapshotSchema = NativeBrowserInvocationSchema.extend(
  {
    profileId: NativeProfileBindingSchema.shape.profileId,
    deadlineAt: expiresAt,
    maxBytes: z.int().positive().max(NATIVE_BROWSER_MAX_BYTES),
  },
)

// entered 表明 Chromium 进入原 AX 调用，退出回执才可结算其结果。
export const NativeBrowserExitSchema = z.union([
  NativeBrowserInvocationSchema.extend({
    status: z.literal('denied'),
  }),
  NativeBrowserInvocationSchema.extend({
    status: z.literal('exited'),
    outcome: z.enum(['cancelled', 'stale', 'limit', 'unavailable']),
  }),
  NativeBrowserInvocationSchema.extend({
    status: z.literal('exited'),
    outcome: z.literal('ok'),
    text: z.string().min(1).max(NATIVE_BROWSER_MAX_BYTES),
  }),
])
export type NativeBrowserExit = z.infer<typeof NativeBrowserExitSchema>
