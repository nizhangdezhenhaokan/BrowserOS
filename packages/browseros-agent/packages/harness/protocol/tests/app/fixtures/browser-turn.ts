import approval from './approval.json'
import thread from './thread.json'
import turn from './turn.json'

const { threadId, clientRequestId, input } = turn.start.request.params
const { decision: _decision, ...approvalTarget } = approval.request.params

/** 签名 Browser 提交沿用原 Thread 与 Turn 回执。 */
export const browserTurnFixture = {
  create: {
    request: {
      jsonrpc: '2.0',
      id: thread.create.request.id,
      method: 'browser/turn/thread/create',
    },
    response: thread.create.response,
  },
  start: {
    request: {
      ...turn.start.request,
      method: 'browser/turn/start',
      params: {
        threadId,
        clientRequestId,
        input,
        grantId: '298f38ad-9146-4b9e-bb42-218e68e011e0',
      },
    },
    response: turn.start.response,
  },
  approval: {
    request: { ...turn.read.request, method: 'browser/turn/approval/read' },
    response: {
      ...turn.read.response,
      result: { snapshot: turn.read.response.result, pendingApproval: null },
    },
  },
  approvalReceipt: {
    request: {
      ...approval.request,
      method: 'browser/turn/approval/receipt/read',
      params: approvalTarget,
    },
    response: {
      ...approval.response,
      result: { receipt: approval.response.result },
    },
  },
  result: {
    request: { ...turn.read.request, method: 'browser/turn/result/read' },
    response: {
      ...turn.read.response,
      result: {
        summary: {
          ...turn.read.request.params,
          acceptedSeq: turn.read.response.result.turn.acceptedSeq,
          itemId: 'final-assistant-item',
          itemSeq: turn.read.response.result.turn.acceptedSeq + 1,
          throughSeq: turn.read.response.result.turn.acceptedSeq + 2,
          text: '原网页摘要',
        },
      },
    },
  },
}
