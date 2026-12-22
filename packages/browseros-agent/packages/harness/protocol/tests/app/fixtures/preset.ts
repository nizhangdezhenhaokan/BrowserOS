const envelope = { jsonrpc: '2.0', id: 8 } as const
export const selection = {
  presetId: 'native-chat',
  revision: '1',
  agentDefinitionId: 'native-chat',
  agentRevision: '1',
  model: { providerId: 'chat', providerRevision: '1', modelId: 'local' },
} as const
export const presetFixture = {
  request: { ...envelope, method: 'preset/list', params: {} },
  response: {
    ...envelope,
    result: {
      catalogRevision: 1,
      presetRevision: 2,
      presets: [{ selection, isDefault: true }],
    },
  },
}
