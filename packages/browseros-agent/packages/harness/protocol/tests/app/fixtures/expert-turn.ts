import { EXPERT_TURN_AGENT } from '../../../src/app/expert-turn'
import approval from './approval.json'
import thread from './thread.json'
import turn from './turn.json'

const selected = {
  expertId: 'reports',
  expertRevision: '34df5d41-4b16-473a-9b94-57b75f3deca4',
}
const created = thread.create.response.result
const receipt = { ...turn.start.response.result, acceptedSeq: 3 }
const { threadId, turnId, acceptedSeq } = receipt
const original = {
  ...selected,
  threadId,
  clientRequestId: 'original-1',
  text: '原始任务',
}
const query = {
  ...selected,
  threadId,
  clientRequestId: original.clientRequestId,
  textDigest:
    'b5d6818ee88c89149f5fd50b87628b559567a9f028e1babc19fbc8120472fc5c',
}
export const target = { ...query, turnId, acceptedSeq }
function entry(method: string, params: unknown, result: unknown) {
  const envelope = { jsonrpc: '2.0', id: 'e1' }
  return {
    request: { ...envelope, method: `expert/turn/${method}`, params },
    response: { ...envelope, result },
  }
}
const watchId = '89abc185-856b-4d56-87ca-de360372f242'
const ref = { threadId, turnId, acceptedSeq }
export const expertTurnFixture = {
  Watch: entry('watch', ref, { watchId, target }),
  Unwatch: entry('unwatch', { ...ref, watchId }, { status: 'unsubscribed' }),
  Changed: {
    jsonrpc: '2.0',
    method: 'expert/turn/changed',
    params: { watchId, status: 'changed' },
  },
  Capability: entry('capability', selected, { ...selected, available: true }),
  ThreadCreate: entry('thread/create', selected, {
    ...created,
    thread: {
      ...created.thread,
      agentDefinitionId: EXPERT_TURN_AGENT,
      title: '单次专家文本任务',
    },
  }),
  Start: entry('start', original, receipt),
  Admission: entry('admission', query, { receipt }),
  Read: entry('read', target, {
    ...target,
    approvalText: original.text,
    status: 'waiting_approval',
    throughSeq: 19,
    pending: {
      ...approval.pending,
      toolName: 'call_expert_agent',
      reason: '将本次任务原文发送给外部专家',
      argumentsSummary: '发送一条文本，共 12 字节',
      resourceScopeSummary: `专家 ${selected.expertId}，版本 ${selected.expertRevision}`,
    },
    decision: null,
    reply: null,
  }),
  Approval: entry(
    'approval/respond',
    { ...target, ...approval.request.params },
    approval.response.result,
  ),
  Interrupt: entry('interrupt', target, {
    ...turn.interrupt.response.result,
    throughSeq: 21,
  }),
}
