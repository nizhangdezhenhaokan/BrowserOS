import dayjs from 'dayjs'
import {
  ArrowLeft,
  Calendar,
  ChevronRight,
  CircleAlert,
  Copy,
  X,
} from 'lucide-react'
import { type Ref, useEffect, useRef } from 'react'
import { toast } from 'sonner'
import { MessageResponse } from '@/components/ai-elements/message'
import { Button } from '@/components/ui/button'
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { cn } from '@/lib/utils'
import { getScheduledJobRunResult } from '@/modules/schedules/schedules.helpers'
import { formatSchedule } from './format-scheduled-task'
import type { ScheduledJob, ScheduledJobRun } from './types'

interface ScheduledTaskResultsProps {
  open: boolean
  jobId?: string
  jobs: ScheduledJob[]
  runs: ScheduledJobRun[]
  now: number
  viewingRun: ScheduledJobRun | null
  loading: boolean
  unavailable: boolean
  onClose: () => void
  onCloseAutoFocus: (event: Event) => void
  onViewRun: (run: ScheduledJobRun) => void
  onBack: () => void
  onCancelRun: (runId: string) => void
  onRetryRun: (jobId: string) => void
  onDeleteRun: (runId: string) => void
}

const statusStyles = {
  completed: {
    label: '执行成功',
    dot: 'bg-emerald-500',
    badge:
      'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-300',
  },
  running: {
    label: '正在运行',
    dot: 'animate-pulse bg-blue-500',
    badge:
      'border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-900 dark:bg-blue-950 dark:text-blue-300',
  },
  failed: {
    label: '执行失败',
    dot: 'bg-rose-500',
    badge:
      'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-300',
  },
} as const

function StatusBadge({ status }: { status: ScheduledJobRun['status'] }) {
  const { label, badge } = statusStyles[status]
  return (
    <span
      className={cn(
        'shrink-0 rounded-full border px-2 py-0.5 font-medium text-[10px]',
        badge,
      )}
    >
      {label}
    </span>
  )
}

function formatRunDuration(run: ScheduledJobRun, now: number): string {
  const end = run.status === 'running' ? now : Date.parse(run.completedAt ?? '')
  const elapsed = end - Date.parse(run.startedAt)
  return Number.isFinite(elapsed) && elapsed >= 0
    ? `${(elapsed / 1000).toFixed(1)}s`
    : '—'
}

