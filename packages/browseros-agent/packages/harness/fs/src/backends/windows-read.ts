import { dlopen, type Pointer, ptr } from 'bun:ffi'
import { win32 } from 'node:path'
import {
  openWindowsNoReparse,
  requireWindowsNtfs,
  WindowsNativeOpenError,
  windowsDirectoryApi,
  windowsLocalNtPath,
} from '@browseros/harness-sandbox/backends/windows-no-reparse'
import { WorkspaceReadError } from '../api'
import { workspaceCandidatePath } from '../scope/workspace-root'
import { decodeWorkspaceText, readBoundedWorkspaceBytes } from './local-read'

const FILE_OPEN = 1
const FILE_DIRECTORY_FILE = 1
const FILE_NON_DIRECTORY_FILE = 0x40
const FILE_TYPE_DISK = 1
const FILE_TRAVERSE = 0x20
const FILE_READ_ATTRIBUTES = 0x80
const FILE_READ_DATA = 1
const FILE_SHARE_READ_DELETE = 5
const FILE_BASIC_INFO = 0
const FILE_STANDARD_INFO = 1
const FILE_ID_INFO = 18
const STATUS_REPARSE_POINT_ENCOUNTERED = 0xc000050b
const STATUS_FILE_IS_A_DIRECTORY = 0xc00000ba
const STATUS_SHARING_VIOLATION = 0xc0000043
const ERROR_HANDLE_EOF = 38
const ERROR_IO_INCOMPLETE = 996
const ERROR_IO_PENDING = 997

function loadFileApi() {
  return dlopen('kernel32.dll', {
    CloseHandle: { args: ['ptr'], returns: 'i32' },
    CreateEventW: { args: ['ptr', 'i32', 'i32', 'ptr'], returns: 'ptr' },
    GetFileType: { args: ['ptr'], returns: 'u32' },
    GetFileInformationByHandleEx: {
      args: ['ptr', 'i32', 'ptr', 'u32'],
      returns: 'i32',
    },
    GetLastError: { args: [], returns: 'u32' },
    ReadFile: { args: ['ptr', 'ptr', 'u32', 'ptr', 'ptr'], returns: 'i32' },
    GetOverlappedResult: { args: ['ptr', 'ptr', 'ptr', 'i32'], returns: 'i32' },
    CancelIoEx: { args: ['ptr', 'ptr'], returns: 'i32' },
  })
}

type FileApi = ReturnType<typeof loadFileApi>['symbols']
let fileLibrary: ReturnType<typeof loadFileApi> | undefined

/** 原生句柄由取得它的作用域负责关闭。 */
function ownHandle<T extends bigint | Pointer>(api: FileApi, handle: T) {
  return {
    handle,
    [Symbol.dispose]() {
      api.CloseHandle(handle)
    },
  }
}

function fileInfo(api: FileApi, handle: bigint, kind: number, size: number) {
  const info = Buffer.alloc(size)
  if (!api.GetFileInformationByHandleEx(handle, kind, ptr(info), size))
    throw new WorkspaceReadError('unavailable')
  return info
}

/** FILE_ID_INFO 包含卷序号和完整 128 位文件身份。 */
function fileIdentity(api: FileApi, handle: bigint) {
  const info = fileInfo(api, handle, FILE_ID_INFO, 24)
  if (!info.subarray(8).some(Boolean))
    throw new WorkspaceReadError('unavailable')
  return info.toString('hex')
}

function fileVersion(api: FileApi, handle: bigint) {
  if (api.GetFileType(handle) !== FILE_TYPE_DISK)
    throw new WorkspaceReadError('not-file')
  const standard = fileInfo(api, handle, FILE_STANDARD_INFO, 24)
  if (standard[21]) throw new WorkspaceReadError('not-file')
  if (standard[20]) throw new WorkspaceReadError('changed')
  const size = standard.readBigInt64LE(8)
  if (size < 0n) throw new WorkspaceReadError('unavailable')
  const times = fileInfo(api, handle, FILE_BASIC_INFO, 40)
  return {
    size,
    identity: fileIdentity(api, handle),
    writeAndChangeTime: times.toString('hex', 16, 32),
  }
}

function verifyVersion(
  before: ReturnType<typeof fileVersion>,
  after: ReturnType<typeof fileVersion>,
) {
  if (
    before.identity !== after.identity ||
    before.size !== after.size ||
    before.writeAndChangeTime !== after.writeAndChangeTime
  )
    throw new WorkspaceReadError('changed')
}

