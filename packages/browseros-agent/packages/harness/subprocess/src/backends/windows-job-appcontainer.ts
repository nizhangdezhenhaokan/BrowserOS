import { dlopen, ptr } from 'bun:ffi'
import { createHash, randomUUID } from 'node:crypto'
import { win32 } from 'node:path'
import {
  openWindowsNoReparse,
  requireWindowsNtfs,
  windowsDirectoryApi,
  windowsLocalNtPath,
} from '@browseros/harness-sandbox/backends/windows-no-reparse'
import type { LocalCommand, LocalOutcome } from '../api'
import { startWindowsJobSubprocess } from './windows-job'
import type { WindowsHandle } from './windows-job-ffi'
import {
  lowerWindowsFileIntegrity,
  sidFromString,
  updateWindowsFileAcl,
  windowsSecurity,
} from './windows-restricted-token'

const ACL_ACCESS = 0x60080 // READ_CONTROL | WRITE_DAC | FILE_READ_ATTRIBUTES
const FILE_READ_DATA = 1
const WRITE_OWNER = 0x80000
const READ_EXECUTE = { permissions: 0x1200a9, inheritance: 0 }
const READ_DATA = { permissions: 0x120089, inheritance: 0 } // FILE_GENERIC_READ
const WRITE_DATA = { permissions: 0x100002, inheritance: 0 } // SYNCHRONIZE | FILE_WRITE_DATA
const TOKEN_DUPLICATE_AND_QUERY = 0xa
const TOKEN_CAPABILITIES = 30
const TOKEN_APP_CONTAINER_SID = 31
const SE_GROUP_ENABLED = 4

