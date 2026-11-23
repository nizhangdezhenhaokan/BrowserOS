import { Search } from 'lucide-react'
import { useState } from 'react'
import {
  getScheduledAlarmName,
  getScheduledRepeatAlarmName,
} from '@/lib/schedules/createAlarmFromJob'
import { ScheduledTaskRow } from './ScheduledTaskRow'
import { useScheduledTaskSkills } from './scheduled-task-skills'
import type { ScheduledJob, ScheduledJobRun } from './types'

interface ScheduledTasksListProps {
  jobs: ScheduledJob[]
  runs: ScheduledJobRun[]
  alarmTimes?: Record<string, number>
  now: number
  loading: boolean
  unavailable: boolean
  onEdit: (job: ScheduledJob, trigger: HTMLButtonElement) => void
  onDelete: (jobId: string, trigger: HTMLButtonElement) => void
  onToggle: (jobId: string, enabled: boolean) => Promise<void>
  onRun: (jobId: string) => Promise<void>
  onHistory: (jobId: string, trigger: HTMLButtonElement) => void
}

const columns = [
  { name: '状态', className: 'w-16' },
  { name: '任务名称', className: 'w-[20%]' },
  { name: '任务内容', className: 'w-[26%]' },
  { name: '执行条件', className: 'w-[16%]' },
  { name: '下次触发时间', className: 'w-[19%]' },
  { name: '操作', className: 'w-36' },
]

function nextAlarmTime(
  job: ScheduledJob,
  alarmTimes: Record<string, number> | undefined,
) {
  const triggerTime = alarmTimes?.[getScheduledAlarmName(job.id)]
  const repeatName = getScheduledRepeatAlarmName(job)
  const repeatTime = repeatName ? alarmTimes?.[repeatName] : undefined
  if (triggerTime === undefined) return repeatTime
  return repeatTime === undefined
    ? triggerTime
    : Math.min(triggerTime, repeatTime)
}

export function ScheduledTasksList({
  jobs,
  runs,
  alarmTimes,
  now,
  loading,
  unavailable,
  onEdit,
  onDelete,
  onToggle,
  onRun,
  onHistory,
}: ScheduledTasksListProps) {
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('all')
  const { catalog } = useScheduledTaskSkills(
    jobs.some((job) => job.skillIds?.length),
  )
  const skillNames = new Map(
    catalog.data?.skills.map((skill) => [skill.id, skill.name]),
  )
  const running = new Set(
    runs.filter((run) => run.status === 'running').map((run) => run.jobId),
  )
  const enabled = jobs.filter((job) => job.enabled).length
  const term = search.trim().toLocaleLowerCase()
  const rows = jobs
    .filter((job) => status === 'all' || job.enabled === (status === 'active'))
    .map((job) => ({
      job,
      names: job.skillIds?.map((id) => skillNames.get(id) ?? id) ?? [],
    }))
    .filter(({ job, names }) =>
      [job.name, job.query, ...names].some((value) =>
        value.toLocaleLowerCase().includes(term),
      ),
    )
  const empty = loading
    ? '正在读取定时任务…'
    : unavailable
      ? '暂时无法读取定时任务'
      : jobs.length > 0
        ? '没有符合条件的任务'
        : '暂无定时任务'

  return (
    <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-2 border-slate-100 border-b p-3 dark:border-slate-800">
        <div className="relative w-full max-w-64">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 left-2 my-auto size-3.5 text-slate-400"
          />
          <input
            type="search"
            aria-label="搜索任务名称、任务内容"
            placeholder="搜索任务名称、任务内容..."
            value={search}
            onChange={(event) => setSearch(event.currentTarget.value)}
            className="h-[30px] w-full rounded-lg border border-slate-200 bg-slate-50 pr-3 pl-7 text-slate-700 text-xs outline-none focus:border-blue-500 focus:bg-white dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:border-blue-500 dark:focus:bg-slate-950"
          />
        </div>
        <label className="flex items-center gap-2 text-slate-500 text-xs dark:text-slate-400">
          状态
          <select
            className="h-[30px] rounded-lg border border-slate-200 bg-white px-2 text-slate-700 outline-none focus:border-blue-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:focus:border-blue-500"
            value={status}
            onChange={(event) => setStatus(event.currentTarget.value)}
          >
            <option value="all">所有状态（{jobs.length}）</option>
            <option value="active">运行中（{enabled}）</option>
            <option value="paused">已暂停（{jobs.length - enabled}）</option>
          </select>
        </label>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[720px] table-fixed text-xs">
          <thead className="border-slate-200 border-b bg-slate-50 text-slate-600 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-300">
            <tr>
              {columns.map(({ name, className }) => (
                <th
                  key={name}
                  scope="col"
                  className={`${className} px-2 py-2.5 text-center font-semibold`}
                >
                  {name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
            {rows.map(({ job, names }) => (
              <ScheduledTaskRow
                key={job.id}
                job={job}
                skillNames={names}
                nextRun={nextAlarmTime(job, alarmTimes)}
                now={now}
                running={running.has(job.id)}
                onEdit={(trigger) => onEdit(job, trigger)}
                onDelete={(trigger) => onDelete(job.id, trigger)}
                onToggle={(enabled) => onToggle(job.id, enabled)}
                onRun={() => onRun(job.id)}
                onHistory={(trigger) => onHistory(job.id, trigger)}
              />
            ))}
          </tbody>
        </table>
      </div>
      {rows.length === 0 && (
        <div
          role={unavailable ? 'alert' : 'status'}
          className="px-4 py-14 text-center text-slate-500 text-sm dark:text-slate-400"
        >
          {empty}
        </div>
      )}
    </div>
  )
}
