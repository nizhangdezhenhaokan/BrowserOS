import type { FileUIPart } from 'ai'
import { Copy, FileText, X } from 'lucide-react'
import {
  createContext,
  type ReactNode,
  type Ref,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import {
  type AttachmentPreviewPosition,
  type AttachmentPreviewSource,
  attachmentPreviewItems,
  attachmentPreviewName,
  readAttachmentPreview,
} from '@/lib/attachment-preview'
import type { StagedAttachment } from '@/lib/attachments'
import { cn } from '@/lib/utils'

interface PreviewSelection {
  files: readonly AttachmentPreviewSource[]
  index: number
  scrollTop?: number
}

const AttachmentViewerContext = createContext<{
  open: (files: readonly AttachmentPreviewSource[], index: number) => void
  removeDraftFiles: (ids: readonly string[]) => void
  getDraftPreviewPosition: (
    files: readonly StagedAttachment[],
  ) => AttachmentPreviewPosition | undefined
} | null>(null)

export function useAttachmentViewer() {
  return useContext(AttachmentViewerContext)
}

export function MessageAttachmentButtons({ files }: { files: FileUIPart[] }) {
  const viewer = useAttachmentViewer()
  if (!viewer || !files.length) return null
  return (
    <div className="flex min-w-0 max-w-full flex-wrap justify-end gap-1.5">
      {attachmentPreviewItems(files).map(({ name, key, index }) => (
        <button
          key={key}
          type="button"
          aria-label={`预览 ${name}`}
          title={name}
          className="inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-md border border-border bg-background px-2 py-1 text-left text-foreground text-xs transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
          onClick={() => viewer.open(files, index)}
        >
          <FileText aria-hidden="true" className="size-3.5 shrink-0" />
          <span className="truncate">{name}</span>
        </button>
      ))}
    </div>
  )
}

export function AttachmentViewerLayout({
  children,
  className,
  contentClassName,
  alwaysDock = false,
  restoredPreview,
}: {
  children: ReactNode
  className?: string
  contentClassName?: string
  alwaysDock?: boolean
  restoredPreview?: PreviewSelection
}) {
  const [selection, setSelection] = useState<PreviewSelection | null>(null)
  const [hasDockSpace, setHasDockSpace] = useState(false)
  const layout = useRef<HTMLDivElement>(null)
  const opener = useRef<HTMLElement | null>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const scrollArea = useRef<HTMLDivElement>(null)
  const open = selection !== null
  const dock = alwaysDock || hasDockSpace

  useEffect(() => {
    const element = layout.current
    if (!element || alwaysDock) return
    const update = () => setHasDockSpace(element.clientWidth >= 760)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => observer.disconnect()
  }, [alwaysDock])

  useEffect(() => {
    if (open && dock && opener.current?.isConnected) {
      closeButton.current?.focus({ preventScroll: true })
    }
  }, [dock, open])

  useLayoutEffect(() => {
    if (restoredPreview) setSelection(restoredPreview)
  }, [restoredPreview])

  const openFiles = useCallback(
    (files: readonly AttachmentPreviewSource[], index: number) => {
      const focused = document.activeElement
      opener.current = focused instanceof HTMLElement ? focused : null
      setSelection({ files, index })
    },
    [],
  )

  const removeDraftFiles = useCallback((ids: readonly string[]) => {
    setSelection((current) => {
      if (!current) return null
      const files = current.files.filter(
        (file) => !('payload' in file && ids.includes(file.id)),
      )
      if (files.length === current.files.length) return current
      if (!files.length) return null
      return {
        files,
        index: Math.max(0, files.indexOf(current.files[current.index])),
      }
    })
  }, [])

  const getDraftPreviewPosition = useCallback(
    (files: readonly StagedAttachment[]) => {
      if (!selection) return
      const file = selection.files[selection.index]
      if (!file || !('payload' in file)) return
      const index = files.findIndex(({ id }) => id === file.id)
      if (index >= 0)
        return { index, scrollTop: scrollArea.current?.scrollTop ?? 0 }
    },
    [selection],
  )

  const viewer = useMemo(
    () => ({ open: openFiles, removeDraftFiles, getDraftPreviewPosition }),
    [openFiles, removeDraftFiles, getDraftPreviewPosition],
  )

  const close = () => {
    const trigger = opener.current
    setSelection(null)
    requestAnimationFrame(() => {
      if (trigger?.isConnected) trigger.focus({ preventScroll: true })
    })
  }

  const body = selection && (
    <AttachmentViewer
      selection={selection}
      onSelect={(index) => setSelection({ files: selection.files, index })}
      onClose={close}
      closeButton={closeButton}
      scrollArea={scrollArea}
    />
  )

  return (
    <AttachmentViewerContext.Provider value={viewer}>
      <div
        ref={layout}
        className={cn('relative flex min-h-0 min-w-0 flex-1', className)}
      >
        <div
          className={cn(
            'relative flex min-h-0 min-w-0 flex-1 flex-col',
            contentClassName,
          )}
        >
          {children}
        </div>
        {dock ? (
          open && (
            <aside
              aria-label="文件查看器"
              className="flex min-w-0 basis-[40%] flex-col border-border border-l bg-background"
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.stopPropagation()
                  close()
                }
              }}
            >
              {body}
            </aside>
          )
        ) : (
          <Sheet
            open={open}
            onOpenChange={(visible) => {
              if (!visible) close()
            }}
          >
            <SheetContent
              showCloseButton={false}
              aria-describedby={undefined}
              className="w-[min(100%,480px)] min-w-0 gap-0 sm:max-w-none"
              onCloseAutoFocus={(event) => event.preventDefault()}
            >
              <SheetTitle className="sr-only">文件查看器</SheetTitle>
              {body}
            </SheetContent>
          </Sheet>
        )}
      </div>
    </AttachmentViewerContext.Provider>
  )
}

