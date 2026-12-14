import { dlopen, ptr } from 'bun:ffi'
import assert from 'node:assert/strict'
import {
  GRANT_ACCESS,
  mergeAcl,
  windowsSecurity,
} from '../../src/backends/windows-restricted-token'

/** 用当前进程的 TokenUser 创建仅包含该用户 SID 的 ACL。 */
function createOwnerAcl() {
  const api = windowsSecurity()
  const owner = api.OpenProcess(0x1000, 0, process.pid)
  assert(owner !== null, 'Cannot open the named object owner process')
  try {
    const slot = Buffer.alloc(8)
    assert(api.OpenProcessToken(owner, 8, ptr(slot)), 'Cannot open owner token')
    const token = slot.readBigUInt64LE()
    try {
      const size = Buffer.alloc(4)
      const found = api.GetTokenInformation(token, 1, null, 0, ptr(size))
      assert(!found && api.GetLastError() === 122 && size.readUInt32LE() >= 8)
      const user = Buffer.alloc(size.readUInt32LE())
      assert(
        api.GetTokenInformation(token, 1, ptr(user), user.length, ptr(size)),
        'Cannot read TokenUser',
      )
      const sid = user.readBigUInt64LE()
      assert(sid !== 0n, 'TokenUser SID is null')
      return mergeAcl(api, 0n, sid, GRANT_ACCESS, 0x10000000, 0) // GENERIC_ALL
    } finally {
      api.CloseHandle(token)
    }
  } finally {
    api.CloseHandle(owner)
  }
}

/** 同步创建测试对象，调用期间持有用户 ACL 和不可继承的安全属性。 */
export function withWindowsLpacOwnerAttributes<T>(
  create: (attributes: Buffer) => T,
) {
  const security = dlopen('advapi32.dll', {
    InitializeSecurityDescriptor: { args: ['ptr', 'u32'], returns: 'i32' },
    SetSecurityDescriptorDacl: {
      args: ['ptr', 'i32', 'ptr', 'i32'],
      returns: 'i32',
    },
    SetSecurityDescriptorControl: {
      args: ['ptr', 'u16', 'u16'],
      returns: 'i32',
    },
  })
  try {
    const acl = createOwnerAcl()
    try {
      // 同一缓冲区持有 x64 SECURITY_ATTRIBUTES 和指针指向的 SECURITY_DESCRIPTOR。
      const attributes = Buffer.alloc(24 + 40)
      const descriptor = ptr(attributes.subarray(24))
      assert(security.symbols.InitializeSecurityDescriptor(descriptor, 1))
      assert(security.symbols.SetSecurityDescriptorDacl(descriptor, 1, acl, 0))
      assert(
        security.symbols.SetSecurityDescriptorControl(
          descriptor,
          0x1000,
          0x1000,
        ),
      ) // SE_DACL_PROTECTED
      attributes.writeUInt32LE(24)
      attributes.writeBigUInt64LE(BigInt(descriptor), 8)
      return create(attributes)
    } finally {
      windowsSecurity().LocalFree(acl)
    }
  } finally {
    security.close()
  }
}
