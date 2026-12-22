import approval from './approval.json'
import thread from './thread.json'
import turn from './turn.json'

const { threadId, clientRequestId, input } = turn.start.request.params
const { decision: _decision, ...approvalTarget } = approval.request.params
const root = {
  ...turn.read.request.params,
  acceptedSeq: turn.read.response.result.turn.acceptedSeq,
}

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
  admission: {
    request: {
      ...turn.start.request,
      method: 'browser/turn/admission',
      params: {
        threadId,
        clientRequestId,
        input,
        browserGrantFingerprint:
          '250815644cb4f985777b52de7ddece8bf609fccffee13b79572c52441c4aff17',
      },
    },
    response: {
      ...turn.start.response,
      result: { receipt: turn.start.response.result },
    },
  },
  interrupt: {
    request: {
      ...turn.interrupt.request,
      method: 'browser/turn/interrupt',
      params: {
        ...turn.interrupt.request.params,
        acceptedSeq: turn.start.response.result.acceptedSeq,
      },
    },
    response: turn.interrupt.response,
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
  delegationUnwatch: {
    request: {
      ...turn.read.request,
      method: 'browser/turn/delegation/unwatch',
      params: { ...root, watchId: '764da52d-f94d-45e4-a87c-93bd21dc1782' },
    },
    response: {
      ...turn.read.response,
      result: { status: 'unsubscribed' as const },
    },
  },
  delegationWatch: {
    request: {
      ...turn.read.request,
      method: 'browser/turn/delegation/watch',
      params: root,
    },
    response: {
      ...turn.read.response,
      result: { status: 'watching' as const },
    },
    changed: {
      jsonrpc: '2.0',
      method: 'browser/turn/delegation/changed',
      params: { status: 'ended' as const },
    },
  },
  delegation: {
    request: {
      ...turn.read.request,
      method: 'browser/turn/delegation/read',
      params: root,
    },
    response: {
      ...turn.read.response,
      result: {
        ...root,
        throughSeq: root.acceptedSeq + 10,
        delegation: {
          approval: 'approve_once',
          status: 'succeeded',
          child: {
            status: 'completed',
            throughSeq: 14,
            settled: true,
            axStatus: 'failed',
          },
        },
      },
    },
  },
  outline: {
    request: {
      ...turn.read.request,
      method: 'browser/turn/outline/read',
      params: root,
    },
    response: {
      ...turn.read.response,
      result: {
        outline: {
          ...root,
          throughSeq: root.acceptedSeq + 10,
          settledSeq: root.acceptedSeq + 8,
          childThroughSeq: 14,
          schemaVersion: 1,
          purpose: 'page_outline',
          text: '提纲候选 · 标记',
          truncated: false,
        },
      },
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
