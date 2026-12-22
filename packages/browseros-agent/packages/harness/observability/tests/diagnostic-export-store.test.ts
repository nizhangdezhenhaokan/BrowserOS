import { expect, test } from 'bun:test'
import type { PersistenceScope } from '@browseros/harness-core-api/ports/persistence'
import {
  DiagnosticsExportPackageSchema,
  type DiagnosticsReadResult,
} from '@browseros/harness-protocol/app/diagnostics'
import { createDiagnosticExportStore } from '../src/diagnostics/export-store'

const scope: PersistenceScope = {
  access: 'read',
  hostEpoch: 'epoch',
  principal: { profileId: 'profile', subjectId: 'subject' },
  authorization: { scopeId: 'scope', policyRevision: '1' },
}

function snapshot(): DiagnosticsReadResult {
  return {
    threadId: '诊断-thread',
    coverage: 'retained-window',
    omittedInWindow: 1,
    entries: [
      {
        observedAt: 12,
        level: 'info',
        operation: 'turn/commit',
        state: 'completed',
        failed: false,
      },
    ],
  }
}

function published(
  result: ReturnType<ReturnType<typeof createDiagnosticExportStore>['publish']>,
) {
  if (result.status !== 'published') throw new Error('测试需要已生成的产物')
  return result.ref
}

test('生成独立、不可修改的 UTF-8 字节并严格绑定主体和到期时间', async () => {
  let time = 100
  const store = createDiagnosticExportStore({ retentionMs: 10 }, () => time)
  const data = snapshot()
  const ref = published(store.publish(scope, data))
  expect(ref).toMatchObject({ expiresAt: 110, mediaType: 'application/json' })
  expect(
    store.find(ref.artifactId, { ...scope.principal, profileId: 'other' }),
  ).toBeNull()
  expect(
    store.find(ref.artifactId, { ...scope.principal, subjectId: 'other' }),
  ).toBeNull()
  const binding = store.find(ref.artifactId, scope.principal)
  if (!binding) throw new Error('缺少原产物绑定')
  data.entries.pop()
  const signal = new AbortController().signal
  const body = store.open(binding, signal)
  if (!body) throw new Error('缺少原产物正文')
  expect(body.size).toBe(ref.byteLength)
  expect(
    DiagnosticsExportPackageSchema.parse(JSON.parse(await body.text())),
  ).toEqual({
    manifest: { version: 1, kind: 'thread-diagnostics', createdAt: 100 },
    diagnostics: snapshot(),
  })
  time = 110
  expect(store.open(binding, signal)).toBeNull()
  time = 109
  expect(store.find(ref.artifactId, scope.principal)).toBeNull()
})

test('原子接纳容量不足或取消时保留旧包，关闭清空并拒绝后续发布', () => {
  let time = 0
  const bytes = published(
    createDiagnosticExportStore({}, () => time).publish(scope, snapshot()),
  ).byteLength
  const full = createDiagnosticExportStore(
    { maxBytes: bytes, maxArtifacts: 2, retentionMs: 15 },
    () => time,
  )
  const first = published(full.publish(scope, snapshot()))
  expect(full.publish(scope, snapshot())).toEqual({ status: 'full' })
  expect(full.find(first.artifactId, scope.principal)?.ref).toEqual(first)

  const perPackage = createDiagnosticExportStore(
    { maxArtifactBytes: bytes - 1 },
    () => time,
  )
  expect(perPackage.publish(scope, snapshot())).toEqual({ status: 'too-large' })
  expect(
    perPackage.publish(scope, {
      ...snapshot(),
      omittedInWindow: 0,
      entries: [],
    }).status,
  ).toBe('published')

  const count = createDiagnosticExportStore(
    { maxArtifacts: 1, retentionMs: 15 },
    () => time,
  )
  const firstCounted = published(count.publish(scope, snapshot()))
  expect(count.publish(scope, snapshot())).toEqual({ status: 'full' })
  time = 15
  expect(count.find(firstCounted.artifactId, scope.principal)).toBeNull()
  expect(() => count.publish(scope, snapshot(), AbortSignal.abort())).toThrow()
  const later = published(count.publish(scope, snapshot()))
  const binding = count.find(later.artifactId, scope.principal)
  if (!binding) throw new Error('缺少新产物绑定')
  expect(() => count.open(binding, AbortSignal.abort())).toThrow()
  count.stop()
  expect(count.open(binding, new AbortController().signal)).toBeNull()
  expect(count.find(later.artifactId, scope.principal)).toBeNull()
  expect(count.publish(scope, snapshot())).toEqual({ status: 'closed' })
})

test('签名连接只按原引用释放配额，迟到或复制的引用不能丢弃其他下载', () => {
  const store = createDiagnosticExportStore({ maxArtifacts: 1 }, () => 100)
  const first = published(store.publish(scope, snapshot()))
  store.discard({ ...first })
  expect(store.publish(scope, snapshot()).status).toBe('full')
  store.discard(first)
  expect(store.find(first.artifactId, scope.principal)).toBeNull()
  const second = published(store.publish(scope, snapshot()))
  store.discard(first)
  expect(store.find(second.artifactId, scope.principal)).not.toBeNull()
  store.stop()
  expect(store.find(second.artifactId, scope.principal)).toBeNull()
})
