import {
  CalendarCheck2,
  CheckCheck,
  Layers,
  Sparkles,
  UserCheck,
} from 'lucide-react'
import type { ScheduledJob, ScheduledJobRun } from './types'

interface ScheduledTasksHeaderProps {
  jobs: ScheduledJob[]
  runs: ScheduledJobRun[]
  now: number
  jobsReady: boolean
  runsReady: boolean
}

const integer = new Intl.NumberFormat('zh-CN')
const percent = new Intl.NumberFormat('zh-CN', {
  style: 'percent',
  maximumFractionDigits: 1,
})
const hours = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 })
const LABOR_SAVINGS_FACTOR = 3
const MILLISECONDS_PER_HOUR = 60 * 60 * 1000

export function ScheduledTasksHeader({
  jobs,
  runs,
  now,
  jobsReady,
  runsReady,
}: ScheduledTasksHeaderProps) {
  const enabled = jobs.filter((job) => job.enabled).length
  const startOfToday = new Date(now).setHours(0, 0, 0, 0)
  const today = runs.filter((run) => Date.parse(run.startedAt) >= startOfToday)
  const todayJobs = new Set(today.map((run) => run.jobId)).size
  const todayCompleted = new Set(
    today.filter((run) => run.status === 'completed').map((run) => run.jobId),
  ).size
  const completedRuns = runs.filter((run) => run.status === 'completed')
  const completed = completedRuns.length
  const finished = runs.filter((run) => run.status !== 'running').length
  let recordedDuration = 0
  let hasDuration = false
  for (const { startedAt, completedAt } of completedRuns) {
    if (!completedAt) continue
    const elapsed = Date.parse(completedAt) - Date.parse(startedAt)
    if (!Number.isFinite(elapsed) || elapsed < 0) continue
    recordedDuration += elapsed
    hasDuration = true
  }
  const estimatedHours =
    runsReady && (hasDuration || completed === 0)
      ? (recordedDuration * LABOR_SAVINGS_FACTOR) / MILLISECONDS_PER_HOUR
      : null
  const laborSavings =
    estimatedHours === null
      ? '—'
      : estimatedHours > 0 && estimatedHours < 0.01
        ? '<0.01'
        : hours.format(estimatedHours)

  const metrics = [
    {
      label: '任务数量',
      icon: Layers,
      color: 'text-slate-800 dark:text-slate-100',
      iconColor: 'text-blue-500',
      value: jobsReady ? integer.format(jobs.length) : '—',
      unit: '个',
      detail: jobsReady
        ? `${enabled} 个已启用 · ${jobs.length - enabled} 个暂停`
        : null,
    },
    {
      label: '今日执行',
      icon: CalendarCheck2,
      color: 'text-blue-600 dark:text-blue-400',
      value: runsReady ? `${todayCompleted} / ${todayJobs}` : '—',
      unit: '个任务',
      detail: runsReady
        ? `今日运行 ${todayJobs} 个，已完成 ${todayCompleted} 个`
        : null,
    },
    {
      label: '总计执行',
      icon: CheckCheck,
      color: 'text-teal-600 dark:text-teal-400',
      value: runsReady ? integer.format(completed) : '—',
      unit: '次',
      detail: '已记录的成功执行',
    },
    {
      label: '执行成功率',
      icon: Sparkles,
      color: 'text-indigo-600 dark:text-indigo-400',
      value: runsReady && finished ? percent.format(completed / finished) : '—',
    },
    {
      label: '节省人工',
      icon: UserCheck,
      color: 'text-purple-600 dark:text-purple-400',
      value: laborSavings,
      unit: '小时',
    },
  ]

  return (
    <header className="space-y-2">
      <h1 className="px-1 font-bold text-slate-800 text-sm dark:text-slate-100">
        定时任务中心
      </h1>
      <dl
        aria-label="任务指标"
        className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5"
      >
        {metrics.map(
          ({ label, icon: Icon, color, iconColor, value, unit, detail }) => (
            <div
              key={label}
              className="rounded-xl border border-slate-200 bg-white p-3 shadow-2xs dark:border-slate-800 dark:bg-slate-900"
            >
              <dt className="mb-1 flex items-center justify-between gap-2 font-medium text-slate-500 text-xs dark:text-slate-400">
                {label}
                <Icon
                  aria-hidden="true"
                  className={`size-4 shrink-0 ${iconColor ?? color}`}
                />
              </dt>
              <dd>
                <div
                  className={`flex flex-wrap items-baseline gap-x-1.5 font-bold font-mono text-2xl ${color}`}
                >
                  <span>{value}</span>
                  {unit && (
                    <span className="font-normal text-slate-500 text-xs dark:text-slate-400">
                      {unit}
                    </span>
                  )}
                </div>
                {detail && (
                  <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                    {detail}
                  </p>
                )}
              </dd>
            </div>
          ),
        )}
      </dl>
    </header>
  )
}
