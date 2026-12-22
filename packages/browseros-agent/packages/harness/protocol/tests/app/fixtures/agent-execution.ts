const target = {
  threadId: 'root',
  turnId: 'first',
  acceptedSeq: 2,
  throughSeq: 10,
}
const execution = {
  agentDefinitionId: 'stdio-acp',
  agentRevision: '1',
  preset: { presetId: 'local', revision: 'v1' },
  driver: 'acp',
  acpRevision: 'r1',
  capabilities: {
    interrupt: true,
    resume: false,
    steer: false,
    approvalBridge: false,
    contextInspection: 'opaque',
  },
} as const
export const agentExecution = {
  request: {
    jsonrpc: '2.0',
    id: 18,
    method: 'agent/execution/read',
    params: target,
  },
  response: { jsonrpc: '2.0', id: 18, result: { ...target, execution } },
} as const
