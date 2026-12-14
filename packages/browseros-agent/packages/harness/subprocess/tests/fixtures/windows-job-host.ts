import { dlopen, ptr } from 'bun:ffi'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { startWindowsJobSubprocess } from '../../src/backends/windows-job'

const waitTimeoutMs = 25_000

/** 三代进程通过真实文件提供已启动凭据，后代不继承被测输出管道。 */
export async function treePids(directory: string, timeoutMs = waitTimeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const pids = ['root', 'branch', 'leaf'].map((role) =>
        Number(readFileSync(join(directory, role), 'utf8')),
      )
      if (pids.every((pid) => Number.isSafeInteger(pid) && pid > 0)) return pids
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    await Bun.sleep(20)
  }
  throw new Error('Windows Job test process tree did not start')
}

export function treeCommand(
  directory: string,
  bun: string,
  lifetime: 'hold' | 'natural',
  source = import.meta.path,
) {
  return {
    executable: bun,
    args: ['--no-env-file', source, 'root', directory, lifetime],
    cwd: directory,
    env: process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {},
    maxOutputBytes: 128,
  }
}

/** 独立持有测试进程的真实句柄，回收证据来自 Windows 的等待结果。 */
export function watchProcesses(pids: readonly number[]) {
  const api = dlopen('kernel32.dll', {
    OpenProcess: { args: ['u32', 'i32', 'u32'], returns: 'ptr' },
    WaitForSingleObject: { args: ['ptr', 'u32'], returns: 'u32' },
    CloseHandle: { args: ['ptr'], returns: 'i32' },
  })
  const handles = pids.map((pid) => api.symbols.OpenProcess(0x100000, 0, pid))
  const close = () => {
    for (const handle of handles)
      if (handle !== null) api.symbols.CloseHandle(handle)
    api.close()
  }
  if (handles.some((handle) => handle === null)) {
    close()
    throw new Error('Cannot capture all Windows Job test process handles')
  }
  return {
    exited: () =>
      handles.map((handle) => api.symbols.WaitForSingleObject(handle, 0) === 0),
    async waitForExit() {
      const deadline = Date.now() + waitTimeoutMs
      while (Date.now() < deadline) {
        if (this.exited().every(Boolean)) return
        await Bun.sleep(20)
      }
      throw new Error('Windows Job member still running')
    },
    [Symbol.dispose]: close,
  }
}

function park() {
  setInterval(() => {}, 1000)
}

function childRole(directory: string, role: 'branch' | 'leaf') {
  Bun.spawn(
    [process.execPath, '--no-env-file', import.meta.path, role, directory],
    {
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'ignore',
      windowsHide: true,
    },
  ).unref()
}

/** 由内核拒绝内层进程创建，避免把软件替身误当真实归属失败。 */
async function verifyDeniedAssignment(directory: string, bun: string) {
  const api = dlopen('kernel32.dll', {
    CreateJobObjectW: { args: ['ptr', 'ptr'], returns: 'ptr' },
    SetInformationJobObject: {
      args: ['ptr', 'i32', 'ptr', 'u32'],
      returns: 'i32',
    },
    AssignProcessToJobObject: { args: ['ptr', 'ptr'], returns: 'i32' },
    OpenProcess: { args: ['u32', 'i32', 'u32'], returns: 'ptr' },
    CloseHandle: { args: ['ptr'], returns: 'i32' },
  })
  try {
    const job = api.symbols.CreateJobObjectW(null, null)
    assert(job)
    try {
      const limits = Buffer.alloc(144)
      const activeProcessLimit = 8
      limits.writeUInt32LE(activeProcessLimit, 16)
      limits.writeUInt32LE(1, 40)
      assert(
        api.symbols.SetInformationJobObject(job, 9, ptr(limits), limits.length),
      )
      const current = api.symbols.OpenProcess(0x100 | 1, 0, process.pid)
      assert(current)
      try {
        assert(api.symbols.AssignProcessToJobObject(job, current))
      } finally {
        api.symbols.CloseHandle(current)
      }
      const child = startWindowsJobSubprocess(
        treeCommand(directory, bun, 'hold'),
        new AbortController().signal,
      )
      assert.equal(await child.started, null)
      assert.deepEqual(await child.finished, {
        status: 'failed',
        reason: 'spawn',
      })
      assert.equal(await Bun.file(join(directory, 'root')).exists(), false)
    } finally {
      api.symbols.CloseHandle(job)
    }
  } finally {
    api.close()
  }
}

if (import.meta.main) {
  const [role, directory, value, source] = process.argv.slice(2)
  assert(role && directory)
  if (role === 'owner' || role === 'compiled') {
    assert(value)
    const lifetime = role === 'compiled' ? 'natural' : 'hold'
    const child = startWindowsJobSubprocess(
      treeCommand(directory, value, lifetime, source),
      new AbortController().signal,
    )
    assert(await child.started)
    const result = await child.finished
    assert.equal(result.status, 'exited')
    if (role === 'compiled') assert.equal(result.exit.exitCode, 23)
  } else if (role === 'denied') {
    assert(value)
    await verifyDeniedAssignment(directory, value)
  } else if (role === 'echo') {
    process.stdout.write(
      JSON.stringify({
        args: process.argv.slice(4),
        marker: process.env.JOB_PROBE_MARKER,
        ambient: process.env.HARNESS_JOB_AMBIENT ?? null,
      }),
    )
    process.stderr.write('界'.repeat(50_000))
  } else {
    assert(role === 'root' || role === 'branch' || role === 'leaf')
    writeFileSync(join(directory, role), String(process.pid))
    if (role === 'root') {
      childRole(directory, 'branch')
      if (value === 'natural') {
        const release = join(directory, 'release')
        while (!existsSync(release)) await Bun.sleep(10)
        process.stdout.write('root finished')
        process.exitCode = 23
      } else park()
    } else {
      if (role === 'branch') childRole(directory, 'leaf')
      park()
    }
  }
}
