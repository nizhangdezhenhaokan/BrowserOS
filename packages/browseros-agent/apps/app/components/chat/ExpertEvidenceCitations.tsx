import {
  type ExpertEvidenceFile,
  type ExpertEvidenceSlice,
  groupExpertEvidence,
} from '@browseros/shared/finance-rag/evidence'
import { FileText, X } from 'lucide-react'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { openExpertEvidenceOnPage } from '@/lib/browseros/expertEvidencePage'
import { ExpertEvidenceIcon } from './ExpertEvidenceIcon'

export function ExpertEvidenceDetails({ file }: { file: ExpertEvidenceFile }) {
  const groupClass =
    'rounded-lg border border-[#7fe2d7]/65 bg-white/90 px-3.5 py-3 shadow-sm'
  const labelClass =
    'mb-1.5 flex items-center gap-1.5 font-semibold text-[#00877b] text-xs'
  return (
    <div className="grid min-w-0 gap-3" data-expert-evidence-details>
      <section className={groupClass}>
        <h3 className={labelClass}>
          <ExpertEvidenceIcon name="file" />
          引用文件
        </h3>
        <p className="whitespace-pre-wrap break-words font-semibold text-[#0f172a] text-sm leading-relaxed [overflow-wrap:anywhere]">
          {file.source_file || '未提供引用文件'}
        </p>
      </section>
      {file.slices.map((slice) => (
        <Fragment key={JSON.stringify([slice.chapter, slice.clause])}>
          <section className={groupClass}>
            <h3 className={labelClass}>
              <ExpertEvidenceIcon name="chapter" />
              对应章节
            </h3>
            <p className="whitespace-pre-wrap break-words font-semibold text-[#1e293b] text-sm leading-relaxed [overflow-wrap:anywhere]">
              {slice.chapter || '未提供章节'}
            </p>
          </section>
          <section className={groupClass}>
            <h3 className={labelClass}>
              <ExpertEvidenceIcon name="clause" />
              对应条例内容
            </h3>
            <p className="whitespace-pre-wrap break-words rounded-md border border-[#7fe2d7]/50 border-dashed bg-[#f0faf7]/60 px-3 py-2 text-[#334155] text-sm leading-7 [overflow-wrap:anywhere]">
              {slice.clause || '未提供条例内容'}
            </p>
          </section>
        </Fragment>
      ))}
    </div>
  )
}

/** The program renders references outside Markdown; no link or file download is created. */
export function ExpertEvidenceCitations({
  slices,
}: {
  slices: ExpertEvidenceSlice[]
}) {
  const files = useMemo(() => groupExpertEvidence(slices), [slices])
  const [dialogOpen, setDialogOpen] = useState(false)
  const [selected, setSelected] = useState<ExpertEvidenceFile | null>(null)
  const returnFocus = useRef<HTMLButtonElement | null>(null)
  const pending = useRef(0)
  const pageClose = useRef<(() => Promise<void>) | undefined>(undefined)
  useEffect(
    () => () => {
      pending.current++
      void pageClose.current?.()
    },
    [],
  )
  const openFile = async (file: ExpertEvidenceFile) => {
    const version = ++pending.current
    setDialogOpen(false)
    try {
      await pageClose.current?.()
      pageClose.current = undefined
      const close = await openExpertEvidenceOnPage(
        file,
        () => pending.current === version,
      )
      if (pending.current !== version) {
        void close()
        return
      }
      pageClose.current = close
    } catch {
      if (pending.current === version) {
        setSelected(file)
        setDialogOpen(true)
      }
    }
  }
  if (!files.length) return null
  return (
    // Keep the selected file through the exit animation; replace it on the next open.
    <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
      <section
        className="flex max-w-full flex-wrap gap-1.5"
        style={{ marginTop: -4 }}
        aria-label="引用文件"
        data-expert-evidence-tags
      >
        {files.map((file) => (
          <button
            key={file.key}
            type="button"
            className="citation-tag inline-flex max-w-full items-start gap-1 rounded border border-[#7fe2d7] bg-[#e6faf6] px-2 py-1 text-left font-semibold text-[#00877b] text-[11px] leading-relaxed transition-colors hover:bg-[#d1f5ee] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#009d8f]"
            aria-label={`查看引用依据：${file.file_name || file.source_file}`}
            aria-haspopup="dialog"
            onClick={(event) => {
              returnFocus.current = event.currentTarget
              void openFile(file)
            }}
          >
            <FileText
              aria-hidden="true"
              className="mt-0.5 size-[11px] shrink-0"
            />
            <span className="min-w-0 break-words [overflow-wrap:anywhere]">
              {file.file_name || file.source_file}
            </span>
          </button>
        ))}
      </section>
      <DialogContent
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          if (returnFocus.current?.isConnected) returnFocus.current.focus()
        }}
        showCloseButton={false}
        className="gap-0 overflow-hidden rounded-xl border-2 border-white/90 bg-[linear-gradient(135deg,#8ee8f5_0%,#b8d8ff_100%)] p-0 text-[#1e293b] shadow-xl sm:max-w-[720px]"
      >
        <DialogHeader className="relative bg-white/65 px-5 py-4 pr-16 text-left">
          <DialogTitle className="text-xl">引用依据原文</DialogTitle>
          <DialogDescription className="sr-only">
            查看当前回复引用的文件、章节与条例内容。
          </DialogDescription>
          <DialogClose
            className="absolute top-3 right-4 inline-flex size-9 items-center justify-center rounded-md border border-white/80 bg-white/60 transition-colors hover:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#009d8f]"
            aria-label="关闭引用依据原文"
          >
            <X className="size-4" />
          </DialogClose>
        </DialogHeader>
        <div
          className="min-h-0 overflow-y-auto p-4 sm:p-5"
          style={{ maxHeight: 'calc(85dvh - 4.5rem)' }}
        >
          <p role="status" className="mb-3 text-[#334155] text-xs">
            当前页面无法展示网页浮层，已在侧边栏中打开。
          </p>
          {selected && <ExpertEvidenceDetails file={selected} />}
        </div>
      </DialogContent>
    </Dialog>
  )
}
