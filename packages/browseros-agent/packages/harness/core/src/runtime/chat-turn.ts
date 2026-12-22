import type { ChatTurnStartParams } from '@browseros/harness-protocol/app/chat-turn'
import type { ChatPresetSelection } from '@browseros/harness-protocol/app/preset'
import type { TurnStartParams } from '@browseros/harness-protocol/app/turn'

export type ChatTurnCommand = Readonly<
  Pick<ChatTurnStartParams, 'expectedThroughSeq' | 'selection'> & {
    isCurrent: (configuration: ChatPresetSelection) => boolean
  }
>

/** 只提交一项原始文本。斜杠、@、感叹号和路径都不触发解析或附加资源。 */
export function chatTurnRequest({
  threadId,
  clientRequestId,
  text,
}: ChatTurnStartParams): TurnStartParams {
  return { threadId, clientRequestId, input: [{ type: 'text', text }] }
}
