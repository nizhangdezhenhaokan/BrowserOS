import { expect, test } from 'bun:test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { LocalCommand, LocalStdioProcess } from '../src/api'
import { startWindowsJobStdio } from '../src/backends/windows-job-stdio'
import {
  treeCommand,
  treePids,
  watchProcesses,
} from './fixtures/windows-job-host'

const windows = test.skipIf(
  process.platform !== 'win32' || process.arch !== 'x64',
)
const timeout = 50_000

async function withProcess(
  command: (directory: string) => LocalCommand,
  run: (
    process: LocalStdioProcess,
    directory: string,
    signal: AbortController,
  ) => Promise<void>,
) {
  const directory = await mkdtemp(join(tmpdir(), 'harness Job stdio '))
  const signal = new AbortController()
  let child: LocalStdioProcess | null = null
  try {
    child = startWindowsJobStdio(
      command(directory),
      AbortSignal.any([signal.signal, AbortSignal.timeout(timeout - 5000)]),
    )
    if (!child) throw new Error('无法启动 Job stdio 进程')
    expect(await child.started).toBeGreaterThan(0)
    await run(child, directory, signal)
  } finally {
    signal.abort()
    await child?.close()
    await rm(directory, {
      recursive: true,
      force: true,
      maxRetries: 6,
      retryDelay: 50,
    })
  }
}

function script(directory: string, source: string): LocalCommand {
  const command = treeCommand(directory, process.execPath, 'hold')
  return {
    ...command,
    args: ['--no-env-file', '-e', source],
    maxOutputBytes: 8,
  }
}

windows(
  'Job stdio 顺序完成异步写入，EOF 后仍交付全部输出',
  async () => {
    await withProcess(
      (directory) =>
        script(
          directory,
          'process.stderr.write("diagnostic"); process.stdout.write(await new Response(Bun.stdin.stream()).text())',
        ),
      async (child) => {
        const expected = '定额输出🙂'.repeat(16_000)
        const output = new Response(child.stdout).text()
        const writer = child.stdin.getWriter()
        try {
          await writer.write(new TextEncoder().encode(expected))
        } finally {
          writer.releaseLock()
        }
        const closed = child.close()
        expect(child.close()).toBe(closed)
        expect(await output).toBe(expected)
        expect(await closed).toEqual({
          status: 'exited',
          exit: {
            exitCode: 0,
            signal: null,
            stdout: { text: '', omittedBytes: 0 },
            stderr: { text: 'diagnost', omittedBytes: 2 },
          },
        })
      },
    )
  },
  timeout,
)

for (const action of ['abort', 'close'] as const) {
  windows(
    `Job stdio 在 ${action} 时取消被阻塞的原写入并回收三代进程`,
    async () => {
      await withProcess(
        (directory) => treeCommand(directory, process.execPath, 'hold'),
        async (child, directory, signal) => {
          using tree = watchProcesses(await treePids(directory))
          const writer = child.stdin.getWriter()
          const writing = writer.write(new Uint8Array(512 * 1024)).then(
            () => 'written',
            () => 'rejected',
          )
          try {
            expect(
              await Promise.race([
                writing,
                Bun.sleep(75).then(() => 'pending'),
              ]),
            ).toBe('pending')
            expect(tree.exited()).toEqual([false, false, false])
            if (action === 'abort') signal.abort()
            else expect(child.close()).toBe(child.finished)
            expect(await writing).toBe('rejected')
            expect(await child.finished).toMatchObject({
              status: 'exited',
              exit: { exitCode: 1 },
            })
            expect(tree.exited()).toEqual([true, true, true])
          } finally {
            writer.releaseLock()
          }
        },
      )
    },
    timeout,
  )
}

windows(
  'Job stdio 对慢 stdout 消费者施加背压并保留剩余协议字节',
  async () => {
    await withProcess(
      (directory) =>
        script(directory, 'process.stdout.write("x".repeat(512 * 1024))'),
      async (child) => {
        expect(
          await Promise.race([
            child.finished.then(() => 'exited'),
            Bun.sleep(75).then(() => 'pending'),
          ]),
        ).toBe('pending')
        expect(await new Response(child.stdout).text()).toBe(
          'x'.repeat(512 * 1024),
        )
        expect(await child.finished).toMatchObject({
          status: 'exited',
          exit: { exitCode: 0 },
        })
      },
    )
  },
  timeout,
)
