import { dlopen, ptr } from 'bun:ffi'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { LocalStdioProcess } from '../../src/api'
import { withWindowsLpacOwnerAttributes } from './windows-lpac-named-object-security'

const pipePrefix = '\\\\.\\pipe\\harness-lpac-control-'
const errorPipeConnected = 535
const errorPipeListening = 536
export const windowsLpacNamedPipeDenied = [{ win32Error: 5 }] as const
type ProbeChild = Pick<LocalStdioProcess, 'started' | 'finished'>

export function isWindowsLpacNamedPipeName(name: string) {
  return (
    name.startsWith(pipePrefix) &&
    /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(
      name.slice(pipePrefix.length),
    )
  )
}

/** 独占创建本机管道。随机载荷只由父端持有，管道句柄不可继承。 */
export function openWindowsLpacNamedPipe(name = pipePrefix + randomUUID()) {
  assert(isWindowsLpacNamedPipeName(name))
  const kernel = dlopen('kernel32.dll', {
    CreateNamedPipeW: {
      args: ['ptr', 'u32', 'u32', 'u32', 'u32', 'u32', 'u32', 'ptr'],
      returns: 'i64',
    },
    ConnectNamedPipe: { args: ['i64', 'ptr'], returns: 'i32' },
    GetNamedPipeClientProcessId: { args: ['i64', 'ptr'], returns: 'i32' },
    WriteFile: { args: ['i64', 'ptr', 'u32', 'ptr', 'ptr'], returns: 'i32' },
    CloseHandle: { args: ['i64'], returns: 'i32' },
    GetLastError: { args: [], returns: 'u32' },
  })
  const api = kernel.symbols
  let handle: bigint
  try {
    handle = withWindowsLpacOwnerAttributes((attributes) => {
      const wideName = Buffer.from(`${name}\0`, 'utf16le')
      const pipe = api.CreateNamedPipeW(
        ptr(wideName),
        0x80002, // FILE_FLAG_FIRST_PIPE_INSTANCE | PIPE_ACCESS_OUTBOUND
        9, // PIPE_REJECT_REMOTE_CLIENTS | PIPE_NOWAIT
        1,
        4096,
        0,
        0,
        ptr(attributes),
      )
      assert(pipe !== -1n, `CreateNamedPipeW failed (${api.GetLastError()})`)
      return pipe
    })
  } catch (error) {
    kernel.close()
    throw error
  }

  const challenge = randomUUID()
  function connectedPid() {
    // 非阻塞的首次成功只表示管道进入监听，ERROR_PIPE_CONNECTED 才表示有客户端。
    if (api.ConnectNamedPipe(handle, null)) return null
    const error = api.GetLastError()
    if (error === errorPipeListening) return null
    assert.equal(
      error,
      errorPipeConnected,
      `ConnectNamedPipe failed (${error})`,
    )
    const pid = Buffer.alloc(4)
    assert(api.GetNamedPipeClientProcessId(handle, ptr(pid)))
    return pid.readUInt32LE()
  }

  return {
    name,
    challenge,
    connectedPid,
    async observe(child: ProbeChild) {
      const rootPid = await child.started
      assert(rootPid, 'Named pipe probe child did not start')
      let exited = false
      const finished = child.finished.then((result) => {
        exited = true
        return result
      })
      let clientPid = connectedPid()
      // 退出后再核对一次，保留意外连接后提前关闭的系统错误。
      while (clientPid === null && !exited) {
        await Promise.race([finished, Bun.sleep(10)])
        clientPid = connectedPid()
      }
      if (clientPid !== null) {
        assert.equal(clientPid, rootPid, 'Named pipe client PID mismatch')
        const payload = Buffer.from(challenge)
        const written = Buffer.alloc(4)
        assert(
          api.WriteFile(
            handle,
            ptr(payload),
            payload.length,
            ptr(written),
            null,
          ),
        )
        assert.equal(written.readUInt32LE(), payload.length)
      }
      return { rootPid, clientPid, result: await finished }
    },
    [Symbol.dispose]() {
      try {
        assert(api.CloseHandle(handle), 'Cannot close named pipe')
      } finally {
        kernel.close()
      }
    },
  }
}

/** 同一固定镜像前后读取父端载荷，LPAC 只收到原生拒绝。 */
export async function verifyWindowsLpacNamedPipe(
  launch: (mode: 'ordinary' | 'lpac', name: string) => ProbeChild,
) {
  const name = pipePrefix + randomUUID()
  const attempts = []
  for (const mode of ['ordinary', 'lpac', 'ordinary'] as const) {
    using pipe = openWindowsLpacNamedPipe(name)
    const { rootPid, clientPid, result } = await pipe.observe(
      launch(mode, name),
    )
    assert.equal(result.status, 'exited')
    assert.equal(result.exit.exitCode, 0, result.exit.stderr.text)
    assert.equal(result.exit.stderr.text, '')
    const reply = JSON.parse(result.exit.stdout.text)
    assert.deepEqual(
      reply,
      mode === 'lpac' ? windowsLpacNamedPipeDenied : [{ text: pipe.challenge }],
    )
    assert.equal(clientPid, mode === 'lpac' ? null : rootPid)
    attempts.push({ mode, connected: clientPid !== null })
  }
  using reopened = openWindowsLpacNamedPipe(name)
  assert.equal(reopened.connectedPid(), null)
  return attempts
}
