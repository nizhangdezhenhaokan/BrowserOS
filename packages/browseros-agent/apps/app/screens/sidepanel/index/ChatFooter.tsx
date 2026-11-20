import { ChevronDown, Folder, Layers, PlugZap } from 'lucide-react'
import type { FC, FormEvent, ReactNode } from 'react'
import { useEffect, useRef, useState } from 'react'
import { TemporaryCredentialsPrompt } from '@/components/chat/TemporaryCredentialsPrompt'
import { AppSelector } from '@/components/elements/AppSelector'
import { WorkspaceSelector } from '@/components/elements/workspace-selector'
import { useMcpServers } from '@/lib/mcp/mcpServerStorage'
import {
  type SelectedTextData,
  selectedTextStorage,
} from '@/lib/selected-text/selectedTextStorage'
import { cn } from '@/lib/utils'
import type { ChatMode } from '@/modules/chat/chat-types'
import { useWorkspace } from '@/modules/workspace/workspace.hooks'
import { ChatAttachedTabs } from './ChatAttachedTabs'
import { ChatInput, type ChatInputHandle } from './ChatInput'
import { ChatModeToggle } from './ChatModeToggle'
import { ChatSelectedText } from './ChatSelectedText'

// Keep the context features available while hiding their toolbar entry points.
// Set this to true to restore Attach Tabs, workspace, and app controls.
const SHOW_CONTEXT_CONTROLS = false

export interface ChatFooterProps {
  /** 页面传入共用输入框时，保留页脚的上下文提示和凭据表单。 */
  composer?: ReactNode
  conversationId: string
  className?: string
  brandName?: string
  mode: ChatMode
  onModeChange?: (mode: ChatMode) => void
  input: string
  onInputChange: (value: string) => void
  onSubmit: (e: FormEvent) => void
  status: 'streaming' | 'submitted' | 'ready' | 'error'
  onStop: () => void
  sendDisabled?: boolean
  attachedTabs: chrome.tabs.Tab[]
  onToggleTab: (tab: chrome.tabs.Tab) => void
  onRemoveTab: (tabId?: number) => void
}

