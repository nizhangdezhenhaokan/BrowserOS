/**
 * 工具派发信号合成。监听与解除逻辑改自 DeepSeek Harness 的 tools/src/index.ts。
 *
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

const readAborted = Object.getOwnPropertyDescriptor(
  AbortSignal.prototype,
  'aborted',
)?.get

/** 使用原生读口，避免同名自定义属性更改本次取消观察。 */
export function toolSignalAborted(signal: AbortSignal): boolean {
  if (!(signal instanceof AbortSignal) || readAborted === undefined)
    throw new Error('工具调用需要原生 AbortSignal')
  return Reflect.apply(readAborted, signal, [])
}

/** 合成本次 signal，保留调用、上下文与期限 owner 各自的控制权。 */
export function fuseToolSignals(...input: readonly AbortSignal[]) {
  const sources = [...new Set(input)]
  for (const source of sources) toolSignalAborted(source)
  // 与 SQLite 租约一样，监听私有的原生依赖信号，源上的监听器无法截断它。
  let combined: AbortSignal | undefined = AbortSignal.any(sources)
  const controller = new AbortController()
  const dispose = (): void => {
    combined?.removeEventListener('abort', abort)
    combined = undefined
  }
  const abort = (): void => {
    // 原因由各 owner 保留，合成信号只传递停止通知。
    dispose()
    controller.abort()
  }
  if (toolSignalAborted(combined)) abort()
  else combined.addEventListener('abort', abort, { once: true })
  return Object.freeze({ signal: controller.signal, dispose })
}
