import { readExpertEvidence } from '@browseros/shared/finance-rag/evidence'
import type { UIMessage } from 'ai'
import type { FC } from 'react'
import SmartFinanceAvatar from '@/assets/smart-finance-avatar.png'
import {
  Conversation,
  ConversationContent,
  ConversationScrollButton,
} from '@/components/ai-elements/conversation'
import {
  Message,
  MessageContent,
  MessageResponse,
} from '@/components/ai-elements/message'
import {
  Reasoning,
  ReasoningContent,
  ReasoningTrigger,
} from '@/components/ai-elements/reasoning'
import { ExpertEvidenceCitations } from '@/components/chat/ExpertEvidenceCitations'
import type { ChatAction } from '@/lib/chat-actions/types'
import { ChatMessageActions } from './ChatMessageActions'
import { getMessageSegments } from './getMessageSegments'
import { ScheduleSuggestionCard } from './ScheduleSuggestionCard'
import { ToolBatch } from './ToolBatch'
import { UserActionMessage } from './UserActionMessage'

export interface ChatMessagesProps {
  messages: UIMessage[]
  status: 'streaming' | 'submitted' | 'ready' | 'error'
  getActionForMessage?: (message: UIMessage) => ChatAction | undefined
  liked: Record<string, boolean>
  onClickLike: (messageId: string) => void
  disliked: Record<string, boolean>
  onClickDislike: (messageId: string, comment?: string) => void
  /** 仅 Assistant 侧边栏使用财务原型头像。 */
  financeStyle?: boolean
  assistantName?: string
  assistantAvatar?: string
}

export const ChatMessages: FC<ChatMessagesProps> = ({
  messages,
  status,
  getActionForMessage,
  liked,
  disliked,
  onClickLike,
  onClickDislike,
  financeStyle = true,
  assistantName = '智慧小财神',
  assistantAvatar = SmartFinanceAvatar,
}) => {
  const isStreaming = status === 'streaming' || status === 'submitted'

  return (
    <>
      <Conversation className="ph-mask">
        <ConversationContent>
          {messages.map((message, messageIndex) => {
            const action = getActionForMessage?.(message)
            const isLastMessage = messageIndex === messages.length - 1
            const segments = getMessageSegments(
              message,
              isLastMessage,
              isStreaming,
            )
            const toolBatches = segments.filter((s) => s.type === 'tool-batch')
            const lastToolBatchKey = toolBatches[toolBatches.length - 1]?.key

            const messageText = segments
              ?.filter((each) => each.type === 'text')
              ?.map((each) => each.text)
              ?.join('\n\n')

            const likeAction = () => onClickLike(message.id)
            const dislikeAction = (comment?: string) =>
              onClickDislike(message.id, comment)

            return (
              <div key={message.id} className="flex flex-col gap-1">
                <Message
                  from={message.role}
                  className={
                    message.role === 'assistant'
                      ? 'max-w-full flex-row items-start gap-3'
                      : message.role === 'user'
                        ? 'flex-row items-start gap-3'
                        : undefined
                  }
                >
                  {message.role === 'assistant' && (
                    <img
                      src={assistantAvatar}
                      alt={assistantName}
                      className={
                        financeStyle
                          ? 'finance-sidebar-message-avatar'
                          : 'h-7 w-7 shrink-0 rounded-md object-contain'
                      }
                    />
                  )}
                  <MessageContent
                    className={
                      message.role === 'assistant'
                        ? 'min-w-0 flex-1'
                        : message.role === 'user'
                          ? 'min-w-0 max-w-lg text-[13px] leading-relaxed group-[.is-user]:rounded-2xl group-[.is-user]:py-2.5'
                          : 'min-w-0'
                    }
                    style={
                      message.role === 'user'
                        ? {
                            background:
                              'linear-gradient(135deg, #009D8F 0%, #00B4A0 100%)',
                            color: '#FFFFFF',
                            borderBottomRightRadius: '2px',
                            boxShadow: '0 3px 10px rgba(0, 157, 143, 0.25)',
                          }
                        : undefined
                    }
                  >
                    {action ? (
                      <UserActionMessage action={action} />
                    ) : (
                      segments.map((segment) => {
                        switch (segment.type) {
                          case 'text':
                            return (
                              <MessageResponse key={segment.key}>
                                {segment.text}
                              </MessageResponse>
                            )
                          case 'reasoning':
                            return (
                              <Reasoning
                                key={segment.key}
                                className="w-full"
                                isStreaming={segment.isStreaming}
                              >
                                <ReasoningTrigger />
                                <ReasoningContent>
                                  {segment.text}
                                </ReasoningContent>
                              </Reasoning>
                            )
                          case 'tool-batch':
                            return (
                              <ToolBatch
                                key={segment.key}
                                tools={segment.tools}
                                isLastBatch={segment.key === lastToolBatchKey}
                                isLastMessage={isLastMessage}
                                isStreaming={isStreaming}
                              />
                            )
                          case 'nudge':
                            return (
                              <ScheduleSuggestionCard
                                key={segment.key}
                                data={segment.data}
                                isLastMessage={isLastMessage}
                              />
                            )
                          default:
                            return null
                        }
                      })
                    )}
                    {message.role === 'assistant' &&
                      (!isLastMessage || status === 'ready') && (
                        <ExpertEvidenceCitations
                          slices={readExpertEvidence(message.metadata)}
                        />
                      )}
                  </MessageContent>
                  {message.role === 'user' && (
                    <span
                      aria-hidden="true"
                      className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#00877B] font-bold text-[11px] text-white shadow-2xs"
                    >
                      我
                    </span>
                  )}
                </Message>
                {message.role === 'assistant' &&
                (!isLastMessage || !isStreaming) ? (
                  <ChatMessageActions
                    messageId={message.id}
                    messageText={messageText}
                    liked={liked[message.id] ?? false}
                    disliked={disliked[message.id] ?? false}
                    onClickLike={likeAction}
                    onClickDislike={dislikeAction}
                    financeStyle={financeStyle}
                  />
                ) : null}
              </div>
            )
          })}
        </ConversationContent>
        <ConversationScrollButton />
      </Conversation>

      <div />
    </>
  )
}
