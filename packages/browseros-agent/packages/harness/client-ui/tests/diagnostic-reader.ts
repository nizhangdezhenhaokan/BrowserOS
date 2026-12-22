import { mock } from 'bun:test'
import type { InspectionReader } from '../src/store/diagnostics'
export const target = { threadId: 'thread', throughSeq: 8 }
export const grant = {
  ...target,
  diagnostics: true,
  context: true,
  diagnosticsExport: true,
  rolloutExport: true,
  download: true,
}
export function fixture() {
  const live = new AbortController()
  const reader: InspectionReader = {
    connected: live.signal,
    access: mock(async () => grant),
    diagnostics: mock(async () => ({
      threadId: target.threadId,
      coverage: 'retained-window' as const,
      omittedInWindow: 2,
      entries: [
        {
          observedAt: 42,
          operation: 'model/request' as const,
          level: 'warn' as const,
          state: 'failed' as const,
          failed: true,
          failure: 'uncertain' as const,
          turnId: 't1',
          model: { modelRequestId: 'rid', attempt: 1 },
        },
      ],
    })),
    context: mock(async () => ({
      ...target,
      latestThroughSeq: 11,
      hasEarlier: false,
      checkpoints: [{ sourceThroughSeq: 3, projectorVersion: 1 }],
      compactions: [
        {
          seq: 6,
          fromSeq: 2,
          throughSeq: 4,
          projectorVersion: 1,
          itemId: 'i',
          summary: '<script>公开说明</script>',
        },
      ],
      latestAttempt: {
        turnId: 't1',
        acceptedSeq: 2,
        modelRequestId: 'rid',
        attempt: 1,
        recordedAt: 41,
        evidence: {
          version: 1 as const,
          throughSeq: 7,
          projectorVersion: 1,
          sources: [{ type: 'events' as const, count: 3 }],
          inputBytes: 100,
          estimatedTokens: 30,
          upperBoundTokens: 60,
        },
        upperBoundTokens: 60,
        usage: { inputTokens: 32, outputTokens: 4 },
      },
    })),
    create: mock(async () => ({
      kind: 'thread-diagnostics' as const,
      mediaType: 'application/json' as const,
      artifactId: crypto.randomUUID(),
      byteLength: 20,
      expiresAt: Date.now() + 60000,
    })),
    release: mock(() => {}),
    download: mock(async () => {}),
  }
  return { live, reader }
}
