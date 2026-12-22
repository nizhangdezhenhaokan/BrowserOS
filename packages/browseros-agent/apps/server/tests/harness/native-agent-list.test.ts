import { expect, test } from 'bun:test'
import { createCallerAccess } from '@browseros/harness-core/access/caller-access'
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type { ExpertAccess } from '@browseros/harness-experts/registry/catalog'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import {
  createNativeAgentList,
  createNativeAgentWatch,
} from '../../src/harness/native-agent-list'
import {
  configCandidatesAuthorization,
  configChangeReadAuthorization,
  configChangeWriteAuthorization,
  createNativeExpertConfigChange,
} from '../../src/harness/native-expert-config-change'
import { refreshAuthorization } from '../../src/harness/native-expert-refresh'
import {
  candidateAuthorization,
  createNativeExpertRegistration,
  registrationReadAuthorization,
  registrationWriteAuthorization,
} from '../../src/harness/native-expert-registration'
import {
  createNativeExpertSettings,
  settingsReadAuthorization,
  settingsWriteAuthorization,
} from '../../src/harness/native-expert-settings'
import { createNativeExpertSkills } from '../../src/harness/native-expert-skills'
import {
  createNativeExpertUnregistration,
  registrationListAuthorization,
  unregistrationReadAuthorization,
  unregistrationWriteAuthorization,
} from '../../src/harness/native-expert-unregistration'
import { createNativeProductOptions } from '../../src/harness/native-product-bootstrap'
import { directoryAuthorization } from '../../src/harness/native-product-experts'

const principal = { profileId: 'profile', subjectId: 'subject' }
const { bootstrap } = createNativeProductOptions({
  database: ':memory:',
  extensionId: 'a'.repeat(32),
  identity: {
    browserEpoch: crypto.randomUUID(),
    launchId: crypto.randomUUID(),
    profileBinding: principal,
  },
})
const { hostEpoch } = bootstrap
const session = { ...principal, connectionId: 'connection' }
const caller = { type: 'connection', session, hostEpoch } as const
const enable = {
  expertId: 'reports',
  configRevision: 'v1',
  expectedRevision: 1,
  afterDiscoveryId: crypto.randomUUID(),
  enabled: true,
}
const registration = {
  expertId: 'reports',
  configRevision: 'v1',
  requestId: crypto.randomUUID(),
  afterDiscoveryId: crypto.randomUUID(),
}
const removal = {
  ...registration,
  registrationId: crypto.randomUUID(),
  expectedRevision: 1,
}
async function forbidden(): Promise<never> {
  throw new Error('注册未授权，任何访问均应拒绝')
}
const noRegistration = {
  config: { candidates: forbidden, read: forbidden, change: forbidden },
  removal: { list: forbidden, read: forbidden, unregister: forbidden },
  candidates: forbidden,
  register: forbidden,
  read: forbidden,
}
const inaccessible = {
  async read(): Promise<never> {
    throw new Error('不得进入设置读取')
  },
  async set(): Promise<never> {
    throw new Error('不得进入设置写入')
  },
}

test.each([
  ['旧 Host', { ...caller, hostEpoch: 'old' }],
  ['其他 Profile', { ...caller, session: { ...session, profileId: 'other' } }],
  ['其他主体', { ...caller, session: { ...session, subjectId: 'other' } }],
  ['内部调用', { type: 'internal', principal, hostEpoch }],
] satisfies [string, CallerContext][])('产品目录拒绝%s', async (_, source) => {
  const list = createNativeAgentList(bootstrap, principal, {
    workspace: true,
    orchestrator: true,
  })
  expect(await list(source, {}, {})).toMatchObject({
    ok: false,
    error: {
      data: { code: HARNESS_ERROR_CODES.PERMISSION_DENIED, retryable: false },
    },
  })
  const skills = createNativeExpertSkills(bootstrap, principal)
  expect(
    await skills(
      source,
      { expertId: 'archive', expertRevision: crypto.randomUUID() },
      {},
    ),
  ).toMatchObject({
    ok: false,
    error: { data: { code: HARNESS_ERROR_CODES.PERMISSION_DENIED } },
  })
  const watch = createNativeAgentWatch(bootstrap, principal, () => {
    throw new Error('未授权时不得读取启动状态')
  })
  expect(await watch(source, {}, () => {}, {})).toMatchObject({
    ok: false,
    error: {
      data: { code: HARNESS_ERROR_CODES.PERMISSION_DENIED, retryable: false },
    },
  })
  const signed = createNativeExpertRegistration(
    bootstrap,
    principal,
    noRegistration,
  )
  expect((await signed.candidates(source, {}, {})).ok).toBe(false)
  expect((await signed.register(source, registration, {})).ok).toBe(false)
  expect((await signed.read(source, registration, {})).ok).toBe(false)
  if (!signed.config) throw new Error('缺少配置控制器')
  const change = { ...removal, targetConfigRevision: 'v2' }
  expect((await signed.config.candidates(source, {}, {})).ok).toBe(false)
  expect((await signed.config.read(source, change, {})).ok).toBe(false)
  expect((await signed.config.change(source, change, {})).ok).toBe(false)
  if (!signed.removal) throw new Error('缺少移除控制器')
  expect((await signed.removal.list(source, {}, {})).ok).toBe(false)
  expect((await signed.removal.read(source, removal, {})).ok).toBe(false)
  expect((await signed.removal.unregister(source, removal, {})).ok).toBe(false)
  const management = createNativeExpertSettings(
    bootstrap,
    principal,
    inaccessible,
  )
  expect(await management.readExpertSettings(source, {}, {})).toMatchObject({
    ok: false,
  })
  expect(await management.setExpertEnabled(source, enable, {})).toMatchObject({
    ok: false,
  })
})

