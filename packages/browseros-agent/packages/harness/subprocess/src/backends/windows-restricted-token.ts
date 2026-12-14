import { dlopen, ptr } from 'bun:ffi'
import type { WindowsHandle, WindowsJobLaunch } from './windows-job-ffi'

const TOKEN_ACCESS = 0x8b // ASSIGN_PRIMARY | DUPLICATE | QUERY | ADJUST_DEFAULT
const TOKEN_DEFAULT_DACL = 6
const TOKEN_LOGON_SID = 28
const WRITE_RESTRICTED_TOKEN = 0x1 | 0x4 | 0x8
const DACL_SECURITY_INFORMATION = 4
const LABEL_SECURITY_INFORMATION = 0x10
const SE_FILE_OBJECT = 1
export const GRANT_ACCESS = 1
export const REVOKE_ACCESS = 4

/** 接入 Bun FFI 和现有 Job 启动，动态加载仅发生在显式装配后。 */
function loadSecurityApi() {
  const { symbols: kernel } = dlopen('kernel32.dll', {
    OpenProcess: { args: ['u32', 'i32', 'u32'], returns: 'ptr' },
    CloseHandle: { args: ['ptr'], returns: 'i32' },
    LocalFree: { args: ['ptr'], returns: 'ptr' },
    GetLastError: { args: [], returns: 'u32' },
  })
  const { symbols: security } = dlopen('advapi32.dll', {
    OpenProcessToken: { args: ['ptr', 'u32', 'ptr'], returns: 'i32' },
    GetTokenInformation: {
      args: ['ptr', 'i32', 'ptr', 'u32', 'ptr'],
      returns: 'i32',
    },
    ConvertStringSidToSidW: { args: ['ptr', 'ptr'], returns: 'i32' },
    ConvertStringSecurityDescriptorToSecurityDescriptorW: {
      args: ['ptr', 'u32', 'ptr', 'ptr'],
      returns: 'i32',
    },
    GetSecurityDescriptorSacl: {
      args: ['ptr', 'ptr', 'ptr', 'ptr'],
      returns: 'i32',
    },
    CreateRestrictedToken: {
      args: ['ptr', 'u32', 'u32', 'ptr', 'u32', 'ptr', 'u32', 'ptr', 'ptr'],
      returns: 'i32',
    },
    SetTokenInformation: {
      args: ['ptr', 'i32', 'ptr', 'u32'],
      returns: 'i32',
    },
    SetEntriesInAclW: { args: ['u32', 'ptr', 'ptr', 'ptr'], returns: 'u32' },
    GetSecurityInfo: {
      args: ['ptr', 'i32', 'u32', 'ptr', 'ptr', 'ptr', 'ptr', 'ptr'],
      returns: 'u32',
    },
    SetSecurityInfo: {
      args: ['ptr', 'i32', 'u32', 'ptr', 'ptr', 'ptr', 'ptr'],
      returns: 'u32',
    },
    CreateProcessAsUserW: {
      args: [
        'ptr',
        'ptr',
        'ptr',
        'ptr',
        'ptr',
        'i32',
        'u32',
        'ptr',
        'ptr',
        'ptr',
        'ptr',
      ],
      returns: 'i32',
    },
  })
  return { ...kernel, ...security }
}

type SecurityApi = ReturnType<typeof loadSecurityApi>
let securityApi: SecurityApi | undefined

export function windowsSecurity() {
  securityApi ??= loadSecurityApi()
  return securityApi
}

function checkedPointer(buffer: Buffer, operation: string, offset = 0) {
  const value = buffer.readBigUInt64LE(offset)
  if (value === 0n) throw new Error(`Windows ${operation} returned null`)
  return value
}

function checkWin32(api: SecurityApi, ok: number, operation: string) {
  if (!ok)
    throw new Error(`Windows ${operation} failed (${api.GetLastError()})`)
}

export function sidFromString(api: SecurityApi, sid: string) {
  const slot = Buffer.alloc(8)
  const text = Buffer.from(`${sid}\0`, 'utf16le')
  checkWin32(
    api,
    api.ConvertStringSidToSidW(ptr(text), ptr(slot)),
    'SID conversion',
  )
  return checkedPointer(slot, 'SID conversion')
}

