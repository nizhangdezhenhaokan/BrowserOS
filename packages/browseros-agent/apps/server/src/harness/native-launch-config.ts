import { win32 } from 'node:path'
import { NativeClientConnectParamsSchema } from '@browseros/harness-protocol/native/client-connection'
import {
  type HostIpcLaunchIdentity,
  HostIpcLaunchIdentitySchema,
} from '@browseros/harness-protocol/native/host-ipc'
import type { NativeProfileBinding } from '@browseros/harness-protocol/native/profile-binding'

export interface NativeLaunchConfig {
  readonly database: string
  readonly identity: HostIpcLaunchIdentity & {
    readonly profileBinding: NativeProfileBinding
  }
  readonly extensionId: string
}

/** 入口只接受 Chromium 启动描述中的数据库、主体和扩展身份。 */
export function parseNativeLaunchConfig(
  args: readonly string[],
): NativeLaunchConfig {
  const [
    mode,
    database,
    browserEpoch,
    launchId,
    profileId,
    subjectId,
    flag,
    id,
  ] = args
  if (
    args.length !== 8 ||
    mode !== '--native-stdio' ||
    !database ||
    win32.parse(database).root.length < 2 ||
    !win32.isAbsolute(database) ||
    flag !== '--client-extension-id'
  )
    throw new Error('Invalid Native Host launch arguments')

  const identity = HostIpcLaunchIdentitySchema.safeParse({
    browserEpoch,
    launchId,
    profileBinding: { profileId, subjectId },
  })
  const client = NativeClientConnectParamsSchema.safeParse({ extensionId: id })
  if (!identity.success || !identity.data.profileBinding || !client.success)
    throw new Error('Invalid Native Host launch identity')

  return {
    database,
    identity: {
      ...identity.data,
      profileBinding: identity.data.profileBinding,
    },
    extensionId: client.data.extensionId,
  }
}
