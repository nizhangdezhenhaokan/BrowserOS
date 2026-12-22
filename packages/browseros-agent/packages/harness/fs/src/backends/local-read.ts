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
import { type BigIntStats, constants, realpathSync, statSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { WorkspaceReadError } from '../api'
import {
  resolveWorkspaceFile,
  sameIdentity,
  type WorkspaceRoot,
  workspaceCandidatePath,
} from '../scope/workspace-root'

interface ReadHandle {
  readonly stat: (options: { bigint: true }) => Promise<BigIntStats>
  readonly read: (
    buffer: Buffer,
    offset: number,
    length: number,
    position: number,
  ) => Promise<{ bytesRead: number }>
  readonly close: () => Promise<void>
}

export type OpenWorkspaceFile = (
  path: string,
  flags: number,
) => Promise<ReadHandle>

const CHUNK_BYTES = 64 * 1024
const READ_FLAGS =
  constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)

function sameVersion(left: BigIntStats, right: BigIntStats) {
  return (
    sameIdentity(left, right) &&
    left.size === right.size &&
    left.mtimeNs === right.mtimeNs &&
    left.ctimeNs === right.ctimeNs
  )
}

/** 两个文件后端沿用同一字节上限，并且只为增长探测多读一字节。 */
export async function readBoundedWorkspaceBytes(
  read: ReadHandle['read'],
  openedSize: bigint,
  maxBytes: number,
  assertCurrent: () => void,
) {
  if (openedSize > BigInt(maxBytes)) throw new WorkspaceReadError('too-large')
  const size = Number(openedSize)
  const buffer = Buffer.allocUnsafe(size + 1)
  let bytes = 0
  while (bytes < buffer.length) {
    const length = Math.min(buffer.length - bytes, CHUNK_BYTES)
    const { bytesRead } = await read(buffer, bytes, length, bytes)
    assertCurrent()
    if (bytesRead === 0) break
    bytes += bytesRead
  }
  if (bytes !== size) throw new WorkspaceReadError('changed')
  return buffer.subarray(0, bytes)
}

/** 文件版本确认后才解码，保留原 BOM、换行与字节计数。 */
export function decodeWorkspaceText(content: Buffer) {
  if (content.includes(0)) throw new WorkspaceReadError('not-text')
  try {
    return {
      text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
        content,
      ),
      bytes: content.length,
    }
  } catch {
    throw new WorkspaceReadError('not-text')
  }
}

function versionOf(
  canonical: string,
  { dev, ino, size, mtimeNs, ctimeNs }: BigIntStats,
) {
  return JSON.stringify([
    canonical,
    String(dev),
    String(ino),
    String(size),
    String(mtimeNs),
    String(ctimeNs),
  ])
}

/** 仅供已验证的根与相对路径在同步写出边界复核。只查身份和版本，不重读正文。 */
export function matchesLocalFileVersion(
  root: WorkspaceRoot,
  path: string,
  version: string,
) {
  try {
    const target = realpathSync(workspaceCandidatePath(root.path, path))
    const original = JSON.parse(version)
    if (
      target !== original[0] ||
      !sameIdentity(root.identity, statSync(root.path, { bigint: true }))
    )
      return false
    return versionOf(target, statSync(target, { bigint: true })) === version
  } catch {
    return false
  }
}

/** 提取 DeepSeek 的有界描述符读取。读前核对实际打开对象，读后复核路径与版本。 */
export async function readLocalWorkspaceText(
  root: WorkspaceRoot,
  path: string,
  maxBytes: number,
  assertCurrent: () => void,
  openFile: OpenWorkspaceFile = open,
  expectedVersion?: string,
) {
  const target = await resolveWorkspaceFile(root, path)
  assertCurrent()
  // 技能加载可在实际打开文件前限定接纳时的原路径和版本。
  const version = versionOf(target.canonical, target.info)
  if (expectedVersion !== undefined && version !== expectedVersion)
    throw new WorkspaceReadError('changed')
  const handle = await openFile(target.canonical, READ_FLAGS)
  let value: { text: string; bytes: number }

  try {
    assertCurrent()
    const opened = await handle.stat({ bigint: true })
    assertCurrent()
    if (!opened.isFile()) throw new WorkspaceReadError('not-file')
    if (!sameVersion(opened, target.info))
      throw new WorkspaceReadError('changed')
    const fresh = await resolveWorkspaceFile(root, path)
    assertCurrent()
    if (!sameVersion(opened, fresh.info))
      throw new WorkspaceReadError('changed')
    const content = await readBoundedWorkspaceBytes(
      handle.read.bind(handle),
      opened.size,
      maxBytes,
      assertCurrent,
    )

    const handleAfter = await handle.stat({ bigint: true })
    assertCurrent()
    if (!sameVersion(opened, handleAfter))
      throw new WorkspaceReadError('changed')

    value = decodeWorkspaceText(content)
  } finally {
    await handle.close()
  }
  assertCurrent()
  const pathAfter = await resolveWorkspaceFile(root, path)
  assertCurrent()
  if (!sameVersion(target.info, pathAfter.info))
    throw new WorkspaceReadError('changed')
  // 仅可信的域加载器使用原文件身份。工作区工具只交付正文与字节数。
  return { ...value, version }
}
