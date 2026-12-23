import type { SkillMention } from '@browseros/shared/skill-mentions'
import { LexicalComposer } from '@lexical/react/LexicalComposer'
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import { ContentEditable } from '@lexical/react/LexicalContentEditable'
import { LexicalErrorBoundary } from '@lexical/react/LexicalErrorBoundary'
import { HistoryPlugin } from '@lexical/react/LexicalHistoryPlugin'
import { OnChangePlugin } from '@lexical/react/LexicalOnChangePlugin'
import { PlainTextPlugin } from '@lexical/react/LexicalPlainTextPlugin'
import { $createParagraphNode, $getRoot, CLEAR_HISTORY_COMMAND } from 'lexical'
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
  useRef,
  useState,
} from 'react'
import { useAttachmentViewer } from '@/components/chat/AttachmentViewer'
import type { Provider } from '@/components/chat/chatComponentTypes'
import {
  $readSkillPrompt,
  SkillMentionNode,
} from '@/components/chat/SkillMentionNode'
import {
  type AutomationMentionOption,
  useSkillMentionMenu,
} from '@/components/chat/use-skill-mention-menu'
import { Button } from '@/components/ui/button'
import { Popover, PopoverAnchor } from '@/components/ui/popover'
import type { AttachmentPreviewPosition } from '@/lib/attachment-preview'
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
  attachmentPreview?: AttachmentPreviewPosition
  skillMentions?: SkillMention[]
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
  automationTasks?: readonly AutomationMentionOption[]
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
  onStop,
  streaming,
  hasContent,
}: {
  disabled: boolean
  onClick: () => void
  onStop?: () => void
  streaming: boolean
  hasContent: boolean
}) {
  if (streaming && onStop) {
    return (
      <Button
        type="button"
        size="icon"
        variant="ghost"
        onClick={onStop}
        title="停止当前对话"
        aria-label="停止当前对话"
        className="size-7 shrink-0 rounded-xl bg-destructive/10 text-destructive transition-colors hover:bg-destructive/15 hover:text-destructive"
      >
        <Square className="size-3.5 fill-current" />
      </Button>
    )
  }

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

/** 首页和聊天页共用的底部控制栏，提供附件入口、键盘提示和右侧发送操作。 */
function CalmContextControls({
  onSelectFiles,
  attachDisabled,
  attachmentsEnabled,
  skillShortcutLabel,
  children,
}: {
  onSelectFiles: (files: File[], warnings?: string[]) => void
  attachDisabled: boolean
  attachmentsEnabled: boolean
  skillShortcutLabel?: string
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

  const keyClassName =
    'inline-flex h-4 min-w-4 items-center justify-center rounded border border-border bg-accent/30 px-1 font-mono text-[10px] text-muted-foreground'

  return (
    <div className="mx-3 flex items-center gap-1 border-border/60 border-t border-dashed py-2">
      <button
        type="button"
        disabled={attachDisabled || !attachmentsEnabled}
        title="上传文件，支持各类文档和图片；最多 10 个，单个文件不超过 10MB"
        onClick={() => directoryInputRef.current?.click()}
        className="inline-flex h-6 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-[11.5px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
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
      <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-x-1.5 gap-y-1 text-[11px] text-muted-foreground/70">
        <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
          <kbd className={keyClassName}>↵</kbd>
          运行
        </span>
        <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
          <span aria-hidden="true" className="text-muted-foreground/40">
            ·
          </span>
          <kbd className={keyClassName}>⇧</kbd>
          <kbd className={keyClassName}>↵</kbd>
          换行
        </span>
        {skillShortcutLabel && (
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <span aria-hidden="true" className="text-muted-foreground/40">
              ·
            </span>
            <kbd className={keyClassName}>/</kbd>
            {skillShortcutLabel}
          </span>
        )}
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
export const ConversationInput: FC<ConversationInputProps> = (props) => (
  <LexicalComposer
    initialConfig={{
      namespace: 'conversation-input',
      nodes: [SkillMentionNode],
      editable: !props.disabled,
      onError: (error) => {
        throw error
      },
    }}
  >
    <ConversationComposer {...props} />
  </LexicalComposer>
)

function ConversationComposer({
  onSend,
  selectedProvider,
  streaming,
  disabled,
  placeholder,
  attachmentsEnabled = true,
  automationTasks,
  variant = 'conversation',
  onStop,
  allowSendWhileStreaming = Boolean(onStop),
}: ConversationInputProps) {
  const [editor] = useLexicalComposerContext()
  const attachmentViewer = useAttachmentViewer()
  const [draft, setDraft] = useState({
    query: '',
    mentions: [] as SkillMention[],
  })
  const skillsAvailable = selectedProvider?.kind !== 'acp'
  const menu = useSkillMentionMenu(
    draft.mentions.flatMap(({ automationSessionId, skillId }) =>
      automationSessionId ? [] : [skillId],
    ),
    skillsAvailable && !disabled,
    'top',
    automationTasks && {
      options: automationTasks,
      selectedIds: draft.mentions.flatMap(({ automationSessionId, skillId }) =>
        automationSessionId ? [skillId] : [],
      ),
    },
  )
  const inputPlaceholder =
    placeholder ?? `Message ${selectedProvider?.name ?? 'agent'}...`

  useEffect(() => {
    editor.setEditable(!disabled)
  }, [disabled, editor])
  const [attachments, setAttachments] = useState<StagedAttachment[]>([])
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(
    () => new Set(),
  )
  const [attachmentError, setAttachmentError] = useState<string | null>(null)
  // 附件暂存期间阻止提交，拖放状态则用于显示覆盖提示。
  const [isStaging, setIsStaging] = useState(false)
  const stagingRef = useRef(false)
  const [isDragOver, setIsDragOver] = useState(false)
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
        ...result.errors
          .filter((error) => error.code !== 'unsupported_files')
          .map((error) => error.message),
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
    attachmentViewer?.removeDraftFiles([id])
    setAttachments((prev) => prev.filter((a) => a.id !== id))
    setAttachmentError(null)
  }

  const removeAttachmentFolder = (folder: string) => {
    attachmentViewer?.removeDraftFiles(
      attachments
        .filter((attachment) => getAttachmentFolder(attachment) === folder)
        .map(({ id }) => id),
    )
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

  useEffect(() => {
    if (attachmentsEnabled) return
    // 切换到不支持附件的目标后，清理旧附件以免误发给新目标。
    setAttachments([])
    setAttachmentError(null)
  }, [attachmentsEnabled])

  const hasContent = draft.query.trim().length > 0 || attachments.length > 0
  // 停止生成和消息排队分别控制，未启用排队时阻止生成期间再次发送。
  const queueAware = allowSendWhileStreaming

  const handleSend = () => {
    const { query, mentions } = editor.getEditorState().read($readSkillPrompt)
    const text = query.trim()
    if (disabled || isStaging) return
    if (streaming && !queueAware) return
    if (!text && attachments.length === 0) return
    // 提交后立即清空草稿，不等待父组件的异步发送完成。
    const leadingWhitespace = query.length - query.trimStart().length
    const skillMentions = skillsAvailable
      ? mentions.map((mention) => ({
          ...mention,
          start: mention.start - leadingWhitespace,
        }))
      : []
    const attachmentPreview =
      attachmentViewer?.getDraftPreviewPosition(attachments)
    onSend({
      text,
      attachments,
      selectedTabs: [],
      skillMentions,
      ...(attachmentPreview ? { attachmentPreview } : {}),
    })
    editor.update(() => $getRoot().clear().append($createParagraphNode()), {
      discrete: true,
    })
    editor.dispatchCommand(CLEAR_HISTORY_COMMAND, undefined)
    menu.close()
    setAttachments([])
    setAttachmentError(null)
  }

  const handlePaste = (event: React.ClipboardEvent<HTMLDivElement>) => {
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
            onPreview={(attachment) =>
              attachmentViewer?.open(
                attachments,
                attachments.indexOf(attachment),
              )
            }
            onRemove={removeAttachment}
            onRemoveFolder={removeAttachmentFolder}
            collapsedFolders={collapsedFolders}
            onToggleFolder={toggleAttachmentFolder}
            error={attachmentError}
          />
        ) : null}
        <Popover
          open={menu.open}
          onOpenChange={(open) => !open && menu.close()}
        >
          <PopoverAnchor asChild>
            <div className="relative px-4 py-3">
              <PlainTextPlugin
                contentEditable={
                  <ContentEditable
                    id={variant === 'home' ? 'ft-chat-input' : undefined}
                    aria-label="消息"
                    aria-disabled={disabled || undefined}
                    aria-multiline="true"
                    {...menu.editorAria}
                    data-private
                    data-sentry-mask
                    aria-placeholder={inputPlaceholder}
                    placeholder={
                      <span
                        className={cn(
                          'pointer-events-none absolute top-5 right-4 left-4 text-slate-400',
                          variant === 'home'
                            ? 'text-xs sm:text-sm'
                            : 'text-[15px]',
                        )}
                      >
                        {inputPlaceholder}
                      </span>
                    }
                    onKeyDownCapture={(event) => {
                      menu.onKeyDownCapture(event)
                      if (
                        event.key === 'Enter' &&
                        !event.defaultPrevented &&
                        !event.shiftKey &&
                        !event.nativeEvent.isComposing &&
                        !editor.isComposing()
                      ) {
                        event.preventDefault()
                        event.stopPropagation()
                        if (!menu.open) handleSend()
                      }
                    }}
                    onPointerDown={menu.close}
                    onInput={menu.close}
                    onPaste={handlePaste}
                    className={cn(
                      'ph-no-capture min-h-10 overflow-y-auto whitespace-pre-wrap break-words py-2 font-sans outline-none',
                      variant === 'home'
                        ? 'max-h-[100px] text-slate-800 text-xs sm:text-sm'
                        : 'max-h-44 text-[15px] leading-6',
                    )}
                  />
                }
                ErrorBoundary={LexicalErrorBoundary}
              />
              <HistoryPlugin />
              <OnChangePlugin
                ignoreSelectionChange
                onChange={(state) => setDraft(state.read($readSkillPrompt))}
              />
            </div>
          </PopoverAnchor>
          {menu.content}
        </Popover>
        {/* 控制栏与文本输入行并列排列，共用 Shell 外框，因此显示在输入框整体的底部。 */}
        <CalmContextControls
          onSelectFiles={stageFiles}
          attachDisabled={
            attachments.length >= MAX_ATTACHMENTS_PER_MESSAGE ||
            isStaging ||
            !!disabled
          }
          attachmentsEnabled={attachmentsEnabled}
          skillShortcutLabel={
            skillsAvailable
              ? automationTasks
                ? '插入技能或自动化任务'
                : '插入技能'
              : undefined
          }
        >
          <InputActionButton
            disabled={
              !hasContent ||
              isStaging ||
              !!disabled ||
              (streaming && !queueAware)
            }
            onClick={handleSend}
            onStop={onStop}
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
  onPreview,
  onRemove,
  onRemoveFolder,
  collapsedFolders,
  onToggleFolder,
  error,
}: {
  attachments: StagedAttachment[]
  onPreview: (attachment: StagedAttachment) => void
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
        <div className="flex flex-wrap items-start gap-2">
          {groups.map((group) =>
            group.folder ? (
              <FolderAttachmentGroup
                key={group.folder}
                folder={group.folder}
                attachments={group.attachments}
                onPreview={onPreview}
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
                  onPreview={() => onPreview(attachment)}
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
  onPreview,
  collapsed,
  onToggle,
  onRemoveFolder,
  onRemove,
}: {
  folder: string
  attachments: StagedAttachment[]
  onPreview: (attachment: StagedAttachment) => void
  collapsed: boolean
  onToggle: () => void
  onRemoveFolder: () => void
  onRemove: (id: string) => void
}) {
  return (
    <div className="flex w-max min-w-0 max-w-full flex-col">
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
              onPreview={() => onPreview(attachment)}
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
  onPreview,
  onRemove,
}: {
  attachment: StagedAttachment
  onPreview: () => void
  onRemove: () => void
}) {
  const name = attachment.name.replace(/^[^/]+\//u, '')
  return (
    <span className="inline-flex max-w-full items-center gap-1 rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] text-slate-600">
      <button
        type="button"
        className="inline-flex min-w-0 cursor-pointer items-center gap-1 rounded-sm hover:text-teal-700 focus-visible:outline-ring"
        aria-label={`预览 ${attachment.name}`}
        title={attachment.name}
        onClick={onPreview}
      >
        <FileText
          aria-hidden="true"
          className="size-2.5 shrink-0 text-slate-400"
        />
        <span className="max-w-[170px] truncate">{name}</span>
      </button>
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
  onPreview,
  onRemove,
}: {
  attachment: StagedAttachment
  onPreview: () => void
  onRemove: () => void
}) {
  if (attachment.kind === 'image' && attachment.dataUrl) {
    return (
      <div className="group relative size-16 overflow-hidden rounded-md border border-border/60">
        <button
          type="button"
          className="block size-full cursor-pointer focus-visible:outline-ring focus-visible:outline-offset-[-2px]"
          aria-label={`预览 ${attachment.name}`}
          title={attachment.name}
          onClick={onPreview}
        >
          <img
            src={attachment.dataUrl}
            alt=""
            className="size-full object-cover"
          />
        </button>
        <button
          type="button"
          onClick={onRemove}
          className="absolute top-1 right-1 inline-flex size-5 items-center justify-center rounded-full bg-background/80 text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
          aria-label={`移除 ${attachment.name}`}
        >
          <X className="size-3" />
        </button>
      </div>
    )
  }
  return (
    <div className="group flex max-w-[220px] items-center gap-2 rounded-md border border-border/60 bg-background/60 px-2 py-1.5">
      <button
        type="button"
        className="inline-flex min-w-0 cursor-pointer items-center gap-2 rounded-sm hover:text-teal-700 focus-visible:outline-ring"
        aria-label={`预览 ${attachment.name}`}
        title={attachment.name}
        onClick={onPreview}
      >
        <FileText
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground"
        />
        <span className="truncate text-xs">{attachment.name}</span>
      </button>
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
