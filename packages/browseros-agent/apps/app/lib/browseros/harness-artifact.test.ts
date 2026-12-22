import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import { createHash } from 'node:crypto'
import type { ArtifactChunk } from '@browseros/harness-protocol/app/inspection'
import type { ArtifactRef } from '@browseros/harness-protocol/artifacts/reference'
import { readArtifact } from './harness-artifact'
import type { TaskClient } from './harness-task-actions'

const target = {
  threadId: 'thread',
  throughSeq: 6,
  execution: { turnId: 'original', acceptedSeq: 2 },
}
const click = mock(() => {})
const anchor = { click, href: '', download: '' }
let documentBefore: PropertyDescriptor | undefined
beforeEach(() => {
  documentBefore = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      createElement(tag: string) {
        expect(tag).toBe('a')
        return anchor
      },
    },
  })
  click.mockClear()
})
afterEach(() => {
  if (documentBefore)
    Object.defineProperty(globalThis, 'document', documentBefore)
  else Reflect.deleteProperty(globalThis, 'document')
})
function create(
  change?: (part: ArtifactChunk) => ArtifactChunk,
  turnId = 'original',
) {
  const data = Buffer.from(
    JSON.stringify({
      manifest: { kind: 'thread-diagnostics', version: 1, createdAt: 1 },
      diagnostics: {
        threadId: target.threadId,
        coverage: 'retained-window',
        omittedInWindow: 3,
        entries: Array.from({ length: 58 }, (_, i) => ({
          level: 'warn',
          turnId,
          operation: 'turn/commit',
          observedAt: i,
          state: 'completed',
          failed: false,
        })),
      },
    }),
  )
  const ref: ArtifactRef = {
    artifactId: crypto.randomUUID(),
    byteLength: data.length,
    expiresAt: Date.now() + 100000,
    kind: 'thread-diagnostics',
    mediaType: 'application/json',
  }
  const request = mock(
    async (method: string, { offset }: { offset: number }) => {
      expect(method).toBe('artifact/read')
      const part = {
        artifactId: ref.artifactId,
        threadId: target.threadId,
        offset,
        byteLength: data.length,
        data: data.subarray(offset, offset + 4096).toString('base64'),
        sha256:
          offset + 4096 >= data.length
            ? createHash('sha256').update(data).digest('hex')
            : null,
      }
      return change ? change(part) : part
    },
  )
  const client = { request } as unknown as TaskClient
  const life = new AbortController()
  return {
    request,
    ref,
    life,
    read: (progress: (n: number) => void = () => {}) =>
      readArtifact(client, 'p', target, ref, life.signal, progress),
  }
}
test('按原顺序单次读取，完整校验后交付固定文件名并释放 Blob URL', async () => {
  const { request, read, ref } = create()
  const counts: number[] = []
  await read((n) => counts.push(n))
  expect(counts).toEqual([4096, ref.byteLength])
  expect(request).toHaveBeenCalledTimes(2)
  expect(click).toHaveBeenCalledTimes(1)
  expect(anchor.download).toBe('gensideai-diagnostics.json')
  expect(anchor.href.startsWith('blob:')).toBe(true)
  await expect(fetch(anchor.href)).rejects.toThrow()
})
test('错身份、长度、偏移、内容、缺校验和与非规范分块均不发起下载', async () => {
  for (const change of [
    { artifactId: crypto.randomUUID() },
    { threadId: 'next' },
    { offset: 5 },
    { byteLength: 8 },
    { data: 'AA==' },
    { sha256: '0'.repeat(64) },
  ]) {
    const { read } = create((part) => ({ ...part, ...change }))
    await expect(read()).rejects.toThrow()
  }
  await expect(
    create((part) => ({ ...part, sha256: null })).read(),
  ).rejects.toThrow()
  await expect(
    create((part) => ({
      ...part,
      sha256: part.sha256 ? '0'.repeat(64) : null,
    })).read(),
  ).rejects.toThrow()
  await expect(create(undefined, 'wrong').read()).rejects.toThrow()
  expect(click).not.toHaveBeenCalled()
})
test('传输中撤权丢弃已收部分。错误 MIME、过期、越界在首片前拒绝', async () => {
  const { read, request, life } = create()
  await expect(read(() => life.abort())).rejects.toThrow()
  expect(request).toHaveBeenCalledTimes(1)
  for (const patch of [
    { mediaType: 'text/html' },
    { expiresAt: 1 },
    { byteLength: 65537 },
    { byteLength: 524289 },
  ]) {
    const value = create()
    Object.assign(value.ref, patch)
    await expect(value.read()).rejects.toThrow()
    expect(value.request).not.toHaveBeenCalled()
  }
  expect(click).not.toHaveBeenCalled()
})
