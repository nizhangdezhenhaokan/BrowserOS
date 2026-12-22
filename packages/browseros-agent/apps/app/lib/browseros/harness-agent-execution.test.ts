import { expect, mock, test } from 'bun:test'
import { JsonRpcResponseError } from '@browseros/harness-client/client'
import { browserRootControl } from './harness-browser-turn'
import type { ModelDirectoryClient } from './harness-model-list'
import { bindAgentExecution } from './harness-thread-turn'

const target = { threadId: 'r', turnId: 'a', acceptedSeq: 3, throughSeq: 6 }
const execution = {
  agentDefinitionId: 'stdio-acp',
  agentRevision: '1',
  driver: 'acp',
  preset: { presetId: 'stdio-acp', revision: 'one' },
  acpRevision: '1',
  capabilities: {
    interrupt: true,
    resume: false,
    steer: false,
    approvalBridge: false,
    contextInspection: 'opaque',
  },
} as const
const value = { ...target, throughSeq: 8, execution }
const signal = new AbortController().signal
function setup(reply: () => Promise<unknown>, scope = signal) {
  const request = mock(reply)
  const client = { request } as unknown as ModelDirectoryClient
  return {
    request,
    read: bindAgentExecution(client, scope, 'r'),
    browser: browserRootControl(client),
  }
}
test('只借用既有签名请求能力，四元组和水位必须匹配，不允许 ACP 充当网页摘要根', async () => {
  const { request, read, browser } = setup(async () => value)
  await expect(
    read({ ...target, threadId: 'foreign' }, signal),
  ).rejects.toMatchObject({ reason: 'invalid' })
  expect(request).not.toHaveBeenCalled()
  expect(await read(target, signal)).toEqual(value)
  expect(request).toHaveBeenCalledWith('agent/execution/read', target, {
    signal: expect.any(AbortSignal),
  })
  await expect(browser.readExecution(target, signal)).rejects.toThrow(
    '网页摘要',
  )
  for (const patch of [
    { turnId: 'next' },
    { threadId: 'other' },
    { acceptedSeq: 4 },
    { throughSeq: 4 },
    { sessionId: 'private' },
    { execution: { ...execution, command: 'unsafe' } },
  ]) {
    await expect(
      setup(async () => ({ ...value, ...patch })).read(target, signal),
    ).rejects.toMatchObject({ reason: 'invalid' })
  }
})
test('旧 Host 不支持时只读降级，拒绝撤权和连接退出后的迟到回答', async () => {
  const unavailable = setup(async () => {
    throw new JsonRpcResponseError({ code: -32601, message: 'unsupported' })
  })
  await expect(unavailable.read(target, signal)).rejects.toMatchObject({
    reason: 'unsupported',
  })
  expect(unavailable.request).toHaveBeenCalledTimes(1)
  for (const scope of ['view', 'connection']) {
    const view = new AbortController(),
      connection = new AbortController()
    const late = Promise.withResolvers<unknown>()
    const { read, request } = setup(() => late.promise, connection.signal)
    const waiting = read(target, view.signal)
    if (scope === 'view') view.abort()
    else connection.abort()
    late.resolve(value)
    await expect(waiting).rejects.toThrow()
    expect(request).toHaveBeenCalledTimes(1)
  }
})
