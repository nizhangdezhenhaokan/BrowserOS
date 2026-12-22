import { expect, test } from 'bun:test'
import {
  canCancelExpertTask,
  ExpertTaskCancelApprovalParamsSchema,
  ExpertTaskCancelParamsSchema,
  ExpertTaskCancelResultSchema,
  ExpertTaskRefreshParamsSchema,
  ExpertTaskRefreshResultSchema,
  ExpertTaskTargetSchema,
  ExpertTaskViewSchema,
  expertTaskState,
  expertTaskVersion,
  sameExpertTaskTarget,
} from '../../src/app/expert-task'
import { expertTaskFixture as sample } from './fixtures/expert-task'

test('展示、查询和取消共用原任务的完整目标，附带管理状态或版本不改变身份', () => {
  const target = ExpertTaskTargetSchema.parse(sample.read.request.params)
  const view = ExpertTaskViewSchema.parse(sample.read.response.result)
  expect(sameExpertTaskTarget(target, view)).toBe(true)
  for (const key of Object.keys(target) as (keyof typeof target)[]) {
    const value = target[key]
    const changed = {
      ...view,
      [key]: typeof value === 'number' ? value + 1 : `${value}-another`,
    }
    expect(sameExpertTaskTarget(target, changed)).toBe(false)
    expect(sameExpertTaskTarget(changed, target)).toBe(false)
  }
})

test('查询只接受完整的原请求、本地句柄和显式刷新版本', () => {
  const target = sample.read.request.params
  for (const key of Object.keys(target))
    expect(
      ExpertTaskTargetSchema.safeParse({ ...target, [key]: undefined }).success,
    ).toBe(false)
  for (const extra of [
    { taskId: 'remote' },
    { remoteTaskId: 'private' },
    { credentialRef: 'token' },
    { contextId: 'ctx' },
    { endpoint: 'url' },
    { expectedVersion: 0 },
  ])
    expect(
      ExpertTaskTargetSchema.safeParse({ ...target, ...extra }).success,
    ).toBe(false)
  for (const expectedVersion of [
    undefined,
    -1,
    1.2,
    Number.MAX_SAFE_INTEGER + 1,
  ])
    expect(
      ExpertTaskRefreshParamsSchema.safeParse({ ...target, expectedVersion })
        .success,
    ).toBe(false)
  const receipt = sample.refresh.response.result
  expect(
    ExpertTaskRefreshResultSchema.safeParse({ ...receipt, version: 0 }).success,
  ).toBe(false)
  expect(
    ExpertTaskRefreshResultSchema.safeParse({ ...receipt, expectedVersion: 3 })
      .success,
  ).toBe(false)
})
test('最新结果只来自同一任务的已核验观察，允许刷新期间与失败后保留前次结果', () => {
  const view = sample.read.response.result
  for (const extra of [
    { phase: 'initial' },
    { phase: 'failed' },
    { phase: 'refreshing' },
    { latest: null },
    { observedVersion: 4 },
    { observedVersion: 2 },
  ])
    expect(ExpertTaskViewSchema.safeParse({ ...view, ...extra }).success).toBe(
      false,
    )
  for (const extra of [
    { kind: 'message' },
    { taskId: crypto.randomUUID() },
    { state: 'pending' },
    { source: 'system' },
    { text: 'a'.repeat(2049) },
    { contextId: 'ctx' },
  ])
    expect(
      ExpertTaskViewSchema.safeParse({
        ...view,
        latest: { ...view.latest, ...extra },
      }).success,
    ).toBe(false)
  for (const phase of ['refreshing', 'failed'])
    expect(
      ExpertTaskViewSchema.safeParse({ ...view, phase, version: 9 }).success,
    ).toBe(true)
  expect(
    ExpertTaskViewSchema.safeParse({
      ...view,
      phase: 'initial',
      version: 0,
      observedVersion: 0,
      latest: null,
    }).success,
  ).toBe(true)
})

test('取消绑定原目标、管理前驱和明确确认，审批只接受管理执行的一次决定', () => {
  const params = sample.cancel.request.params
  for (const extra of [
    { confirmed: false },
    { confirmed: undefined },
    { remoteTaskId: 'foreign' },
    { contextId: 'other' },
    { expectedVersion: -1 },
    { taskId: 'private' },
    { profileId: 'other' },
  ])
    expect(
      ExpertTaskCancelParamsSchema.safeParse({ ...params, ...extra }).success,
    ).toBe(false)
  expect(
    ExpertTaskCancelResultSchema.safeParse({
      ...sample.cancel.response.result,
      expectedVersion: 3,
    }).success,
  ).toBe(false)
  const a = sample.cancelApproval.request.params
  for (const extra of [
    { version: 0 },
    { approval: { ...a.approval, decision: 'always' } },
    { approval: { ...a.approval, threadId: undefined } },
    { approval: { ...a.approval, profileId: 'foreign' } },
  ])
    expect(
      ExpertTaskCancelApprovalParamsSchema.safeParse({ ...a, ...extra })
        .success,
    ).toBe(false)
})

test('首次观察、最近查询和取消结算互相独立，错配的回执不能覆盖终态', () => {
  const prior = sample.read.response.result
  const decision = sample.cancelApproval.response.result
  const receipt = {
    expectedVersion: 3,
    version: 10,
    status: 'completed',
    threadId: decision.threadId,
    turnId: decision.turnId,
    outcome: 'settled',
    pending: null,
    decision,
    observation: { ...prior.latest, state: 'canceled' },
  }
  const snapshot = { ...prior, cancellation: { canRefresh: true, receipt } }
  const view = ExpertTaskViewSchema.parse(snapshot)
  expect(expertTaskVersion(view)).toBe(10)
  expect(expertTaskState(view, 'submitted')).toBe('canceled')
  expect(canCancelExpertTask(view, 'submitted')).toBe(false)
  for (const extra of [
    { threadId: prior.threadId },
    { turnId: 'other' },
    { version: 3 },
    { expectedVersion: 0 },
    { decision: null },
    { decision: { ...decision, decision: 'reject' } },
    { observation: null },
    { observation: { ...receipt.observation, taskId: crypto.randomUUID() } },
    { outcome: 'unconfirmed' },
    { status: 'running' },
  ])
    expect(
      ExpertTaskViewSchema.safeParse({
        ...prior,
        cancellation: { canRefresh: true, receipt: { ...receipt, ...extra } },
      }).success,
    ).toBe(false)
})

test('取消审批关闭只表明原审批未派发，不能同时带决定、异线程或已派发结果', () => {
  const prior = sample.read.response.result
  const { decision: _decision, ...ids } =
    sample.cancelApproval.request.params.approval
  const receipt = {
    expectedVersion: 3,
    version: 10,
    status: 'failed',
    outcome: 'not-dispatched',
    threadId: ids.threadId,
    turnId: ids.turnId,
    pending: null,
    decision: null,
    observation: null,
    closed: { ...ids, status: 'expired' },
  }
  const state = (extra: object = {}) =>
    ExpertTaskViewSchema.safeParse({
      ...prior,
      cancellation: { canRefresh: true, receipt: { ...receipt, ...extra } },
    })
  expect(state().success).toBe(true)
  for (const extra of [
    { decision: sample.cancelApproval.response.result },
    { closed: { ...receipt.closed, threadId: 'wrong' } },
    { closed: { ...receipt.closed, status: 'approve_once' } },
    { outcome: 'active', status: 'running' },
  ])
    expect(state(extra).success).toBe(false)
})
