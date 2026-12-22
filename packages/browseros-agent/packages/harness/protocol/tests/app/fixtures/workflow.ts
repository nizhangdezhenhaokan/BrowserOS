const envelope = { jsonrpc: '2.0', id: 51 }
export const workflowTarget = { threadId: 'thread-1', workflowRunId: 'run-1' }
export const workflowOriginal = {
  requestId: '2349aaec-b3e1-41ef-a1a8-e10f03d05372',
  choice: 'summary',
  revision: '1'.repeat(64),
}
const row = {
  ...workflowTarget,
  workflowId: workflowOriginal.choice,
  revision: '2'.repeat(64),
  createdAt: '2026-12-21T00:00:00.000Z',
  status: 'queued',
  parentJobId: null,
}
const first = {
  threadId: row.threadId,
  throughSeq: 1,
  nodeId: 'summarize',
  status: 'queued',
  kind: 'agent',
  job: { jobId: 'job-1', seq: 1, status: 'queued' },
  execution: null,
  checkpoint: null,
  condition: null,
  invocation: null,
  failure: null,
}
function sample(method: string, params: unknown, result: unknown) {
  return {
    request: { ...envelope, method, params },
    response: { ...envelope, result },
  }
}
export const workflowFixtures = {
  'workflow/list': sample(
    'workflow/list',
    {},
    {
      items: [row],
      choices: ['summary'],
      submitRevision: workflowOriginal.revision,
      nextCursor: null,
      canObserve: true,
    },
  ),
  'workflow/read': sample('workflow/read', workflowTarget, {
    run: row,
    nodes: [first],
    canCancel: true,
    cancelRequested: false,
  }),
  'workflow/submit': sample(
    'workflow/submit',
    { ...workflowOriginal, text: 'test' },
    {
      ...workflowOriginal,
      mode: 'direct',
      ...workflowTarget,
      definitionRevision: row.revision,
    },
  ),
  'workflow/admission/read': sample(
    'workflow/admission/read',
    { ...workflowOriginal, textDigest: 'a'.repeat(64) },
    { receipt: null },
  ),
  'workflow/cancel': sample('workflow/cancel', workflowTarget, {
    ...row,
    status: 'cancelled',
  }),
}
