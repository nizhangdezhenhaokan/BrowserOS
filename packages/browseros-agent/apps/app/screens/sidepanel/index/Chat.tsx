import {
  SlotOutlet,
  type SlotRegistry,
} from '@browseros/harness-client-ui/slots'
import { NativeChatEntry } from '@browseros/harness-client-ui/thread-history'
import { Loader2 } from 'lucide-react'
import { AttachmentViewerLayout } from '@/components/chat/AttachmentViewer'
import { useEffect, useState } from 'react'
import { useOutletContext } from 'react-router'
import { createBrowserOSAction } from '@/lib/chat-actions/types'
import {
  SIDEPANEL_AI_TRIGGERED_EVENT,
  SIDEPANEL_STOP_CLICKED_EVENT,
  SIDEPANEL_TAB_REMOVED_EVENT,
  SIDEPANEL_TAB_TOGGLED_EVENT,
} from '@/lib/constants/analyticsEvents'
import { track } from '@/lib/metrics/track'
import { useChatSessionContext } from '@/modules/chat/chat-session-context'
import { buildChatErrorProps } from './Chat.helpers'
import { ChatError } from './ChatError'
import { ChatFooter } from './ChatFooter'
import { ChatMessages } from './ChatMessages'
import { FinanceChatWelcome } from './FinanceChatWelcome'
import { IncognitoNotice } from './IncognitoNotice'

/**
 * @public
 */
export const Chat = ({ slots }: { slots: SlotRegistry }) => {
  const {
    conversationId,
    mode,
    messages,
    sendMessage,
    status,
    stop,
    agentUrlError,
    chatError,
    canSend,
    selectedProvider,
    getActionForMessage,
    liked,
    onClickLike,
    disliked,
    onClickDislike,
    isRestoringConversation,
    isIncognito,
    retryLastTurn,
  } = useChatSessionContext()

  const { openNativeChat } = useOutletContext<{ openNativeChat: () => void }>()
  const [input, setInput] = useState('')
  const [attachedTabs, setAttachedTabs] = useState<chrome.tabs.Tab[]>([])

  useEffect(() => {
    ;(async () => {
      const currentTab = (
        await chrome.tabs.query({
          active: true,
          currentWindow: true,
        })
      ).filter((tab) => tab.url?.startsWith('http'))
      setAttachedTabs(currentTab)
    })()
  }, [])

  const handleStop = () => {
    track(SIDEPANEL_STOP_CLICKED_EVENT)
    stop()
  }

  const toggleTabSelection = (tab: chrome.tabs.Tab) => {
    setAttachedTabs((prev) => {
      const isSelected = prev.some((t) => t.id === tab.id)
      track(SIDEPANEL_TAB_TOGGLED_EVENT, {
        action: isSelected ? 'removed' : 'added',
      })
      if (isSelected) {
        return prev.filter((t) => t.id !== tab.id)
      }
      return [...prev, tab]
    })
  }

  const removeTab = (tabId?: number) => {
    track(SIDEPANEL_TAB_REMOVED_EVENT)
    setAttachedTabs((prev) => prev.filter((t) => t.id !== tabId))
  }

  const executeMessage = (customMessageText?: string) => {
    const messageText = customMessageText ? customMessageText : input.trim()
    if (!messageText) return

    if (attachedTabs.length) {
      const action = createBrowserOSAction({
        mode,
        message: messageText,
        tabs: attachedTabs,
      })
      sendMessage({ text: messageText, action })
    } else {
      sendMessage({ text: messageText })
    }
    setInput('')
    setAttachedTabs([])
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (messages.length === 0) {
      track(SIDEPANEL_AI_TRIGGERED_EVENT, {
        mode,
        tabs_count: attachedTabs.length,
      })
    }
    executeMessage()
  }

  const chatErrorProps = buildChatErrorProps({
    chatError,
    selectedProvider,
    retryLastTurn,
  })

  return (
    <AttachmentViewerLayout key={conversationId}>
      <main className="finance-sidebar-messages mt-4 flex h-full min-h-0 flex-1 flex-col space-y-4 overflow-hidden">
        {isRestoringConversation ? (
          <div className="flex flex-1 items-center justify-center">
            <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
          </div>
        ) : messages.length > 0 ? (
          <ChatMessages
            messages={messages}
            status={status}
            getActionForMessage={getActionForMessage}
            liked={liked}
            onClickLike={onClickLike}
            disliked={disliked}
            onClickDislike={onClickDislike}
          />
        ) : (
          <FinanceChatWelcome />
        )}
        {agentUrlError && (
          <ChatError
            error={agentUrlError}
            providerType={selectedProvider?.type}
          />
        )}
        {chatErrorProps && <ChatError {...chatErrorProps} />}
      </main>

      {isIncognito && <IncognitoNotice />}

      <ChatFooter
        className="finance-sidebar-footer"
        accessory={
          <div className="harness-footer-actions">
            {/* 婵縿鍊曢崣鍡涘矗閿濆懎娑ч柛鎺戞处瀹曟煡宕氶弶鍨枾闁汇垻鍠撳ú鎷屻亹閺囨ǚ鍋撻崒婵堢炕闁稿繈鍎埀顑跨劍閻栵絿绮垫ィ鍐︹偓澶愬Υ娓氣偓濡绢喗绂掔捄鐑樺闁哄唲鍛暭濞村吋淇洪惁?ID 濞戞挸绉冲锕傚箳閵夛絺鍋?*/}
            {!isIncognito &&
              typeof globalThis.chrome?.browserOS?.getHarnessConnection ===
                'function' && <NativeChatEntry open={openNativeChat} />}
            <SlotOutlet
              key={conversationId}
              registry={slots}
              name="sidebar.footer"
            />
          </div>
        }
        mode={mode}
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
    </AttachmentViewerLayout>
  )
}