function RunRow({
  run,
  now,
  onView,
}: {
  run: ScheduledJobRun
  now: number
  onView: (trigger: HTMLButtonElement) => void
}) {
  const failed = run.status === 'failed'
  const reason = failed && (run.error || run.result)
  const startedAt = dayjs(run.startedAt)
  return (
    <article
      className={cn(
        'space-y-1.5 rounded-xl border px-3.5 py-2.5 shadow-2xs transition-colors',
        failed
          ? 'border-rose-200/90 bg-rose-50/30 hover:border-rose-300 dark:border-rose-900 dark:bg-rose-950/20 dark:hover:border-rose-800'
          : 'border-slate-200/90 bg-white hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900 dark:hover:border-slate-700',
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            aria-hidden="true"
            className={cn(
              'size-2 shrink-0 rounded-full',
              statusStyles[run.status].dot,
            )}
          />
          <time
            dateTime={startedAt.isValid() ? run.startedAt : undefined}
            className="font-medium font-mono text-slate-700 text-xs dark:text-slate-200"
          >
            {startedAt.isValid()
              ? startedAt.format('YYYY-MM-DD HH:mm:ss')
              : '—'}
          </time>
        </div>
        <StatusBadge status={run.status} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-1 pl-4">
        <p className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
          执行耗时{' '}
          <strong className="font-medium text-slate-700 dark:text-slate-200">
            {formatRunDuration(run, now)}
          </strong>
        </p>
        <button
          type="button"
          className="inline-flex cursor-pointer items-center gap-0.5 rounded-sm font-medium text-blue-600 text-xs hover:text-blue-700 hover:underline focus-visible:outline-2 focus-visible:outline-blue-500 dark:text-blue-400 dark:hover:text-blue-300"
          onClick={(event) => onView(event.currentTarget)}
        >
          查看执行成果
          <ChevronRight aria-hidden="true" className="size-3.5" />
        </button>
      </div>
      {reason && (
        <div className="ml-4 flex items-start gap-2 rounded-lg border border-rose-100 bg-rose-50 p-2 text-[11px] text-rose-700 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-300">
          <CircleAlert
            aria-hidden="true"
            className="mt-0.5 size-3.5 shrink-0"
          />
          <p className="wrap-anywhere line-clamp-3 min-w-0 leading-relaxed">
            <strong className="font-semibold">失败原因：</strong>
            {reason}
          </p>
        </div>
      )}
    </article>
  )
}

function RunDetails({
  run,
  canRetry,
  backButton,
  onBack,
  onCancel,
  onRetry,
  onDelete,
}: {
  run: ScheduledJobRun
  canRetry: boolean
  backButton: Ref<HTMLButtonElement>
  onBack: () => void
  onCancel: () => void
  onRetry: () => void
  onDelete: () => void
}) {
  const result = getScheduledJobRunResult(run)
  const running = run.status === 'running'

  async function copyResult() {
    if (!result) return
    try {
      await navigator.clipboard.writeText(result)
      toast.success('已复制执行成果')
    } catch {
      toast.error('复制失败，请重试')
    }
  }

  return (
    <div className="h-full overflow-y-auto p-4 text-xs">
      <section className="space-y-3 rounded-xl border border-slate-200/90 bg-white p-4 shadow-2xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between gap-2 border-slate-100 border-b pb-2.5 dark:border-slate-800">
          <div className="flex min-w-0 items-center gap-2">
            <Button
              ref={backButton}
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="返回执行记录列表"
              title="返回执行记录列表"
              className="size-6 text-slate-500 hover:bg-slate-100 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
              onClick={onBack}
            >
              <ArrowLeft aria-hidden="true" className="size-4" />
            </Button>
            <h3 className="font-semibold text-slate-800 text-xs dark:text-slate-100">
              成果数据明细
            </h3>
          </div>
          <StatusBadge status={run.status} />
        </div>
        {result ? (
          run.status === 'failed' ? (
            <p className="wrap-anywhere whitespace-pre-wrap text-rose-700 leading-relaxed dark:text-rose-300">
              {result}
            </p>
          ) : (
            <MessageResponse className="prose prose-sm wrap-anywhere dark:prose-invert max-w-none text-slate-700 text-xs leading-relaxed dark:text-slate-200 [&_[data-streamdown='code-block']]:w-full! [&_[data-streamdown='table-wrapper']]:w-full! [&_[data-streamdown='table-wrapper']]:overflow-x-auto">
              {result}
            </MessageResponse>
          )
        ) : (
          <p className="text-slate-500 dark:text-slate-400">暂无可用结果</p>
        )}
        <div className="flex flex-wrap items-center justify-end gap-1 border-slate-100 border-t pt-2 dark:border-slate-800">
          {result && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 text-xs"
              onClick={copyResult}
            >
              <Copy aria-hidden="true" className="size-3.5" />
              复制
            </Button>
          )}
          {run.status === 'failed' && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 text-xs"
              disabled={!canRetry}
              title={canRetry ? undefined : '请先启用任务'}
              onClick={onRetry}
            >
              重试运行
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 text-rose-600 text-xs hover:text-rose-700 dark:text-rose-400 dark:hover:text-rose-300"
            onClick={running ? onCancel : onDelete}
          >
            {running ? '取消运行' : '删除执行记录'}
          </Button>
        </div>
      </section>
    </div>
  )
}

export function ScheduledTaskResults({
  open,
  jobId,
  jobs,
  runs,
  now,
  viewingRun,
  loading,
  unavailable,
  onClose,
  onCloseAutoFocus,
  onViewRun,
  onBack,
  onCancelRun,
  onRetryRun,
  onDeleteRun,
}: ScheduledTaskResultsProps) {
  const job = jobs.find((item) => item.id === jobId)
  const visibleRuns = runs
    .filter((run) => jobId === run.jobId)
    .sort(
      (a, b) =>
        Number(b.status === 'running') - Number(a.status === 'running') ||
        Date.parse(b.startedAt) - Date.parse(a.startedAt),
    )
  const resultTrigger = useRef<HTMLButtonElement>(null)
  const backButton = useRef<HTMLButtonElement>(null)
  const detailId = viewingRun?.id

  useEffect(() => {
    if (!open) {
      resultTrigger.current = null
      return
    }
    const target = detailId ? backButton.current : resultTrigger.current
    target?.focus({ preventScroll: true })
  }, [open, detailId])

  return (
    <Sheet open={open} onOpenChange={(next) => !next && onClose()}>
      <SheetContent
        showCloseButton={false}
        className="w-full gap-0 overflow-hidden border-slate-200/90 border-t bg-white shadow-2xl [--ring:#2563eb] sm:top-28 sm:h-auto sm:max-w-[490px] sm:rounded-tl-2xl dark:border-slate-800 dark:bg-slate-950"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <SheetHeader className="shrink-0 flex-row items-start justify-between gap-3 border-slate-200/90 border-b bg-slate-50/90 px-5 py-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="min-w-0 flex-1 space-y-1">
            <SheetTitle className="wrap-anywhere font-bold text-slate-800 text-sm leading-snug dark:text-slate-100">
              {job?.name || '运行记录'}
            </SheetTitle>
            <SheetDescription
              className={
                job
                  ? 'wrap-anywhere font-mono text-slate-500 text-xs leading-relaxed dark:text-slate-400'
                  : 'sr-only'
              }
            >
              {job ? formatSchedule(job) : '查看执行记录和成果'}
              {job?.repeatInterval
                ? ` · 每隔 ${job.repeatInterval} 分钟循环执行`
                : ''}
            </SheetDescription>
          </div>
          <SheetClose asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="关闭面板"
              title="关闭面板"
              className="size-7 rounded-lg text-slate-500 hover:bg-slate-200/60 hover:text-slate-700 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <X aria-hidden="true" className="size-4" />
            </Button>
          </SheetClose>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-hidden bg-slate-50/30 dark:bg-slate-950">
          <div
            hidden={Boolean(viewingRun)}
            className="h-full space-y-3 overflow-y-auto p-5 text-xs"
          >
            <div className="flex items-center justify-between gap-2 px-0.5 font-medium text-slate-500 dark:text-slate-400">
              <h3>历史执行流水记录</h3>
              {!loading && !unavailable && (
                <span className="shrink-0 font-mono text-[11px]">
                  共 {visibleRuns.length} 次执行
                </span>
              )}
            </div>
            <div className="space-y-2.5">
              {visibleRuns.map((run) => (
                <RunRow
                  key={run.id}
                  run={run}
                  now={now}
                  onView={(trigger) => {
                    resultTrigger.current = trigger
                    onViewRun(run)
                  }}
                />
              ))}
            </div>
            {visibleRuns.length === 0 && (
              <div
                role={unavailable ? 'alert' : 'status'}
                className="grid justify-items-center gap-3 py-16 text-slate-500 dark:text-slate-400"
              >
                <Calendar
                  aria-hidden="true"
                  className="size-8 text-slate-400"
                />
                {loading
                  ? '正在读取运行记录…'
                  : unavailable
                    ? '暂时无法读取运行记录'
                    : '暂无任务运行记录'}
              </div>
            )}
          </div>
          {viewingRun && (
            <RunDetails
              key={viewingRun.id}
              run={viewingRun}
              canRetry={Boolean(job?.enabled)}
              backButton={backButton}
              onBack={onBack}
              onCancel={() => onCancelRun(viewingRun.id)}
              onRetry={() => {
                onRetryRun(viewingRun.jobId)
                onBack()
              }}
              onDelete={() => onDeleteRun(viewingRun.id)}
            />
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}
