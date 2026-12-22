import {
  SlotOutlet,
  type SlotRegistry,
} from '@browseros/harness-client-ui/slots'
import {
  Bot,
  ChevronDown,
  Clock3,
  History,
  MessageCircle,
  Plus,
  SettingsIcon,
} from 'lucide-react'
import type { FC } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import SmartFinanceAuditInactive from '@/assets/finance-audit-inactive.png'
import SmartFinanceAvatar from '@/assets/smart-finance-avatar.png'
import { BRAND_MARKS } from '@/components/agents/agent-brand-marks'
import { ChatProviderSelector } from '@/components/chat/ChatProviderSelector'
import type { Provider } from '@/components/chat/chatComponentTypes'
import { ThemeToggle } from '@/components/elements/theme-toggle'
import { BrowserOSIcon, ProviderIcon } from '@/lib/llm-providers/providerIcons'
import type { ProviderType } from '@/lib/llm-providers/types'
import { cn } from '@/lib/utils'

export interface ChatHeaderProps {
  sidebar?: { slots: SlotRegistry; conversationId: string }
  selectedProvider: Provider
  providers: Provider[]
  onSelectProvider: (provider: Provider) => void
  onNewConversation: () => void
  hasMessages: boolean
  hideHistory?: boolean
  /** Replaces the provider picker with a non-interactive brand label. */
  fixedBrandName?: string
  brandIcon?: string
  /** Opens sidepanel history without navigating away from the chat. */
  onOpenHistory?: () => void
  isHistoryOpen?: boolean
  /** Lets the full-page chat opt into spacing without changing the sidepanel. */
  className?: string
  /** 仅侧边栏启用财务原型的头像、工具栏和样式。 */
  financeStyle?: boolean
}

function openToolsAndSkills() {
  window.open('/app.html#/settings/mcp', '_blank', 'noopener,noreferrer')
}

