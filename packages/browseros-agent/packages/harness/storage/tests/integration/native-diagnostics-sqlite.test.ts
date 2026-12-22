import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { DiagnosticsExportPackageSchema } from '@browseros/harness-protocol/app/diagnostics'
import { RolloutManifestSchema } from '@browseros/harness-protocol/app/rollout'
import { isTerminalTurnStatus } from '@browseros/harness-protocol/app/turn'
import type { ArtifactRef } from '@browseros/harness-protocol/artifacts/reference'
import { HOST_IPC_HANDSHAKE_METHOD } from '@browseros/harness-protocol/native/host-ipc'
import { readNativeInspection } from '../../../../../apps/server/src/harness/native-product-diagnostics'
import { withSqliteFile } from '../fixtures/core-sqlite-harness'
import { startChatProvider } from '../fixtures/native-chat-provider'
import { seedDiagnostics } from '../fixtures/native-diagnostics'
import {
  owner,
  prepare,
  profileBinding,
  startProduct,
} from '../fixtures/native-expert-host'
import { connectWire } from '../fixtures/wire-client'

type Wire = ReturnType<typeof connectWire>
async function chat(
  wire: Wire,
  text: string,
  prior?: { threadId: string; throughSeq: number },
) {
  const {
    thread: { threadId },
    throughSeq,
  } = prior
    ? { thread: prior, throughSeq: prior.throughSeq }
    : await wire.result('chat/turn/thread/create', {})
  const { turnId, acceptedSeq } = await wire.result('chat/turn/start', {
    threadId,
    expectedThroughSeq: throughSeq,
    text,
    clientRequestId: crypto.randomUUID(),
  })
  const deadline = AbortSignal.timeout(15000)
  for (;;) {
    const view = await wire.result('thread/turn/read', {
      threadId,
      turnId,
      throughSeq: acceptedSeq,
    })
    if (isTerminalTurnStatus(view.status)) {
      expect(view.status).toBe('completed')
      return {
        threadId,
        throughSeq: view.throughSeq,
        execution: { turnId, acceptedSeq },
      }
    }
    deadline.throwIfAborted()
    await Bun.sleep(30)
  }
}
async function bytes(wire: Wire, threadId: string, ref: ArtifactRef) {
  const { artifactId } = ref
  const chunks: Buffer[] = []
  let offset = 0
  let hash: string | null = null
  while (offset < ref.byteLength) {
    const part = await wire.result('artifact/read', {
      artifactId,
      threadId,
      offset,
    })
    expect(part).toMatchObject({
      threadId,
      artifactId,
      offset,
      byteLength: ref.byteLength,
    })
    const chunk = Buffer.from(part.data, 'base64')
    chunks.push(chunk)
    offset += chunk.length
    hash = part.sha256
  }
  const content = Buffer.concat(chunks)
  expect(hash).toBe(createHash('sha256').update(content).digest('hex'))
  expect(content.byteLength).toBe(ref.byteLength)
  expect(
    (await wire.call('artifact/read', { artifactId, threadId, offset: 0 }))
      .error.data,
  ).toMatchObject({ code: 'STALE_RESOURCE' })
  return content.toString('utf8')
}
type Mode = 'static' | 'cordis'
async function open(
  path: string,
  mode: Mode,
  seed: Awaited<ReturnType<typeof seedDiagnostics>>,
  provider?: Awaited<ReturnType<typeof startChatProvider>>,
  principal = profileBinding,
) {
  const inspection = await readNativeInspection(seed.environment, principal)
  assert(inspection)
  const host = startProduct(
    mode,
    prepare(
      path,
      undefined,
      undefined,
      provider?.config,
      undefined,
      principal,
      { inspection },
    ),
  )
  try {
    await host.request(HOST_IPC_HANDSHAKE_METHOD, host.handshake)
    const first = await host.connect()
    return { host, first }
  } catch (error) {
    await host.close()
    throw error
  }
}
async function verifyExecution(
  wire: Wire,
  other: Wire,
  target: Awaited<ReturnType<typeof chat>>,
) {
  const { threadId, execution } = target
  const access = await wire.result('diagnostics/access', target)
  expect(access).toEqual({
    ...target,
    diagnostics: true,
    context: true,
    diagnosticsExport: true,
    rolloutExport: false,
    download: true,
  })
  const context = await wire.result('context/read', target)
  expect(context.latestAttempt).toMatchObject({
    ...execution,
    evidence: { version: 1 },
  })
  const attempt = context.latestAttempt
  assert(attempt?.evidence && attempt.usage)
  expect(attempt.evidence.sources.some((s) => s.type === 'events')).toBe(true)
  expect(attempt.evidence.inputBytes).toBeGreaterThan(0)
  expect(attempt.evidence.throughSeq).toBeLessThanOrEqual(target.throughSeq)
  expect(attempt.usage.inputTokens).toBe(attempt.upperBoundTokens)
  const recent = await wire.result('diagnostics/read', { threadId, execution })
  expect(recent.entries.length).toBeGreaterThan(0)
  expect(recent.entries.every((e) => e.turnId === execution.turnId)).toBe(true)
  expect(JSON.stringify({ context, recent })).not.toMatch(
    /local-chat-fixture|127\.0\.0\.1|私密|apiKey|request_json|prompt|tokenizer/i,
  )
  const { artifact } = await wire.result('diagnostics/export', {
    threadId,
    execution,
  })
  const first = { threadId, artifactId: artifact.artifactId, offset: 0 }
  for (const [reader, params] of [
    [other, first],
    [wire, { ...first, threadId: 'wrong' }],
    [wire, { ...first, offset: 1 }],
    [wire, { ...first, artifactId: crypto.randomUUID() }],
  ] as const)
    expect(
      (await reader.call('artifact/read', params)).error.data,
    ).toMatchObject({ code: 'STALE_RESOURCE' })
  const file = DiagnosticsExportPackageSchema.parse(
    JSON.parse(await bytes(wire, threadId, artifact)),
  )
  expect(file.diagnostics).toEqual(recent)
  const wrong = { ...execution, acceptedSeq: execution.acceptedSeq + 1 }
  expect(
    (await wire.call('diagnostics/read', { threadId, execution: wrong })).error
      .data,
  ).toMatchObject({ code: 'STALE_RESOURCE' })
  expect(
    (await wire.call('context/read', { ...target, execution: wrong })).error
      .data,
  ).toMatchObject({ code: 'STALE_RESOURCE' })
}
for (const mode of ['static', 'cordis'] as const) {
  test(
    `${mode} 原主体、原执行与上下文证据，跨连接拒绝、JSON 与固定 JSONL、重启及独立授权`,
    () =>
      withSqliteFile(async (path) => {
        using provider = await startChatProvider(path, profileBinding)
        const seed = await seedDiagnostics(path, profileBinding)
        const { host, first } = await open(path, mode, seed, provider)
        let original: Awaited<ReturnType<typeof chat>>
        let expired: ArtifactRef
        try {
          const second = await host.connect()
          original = await chat(first, `私密测试第一轮 ${'正'.repeat(900)}`)
          const { threadId, throughSeq } = original
          const next = await chat(second, '后继对话不能混入', original)
          await verifyExecution(first, second, original)
          const fixed = { threadId, throughSeq }
          const root = await second.result('context/read', fixed)
          expect(root.latestThroughSeq).toBe(next.throughSeq)
          expect(root.latestAttempt?.turnId).toBe(original.execution.turnId)
          expect(
            (await second.result('context/read', next)).latestAttempt?.turnId,
          ).toBe(next.execution.turnId)
          const { artifact } = await first.result('rollout/export', fixed)
          expect(artifact.byteLength).toBeGreaterThan(4096)
          const text = await bytes(first, threadId, artifact)
          expect(text).toContain('私密测试第一轮')
          expect(text).not.toMatch(
            /后继对话|local-chat-fixture|127\.0\.0\.1|modelRequestId|context_evidence/,
          )
          const [header, ...lines] = text
            .trimEnd()
            .split('\n')
            .map((s) => JSON.parse(s))
          const manifest = RolloutManifestSchema.parse(header)
          expect(manifest).toMatchObject({
            ...fixed,
            profileId: profileBinding.profileId,
            attachments: 'references-only',
          })
          expect(manifest.configurationVersions).toHaveLength(1)
          expect(lines).toHaveLength(throughSeq)
          for (const [i, line] of lines.entries())
            expect(line).toMatchObject({ threadId, seq: i + 1 })
          expect(
            (await first.call('rollout/export', { threadId })).error.data,
          ).toMatchObject({ code: 'PERMISSION_DENIED' })
          expect(
            (
              await first.call('rollout/export', {
                threadId,
                throughSeq: next.throughSeq + 1,
              })
            ).error.data,
          ).toMatchObject({ code: 'STALE_RESOURCE' })
          expired = (await first.result('diagnostics/export', { threadId }))
            .artifact
          expect(provider.received).toHaveLength(2)
        } finally {
          await host.close()
        }
        expect(owner(path)).toBeNull()
        const restarted = await open(path, mode, seed)
        try {
          const { threadId, execution } = original
          const view = await restarted.first.result('context/read', original)
          expect(view.latestAttempt?.evidence?.version).toBe(1)
          expect(
            await restarted.first.result('diagnostics/read', {
              threadId,
              execution,
            }),
          ).toMatchObject({ unavailable: 'previous-host', entries: [] })
          expect(
            (
              await restarted.first.call('artifact/read', {
                threadId,
                offset: 0,
                artifactId: expired.artifactId,
              })
            ).error.data,
          ).toMatchObject({ code: 'STALE_RESOURCE' })
        } finally {
          await restarted.host.close()
        }
        const only = await seedDiagnostics(path, profileBinding, [
          'context/read',
        ])
        const restricted = await open(path, mode, only)
        try {
          const { threadId, throughSeq } = original
          expect(
            await restricted.first.result('diagnostics/access', {
              threadId,
              throughSeq,
            }),
          ).toMatchObject({
            context: true,
            diagnostics: false,
            download: false,
            rolloutExport: false,
            diagnosticsExport: false,
          })
          expect(
            (await restricted.first.call('diagnostics/export', { threadId }))
              .error.data,
          ).toMatchObject({ code: 'PERMISSION_DENIED' })
          expect(
            (
              await restricted.first.call('rollout/export', {
                threadId,
                throughSeq,
              })
            ).error.data,
          ).toMatchObject({ code: 'PERMISSION_DENIED' })
        } finally {
          await restricted.host.close()
        }
        using db = new Database(path, { readonly: true })
        expect(
          db.query('SELECT COUNT(*) AS n FROM harness_turns').get(),
        ).toEqual({ n: 2 })
        expect(
          db
            .query(
              'SELECT COUNT(*) AS n FROM harness_model_attempts WHERE context_evidence_json IS NOT NULL',
            )
            .get(),
        ).toEqual({ n: 2 })
        expect(
          db.query('SELECT COUNT(*) AS n FROM harness_tool_invocations').get(),
        ).toEqual({ n: 0 })
      }),
    60000,
  )
}

