import {
  type ExpertTabBinding,
  ExpertTabsShell,
} from '@browseros/harness-client-ui/agent-list'
import {
  SlotOutlet,
  type SlotRegistry,
} from '@browseros/harness-client-ui/slots'
import { Activity, type FC, useLayoutEffect, useState } from 'react'
import { Outlet } from 'react-router'
import type { Provider } from '@/components/chat/chatComponentTypes'
import { ExpertTurnShell } from '@/components/layout/ExpertTurnShell'
import { sentry } from '@/lib/sentry/sentry'
import {
  ChatSessionProvider,
  useChatSessionContext,
} from '@/modules/chat/chat-session-context'
import { ChatHeader } from '@/screens/sidepanel/index/ChatHeader'
import { ConversationHistoryOverlay } from '@/screens/sidepanel/index/ConversationHistoryOverlay'
import { type AgentShortcutMap, AgentShortcuts } from './AgentShortcuts'
import { BrowserTurnShell } from './BrowserTurnShell'
import { WorkspaceTaskShell } from './WorkspaceTaskShell'

const offlineHeaderProvider: Provider = {
  id: 'browseros-offline',
  name: '智慧小财神',
  type: 'browseros',
  kind: 'llm',
}

type ChatLayoutProps = {
  slots: SlotRegistry
  expertTabs: readonly ExpertTabBinding[]
}
const onConflict = (error: unknown) => sentry.captureException(error)

const ChatLayoutContent: FC<ChatLayoutProps> = ({ slots, expertTabs }) => {
  const {
    conversationId,
    providers,
    selectedProvider,
    handleSelectProvider,
    resetConversation,
    messages,
  } = useChatSessionContext()
  const [isHistoryOpen, setIsHistoryOpen] = useState(false)
  const [preferChat, setPreferChat] = useState(false)
  function openNativeChat() {
    setPreferChat(true)
    setIsHistoryOpen(true)
  }

  const handleNewConversation = () => {
    setIsHistoryOpen(false)
    resetConversation()
  }

  return (
    <div className="finance-sidebar-root mx-auto flex h-screen w-screen flex-col overflow-hidden bg-background text-foreground">
      <ChatHeader
        sidebar={{ slots, conversationId }}
        selectedProvider={selectedProvider ?? offlineHeaderProvider}
        onSelectProvider={handleSelectProvider}
        providers={providers}
        onNewConversation={handleNewConversation}
        hasMessages={messages.length > 0}
        fixedBrandName="智慧小财神"
        onOpenHistory={() => {
          setPreferChat(false)
          setIsHistoryOpen((open) => !open)
        }}
        isHistoryOpen={isHistoryOpen}
      />
      {/* 历史弹层独占本页观察。暂停后台进度与快捷操作的订阅，保留未提交的输入。 */}
      <Activity mode={isHistoryOpen ? 'hidden' : 'visible'}>
        <BrowserTurnShell key={conversationId}>
          <WorkspaceTaskShell>
            <ExpertTurnShell
              registry={slots}
              onConflict={onConflict}
              progress={
                <SlotOutlet registry={slots} name="sidebar.task-progress" />
              }
            >
              <ExpertTabsShell
                value={{ registry: slots, bindings: expertTabs, onConflict }}
              >
                <SlotOutlet registry={slots} name="sidebar.agent-list" />
              </ExpertTabsShell>
            </ExpertTurnShell>
          </WorkspaceTaskShell>
        </BrowserTurnShell>
      </Activity>
      <div className="finance-sidebar-content relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <Activity mode={isHistoryOpen ? 'hidden' : 'visible'}>
          <Outlet context={{ openNativeChat }} />
        </Activity>
        <ConversationHistoryOverlay
          key={conversationId}
          open={isHistoryOpen}
          preferChat={preferChat}
          onOpenChange={setIsHistoryOpen}
        />
      </div>
    </div>
  )
}

export const ChatLayout: FC<ChatLayoutProps> = ({ slots, expertTabs }) => {
  const [shortcuts] = useState<AgentShortcutMap>(() => new Map())
  useLayoutEffect(
    () =>
      slots.declare(
        'sidebar.header',
        'sidebar.agent-list',
        'sidebar.expert-tabs',
        'sidebar.expert-result',
        'sidebar.task-progress',
        'sidebar.footer',
      ),
    [slots],
  )
  return (
    <ChatSessionProvider origin="sidepanel">
      <AgentShortcuts.Provider value={shortcuts}>
        <ChatLayoutContent slots={slots} expertTabs={expertTabs} />
      </AgentShortcuts.Provider>
    </ChatSessionProvider>
  )
}
