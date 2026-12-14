import type { LocalCommand, LocalStdioProcess } from '../api'
import { STDIO_CLOSE_GRACE_MS } from './local'
import { finishWindowsJob } from './windows-job'
import {
  openWindowsJob,
  resumeJobRoot,
  type WindowsHandle,
  type WindowsJob,
} from './windows-job-ffi'
import { createWindowsJobStdin } from './windows-job-stdin'

/** ACP 独占 stdout。背压时暂停读取，收尾时可丢弃剩余字节并继续排空。 */
function createProtocolOutput() {
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined
  let ended = false
  let discarded = false
  let cancelled = false
  const stream = new ReadableStream<Uint8Array>({
    start(value) {
      controller = value
    },
    cancel() {
      cancelled = true
      discarded = true
      ended = true
    },
  })
  function close(failed: boolean) {
    if (ended) return
    ended = true
    if (failed) controller?.error(new Error('Windows Job stdout read failed'))
    else controller?.close()
  }
  return {
    stream,
    get ready() {
      return discarded || (controller?.desiredSize ?? 0) > 0
    },
    get cancelled() {
      return cancelled
    },
    push(bytes: Uint8Array) {
      if (!discarded) controller?.enqueue(Uint8Array.from(bytes))
    },
    close,
    discard() {
      discarded = true
      close(false)
    },
  }
}

/** 双向命令复用 Job 进程 owner，保留协议取消与 stdin EOF 的宽限。 */
export function startWindowsJobStdio(
  command: LocalCommand,
  signal: AbortSignal,
): LocalStdioProcess | null {
  signal.throwIfAborted()
  let owner: WindowsJob & { readonly stdin: WindowsHandle }
  try {
    owner = openWindowsJob(command, true)
  } catch {
    return null
  }
  const stdin = createWindowsJobStdin(owner.api, owner.stdin, signal)
  const stdout = createProtocolOutput()
  let graceAt: number | undefined
  const beginGrace = () => {
    graceAt ??= performance.now() + STDIO_CLOSE_GRACE_MS
  }
  const running = resumeJobRoot(owner)
  const finished = finishWindowsJob(
    owner,
    running,
    command.maxOutputBytes,
    signal,
    {
      stdin,
      stdout,
      expired() {
        // 在 ACP 等待取消写入时也启动宽限，避免 close 等待自身完成。
        if (signal.aborted) beginGrace()
        return graceAt !== undefined && performance.now() >= graceAt
      },
    },
  )
  return Object.freeze({
    stdin: stdin.stream,
    stdout: stdout.stream,
    started: Promise.resolve(running ? owner.pid : null),
    finished,
    close() {
      beginGrace()
      stdin.close()
      return finished
    },
  })
}
