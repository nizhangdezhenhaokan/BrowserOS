const envelope = { jsonrpc: '2.0', id: 23 } as const
const identity = { serverId: 'notes', serverRevision: 'second' }
const expectedBatch = '11f47c79-1ce6-462e-8a44-fc0dc8084b64'
const batch = 'e9005766-83a8-4de4-a0a8-0e93476d7bb3'
const params = { ...identity, expectedBatch }
const row = {
  ...identity,
  name: '笔记',
  batch,
  canDiscover: true,
  state: 'published',
  published: {
    catalogRevision: 'ff326411-2155-4f22-aeae-f25cb023231d',
    tools: ['mcp__notes__list'],
  },
}
export const mcp = {
  list: {
    request: { ...envelope, method: 'mcp/list', params: {} },
    response: { ...envelope, result: { servers: [row] } },
  },
  discover: {
    request: { ...envelope, method: 'mcp/discover', params },
    response: { ...envelope, result: { ...params, batch } },
  },
} as const
