import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { UIMessage } from 'ai'
import { useEffect, useRef, useState } from 'react'
import {
  generateServerConversationTitle,
  SERVER_CONVERSATIONS_QUERY_KEY,
  useRenameServerConversation,
  useServerConversations,
} from '@/modules/conversations/conversations.hooks'

interface ConversationTitleProps {
  conversationId: string
  messages: UIMessage[]
  ready: boolean
}

/** 页头与侧栏共用服务端标题；自动概括仅替换旧默认标题，手动编辑优先。 */
export function ConversationTitle({
  conversationId,
  messages,
  ready,
}: ConversationTitleProps) {
  const { data } = useServerConversations(ready)
  const summary = data?.find(
    (conversation) => conversation.id === conversationId,
  )
  const queryClient = useQueryClient()
  const rename = useRenameServerConversation()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const savingRef = useRef(false)
  const cancelledRef = useRef(false)
  const attemptedTurnRef = useRef<number | null>(null)
  const {
    mutate: generateTitle,
    isPending: isGenerating,
    isError: generationFailed,
    error: generationError,
  } = useMutation({
    mutationFn: generateServerConversationTitle,
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: [SERVER_CONVERSATIONS_QUERY_KEY],
      }),
  })
  const firstUserText = messages
    .filter((message) => message.role === 'user')
    .map((message) =>
      message.parts
        .filter((part) => part.type === 'text')
        .map((part) => part.text)
        .join(' ')
        .trim(),
    )
    .find(Boolean)
  const hasAnswer = messages.some(
    (message) =>
      message.role === 'assistant' &&
      message.parts.some((part) => part.type === 'text' && part.text.trim()),
  )
  const hasContent = !!firstUserText || hasAnswer
  const needsTitle =
    !summary?.title || summary.title === firstUserText?.slice(0, 200)
  const title = needsTitle
    ? isGenerating
      ? '正在概括对话主题…'
      : hasContent
        ? '未命名对话'
        : '新对话'
    : summary.title
  const displayedError =
    error ??
    (generationFailed && needsTitle && !editing
      ? (generationError?.message ?? '暂时无法生成标题，可双击手动命名。')
      : null)

  useEffect(() => {
    if (
      !ready ||
      !summary ||
      !hasContent ||
      !needsTitle ||
      isGenerating ||
      attemptedTurnRef.current === messages.length
    )
      return
    // 每轮最多尝试一次；失败或遇到并发保存时，下一轮完成后可重试。
    attemptedTurnRef.current = messages.length
    generateTitle(conversationId)
  }, [
    ready,
    summary,
    hasContent,
    needsTitle,
    isGenerating,
    messages.length,
    conversationId,
    generateTitle,
  ])

  useEffect(() => {
    if (!editing) return
    cancelledRef.current = false
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [editing])

  const save = async () => {
    if (cancelledRef.current || savingRef.current) return
    if (!draft.trim()) {
      setError('对话名称不能为空。')
      inputRef.current?.focus()
      return
    }
    savingRef.current = true
    setError(null)
    try {
      await rename.mutateAsync({ conversationId, title: draft.trim() })
      setEditing(false)
    } catch {
      setError('重命名失败，请重试。')
    } finally {
      savingRef.current = false
    }
  }

  const startEditing = () => {
    setDraft(summary?.title ?? '')
    setError(null)
    setEditing(true)
  }

  return (
    <header
      id="ft-chat-header"
      className="relative flex shrink-0 select-none flex-col items-center justify-center bg-transparent px-6 py-3"
    >
      {editing ? (
        <form
          onSubmit={(event) => {
            event.preventDefault()
            void save()
          }}
        >
          <input
            ref={inputRef}
            aria-label="编辑对话标题"
            aria-invalid={!!error}
            maxLength={200}
            value={draft}
            disabled={rename.isPending}
            onChange={(event) => {
              setDraft(event.target.value)
              setError(null)
            }}
            onBlur={() => void save()}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) {
                if (event.key === 'Enter') event.preventDefault()
                return
              }
              if (event.key === 'Escape' && !rename.isPending) {
                event.preventDefault()
                cancelledRef.current = true
                setEditing(false)
                setError(null)
              }
            }}
            className="w-64 max-w-full rounded-lg border border-slate-300 bg-white px-3 py-1 text-center font-semibold text-slate-800 text-sm shadow-xs outline-none focus:border-[#009d8f] focus:ring-1 focus:ring-[#009d8f] sm:w-80"
          />
        </form>
      ) : (
        <button
          type="button"
          disabled={!summary || !ready}
          onDoubleClick={startEditing}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === 'F2') {
              event.preventDefault()
              startEditing()
            }
          }}
          title="双击可编辑对话标题"
          className="max-w-full cursor-pointer truncate rounded-lg px-3 py-1 text-center font-semibold text-slate-700 text-sm tracking-wide transition-all hover:bg-slate-100 hover:text-slate-900"
        >
          {title}
        </button>
      )}
      {displayedError ? (
        <p role="alert" className="mt-1 text-destructive text-xs">
          {displayedError}
          {generationFailed && needsTitle && !editing ? (
            <button
              type="button"
              disabled={!ready || isGenerating}
              onClick={() => generateTitle(conversationId)}
              className="ml-2 cursor-pointer underline underline-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
            >
              重试
            </button>
          ) : null}
        </p>
      ) : null}
    </header>
  )
}
