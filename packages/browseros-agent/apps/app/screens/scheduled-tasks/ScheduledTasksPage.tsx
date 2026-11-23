import { useQuery } from '@tanstack/react-query'
import { Plus } from 'lucide-react'
import { type FC, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'
import { toast } from 'sonner'
import { RunResultDialog } from '@/components/ai-elements/run-result-dialog'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import {
  NEW_SCHEDULED_TASK_CREATED_EVENT,
  SCHEDULED_TASK_CANCELLED_EVENT,
  SCHEDULED_TASK_DELETED_EVENT,
  SCHEDULED_TASK_EDITED_EVENT,
  SCHEDULED_TASK_RETRIED_EVENT,
  SCHEDULED_TASK_TESTED_EVENT,
  SCHEDULED_TASK_TOGGLED_EVENT,
  SCHEDULED_TASK_VIEW_RESULTS_EVENT,
} from '@/lib/constants/analyticsEvents'
import { track } from '@/lib/metrics/track'
import type { ScheduledJobRun } from '@/lib/schedules/scheduleTypes'
import {
  useScheduledJobRuns,
  useScheduledJobs,
} from '@/modules/schedules/schedules.hooks'
import { NewScheduledTaskDialog } from './NewScheduledTaskDialog'
import { ScheduledTaskResults } from './ScheduledTaskResults'
import { ScheduledTasksHeader } from './ScheduledTasksHeader'
import { ScheduledTasksList } from './ScheduledTasksList'
import type { ScheduledJob } from './types'

/**
 * Main page for managing scheduled tasks
 * @public
 */
export const ScheduledTasksPage: FC = () => {
  const {
    jobs,
    isLoading,
    isUnavailable,
    addJob,
    editJob,
    toggleJob,
    removeJob,
    runJob,
  } = useScheduledJobs()
  const {
    jobRuns,
    isLoading: runsLoading,
    isUnavailable: runsUnavailable,
    cancelJobRun,
    removeJobRun,
  } = useScheduledJobRuns()
  const alarms = useQuery({
    queryKey: ['scheduled-job-alarms'],
    queryFn: async () =>
      Object.fromEntries(
        (await chrome.alarms.getAll()).map(({ name, scheduledTime }) => [
          name,
          scheduledTime,
        ]),
      ),
    refetchInterval: 5_000,
    retry: false,
  })
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5_000)
    return () => clearInterval(timer)
  }, [])

  const [historyJobId, setHistoryJobId] = useState<string | null>(null)
  const historyTrigger = useRef<HTMLButtonElement>(null)
  const addTrigger = useRef<HTMLButtonElement>(null)
  const formTrigger = useRef<HTMLButtonElement>(null)
  const deleteTrigger = useRef<HTMLButtonElement>(null)
  const [isDialogOpen, setIsDialogOpen] = useState(false)
  const [editingJob, setEditingJob] = useState<ScheduledJob | null>(null)
  const [deleteJobId, setDeleteJobId] = useState<string | null>(null)
  const [isDeletingJob, setIsDeletingJob] = useState(false)
  const [deleteRunId, setDeleteRunId] = useState<string | null>(null)
  const [isDeletingRun, setIsDeletingRun] = useState(false)
  const [viewingRunId, setViewingRunId] = useState<string | null>(null)
  const viewingRun = viewingRunId
    ? (jobRuns.find((r) => r.id === viewingRunId) ?? null)
    : null

  const [prefillValues, setPrefillValues] = useState<ScheduledJob | null>(null)
  const [searchParams, setSearchParams] = useSearchParams()
  const prefillHandled = useRef(false)

  useEffect(() => {
    if (prefillHandled.current) return
    if (searchParams.get('openDialog') !== 'true') return
    const jobId = searchParams.get('jobId')
    if (jobId) {
      if (isLoading) return
      if (isUnavailable) {
        prefillHandled.current = true
        toast.error('无法读取定时任务，请稍后重试')
        setSearchParams({}, { replace: true })
        return
      }
      prefillHandled.current = true
      const job = jobs.find((item) => item.id === jobId)
      if (job) {
        setPrefillValues(null)
        setEditingJob(job)
        setIsDialogOpen(true)
      } else {
        toast.error('该定时任务不存在或已被删除')
      }
      setSearchParams({}, { replace: true })
      return
    }
    prefillHandled.current = true

    const prefill: ScheduledJob = {
      id: '',
      name: searchParams.get('name') ?? '',
      query: searchParams.get('query') ?? '',
      scheduleType:
        (searchParams.get('scheduleType') as ScheduledJob['scheduleType']) ??
        'daily',
      scheduleTime: searchParams.get('scheduleTime') ?? '09:00',
      scheduleInterval: 1,
      enabled: true,
      createdAt: '',
      updatedAt: '',
    }
    setPrefillValues(prefill)
    setEditingJob(null)
    setIsDialogOpen(true)
    setSearchParams({}, { replace: true })
  }, [searchParams, setSearchParams, jobs, isLoading, isUnavailable])

  const handleAdd = () => {
    formTrigger.current = addTrigger.current
    setEditingJob(null)
    setPrefillValues(null)
    setIsDialogOpen(true)
  }

  const handleEdit = (job: ScheduledJob, trigger: HTMLButtonElement) => {
    formTrigger.current = trigger
    setPrefillValues(null)
    setEditingJob(job)
    setIsDialogOpen(true)
  }

  const handleDelete = (jobId: string, trigger: HTMLButtonElement) => {
    deleteTrigger.current = trigger
    setDeleteJobId(jobId)
  }

  const confirmDelete = async () => {
    if (!deleteJobId || isDeletingJob) return
    setIsDeletingJob(true)
    try {
      await removeJob(deleteJobId)
      setDeleteJobId(null)
      track(SCHEDULED_TASK_DELETED_EVENT)
      void alarms.refetch()
    } catch {
      toast.error('删除定时任务失败，请重试')
    } finally {
      setIsDeletingJob(false)
    }
  }

  const handleSave = async (
    data: Omit<ScheduledJob, 'id' | 'createdAt' | 'updatedAt'>,
  ) => {
    if (editingJob) {
      await editJob(editingJob.id, data)
      track(SCHEDULED_TASK_EDITED_EVENT, {
        scheduleType: data.scheduleType,
        interval: data.scheduleInterval,
        time: data.scheduleTime,
      })
    } else {
      await addJob(data)
      track(NEW_SCHEDULED_TASK_CREATED_EVENT, {
        scheduleType: data.scheduleType,
        interval: data.scheduleInterval,
        time: data.scheduleTime,
      })
    }
    void alarms.refetch()
  }

  const handleToggle = async (jobId: string, enabled: boolean) => {
    try {
      await toggleJob(jobId, enabled)
      void alarms.refetch()
      track(SCHEDULED_TASK_TOGGLED_EVENT)
    } catch {
      toast.error('更新任务状态失败，请重试')
    }
  }

  const handleRun = async (jobId: string, retry = false) => {
    try {
      const result = await runJob(jobId)
      if (!result.success) throw new Error(result.error || '执行定时任务失败')
      track(retry ? SCHEDULED_TASK_RETRIED_EVENT : SCHEDULED_TASK_TESTED_EVENT)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '执行定时任务失败')
    }
  }

  const handleCancelRun = async (runId: string) => {
    try {
      const result = await cancelJobRun(runId)
      if (!result.success) throw new Error(result.error || '取消运行失败')
      track(SCHEDULED_TASK_CANCELLED_EVENT)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '取消运行失败')
    }
  }

  function openHistory(jobId: string, trigger: HTMLButtonElement) {
    historyTrigger.current = trigger
    setHistoryJobId(jobId)
  }

  function restoreFocus(event: Event, trigger: HTMLButtonElement | null) {
    event.preventDefault()
    const target = trigger?.isConnected ? trigger : addTrigger.current
    target?.focus({ preventScroll: true })
  }

  const handleViewRun = (run: ScheduledJobRun) => {
    setViewingRunId(run.id)
    track(SCHEDULED_TASK_VIEW_RESULTS_EVENT)
  }

  // 只删除单条执行记录，保留定时任务及其余运行历史。
  const confirmDeleteRun = async () => {
    if (!deleteRunId || isDeletingRun) return
    setIsDeletingRun(true)
    try {
      await removeJobRun(deleteRunId)
      if (viewingRunId === deleteRunId) setViewingRunId(null)
      setDeleteRunId(null)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '删除执行记录失败')
    } finally {
      setIsDeletingRun(false)
    }
  }

  const jobToDelete = deleteJobId
    ? jobs.find((j) => j.id === deleteJobId)
    : null

  return (
    <main className="min-h-screen space-y-2.5 bg-slate-100 p-4 dark:bg-slate-950">
      <ScheduledTasksHeader
        jobs={jobs}
        runs={jobRuns}
        now={now}
        jobsReady={!isLoading && !isUnavailable}
        runsReady={!runsLoading && !runsUnavailable}
      />

      <section aria-labelledby="scheduled-task-list" className="space-y-2.5">
        <div className="flex flex-col items-start justify-between gap-2 px-1 pt-0.5 sm:flex-row sm:flex-wrap sm:items-center">
          <h2
            id="scheduled-task-list"
            className="font-bold text-slate-800 text-sm dark:text-slate-100"
          >
            任务列表
          </h2>
          <Button
            ref={addTrigger}
            type="button"
            size="sm"
            className="h-[30px] gap-1 rounded-lg bg-blue-600 text-white text-xs [--ring:#2563eb] hover:bg-blue-700"
            onClick={handleAdd}
          >
            <Plus aria-hidden="true" className="size-3.5" />
            新建定时任务
          </Button>
        </div>
        <ScheduledTasksList
          jobs={jobs}
          runs={jobRuns}
          alarmTimes={alarms.data}
          now={now}
          loading={isLoading}
          unavailable={isUnavailable}
          onEdit={handleEdit}
          onDelete={handleDelete}
          onToggle={handleToggle}
          onRun={handleRun}
          onHistory={openHistory}
        />
      </section>

      <ScheduledTaskResults
        open={historyJobId !== null}
        jobId={historyJobId ?? undefined}
        jobs={jobs}
        runs={jobRuns}
        loading={runsLoading}
        unavailable={runsUnavailable}
        onClose={() => setHistoryJobId(null)}
        onCloseAutoFocus={(event) =>
          restoreFocus(event, historyTrigger.current)
        }
        onViewRun={handleViewRun}
        onCancelRun={handleCancelRun}
        onRetryRun={(jobId) => void handleRun(jobId, true)}
        onDeleteRun={setDeleteRunId}
      />

      <NewScheduledTaskDialog
        open={isDialogOpen}
        onCloseAutoFocus={(event) => restoreFocus(event, formTrigger.current)}
        onOpenChange={(open) => {
          setIsDialogOpen(open)
          if (!open) setPrefillValues(null)
        }}
        initialValues={editingJob ?? prefillValues}
        onSave={handleSave}
      />

      <RunResultDialog
        run={viewingRun}
        showExecutionLog
        jobName={
          viewingRun
            ? jobs.find((j) => j.id === viewingRun.jobId)?.name
            : undefined
        }
        onOpenChange={(open) => !open && setViewingRunId(null)}
        onCancelRun={handleCancelRun}
        onRetryRun={(jobId) => {
          void handleRun(jobId, true)
          setViewingRunId(null)
        }}
      />

      <AlertDialog
        open={deleteJobId !== null}
        onOpenChange={(open) => !open && !isDeletingJob && setDeleteJobId(null)}
      >
        <AlertDialogContent
          onCloseAutoFocus={(event) =>
            restoreFocus(event, deleteTrigger.current)
          }
        >
          <AlertDialogHeader>
            <AlertDialogTitle>删除定时任务</AlertDialogTitle>
            <AlertDialogDescription>
              确定删除“{jobToDelete?.name}”吗？该任务的全部运行历史也将被删除。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isDeletingJob}>取消</AlertDialogCancel>
            <AlertDialogAction
              disabled={isDeletingJob}
              onClick={(event) => {
                event.preventDefault()
                void confirmDelete()
              }}
              className="bg-rose-600 text-white hover:bg-rose-700"
            >
              删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={deleteRunId !== null}
        onOpenChange={(open) => !open && !isDeletingRun && setDeleteRunId(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除执行记录</AlertDialogTitle>
            <AlertDialogDescription>
              确定删除这条执行记录吗？删除后无法恢复，定时任务本身不会被删除。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isDeletingRun}>取消</AlertDialogCancel>
            <AlertDialogAction
              disabled={isDeletingRun}
              onClick={(event) => {
                event.preventDefault()
                void confirmDeleteRun()
              }}
            >
              删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </main>
  )
}
