import type { JobSubmit } from '@browseros/harness-protocol/domain/job'
import type { CoreBootstrapOptions } from '../../../boot/src/core-bootstrap'
import { scope } from './core-sqlite-harness'
import { sequentialWorkflowRequest } from './workflow-request'

export function jobOptions(
  host: string,
): NonNullable<CoreBootstrapOptions['jobs']> {
  return {
    pollIntervalMs: 10,
    async resolveScope({ caller, operation }) {
      const current = scope(host, operation === 'read' ? 'read' : 'write')
      return caller.principal.profileId === current.principal.profileId &&
        caller.principal.subjectId === current.principal.subjectId
        ? current
        : null
    },
  }
}

export function workflowJobRequest(
  threadId: string,
  jobRequestId = 'single-agent-workflow-job',
) {
  return {
    kind: 'workflow',
    threadId,
    jobRequestId,
    definition: {
      workflowId: 'workflow-job-single-agent',
      revision: 'r1',
      node: {
        kind: 'agent',
        nodeId: 'agent',
        input: [{ type: 'text', text: '从父 Job 驱动单 Agent Workflow' }],
      },
    },
  } satisfies JobSubmit
}

export function sequentialWorkflowJobRequest(
  threadId: string,
  jobRequestId = 'sequential-agent-workflow-job',
) {
  return {
    kind: 'workflow',
    threadId,
    jobRequestId,
    definition: sequentialWorkflowRequest(threadId).definition,
  } satisfies JobSubmit
}
