import type {
  WorkflowSequentialAgentSubmit,
  WorkflowSingleSubmit,
} from '@browseros/harness-protocol/domain/workflow'

export function workflowRequest(
  threadId: string,
  requestId = 'single-run',
): WorkflowSingleSubmit {
  return {
    threadId,
    requestId,
    definition: {
      workflowId: 'report',
      revision: 'r1',
      node: {
        nodeId: 'summarize',
        kind: 'agent',
        input: [{ type: 'text', text: '生成报告' }],
      },
    },
  }
}

export function sequentialWorkflowRequest(
  threadId: string,
): WorkflowSequentialAgentSubmit {
  const { requestId, definition } = workflowRequest(threadId, 'sequence')
  const { node, ...identity } = definition
  return {
    threadId,
    requestId,
    definition: {
      ...identity,
      nodes: [
        node,
        {
          nodeId: 'review',
          kind: 'agent',
          input: [{ type: 'text', text: '审阅前一节点的结果' }],
          inputFrom: { nodeId: node.nodeId, field: 'assistantText' },
        },
      ],
    },
  }
}