test('技能明细先核目录再核原专家，任何一项拒绝或策略不一致都不接触 Card', async () => {
  const target = { expertId: 'reports', expertRevision: crypto.randomUUID() }
  for (const missing of [
    'agent/list',
    'agent/expert/skills/read',
    'scopeId',
    'policyRevision',
  ]) {
    const checks: string[] = []
    const callerAccess = createCallerAccess(
      hostEpoch,
      async ({ operation }) => {
        checks.push(operation.method)
        if (operation.method === missing) return { allowed: false }
        const authorization =
          operation.method === 'agent/expert/skills/read' &&
          (missing === 'scopeId' || missing === 'policyRevision')
            ? { ...directoryAuthorization, [missing]: 'other' }
            : directoryAuthorization
        return { allowed: true, authorization }
      },
    )
    const host = { ...bootstrap, core: { ...bootstrap.core, callerAccess } }
    const skills = createNativeExpertSkills(host, principal)
    Object.defineProperty(host, 'experts', {
      get() {
        throw new Error('拒绝时不得读取技能')
      },
    })
    expect(await skills(caller, target, {})).toMatchObject({
      ok: false,
      error: {
        data: {
          code: missing.startsWith('agent/')
            ? HARNESS_ERROR_CODES.PERMISSION_DENIED
            : HARNESS_ERROR_CODES.STALE_RESOURCE,
        },
      },
    })
    expect(checks).toEqual(
      missing === 'agent/list'
        ? ['agent/list']
        : ['agent/list', 'agent/expert/skills/read'],
    )
    await expect(
      skills(caller, target, { signal: AbortSignal.abort() }),
    ).rejects.toThrow()
  }
})

test('启停需单独授权，启用还需发现许可，未配置的 Profile 只能查目录', async () => {
  const control = createNativeExpertSettings(bootstrap, principal, inaccessible)
  expect(await control.readExpertSettings(caller, {}, {})).toMatchObject({
    ok: false,
  })
  expect(await control.setExpertEnabled(caller, enable, {})).toMatchObject({
    ok: false,
  })
  const grants = new Map<string, ExpertAccess['authorization']>([
    ['agent/list', directoryAuthorization],
    ['agent/expert/settings/read', settingsReadAuthorization],
    ['agent/expert/enabled/set', settingsWriteAuthorization],
    ['agent/discovery/refresh', refreshAuthorization],
  ] as const)
  const methods = [...grants.keys()]
  for (const missing of methods) {
    const checks: string[] = []
    const callerAccess = createCallerAccess(
      hostEpoch,
      async ({ operation }) => {
        checks.push(operation.method)
        const grant = grants.get(operation.method)
        if (!grant || operation.method === missing) return { allowed: false }
        return { allowed: true, authorization: grant }
      },
    )
    const restricted = createNativeExpertSettings(
      { ...bootstrap, core: { ...bootstrap.core, callerAccess } },
      principal,
      inaccessible,
    )
    expect(await restricted.setExpertEnabled(caller, enable, {})).toMatchObject(
      {
        ok: false,
        error: { data: { code: HARNESS_ERROR_CODES.PERMISSION_DENIED } },
      },
    )
    expect(checks).toEqual(methods.slice(0, methods.indexOf(missing) + 1))
    await expect(
      restricted.setExpertEnabled(caller, enable, {
        signal: AbortSignal.abort(),
      }),
    ).rejects.toThrow()
  }
})

test('未配置发现仍需核权，只返回未启用状态', async () => {
  const watch = createNativeAgentWatch(bootstrap, principal)
  expect(await watch(caller, {}, () => {}, {})).toEqual({
    ok: true,
    value: { data: { status: 'inactive', catalogRevision: 0 } },
  })
  await expect(
    watch(caller, {}, () => {}, { signal: AbortSignal.abort() }),
  ).rejects.toThrow()
})

