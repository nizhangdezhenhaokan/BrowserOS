import { expect, test } from 'bun:test'
import {
  AgentDiscoveryChangedNotificationSchema,
  AgentDiscoveryReceiptSchema,
  AgentDiscoveryRefreshParamsSchema,
  AgentDiscoveryStateSchema,
  AgentDiscoveryWatchRequestSchema,
  AgentExpertCandidatesReadRequestSchema,
  AgentExpertCandidatesSchema,
  AgentExpertConfigCandidatesSchema,
  AgentExpertConfigChangeParamsSchema,
  AgentExpertConfigChangeReceiptSchema,
  AgentExpertConfigChangeResultSchema,
  AgentExpertEnabledParamsSchema,
  AgentExpertEnabledReceiptSchema,
  AgentExpertRegistrationParamsSchema,
  AgentExpertRegistrationReceiptSchema,
  AgentExpertRegistrationResultSchema,
  AgentExpertRegistrationsSchema,
  AgentExpertSettingsReadRequestSchema,
  AgentExpertSettingsSchema,
  AgentExpertSkillsParamsSchema,
  AgentExpertSkillsResultSchema,
  AgentExpertUnregistrationParamsSchema,
  AgentExpertUnregistrationReceiptSchema,
  AgentExpertUnregistrationResultSchema,
  AgentListRequestSchema,
  AgentListResultSchema,
  AgentListWatchRequestSchema,
  AgentListWatchResultSchema,
} from '../../src/app/agent'
import fixture from './fixtures/agent.json'

test('管理目录只读本批配置引用，启停必须带原配置和设置版本，不接受额外上下文', () => {
  const params = fixture.enablement.request.params
  const receipt = fixture.enablement.response.result
  const snapshot = fixture.settings.response.result
  const row = snapshot.items[0]
  if (!row) throw new Error('缺少管理配置样例')
  for (const extra of [
    { profileId: 'other' },
    { subjectId: 'admin' },
    { grant: true },
    { credentialRef: 'private' },
    { cardUrl: 'https://elsewhere/' },
    { endpoints: [] },
    { expertRevision: 'task' },
    { name: 'remote' },
  ]) {
    expect(
      AgentExpertSettingsReadRequestSchema.safeParse({
        ...fixture.settings.request,
        params: extra,
      }).success,
    ).toBe(false)
    expect(
      AgentExpertEnabledParamsSchema.safeParse({ ...params, ...extra }).success,
    ).toBe(false)
    expect(
      AgentExpertSettingsSchema.safeParse({
        ...snapshot,
        items: [{ ...row, ...extra }],
      }).success,
    ).toBe(false)
    expect(
      AgentExpertEnabledReceiptSchema.safeParse({ ...receipt, ...extra })
        .success,
    ).toBe(false)
  }
  for (const invalid of [
    { expectedRevision: -0 },
    { expectedRevision: -1 },
    { expectedRevision: 1.5 },
    { expectedRevision: Number.MAX_SAFE_INTEGER + 1 },
    { enabled: 1 },
    { afterDiscoveryId: '' },
    { expertId: '../b' },
    { configRevision: ' ' },
    { configRevision: 'a'.repeat(129) },
  ])
    expect(
      AgentExpertEnabledParamsSchema.safeParse({ ...params, ...invalid })
        .success,
    ).toBe(false)
  for (const items of [
    [],
    [row, { ...row, configRevision: 'v2' }],
    [{ ...row, enabled: false }],
    Array.from({ length: 17 }, (_, i) => ({ ...row, expertId: String(i) })),
  ]) {
    expect(
      AgentExpertSettingsSchema.safeParse({ ...snapshot, items }).success,
    ).toBe(false)
  }
  for (const invalid of [
    { revision: 0 },
    { discoveryId: receipt.previousDiscoveryId },
  ])
    expect(
      AgentExpertEnabledReceiptSchema.safeParse({ ...receipt, ...invalid })
        .success,
    ).toBe(false)
})

const {
  request,
  response: { result },
} = fixture
const [expert] = result.experts

test('重新发现只接受原批次，观察不允许指定路由、配置、主体或凭据', () => {
  const { params } = fixture.refresh.request
  for (const extra of [
    { profileId: 'other' },
    { subjectId: 'other' },
    { hostEpoch: 'old' },
    { cardUrl: 'https://expert.test/card' },
    { expertId: 'x' },
    { credentialRef: 'token' },
    { catalogRevision: 0 },
    { afterDiscoveryId: 'any' },
  ]) {
    expect(
      AgentDiscoveryRefreshParamsSchema.safeParse({ ...params, ...extra })
        .success,
    ).toBe(false)
    expect(
      AgentDiscoveryWatchRequestSchema.safeParse({
        ...fixture.discovery.request,
        params: extra,
      }).success,
    ).toBe(false)
  }
  expect(AgentDiscoveryRefreshParamsSchema.safeParse({}).success).toBe(false)
  const receipt = fixture.refresh.response.result
  for (const extra of [
    { status: 'ready' },
    { discoveryId: receipt.previousDiscoveryId },
    { previousDiscoveryId: null },
  ])
    expect(
      AgentDiscoveryReceiptSchema.safeParse({ ...receipt, ...extra }).success,
    ).toBe(false)
})

