import type { FileUIPart } from 'ai'
import { Loader2 } from 'lucide-react'
import { type FC, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'
import { toast } from 'sonner'
import { AttachmentViewerLayout } from '@/components/chat/AttachmentViewer'
import type { AttachmentPreviewPosition } from '@/lib/attachment-preview'
import {
  createAITabAction,
  createBrowserOSAction,
} from '@/lib/chat-actions/types'
import {
  NEWTAB_AI_TRIGGERED_EVENT,
  NEWTAB_CHAT_MODE_CHANGED_EVENT,
  NEWTAB_CHAT_RESET_EVENT,
  NEWTAB_CHAT_STOPPED_EVENT,
  NEWTAB_TAB_REMOVED_EVENT,
  NEWTAB_TAB_TOGGLED_EVENT,
} from '@/lib/constants/analyticsEvents'
import { track } from '@/lib/metrics/track'
import { toAttachmentFilePart } from '@/modules/chat/attachment-file-parts'
import { consumePendingHomeMessage } from '@/modules/chat/pending-home-message'
import { useChatActions } from '@/modules/chat-actions/chat-actions.hooks'
import { useActiveConversation } from '@/modules/conversations/active-conversation-context'
import {
  ConversationInput,
  type ConversationInputSendInput,
} from '@/screens/agent-command/ConversationInput'
import { ChatEmptyState } from '@/screens/sidepanel/index/ChatEmptyState'
import { ChatError } from '@/screens/sidepanel/index/ChatError'
import { ChatFooter } from '@/screens/sidepanel/index/ChatFooter'
import { ChatMessages } from '@/screens/sidepanel/index/ChatMessages'
import { ConversationTitle } from './ConversationTitle'

/** 定义聊天组件
 * 负责接收首页传递的消息、发送聊天消息、管理会话状态、展示聊天内容以及处理用户的后续对话
*/
export const NewTabChat: FC = () => {
  // 获取 URL 查询参数
  const [searchParams, setSearchParams] = useSearchParams()
  // 防止初始消息重复发送
  const hasSentInitialRef = useRef(false)
  // 附件预览状态
  const [restoredPreview, setRestoredPreview] = useState<
    | (AttachmentPreviewPosition & {
        files: FileUIPart[]
        conversationId: string
      })
    | null
  >(null)
  // 获取活跃会话设置方法
  const { setId: setActiveConversationId } = useActiveConversation()
  
  // 聊天核心能力
  const {
    mode,
    setMode,
    messages,
    sendMessage,
    status,
    agentUrlError,
    chatError,
    canSend,
    getActionForMessage,
    liked,
    onClickLike,
    disliked,
    onClickDislike,
    isRestoringConversation,
    restoreError,
    retryRestoreConversation,
    conversationId,
    selectedProvider,
    resetConversation,
    input,
    setInput,
    attachedTabs,
    mounted,
    handleModeChange,
    handleStop,
    toggleTabSelection,
    removeTab,
    handleSubmit,
    retryLastTurn,
  } = useChatActions({
    // 事件配置
    events: {
      modeChanged: NEWTAB_CHAT_MODE_CHANGED_EVENT,
      stopClicked: NEWTAB_CHAT_STOPPED_EVENT,
      tabToggled: NEWTAB_TAB_TOGGLED_EVENT,
      tabRemoved: NEWTAB_TAB_REMOVED_EVENT,
      aiTriggered: NEWTAB_AI_TRIGGERED_EVENT,
    },
  })

  // 同步当前活跃会话
  useEffect(() => {
    setActiveConversationId(isRestoringConversation ? null : conversationId)
    return () => setActiveConversationId(null)
  }, [conversationId, isRestoringConversation, setActiveConversationId])

  // 接收并发送首页消息

  useEffect(() => {
    // 判断是否已经处理过初始消息
    if (hasSentInitialRef.current) return
    // 判断是否打开历史会话
    if (searchParams.has('conversationId')) return
    // 获取首页暂存消息
    const handoff = searchParams.get('handoff')
    const pending = consumePendingHomeMessage(handoff)
    // 判断交接是否失效
    if (handoff !== null && pending === null) {
      hasSentInitialRef.current = true
      setSearchParams({}, { replace: true })
      toast.error('首页消息交接已失效，请重新发送。')
      return
    }
    // 获取用户消息正文
    const query = pending?.text ?? searchParams.get('q') ?? ''
    // 构造消息内容
    const content = {
      text: query,
      files: pending?.files,
      skillMentions: pending?.skillMentions,
    }
    // 获取聊天模式和标签页
    const chatMode = searchParams.get('mode')
    const tabIdsParam = searchParams.get('tabs')
    // 判断是否存在有效消息
    if (!query && !pending?.files.length) return

    // 标记初始消息已处理
    hasSentInitialRef.current = true
    // 恢复附件预览
    if (
      pending?.attachmentPreview &&
      pending.files[pending.attachmentPreview.index]
    ) {
      setRestoredPreview({
        ...pending.attachmentPreview,
        files: pending.files,
        conversationId,
      })
    }
    // 设置聊天模式
    if (chatMode === 'chat' || chatMode === 'agent') {
      setMode(chatMode)
    }
    // 清空 URL 参数
    setSearchParams({}, { replace: true })

    // 获取 Action 相关参数
    const actionType = searchParams.get('actionType')
    const tabName = searchParams.get('tabName')
    const tabDescription = searchParams.get('tabDescription')

    // 解析浏览器标签页 ID
    if (tabIdsParam) {
      const tabIds = tabIdsParam.split(',').map(Number).filter(Boolean)
      // 查询浏览器标签页
      chrome.tabs.query({}).then((allTabs) => {
        const matchedTabs = allTabs.filter(
          (t) => t.id !== undefined && tabIds.includes(t.id),
        )
        // 构造 Action
        if (matchedTabs.length > 0) {
          const action =
            actionType === 'ai-tab' && tabName
              ? createAITabAction({
                  name: tabName,
                  description: tabDescription ?? '',
                  tabs: matchedTabs,
                })
              : createBrowserOSAction({
                  mode: (chatMode as 'chat' | 'agent') ?? 'agent',
                  message: query,
                  tabs: matchedTabs,
                })
          // 发送消息
          sendMessage({ ...content, action })
        } else {
          sendMessage(content)
        }
      })
    } else {
      sendMessage(content)
    }
  }, [])

  // 新建会话
  const handleNewConversation = () => {
    track(NEWTAB_CHAT_RESET_EVENT, { message_count: messages.length })
    resetConversation()
  }

  // 发送聊天消息
  const handleConversationSend = (draft: ConversationInputSendInput) => {
    if (!canSend || status === 'streaming' || status === 'submitted') return
    if (messages.length === 0) {
      track(NEWTAB_AI_TRIGGERED_EVENT, {
        mode,
        tabs_count: attachedTabs.length,
      })
    }
    const action = attachedTabs.length
      ? createBrowserOSAction({ mode, message: draft.text, tabs: attachedTabs })
      : undefined
    void sendMessage({
      text: draft.text,
      action,
      files: draft.attachments.map(toAttachmentFilePart),
      skillMentions: draft.skillMentions,
    })
  }

  return (
    <AttachmentViewerLayout
      key={conversationId}
      alwaysDock
      restoredPreview={
        restoredPreview?.conversationId === conversationId
          ? restoredPreview
          : undefined
      }
      className="absolute inset-0"
      contentClassName="overflow-hidden"
    >
      <ConversationTitle
        key={conversationId}
        conversationId={conversationId}
        messages={messages}
        ready={
          !isRestoringConversation &&
          status !== 'streaming' &&
          status !== 'submitted'
        }
      />
      {/* 聊天正文保留独立的阅读宽度。 */}
      <main className="styled-scrollbar [&_[data-streamdown='code-block']]:!max-w-full [&_[data-streamdown='code-block']]:!w-auto [&_[data-streamdown='table-wrapper']]:!max-w-full [&_[data-streamdown='table-wrapper']]:!w-auto mx-auto flex min-h-0 w-full max-w-5xl flex-1 flex-col space-y-4 overflow-y-auto overflow-x-hidden px-4 pt-4 sm:w-[calc(100%-4rem)] [&_[data-streamdown='code-block']]:overflow-x-auto [&_[data-streamdown='table-wrapper']]:overflow-x-auto">
        {isRestoringConversation ? (
          <div className="flex flex-1 items-center justify-center">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : messages.length === 0 && !restoreError ? (
          <ChatEmptyState mode={mode} mounted={mounted} />
        ) : (
          <ChatMessages
            assistantName="智慧小财神"
            assistantAvatar="/gensideai-favicon.ico"
            messages={messages}
            status={status}
            getActionForMessage={getActionForMessage}
            liked={liked}
            onClickLike={onClickLike}
            disliked={disliked}
            onClickDislike={onClickDislike}
            financeStyle={false}
          />
        )}
        {restoreError && (
          <div role="alert" className="rounded-lg border p-4 text-sm">
            <p>{restoreError}</p>
            <div className="mt-3 flex gap-4">
              <button
                type="button"
                onClick={retryRestoreConversation}
                className="underline underline-offset-2"
              >
                重试
              </button>
              <button
                type="button"
                onClick={handleNewConversation}
                className="underline underline-offset-2"
              >
                新建对话
              </button>
            </div>
          </div>
        )}
        {agentUrlError && (
          <ChatError
            error={agentUrlError}
            providerType={selectedProvider?.type}
          />
        )}
        {chatError && (
          <ChatError
            error={chatError}
            onRetry={() => {
              void retryLastTurn()
            }}
            providerType={selectedProvider?.type}
          />
        )}
      </main>

      {/* 输入框在原宽度基础上增加 32px，与首页同步，底部仍留 24px。 */}
      <div className="w-full shrink-0 px-4 pb-6">
        <ChatFooter
          className="mx-auto w-full max-w-[800px] border-t-0"
          composer={
            <ConversationInput
              key={conversationId}
              variant="home"
              selectedProvider={selectedProvider}
              onSend={handleConversationSend}
              onStop={handleStop}
              allowSendWhileStreaming={false}
              streaming={status === 'streaming' || status === 'submitted'}
              disabled={!canSend}
              attachmentsEnabled={!!selectedProvider}
              placeholder="向智慧小财神发送指令或问答"
            />
          }
          brandName="智慧小财神"
          mode={mode}
          onModeChange={handleModeChange}
          input={input}
          onInputChange={setInput}
          onSubmit={handleSubmit}
          status={status}
          onStop={handleStop}
          sendDisabled={!canSend}
          attachedTabs={attachedTabs}
          onToggleTab={toggleTabSelection}
          onRemoveTab={removeTab}
        />
      </div>
    </AttachmentViewerLayout>
  )
}
