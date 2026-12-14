import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { LocalStdioProcess } from '../../src/api'
import type { WindowsHandle } from '../../src/backends/windows-job-ffi'
import { withWindowsLpacOwnerAttributes } from './windows-lpac-named-object-security'

const mappingPrefix = 'Local\\harness-lpac-mapping-'
export const windowsLpacNamedMappingDenied =
  'OpenFileMappingW ERROR_ACCESS_DENIED (5)'
type ProbeChild = Pick<LocalStdioProcess, 'started' | 'finished'>

export function isWindowsLpacNamedMappingName(name: string) {
  return (
    name.startsWith(mappingPrefix) &&
    /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(
      name.slice(mappingPrefix.length),
    )
  )
}

/** 两端以同一大小映射 ASCII UUID，在同步调用结束后释放视图。 */
async function openWindowsNamedMappingApi() {
  const { dlopen, ptr, toArrayBuffer } = await import('bun:ffi')
  const kernel = dlopen('kernel32.dll', {
    CreateFileMappingW: {
      args: ['i64', 'ptr', 'u32', 'u32', 'u32', 'ptr'],
      returns: 'ptr',
    },
    OpenFileMappingW: { args: ['u32', 'i32', 'ptr'], returns: 'ptr' },
    MapViewOfFile: {
      args: ['ptr', 'u32', 'u32', 'u32', 'u64'],
      returns: 'ptr',
    },
    UnmapViewOfFile: { args: ['ptr'], returns: 'i32' },
    CloseHandle: { args: ['ptr'], returns: 'i32' },
    GetLastError: { args: [], returns: 'u32' },
    SetLastError: { args: ['u32'], returns: 'void' },
  })
  const api = kernel.symbols
  const byteLength = 36
  return {
    api,
    ptr,
    byteLength,
    withView<T>(
      handle: WindowsHandle,
      access: number,
      use: (view: Buffer) => T,
    ) {
      const view = api.MapViewOfFile(handle, access, 0, 0, BigInt(byteLength))
      if (view === null)
        throw new Error(`MapViewOfFile failed (${api.GetLastError()})`)
      let result: T
      let unmapError: number | undefined
      try {
        result = use(Buffer.from(toArrayBuffer(view, 0, byteLength)))
      } finally {
        if (!api.UnmapViewOfFile(view)) unmapError = api.GetLastError()
      }
      if (unmapError !== undefined)
        throw new Error(`UnmapViewOfFile failed (${unmapError})`)
      return result
    },
    [Symbol.dispose]() {
      kernel.close()
    },
  }
}

/** 子进程只请求 FILE_MAP_READ，证据区分打开对象与映射视图。 */
export async function probeWindowsLpacNamedMapping(name: string) {
  using mapping = await openWindowsNamedMappingApi()
  const { api, ptr } = mapping
  const wideName = Buffer.from(`${name}\0`, 'utf16le')
  const handle = api.OpenFileMappingW(4, 0, ptr(wideName)) // FILE_MAP_READ
  if (handle === null) {
    const error = api.GetLastError()
    if (error === 5) return 'OpenFileMappingW ERROR_ACCESS_DENIED (5)'
    throw new Error(`OpenFileMappingW failed (${error})`)
  }
  let reply: string
  let closeError: number | undefined
  try {
    reply = mapping.withView(handle, 4, (view) => view.toString('ascii'))
  } finally {
    if (!api.CloseHandle(handle)) closeError = api.GetLastError()
  }
  if (closeError !== undefined)
    throw new Error(`CloseHandle failed (${closeError})`)
  return reply
}

/** 父端创建页文件支持的独占测试对象，持有同一映射至本轮验收结束。 */
export async function createWindowsLpacNamedMapping(
  name = mappingPrefix + randomUUID(),
) {
  assert(isWindowsLpacNamedMappingName(name))
  const mapping = await openWindowsNamedMappingApi()
  const { api, ptr } = mapping
  let handle: WindowsHandle
  try {
    handle = withWindowsLpacOwnerAttributes((attributes) => {
      const wideName = Buffer.from(`${name}\0`, 'utf16le')
      api.SetLastError(0)
      const created = api.CreateFileMappingW(
        -1n, // INVALID_HANDLE_VALUE
        ptr(attributes),
        4, // PAGE_READWRITE
        0,
        mapping.byteLength,
        ptr(wideName),
      )
      const error = api.GetLastError()
      assert(created !== null, `CreateFileMappingW failed (${error})`)
      if (error === 183) {
        api.CloseHandle(created)
        throw new Error('Named mapping already exists')
      }
      return created
    })
  } catch (error) {
    mapping[Symbol.dispose]()
    throw error
  }
  return {
    name,
    publishChallenge() {
      const challenge = randomUUID()
      const written = mapping.withView(handle, 2, (view) =>
        view.write(challenge, 'ascii'),
      ) // FILE_MAP_WRITE
      assert.equal(written, mapping.byteLength)
      return challenge
    },
    [Symbol.dispose]() {
      try {
        assert(
          api.CloseHandle(handle),
          `CloseHandle failed (${api.GetLastError()})`,
        )
      } finally {
        mapping[Symbol.dispose]()
      }
    },
  }
}

/** 固定 Bun 命令取得测试对象名称，随机载荷只通过映射传递。 */
export function windowsLpacNamedMappingProbeArgs(name: string) {
  assert(isWindowsLpacNamedMappingName(name))
  return [
    '--no-env-file',
    '-e',
    `const openWindowsNamedMappingApi = (${openWindowsNamedMappingApi.toString()});\nconsole.log(await (${probeWindowsLpacNamedMapping.toString()})(process.argv[1]))`,
    name,
  ]
}

/** 前后普通 Job 核对同一对象的不同载荷，最终确认名称随最后的句柄消失。 */
export async function verifyWindowsLpacNamedMapping(
  launch: (mode: 'ordinary' | 'lpac', name: string) => ProbeChild,
) {
  const name = mappingPrefix + randomUUID()
  const attempts = []
  {
    using mapping = await createWindowsLpacNamedMapping(name)
    for (const mode of ['ordinary', 'lpac', 'ordinary'] as const) {
      const challenge = mapping.publishChallenge()
      const child = launch(mode, name)
      assert(await child.started, 'Named mapping probe child did not start')
      const result = await child.finished
      assert.equal(result.status, 'exited')
      assert.equal(result.exit.exitCode, 0, result.exit.stderr.text)
      assert.equal(result.exit.stderr.text, '')
      const read = result.exit.stdout.text === `${challenge}\n`
      if (mode === 'lpac')
        assert.equal(
          result.exit.stdout.text,
          `${windowsLpacNamedMappingDenied}\n`,
        )
      assert.equal(read, mode === 'ordinary')
      attempts.push({ mode, read })
    }
  }

  using mapping = await openWindowsNamedMappingApi()
  const { api, ptr } = mapping
  const wideName = Buffer.from(`${name}\0`, 'utf16le')
  const leftover = api.OpenFileMappingW(4, 0, ptr(wideName))
  if (leftover !== null) {
    api.CloseHandle(leftover)
    throw new Error('Named mapping is still present after the parent closed it')
  }
  assert.equal(api.GetLastError(), 2) // ERROR_FILE_NOT_FOUND
  return attempts
}