test('批次与目录版本独立，已发现目录在刷新中或失败后仍有效，通知仅交付结束状态', () => {
  const { changed } = fixture.discovery
  for (const status of ['discovering', 'ready', 'failed']) {
    const params = { ...changed.params, status }
    expect(AgentDiscoveryStateSchema.safeParse(params).success).toBe(true)
    expect(
      AgentDiscoveryChangedNotificationSchema.safeParse({ ...changed, params })
        .success,
    ).toBe(status !== 'discovering')
    expect(
      AgentDiscoveryStateSchema.safeParse({
        ...params,
        previousDiscoveryId: null,
      }).success,
    ).toBe(status === 'ready')
    expect(
      AgentDiscoveryStateSchema.safeParse({ ...params, catalogRevision: 0 })
        .success,
    ).toBe(status !== 'ready')
  }
  for (const extra of [
    { status: 'inactive' },
    { experts: [] },
    { error: 'secret' },
    { discoveryId: changed.params.previousDiscoveryId },
    { catalogRevision: -0 },
    { catalogRevision: 2 ** 53 },
    { catalogRevision: -1 },
  ]) {
    const params = { ...changed.params, ...extra }
    expect(AgentDiscoveryStateSchema.safeParse(params).success).toBe(false)
    expect(
      AgentDiscoveryChangedNotificationSchema.safeParse({ ...changed, params })
        .success,
    ).toBe(false)
  }
})

test('agent/list 只取当前授权范围，不收目标、凭据或目录配置', () => {
  for (const params of [
    undefined,
    null,
    { profileId: 'other' },
    { subjectId: 'other' },
    { agentId: 'browser' },
    { url: 'https://invalid.example' },
    { revision: 1 },
  ]) {
    expect(
      AgentListRequestSchema.safeParse({ ...request, params }).success,
    ).toBe(false)
    expect(
      AgentListWatchRequestSchema.safeParse({
        ...fixture.watch.request,
        params,
      }).success,
    ).toBe(false)
  }
  expect(AgentListRequestSchema.safeParse(request).success).toBe(true)
})

test('技能明细绑定原目录专家，不传入身份或透传远端技能、路由和凭据', () => {
  const { params } = fixture.skills.request
  const { result } = fixture.skills.response
  const [skill] = result.skills
  expect(AgentExpertSkillsParamsSchema.parse(params)).toEqual(params)
  expect(AgentExpertSkillsResultSchema.parse(result)).toEqual(result)
  for (const extra of [
    { profileId: 'other' },
    { subjectId: 'other' },
    { expertId: 'a/b' },
    { expertRevision: '' },
    { url: 'https://example.com' },
    { credential: 'secret' },
  ]) {
    expect(
      AgentExpertSkillsParamsSchema.safeParse({ ...params, ...extra }).success,
    ).toBe(false)
    expect(
      AgentExpertSkillsResultSchema.safeParse({ ...result, ...extra }).success,
    ).toBe(false)
  }
  expect(
    AgentExpertSkillsParamsSchema.safeParse({ expertId: params.expertId })
      .success,
  ).toBe(false)
  for (const extra of [
    { catalogRevision: 0 },
    { catalogRevision: 2 ** 53 },
    { skills: Array(9).fill(skill) },
    ...[
      { id: 'remote' },
      { html: 'unsafe' },
      { name: 'a'.repeat(81) },
      { description: 'a'.repeat(161) },
      { tags: Array(9).fill('a') },
      { tags: ['a'.repeat(33)] },
    ].map((fields) => ({ skills: [{ ...skill, ...fields }] })),
  ])
    expect(
      AgentExpertSkillsResultSchema.safeParse({ ...result, ...extra }).success,
    ).toBe(false)
})

test('发现状态和目录版本匹配，严格拒绝额外身份、路由和失败详情', () => {
  for (const status of ['inactive', 'discovering', 'failed', 'ready']) {
    const data = { status, catalogRevision: status === 'ready' ? 1 : 0 }
    expect<unknown>(AgentListWatchResultSchema.parse(data)).toEqual(data)
    for (const extra of [
      { status: 'other' },
      { profileId: 'other' },
      { error: 'secret' },
      { cardUrl: 'secret' },
      { catalogRevision: status === 'ready' ? 0 : 1 },
      ...[-0, -1, 0.5, 2 ** 53].map((catalogRevision) => ({ catalogRevision })),
    ])
      expect(
        AgentListWatchResultSchema.safeParse({ ...data, ...extra }).success,
      ).toBe(false)
  }
})