/** 取消的是原 OVERLAPPED。即使撤权，也要观察完成后才能交还缓冲和句柄。 */
async function readBlock(
  api: FileApi,
  file: bigint,
  data: Buffer,
  offset: number,
  length: number,
  position: number,
  overlapped: Buffer,
  count: Buffer,
  assertCurrent: () => void,
) {
  overlapped.writeBigUInt64LE(0n, 0)
  overlapped.writeBigUInt64LE(0n, 8)
  overlapped.writeBigUInt64LE(BigInt(position), 16)
  const operation = ptr(overlapped)
  if (!api.ReadFile(file, ptr(data, offset), length, null, operation)) {
    const status = api.GetLastError()
    if (status === ERROR_HANDLE_EOF) return { bytesRead: 0 }
    if (status !== ERROR_IO_PENDING) throw new WorkspaceReadError('unavailable')
  }
  let interruption: { readonly reason: unknown } | undefined
  for (;;) {
    if (!interruption) {
      try {
        assertCurrent()
      } catch (reason) {
        interruption = { reason }
        api.CancelIoEx(file, operation)
      }
    }
    const completed = api.GetOverlappedResult(file, operation, ptr(count), 0)
    const status = completed ? 0 : api.GetLastError()
    if (status !== ERROR_IO_INCOMPLETE) {
      if (interruption) throw interruption.reason
      if (completed) return { bytesRead: count.readUInt32LE() }
      if (status === ERROR_HANDLE_EOF) return { bytesRead: 0 }
      throw new WorkspaceReadError('unavailable')
    }
    await Bun.sleep(5)
  }
}

/** Host 显式选用根句柄读取。本次授权固定卷与目录身份。 */
export function bindWindowsWorkspaceRoot(
  path: string,
  selectedIdentity?: string,
) {
  const directories = windowsDirectoryApi()
  fileLibrary ??= loadFileApi()
  const api = fileLibrary.symbols
  // 保留真实目录拼写，禁止在内核检查前经 realpath 解析链接。
  const rootPath = path.replace(/[\\/]+$/, '')
  const openRoot = () =>
    openWindowsNoReparse(
      directories,
      windowsLocalNtPath(directories, rootPath),
      null,
      FILE_TRAVERSE | FILE_READ_ATTRIBUTES,
      FILE_OPEN,
      FILE_DIRECTORY_FILE,
    )
  function currentRootIdentity() {
    using root = ownHandle(api, openRoot())
    requireWindowsNtfs(directories, root.handle)
    return fileIdentity(api, root.handle)
  }
  let expectedRoot: string
  try {
    expectedRoot = currentRootIdentity()
    // 比对就在登记时捕获的身份上完成，后续仍只认同一目录对象。
    if (selectedIdentity !== undefined && selectedIdentity !== expectedRoot)
      throw new WorkspaceReadError('outside-workspace')
  } catch (error) {
    if (
      error instanceof WindowsNativeOpenError &&
      error.status === STATUS_REPARSE_POINT_ENCOUNTERED
    )
      throw new WorkspaceReadError('outside-workspace')
    throw error
  }

  return async (
    relativePath: string,
    maxBytes: number,
    assertCurrent: () => void,
    afterReadChunk?: () => Promise<void>,
  ) => {
    const target = win32.relative(
      rootPath,
      workspaceCandidatePath(rootPath, relativePath),
    )
    if (!target) throw new WorkspaceReadError('not-file')
    const openFile = (root: bigint, access: number) =>
      openWindowsNoReparse(
        directories,
        target,
        root,
        access,
        FILE_OPEN,
        FILE_NON_DIRECTORY_FILE,
        FILE_SHARE_READ_DELETE,
      )
    try {
      assertCurrent()
      using root = ownHandle(api, openRoot())
      if (fileIdentity(api, root.handle) !== expectedRoot)
        throw new WorkspaceReadError('outside-workspace')
      assertCurrent()
      // 读期间允许名称被替换并复核身份，排除普通写句柄同时修改字节。
      using file = ownHandle(
        api,
        openFile(root.handle, FILE_READ_DATA | FILE_READ_ATTRIBUTES),
      )
      const before = fileVersion(api, file.handle)
      if (before.size > BigInt(maxBytes))
        throw new WorkspaceReadError('too-large')
      const nativeEvent = api.CreateEventW(null, 1, 0, null)
      if (nativeEvent === null) throw new WorkspaceReadError('unavailable')
      using event = ownHandle(api, nativeEvent)
      const overlapped = Buffer.alloc(32)
      overlapped.writeBigUInt64LE(BigInt(event.handle), 24)
      const count = Buffer.alloc(4)
      const content = await readBoundedWorkspaceBytes(
        async (data, offset, length, position) => {
          assertCurrent()
          const result = await readBlock(
            api,
            file.handle,
            data,
            offset,
            length,
            position,
            overlapped,
            count,
            assertCurrent,
          )
          // 验收可在原 I/O 完成后暂停，此时文件和根句柄仍由本调用持有。
          if (afterReadChunk) await afterReadChunk()
          return result
        },
        before.size,
        maxBytes,
        assertCurrent,
      )
      verifyVersion(before, fileVersion(api, file.handle))
      {
        using entry = ownHandle(
          api,
          openFile(root.handle, FILE_READ_ATTRIBUTES),
        )
        verifyVersion(before, fileVersion(api, entry.handle))
      }
      if (currentRootIdentity() !== expectedRoot)
        throw new WorkspaceReadError('outside-workspace')
      return decodeWorkspaceText(content)
    } catch (error) {
      if (error instanceof WindowsNativeOpenError) {
        if (error.status === STATUS_REPARSE_POINT_ENCOUNTERED)
          throw new WorkspaceReadError('outside-workspace')
        if (error.status === STATUS_FILE_IS_A_DIRECTORY)
          throw new WorkspaceReadError('not-file')
        if (error.status === STATUS_SHARING_VIOLATION)
          throw new WorkspaceReadError('unavailable')
      }
      throw error
    } finally {
      assertCurrent()
    }
  }
}
