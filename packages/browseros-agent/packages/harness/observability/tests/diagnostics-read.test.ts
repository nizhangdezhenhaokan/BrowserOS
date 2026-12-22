import { expect, test } from 'bun:test'
import type { DiagnosticRecord } from '@browseros/harness-core-api/ports/observability'
import { DiagnosticsReadResultSchema } from '@browseros/harness-protocol/app/diagnostics'
import { createObservabilityController } from '../src/controller'

const principal = { profileId: 'profile', subjectId: 'subject' }
const epoch = { hostEpoch: 'epoch', principal }
const query = { threadId: 'thread' }
const context = { ...epoch, scope: 'thread' as const, span: null, ...query }

function record(
  observedAt: number,
  fields: Partial<DiagnosticRecord> = {},
): DiagnosticRecord {
  return {
    observedAt,
    context,
    level: 'info',
    operation: 'turn/admit',
    message: 'created',
    error: null,
    event: null,
    ...fields,
  }
}

test('只返回同一 Host、Profile、主体和 Thread 的安全副本，sink 容量或失败不影响读窗口', async () => {
  const gate = Promise.withResolvers<void>()
  const controller = createObservabilityController({
    maxRecords: 1,
    recentDiagnostics: { maxRecords: 16 },
    sink: {
      async write() {
        await gate.promise
        throw new Error('private sink error')
      },
    },
  })
  const { emit } = controller.observability.diagnostics
  const read = controller.readRecentDiagnostics
  if (!read) throw new Error('诊断窗口未启用')
  expect(emit(record(1))).toEqual({ status: 'queued' })
  for (const sibling of [
    { ...context, hostEpoch: 'other-epoch' },
    { ...context, threadId: 'other-thread' },
    { ...context, principal: { ...principal, profileId: 'other-profile' } },
    { ...context, principal: { ...principal, subjectId: 'other-subject' } },
    { ...epoch, scope: 'profile', span: null },
    { hostEpoch: 'epoch', scope: 'host', span: null },
    {
      ...epoch,
      scope: 'tool',
      span: null,
      invocationId: 'mcp-invocation',
      origin: { source: 'external-mcp', clientId: 'client', auditId: 'audit' },
    },
  ] as const)
    emit(record(2, { context: sibling }))
  const event = {
    schemaVersion: 1 as const,
    ...query,
    profileId: principal.profileId,
    eventId: 'event-2',
    seq: 2,
  }
  const secret = 'private-diagnostic-body'
  expect(
    emit(
      record(3, {
        event,
        message: secret,
        error: { code: secret, message: secret },
      }),
    ),
  ).toEqual({
    status: 'dropped',
    reason: 'capacity',
  })
  event.eventId = 'mutated'
  const result = read(epoch, { ...query, limit: 1 })
  expect(DiagnosticsReadResultSchema.parse(result)).toEqual({
    ...query,
    coverage: 'retained-window',
    omittedInWindow: 1,
    entries: [
      {
        observedAt: 3,
        level: 'info',
        operation: 'turn/admit',
        state: null,
        failed: true,
        event: { eventId: 'event-2', seq: 2 },
      },
    ],
  })
  expect(JSON.stringify(result)).not.toContain(secret)
  result.entries.pop()
  gate.resolve()
  const drain = {
    deadlineAt: Date.now() + 2000,
    signal: AbortSignal.timeout(2000),
  }
  expect(await controller.flush(drain)).toMatchObject({
    status: 'drained',
    stats: { lossUnknown: true },
  })
  expect(
    read(epoch, query).entries.map(({ observedAt }) => observedAt),
  ).toEqual([3, 1])
  await controller.shutdown(drain)
  expect(read(epoch, query).entries).toEqual([])
})

