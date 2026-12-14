import { z } from 'zod'

const encoder = new TextEncoder()
const identity = z
  .string()
  .min(1)
  .max(256)
  .refine(
    (value) => !value.includes('\0') && encoder.encode(value).byteLength <= 256,
  )

/** 可信启动描述、握手和 Tab 授予共用同一对主体字段。 */
export const NativeProfileBindingSchema = z.strictObject({
  profileId: identity,
  subjectId: identity,
})

export type NativeProfileBinding = z.infer<typeof NativeProfileBindingSchema>

/** 缺省身份只用于两端均为健康探针的连接。 */
export function sameNativeProfileBinding(
  expected: NativeProfileBinding | undefined,
  actual: NativeProfileBinding | undefined,
): boolean {
  return (
    expected?.profileId === actual?.profileId &&
    expected?.subjectId === actual?.subjectId
  )
}
