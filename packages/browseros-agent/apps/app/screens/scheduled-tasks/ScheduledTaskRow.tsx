import { isIntervalSchedule } from '@browseros/shared/schedules'
import dayjs from 'dayjs'
import { FileText, Loader2, Pencil, Play, Trash2 } from 'lucide-react'
import { type MouseEvent, useState } from 'react'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'
import { weekdayNames } from './scheduled-task-form'
import type { ScheduledJob } from './types'

interface ScheduledTaskRowProps {
  job: ScheduledJob
  skillNames: string[]
  nextRun?: number
  now: number
  running: boolean
  onEdit: (trigger: HTMLButtonElement) => void
  onDelete: (trigger: HTMLButtonElement) => void
  onToggle: (enabled: boolean) => Promise<void>
  onRun: () => Promise<void>
  onHistory: (trigger: HTMLButtonElement) => void
}

function formatSchedule(job: ScheduledJob) {
  if (job.scheduleType === 'startup') return '产品启动'
  if (job.scheduleType === 'daily' && job.scheduleTime) {
    return `每天 ${job.scheduleTime}`
  }
  if (
    job.scheduleType === 'weekly' &&
    job.scheduleTime &&
    job.scheduleDay !== undefined
  ) {
    return `每周${weekdayNames[job.scheduleDay]?.slice(-1)} ${job.scheduleTime}`
  }
  if (
    job.scheduleType === 'monthly' &&
    job.scheduleTime &&
    job.scheduleDay !== undefined
  ) {
    return `每月 ${job.scheduleDay} 日 ${job.scheduleTime}`
  }
  if (job.scheduleInterval && isIntervalSchedule(job.scheduleType)) {
    const unit = job.scheduleType === 'hourly' ? '小时' : '分钟'
    return job.scheduleInterval === 1
      ? `每${unit}执行`
      : `每 ${job.scheduleInterval} ${unit}执行`
  }
  return '未设置计划'
}

function formatCountdown(nextRun: number, now: number) {
  const minutes = Math.ceil((nextRun - now) / 60_000)
  if (minutes <= 0) return '即将触发'
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return hours ? `${hours} 小时 ${rest} 分后` : `${minutes} 分后`
}

const cell = 'px-3 py-3 text-center align-middle sm:px-4'
const actionButton =
  'grid size-7 cursor-pointer place-items-center rounded-lg border shadow-2xs transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-blue-500 disabled:cursor-not-allowed disabled:opacity-50'

