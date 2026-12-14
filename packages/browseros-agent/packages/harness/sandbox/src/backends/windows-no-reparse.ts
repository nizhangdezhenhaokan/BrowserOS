import { dlopen, ptr } from 'bun:ffi'

const OBJ_CASE_INSENSITIVE = 0x40
const OBJ_DONT_REPARSE = 0x1000
const FILE_SHARE_READ_WRITE = 3
const FILE_PERSISTENT_ACLS = 8

export class WindowsNativeOpenError extends Error {
  constructor(readonly status: number) {
    super('Windows native open failed')
  }
}

function loadDirectoryApi() {
  const { symbols: kernel } = dlopen('kernel32.dll', {
    QueryDosDeviceW: { args: ['ptr', 'ptr', 'u32'], returns: 'u32' },
    GetVolumeInformationByHandleW: {
      args: ['ptr', 'ptr', 'u32', 'ptr', 'ptr', 'ptr', 'ptr', 'u32'],
      returns: 'i32',
    },
  })
  const { symbols: native } = dlopen('ntdll.dll', {
    NtCreateFile: {
      args: [
        'ptr',
        'u32',
        'ptr',
        'ptr',
        'ptr',
        'u32',
        'u32',
        'u32',
        'u32',
        'ptr',
        'u32',
      ],
      returns: 'i32',
    },
  })
  return { ...kernel, ...native }
}

let directoryApi: ReturnType<typeof loadDirectoryApi> | undefined

export function windowsDirectoryApi() {
  if (process.platform !== 'win32' || process.arch !== 'x64')
    throw new Error('Windows native directory operations require Windows x64')
  directoryApi ??= loadDirectoryApi()
  return directoryApi
}

/** 两个工作区后端从同一已打开句柄核对 NTFS。 */
export function requireWindowsNtfs(
  api: ReturnType<typeof loadDirectoryApi>,
  directory: bigint,
) {
  const volume = Buffer.alloc(32)
  const flags = Buffer.alloc(4)
  if (
    !api.GetVolumeInformationByHandleW(
      directory,
      null,
      0,
      null,
      null,
      ptr(flags),
      ptr(volume),
      volume.length / 2,
    ) ||
    volume.toString('utf16le').split('\0', 1)[0] !== 'NTFS' ||
    (flags.readUInt32LE() & FILE_PERSISTENT_ACLS) === 0
  )
    throw new Error('Windows workspace requires NTFS with persistent ACLs')
}

/** 只解析盘符，后续每级文件系统路径交给内核拒绝重解析。 */
export function windowsLocalNtPath(
  api: ReturnType<typeof loadDirectoryApi>,
  path: string,
) {
  const local = path.replaceAll('/', '\\')
  const components = local.slice(3).split('\\')
  if (
    !/^[a-z]:\\/i.test(local) ||
    components.some((part) => !part || /[. ]$|[:\0]/.test(part))
  )
    throw new Error('Windows native path requires an absolute local directory')
  const drive = Buffer.from(`${local.slice(0, 2)}\0`, 'utf16le')
  const target = Buffer.alloc(4096)
  const size = api.QueryDosDeviceW(ptr(drive), ptr(target), target.length / 2)
  const volume = target.toString('utf16le', 0, size * 2).split('\0', 1)[0]
  if (!volume || !/^\\Device\\HarddiskVolume\d+$/i.test(volume))
    throw new Error('Windows native path requires a local disk volume')
  return `${volume}${local.slice(2)}`
}

/** 将 Codex 的 Win64 no-reparse 打开方式接入已有 Bun 运行时。 */
export function openWindowsNoReparse(
  api: ReturnType<typeof loadDirectoryApi>,
  name: string,
  root: bigint | null,
  access: number,
  disposition: number,
  options: number,
  share = FILE_SHARE_READ_WRITE,
) {
  const text = Buffer.from(`${name}\0`, 'utf16le')
  if (text.length > 0xffff) throw new Error('Windows native path is too long')
  // UNICODE_STRING 与 OBJECT_ATTRIBUTES 按 Windows SDK x64 对齐。
  const attributes = Buffer.alloc(48 + 16)
  attributes.writeUInt32LE(48, 0)
  attributes.writeBigUInt64LE(BigInt(root ?? 0), 8)
  attributes.writeBigUInt64LE(BigInt(ptr(attributes, 48)), 16)
  attributes.writeUInt32LE(OBJ_CASE_INSENSITIVE | OBJ_DONT_REPARSE, 24)
  attributes.writeUInt16LE(text.length - 2, 48)
  attributes.writeUInt16LE(text.length, 50)
  attributes.writeBigUInt64LE(BigInt(ptr(text)), 56)
  const handle = Buffer.alloc(8)
  const status = api.NtCreateFile(
    ptr(handle),
    access,
    ptr(attributes),
    ptr(Buffer.alloc(16)),
    null,
    0x80,
    share,
    disposition,
    options,
    null,
    0,
  )
  const value = handle.readBigUInt64LE()
  if (status < 0 || value === 0n || BigInt.asIntN(64, value) === -1n)
    throw new WindowsNativeOpenError(status >>> 0)
  return value
}
