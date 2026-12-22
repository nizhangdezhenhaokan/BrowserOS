const envelope = { jsonrpc: '2.0', id: 11 } as const
const ref = {
  skillId: 'local',
  revision: 'a'.repeat(64),
  digest: 'b'.repeat(64),
}
const catalogRevision = 2
export const skill = {
  list: {
    request: { ...envelope, method: 'skill/list', params: {} },
    response: {
      ...envelope,
      result: {
        catalogRevision,
        offset: 0,
        items: [
          {
            ...ref,
            name: '本地',
            description: '测试',
            readable: true,
            modelDisabled: false,
          },
        ],
        nextOffset: null,
      },
    },
  },
  read: {
    request: {
      ...envelope,
      method: 'skill/read',
      params: { ...ref, catalogRevision },
    },
    response: {
      ...envelope,
      result: { ...ref, catalogRevision, body: '示例', truncated: false },
    },
  },
  watch: {
    request: { ...envelope, method: 'service/catalog/watch', params: {} },
    response: { ...envelope, result: { status: 'watching' } },
  },
  changed: {
    jsonrpc: '2.0',
    method: 'service/catalog/changed',
    params: { status: 'changed' },
  },
}
