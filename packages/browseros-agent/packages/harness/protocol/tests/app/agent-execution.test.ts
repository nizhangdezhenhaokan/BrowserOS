import { expect, test } from 'bun:test'
import {
  AgentExecutionParamsSchema,
  AgentExecutionResultSchema,
} from '../../src/app/agent-execution'
import { agentExecution } from './fixtures/agent-execution'

const { params } = agentExecution.request
const { result } = agentExecution.response
const { execution } = result

test('签名读取只接收原根执行四元组，不允许指定主体、能力或退到接纳前水位', () => {
  expect(AgentExecutionParamsSchema.parse(params)).toEqual(params)
  for (const extra of [
    { threadId: '' },
    { turnId: '' },
    { acceptedSeq: 1 },
    { acceptedSeq: 11 },
    { throughSeq: 1 },
    { throughSeq: 1.25 },
    { profileId: 'foreign' },
    { subjectId: 'other' },
    { capabilities: {} },
    { childThreadId: 'child' },
    { presetId: 'foo' },
  ]) {
    expect(
      AgentExecutionParamsSchema.safeParse({ ...params, ...extra }).success,
    ).toBe(false)
  }
})
test('公开执行能力不携带私有 Agent、命令、审批或会话数据', () => {
  expect(AgentExecutionResultSchema.parse(result)).toEqual(result)
  for (const extra of [
    { preset: null },
    { acpRevision: null },
    { driver: 'native-loop' },
    { agentId: 'agent' },
    { acpRevision: 'https://internal' },
    { argv: ['x'] },
    { env: {} },
    { stderr: '' },
    { sessionId: 'a' },
    { permission: 'all' },
    { capabilities: { ...execution.capabilities, execute: true } },
    { preset: { ...execution.preset, secret: 'x' } },
  ]) {
    expect(
      AgentExecutionResultSchema.safeParse({
        ...result,
        execution: { ...execution, ...extra },
      }).success,
    ).toBe(false)
  }
  expect(
    AgentExecutionResultSchema.safeParse({ ...result, acceptedSeq: 11 })
      .success,
  ).toBe(false)
  expect(
    AgentExecutionResultSchema.safeParse({ ...result, context: {} }).success,
  ).toBe(false)
})