function AttachmentViewer({
  selection,
  onSelect,
  onClose,
  closeButton,
  scrollArea,
}: {
  selection: PreviewSelection
  onSelect: (index: number) => void
  onClose: () => void
  closeButton: Ref<HTMLButtonElement>
  scrollArea: RefObject<HTMLDivElement | null>
}) {
  const { files, index, scrollTop } = selection
  const file = files[index]
  const name = attachmentPreviewName(file)
  const content = useMemo(() => readAttachmentPreview(file), [file])

  // Reset when switching files, or restore the position passed from the home page.
  // biome-ignore lint/correctness/useExhaustiveDependencies: file changes also reset scroll
  useLayoutEffect(() => {
    if (scrollArea.current) scrollArea.current.scrollTop = scrollTop ?? 0
  }, [file, scrollArea, scrollTop])

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      toast.success('已复制文件内容')
    } catch {
      toast.error('复制失败，请重试')
    }
  }

  return (
    <section
      data-private
      data-sentry-mask
      className="ph-no-capture flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <header className="flex shrink-0 items-center gap-3 border-border border-b bg-muted/30 px-4 py-3">
        <div className="grid size-9 shrink-0 place-items-center rounded-lg border border-border bg-background text-teal-700 dark:text-teal-300">
          <FileText aria-hidden="true" className="size-4" />
        </div>
        <div className="min-w-0 flex-1">
          <h2 className="font-semibold text-sm">文件查看器</h2>
          <p className="truncate text-muted-foreground text-xs" title={name}>
            {name}
          </p>
        </div>
        {content.kind === 'text' && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            title="复制文件内容"
            aria-label="复制文件内容"
            onClick={() => void copy(content.text)}
          >
            <Copy aria-hidden="true" className="size-4" />
          </Button>
        )}
        <Button
          ref={closeButton}
          type="button"
          variant="ghost"
          size="icon-sm"
          title="关闭文件查看器"
          aria-label="关闭文件查看器"
          onClick={onClose}
        >
          <X aria-hidden="true" className="size-4" />
        </Button>
      </header>
      {files.length > 1 && (
        <div className="shrink-0 border-border border-b px-4 py-2">
          <select
            aria-label="切换附件"
            value={index}
            onChange={(event) => onSelect(Number(event.currentTarget.value))}
            className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-xs outline-none focus:border-blue-500 dark:focus:border-blue-400"
          >
            {attachmentPreviewItems(files).map(({ name, key, index }) => (
              <option key={key} value={index}>
                {name}
              </option>
            ))}
          </select>
        </div>
      )}
      <div
        ref={scrollArea}
        className="styled-scrollbar min-h-0 flex-1 overflow-auto p-4"
      >
        {content.kind === 'image' ? (
          <img
            src={content.url}
            alt={name}
            onLoad={() => {
              if (scrollArea.current && scrollTop !== undefined) {
                scrollArea.current.scrollTop = scrollTop
              }
            }}
            className="mx-auto block h-auto max-w-full rounded-lg border border-border"
          />
        ) : content.kind === 'text' && content.text.length > 0 ? (
          <pre className="wrap-anywhere whitespace-pre-wrap rounded-lg border border-border bg-muted/30 p-4 font-mono text-xs leading-relaxed">
            <code>{content.text}</code>
          </pre>
        ) : (
          <p className="px-2 py-8 text-center text-muted-foreground text-sm">
            {content.kind === 'text' ? '文件为空' : '暂时无法预览此附件'}
          </p>
        )}
      </div>
    </section>
  )
}