export function ScheduledTaskRow({
  job,
  skillNames,
  nextRun,
  now,
  running,
  onEdit,
  onDelete,
  onToggle,
  onRun,
  onHistory,
}: ScheduledTaskRowProps) {
  const [isToggling, setIsToggling] = useState(false)
  const [isStarting, setIsStarting] = useState(false)
  const hasPrompt = Boolean(job.query.trim())
  const actions = [
    {
      label: '立即执行',
      icon: isStarting || running ? Loader2 : Play,
      onClick: async () => {
        setIsStarting(true)
        try {
          await onRun()
        } finally {
          setIsStarting(false)
        }
      },
      disabled: isStarting || running,
      spinning: isStarting || running,
    },
    {
      label: '查看运行记录',
      icon: FileText,
      onClick: (event: MouseEvent<HTMLButtonElement>) =>
        onHistory(event.currentTarget),
    },
    {
      label: '编辑定时任务',
      icon: Pencil,
      onClick: (event: MouseEvent<HTMLButtonElement>) =>
        onEdit(event.currentTarget),
    },
    {
      label: '删除定时任务',
      icon: Trash2,
      onClick: (event: MouseEvent<HTMLButtonElement>) =>
        onDelete(event.currentTarget),
      destructive: true,
    },
  ]

  return (
    <tr className="transition-colors hover:bg-slate-50/80 dark:hover:bg-slate-800/50">
      <td className={cell}>
        <Switch
          checked={job.enabled}
          disabled={isToggling}
          aria-label={`${job.enabled ? '暂停' : '启用'} ${job.name}`}
          onCheckedChange={async (enabled) => {
            setIsToggling(true)
            try {
              await onToggle(enabled)
            } finally {
              setIsToggling(false)
            }
          }}
          className="h-4 w-8 shadow-none focus-visible:ring-blue-500/40 data-[state=checked]:bg-emerald-500 data-[state=unchecked]:bg-slate-200 dark:data-[state=unchecked]:bg-slate-700 [&_[data-slot=switch-thumb]]:size-3 [&_[data-slot=switch-thumb]]:bg-white [&_[data-slot=switch-thumb]]:shadow-none"
        />
      </td>
      <th
        scope="row"
        className={cn(
          cell,
          'break-words font-semibold text-slate-800 leading-relaxed dark:text-slate-100',
        )}
      >
        {job.name}
      </th>
      <td
        className={cn(
          cell,
          'text-slate-700 leading-relaxed dark:text-slate-300',
        )}
      >
        <span
          className={cn(
            'mr-1.5 inline-block rounded border px-1.5 align-middle text-[10px]',
            hasPrompt
              ? 'border-purple-200 bg-purple-50 text-purple-700 dark:border-purple-900 dark:bg-purple-950 dark:text-purple-300'
              : 'border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-900 dark:bg-blue-950 dark:text-blue-300',
          )}
          title={
            hasPrompt && skillNames.length ? skillNames.join('、') : undefined
          }
        >
          {hasPrompt ? '提示词' : '技能'}
        </span>
        <span className="wrap-anywhere whitespace-pre-wrap align-middle">
          {hasPrompt ? job.query : skillNames.join('、')}
        </span>
      </td>
      <td
        className={cn(cell, 'font-medium text-slate-800 dark:text-slate-100')}
      >
        <div>{formatSchedule(job)}</div>
        {job.repeatInterval && (
          <div className="mt-0.5 text-slate-500 dark:text-slate-400">
            触发后每 {job.repeatInterval} 分钟执行
          </div>
        )}
      </td>
      <td className={cn(cell, 'font-mono')}>
        {job.enabled && nextRun !== undefined ? (
          <>
            <time
              dateTime={new Date(nextRun).toISOString()}
              className="font-semibold text-slate-800 dark:text-slate-100"
            >
              {dayjs(nextRun).format('YYYY-MM-DD HH:mm:ss')}
            </time>
            <div className="mt-0.5 flex items-center justify-center gap-1 text-[10px] text-blue-600 dark:text-blue-400">
              <span
                aria-hidden="true"
                className="size-1.5 shrink-0 rounded-full bg-blue-500"
              />
              {formatCountdown(nextRun, now)}
            </div>
          </>
        ) : (
          <span className="text-slate-500 dark:text-slate-400">
            {job.enabled
              ? job.scheduleType === 'startup'
                ? '下次产品启动'
                : '待调度'
              : '已暂停'}
          </span>
        )}
      </td>
      <td className={cell}>
        <div className="flex items-center justify-center gap-1.5">
          {actions.map(
            ({
              label,
              icon: Icon,
              onClick,
              disabled,
              spinning,
              destructive,
            }) => (
              <button
                key={label}
                type="button"
                title={label}
                aria-label={`${label} ${job.name}`}
                onClick={onClick}
                disabled={disabled}
                className={cn(
                  actionButton,
                  destructive
                    ? 'border-rose-200 bg-rose-50 text-rose-600 hover:bg-rose-100 dark:border-rose-900 dark:bg-rose-950 dark:text-rose-300 dark:hover:bg-rose-900'
                    : 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-300 dark:hover:bg-emerald-900',
                )}
              >
                <Icon
                  aria-hidden="true"
                  className={cn('size-3.5', spinning && 'animate-spin')}
                />
              </button>
            ),
          )}
        </div>
      </td>
    </tr>
  )
}
