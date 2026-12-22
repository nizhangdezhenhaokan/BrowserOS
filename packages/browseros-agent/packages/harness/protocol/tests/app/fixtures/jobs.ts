const envelope = { jsonrpc: '2.0', id: 20 }
export const jobTarget = { threadId: 'thread-1', jobId: 'task-1' }
const address = {
  jobRequestId: '2349aaec-b3e1-41ef-a1a8-e10f03d05372',
  revision: '1'.repeat(64),
  target: 'new-root',
}
const createdAt = '2026-12-21T00:00:00.000Z'
const snapshot = {
  seq: 1,
  updatedAt: createdAt,
  status: 'queued',
  failure: null,
  turnId: null,
  workflowRunId: null,
}
const job = {
  ...jobTarget,
  ...snapshot,
  kind: 'agent',
  priority: 0,
  deadlineAt: null,
  createdAt,
}
function pair(method: string, params: unknown, result: unknown) {
  return {
    request: { ...envelope, method, params },
    response: { ...envelope, result },
  }
}
export const jobFixtures = {
  'jobs/list': pair(
    'jobs/list',
    {},
    {
      items: [job],
      nextCursor: null,
      submitRevision: address.revision,
      canObserve: true,
    },
  ),
  'jobs/read': pair('jobs/read', jobTarget, {
    job,
    canCancel: true,
    canReadEvents: true,
    execution: null,
  }),
  'jobs/events/read': pair(
    'jobs/events/read',
    { ...jobTarget, afterSeq: 0 },
    { ...jobTarget, afterSeq: 0, throughSeq: 1, items: [snapshot] },
  ),
  'jobs/submit': pair(
    'jobs/submit',
    { ...address, text: '任务' },
    {
      ...jobTarget,
      createdAt,
      jobRequestId: address.jobRequestId,
      revision: address.revision,
    },
  ),
  'jobs/admission/read': pair(
    'jobs/admission/read',
    { ...address, textDigest: '2'.repeat(64) },
    { receipt: null },
  ),
  'jobs/cancel': pair('jobs/cancel', jobTarget, {
    ...job,
    status: 'cancelled',
    seq: 2,
  }),
  'jobs/watch': pair('jobs/watch', {}, { status: 'watching' }),
}