test('按整条字节、条数和到期时间淘汰，省略数只统计剩余窗口', () => {
  let now = 10
  const controller = createObservabilityController(
    {
      recentDiagnostics: { maxRecords: 2, maxBytes: 380, retentionMs: 8 },
    },
    () => now,
  )
  const { emit } = controller.observability.diagnostics
  const read = controller.readRecentDiagnostics
  if (!read) throw new Error('诊断窗口未启用')
  expect(emit(record(10))).toEqual({ status: 'dropped', reason: 'disabled' })
  now = 11
  emit(record(11))
  now = 12
  emit(record(12))
  expect(read(epoch, { ...query, limit: 1 })).toMatchObject({
    omittedInWindow: 1,
    entries: [{ observedAt: 12 }],
  })
  now = 19
  expect(read(epoch, query)).toMatchObject({
    omittedInWindow: 0,
    entries: [{ observedAt: 12 }],
  })
  now = 20
  expect(read(epoch, query)).toMatchObject({ omittedInWindow: 0, entries: [] })

  const byteLimited = createObservabilityController({
    recentDiagnostics: { maxBytes: 200 },
  })
  byteLimited.observability.diagnostics.emit(record(13))
  byteLimited.observability.diagnostics.emit(record(14))
  expect(byteLimited.readRecentDiagnostics?.(epoch, query)).toMatchObject({
    omittedInWindow: 0,
    entries: [{ observedAt: 14 }],
  })
  byteLimited.observability.diagnostics.emit(
    record(15, {
      event: {
        schemaVersion: 1,
        ...query,
        profileId: principal.profileId,
        eventId: 'e'.repeat(160),
        seq: 1,
      },
    }),
  )
  expect(byteLimited.readRecentDiagnostics?.(epoch, query)).toMatchObject({
    entries: [{ observedAt: 14 }],
  })
})

test('损失标记区分已淘汰、已过期与确无记录，并隔离不同主体', () => {
  let now = 2
  const controller = createObservabilityController(
    {
      recentDiagnostics: {
        maxRecords: 1,
        maxBytes: 1000,
        trackLoss: true,
        retentionMs: 9,
      },
    },
    () => now,
  )
  const read = controller.readRecentDiagnostics
  if (!read) throw Error('缺失窗口')
  const empty = {
    ...query,
    coverage: 'retained-window' as const,
    omittedInWindow: 0,
    entries: [],
  }
  expect(read(epoch, query)).toEqual(empty)
  controller.observability.diagnostics.emit(record(now))
  const second = { threadId: 'replacement' }
  controller.observability.diagnostics.emit(
    record(++now, { context: { ...context, ...second } }),
  )
  expect(read(epoch, query)).toEqual({ ...empty, unavailable: 'not-retained' })
  expect(
    read({ ...epoch, principal: { ...principal, subjectId: 'other' } }, query),
  ).toEqual(empty)
  now += 9
  expect(read(epoch, second)).toEqual({
    ...empty,
    ...second,
    unavailable: 'expired',
  })
  expect(read({ ...epoch, hostEpoch: 'other' }, second)).toEqual({
    ...empty,
    ...second,
  })
})

test('签名诊断仅投影五类失败，不保留私有错误信息或透传错误码', () => {
  const { observability, readRecentDiagnostics: read } =
    createObservabilityController({
      recentDiagnostics: { includeFailureCategory: true },
    })
  for (const code of [
    'PERMISSION_DENIED',
    'RESOURCE_EXHAUSTED',
    'DEADLINE_EXCEEDED',
    'RESULT_INDETERMINATE',
    'secret-private-key',
  ]) {
    observability.diagnostics.emit(
      record(5, { error: { code, message: 'private-message' } }),
    )
  }
  const result = read?.(epoch, query)
  expect(result?.entries.map((e) => e.failure)).toEqual([
    'execution',
    'uncertain',
    'deadline',
    'capacity',
    'permission',
  ])
  expect(JSON.stringify(result)).not.toMatch(
    /secret|private|DENIED|INDETERMINATE/,
  )
})
