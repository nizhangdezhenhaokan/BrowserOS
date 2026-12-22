import { expect, test } from 'bun:test'
import { workflowParams, workflowResults } from '../../src/app/workflow'
import {
  workflowFixtures,
  workflowOriginal,
  workflowTarget,
} from './fixtures/workflow'

test('只接收可信版本引用和文本，不能从页面声明身份、定义、工具或特权参数', () => {
  const base = { ...workflowOriginal, text: 'input' }
  for (const extra of [
    { definition: {} },
    { script: 'run' },
    { principal: {} },
    { target: 'non-owned' },
    { choice: 'other' },
    { choice: 'queued-measure' },
    { tool: {} },
    { budget: {} },
    { revision: 'stale' },
  ])
    expect(
      workflowParams['workflow/submit'].safeParse({ ...base, ...extra })
        .success,
    ).toBe(false)
  expect(
    workflowParams['workflow/read'].safeParse({
      ...workflowTarget,
      turnId: 't',
    }).success,
  ).toBe(false)
  expect(
    workflowParams['workflow/admission/read'].safeParse(base).success,
  ).toBe(false)
})
test('运行与节点精确关联，无工具 Job、凭空水位或私有输出', () => {
  const schema = workflowResults['workflow/read']
  const d = schema.parse(workflowFixtures['workflow/read'].response.result)
  const [node] = d.nodes
  for (const patch of [
    { throughSeq: 2 },
    { nodes: [node, node] },
    { nodes: [{ ...node, threadId: 'foreign' }] },
    { nodes: [{ ...node, kind: 'tool-task' }] },
    { nodes: [{ ...node, arguments: 42 }] },
    {
      nodes: [
        node,
        {
          ...node,
          nodeId: 'n',
          checkpoint: { jobSeq: 2, turnId: 'foreign', itemId: 'i', itemSeq: 5 },
        },
      ],
    },
    { cancelRequested: true, canCancel: true },
  ])
    expect(schema.safeParse({ ...d, ...patch }).success).toBe(false)
})
