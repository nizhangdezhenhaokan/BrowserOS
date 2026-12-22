import { CHAT_TURN_AGENT } from '../../../src/app/chat-turn'
import thread from './thread.json'
import turn from './turn.json'

const created = thread.create.response.result
const original = {
  threadId: created.thread.threadId,
  expectedThroughSeq: 1,
  clientRequestId: '86dbe8a9-2026-4ea1-813f-fd0ac9f66a91',
}
const receipt = {
  ...turn.start.response.result,
  threadId: original.threadId,
  acceptedSeq: 2,
}
function entry<P, R>(method: string, params: P, result: R) {
  const envelope = { jsonrpc: '2.0', id: 'chat' }
  return {
    request: { ...envelope, method: `chat/turn/${method}`, params },
    response: { ...envelope, result },
  }
}
export const chat = {
  create: entry(
    'thread/create',
    {},
    {
      ...created,
      thread: {
        ...created.thread,
        agentDefinitionId: CHAT_TURN_AGENT,
        title: '',
      },
    },
  ),
  start: entry('start', { ...original, text: '原始任务' }, receipt),
  admission: entry(
    'admission',
    {
      ...original,
      textDigest:
        'b5d6818ee88c89149f5fd50b87628b559567a9f028e1babc19fbc8120472fc5c',
    },
    { receipt },
  ),
}
