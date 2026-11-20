import {
  ArrowUp,
  FileText,
  Folder,
  Loader2,
  Paperclip,
  Square,
  X,
} from 'lucide-react'
import {
  type DragEvent,
  type FC,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import type { Provider } from '@/components/chat/chatComponentTypes'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import {
  MAX_ATTACHMENTS_PER_MESSAGE,
  type StagedAttachment,
  stageAttachments,
} from '@/lib/attachments'
import { cn } from '@/lib/utils'
import { extractAttachmentDocument } from '@/modules/attachments/attachment-picker.api'

/** 将草稿和附件交给父组件，由父组件决定实际发送路径。 */
export interface ConversationInputSendInput {
  text: string
  attachments: StagedAttachment[]
  selectedTabs: chrome.tabs.Tab[]
}

/** 首页和聊天页通过这些参数共用输入框，发送、停止和目标选择由父组件管理。 */
export interface ConversationInputProps {
  onSend: (input: ConversationInputSendInput) => void
  selectedProvider?: Provider | null
  streaming: boolean
  disabled?: boolean
  status?: string
  placeholder?: string
  attachmentsEnabled?: boolean
  variant?: 'home' | 'conversation'
  /** 父组件支持排队时，允许生成期间提交下一条消息。 */
  allowSendWhileStreaming?: boolean
  /**
   * 传入时，生成期间会显示停止按钮；点击后通过服务端接口取消当前轮次。
   * 首页输入框不传此回调，因此不会显示停止按钮。
   */
  onStop?: () => void
}

function InputActionButton({
  disabled,
  onClick,
  streaming,
  hasContent,
}: {
  disabled: boolean
  onClick: () => void
  streaming: boolean
  hasContent: boolean
}) {
  // 生成期间仅在输入为空时显示转圈；有待发内容时显示发送箭头，表示消息可以排队。
  const showSpinner = streaming && !hasContent
  return (
    <Button
      id="ft-send-btn"
      type="button"
      onClick={onClick}
      size="icon"
      disabled={disabled}
      title={streaming && hasContent ? '消息将排队发送' : '发送消息'}
      aria-label="发送消息"
      className="size-7 shrink-0 scale-100 cursor-pointer rounded-xl text-white shadow-xs transition-all duration-200"
      style={{
        background:
          'linear-gradient(135deg, rgb(0, 157, 143) 0%, rgb(0, 180, 160) 100%)',
        boxShadow: '0px 3px 10px rgba(0, 157, 143, 0.35)',
      }}
    >
      {showSpinner ? (
        <Loader2 className="size-4 animate-spin" />
      ) : (
        <ArrowUp className="size-4" />
      )}
    </Button>
  )
}

function StopButton({ onStop }: { onStop: () => void }) {
  return (
    <Button
      type="button"
      size="icon"
      variant="ghost"
      onClick={onStop}
      title="停止当前对话，已排队的消息将在下一轮开始。"
      aria-label="停止当前对话"
      className="h-8 w-8 flex-shrink-0 rounded-lg bg-destructive/10 text-destructive transition-colors hover:bg-destructive/15 hover:text-destructive"
    >
      <Square className="h-3.5 w-3.5 fill-current" />
    </Button>
  )
}

/** 首页和聊天页共用的底部控制栏，提供附件入口、键盘提示和右侧发送操作。 */
function CalmContextControls({
  onSelectFiles,
  attachDisabled,
  attachmentsEnabled,
  children,
}: {
  onSelectFiles: (files: File[], warnings?: string[]) => void
  attachDisabled: boolean
  attachmentsEnabled: boolean
  children: ReactNode
}) {
  const directoryInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const input = directoryInputRef.current
    if (!input) return
    // React 类型没有声明 webkitdirectory；通过 DOM 属性启用浏览器原生文件夹选择器。
    input.setAttribute('webkitdirectory', '')
    input.setAttribute('directory', '')
  }, [])

  const handleDirectoryChange = (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const files = Array.from(event.currentTarget.files ?? [])
    event.currentTarget.value = ''
    if (files.length > 0) onSelectFiles(files)
  }

  return (
    <div className="mx-3 flex items-center gap-1 border-border/60 border-t border-dashed py-2">
      <button
        type="button"
        disabled={attachDisabled || !attachmentsEnabled}
        title="上传文件，支持各类文档和图片；最多 10 个，单个文件不超过 10MB"
        onClick={() => directoryInputRef.current?.click()}
        className="inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-[11.5px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
      >
        <Paperclip className="size-3" />
        <span>选择本地文件</span>
      </button>
      <input
        ref={directoryInputRef}
        type="file"
        multiple
        hidden
        onChange={handleDirectoryChange}
        aria-label="选择本地文件"
      />
      <div className="ml-auto inline-flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground/70">
        <kbd className="inline-flex h-4 min-w-4 items-center justify-center rounded border border-border bg-accent/30 px-1 font-mono text-[10px] text-muted-foreground">
          ↵
        </kbd>
        <span>运行</span>
        <span className="text-muted-foreground/40">·</span>
        <kbd className="inline-flex h-4 min-w-4 items-center justify-center rounded border border-border bg-accent/30 px-1 font-mono text-[10px] text-muted-foreground">
          ⇧
        </kbd>
        <kbd className="inline-flex h-4 min-w-4 items-center justify-center rounded border border-border bg-accent/30 px-1 font-mono text-[10px] text-muted-foreground">
          ↵
        </kbd>
        <span>换行</span>
      </div>
      <div className="ml-2 flex shrink-0 items-center">{children}</div>
    </div>
  )
}

