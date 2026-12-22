const envelope = { jsonrpc: '2.0', id: 27 } as const
const configRevision = 'a'.repeat(64)
const identity = {
  pluginId: 'browseros.page-outline',
  version: '1',
  side: 'host',
  generation: 'e9005766-83a8-4de4-a0a8-0e93476d7bb3',
} as const
const command = {
  ...identity,
  configRevision,
  clientRequestId: '11f47c79-1ce6-462e-8a44-fc0dc8084b64',
  expectedRevision: 0,
  enabled: true,
}
const receipt = { request: command, revision: 1 }
const display = {
  pluginId: 'browseros.reports',
  version: '1',
  slot: 'sidebar.expert-result',
  key: 'reports.text',
  expertId: 'reports',
  schemaVersion: 1,
} as const
const expert = {
  expertId: 'reports',
  expertRevision: identity.generation,
  registration: 'b'.repeat(64),
}
const bind = {
  ...command,
  ...display,
  ...expert,
  side: 'client',
  catalogRevision: 1,
} as const
export const pluginFixtures = {
  'ui/contributions/read': {
    request: { ...envelope, method: 'ui/contributions/read', params: {} },
    response: {
      ...envelope,
      result: {
        revision: 0,
        configRevision,
        uiContributionVersion: 1,
        catalogRevision: 1,
        canBind: true,
        observable: true,
        modules: [
          {
            ...display,
            generation: identity.generation,
            enabled: true,
            apiVersion: 1,
          },
        ],
        experts: [{ ...expert, bindings: [] }],
      },
    },
  },
  'ui/presentation/set': {
    request: { ...envelope, method: 'ui/presentation/set', params: bind },
    response: { ...envelope, result: { request: bind, revision: 1 } },
  },
  'plugins/settings/read': {
    request: { ...envelope, method: 'plugins/settings/read', params: {} },
    response: {
      ...envelope,
      result: {
        pluginApiVersion: 1,
        observable: true,
        configRevision,
        revision: 0,
        catalogRevision: 0,
        entries: [
          {
            ...identity,
            displayName: '网页提纲',
            enabled: false,
            phase: 'disabled',
            canChange: true,
          },
        ],
      },
    },
  },
  'plugins/enabled/set': {
    request: { ...envelope, method: 'plugins/enabled/set', params: command },
    response: { ...envelope, result: receipt },
  },
  'plugins/mutation/read': {
    request: { ...envelope, method: 'plugins/mutation/read', params: command },
    response: { ...envelope, result: { receipt } },
  },
} as const