test('目录允许未发布、已撤空和仅有专家，拒绝重复根入口、子委派与同 ID 多版本', () => {
  expect(
    AgentListResultSchema.parse({
      builtins: [],
      catalogRevision: 0,
      experts: [],
    }),
  ).toBeDefined()
  expect(AgentListResultSchema.parse({ ...result, experts: [] })).toBeDefined()
  expect(
    AgentListResultSchema.safeParse({
      ...result,
      experts: [],
      catalogRevision: -0,
    }).success,
  ).toBe(false)
  expect(AgentListResultSchema.parse({ ...result, builtins: [] })).toBeDefined()
  for (const other of [
    { builtins: ['browser'] },
    { builtins: ['orchestrator', 'orchestrator'] },
    { catalogRevision: 0 },
    { catalogRevision: -0 },
    { experts: [expert, { ...expert, expertRevision: crypto.randomUUID() }] },
    {
      experts: Array.from({ length: 17 }, (_, i) => ({
        ...expert,
        expertId: String(i),
      })),
    },
    { profileId: 'other' },
  ])
    expect(
      AgentListResultSchema.safeParse({ ...result, ...other }).success,
    ).toBe(false)
})

test('专家列表只传有界的展示字段和精确版本', () => {
  for (const invalid of [
    { expertId: ' invalid' },
    { expertRevision: 'card-version' },
    { name: 'x'.repeat(81) },
    { description: 'x'.repeat(161) },
    { skillNames: Array(9).fill('x') },
    { skillNames: ['x'.repeat(81)] },
    { protocolBinding: 'script' },
    { cardUrl: 'secret' },
    { endpoints: [] },
    { credentialRef: 'secret' },
    { renderer: 'code' },
    { raw: {} },
  ])
    expect(
      AgentListResultSchema.safeParse({
        ...result,
        experts: [{ ...expert, ...invalid }],
      }).success,
    ).toBe(false)
})

test('注册只接收原可信候选、原批次与请求键。回执不得带路由、凭据或其他主体', () => {
  const params = fixture.register.request.params
  const receipt = fixture.register.response.result
  const snapshot = fixture.candidates.response.result
  const row = snapshot.items[0]
  if (!row) throw new Error('缺少候选样例')
  expect(AgentExpertRegistrationResultSchema.parse({ receipt: null })).toEqual({
    receipt: null,
  })
  expect(
    AgentExpertCandidatesSchema.safeParse({ ...snapshot, items: [] }).success,
  ).toBe(true)
  for (const extra of [
    { profileId: 'other' },
    { subjectId: 'other' },
    { hostEpoch: 'other' },
    { headers: {} },
    { credentialRef: 'private' },
    { cardUrl: 'https://elsewhere/' },
    { endpoints: [] },
    { enabled: true },
    { grant: true },
    { card: {} },
    { script: 'x' },
  ]) {
    expect(
      AgentExpertCandidatesReadRequestSchema.safeParse({
        ...fixture.candidates.request,
        params: extra,
      }).success,
    ).toBe(false)
    expect(
      AgentExpertRegistrationParamsSchema.safeParse({ ...params, ...extra })
        .success,
    ).toBe(false)
    expect(
      AgentExpertRegistrationReceiptSchema.safeParse({ ...receipt, ...extra })
        .success,
    ).toBe(false)
    expect(
      AgentExpertCandidatesSchema.safeParse({
        ...snapshot,
        items: [{ ...row, ...extra }],
      }).success,
    ).toBe(false)
  }
  for (const invalid of [
    { requestId: '' },
    { afterDiscoveryId: 'x' },
    { configRevision: '' },
    { expertId: '../x' },
  ])
    expect(
      AgentExpertRegistrationParamsSchema.safeParse({ ...params, ...invalid })
        .success,
    ).toBe(false)
  expect(
    AgentExpertRegistrationReceiptSchema.safeParse({
      ...receipt,
      discoveryId: receipt.previousDiscoveryId,
    }).success,
  ).toBe(false)
  for (const items of [
    [row, { ...row, configRevision: 'new' }],
    Array.from({ length: 17 }, (_, i) => ({ ...row, expertId: String(i) })),
  ])
    expect(
      AgentExpertCandidatesSchema.safeParse({ ...snapshot, items }).success,
    ).toBe(false)
})

