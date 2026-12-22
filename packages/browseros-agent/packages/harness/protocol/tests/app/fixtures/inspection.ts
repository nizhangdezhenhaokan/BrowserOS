const target = { threadId: 'thread-1', throughSeq: 7 }
const chunk = {
  threadId: 'thread-1',
  artifactId: '2349aaec-b3e1-41ef-a1a8-e10f03d05372',
  offset: 0,
}
const envelope = { jsonrpc: '2.0', id: 52 }
function sample(method: string, params: unknown, result: unknown) {
  return {
    request: { ...envelope, method, params },
    response: { ...envelope, result },
  }
}
export const inspectionFixtures = {
  'diagnostics/access': sample('diagnostics/access', target, {
    ...target,
    diagnostics: true,
    context: true,
    diagnosticsExport: true,
    rolloutExport: true,
    download: true,
  }),
  'context/read': sample('context/read', target, {
    ...target,
    latestThroughSeq: 12,
    latestAttempt: null,
    checkpoints: [],
    compactions: [],
    hasEarlier: false,
  }),
  'artifact/release': sample(
    'artifact/release',
    { threadId: target.threadId, artifactId: chunk.artifactId },
    { threadId: target.threadId, artifactId: chunk.artifactId, released: true },
  ),
  'artifact/read': sample('artifact/read', chunk, {
    ...chunk,
    byteLength: 2,
    data: 'e30=',
    sha256: 'a'.repeat(64),
  }),
}
