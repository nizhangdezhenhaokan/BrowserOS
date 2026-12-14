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
import type { BigIntStats } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, win32 } from 'node:path'
import { WorkspaceReadError } from '../api'
import { isPathInside } from './path-boundary'

export interface WorkspaceRoot {
  readonly path: string
  readonly identity: Pick<BigIntStats, 'dev' | 'ino'>
}

/** 提取 DeepSeek 的设备和文件身份比较，缺少有效文件身份时关闭访问。 */
export function sameIdentity(
  left: WorkspaceRoot['identity'],
  right: WorkspaceRoot['identity'],
) {
  return left.ino !== 0n && left.dev === right.dev && left.ino === right.ino
}

export async function captureWorkspaceRoot(
  path: string,
): Promise<WorkspaceRoot> {
  if (
    !isAbsolute(path) ||
    (process.platform === 'win32' && win32.parse(path).root.length < 2)
  )
    throw new WorkspaceReadError('outside-workspace')
  const canonical = await realpath(path)
  const info = await stat(canonical, { bigint: true })
  if (!info.isDirectory() || info.ino === 0n)
    throw new WorkspaceReadError('outside-workspace')
  return Object.freeze({
    path: canonical,
    identity: Object.freeze({ dev: info.dev, ino: info.ino }),
  })
}

const windowsDevice =
  /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?: *\.|$)/i

/** 两个后端使用相同的模型相对路径校验。 */
export function workspaceCandidatePath(rootPath: string, path: string) {
  if (
    typeof path !== 'string' ||
    !path.trim() ||
    path.includes('\0') ||
    isAbsolute(path) ||
    win32.parse(path).root
  )
    throw new WorkspaceReadError('outside-workspace')
  if (
    process.platform === 'win32' &&
    path.split(/[\\/]/).some(
      (part) =>
        part !== '.' &&
        part !== '..' &&
        // biome-ignore lint/suspicious/noControlCharactersInRegex: Windows 文件名禁止这些控制字符
        (/[<>:"|?*\x00-\x1f]/.test(part) ||
          /[ .]$/.test(part) ||
          windowsDevice.test(part)),
    )
  )
    throw new WorkspaceReadError('outside-workspace')
  const candidate = resolve(rootPath, path)
  if (!isPathInside(rootPath, candidate))
    throw new WorkspaceReadError('outside-workspace')
  return candidate
}

/** 每次确认真实目标都核对原根目录的身份，覆盖 Windows 别名和 junction。 */
export async function resolveWorkspaceFile(root: WorkspaceRoot, path: string) {
  const input = workspaceCandidatePath(root.path, path)
  const canonical = await realpath(input)
  if (!isPathInside(root.path, canonical))
    throw new WorkspaceReadError('outside-workspace')
  let ancestor = canonical
  while (relative(root.path, ancestor) !== '') {
    const parent = dirname(ancestor)
    if (parent === ancestor) throw new WorkspaceReadError('outside-workspace')
    ancestor = parent
  }
  const [rootInfo, fileInfo] = await Promise.all([
    stat(ancestor, { bigint: true }),
    stat(canonical, { bigint: true }),
  ])
  if (!rootInfo.isDirectory() || !sameIdentity(root.identity, rootInfo))
    throw new WorkspaceReadError('outside-workspace')
  if (!fileInfo.isFile()) throw new WorkspaceReadError('not-file')
  return { canonical, info: fileInfo }
}
