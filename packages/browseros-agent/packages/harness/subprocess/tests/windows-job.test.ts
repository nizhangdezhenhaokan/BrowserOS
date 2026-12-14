import { expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startWindowsJobSubprocess } from '../src/backends/windows-job'
import {
  treeCommand,
  treePids,
  watchProcesses,
} from './fixtures/windows-job-host'

const fixture = join(import.meta.dir, 'fixtures/windows-job-host.ts')
const windows = test.skipIf(
  process.platform !== 'win32' || process.arch !== 'x64',
)
const timeout = 55_000

async function inDirectory(run: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'harness Job '))
  try {
    await run(directory)
  } finally {
    await rm(directory, {
      recursive: true,
      force: true,
      maxRetries: 6,
      retryDelay: 50,
    })
  }
}

windows(
  'Windows Job 的 argv、显式环境和双管道字节限额',
  async () => {
    await inDirectory(async (directory) => {
      const args = [
        '',
        'a',
        'a b',
        'a"b',
        'a\\b',
        'a b\\',
        'a b\\\\',
        'a\\\\"b',
        '汉字',
      ]
      const marker = '--'
      const payload = JSON.stringify({ args, marker, ambient: null })
      const stdoutBytes = Buffer.byteLength(payload)
      const { HARNESS_JOB_AMBIENT: oldAmbient } = process.env
      process.env.HARNESS_JOB_AMBIENT = 'host-only'
      try {
        const child = startWindowsJobSubprocess(
          {
            executable: process.execPath,
            args: ['--no-env-file', fixture, 'echo', directory, ...args],
            cwd: directory,
            env: {
              ...treeCommand(directory, process.execPath, 'hold').env,
              JOB_PROBE_MARKER: marker,
            },
            maxOutputBytes: stdoutBytes,
          },
          AbortSignal.timeout(30_000),
        )
        expect(await child.started).toBeGreaterThan(0)
        expect(await child.finished).toEqual({
          status: 'exited',
          exit: {
            exitCode: 0,
            signal: null,
            stdout: { text: payload, omittedBytes: 0 },
            stderr: {
              text: '界'.repeat(Math.floor(stdoutBytes / 3)),
              omittedBytes: 150_000 - Math.floor(stdoutBytes / 3) * 3,
            },
          },
        })
      } finally {
        if (oldAmbient === undefined) delete process.env.HARNESS_JOB_AMBIENT
        else process.env.HARNESS_JOB_AMBIENT = oldAmbient
      }
    })
  },
  timeout,
)

for (const lifetime of ['natural', 'hold'] as const) {
  windows(
    `Windows Job 在 ${lifetime} 收回没有继承管道的两代后代`,
    async () => {
      await inDirectory(async (directory) => {
        const interrupt = new AbortController()
        const child = startWindowsJobSubprocess(
          treeCommand(directory, process.execPath, lifetime),
          AbortSignal.any([interrupt.signal, AbortSignal.timeout(30_000)]),
        )
        try {
          const pids = await treePids(directory)
          expect(await child.started).toBe(pids[0] ?? null)
          using tree = watchProcesses(pids)
          expect(tree.exited()).toEqual([false, false, false])
          if (lifetime === 'natural')
            await Bun.write(join(directory, 'release'), 'exit\n')
          else interrupt.abort()
          const result = await child.finished
          expect(result).toMatchObject({
            status: 'exited',
            exit: { exitCode: lifetime === 'natural' ? 23 : 1 },
          })
          expect(tree.exited()).toEqual([true, true, true])
        } finally {
          interrupt.abort()
          await child.finished
        }
      })
    },
    timeout,
  )
}

windows(
  'Windows Host 硬退出后 Job 回收全部后代',
  async () => {
    await inDirectory(async (directory) => {
      const host = Bun.spawn(
        [process.execPath, fixture, 'owner', directory, process.execPath],
        {
          stdin: 'ignore',
          stdout: 'ignore',
          stderr: 'inherit',
          windowsHide: true,
        },
      )
      try {
        using tree = watchProcesses(await treePids(directory))
        expect(tree.exited()).toEqual([false, false, false])
        host.kill('SIGKILL')
        await host.exited
        await tree.waitForExit()
      } finally {
        if (host.exitCode === null && host.signalCode === null)
          host.kill('SIGKILL')
        await host.exited
      }
    })
  },
  timeout,
)

windows(
  'Windows Job 归属失败时真实命令零启动',
  async () => {
    await inDirectory(async (directory) => {
      const result = Bun.spawnSync(
        [process.execPath, fixture, 'denied', directory, process.execPath],
        {
          timeout: 30_000,
          stdin: 'ignore',
          stdout: 'pipe',
          stderr: 'pipe',
          windowsHide: true,
        },
      )
      expect(result.stderr.toString()).toBe('')
      expect(result.exitCode).toBe(0)
    })
  },
  timeout,
)

windows(
  '独立 Windows exe 使用相同后端等待 Job 与输出关闭',
  async () => {
    await inDirectory(async (directory) => {
      const artifact = join(directory, 'Job Host.exe')
      const build = Bun.spawnSync(
        [
          process.execPath,
          'build',
          '--compile',
          '--target=bun-windows-x64',
          '--env=disable',
          fixture,
          '--outfile',
          artifact,
        ],
        { timeout: 25_000, stderr: 'pipe', stdout: 'pipe' },
      )
      if (build.exitCode !== 0) throw new Error(build.stderr.toString())
      const host = Bun.spawn(
        [artifact, 'compiled', directory, process.execPath, fixture],
        {
          stdin: 'ignore',
          stdout: 'ignore',
          stderr: 'inherit',
          windowsHide: true,
        },
      )
      try {
        using tree = watchProcesses(await treePids(directory))
        await Bun.write(join(directory, 'release'), 'exit\n')
        const deadline = setTimeout(() => host.kill('SIGKILL'), 10_000)
        try {
          expect(await host.exited).toBe(0)
        } finally {
          clearTimeout(deadline)
        }
        expect(tree.exited()).toEqual([true, true, true])
      } finally {
        if (host.exitCode === null && host.signalCode === null)
          host.kill('SIGKILL')
        await host.exited
      }
    })
  },
  timeout,
)