function deploymentFileLeaf(
  cwd: string,
  name: string,
  native: ReturnType<typeof windowsDirectoryApi>,
) {
  // 文件只由可信部署目录定位，排除路径、流、DOS 设备和 Win32 名称别名。
  if (
    !name ||
    win32.basename(name) !== name ||
    Array.from(name).some((char) => char.charCodeAt(0) < 32) ||
    /[<>:"|?*]/.test(name) ||
    /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/i.test(
      name,
    )
  )
    throw new Error('Windows LPAC requires a fixed deployment file name')
  windowsLocalNtPath(native, `${cwd}\\${name}`)
  return name
}

/** Chromium 的固定 registryRead 能力。Winsock 加载提供程序需要读注册表。 */
function registryReadSid() {
  const digest = createHash('sha256').update('REGISTRYREAD', 'utf16le').digest()
  const rids = Array.from({ length: 8 }, (_, index) =>
    digest.readUInt32LE(index * 4),
  )
  return `S-1-15-3-1024-${rids.join('-')}`
}

/** 沿用 Chromium 的逐调用身份注册，不生成默认可写的包目录。 */
function loadAppContainerApi() {
  const { symbols: profile } = dlopen('userenv.dll', {
    DeriveAppContainerSidFromAppContainerName: {
      args: ['ptr', 'ptr'],
      returns: 'i32',
    },
  })
  const { symbols: identity } = dlopen('kernelbase.dll', {
    AppContainerRegisterSid: { args: ['ptr', 'ptr', 'ptr'], returns: 'i32' },
    AppContainerUnregisterSid: { args: ['ptr'], returns: 'i32' },
    GetFileInformationByHandle: { args: ['ptr', 'ptr'], returns: 'i32' },
  })
  const { symbols: security } = dlopen('advapi32.dll', {
    FreeSid: { args: ['ptr'], returns: 'ptr' },
    EqualSid: { args: ['ptr', 'ptr'], returns: 'i32' },
    DuplicateToken: { args: ['ptr', 'i32', 'ptr'], returns: 'i32' },
    AccessCheck: {
      args: ['ptr', 'ptr', 'u32', 'ptr', 'ptr', 'ptr', 'ptr', 'ptr'],
      returns: 'i32',
    },
  })
  return { ...profile, ...identity, ...security }
}

let appContainerApi: ReturnType<typeof loadAppContainerApi> | undefined

/** 适配 Chromium 的真实 ACL 判定，区分普通 AC 和 LPAC。 */
function isLowPrivilege(
  api: ReturnType<typeof loadAppContainerApi>,
  token: bigint,
) {
  const security = windowsSecurity()
  const slot = Buffer.alloc(8)
  if (!api.DuplicateToken(token, 2, ptr(slot))) return false
  const impersonation = slot.readBigUInt64LE()
  try {
    // 普通应用包与受限应用包分别获得不同权限，无需探测宿主文件。
    const sddl = Buffer.from(
      'O:SYG:SYD:(A;;0x3;;;WD)(A;;0x1;;;S-1-15-2-1)(A;;0x2;;;S-1-15-2-2)\0',
      'utf16le',
    )
    if (
      !security.ConvertStringSecurityDescriptorToSecurityDescriptorW(
        ptr(sddl),
        1,
        ptr(slot),
        null,
      )
    )
      return false
    const descriptor = slot.readBigUInt64LE()
    try {
      const mapping = Buffer.alloc(16)
      const privileges = Buffer.alloc(64)
      const result = Buffer.alloc(12)
      result.writeUInt32LE(privileges.length)
      return (
        api.AccessCheck(
          descriptor,
          impersonation,
          0x02000000,
          ptr(mapping),
          ptr(privileges),
          ptr(result),
          ptr(result, 4),
          ptr(result, 8),
        ) !== 0 &&
        result.readUInt32LE(8) !== 0 &&
        result.readUInt32LE(4) === 2
      )
    } finally {
      security.LocalFree(descriptor)
    }
  } finally {
    security.CloseHandle(impersonation)
  }
}

function verifyRoot(
  root: WindowsHandle,
  sid: bigint,
  registryRead: WindowsHandle,
  api: ReturnType<typeof loadAppContainerApi>,
) {
  const security = windowsSecurity()
  const tokenSlot = Buffer.alloc(8)
  if (
    !security.OpenProcessToken(root, TOKEN_DUPLICATE_AND_QUERY, ptr(tokenSlot))
  )
    return false
  const token = tokenSlot.readBigUInt64LE()
  const size = Buffer.alloc(4)
  const tokenSid = Buffer.alloc(80)
  const capabilities = Buffer.alloc(96)
  try {
    return (
      security.GetTokenInformation(
        token,
        TOKEN_APP_CONTAINER_SID,
        ptr(tokenSid),
        tokenSid.length,
        ptr(size),
      ) !== 0 &&
      tokenSid.readBigUInt64LE() !== 0n &&
      api.EqualSid(sid, tokenSid.readBigUInt64LE()) !== 0 &&
      security.GetTokenInformation(
        token,
        TOKEN_CAPABILITIES,
        ptr(capabilities),
        capabilities.length,
        ptr(size),
      ) !== 0 &&
      capabilities.readUInt32LE() === 1 &&
      capabilities.readBigUInt64LE(8) !== 0n &&
      api.EqualSid(registryRead, capabilities.readBigUInt64LE(8)) !== 0 &&
      (capabilities.readUInt32LE(16) & SE_GROUP_ENABLED) !== 0 &&
      isLowPrivilege(api, token)
    )
  } finally {
    security.CloseHandle(token)
  }
}

/** 用原打开句柄的卷序号及文件索引区分对象，硬链接不能扩大授权。 */
function singleLinkedFile(
  api: ReturnType<typeof loadAppContainerApi>,
  handle: bigint,
) {
  const info = Buffer.alloc(52)
  if (
    !api.GetFileInformationByHandle(handle, ptr(info)) ||
    (info.readUInt32LE() & 0x410) !== 0 || // FILE_ATTRIBUTE_REPARSE_POINT | DIRECTORY
    info.readUInt32LE(40) !== 1
  )
    throw new Error(
      'Windows LPAC requires a regular file with exactly one NTFS link',
    )
  return {
    identity: `${info.readUInt32LE(28)}:${info.readBigUInt64LE(44)}`,
    empty: info.readBigUInt64LE(32) === 0n,
  }
}

export type WindowsLpacFileGrants = {
  readonly readOnlyInput?: string
  readonly writableOutput?: string
}

/** 可信 Host 预置独立 NTFS 目录，固定 exe 位于该目录且只有一个硬链接。 */
export function startWindowsJobAppContainer(
  command: LocalCommand,
  signal: AbortSignal,
  { readOnlyInput, writableOutput }: WindowsLpacFileGrants = {},
) {
  signal.throwIfAborted()
  const cleanup: (() => void)[] = []
  function close() {
    const failures: unknown[] = []
    for (const release of cleanup.splice(0).reverse()) {
      try {
        release()
      } catch (error) {
        failures.push(error)
      }
    }
    if (failures.length)
      throw new AggregateError(failures, 'Windows LPAC cleanup failed')
  }
  try {
    const native = windowsDirectoryApi()
    const cwd = command.cwd.replaceAll('/', '\\')
    const executable = command.executable.replaceAll('/', '\\')
    if (win32.dirname(executable) !== cwd || !/\.exe$/i.test(executable))
      throw new Error(
        'Windows LPAC requires a fixed executable in its deployment directory',
      )
    windowsLocalNtPath(native, executable)
    appContainerApi ??= loadAppContainerApi()
    const api = appContainerApi
    const security = windowsSecurity()
    const directory = openWindowsNoReparse(
      native,
      windowsLocalNtPath(native, cwd),
      null,
      ACL_ACCESS,
      1,
      1,
    )
    cleanup.push(() => security.CloseHandle(directory))
    requireWindowsNtfs(native, directory)
    const image = openWindowsNoReparse(
      native,
      win32.basename(executable),
      directory,
      ACL_ACCESS,
      1,
      0x40,
      1,
    )
    cleanup.push(() => security.CloseHandle(image))
    const targets = [directory, image].map((handle) => ({
      handle,
      grant: READ_EXECUTE,
    }))
    const imageIdentity = singleLinkedFile(api, image).identity
    let inputIdentity: string | undefined
    if (readOnlyInput !== undefined) {
      // 数据读取权让原句柄参与 Windows 共享检查。仅 DACL 权限不足以锁住目录项。
      const input = openWindowsNoReparse(
        native,
        deploymentFileLeaf(cwd, readOnlyInput, native),
        directory,
        ACL_ACCESS | FILE_READ_DATA,
        1,
        0x40,
        1,
      )
      // 只读共享锁住原输入的内容和目录项，直到按同一对象撤回 ACE。
      cleanup.push(() => security.CloseHandle(input))
      inputIdentity = singleLinkedFile(api, input).identity
      if (inputIdentity === imageIdentity)
        throw new Error(
          'Windows LPAC input and executable must be distinct files',
        )
      targets.push({ handle: input, grant: READ_DATA })
    }
    if (writableOutput !== undefined) {
      // 保持原目录项，允许子进程共享写入，拒绝删除和重命名。
      const output = openWindowsNoReparse(
        native,
        deploymentFileLeaf(cwd, writableOutput, native),
        directory,
        ACL_ACCESS | FILE_READ_DATA | WRITE_OWNER,
        1,
        0x40,
        3, // FILE_SHARE_READ | FILE_SHARE_WRITE
      )
      cleanup.push(() => security.CloseHandle(output))
      const { identity, empty } = singleLinkedFile(api, output)
      if (!empty || identity === imageIdentity || identity === inputIdentity)
        throw new Error('Windows LPAC requires a distinct, empty output file')
      lowerWindowsFileIntegrity(output, cleanup)
      targets.push({ handle: output, grant: WRITE_DATA })
    }

    const name = Buffer.from(`GensideAI.Harness.${randomUUID()}\0`, 'utf16le')
    const sidSlot = Buffer.alloc(8)
    const derived = api.DeriveAppContainerSidFromAppContainerName(
      ptr(name),
      ptr(sidSlot),
    )
    const sid = sidSlot.readBigUInt64LE()
    if (derived < 0 || sid === 0n)
      throw new Error(`Windows LPAC SID derivation failed (${derived})`)
    cleanup.push(() => api.FreeSid(sid))
    const description = Buffer.from('GensideAI Harness\0', 'utf16le')
    const registered = api.AppContainerRegisterSid(
      sid,
      ptr(name),
      ptr(description),
    )
    if (registered < 0)
      throw new Error(
        `Windows LPAC identity registration failed (${registered})`,
      )
    cleanup.push(() => {
      const status = api.AppContainerUnregisterSid(sid)
      if (status < 0)
        throw new Error(`Windows LPAC unregister failed (${status})`)
    })
    for (const { handle, grant } of targets) {
      cleanup.push(() => updateWindowsFileAcl(handle, sid, null))
      updateWindowsFileAcl(handle, sid, grant)
    }

    // 固定能力只有注册表读取，网络授权 SID 始终缺席。
    const registryRead = sidFromString(security, registryReadSid())
    cleanup.push(() => security.LocalFree(registryRead))
    // SECURITY_CAPABILITIES 和 SID_AND_ATTRIBUTES 共用原缓冲，直到创建结束。
    const storage = Buffer.alloc(24 + 16)
    const securityCapabilities = storage.subarray(0, 24)
    const capabilityEntry = storage.subarray(24)
    capabilityEntry.writeBigUInt64LE(BigInt(registryRead))
    capabilityEntry.writeUInt32LE(SE_GROUP_ENABLED, 8)
    securityCapabilities.writeBigUInt64LE(sid)
    securityCapabilities.writeBigUInt64LE(BigInt(ptr(capabilityEntry)), 8)
    securityCapabilities.writeUInt32LE(1, 16)
    const child = startWindowsJobSubprocess(command, signal, undefined, {
      securityCapabilities,
      verifyRoot: (root) => verifyRoot(root, sid, registryRead, api),
    })
    return { started: child.started, finished: child.finished.finally(close) }
  } catch {
    return {
      started: Promise.resolve(null),
      finished: Promise.resolve().then((): LocalOutcome => {
        close()
        return { status: 'failed', reason: 'spawn' }
      }),
    }
  }
}