/** 沿用 DeepSeek 的 EXPLICIT_ACCESS_W 布局，继承由调用对象决定。 */
export function mergeAcl(
  api: SecurityApi,
  oldAcl: WindowsHandle,
  sid: WindowsHandle,
  mode: number,
  permissions: number,
  inheritance: number,
) {
  const entry = Buffer.alloc(48)
  entry.writeUInt32LE(permissions, 0)
  entry.writeUInt32LE(mode, 4)
  entry.writeUInt32LE(inheritance, 8)
  // TrusteeForm 为 TRUSTEE_IS_SID，其他 Trustee 字段保持零值。
  entry.writeBigUInt64LE(BigInt(sid), 40)
  const merged = Buffer.alloc(8)
  const status = api.SetEntriesInAclW(1, ptr(entry), oldAcl, ptr(merged))
  if (status !== 0) throw new Error(`Windows ACL merge failed (${status})`)
  return checkedPointer(merged, 'ACL merge')
}

/** 对原文件句柄合并或撤回本次 SID，保留其余访问项。 */
export function updateWindowsFileAcl(
  handle: WindowsHandle,
  sid: WindowsHandle,
  grant: { permissions: number; inheritance: number } | null,
) {
  const api = windowsSecurity()
  const slots = Buffer.alloc(16)
  const read = api.GetSecurityInfo(
    handle,
    SE_FILE_OBJECT,
    DACL_SECURITY_INFORMATION,
    null,
    null,
    ptr(slots),
    null,
    ptr(slots, 8),
  )
  if (read !== 0) throw new Error(`Windows file DACL read failed (${read})`)
  const acl = slots.readBigUInt64LE()
  const descriptor = slots.readBigUInt64LE(8)
  try {
    if (acl === 0n) throw new Error('Windows file requires an existing DACL')
    const merged = mergeAcl(
      api,
      acl,
      sid,
      grant ? GRANT_ACCESS : REVOKE_ACCESS,
      grant?.permissions ?? 0,
      grant?.inheritance ?? 0,
    )
    try {
      const applied = api.SetSecurityInfo(
        handle,
        SE_FILE_OBJECT,
        DACL_SECURITY_INFORMATION,
        null,
        null,
        merged,
        null,
      )
      if (applied !== 0)
        throw new Error(`Windows file DACL update failed (${applied})`)
    } finally {
      api.LocalFree(merged)
    }
  } finally {
    if (descriptor !== 0n) api.LocalFree(descriptor)
  }
}

/** 仅修改强制完整性标签，保留原句柄和描述符供退出或启动失败时恢复。 */
export function lowerWindowsFileIntegrity(
  handle: WindowsHandle,
  cleanup: (() => void)[],
) {
  const api = windowsSecurity()
  const slots = Buffer.alloc(16)
  const read = api.GetSecurityInfo(
    handle,
    SE_FILE_OBJECT,
    LABEL_SECURITY_INFORMATION,
    null,
    null,
    null,
    ptr(slots),
    ptr(slots, 8),
  )
  if (read !== 0) throw new Error(`Windows file label read failed (${read})`)
  const originalLabel = slots.readBigUInt64LE() || null
  const originalDescriptor = checkedPointer(slots, 'file label read', 8)
  cleanup.push(() => api.LocalFree(originalDescriptor))

  const sddl = Buffer.from('S:(ML;;NW;;;LW)\0', 'utf16le')
  checkWin32(
    api,
    api.ConvertStringSecurityDescriptorToSecurityDescriptorW(
      ptr(sddl),
      1,
      ptr(slots),
      null,
    ),
    'low integrity descriptor conversion',
  )
  const descriptor = checkedPointer(slots, 'low integrity descriptor')
  function setLabel(label: WindowsHandle | null) {
    const status = api.SetSecurityInfo(
      handle,
      SE_FILE_OBJECT,
      LABEL_SECURITY_INFORMATION,
      null,
      null,
      null,
      label,
    )
    if (status !== 0)
      throw new Error(`Windows file label update failed (${status})`)
  }
  try {
    const flags = Buffer.alloc(8)
    checkWin32(
      api,
      api.GetSecurityDescriptorSacl(
        descriptor,
        ptr(flags),
        ptr(slots),
        ptr(flags, 4),
      ),
      'low integrity label lookup',
    )
    const lowLabel = checkedPointer(slots, 'low integrity label lookup')
    cleanup.push(() => setLabel(originalLabel))
    setLabel(lowLabel)
  } finally {
    api.LocalFree(descriptor)
  }
}

