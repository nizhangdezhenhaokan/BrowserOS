import dayjs from 'dayjs'
import {
  Calendar,
  CheckCircle2,
  Loader2,
  RotateCcw,
  Square,
  Trash2,
  XCircle,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import type { ScheduledJob, ScheduledJobRun } from './types'

interface ScheduledTaskResultsProps {
  open: boolean
  jobId?: string
  jobs: ScheduledJob[]
  runs: ScheduledJobRun[]
  loading: boolean
  unavailable: boolean
  onClose: () => void
  onCloseAutoFocus: (event: Event) => void
  onViewRun: (run: ScheduledJobRun) => void
  onCancelRun: (runId: string) => void
  onRetryRun: (jobId: string) => void
  onDeleteRun: (runId: string) => void
}

const status = {
  completed: {
    icon: CheckCircle2,
    label: '执行成功',
    className: 'text-emerald-600 dark:text-emerald-400',
  },
  running: {
    icon: Loader2,
    label: '正在运行',
    className: 'animate-spin text-blue-600 dark:text-blue-400',
  },
  failed: { icon: XCircle, label: '执行失败', className: 'text-destructive' },
} as const

interface RunRowProps {
  run: ScheduledJobRun
  name?: string
  onView: () => void
  onCancel: () => void
  onRetry: () => void
  onDelete: () => void
}

function RunRow({
  run,
  name,
  onView,
  onCancel,
  onRetry,
  onDelete,
}: RunRowProps) {
  const { icon: Icon, label, className } = status[run.status]
  return (
    <article className="flex items-center gap-1 rounded-xl border border-slate-200 bg-white p-2 dark:border-slate-800 dark:bg-slate-900">
      <button
        type="button"
        onClick={onView}
        className="flex min-w-0 flex-1 cursor-pointer items-start gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-500 dark:hover:bg-slate-800"
      >
        <Icon
          aria-hidden="true"
          className={`mt-0.5 size-4 shrink-0 ${className}`}
        />
        <span className="min-w-0">
          <span className="block break-words font-medium text-slate-800 text-sm dark:text-slate-100">
            {name ?? label}
          </span>
          <span className="mt-0.5 block text-slate-500 text-xs dark:text-slate-400">
            {dayjs(run.startedAt).format('YYYY-MM-DD HH:mm:ss')}
            {name && ` · ${label}`}
          </span>
          {run.result && (
            <span className="wrap-anywhere mt-1 line-clamp-2 text-slate-600 text-xs dark:text-slate-300">
              {run.result}
            </span>
          )}
        </span>
      </button>
      <div className="flex shrink-0 items-center">
        {run.status === 'running' ? (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="取消运行"
            title="取消运行"
            onClick={onCancel}
            className="text-destructive"
          >
            <Square className="size-3.5" aria-hidden="true" />
          </Button>
        ) : (
          <>
            {run.status === 'failed' && (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="重试运行"
                title="重试运行"
                onClick={onRetry}
              >
                <RotateCcw className="size-3.5" aria-hidden="true" />
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="删除执行记录"
              title="删除执行记录"
              onClick={onDelete}
              className="text-destructive"
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
            </Button>
          </>
        )}
      </div>
    </article>
  )
}

export function ScheduledTaskResults({
  open,
  jobId,
  jobs,
  runs,
  loading,
  unavailable,
  onClose,
  onCloseAutoFocus,
  onViewRun,
  onCancelRun,
  onRetryRun,
  onDeleteRun,
}: ScheduledTaskResultsProps) {
  const jobNames = new Map(jobs.map((job) => [job.id, job.name]))
  const visibleRuns = runs
    .filter((run) => !jobId || jobId === run.jobId)
    .sort(
      (a, b) =>
        Number(b.status === 'running') - Number(a.status === 'running') ||
        Date.parse(b.startedAt) - Date.parse(a.startedAt),
    )

  return (
    <Sheet open={open} onOpenChange={(next) => !next && onClose()}>
      <SheetContent
        className="w-full gap-0 bg-slate-50 [--ring:#2563eb] sm:max-w-lg dark:bg-slate-950"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <SheetHeader className="border-slate-200 border-b bg-white pr-12 dark:border-slate-800 dark:bg-slate-900">
          <SheetTitle>运行记录</SheetTitle>
          <SheetDescription>
            {(jobId && jobNames.get(jobId)) || '全部定时任务'}
          </SheetDescription>
        </SheetHeader>
        <div className="flex-1 space-y-2 overflow-y-auto p-4">
          {visibleRuns.map((run) => (
            <RunRow
              key={run.id}
              run={run}
              name={jobId ? undefined : jobNames.get(run.jobId)}
              onView={() => onViewRun(run)}
              onCancel={() => onCancelRun(run.id)}
              onRetry={() => onRetryRun(run.jobId)}
              onDelete={() => onDeleteRun(run.id)}
            />
          ))}
          {visibleRuns.length === 0 && (
            <div
              role={unavailable ? 'alert' : 'status'}
              className="grid justify-items-center gap-3 py-16 text-slate-500 text-sm dark:text-slate-400"
            >
              <Calendar aria-hidden="true" className="size-8 text-slate-400" />
              {loading
                ? '正在读取运行记录…'
                : unavailable
                  ? '暂时无法读取运行记录'
                  : '暂无任务运行记录'}
            </div>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}
