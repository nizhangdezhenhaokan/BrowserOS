import { expect, test } from 'bun:test'
import { createDelegateAgentTool } from '../../src/tools/delegate-agent'
import { prepareToolSchema } from '../../src/tools/tool-schema'

test('产品委派只接受 Browser 和有界业务形状，身份由原工具派发补齐', () => {
  const { definition } = createDelegateAgentTool(
    { budget: { maxSteps: 1, maxToolCalls: 0 } },
    () => {
      throw new Error('Schema 检查不访问执行 owner')
    },
  )
  const parsed = prepareToolSchema(definition.inputSchema, 'arguments')
  if (!parsed.ok) throw new Error('委派 Schema 不受现有工具验证器支持')
  const valid = {
    agentId: 'browser',
    task: '读取页面',
    expectedOutput: { fields: ['title'] },
  }
  expect(parsed.schema.validate(valid).ok).toBe(true)
  for (const invalid of [
    { ...valid, agentId: 'orchestrator' },
    { ...valid, profileId: 'other' },
    { ...valid, parentTurnId: 'fake' },
    { ...valid, authorization: { effects: ['write'] } },
    { ...valid, budget: { maxSteps: 10 } },
    { ...valid, expectedOutput: { code: 'arbitrary' } },
  ])
    expect(parsed.schema.validate(invalid).ok).toBe(false)
  expect(definition.effects).toEqual(['write'])
})
