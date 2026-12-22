import { expect, test } from 'bun:test'
import {
  ExpertFirstReplySchema,
  ExpertTurnChangedNotificationSchema,
  ExpertTurnStartParamsSchema,
  ExpertTurnTextSchema,
  ExpertTurnUnwatchRequestSchema,
  ExpertTurnViewSchema,
  ExpertTurnWatchRequestSchema,
  ExpertTurnWatchResultSchema,
} from '../../src/app/expert-turn'
import { expertTurnFixture as fixtures } from './fixtures/expert-turn'

test('单次任务限制原文、身份和网络字段，按 UTF-8 与帧预算计量', () => {
  const params = ExpertTurnStartParamsSchema.parse(
    fixtures.Start.request.params,
  )
  for (const field of [
    'profileId',
    'subjectId',
    'endpoint',
    'credentialRef',
    'taskId',
    'agentDefinitionId',
    'budget',
    'approval',
  ]) {
    expect(
      ExpertTurnStartParamsSchema.safeParse({ ...params, [field]: 'other' })
        .success,
    ).toBe(false)
  }
  expect(ExpertTurnTextSchema.parse('  原样  ')).toBe('  原样  ')
  expect(ExpertTurnTextSchema.parse('a'.repeat(4096))).toHaveLength(4096)
  for (const text of ['', ' \n', '\ud800', '中'.repeat(1366), '"'.repeat(4096)])
    expect(ExpertTurnTextSchema.safeParse(text).success).toBe(false)
})
test('只接受同一根任务的审批，区分即时消息和本地任务句柄', () => {
  const view = ExpertTurnViewSchema.parse(fixtures.Read.response.result)
  for (const change of [
    { turnId: 'foreign' },
    { toolName: 'delegate_agent' },
    { delegationId: 'child' },
  ])
    expect(
      ExpertTurnViewSchema.safeParse({
        ...view,
        pending: { ...view.pending, ...change },
      }).success,
    ).toBe(false)
  for (const status of [
    'created',
    'waiting_remote',
    'cancelling',
    'cancelled',
    'completed',
  ])
    expect(ExpertTurnViewSchema.safeParse({ ...view, status }).success).toBe(
      false,
    )
  expect(
    ExpertTurnViewSchema.safeParse({ ...view, status: 'running' }).success,
  ).toBe(true)
  const reply = {
    kind: 'message',
    source: 'external-agent-data',
    text: '结果',
  } as const
  expect(ExpertTurnViewSchema.safeParse({ ...view, reply }).success).toBe(false)
  const settled = {
    ...view,
    status: 'completed',
    approvalText: null,
    pending: null,
    decision: {
      ...(fixtures.Approval.response.result as object),
      decision: 'approve_once',
      decidedSeq: view.throughSeq,
    },
    reply,
  }
  expect(ExpertTurnViewSchema.safeParse(settled).success).toBe(true)
  for (const change of [
    { decision: 'reject' },
    { decidedSeq: view.acceptedSeq },
    { decidedSeq: view.throughSeq + 1 },
    { threadId: 'another' },
  ]) {
    expect(
      ExpertTurnViewSchema.safeParse({
        ...settled,
        decision: { ...settled.decision, ...change },
      }).success,
    ).toBe(false)
  }
  expect(ExpertFirstReplySchema.parse(reply)).toEqual(reply)
  expect(
    ExpertFirstReplySchema.safeParse({ ...reply, taskId: crypto.randomUUID() })
      .success,
  ).toBe(false)
  const task = {
    ...reply,
    kind: 'task',
    taskId: crypto.randomUUID(),
    state: 'submitted',
  } as const
  expect(ExpertFirstReplySchema.parse(task)).toEqual(task)
  for (const key of [
    'remoteTaskId',
    'contextId',
    'route',
    'endpoint',
    'tenant',
    'messageId',
  ])
    expect(
      ExpertFirstReplySchema.safeParse({ ...task, [key]: 'private' }).success,
    ).toBe(false)
})

test('原执行观察只接收根引用，拒绝自报请求、授权、内部线程或结果正文', () => {
  const start = fixtures.Watch.request
  const receipt = ExpertTurnWatchResultSchema.parse(
    fixtures.Watch.response.result,
  )
  const { threadId, turnId, acceptedSeq } = receipt.target
  expect(ExpertTurnWatchRequestSchema.parse(start).params).toEqual({
    threadId,
    turnId,
    acceptedSeq,
  })
  for (const field of [
    'profileId',
    'clientRequestId',
    'textDigest',
    'expertRevision',
    'expertId',
    'taskId',
    'readerThreadId',
    'watchId',
    'url',
    'text',
  ]) {
    expect(
      ExpertTurnWatchRequestSchema.safeParse({
        ...start,
        params: {
          ...ExpertTurnWatchRequestSchema.parse(start).params,
          [field]: 'x',
        },
      }).success,
    ).toBeFalse()
    if (field !== 'watchId')
      expect(
        ExpertTurnWatchResultSchema.safeParse({ ...receipt, [field]: 'x' })
          .success,
      ).toBeFalse()
  }
  const changed = fixtures.Changed
  for (const field of ['target', 'version', 'taskId', 'subjectId', 'text'])
    expect(
      ExpertTurnChangedNotificationSchema.safeParse({
        ...changed,
        params: { ...changed.params, [field]: 'x' },
      }).success,
    ).toBeFalse()
  expect(
    ExpertTurnUnwatchRequestSchema.safeParse({
      ...fixtures.Unwatch.request,
      params: { watchId: receipt.watchId },
    }).success,
  ).toBeFalse()
  expect(
    ExpertTurnChangedNotificationSchema.parse({
      ...changed,
      params: { watchId: receipt.watchId, status: 'revoked' },
    }).params.status,
  ).toBe('revoked')
})