test('只列已装配的根入口，取消后排队的结果不可交付', async () => {
  const empty = createNativeAgentList(bootstrap, principal, {
    workspace: false,
    orchestrator: false,
  })
  const visible = createNativeAgentList(bootstrap, principal, {
    workspace: true,
    orchestrator: true,
  })
  expect(await empty(caller, {}, {})).toMatchObject({
    ok: true,
    value: { data: { builtins: [], catalogRevision: 0, experts: [] } },
  })
  const controller = new AbortController()
  const response = await visible(caller, {}, { signal: controller.signal })
  if (!response.ok) throw new Error('目录被拒绝')
  expect(response.value.data).toEqual({
    builtins: ['orchestrator', 'native-workspace-read'],
    catalogRevision: 0,
    experts: [],
  })
  expect(response.value.canDeliver()).toBe(true)
  controller.abort()
  expect(response.value.canDeliver()).toBe(false)
})

test('签名注册独立核对已授权候选、原请求读取、写入和发现。拒绝任何一项都不进入产品服务', async () => {
  const grants = new Map<string, ExpertAccess['authorization']>([
    ['agent/list', directoryAuthorization],
    ['agent/expert/candidates/read', candidateAuthorization],
    ['agent/expert/registration/read', registrationReadAuthorization],
    ['agent/expert/register', registrationWriteAuthorization],
    ['agent/discovery/refresh', refreshAuthorization],
  ])
  const methods = [...grants.keys()]
  for (const missing of methods) {
    const checks: string[] = []
    const callerAccess = createCallerAccess(
      hostEpoch,
      async ({ operation }) => {
        checks.push(operation.method)
        const grant = grants.get(operation.method)
        return !grant || operation.method === missing
          ? { allowed: false }
          : { allowed: true, authorization: grant }
      },
    )
    const restricted = createNativeExpertRegistration(
      { ...bootstrap, core: { ...bootstrap.core, callerAccess } },
      principal,
      noRegistration,
    )
    expect((await restricted.register(caller, registration, {})).ok).toBe(false)
    expect(checks).toEqual(methods.slice(0, methods.indexOf(missing) + 1))
    await expect(
      restricted.register(caller, registration, {
        signal: AbortSignal.abort(),
      }),
    ).rejects.toThrow()
  }
})

test('签名移除的目录、设置、运行时注册、原回执和移除权限缺一不可，不能借用注册或启停写权限', async () => {
  const grants = new Map<string, ExpertAccess['authorization']>([
    ['agent/list', directoryAuthorization],
    ['agent/expert/settings/read', settingsReadAuthorization],
    ['agent/expert/registration/list', registrationListAuthorization],
    ['agent/expert/unregistration/read', unregistrationReadAuthorization],
    ['agent/expert/unregister', unregistrationWriteAuthorization],
  ])
  const methods = [...grants.keys()]
  for (const missing of methods) {
    const checks: string[] = []
    const callerAccess = createCallerAccess(
      hostEpoch,
      async ({ operation }) => {
        checks.push(operation.method)
        const grant = grants.get(operation.method)
        return !grant || operation.method === missing
          ? { allowed: false }
          : { allowed: true, authorization: grant }
      },
    )
    const restricted = createNativeExpertUnregistration(
      { ...bootstrap, core: { ...bootstrap.core, callerAccess } },
      principal,
      noRegistration.removal,
    )
    expect((await restricted.unregister(caller, removal, {})).ok).toBe(false)
    expect(checks).toEqual(methods.slice(0, methods.indexOf(missing) + 1))
    await expect(
      restricted.unregister(caller, removal, { signal: AbortSignal.abort() }),
    ).rejects.toThrow()
  }
})

test('签名换版独立要求注册可见、后继可读、原回执可查、换版和发现权限，缺任一项都不发起 I/O', async () => {
  const target = { ...removal, targetConfigRevision: 'v2' }
  const grants = new Map<string, ExpertAccess['authorization']>([
    ['agent/list', directoryAuthorization],
    ['agent/expert/settings/read', settingsReadAuthorization],
    ['agent/expert/registration/list', registrationListAuthorization],
    ['agent/expert/config/candidates/read', configCandidatesAuthorization],
    ['agent/expert/config/change/read', configChangeReadAuthorization],
    ['agent/expert/config/change', configChangeWriteAuthorization],
    ['agent/discovery/refresh', refreshAuthorization],
  ])
  const methods = [...grants.keys()]
  for (const missing of methods) {
    const checks: string[] = []
    const callerAccess = createCallerAccess(
      hostEpoch,
      async ({ operation }) => {
        checks.push(operation.method)
        const grant = grants.get(operation.method)
        return !grant || operation.method === missing
          ? { allowed: false }
          : { allowed: true, authorization: grant }
      },
    )
    const restricted = createNativeExpertConfigChange(
      { ...bootstrap, core: { ...bootstrap.core, callerAccess } },
      principal,
      noRegistration.config,
    )
    expect((await restricted.change(caller, target, {})).ok).toBe(false)
    expect(checks).toEqual(methods.slice(0, methods.indexOf(missing) + 1))
    await expect(
      restricted.change(caller, target, { signal: AbortSignal.abort() }),
    ).rejects.toThrow()
  }
})