test('移除绑定原注册身份、原设置与前驱，回执只证明一次提交', () => {
  const params = fixture.unregister.request.params
  const receipt = fixture.unregister.response.result
  const snapshot = fixture.registrations.response.result
  const row = snapshot.items[0]
  if (!row) throw new Error('缺少原注册')
  expect(
    AgentExpertRegistrationsSchema.parse({ ...snapshot, items: [] }),
  ).toMatchObject({ items: [] })
  expect(
    AgentExpertUnregistrationResultSchema.parse({ receipt: null }),
  ).toEqual({ receipt: null })
  for (const items of [
    [row, { ...row, expertId: 'next' }],
    [row, { ...row, registrationId: crypto.randomUUID() }],
    [{ ...row, cardUrl: 'private' }],
  ]) {
    expect(
      AgentExpertRegistrationsSchema.safeParse({ ...snapshot, items }).success,
    ).toBe(false)
  }
  for (const extra of [
    { expertId: '' },
    { configRevision: '' },
    { profileId: 'other' },
    { credentialRef: 'secret' },
    { subjectId: 'other' },
    { expectedRevision: -0 },
    { expectedRevision: 1.5 },
    { registrationId: 'old' },
    { requestId: 'bad' },
    { enabled: false },
  ]) {
    expect(
      AgentExpertUnregistrationParamsSchema.safeParse({ ...params, ...extra })
        .success,
    ).toBe(false)
    expect(
      AgentExpertUnregistrationReceiptSchema.safeParse({ ...receipt, ...extra })
        .success,
    ).toBe(false)
  }
  expect(
    AgentExpertUnregistrationReceiptSchema.safeParse({
      ...receipt,
      previousDiscoveryId: crypto.randomUUID(),
      discoveryId: receipt.registrationId,
    }).success,
  ).toBe(false)
  expect(
    AgentExpertUnregistrationReceiptSchema.safeParse({
      ...receipt,
      registrationId: crypto.randomUUID(),
      discoveryId: receipt.previousDiscoveryId,
    }).success,
  ).toBe(false)
})

test('后继候选与配置换版严格绑定原注册、双版本和原批次，拒绝同版、自报路由和重复项', () => {
  const list = fixture.configCandidates.response.result
  const item = list.items[0]
  const params = fixture.configChange.request.params
  const receipt = fixture.configChange.response.result
  expect(AgentExpertConfigCandidatesSchema.parse(list)).toEqual(list)
  expect(AgentExpertConfigChangeParamsSchema.parse(params)).toEqual(params)
  expect(AgentExpertConfigChangeResultSchema.parse({ receipt })).toEqual({
    receipt,
  })
  expect(AgentExpertConfigChangeResultSchema.parse({ receipt: null })).toEqual({
    receipt: null,
  })
  for (const extra of [
    { registrationId: undefined },
    { configRevision: 'bad id' },
    { targetConfigRevision: params.configRevision },
    { targetConfigRevision: undefined },
    { targetConfigRevision: 'x'.repeat(129) },
    { cardUrl: 'https://untrusted.test' },
    { endpoints: [] },
    { credentialRef: 'forbidden' },
    { targetDigest: '0'.repeat(64) },
    { profileId: 'other' },
  ]) {
    expect(
      AgentExpertConfigCandidatesSchema.safeParse({
        ...list,
        items: [{ ...item, ...extra }],
      }).success,
    ).toBe(false)
    expect(
      AgentExpertConfigChangeParamsSchema.safeParse({ ...params, ...extra })
        .success,
    ).toBe(false)
    expect(
      AgentExpertConfigChangeReceiptSchema.safeParse({ ...receipt, ...extra })
        .success,
    ).toBe(false)
  }
  for (const extra of [
    { requestId: 'bad' },
    { expectedRevision: -0 },
    { expectedRevision: -1 },
  ]) {
    expect(
      AgentExpertConfigChangeParamsSchema.safeParse({ ...params, ...extra })
        .success,
    ).toBe(false)
    expect(
      AgentExpertConfigChangeReceiptSchema.safeParse({ ...receipt, ...extra })
        .success,
    ).toBe(false)
  }
  for (const discoveryId of [
    receipt.previousDiscoveryId,
    receipt.registrationId,
  ])
    expect(
      AgentExpertConfigChangeReceiptSchema.safeParse({
        ...receipt,
        discoveryId,
      }).success,
    ).toBe(false)
  for (const extra of [
    { expertId: 'other' },
    { registrationId: crypto.randomUUID() },
  ])
    expect(
      AgentExpertConfigCandidatesSchema.safeParse({
        ...list,
        items: [item, { ...item, ...extra }],
      }).success,
    ).toBe(false)
})