// 外框同时包住文本输入区和底部控制栏，让两部分共享圆角、边框和背景。
function HomeShell({ children }: { children: ReactNode }) {
  return (
    <div className="overflow-hidden rounded-[1.55rem] border border-border/60 bg-card/95 shadow-sm [--ring:#009d8f]">
      {children}
    </div>
  )
}

function ConversationShell({ children }: { children: ReactNode }) {
  return (
    <div className="overflow-hidden rounded-[1.35rem] border border-border/50 bg-background/95 shadow-[0_10px_30px_rgba(15,23,42,0.06)] backdrop-blur-md [--ring:#009d8f]">
      {children}
    </div>
  )
}

/** 管理当前草稿及附件交互；variant 用于区分首页和聊天页的外观及高度限制。 */
export const ConversationInput: FC<ConversationInputProps> = ({
  onSend,
  selectedProvider,
  streaming,
  disabled,
  placeholder,
  attachmentsEnabled = true,
  variant = 'conversation',
  onStop,
  allowSendWhileStreaming = Boolean(onStop),
}) => {
  // 文字和附件构成同一份待发草稿，提交后一起清空。
  const [input, setInput] = useState('')
  const [isExpandedDraft, setIsExpandedDraft] = useState(false)
  const [attachments, setAttachments] = useState<StagedAttachment[]>([])
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(
    () => new Set(),
  )
  const [attachmentError, setAttachmentError] = useState<string | null>(null)
  // 附件暂存期间阻止提交，拖放状态则用于显示覆盖提示。
  const [isStaging, setIsStaging] = useState(false)
  const stagingRef = useRef(false)
  const [isDragOver, setIsDragOver] = useState(false)
  // 保存原生元素引用，以便直接测量、调整文本框高度。
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const isConversation = variant === 'conversation'

  // 粘贴、拖放和文件选择共用暂存流程，保持附件校验和错误处理一致。
  const stageFiles = async (files: File[], warnings: string[] = []) => {
    // 防止目录读取期间又粘贴或拖入一批文件，使用同一份旧数量计算名额。
    if (files.length === 0 || stagingRef.current || disabled) return
    if (!attachmentsEnabled) {
      setAttachmentError('该智能体暂不支持附件。')
      return
    }
    stagingRef.current = true
    setIsStaging(true)
    setAttachmentError(null)
    try {
      const result = await stageAttachments(files, attachments.length, {
        extractDocument: extractAttachmentDocument,
      })
      if (result.staged.length > 0) {
        setAttachments((prev) => [...prev, ...result.staged])
      }
      const messages = [
        ...warnings,
        ...result.errors.map((error) => error.message),
      ]
      if (messages.length > 0) {
        setAttachmentError(messages.join(' \u2022 '))
      }
    } finally {
      stagingRef.current = false
      setIsStaging(false)
    }
  }

  const removeAttachment = (id: string) => {
    setAttachments((prev) => prev.filter((a) => a.id !== id))
    setAttachmentError(null)
  }

  const removeAttachmentFolder = (folder: string) => {
    setAttachments((prev) =>
      prev.filter((attachment) => getAttachmentFolder(attachment) !== folder),
    )
    setCollapsedFolders((prev) => {
      const next = new Set(prev)
      next.delete(folder)
      return next
    })
    setAttachmentError(null)
  }

  const toggleAttachmentFolder = (folder: string) => {
    setCollapsedFolders((prev) => {
      const next = new Set(prev)
      if (next.has(folder)) next.delete(folder)
      else next.add(folder)
      return next
    })
  }

  // 高度只随文字和输入模式变化；其他状态更新不应反复触发布局测量。
  // biome-ignore lint/correctness/useExhaustiveDependencies: input 变化后需要重新读取 DOM 的 scrollHeight
  useLayoutEffect(() => {
    const element = textareaRef.current
    if (!element) return

    // 在浏览器绘制前同步高度，避免草稿变化时输入框短暂跳动。
    const maxHeight = isConversation ? 176 : 100
    const collapsedHeight = isConversation ? 56 : 72
    const updateHeight = () => {
      // 先重置高度再测量，删除文字后输入框也能缩回；超过上限时改为内部滚动。
      element.style.height = '0px'
      const contentHeight = element.scrollHeight
      const nextHeight = Math.min(contentHeight, maxHeight)
      element.style.height = `${nextHeight}px`
      element.style.overflowY = contentHeight > maxHeight ? 'auto' : 'hidden'
      setIsExpandedDraft(nextHeight > collapsedHeight)
    }
    updateHeight()

    // 窗口宽度改变会影响文本换行；高度变化本身不应再次触发测量。
    let previousWidth = element.clientWidth
    const observer = new ResizeObserver(() => {
      const width = element.clientWidth
      if (width === previousWidth) return
      previousWidth = width
      updateHeight()
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [input, isConversation])

  useEffect(() => {
    if (attachmentsEnabled) return
    // 切换到不支持附件的目标后，清理旧附件以免误发给新目标。
    setAttachments([])
    setAttachmentError(null)
  }, [attachmentsEnabled])

  const hasContent = input.trim().length > 0 || attachments.length > 0
  // 停止生成和消息排队分别控制，未启用排队时阻止生成期间再次发送。
  const queueAware = allowSendWhileStreaming

  const handleSend = () => {
    const text = input.trim()
    if (disabled || isStaging) return
    if (streaming && !queueAware) return
    if (!text && attachments.length === 0) return
    // 提交后立即清空草稿，不等待父组件的异步发送完成。
    onSend({ text, attachments, selectedTabs: [] })
    setInput('')
    setAttachments([])
    setAttachmentError(null)
  }

  const handlePaste = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = event.clipboardData?.items
    if (!items) return
    const files: File[] = []
    for (const item of items) {
      if (item.kind === 'file') {
        const file = item.getAsFile()
        if (file) files.push(file)
      }
    }
    if (files.length > 0) {
      event.preventDefault()
      void stageFiles(files)
    }
  }

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setIsDragOver(false)
    const files = Array.from(event.dataTransfer?.files ?? [])
    if (files.length > 0) {
      void stageFiles(files)
    }
  }

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer?.types.includes('Files')) return
    event.preventDefault()
    setIsDragOver(true)
  }

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    // 指针仍在输入区域的子元素间移动时不清除状态，避免拖放提示闪烁。
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) {
      return
    }
    setIsDragOver(false)
  }

  const shell = variant === 'home' ? HomeShell : ConversationShell
  const Shell = shell

  return (
    <Shell>
      <section
        // 此区域支持拖放但不是点击控件；用带标签的 section 满足无障碍要求，避免误标为交互控件。
        aria-label="消息输入框"
        className={cn('relative', isDragOver && 'ring-2 ring-[#009d8f]/60')}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        {attachments.length > 0 || attachmentError ? (
          <AttachmentStrip
            attachments={attachments}
            onRemove={removeAttachment}
            onRemoveFolder={removeAttachmentFolder}
            collapsedFolders={collapsedFolders}
            onToggleFolder={toggleAttachmentFolder}
            error={attachmentError}
          />
        ) : null}
        <div
          className={cn(
            'flex gap-3',
            variant === 'home' ? 'px-4 py-3' : 'px-4 py-3',
            isExpandedDraft ? 'items-end' : 'items-center',
          )}
        >
          <div className="flex-1">
            <Textarea
              ref={textareaRef}
              id={variant === 'home' ? 'ft-chat-input' : undefined}
              autoComplete="off"
              data-private
              data-sentry-mask
              value={input}
              onChange={(event) => setInput(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (
                  event.key === 'Enter' &&
                  !event.shiftKey &&
                  !event.nativeEvent.isComposing
                ) {
                  event.preventDefault()
                  handleSend()
                }
              }}
              onPaste={handlePaste}
              rows={variant === 'home' ? 2 : 1}
              placeholder={
                placeholder ?? `Message ${selectedProvider?.name ?? 'agent'}...`
              }
              disabled={disabled}
              className={cn(
                'ph-no-capture resize-none border-none bg-transparent px-0 shadow-none focus-visible:ring-0 dark:bg-transparent',
                '[field-sizing:fixed]',
                variant === 'home'
                  ? 'min-h-[40px] w-full py-2 font-sans text-slate-800 text-xs leading-relaxed outline-none placeholder:text-slate-400 sm:text-sm'
                  : 'min-h-[40px] py-2 text-[15px] leading-6 placeholder:text-muted-foreground/80',
              )}
            />
          </div>
          {streaming && onStop ? <StopButton onStop={onStop} /> : null}
        </div>
        {/* 控制栏与文本输入行并列排列，共用 Shell 外框，因此显示在输入框整体的底部。 */}
        <CalmContextControls
          onSelectFiles={stageFiles}
          attachDisabled={
            attachments.length >= MAX_ATTACHMENTS_PER_MESSAGE ||
            isStaging ||
            !!disabled
          }
          attachmentsEnabled={attachmentsEnabled}
        >
          <InputActionButton
            disabled={
              !hasContent ||
              isStaging ||
              !!disabled ||
              (streaming && !queueAware)
            }
            onClick={handleSend}
            // 生成状态继续传给按钮；没有待发内容时显示转圈，有内容时显示发送箭头。
            streaming={streaming}
            hasContent={hasContent}
          />
        </CalmContextControls>
        {isDragOver ? (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-[inherit] bg-background/80 font-medium text-foreground text-sm backdrop-blur-sm">
            Drop files to attach
          </div>
        ) : null}
      </section>
    </Shell>
  )
}

