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
import type { LocalCommand, LocalOutcome } from '../api'
import { retainProcessOutput } from '../output-retention'

/** 提取 DeepSeek 的双管道收集和 close 收尾，以原句柄确认直接子进程退出。 */
export function startLocalSubprocess(
  command: LocalCommand,
  signal: AbortSignal,
) {
  const stdout = retainProcessOutput(command.maxOutputBytes)
  const stderr = retainProcessOutput(command.maxOutputBytes)
  signal.throwIfAborted()
  let child: ReturnType<typeof spawn>
  try {
    child = spawn(command.executable, command.args, {
      cwd: command.cwd,
      env: command.env,
      stdio: ['ignore', 'pipe', 'pipe'],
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
    }
  }

  const startedProcess = Promise.withResolvers<number | null>()
  const finished = new Promise<LocalOutcome>((resolve) => {
    let started = false
    let failed = false
    function terminate() {
      if (!started || child.exitCode !== null || child.signalCode !== null)
        return
      try {
        // 只有 close 才释放原任务。发送信号和发送失败均不确认退出。
        child.kill('SIGKILL')
      } catch {
        // 进程与管道仍由原任务等待。
      }
    }
    const listener = addAbortListener(signal, terminate)
    child.once('spawn', () => {
      started = true
      startedProcess.resolve(child.pid ?? null)
      if (signal.aborted || failed) terminate()
    })
    child.on('error', () => {
      // 原生 spawn 失败后也会发 close。已启动后的 kill 错误仍等待实际退出。
      if (!started) failed = true
    })
    function pipeFailed() {
      failed = true
      terminate()
    }
    child.stdout?.on('data', (chunk: Buffer) => stdout.push(chunk))
    child.stderr?.on('data', (chunk: Buffer) => stderr.push(chunk))
    child.stdout?.on('error', pipeFailed)
    child.stderr?.on('error', pipeFailed)
    child.once('close', (exitCode, exitSignal) => {
      listener[Symbol.dispose]()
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
  return { started: startedProcess.promise, finished }
}
