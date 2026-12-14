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
import { trimTrailingPartialUtf8 } from '@browseros/harness-core-api/text/utf8-prefix'
import type { ProcessOutput } from './api'

const decoder = new TextDecoder()

/** 只复制可保留的字节，继续统计后续输出。 */
export function retainProcessOutput(maxBytes: number) {
  const prefix = new Uint8Array(maxBytes)
  let held = 0
  let total = 0
  return {
    push(bytes: Uint8Array) {
      total += bytes.length
      const retained = bytes.subarray(0, maxBytes - held)
      prefix.set(retained, held)
      held += retained.length
    },
    finish(): ProcessOutput {
      const bytes = prefix.subarray(0, held)
      const kept = total > held ? trimTrailingPartialUtf8(bytes) : bytes
      return { text: decoder.decode(kept), omittedBytes: total - kept.length }
    },
  }
}
