import type { LocalCommand, LocalOutcome } from '../api'
import { retainProcessOutput } from '../output-retention'
import {
  jobMembers,
  openJobMember,
  openWindowsJob,
  processExited,
  readJobPipe,
  resumeJobRoot,
  type WindowsHandle,
  type WindowsJob,
  type WindowsJobAppContainer,
  type WindowsJobLaunch,
} from './windows-job-ffi'
import type { createWindowsJobStdin } from './windows-job-stdin'

const idlePollMs = 10

/** 终止前核对 Job 归属，持有每个已找到的成员句柄直到其实际退出。 */
function stopJobTree(owner: WindowsJob) {
  const pending = new Map<
    number,
    { handle: WindowsHandle; stopRequested: boolean }
  >()
  const memberCheck = Buffer.alloc(4)
  let list: Buffer = Buffer.alloc(8 + 16 * 8)
  return () => {
    const snapshot = jobMembers(owner, list)
    list = snapshot.buffer
    const { api } = owner
    for (const pid of snapshot.pids ?? []) {
      if (pid === owner.pid || pending.has(pid)) continue
      const handle = openJobMember(owner, pid, memberCheck)
      if (handle !== null) pending.set(pid, { handle, stopRequested: false })
    }
    for (const [pid, member] of pending) {
      if (processExited(api, member.handle)) {
        api.CloseHandle(member.handle)
        pending.delete(pid)
      } else {
        member.stopRequested ||= api.TerminateProcess(member.handle, 1) !== 0
      }
    }
    // 不用 TerminateJobObject 清空列表，原成员离开后仍复查在途创建。
    return snapshot.pids?.length === 0 && pending.size === 0
  }
}

interface ProtocolOutput {
  readonly ready: boolean
  readonly cancelled: boolean
  push(bytes: Uint8Array): void
  close(failed: boolean): void
  discard(): void
}

interface JobStdio {
  readonly stdin: ReturnType<typeof createWindowsJobStdin>
  readonly stdout: ProtocolOutput
  expired(): boolean
}

function drainPipe(
  owner: WindowsJob,
  handle: WindowsHandle,
  limit: number,
  protocol?: ProtocolOutput,
) {
  const output = retainProcessOutput(limit)
  const buffer = Buffer.alloc(64 * 1024)
  const count = Buffer.alloc(4)
  let closed = false
  let failed = false
  return {
    output,
    get closed() {
      return closed
    },
    get failed() {
      return failed
    },
    drain() {
      if (closed || protocol?.ready === false) return 0
      const read = readJobPipe(owner.api, handle, buffer, count)
      if (typeof read === 'number') {
        if (read) (protocol ?? output).push(buffer.subarray(0, read))
        return read
      }
      closed = true
      failed = read === 'failed'
      protocol?.close(failed)
      return 0
    },
  }
}

/** 单次命令与双向会话等待同一原 Job，双向会话另等父写端回收。 */
export async function finishWindowsJob(
  owner: WindowsJob,
  running: boolean,
  limit: number,
  signal: AbortSignal,
  stdio?: JobStdio,
): Promise<LocalOutcome> {
  const { api, root, job, stdout, stderr } = owner
  const out = drainPipe(owner, stdout, stdio ? 0 : limit, stdio?.stdout)
  const err = drainPipe(owner, stderr, limit)
  const stopTree = stopJobTree(owner)
  const pipeFailed = () => out.failed || err.failed || stdio?.stdin.failed
  const pipesClosed = () =>
    out.closed && err.closed && (!stdio || stdio.stdin.closed)
  let stopping = false
  let treeExited = false
  let rootStopRequested = false
  try {
    for (;;) {
      const bytes = out.drain() + err.drain()
      const rootExited = processExited(api, root)
      const force =
        (stdio ? stdio.expired() || stdio.stdout.cancelled : signal.aborted) ||
        pipeFailed() ||
        !running
      stopping ||= force || rootExited === true
      if (stopping) {
        // 根退出也收回仍在运行的后代，即使它们已经关闭或从未继承管道。
        stdio?.stdin.cancel()
        if (force) stdio?.stdout.discard()
        if (!rootExited && !rootStopRequested)
          rootStopRequested = api.TerminateProcess(root, 1) !== 0
        if (!treeExited) treeExited = stopTree() && rootExited === true
        if (rootExited && treeExited && pipesClosed()) break
      }
      await Bun.sleep(bytes > 0 ? 1 : idlePollMs)
    }
    if (!running) return { status: 'failed', reason: 'spawn' }
    if (pipeFailed()) return { status: 'failed', reason: 'pipe' }
    // 等待状态确认退出，仍允许退出码恰好为 Windows 的 STILL_ACTIVE 数值。
    const code = Buffer.alloc(4)
    const exitCode = api.GetExitCodeProcess(root, code)
      ? code.readUInt32LE()
      : null
    return {
      status: 'exited',
      exit: {
        exitCode,
        signal: null,
        stdout: out.output.finish(),
        stderr: err.output.finish(),
      },
    }
  } finally {
    api.CloseHandle(stdout)
    api.CloseHandle(stderr)
    api.CloseHandle(root)
    api.CloseHandle(job)
  }
}

/** 启动由现有 SubprocessService.run 显式选择的 Windows 单次命令。 */
export function startWindowsJobSubprocess(
  command: LocalCommand,
  signal: AbortSignal,
  launch?: WindowsJobLaunch,
  appContainer?: WindowsJobAppContainer,
) {
  signal.throwIfAborted()
  let owner: WindowsJob
  try {
    owner = openWindowsJob(command, false, launch, appContainer)
  } catch {
    return {
      started: Promise.resolve(null),
      finished: Promise.resolve<LocalOutcome>({
        status: 'failed',
        reason: 'spawn',
      }),
    }
  }
  const running = resumeJobRoot(owner, appContainer?.verifyRoot)
  return {
    started: Promise.resolve(running ? owner.pid : null),
    finished: finishWindowsJob(owner, running, command.maxOutputBytes, signal),
  }
}

export function runWindowsJobSubprocess(
  command: LocalCommand,
  signal: AbortSignal,
) {
  return startWindowsJobSubprocess(command, signal).finished
}
