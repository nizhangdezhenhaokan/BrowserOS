import { expect, test } from 'bun:test'
import { mkdir, mkdtemp, readdir, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startWindowsJobSubprocess } from '../src/backends/windows-job'
import { startWindowsJobWriteRestricted } from '../src/backends/windows-job-write-restricted'
import {
  treeCommand,
  treePids,
  watchProcesses,
} from './fixtures/windows-job-host'

const windows = test.skipIf(
  process.platform !== 'win32' || process.arch !== 'x64',
)
const timeout = 60_000

async function inDirectory(run: (directory: string) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'harness write '))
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

/** 从真实 NTFS DACL 核对本次写 SID 的撤回。 */
function acl(path: string) {
  const result = Bun.spawnSync(['icacls.exe', path])
  expect(result.exitCode).toBe(0)
  return result.stdout.toString()
}

windows(
  '受限令牌允许写入本次 NTFS 工作区并拒绝原本可写的对照目录',
  async () => {
    await inDirectory(async (root) => {
      const workspace = join(root, '本次 workspace')
      const outside = join(root, 'control')
      await Promise.all([mkdir(workspace), mkdir(outside)])
      const file = join(outside, 'control.txt')
      const baseline = acl(workspace)
      const script = `
      const { mkdirSync, writeFileSync } = require('node:fs');
      const file = process.argv[1];
      mkdirSync('nested');
      writeFileSync('nested/result.txt', 'inside');
      try { writeFileSync(file, 'outside'); console.log('wrote'); }
      catch (error) { console.log(error.code); }
    `
      const command = {
        ...treeCommand(workspace, process.execPath, 'hold'),
        args: ['--no-env-file', '-e', script, file],
        maxOutputBytes: 4096,
      }
      const ordinary = startWindowsJobSubprocess(
        command,
        AbortSignal.timeout(20_000),
      )
      expect(await ordinary.finished).toMatchObject({
        status: 'exited',
        exit: { exitCode: 0, stdout: { text: 'wrote\n' } },
      })
      expect(await Bun.file(file).text()).toBe('outside')
      await rm(file)
      await rm(join(workspace, 'nested', 'result.txt'))
      await rm(join(workspace, 'nested'), { recursive: true })
      const restricted = startWindowsJobWriteRestricted(
        command,
        AbortSignal.timeout(20_000),
      )
      expect(await restricted.started).toBeGreaterThan(0)
      expect(await restricted.finished).toMatchObject({
        status: 'exited',
        exit: {
          exitCode: 0,
          stdout: { text: expect.stringMatching(/^(EPERM|EACCES)\n$/) },
        },
      })
      expect(await Bun.file(file).exists()).toBe(false)
      const result = join(workspace, 'nested', 'result.txt')
      expect(await Bun.file(result).text()).toBe('inside')
      expect(acl(workspace)).toBe(baseline)
      expect(acl(result)).not.toContain('S-1-4-')
      expect(await readdir(workspace)).toEqual(['nested'])
    })
  },
  timeout,
)

windows(
  '受限令牌撤销时等原 Job 成员退出才撤回工作区写 SID',
  async () => {
    await inDirectory(async (workspace) => {
      const baseline = acl(workspace)
      const revoke = new AbortController()
      const child = startWindowsJobWriteRestricted(
        treeCommand(workspace, process.execPath, 'hold'),
        AbortSignal.any([revoke.signal, AbortSignal.timeout(40_000)]),
      )
      try {
        expect(await child.started).toBeGreaterThan(0)
        const pids = await treePids(workspace)
        using tree = watchProcesses(pids)
        expect(acl(workspace)).toContain('S-1-4-')
        revoke.abort()
        expect(await child.finished).toMatchObject({ status: 'exited' })
        expect(tree.exited()).toEqual([true, true, true])
        expect(acl(workspace)).toBe(baseline)
      } finally {
        revoke.abort()
        await child.finished
      }
    })
  },
  timeout,
)

windows(
  '拒绝非空工作区与重解析路径，启动失败撤回已施加的目录授权',
  async () => {
    await inDirectory(async (root) => {
      const workspace = join(root, 'workspace')
      const junction = join(root, 'alias')
      await mkdir(workspace)
      await mkdir(join(workspace, 'nested'))
      await symlink(root, junction, 'junction')
      for (const cwd of [workspace, join(junction, 'workspace', 'nested')]) {
        const child = startWindowsJobWriteRestricted(
          treeCommand(cwd, process.execPath, 'hold'),
          new AbortController().signal,
        )
        expect(await child.started).toBeNull()
        expect(await child.finished).toEqual({
          status: 'failed',
          reason: 'spawn',
        })
      }
      const empty = join(root, 'empty')
      await mkdir(empty)
      const baseline = acl(empty)
      const child = startWindowsJobWriteRestricted(
        treeCommand(empty, join(root, 'missing.exe'), 'hold'),
        new AbortController().signal,
      )
      expect(await child.started).toBeNull()
      expect(await child.finished).toEqual({
        status: 'failed',
        reason: 'spawn',
      })
      expect(await readdir(empty)).toEqual([])
      expect(acl(empty)).toBe(baseline)
    })
  },
  timeout,
)
