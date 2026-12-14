import { createHash, randomUUID } from 'node:crypto'
import { readdirSync } from 'node:fs'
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
  restrictedWindowsLaunch,
  sidFromString,
  updateWindowsFileAcl,
  windowsSecurity,
} from './windows-restricted-token'

const DIRECTORY_ACCESS = 0x00060021 // READ_CONTROL | WRITE_DAC | FILE_LIST_DIRECTORY | FILE_TRAVERSE
const WORKSPACE_WRITE = 0x00110156

/** 原样提取私有目录 SID 算法。Copyright (c) 2026 DeepSeek，MIT 见 vendor/deepseek-harness/LICENSE。 */
function tempWriteSid(tempDir: string): string {
  const digest = createHash('sha256')
    .update('temp\0', 'utf8')
    .update(tempDir, 'utf8')
    .digest()
  const first = (digest.readUInt32LE(0) % (2 ** 30 - 1)) + 1
  const second = (digest.readUInt32LE(4) % (2 ** 30 - 1)) + 1
  return `S-1-4-${first}-${second}-1`
}

function prepareWorkspace(path: string) {
  const native = windowsDirectoryApi()
  const api = windowsSecurity()
  const directory = openWindowsNoReparse(
    native,
    windowsLocalNtPath(native, path),
    null,
    DIRECTORY_ACCESS,
    1,
    1,
  )
  let guard: WindowsHandle | undefined
  let sid: WindowsHandle | undefined
  let grantAttempted = false
  let closed = false
  function close() {
    if (closed) return
    closed = true
    try {
      if (grantAttempted && sid !== undefined)
        updateWindowsFileAcl(directory, sid, null)
    } finally {
      if (sid !== undefined) api.LocalFree(sid)
      if (guard !== undefined) api.CloseHandle(guard)
      api.CloseHandle(directory)
    }
  }
  try {
    requireWindowsNtfs(native, directory)
    if (readdirSync(path).length !== 0)
      throw new Error('Windows write workspace must be empty before launch')
    // 原目录相对的独占占位文件阻止并发使用和就地变成重解析点。
    guard = openWindowsNoReparse(
      native,
      '.harness-write-active',
      directory,
      0x10001,
      2,
      0x1040,
    )
    // 每次启动派生新 SID，硬退出留下的目录 ACE 也不能被后继调用复用。
    sid = sidFromString(api, tempWriteSid(`${path}\\${randomUUID()}`))
    grantAttempted = true
    updateWindowsFileAcl(directory, sid, {
      permissions: WORKSPACE_WRITE,
      inheritance: 3,
    })
    return { sid, close }
  } catch (error) {
    close()
    throw error
  }
}

/** 固定命令的 cwd 须由可信 Host 为本次调用准备，且位于可信父目录下。 */
export function startWindowsJobWriteRestricted(
  command: LocalCommand,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  let workspace: ReturnType<typeof prepareWorkspace> | undefined
  try {
    workspace = prepareWorkspace(command.cwd)
    const token = restrictedWindowsLaunch(windowsSecurity(), workspace.sid)
    try {
      const child = startWindowsJobSubprocess(command, signal, token.launch)
      return {
        started: child.started,
        finished: child.finished.finally(workspace.close),
      }
    } finally {
      token.close()
    }
  } catch {
    workspace?.close()
    return {
      started: Promise.resolve(null),
      finished: Promise.resolve<LocalOutcome>({
        status: 'failed',
        reason: 'spawn',
      }),
    }
  }
}