function AttachmentStrip({
  attachments,
  onRemove,
  onRemoveFolder,
  collapsedFolders,
  onToggleFolder,
  error,
}: {
  attachments: StagedAttachment[]
  onRemove: (id: string) => void
  onRemoveFolder: (folder: string) => void
  collapsedFolders: Set<string>
  onToggleFolder: (folder: string) => void
  error: string | null
}) {
  const groups = groupAttachments(attachments)

  return (
    <div className="border-border/40 border-b px-4 pt-3 pb-2">
      {attachments.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {groups.map((group) =>
            group.folder ? (
              <FolderAttachmentGroup
                key={group.folder}
                folder={group.folder}
                attachments={group.attachments}
                collapsed={collapsedFolders.has(group.folder)}
                onToggle={() => onToggleFolder(group.folder as string)}
                onRemoveFolder={() => onRemoveFolder(group.folder as string)}
                onRemove={onRemove}
              />
            ) : (
              group.attachments.map((attachment) => (
                <AttachmentChip
                  key={attachment.id}
                  attachment={attachment}
                  onRemove={() => onRemove(attachment.id)}
                />
              ))
            ),
          )}
        </div>
      ) : null}
      {error ? (
        <div className="mt-2 text-destructive text-xs">{error}</div>
      ) : null}
    </div>
  )
}

