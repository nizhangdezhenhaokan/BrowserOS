/**
 * MIT License
 *
 * Copyright (c) 2026 DeepSeek
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
import { spawn } from 'node:child_process'
import { addAbortListener } from 'node:events'
import { Readable, Writable } from 'node:stream'
import type { LocalCommand, LocalOutcome, LocalStdioProcess } from '../api'
import { retainProcessOutput } from '../output-retention'

export const STDIO_CLOSE_GRACE_MS = 1_000

/** 复用 DeepSeek 的管道观察，原 close 确认直接子进程退出。 */
function startProcess(
  command: LocalCommand,
  signal: AbortSignal,
  duplex: boolean,
) {
  const stdout = retainProcessOutput(command.maxOutputBytes)
  const stderr = retainProcessOutput(command.maxOutputBytes)
  signal.throwIfAborted()
  let child: ReturnType<typeof spawn>
  try {
    child = spawn(command.executable, command.args, {
      cwd: command.cwd,
      env: command.env,
      stdio: [duplex ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
    })
  } catch {
    return {
      started: Promise.resolve(null),
      finished: Promise.resolve<LocalOutcome>({
        status: 'failed',
        reason: 'spawn',
      }),
      child: null,
      closeInput: () => {},
    }
  }

  const startedProcess = Promise.withResolvers<number | null>()
  let forceTimer: ReturnType<typeof setTimeout> | undefined
  let terminate: () => void = () => {}
  let inputClosing = false
  function forceAfterGrace() {
    // 给协议取消和 stdin EOF 一个窗口。超时只请求终止，仍等原 close。
    forceTimer ??= setTimeout(() => terminate(), STDIO_CLOSE_GRACE_MS)
    forceTimer.unref?.()
  }
  function closeInput() {
    if (inputClosing) return
    inputClosing = true
    if (child.exitCode !== null || child.signalCode !== null) return
    forceAfterGrace()
    try {
      child.stdin?.end()
    } catch {
      terminate()
    }
  }
  const finished = new Promise<LocalOutcome>((resolve) => {
    let started = false
    let failed = false
    let forceRequested = false
    terminate = () => {
      forceRequested = true
      if (!started || child.exitCode !== null || child.signalCode !== null)
        return
      try {
        // 只有 close 才释放原任务。发送信号和发送失败均不确认退出。
        child.kill('SIGKILL')
      } catch {
        // 进程与管道仍由原任务等待。
      }
    }
    const onAbort = duplex ? forceAfterGrace : terminate
    const listener = addAbortListener(signal, onAbort)
    child.once('spawn', () => {
      started = true
      startedProcess.resolve(child.pid ?? null)
      if (failed || forceRequested) terminate()
      else if (signal.aborted) onAbort()
    })
    child.on('error', () => {
      // 原生 spawn 失败后也会发 close。已启动后的 kill 错误仍等待实际退出。
      if (!started) failed = true
    })
    function pipeFailed() {
      failed = true
      terminate()
    }
    if (!duplex) child.stdout?.on('data', (chunk: Buffer) => stdout.push(chunk))
    child.stderr?.on('data', (chunk: Buffer) => stderr.push(chunk))
    child.stdout?.on('error', pipeFailed)
    child.stderr?.on('error', pipeFailed)
    child.stdin?.on('error', pipeFailed)
    child.once('close', (exitCode, exitSignal) => {
      listener[Symbol.dispose]()
      clearTimeout(forceTimer)
      startedProcess.resolve(null)
      if (failed) {
        resolve({ status: 'failed', reason: started ? 'pipe' : 'spawn' })
        return
      }
      resolve({
        status: 'exited',
        exit: {
          exitCode,
          signal: exitSignal,
          stdout: stdout.finish(),
          stderr: stderr.finish(),
        },
      })
    })
  })
  // PID 只用于观测首次启动，退出权威仍是原句柄完成的 close。
  return { started: startedProcess.promise, finished, child, closeInput }
}

export function startLocalSubprocess(
  command: LocalCommand,
  signal: AbortSignal,
) {
  const { started, finished } = startProcess(command, signal, false)
  return { started, finished }
}

/** stdout 只供协议读取，stderr 仍由进程 owner 限量收集。 */
export function startLocalStdio(
  command: LocalCommand,
  signal: AbortSignal,
): LocalStdioProcess | null {
  const { child, started, finished, closeInput } = startProcess(
    command,
    signal,
    true,
  )
  if (!child) return null
  const { stdin, stdout } = child
  const close = () => {
    closeInput()
    return finished
  }
  try {
    if (!stdin || !stdout) throw new Error('子进程缺少协议管道')
    return Object.freeze({
      stdin: Writable.toWeb(stdin) as WritableStream<Uint8Array>,
      // Node 与 DOM 的 BYOB 类型签名不同，原始 stdout 始终产出字节。
      stdout: Readable.toWeb(stdout) as unknown as ReadableStream<Uint8Array>,
      started,
      finished,
      close,
    })
  } catch {
    // 已取得原子进程时保留它的退出屏障，即使管道适配失败。
    closeInput()
    return Object.freeze({
      stdin: new WritableStream<Uint8Array>(),
      stdout: new ReadableStream<Uint8Array>({
        start(stream) {
          stream.close()
        },
      }),
      started: Promise.resolve(null),
      finished,
      close,
    })
  }
}
