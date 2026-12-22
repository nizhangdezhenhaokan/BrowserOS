import { expect, test } from 'bun:test'
import {
  ARTIFACT_CHUNK_BYTES,
  ContextEvidenceSchema,
  inspectionParams,
  inspectionResults,
  MAX_MANAGED_BYTES,
} from '../../src/app/inspection'
import { inspectionFixtures as examples } from './fixtures/inspection'

test('会话和执行按原接纳、固定快照严格绑定，不能传权限或秘密', () => {
  const target = { threadId: 'root', throughSeq: 8 }
  const execution = { acceptedSeq: 3, turnId: 'original' }
  for (const schema of [
    inspectionParams['context/read'],
    inspectionParams['diagnostics/access'],
  ]) {
    expect(schema.parse({ ...target, execution })).toEqual({
      ...target,
      execution,
    })
    expect(schema.safeParse({ threadId: 'root', execution }).success).toBe(true)
    for (const value of [
      { threadId: 'root' },
      { ...target, threadId: 'a/b' },
      { ...target, throughSeq: 0 },
      { ...target, execution: { ...execution, acceptedSeq: 9 } },
      ...[
        'profileId',
        'access',
        'subjectId',
        'hostEpoch',
        'includeInternal',
        'path',
        'raw',
        'url',
      ].map((k) => ({ ...target, [k]: 'secret' })),
    ])
      expect(schema.safeParse(value).success).toBe(false)
  }
  const context = {
    ...(examples['context/read'].response.result as object),
    ...target,
    execution,
  }
  const read = inspectionResults['context/read']
  expect(read.safeParse(context).success).toBe(true)
  for (const patch of [
    { latestThroughSeq: 7 },
    { summary: 'secret' },
    { checkpoints: [{ sourceThroughSeq: 1, projectorVersion: 1 }] },
    {
      latestAttempt: {
        ...execution,
        turnId: 'next',
        modelRequestId: 'r',
        attempt: 1,
        recordedAt: 1,
        evidence: null,
        upperBoundTokens: null,
        usage: null,
      },
    },
  ])
    expect(read.safeParse({ ...context, ...patch }).success).toBe(false)
  const access = {
    ...(examples['diagnostics/access'].response.result as object),
    execution,
  }
  expect(
    inspectionResults['diagnostics/access'].safeParse(access).success,
  ).toBe(false)
  const source = { type: 'events', count: 2 }
  const evidence = {
    version: 1,
    throughSeq: 7,
    projectorVersion: 1,
    sources: [source],
    inputBytes: 10,
    estimatedTokens: null,
    upperBoundTokens: 15,
  }
  expect(ContextEvidenceSchema.safeParse(evidence).success).toBe(true)
  for (const patch of [
    { sources: [source, source] },
    { version: 2 },
    { sources: [{ ...source, type: 'secret' }] },
    { sources: [{ ...source, path: 'private' }] },
    { input: 'secret' },
    { inputBytes: -1 },
  ])
    expect(
      ContextEvidenceSchema.safeParse({ ...evidence, ...patch }).success,
    ).toBe(false)
})
test('单向整块交付与精确释放不接受路径、票据、缺块、错误末片或伪造授权', () => {
  const id = { threadId: 'thread', artifactId: crypto.randomUUID() }
  const first = { ...id, offset: 0 }
  const part = {
    ...first,
    byteLength: ARTIFACT_CHUNK_BYTES + 1,
    data: Buffer.alloc(ARTIFACT_CHUNK_BYTES).toString('base64'),
    sha256: null,
  }
  const final = {
    ...part,
    offset: ARTIFACT_CHUNK_BYTES,
    data: 'YQ==',
    sha256: 'a'.repeat(64),
  }
  for (const item of [part, final])
    expect(inspectionResults['artifact/read'].parse(item)).toEqual(item)
  for (const bad of [
    { ...part, data: 'YQ==' },
    { ...part, sha256: final.sha256 },
    { ...final, sha256: null },
    { ...final, data: 'YWE=' },
    { ...final, offset: part.byteLength },
    { ...part, byteLength: MAX_MANAGED_BYTES + 1 },
    { ...part, data: Buffer.alloc(4097).toString('base64') },
  ])
    expect(inspectionResults['artifact/read'].safeParse(bad).success).toBe(
      false,
    )
  for (const extra of [
    { token: 'x' },
    { path: 'other' },
    { url: 'https://example.invalid' },
    { offset: -1 },
    { length: 1 },
    { artifactId: '../id' },
    { offset: MAX_MANAGED_BYTES },
  ]) {
    expect(
      inspectionParams['artifact/read'].safeParse({ ...first, ...extra })
        .success,
    ).toBe(false)
    expect(
      inspectionParams['artifact/release'].safeParse({ ...id, ...extra })
        .success,
    ).toBe(false)
  }
  expect(inspectionParams['artifact/release'].safeParse(first).success).toBe(
    false,
  )
  expect(
    inspectionResults['artifact/release'].safeParse({ ...id, released: false })
      .success,
  ).toBe(false)
})