function FolderAttachmentGroup({
  folder,
  attachments,
  collapsed,
  onToggle,
  onRemoveFolder,
  onRemove,
}: {
  folder: string
  attachments: StagedAttachment[]
  collapsed: boolean
  onToggle: () => void
  onRemoveFolder: () => void
  onRemove: (id: string) => void
}) {
  return (
    <div className="flex max-w-full basis-full flex-col">
      <div className="flex w-fit max-w-full items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] text-emerald-800 shadow-2xs">
        <Folder className="size-3 shrink-0 text-emerald-600" />
        <span className="max-w-[150px] truncate font-medium" title={folder}>
          {folder}
        </span>
        <span className="shrink-0 text-[9px] text-emerald-600">
          ({attachments.length} 个文件)
        </span>
        <button
          type="button"
          onClick={onToggle}
          className="shrink-0 cursor-pointer text-[10px] hover:text-emerald-900"
          aria-label={
            collapsed ? `展开文件夹 ${folder}` : `收起文件夹 ${folder}`
          }
        >
          {collapsed ? '展开' : '收起'}
        </button>
        <button
          type="button"
          onClick={onRemoveFolder}
          className="inline-flex size-4 shrink-0 items-center justify-center text-emerald-700 hover:text-red-500"
          aria-label={`移除文件夹 ${folder}`}
        >
          <X className="size-3" />
        </button>
      </div>
      {!collapsed ? (
        <div className="flex w-full flex-wrap gap-1 pt-1 pl-3">
          {attachments.map((attachment) => (
            <AttachmentFileChip
              key={attachment.id}
              attachment={attachment}
              onRemove={() => onRemove(attachment.id)}
            />
          ))}
        </div>
      ) : null}
    </div>
  )
}