function tokenInfo(api: SecurityApi, token: WindowsHandle, kind: number) {
  const size = Buffer.alloc(4)
  api.GetTokenInformation(token, kind, null, 0, ptr(size))
  const bytes = size.readUInt32LE()
  if (bytes < 8) throw new Error(`Windows token information ${kind} is missing`)
  const info = Buffer.alloc(bytes)
  checkWin32(
    api,
    api.GetTokenInformation(token, kind, ptr(info), bytes, ptr(size)),
    'token query',
  )
  return info
}

/** 受限 SID 使用当前登录会话、Everyone 和本次目录能力。 */
function restrictToken(
  api: SecurityApi,
  base: WindowsHandle,
  workspaceSid: WindowsHandle,
) {
  const logon = tokenInfo(api, base, TOKEN_LOGON_SID)
  // TokenLogonSid 返回一个含单组的 TOKEN_GROUPS，SID 内存由该缓冲持有。
  if (logon.length < 24 || logon.readUInt32LE() !== 1)
    throw new Error('Windows logon SID is missing')
  const logonSid = checkedPointer(logon, 'logon SID', 8)
  const worldSid = sidFromString(api, 'S-1-1-0')
  try {
    const sids = Buffer.alloc(3 * 16)
    sids.writeBigUInt64LE(logonSid, 0)
    sids.writeBigUInt64LE(worldSid, 16)
    sids.writeBigUInt64LE(BigInt(workspaceSid), 32)
    const slot = Buffer.alloc(8)
    checkWin32(
      api,
      api.CreateRestrictedToken(
        base,
        WRITE_RESTRICTED_TOKEN,
        0,
        null,
        0,
        null,
        3,
        ptr(sids),
        ptr(slot),
      ),
      'restricted token creation',
    )
    const token = checkedPointer(slot, 'restricted token creation')
    try {
      // 新建的 IPC 对象使用原登录 SID，文件目录能力只施加于本次工作区。
      const dacl = tokenInfo(api, token, TOKEN_DEFAULT_DACL)
      const merged = mergeAcl(
        api,
        checkedPointer(dacl, 'token default DACL'),
        logonSid,
        GRANT_ACCESS,
        0x10000000,
        0,
      )
      try {
        const info = Buffer.alloc(8)
        info.writeBigUInt64LE(merged)
        checkWin32(
          api,
          api.SetTokenInformation(
            token,
            TOKEN_DEFAULT_DACL,
            ptr(info),
            info.length,
          ),
          'token default DACL',
        )
      } finally {
        api.LocalFree(merged)
      }
      // 原查询缓冲在 Windows 完成对其内部 SID 的借用后才能释放。
      logon.readUInt32LE()
      dacl.readUInt32LE()
      return token
    } catch (error) {
      api.CloseHandle(token)
      throw error
    }
  } finally {
    api.LocalFree(worldSid)
  }
}

/** 返回借用原令牌的创建函数，调用方在创建完成后立即关闭令牌。 */
export function restrictedWindowsLaunch(
  api: SecurityApi,
  workspaceSid: WindowsHandle,
) {
  const current = api.OpenProcess(0x1000, 0, process.pid)
  if (current === null)
    throw new Error('Windows current process is unavailable')
  const token = (() => {
    const slot = Buffer.alloc(8)
    try {
      checkWin32(
        api,
        api.OpenProcessToken(current, TOKEN_ACCESS, ptr(slot)),
        'process token open',
      )
    } finally {
      api.CloseHandle(current)
    }
    const base = checkedPointer(slot, 'process token open')
    try {
      return restrictToken(api, base, workspaceSid)
    } finally {
      api.CloseHandle(base)
    }
  })()
  const launch: WindowsJobLaunch = (...args) =>
    api.CreateProcessAsUserW(token, ...args)
  return { launch, close: () => api.CloseHandle(token) }
}
