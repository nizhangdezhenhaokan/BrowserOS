import { Loader2, MessageSquare, Pencil, Search, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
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
  onNavigate,
  focusRequest = 0,
}: {
  onNavigate?: () => void
  focusRequest?: number
}) {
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
  const busy = rename.isPending || deletion.isPending
  const titleInputRef = useRef<HTMLInputElement>(null)
  const savingTitleRef = useRef(false)
  const cancelTitleRef = useRef(false)
  const searchRef = useRef<HTMLInputElement>(null)
  const handledFocusRequest = useRef(0)

  useEffect(() => {
    if (!renaming) return
    cancelTitleRef.current = false
    titleInputRef.current?.focus()
    titleInputRef.current?.select()
  }, [renaming])

  useEffect(() => {
    if (!focusRequest || focusRequest === handledFocusRequest.current) return
    searchRef.current?.focus()
    searchRef.current?.select()
    handledFocusRequest.current = focusRequest
  }, [focusRequest])
  useEffect(() => {
    const timer = setTimeout(() => setSearchQuery(search.trim()), 250)
    return () => clearTimeout(timer)
  }, [search])
  const searchPending = search.trim() !== searchQuery
  // 历史列表始终展开；定时同步其他窗口或侧边栏完成的对话。
  const { data, isPending, isError, refetch } = useServerConversations(
    true,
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
    if (!renaming || busy || savingTitleRef.current) return
    if (!titleDraft.trim()) {
      setActionError('对话名称不能为空。')
      titleInputRef.current?.focus()
      return
    }
    savingTitleRef.current = true
    setActionError(null)
    try {
      await rename.mutateAsync({
        conversationId: renaming.id,
        title: titleDraft.trim(),
      })
      setRenaming(null)
    } catch {
      setActionError('重命名失败，请重试。')
    } finally {
      savingTitleRef.current = false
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
    setNow(new Date())
    const interval = setInterval(() => setNow(new Date()), 60_000)
    return () => clearInterval(interval)
  }, [])

  return (
    <div className="mt-3 flex min-h-0 flex-1 flex-col">
      <hr className="-mx-2 shrink-0 border-border border-t" />
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="mt-2 flex min-h-0 flex-1 flex-col gap-2">
          <label className="mx-2 flex h-8 shrink-0 items-center gap-2 rounded-md border bg-background px-2 focus-within:border-[#009d8f] focus-within:ring-2 focus-within:ring-[#009d8f]/30">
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
            className="styled-scrollbar min-h-0 flex-1 space-y-1 overflow-y-auto px-2 py-1"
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
            <div className="space-y-5">
              {groups.map((group) => (
                <section key={group.label} aria-label={group.label}>
                  <h3 className="px-2 pt-3 pb-2 font-medium text-slate-400 text-xs">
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
                          className="group relative cursor-pointer rounded-xl border border-transparent p-2 transition-all hover:border-slate-200/80 hover:bg-slate-100/90"
                          style={
                            activeId === conversation.id
                              ? {
                                  backgroundColor: 'rgba(0, 158, 126, 0.08)',
                                  borderColor: 'rgba(0, 158, 126, 0.35)',
                                }
                              : undefined
                          }
                        >
                          {renaming?.id !== conversation.id && (
                            <Link
                              to={`/home/chat?conversationId=${encodeURIComponent(conversation.id)}`}
                              onClick={onNavigate}
                              aria-current={
                                activeId === conversation.id
                                  ? 'page'
                                  : undefined
                              }
                              title={title}
                              className="absolute inset-0 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                            >
                              <span className="sr-only">{title}</span>
                            </Link>
                          )}
                          <div className="pointer-events-none relative mb-1 flex min-w-0 items-center gap-1.5">
                            <MessageSquare
                              aria-hidden="true"
                              className="size-3.5 shrink-0 text-slate-500"
                            />
                            {renaming?.id === conversation.id ? (
                              <form
                                className="pointer-events-auto relative z-10 flex min-w-0 flex-1 items-center gap-1"
                                onSubmit={(event) => {
                                  event.preventDefault()
                                  void saveTitle()
                                }}
                              >
                                <input
                                  ref={titleInputRef}
                                  type="text"
                                  aria-label="编辑对话名称"
                                  aria-invalid={!!actionError}
                                  maxLength={200}
                                  value={titleDraft}
                                  disabled={busy}
                                  onBlur={() => {
                                    if (!cancelTitleRef.current)
                                      void saveTitle()
                                  }}
                                  onChange={(event) => {
                                    setTitleDraft(event.target.value)
                                    setActionError(null)
                                  }}
                                  onKeyDown={(event) => {
                                    if (event.nativeEvent.isComposing) {
                                      if (event.key === 'Enter')
                                        event.preventDefault()
                                      return
                                    }
                                    if (event.key === 'Escape' && !busy) {
                                      event.preventDefault()
                                      cancelTitleRef.current = true
                                      setRenaming(null)
                                      setActionError(null)
                                    }
                                  }}
                                  className="h-6 min-w-0 flex-1 rounded border border-[#009d8f]/50 bg-white px-1 text-slate-800 text-xs outline-none focus:border-[#009d8f] focus:ring-1 focus:ring-[#009d8f]/30 disabled:opacity-50"
                                />
                              </form>
                            ) : (
                              <span
                                className={cn(
                                  'min-w-0 flex-1 truncate text-xs',
                                  activeId === conversation.id
                                    ? 'font-semibold text-slate-900'
                                    : 'text-slate-800',
                                )}
                              >
                                {title}
                              </span>
                            )}
                          </div>
                          {renaming?.id === conversation.id && actionError && (
                            <p
                              role="alert"
                              className="relative mb-1 pl-5 text-destructive text-xs"
                            >
                              {actionError}
                            </p>
                          )}
                          <div className="pointer-events-none relative flex min-w-0 items-center justify-between pl-5 text-[10px] text-slate-400">
                            <time
                              dateTime={new Date(
                                conversation.lastMessagedAt,
                              ).toISOString()}
                              className="min-w-0 truncate pr-2"
                            >
                              {historyTimestamp(
                                conversation.lastMessagedAt,
                                now,
                              )}
                            </time>
                            <div className="pointer-events-auto relative z-10 flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100">
                              {renaming?.id !== conversation.id && (
                                <button
                                  type="button"
                                  className="cursor-pointer rounded p-1 text-slate-500 transition-colors hover:bg-slate-200/80 hover:text-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
                                  title="编辑名称"
                                  aria-label={`编辑名称：${title}`}
                                  disabled={busy}
                                  onClick={() => {
                                    setActionError(null)
                                    setTitleDraft(title.slice(0, 200))
                                    setRenaming(conversation)
                                  }}
                                >
                                  <Pencil
                                    aria-hidden="true"
                                    className="size-3"
                                  />
                                </button>
                              )}
                              <button
                                type="button"
                                className="cursor-pointer rounded p-1 text-slate-400 transition-colors hover:bg-red-50 hover:text-red-500 disabled:cursor-not-allowed disabled:opacity-50"
                                title="删除"
                                aria-label={`删除对话：${title}`}
                                disabled={busy}
                                onClick={() => {
                                  setActionError(null)
                                  setDeleting(conversation)
                                }}
                              >
                                <Trash2 aria-hidden="true" className="size-3" />
                              </button>
                            </div>
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                </section>
              ))}
            </div>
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