function AttachmentFileChip({
  attachment,
  onRemove,
}: {
  attachment: StagedAttachment
  onRemove: () => void
}) {
  const name = attachment.name.replace(/^[^/]+\//u, '')
  return (
    <span className="inline-flex max-w-full items-center gap-1 rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] text-slate-600">
      <FileText className="size-2.5 shrink-0 text-slate-400" />
      <span className="max-w-[170px] truncate" title={attachment.name}>
        {name}
      </span>
      <button
        type="button"
        onClick={onRemove}
        className="inline-flex size-3.5 shrink-0 items-center justify-center text-slate-500 hover:text-red-500"
        aria-label={`移除 ${attachment.name}`}
      >
        <X className="size-2.5" />
      </button>
    </span>
  )
}

function getAttachmentFolder(attachment: StagedAttachment): string | null {
  const normalized = attachment.name.replaceAll('\\', '/')
  const separator = normalized.indexOf('/')
  return separator > 0 ? normalized.slice(0, separator) : null
}

function groupAttachments(attachments: StagedAttachment[]) {
  const groups: Array<{
    folder: string | null
    attachments: StagedAttachment[]
  }> = []
  const folderGroups = new Map<string, StagedAttachment[]>()

  for (const attachment of attachments) {
    const folder = getAttachmentFolder(attachment)
    if (!folder) {
      groups.push({ folder: null, attachments: [attachment] })
      continue
    }
    const existing = folderGroups.get(folder)
    if (existing) existing.push(attachment)
    else folderGroups.set(folder, [attachment])
  }

  for (const [folder, folderAttachments] of folderGroups) {
    groups.push({ folder, attachments: folderAttachments })
  }
  return groups
}

// 图片显示缩略图，其余附件显示文件名；两种样式都支持从当前草稿移除。
function AttachmentChip({
  attachment,
  onRemove,
}: {
  attachment: StagedAttachment
  onRemove: () => void
}) {
  if (attachment.kind === 'image' && attachment.dataUrl) {
    return (
      <div className="group relative size-16 overflow-hidden rounded-md border border-border/60">
        <img
          src={attachment.dataUrl}
          alt={attachment.name}
          title={attachment.name}
          className="size-full object-cover"
        />
        <button
          type="button"
          onClick={onRemove}
          className="absolute top-1 right-1 inline-flex size-5 items-center justify-center rounded-full bg-background/80 text-muted-foreground opacity-0 transition-opacity hover:text-foreground group-hover:opacity-100"
          aria-label={`移除 ${attachment.name}`}
        >
          <X className="size-3" />
        </button>
      </div>
    )
  }
  return (
    <div className="group flex max-w-[220px] items-center gap-2 rounded-md border border-border/60 bg-background/60 px-2 py-1.5">
      <FileText className="size-4 shrink-0 text-muted-foreground" />
      <span className="truncate text-xs" title={attachment.name}>
        {attachment.name}
      </span>
      <button
        type="button"
        onClick={onRemove}
        className="ml-1 inline-flex size-4 items-center justify-center text-muted-foreground hover:text-foreground"
        aria-label={`移除 ${attachment.name}`}
      >
        <X className="size-3" />
      </button>
    </div>
  )
}
