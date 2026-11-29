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
import {
  type CredentialMaterial,
  type CredentialSource,
  credentialRef,
} from './api'

/** 提取 DeepSeek 的平台查找规则。Windows 环境名称大小写等价。 */
function lookupKey(name: string): string {
  return process.platform === 'win32' ? name.toUpperCase() : name
}

/** 仅在 Host 启动时捕获允许的值，后续解析读取这份私有快照。 */
export function createLaunchEnvCredentialSource(
  allowlist: readonly string[],
  environment: Readonly<Record<string, string | undefined>>,
): CredentialSource {
  const allowed = new Set(
    allowlist.map((name) => lookupKey(credentialRef(name))),
  )
  const captured = new Map<string, CredentialMaterial | null>()
  const revision = crypto.randomUUID()
  for (const name of Object.keys(environment)) {
    const key = lookupKey(name)
    if (!allowed.has(key)) continue
    if (captured.has(key)) throw new Error('启动环境中的凭据名称重复')
    const value = environment[name]
    captured.set(key, value ? Object.freeze({ key: value, revision }) : null)
  }
  return async (reference, signal) =>
    signal.aborted ? null : (captured.get(lookupKey(reference)) ?? null)
}
