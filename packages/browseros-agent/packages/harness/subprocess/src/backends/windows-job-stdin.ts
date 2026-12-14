import { ptr } from 'bun:ffi'
import type { WindowsHandle, WindowsJob } from './windows-job-ffi'

const ERROR_IO_PENDING = 997
const ERROR_IO_INCOMPLETE = 996
const overlappedSize = 32
const writeBlockBytes = 64 * 1024
const pollMs = 5

/** 父写端只有一个在途写入，取消后仍保留原 OVERLAPPED 和字节缓冲。 */
export function createWindowsJobStdin(
  api: WindowsJob['api'],
  handle: WindowsHandle,
  signal: AbortSignal,
) {
  let ending = false
  let cancelled = false
  let closed = false
  let failed = false
  let writing = false

  function onAbort() {
    // 未完成的原帧可能已有前缀抵达，先取消原写入并关闭该写端。
    if (writing) cancel()
  }

  function closeIfIdle() {
    if (!closed && ending && !writing) {
      closed = true
      signal.removeEventListener('abort', onAbort)
      api.CloseHandle(handle)
    }
  }

  function close() {
    ending = true
    closeIfIdle()
  }

  function cancel() {
    cancelled = true
    close()
  }

  async function writeBlock(
    bytes: Buffer,
    offset: number,
    overlapped: Buffer,
    count: Buffer,
  ) {
    overlapped.fill(0)
    count.fill(0)
    if (
      api.WriteFile(
        handle,
        ptr(bytes, offset),
        Math.min(bytes.length - offset, writeBlockBytes),
        ptr(count),
        ptr(overlapped),
      )
    )
      return count.readUInt32LE()
    if (api.GetLastError() !== ERROR_IO_PENDING)
      throw new Error('Windows Job stdin write failed')
    let cancelRequested = false
    for (;;) {
      if (cancelled && !cancelRequested) {
        cancelRequested = true
        api.CancelIoEx(handle, ptr(overlapped))
      }
      if (api.GetOverlappedResult(handle, ptr(overlapped), ptr(count), 0))
        return count.readUInt32LE()
      if (api.GetLastError() !== ERROR_IO_INCOMPLETE)
        throw new Error('Windows Job pending stdin write failed')
      await Bun.sleep(pollMs)
    }
  }

  async function write(chunk: Uint8Array) {
    if (ending) throw new Error('Windows Job stdin is closed')
    writing = true
    try {
      // 内核写入结束前持有自己的缓冲，调用者可以复用入参。
      const bytes = Buffer.from(chunk)
      const overlapped = Buffer.alloc(overlappedSize)
      const count = Buffer.alloc(4)
      let offset = 0
      while (offset < bytes.length) {
        if (cancelled) throw new Error('Windows Job stdin write cancelled')
        const written = await writeBlock(bytes, offset, overlapped, count)
        if (cancelled) throw new Error('Windows Job stdin write cancelled')
        if (written === 0)
          throw new Error('Windows Job stdin write made no progress')
        offset += written
      }
    } catch (error) {
      failed = !cancelled
      ending = true
      throw error
    } finally {
      writing = false
      closeIfIdle()
    }
  }

  // 空闲写端继续保留到 ACP 向原 session 发送取消或宽限到期。
  signal.addEventListener('abort', onAbort, { once: true })
  return {
    stream: new WritableStream<Uint8Array>({ write, close, abort: cancel }),
    close,
    cancel,
    get closed() {
      return closed
    },
    get failed() {
      return failed
    },
  }
}
