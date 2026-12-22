import { expect, mock, test } from 'bun:test'
import { bindDiagnostics } from './harness-diagnostics'
import type { TaskClient } from './harness-task-actions'

const target = {
  threadId: 'thread',
  throughSeq: 6,
  execution: { turnId: 'original', acceptedSeq: 2 },
}
const grant = {
  ...target,
  diagnostics: true,
  context: true,
  diagnosticsExport: true,
  rolloutExport: false,
  download: true,
}
function fixture(response: unknown) {
  const live = new AbortController()
  const request = mock(async (_method: string, _params: object) => response)
  return {
    request,
    live,
    reader: bindDiagnostics(
      { request } as unknown as TaskClient,
      { hostEpoch: 'host', profileId: 'profile', subjectId: 'owner' },
      live.signal,
    ),
  }
}
test('签名连接只传原 Thread 和接纳引用，诊断窗口与原历史水位分开', async () => {
  const { reader, request, live } = fixture(grant)
  expect(await reader.access(target, live.signal)).toEqual(grant)
  expect(request.mock.calls[0]?.slice(0, 2)).toEqual([
    'diagnostics/access',
    target,
  ])
  await expect(
    reader.create(target, 'thread-rollout', live.signal),
  ).rejects.toThrow()
  expect(request).toHaveBeenCalledTimes(1)
  const other = fixture({
    threadId: target.threadId,
    coverage: 'retained-window',
    omittedInWindow: 0,
    entries: [{ turnId: 'next' }],
  })
  await expect(other.reader.diagnostics(target, live.signal)).rejects.toThrow()
  expect(other.request.mock.calls[0]?.slice(0, 2)).toEqual([
    'diagnostics/read',
    { threadId: target.threadId, execution: target.execution },
  ])
})
test('拒绝原水位、Turn、接纳不符及跨会话响应', async () => {
  for (const changed of [
    { threadId: 'foreign' },
    { throughSeq: 8 },
    { execution: { ...target.execution, acceptedSeq: 3 } },
    { execution: { ...target.execution, turnId: 'replaced' } },
  ]) {
    const { reader, live } = fixture({ ...grant, ...changed })
    await expect(reader.context(target, live.signal)).rejects.toThrow()
    await expect(reader.access(target, live.signal)).rejects.toThrow()
  }
})
test('请求超时、断线及过期交付不重发导出，不跨新连接取回', async () => {
  const result = Promise.withResolvers<unknown>()
  const { reader, request, live } = fixture(result.promise)
  const active = new AbortController()
  const save = reader.create(target, 'thread-diagnostics', active.signal)
  live.abort()
  result.resolve({ artifact: {} })
  await expect(save).rejects.toThrow()
  await expect(reader.access(target, active.signal)).rejects.toThrow()
  expect(request).toHaveBeenCalledTimes(1)
  const wrong = fixture({ throughSeq: 7, artifact: {} })
  await expect(
    wrong.reader.create(
      { threadId: 'thread', throughSeq: 6 },
      'thread-rollout',
      wrong.live.signal,
    ),
  ).rejects.toThrow()
  expect(wrong.request).toHaveBeenCalledTimes(1)
})

test('放弃引用只给本连接原标识，断线不补发', () => {
  const { reader, request, live } = fixture({})
  const artifact = {
    artifactId: crypto.randomUUID(),
    kind: 'thread-diagnostics' as const,
    mediaType: 'application/json' as const,
    byteLength: 30,
    expiresAt: Date.now() + 50000,
  }
  reader.release(target, artifact)
  expect(request.mock.calls[0]?.slice(0, 2)).toEqual([
    'artifact/release',
    { threadId: target.threadId, artifactId: artifact.artifactId },
  ])
  live.abort()
  reader.release(target, artifact)
  expect(request).toHaveBeenCalledTimes(1)
})