async function verifyWebSocketOnly(
  host: ReturnType<typeof startProduct>,
  ref: ArtifactRef,
) {
  const issued = await host.issue()
  const { headers, url } = issued
  const path = `http://127.0.0.1:${url.port}/harness/artifacts/${ref.artifactId}`
  for (const attempt of [{}, { origin: headers.origin }, headers]) {
    const response = await fetch(path, { headers: attempt, redirect: 'error' })
    expect(response.status).toBe(404)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('content-disposition')).toBeNull()
    expect(await response.text()).toBe('')
  }
  // HTTP 不消费升级票，建立过的连接关闭后，空出的名额不能复用该票。
  const second = await host.connect(issued)
  await second.close()
  const replay = connectWire(url, headers)
  try {
    await expect(replay.initialize()).rejects.toThrow()
  } finally {
    await replay.close()
  }
  return host.connect()
}

async function exhaustAndRelease(
  host: ReturnType<typeof startProduct>,
  first: Wire,
  target: Awaited<ReturnType<typeof chat>>,
) {
  const { threadId, throughSeq } = target
  const { artifact } = await first.result('rollout/export', {
    threadId,
    throughSeq,
  })
  expect(artifact.byteLength).toBeGreaterThan(4096)
  const second = await verifyWebSocketOnly(host, artifact)
  const firstChunk = { threadId, artifactId: artifact.artifactId, offset: 0 }
  const concurrent = await Promise.allSettled([
    first.result('artifact/read', firstChunk),
    first.result('artifact/read', firstChunk),
  ])
  expect(concurrent.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
  expect(concurrent.find((r) => r.status === 'rejected')).toMatchObject({
    reason: { data: { code: 'STALE_RESOURCE' } },
  })
  const refs: ArtifactRef[] = []
  for (let n = 0; n < 16; n++)
    refs.push((await first.result('diagnostics/export', { threadId })).artifact)
  expect(new Set(refs.map((r) => r.artifactId)).size).toBe(16)
  expect(
    (await second.call('diagnostics/export', { threadId })).error.data,
  ).toMatchObject({ code: 'RESOURCE_EXHAUSTED', retryable: true })
  const ref = refs[0]
  assert(ref)
  const exact = { threadId, artifactId: ref.artifactId }
  expect(
    (await second.call('artifact/release', exact)).error.data,
  ).toMatchObject({ code: 'STALE_RESOURCE' })
  expect(
    (await first.call('artifact/release', { ...exact, threadId: 'other' }))
      .error.data,
  ).toMatchObject({ code: 'STALE_RESOURCE' })
  expect(await first.result('artifact/release', exact)).toEqual({
    ...exact,
    released: true,
  })
  refs[0] = (await first.result('diagnostics/export', { threadId })).artifact
  expect(
    (await first.call('artifact/release', exact)).error.data,
  ).toMatchObject({ code: 'STALE_RESOURCE' })
  expect(
    (await first.call('artifact/read', { ...exact, offset: 0 })).error.data,
  ).toMatchObject({ code: 'STALE_RESOURCE' })
  expect(
    (await second.call('diagnostics/export', { threadId })).error.data,
  ).toMatchObject({ code: 'RESOURCE_EXHAUSTED' })
  await first.disconnect()
  // 丢弃原连接中尚未完成的下载。即使另一面板有同主体导出权也不能拿上一份的余下字节。
  expect(
    (await second.call('artifact/read', { ...firstChunk, offset: 4096 })).error
      .data,
  ).toMatchObject({ code: 'STALE_RESOURCE' })
  for (const ref of refs) {
    expect(
      (
        await second.call('artifact/read', {
          threadId,
          artifactId: ref.artifactId,
          offset: 0,
        })
      ).error.data,
    ).toMatchObject({ code: 'STALE_RESOURCE' })
    const fresh = await second.result('diagnostics/export', { threadId })
    expect(fresh.artifact.artifactId).not.toBe(ref.artifactId)
  }
  expect(
    (await second.call('diagnostics/export', { threadId })).error.data,
  ).toMatchObject({ code: 'RESOURCE_EXHAUSTED' })
  return artifact.artifactId
}
async function verifyNoOtherPrincipal(
  path: string,
  mode: Mode,
  original: Awaited<ReturnType<typeof chat>>,
  artifactId: string,
) {
  const { threadId, throughSeq, execution } = original
  for (const principal of [
    { ...profileBinding, subjectId: 'another-user' },
    { ...profileBinding, profileId: 'another-profile' },
  ]) {
    const seed = await seedDiagnostics(path, principal)
    expect(
      await readNativeInspection(seed.environment, profileBinding),
    ).toBeUndefined()
    const { host, first } = await open(path, mode, seed, undefined, principal)
    try {
      for (const method of [
        'diagnostics/read',
        'diagnostics/export',
      ] as const) {
        for (const params of [{ threadId }, { threadId, execution }])
          expect((await first.call(method, params)).error.data).toMatchObject({
            code: 'STALE_RESOURCE',
          })
      }
      for (const method of ['diagnostics/access', 'context/read'] as const)
        expect((await first.call(method, original)).error.data).toMatchObject({
          code: 'STALE_RESOURCE',
        })
      expect(
        (await first.call('rollout/export', { threadId, throughSeq })).error
          .data,
      ).toMatchObject({ code: 'STALE_RESOURCE' })
      expect(
        (await first.call('artifact/read', { threadId, artifactId, offset: 0 }))
          .error.data,
      ).toMatchObject({ code: 'STALE_RESOURCE' })
    } finally {
      await host.close()
    }
    expect(owner(path)).toBeNull()
  }
}
for (const mode of ['static', 'cordis'] as const) {
  test(
    `${mode} 正式下载不通 HTTP，升级票不复用，分块与配额随连接回收，跨主体跨 Profile 不能交付`,
    () =>
      withSqliteFile(async (path) => {
        using provider = await startChatProvider(path, profileBinding)
        const seed = await seedDiagnostics(path, profileBinding)
        const { host, first } = await open(path, mode, seed, provider)
        let target: Awaited<ReturnType<typeof chat>>
        let id: string
        try {
          target = await chat(first, `原请求与下载用途核验${'长'.repeat(900)}`)
          id = await exhaustAndRelease(host, first, target)
        } finally {
          await host.close()
        }
        expect(owner(path)).toBeNull()
        await verifyNoOtherPrincipal(path, mode, target, id)
        expect(provider.received).toHaveLength(1)
      }),
    60000,
  )

  test(
    `${mode} 过期窗口与已过期产物不再交付，旧库没有来源证据，导出与下载权限分离`,
    () =>
      withSqliteFile(async (path) => {
        using provider = await startChatProvider(path, profileBinding)
        const seed = await seedDiagnostics(path, profileBinding, undefined, {
          retentionMs: 300,
          artifactRetentionMs: 300,
        })
        const { host, first } = await open(path, mode, seed, provider)
        let original: Awaited<ReturnType<typeof chat>>
        try {
          original = await chat(first, '旧版历史来源不能用当前配置重建')
          const { threadId, execution } = original
          const { artifact } = await first.result('diagnostics/export', {
            threadId,
            execution,
          })
          await Bun.sleep(450)
          expect(
            (
              await first.call('artifact/read', {
                threadId,
                artifactId: artifact.artifactId,
                offset: 0,
              })
            ).error.data,
          ).toMatchObject({ code: 'PERMISSION_DENIED' })
          expect(
            await first.result('diagnostics/read', { threadId, execution }),
          ).toMatchObject({
            entries: [],
            omittedInWindow: 0,
            unavailable: 'expired',
          })
        } finally {
          await host.close()
        }
        expect(owner(path)).toBeNull()
        // 仅在本例的独占临时库撤去 v29、v28 的新增结构，保留原接纳、用量与真实尝试。
        {
          using db = new Database(path)
          expect(
            db.query('SELECT * FROM harness_plugin_settings').all(),
          ).toEqual([])
          db.transaction(() => {
            db.run('DROP TABLE harness_plugin_settings')
            db.run(
              'ALTER TABLE harness_model_attempts DROP COLUMN context_evidence_json',
            )
            db.run('PRAGMA user_version=27')
          })()
          expect(
            db
              .query(
                "SELECT name FROM sqlite_schema WHERE name IN ('harness_plugin_settings', 'harness_plugin_setting_latest')",
              )
              .all(),
          ).toEqual([])
        }
        const only = await seedDiagnostics(path, profileBinding, [
          'context/read',
          'diagnostics/export',
        ])
        const upgraded = await open(path, mode, only)
        try {
          const { first: wire } = upgraded
          const { threadId, execution } = original
          const access = await wire.result('diagnostics/access', original)
          expect(access).toMatchObject({
            context: true,
            diagnostics: false,
            diagnosticsExport: true,
            download: false,
            rolloutExport: false,
          })
          expect(
            (await wire.result('context/read', original)).latestAttempt,
          ).toMatchObject({
            ...execution,
            evidence: null,
            usage: { inputTokens: expect.any(Number) },
          })
          expect(
            (await wire.call('diagnostics/read', { threadId, execution })).error
              .data,
          ).toMatchObject({ code: 'PERMISSION_DENIED' })
          const { artifact } = await wire.result('diagnostics/export', {
            threadId,
            execution,
          })
          expect(
            (
              await wire.call('artifact/read', {
                threadId,
                artifactId: artifact.artifactId,
                offset: 0,
              })
            ).error.data,
          ).toMatchObject({ code: 'PERMISSION_DENIED' })
          using db = new Database(path, { readonly: true })
          expect(db.query('PRAGMA user_version').get()).toEqual({
            user_version: 29,
          })
          expect(
            db.query('SELECT * FROM harness_plugin_settings').all(),
          ).toEqual([])
          expect(
            db
              .query(
                "SELECT tbl_name FROM sqlite_schema WHERE type='index' AND name='harness_plugin_setting_latest'",
              )
              .get(),
          ).toEqual({ tbl_name: 'harness_plugin_settings' })
          expect(
            db
              .query(
                'SELECT count(*) AS n FROM harness_model_attempts WHERE context_evidence_json IS NULL',
              )
              .get(),
          ).toEqual({ n: 1 })
        } finally {
          await upgraded.host.close()
        }
        expect(owner(path)).toBeNull()
        expect(provider.received).toHaveLength(1)
      }),
    60000,
  )
}

test(
  '正式签名帧按实际编码裁整条记录，省略数涵盖窗口且导出不受单帧限制',
  () =>
    withSqliteFile(async (path) => {
      using provider = await startChatProvider(path, profileBinding)
      const seed = await seedDiagnostics(path, profileBinding)
      const { host, first } = await open(path, 'static', seed, provider)
      try {
        let current = await chat(first, '检查窗口内省略条数')
        for (let i = 1; i < 7; i++)
          current = await chat(first, `后继对话 ${i}`, current)
        const { threadId } = current
        const query = { threadId, limit: 64 }
        const window = await first.result('diagnostics/read', query)
        const total = window.omittedInWindow + window.entries.length
        expect(total).toBeGreaterThan(window.entries.length)
        expect(window.entries.length).toBeGreaterThan(0)
        expect(window.entries.length).toBeLessThan(64)
        expect(Buffer.byteLength(JSON.stringify(window))).toBeLessThanOrEqual(
          6400,
        )
        const short = await first.result('diagnostics/read', {
          threadId,
          limit: 3,
        })
        expect(short.omittedInWindow).toBe(total - 3)
        expect(short.entries).toEqual(window.entries.slice(0, 3))
        const { artifact } = await first.result('diagnostics/export', query)
        const { diagnostics: full } = DiagnosticsExportPackageSchema.parse(
          JSON.parse(await bytes(first, threadId, artifact)),
        )
        expect(full.entries.slice(0, window.entries.length)).toEqual(
          window.entries,
        )
        expect(full.entries.length).toBeGreaterThan(window.entries.length)
        expect(full.entries.length + full.omittedInWindow).toBe(total)
        expect(Math.max(...first.sizes)).toBeLessThanOrEqual(8192)
        expect(provider.received).toHaveLength(7)
      } finally {
        await host.close()
      }
    }),
  90000,
)
