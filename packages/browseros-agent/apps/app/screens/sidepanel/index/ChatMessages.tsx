import { readExpertEvidence } from '@browseros/shared/finance-rag/evidence'
import { RETIRED_SCHEDULE_TOOL_NAMES } from '@browseros/shared/schedules'
import {
  readMessageSkillMentions,
  type SkillMention,
} from '@browseros/shared/skill-mentions'
import { getToolName, isToolUIPart, type UIMessage } from 'ai'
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
import { MessageAttachmentButtons } from '@/components/chat/AttachmentViewer'
import { ExpertEvidenceCitations } from '@/components/chat/ExpertEvidenceCitations'
import { SkillMentionText } from '@/components/chat/SkillMentionChip'
import type { ChatAction } from '@/lib/chat-actions/types'
import { ChatMessageActions } from './ChatMessageActions'
import { getMessageSegments } from './getMessageSegments'
import { ToolBatch } from './ToolBatch'
import { UserActionMessage } from './UserActionMessage'

const messageContentClasses = {
  assistant: 'min-w-0 flex-1',
  system: 'min-w-0',
  user: 'min-w-0 max-w-full text-[13px] leading-relaxed group-[.is-user]:rounded-2xl group-[.is-user]:py-2.5',
}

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

function getVisibleMessage(
  message: UIMessage,
  isLastMessage: boolean,
  isStreaming: boolean,
) {
  const segments = getMessageSegments(message, isLastMessage, isStreaming)
  const evidence = readExpertEvidence(message.metadata)
  if (
    message.role === 'assistant' &&
    segments.length === 0 &&
    evidence.length === 0 &&
    message.parts.some(
      (part) =>
        isToolUIPart(part) &&
        RETIRED_SCHEDULE_TOOL_NAMES.has(getToolName(part)),
    )
  )
    return null

  const messageText = segments
    .filter((segment) => segment.type === 'text')
    .map((segment) => segment.text)
    .join('\n\n')
  const skillMentions =
    message.role === 'user'
      ? readMessageSkillMentions(messageText, message.metadata)
      : []
  const files =
    message.role === 'user'
      ? message.parts.filter((part) => part.type === 'file')
      : []
  return { segments, evidence, messageText, skillMentions, files }
}

function renderUserContent(
  action: ChatAction | undefined,
  text: string,
  mentions: SkillMention[],
) {
  if (action)
    return <UserActionMessage action={action} skillMentions={mentions} />
  if (mentions.length)
    return <SkillMentionText text={text} mentions={mentions} />
  return null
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
            const visible = getVisibleMessage(
              message,
              isLastMessage,
              isStreaming,
            )
            if (!visible) return null
            const { segments, evidence, messageText, skillMentions, files } =
              visible
            const isUser = message.role === 'user'
            const hasUserContent =
              action ||
              segments.some(
                (segment) => segment.type !== 'text' || segment.text.trim(),
              )

            const toolBatches = segments.filter((s) => s.type === 'tool-batch')
            const lastToolBatchKey = toolBatches[toolBatches.length - 1]?.key

            const likeAction = () => onClickLike(message.id)
            const dislikeAction = (comment?: string) =>
              onClickDislike(message.id, comment)

            const content = (
              <MessageContent
                data-user-message-bubble={isUser ? '' : undefined}
                className={messageContentClasses[message.role]}
                style={
                  isUser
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
                {renderUserContent(action, messageText, skillMentions) ??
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
                            <ReasoningContent>{segment.text}</ReasoningContent>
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
                      default:
                        return null
                    }
                  })}
                {message.role === 'assistant' &&
                  (!isLastMessage || status === 'ready') && (
                    <ExpertEvidenceCitations slices={evidence} />
                  )}
              </MessageContent>
            )

            return (
              <div key={message.id} className="flex flex-col gap-1">
                <Message
                  from={message.role}
                  className={
                    message.role === 'assistant'
                      ? 'max-w-full flex-row items-start gap-3'
                      : isUser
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
                  {isUser ? (
                    <>
                      <div className="flex min-w-0 max-w-lg flex-col items-end gap-2">
                        <MessageAttachmentButtons files={files} />
                        {hasUserContent && content}
                      </div>
                      <span
                        aria-hidden="true"
                        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#00877B] font-bold text-[11px] text-white shadow-2xs"
                      >
                        我
                      </span>
                    </>
                  ) : (
                    content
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