export const ChatHeader: FC<ChatHeaderProps> = ({
  sidebar,
  selectedProvider,
  providers,
  onSelectProvider,
  onNewConversation,
  hasMessages,
  hideHistory,
  fixedBrandName,
  brandIcon,
  onOpenHistory,
  isHistoryOpen,
  className,
  financeStyle = true,
}) => {
  const location = useLocation()
  const navigate = useNavigate()
  const isHistoryPage = location.pathname === '/history'

  const handleNewConversationFromHistory = () => {
    onNewConversation()
    navigate('/')
  }

  return (
    <>
      <header
        className={cn(
          financeStyle
            ? 'finance-sidebar-header flex items-center justify-between border-border/40 border-b bg-background/80 px-3 py-2.5 backdrop-blur-md'
            : 'flex items-center justify-between border-border/40 border-b bg-background/80 px-3 py-2.5 backdrop-blur-md',
          className,
        )}
      >
        <div className="flex items-center gap-2">
          {fixedBrandName ? (
            <div
              className={cn(
                financeStyle && 'finance-sidebar-brand',
                'inline-flex items-center text-foreground',
              )}
            >
              {(financeStyle || brandIcon) && (
                <img
                  src={brandIcon ?? SmartFinanceAvatar}
                  alt={fixedBrandName}
                  className={
                    financeStyle
                      ? 'finance-sidebar-brand-avatar'
                      : 'mr-2 h-7 w-7 object-contain'
                  }
                />
              )}
              <span className="font-semibold text-base">{fixedBrandName}</span>
            </div>
          ) : (
            <>
              <ChatProviderSelector
                providers={providers}
                selectedProvider={selectedProvider}
                onSelectProvider={onSelectProvider}
              >
                <button
                  type="button"
                  className="group relative inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-border px-2 py-1.5 text-foreground transition-colors hover:border-[var(--accent-orange)]/40 hover:bg-muted/50 data-[state=open]:border-[var(--accent-orange)]/50 data-[state=open]:bg-accent"
                  title="Change AI Provider"
                >
                  <HeaderProviderIcon provider={selectedProvider} />
                  <span className="font-semibold text-base">
                    {selectedProvider.name}
                  </span>
                  <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180" />
                </button>
              </ChatProviderSelector>
            </>
          )}
        </div>

        <div
          className={cn(
            financeStyle && 'finance-sidebar-header-actions',
            'flex items-center gap-1',
          )}
        >
          {fixedBrandName && financeStyle ? (
            <>
              <button
                type="button"
                className="finance-sidebar-icon-button is-active"
                title="智能对话"
              >
                <MessageCircle className="h-5 w-5" />
              </button>
              <button
                type="button"
                className="finance-sidebar-icon-button"
                title="智能审核"
              >
                <img
                  src={SmartFinanceAuditInactive}
                  alt="智能审核"
                  className="finance-sidebar-audit-icon"
                />
              </button>
              {sidebar && (
                <SlotOutlet
                  key={sidebar.conversationId}
                  registry={sidebar.slots}
                  name="sidebar.header"
                  ownerProps={{ openToolsAndSkills }}
                />
              )}
            </>
          ) : null}
          {!fixedBrandName && !isHistoryPage && hasMessages && (
            <button
              type="button"
              onClick={onNewConversation}
              className="cursor-pointer rounded-lg p-2 text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
              title="New conversation"
            >
              <Plus className="h-4 w-4" />
            </button>
          )}

          {!fixedBrandName &&
            !hideHistory &&
            (isHistoryPage ? (
              <button
                type="button"
                onClick={handleNewConversationFromHistory}
                className="cursor-pointer rounded-lg p-2 text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
                title="New conversation"
              >
                <Plus className="h-4 w-4" />
              </button>
            ) : (
              <Link
                to="/history"
                className="cursor-pointer rounded-lg p-2 text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
                title="历史对话记录"
              >
                <History className="h-4 w-4" />
              </Link>
            ))}

          {!fixedBrandName ? (
            <>
              <a
                href="/app.html#/settings"
                target="_blank"
                rel="noopener noreferrer"
                className="cursor-pointer rounded-lg p-2 text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
                title="Settings"
              >
                <SettingsIcon className="h-4 w-4" />
              </a>

              <ThemeToggle
                className="rounded-lg p-2 text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
                iconClassName="h-4 w-4"
              />
            </>
          ) : null}
        </div>
      </header>

      {fixedBrandName && financeStyle ? (
        <div className="finance-sidebar-toolbar flex items-center justify-between border-border/40 border-b bg-background/80 px-3 py-1.5 backdrop-blur-md">
          <button
            type="button"
            onClick={
              isHistoryPage
                ? handleNewConversationFromHistory
                : onNewConversation
            }
            className="cursor-pointer rounded-lg p-2 text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
            title="新建临时对话"
          >
            <Plus className="h-4 w-4" />
          </button>

          <button
            type="button"
            className="finance-sidebar-main-chat-button"
            title="主对话"
          >
            <img src={SmartFinanceAvatar} alt="主对话" />
          </button>

          {!hideHistory ? (
            <button
              type="button"
              onClick={onOpenHistory}
              aria-expanded={isHistoryOpen}
              className="cursor-pointer rounded-lg p-2 text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
              title="历史临时对话记录"
            >
              <Clock3 className="h-4 w-4" />
            </button>
          ) : null}
        </div>
      ) : null}
    </>
  )
}

function HeaderProviderIcon({ provider }: { provider: Provider }) {
  if (provider.kind === 'acp') {
    const Mark = BRAND_MARKS[provider.brandKey ?? '']
    return Mark ? (
      <Mark className="h-[18px] w-[18px]" />
    ) : (
      <Bot className="h-[18px] w-[18px]" />
    )
  }
  if (provider.type === 'browseros') return <BrowserOSIcon size={18} />
  return <ProviderIcon type={provider.type as ProviderType} size={18} />
}
