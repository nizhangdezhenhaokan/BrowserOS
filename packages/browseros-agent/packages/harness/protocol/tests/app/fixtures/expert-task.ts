import approval from './approval.json'
import { target } from './expert-turn'

const original = { ...target, taskId: '9e6fbaef-b197-4edb-96db-85ad72e3dd35' }
const envelope = { jsonrpc: '2.0', id: 'q1' }
const refresh = { ...original, expectedVersion: 0 }
const cancel = { ...refresh, confirmed: true }
export const expertTaskFixture = {
  cancel: {
    request: { ...envelope, method: 'expert/task/cancel', params: cancel },
    response: { ...envelope, result: { ...cancel, version: 3 } },
  },
  cancelApproval: {
    request: {
      ...envelope,
      method: 'expert/task/cancel/approval/respond',
      params: {
        ...original,
        version: 3,
        approval: {
          ...approval.request.params,
          threadId: 'management',
          turnId: 'cancelling',
        },
      },
    },
    response: {
      ...envelope,
      result: {
        ...approval.response.result,
        threadId: 'management',
        turnId: 'cancelling',
      },
    },
  },
  read: {
    request: { ...envelope, method: 'expert/task/read', params: original },
    response: {
      ...envelope,
      result: {
        ...original,
        version: 3,
        phase: 'updated',
        observedVersion: 3,
        latest: {
          taskId: original.taskId,
          kind: 'task',
          state: 'working',
          text: '处理中',
          source: 'external-agent-data',
        },
      },
    },
  },
  refresh: {
    request: { ...envelope, method: 'expert/task/refresh', params: refresh },
    response: { ...envelope, result: { ...refresh, version: 3 } },
  },
}