export const ChatFooter: FC<ChatFooterProps> = ({
  composer,
  conversationId,
  className,
  brandName,
  mode,
  onModeChange,
  input,
  onInputChange,
  onSubmit,
  status,
  onStop,
  sendDisabled,
  attachedTabs,
  onToggleTab,
  onRemoveTab,
}) => {
  const { selectedFolder } = useWorkspace()
  const { servers: mcpServers } = useMcpServers()
  const chatInputRef = useRef<ChatInputHandle>(null)
  const [selectionMap, setSelectionMap] = useState<
    Record<string, SelectedTextData>
  >({})
  const [activeTabId, setActiveTabId] = useState<number | undefined>()

  // Track active tab for tab-scoped selection display
  useEffect(() => {
    chrome.tabs
      .query({ active: true, currentWindow: true })
      .then((tabs) => setActiveTabId(tabs[0]?.id))
    const listener = (activeInfo: { tabId: number }) => {
      setActiveTabId(activeInfo.tabId)
    }
    chrome.tabs.onActivated.addListener(listener)
    return () => chrome.tabs.onActivated.removeListener(listener)
  }, [])

  // Watch selected text storage (per-tab map)
  useEffect(() => {
    selectedTextStorage.getValue().then(setSelectionMap)
    const unwatch = selectedTextStorage.watch(setSelectionMap)
    return () => unwatch()
  }, [])

  const visibleSelectedText = activeTabId
    ? (selectionMap[String(activeTabId)] ?? null)
    : null
  const [isTabMentionOpen, setIsTabMentionOpen] = useState(false)

  useEffect(() => {
    const focusInput = () => {
      const active = document.activeElement
      const isInteractiveElementFocused =
        active instanceof HTMLInputElement ||
        active instanceof HTMLTextAreaElement ||
        active instanceof HTMLSelectElement ||
        active instanceof HTMLButtonElement
      if (!isInteractiveElementFocused) {
        chatInputRef.current?.focus()
      }
    }

    if (document.hasFocus()) {
      focusInput()
    }

    window.addEventListener('focus', focusInput)
    return () => window.removeEventListener('focus', focusInput)
  }, [])

  const customServers = mcpServers

  return (
    <footer
      className={cn(
        'border-border/40 border-t bg-background/80 backdrop-blur-md',
        className,
      )}
    >
      <ChatAttachedTabs tabs={attachedTabs} onRemoveTab={onRemoveTab} />
      {visibleSelectedText && (
        <ChatSelectedText
          selectedText={visibleSelectedText}
          onDismiss={() => {
            if (!activeTabId) return
            const key = String(activeTabId)
            selectedTextStorage.getValue().then((map) => {
              const { [key]: _, ...rest } = map
              selectedTextStorage.setValue(rest)
            })
          }}
        />
      )}

      <div className={composer ? 'pt-3' : 'p-3'}>
        {!composer ? (
          <div className="flex items-center gap-2">
            {onModeChange ? (
              <>
                <ChatModeToggle mode={mode} onModeChange={onModeChange} />
                <div className="h-4 w-px bg-border/50" />
              </>
            ) : null}

            {SHOW_CONTEXT_CONTROLS ? (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => chatInputRef.current?.toggleTabMention()}
                  data-tab-mention-trigger
                  data-state={isTabMentionOpen ? 'open' : 'closed'}
                  aria-expanded={isTabMentionOpen}
                  aria-haspopup="dialog"
                  className="flex cursor-pointer items-center gap-1 rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground data-[state=open]:bg-accent"
                  title="Attach tabs (@)"
                >
                  <Layers className="h-4 w-4" />
                  {attachedTabs.length > 0 && (
                    <span className="font-medium text-[var(--accent-orange)] text-xs">
                      {attachedTabs.length}
                    </span>
                  )}
                  <ChevronDown className="h-3 w-3" />
                </button>

                <WorkspaceSelector side="top">
                  <button
                    type="button"
                    className={cn(
                      'flex cursor-pointer items-center gap-1 rounded-lg p-1.5 transition-colors hover:bg-muted/50 data-[state=open]:bg-accent',
                      selectedFolder
                        ? 'text-foreground'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                    title={
                      selectedFolder
                        ? selectedFolder.name
                        : 'Select workspace folder'
                    }
                  >
                    <div className="relative">
                      <Folder className="h-4 w-4" />
                      {selectedFolder && (
                        <div className="absolute -top-0.5 -right-0.5 h-1.5 w-1.5 rounded-full bg-[var(--accent-orange)]" />
                      )}
                    </div>
                    <ChevronDown className="h-3 w-3" />
                  </button>
                </WorkspaceSelector>

                <AppSelector side="top">
                  <button
                    type="button"
                    className="flex cursor-pointer items-center gap-1 rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground data-[state=open]:bg-accent"
                    title="Connect apps"
                  >
                    {customServers.length > 0 ? (
                      <>
                        <div className="flex items-center -space-x-1">
                          {customServers.slice(0, 3).map((s) => (
                            <div
                              key={s.id}
                              className="rounded-full ring-2 ring-background"
                            >
                              <PlugZap className="h-3.5 w-3.5" />
                            </div>
                          ))}
                        </div>
                        {customServers.length > 3 && (
                          <span className="font-medium text-xs">
                            +{customServers.length - 3}
                          </span>
                        )}
                      </>
                    ) : (
                      <PlugZap className="h-4 w-4" />
                    )}
                    <ChevronDown className="h-3 w-3" />
                  </button>
                </AppSelector>
              </div>
            ) : null}
          </div>
        ) : null}
        <div className={cn('@container', !composer && 'mt-2')}>
          <TemporaryCredentialsPrompt
            conversationId={conversationId}
            active={status === 'streaming' || status === 'submitted'}
          />
          {composer ?? (
            <ChatInput
              brandName={brandName}
              input={input}
              status={status}
              mode={mode}
              sendDisabled={sendDisabled}
              onInputChange={onInputChange}
              onSubmit={onSubmit}
              onStop={onStop}
              selectedTabs={attachedTabs}
              onToggleTab={onToggleTab}
              onTabMentionOpenChange={setIsTabMentionOpen}
              ref={chatInputRef}
            />
          )}
        </div>
      </div>
    </footer>
  )
}
