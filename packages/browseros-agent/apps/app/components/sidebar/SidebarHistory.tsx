import {
  ChevronDown,
  History,
  Loader2,
  MoreHorizontal,
  Pencil,
  Search,
  Trash2,
} from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { useActiveConversation } from '@/modules/conversations/active-conversation-context'
import {
  type ServerConversationSummary,
  useDeleteServerConversation,
  useRenameServerConversation,
  useServerConversations,
} from '@/modules/conversations/conversations.hooks'
import {
  conversationTitle,
  HISTORY_PAGE_SIZE,
  historyList,
  historyTimestamp,
} from '@/modules/conversations/history-list'

/** Compact navigation into SQLite history. It never queries the legacy cloud archive. */
export function SidebarHistory({
  expanded,
  onExpand,
  onNavigate,
  focusRequest = 0,
}: {
  expanded: boolean
  onExpand?: () => void
  onNavigate?: () => void
  focusRequest?: number
}) {
  const [historyOpen, setHistoryOpen] = useState(true)
  const [search, setSearch] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [limit, setLimit] = useState(HISTORY_PAGE_SIZE)
  const [now, setNow] = useState(() => new Date())
  const { id: activeId, setId: setActiveId } = useActiveConversation()
  const navigate = useNavigate()
  const rename = useRenameServerConversation()
  const deletion = useDeleteServerConversation()
  const [renaming, setRenaming] = useState<ServerConversationSummary | null>(
    null,
  )
  const [deleting, setDeleting] = useState<ServerConversationSummary | null>(
    null,
  )
  const [titleDraft, setTitleDraft] = useState('')
  const [actionError, setActionError] = useState<string | null>(null)
  const [menuConversationId, setMenuConversationId] = useState<string | null>(
    null,
  )
  const busy = rename.isPending || deletion.isPending
  const contentId = useId()
  const visible = expanded && historyOpen
  const searchRef = useRef<HTMLInputElement>(null)
  const handledFocusRequest = useRef(0)

  useEffect(() => {
    if (!focusRequest || focusRequest === handledFocusRequest.current) return
    if (!historyOpen) {
      setHistoryOpen(true)
      return
    }
    if (!expanded) return
    searchRef.current?.focus()
    searchRef.current?.select()
    handledFocusRequest.current = focusRequest
  }, [expanded, historyOpen, focusRequest])
  useEffect(() => {
    const timer = setTimeout(() => setSearchQuery(search.trim()), 250)
    return () => clearTimeout(timer)
  }, [search])
  const searchPending = search.trim() !== searchQuery
  // Poll only while visible: another tab or the side panel can finish a turn
  // independently of this window's query cache.
  const { data, isPending, isError, refetch } = useServerConversations(
    visible,
    5_000,
    searchQuery,
  )
  // The server has already matched titles and full message text. Filtering by
  // the display title here would discard conversations matched only by content.
  const { groups, hasMore, total } = historyList(
    searchPending ? [] : (data ?? []),
    '',
    limit,
    now,
  )

  const saveTitle = async () => {
    if (!renaming || !titleDraft.trim() || busy) return
    setActionError(null)
    try {
      await rename.mutateAsync({
        conversationId: renaming.id,
        title: titleDraft.trim(),
      })
      setRenaming(null)
    } catch {
      setActionError('重命名失败，请重试。')
    }
  }

  const confirmDelete = async () => {
    if (!deleting || busy) return
    setActionError(null)
    try {
      await deletion.mutateAsync(deleting.id)
      if (deleting.id === activeId) {
        setActiveId(null)
        navigate('/home', { replace: true })
      }
      setDeleting(null)
    } catch {
      setActionError('删除失败，请重试。')
    }
  }

  useEffect(() => {
    if (!visible) return
    setNow(new Date())
    const interval = setInterval(() => setNow(new Date()), 60_000)
    return () => clearInterval(interval)
  }, [visible])

  const trigger = (
    <button
      type="button"
      aria-label="历史对话"
      aria-expanded={visible}
      aria-controls={contentId}
      onClick={() => {
        if (!expanded) {
          setHistoryOpen(true)
          onExpand?.()
          return
        }
        setHistoryOpen((value) => !value)
      }}
      className={cn(
        'flex h-9 w-full shrink-0 items-center gap-2 overflow-hidden whitespace-nowrap rounded-md px-3 font-medium text-muted-foreground text-sm transition-colors hover:bg-sidebar-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
      )}
    >
      <History className="size-4 shrink-0" />
      <span
        className={cn(
          'flex-1 text-left transition-opacity duration-200',
          !expanded && 'opacity-0',
        )}
      >
        历史对话
      </span>
      {expanded && (
        <ChevronDown
          className={cn(
            'size-3.5 shrink-0 transition-transform',
            !historyOpen && '-rotate-90',
          )}
        />
      )}
    </button>
  )

  return (
    <div className="mt-3 flex min-h-0 flex-1 flex-col">
      <Tooltip disableHoverableContent>
        <TooltipTrigger asChild>{trigger}</TooltipTrigger>
        {!expanded && <TooltipContent side="right">历史对话</TooltipContent>}
      </Tooltip>
      <div
        id={contentId}
        className={cn('min-h-0 flex-1 flex-col', visible ? 'flex' : 'hidden')}
      >
        <div className="mx-2 mt-2 flex min-h-0 flex-1 flex-col gap-2">
          <label className="flex h-8 shrink-0 items-center gap-2 rounded-md border bg-background px-2 focus-within:ring-2 focus-within:ring-ring">
            <Search className="size-3.5 shrink-0 text-muted-foreground" />
            <input
              ref={searchRef}
              type="search"
              aria-label="搜索对话"
              placeholder="搜索标题或对话内容"
              maxLength={500}
              value={search}
              onChange={(event) => {
                setSearch(event.target.value)
                setLimit(HISTORY_PAGE_SIZE)
              }}
              className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
            />
          </label>
          <section
            className="styled-scrollbar min-h-0 flex-1 space-y-2 overflow-y-auto"
            aria-label="最近对话"
          >
            {(isPending || searchPending) && !isError && (
              <p
                role="status"
                className="flex items-center gap-2 px-2 py-3 text-muted-foreground text-xs"
              >
                <Loader2 className="size-3.5 animate-spin" />
                {search.trim() ? '正在搜索对话……' : '正在加载对话……'}
              </p>
            )}
            {isError && (
              <div
                role="alert"
                className="px-2 py-2 text-muted-foreground text-xs"
              >
                <p>无法加载历史记录。</p>
                <button
                  type="button"
                  onClick={() => void refetch()}
                  className="mt-1 underline underline-offset-2"
                >
                  重试
                </button>
              </div>
            )}
            {!isPending && !searchPending && !isError && total === 0 && (
              <p
                role="status"
                className="px-2 py-3 text-muted-foreground text-xs"
              >
                {search.trim() ? '未找到相关对话。' : '你的对话将显示在这里。'}
              </p>
            )}
            {groups.map((group) => (
              <section key={group.label} aria-label={group.label}>
                <h3 className="px-2 pt-2 pb-1 font-medium text-muted-foreground text-xs">
                  {group.label}
                </h3>
                <ul className="space-y-1">
                  {group.conversations.map((conversation) => {
                    const title = conversationTitle(
                      conversation.lastUserMessage,
                      conversation.title,
                    )
                    return (
                      <li
                        key={conversation.id}
                        className="flex items-center rounded-md hover:bg-sidebar-accent"
                      >
                        <Link
                          to={`/home/chat?conversationId=${encodeURIComponent(conversation.id)}`}
                          onClick={onNavigate}
                          aria-current={
                            activeId === conversation.id ? 'page' : undefined
                          }
                          title={title}
                          className={cn(
                            'flex h-10 min-w-0 flex-1 flex-col justify-center rounded-md px-2 hover:bg-sidebar-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                            activeId === conversation.id && 'bg-sidebar-accent',
                          )}
                        >
                          <span className="truncate text-[13px] leading-[19px]">
                            {title}
                          </span>
                          <time
                            dateTime={new Date(
                              conversation.lastMessagedAt,
                            ).toISOString()}
                            className="text-muted-foreground text-xs leading-[18px]"
                          >
                            {historyTimestamp(conversation.lastMessagedAt, now)}
                          </time>
                        </Link>
                        <DropdownMenu
                          open={menuConversationId === conversation.id}
                          onOpenChange={(next) =>
                            setMenuConversationId(next ? conversation.id : null)
                          }
                        >
                          <DropdownMenuTrigger asChild>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="mr-1 size-6 shrink-0 text-muted-foreground"
                              aria-label={`对话操作：${title}`}
                              disabled={busy}
                            >
                              <MoreHorizontal className="size-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem
                              onSelect={() => {
                                setActionError(null)
                                setTitleDraft(title.slice(0, 200))
                                setRenaming(conversation)
                              }}
                            >
                              <Pencil className="size-4" />
                              重命名
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              variant="destructive"
                              onSelect={() => {
                                setActionError(null)
                                setDeleting(conversation)
                              }}
                            >
                              <Trash2 className="size-4" />
                              删除
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </li>
                    )
                  })}
                </ul>
              </section>
            ))}
            {hasMore && (
              <button
                type="button"
                onClick={() => setLimit((value) => value + HISTORY_PAGE_SIZE)}
                className="w-full rounded-md px-2 py-2 text-left text-muted-foreground text-xs hover:bg-sidebar-accent"
              >
                显示更早记录
              </button>
            )}
          </section>
        </div>
      </div>
      <Dialog
        open={!!renaming}
        onOpenChange={(next) => {
          if (!next && !busy) setRenaming(null)
        }}
      >
        <DialogContent>
          <form
            onSubmit={(event) => {
              event.preventDefault()
              void saveTitle()
            }}
            className="space-y-4"
          >
            <DialogHeader>
              <DialogTitle>重命名对话</DialogTitle>
              <DialogDescription>
                修改历史记录中的标题，聊天内容会保留。
              </DialogDescription>
            </DialogHeader>
            <label htmlFor={`${contentId}-title`} className="text-sm">
              对话名称
            </label>
            <Input
              id={`${contentId}-title`}
              value={titleDraft}
              onChange={(event) => setTitleDraft(event.target.value)}
              maxLength={200}
              disabled={busy}
              autoFocus
            />
            {actionError && (
              <p role="alert" className="text-destructive text-sm">
                {actionError}
              </p>
            )}
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => setRenaming(null)}
              >
                取消
              </Button>
              <Button type="submit" disabled={busy || !titleDraft.trim()}>
                {rename.isPending ? '保存中…' : '保存'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <AlertDialog
        open={!!deleting}
        onOpenChange={(next) => {
          if (!next && !busy) setDeleting(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除对话？</AlertDialogTitle>
            <AlertDialogDescription>
              确定删除“
              {deleting &&
                conversationTitle(deleting.lastUserMessage, deleting.title)}
              ”及其聊天记录吗？此操作无法撤销。
            </AlertDialogDescription>
          </AlertDialogHeader>
          {actionError && (
            <p role="alert" className="text-destructive text-sm">
              {actionError}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>取消</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={(event) => {
                event.preventDefault()
                void confirmDelete()
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {deletion.isPending ? '删除中…' : '删除'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
