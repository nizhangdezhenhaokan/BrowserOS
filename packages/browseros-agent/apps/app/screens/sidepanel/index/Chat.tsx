import { Loader2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { createBrowserOSAction } from '@/lib/chat-actions/types'
import {
  SIDEPANEL_AI_TRIGGERED_EVENT,
  SIDEPANEL_STOP_CLICKED_EVENT,
  SIDEPANEL_TAB_REMOVED_EVENT,
  SIDEPANEL_TAB_TOGGLED_EVENT,
} from '@/lib/constants/analyticsEvents'
import { track } from '@/lib/metrics/track'
import { useChatSessionContext } from '@/modules/chat/chat-session-context'
import { usePageContext } from '@/modules/page-context/PageContextProvider'
import { buildChatErrorProps } from './Chat.helpers'
import { ChatError } from './ChatError'
import { ChatFooter } from './ChatFooter'
import { ChatMessages } from './ChatMessages'
import { FinanceChatWelcome } from './FinanceChatWelcome'
import { IncognitoNotice } from './IncognitoNotice'

/**
 * @public
 */
export const Chat = () => {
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

  const [input, setInput] = useState('')
  const [attachedTabs, setAttachedTabs] = useState<chrome.tabs.Tab[]>([])
  const { snapshot, bind } = usePageContext()
  const initializedReferences = useRef(false)

  useEffect(() => {
    if (
      initializedReferences.current ||
      !snapshot?.pages.some((page) => page.windowId >= 0)
    )
      return
    initializedReferences.current = true
    setAttachedTabs(
      snapshot.pages
        .filter((page) => page.url.startsWith('http'))
        .map(
          (page) =>
            ({
              id: page.tabId,
              windowId: page.windowId,
              title: page.title,
              url: page.url,
            }) as chrome.tabs.Tab,
        ),
    )
  }, [snapshot])

  const handleStop = () => {
    track(SIDEPANEL_STOP_CLICKED_EVENT)
    stop()
  }

  const toggleTabSelection = (tab: chrome.tabs.Tab) => {
    initializedReferences.current = true
    const isSelected = attachedTabs.some((t) => t.id === tab.id)
    track(SIDEPANEL_TAB_TOGGLED_EVENT, {
      action: isSelected ? 'removed' : 'added',
    })
    const next = isSelected
      ? attachedTabs.filter((t) => t.id !== tab.id)
      : [...attachedTabs, tab]
    setAttachedTabs(next)
    bind(next.flatMap((item) => (item.id === undefined ? [] : [item.id])))
  }

  const removeTab = (tabId?: number) => {
    track(SIDEPANEL_TAB_REMOVED_EVENT)
    setAttachedTabs((prev) => prev.filter((t) => t.id !== tabId))
    bind((snapshot?.tabIds ?? []).filter((id) => id !== tabId))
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
    // Chat references are temporary; the common capture binding survives sending.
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
    <>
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
        conversationId={conversationId}
        className="finance-sidebar-footer"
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
    </>
  )
}
