import { type FC, useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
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
  const { jobRuns, cancelJobRun, removeJobRun } = useScheduledJobRuns()

  const [selectedTab, setSelectedTab] = useState<string | null>(null)
  // Derived rather than set from an effect, so it settles when the history
  // arrives instead of on whatever a single mount-time read happened to see.
  const activeTab = selectedTab ?? (jobRuns.length > 0 ? 'results' : 'tasks')
  const [isDialogOpen, setIsDialogOpen] = useState(false)
  const [editingJob, setEditingJob] = useState<ScheduledJob | null>(null)
  const [deleteJobId, setDeleteJobId] = useState<string | null>(null)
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
      setSelectedTab('tasks')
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
    setSelectedTab('tasks')
    setIsDialogOpen(true)
    setSearchParams({}, { replace: true })
  }, [searchParams, setSearchParams, jobs, isLoading, isUnavailable])

  const handleAdd = () => {
    setEditingJob(null)
    setPrefillValues(null)
    setIsDialogOpen(true)
  }

  const handleEdit = (job: ScheduledJob) => {
    setPrefillValues(null)
    setEditingJob(job)
    setIsDialogOpen(true)
  }

  const handleDelete = (jobId: string) => {
    setDeleteJobId(jobId)
  }

  const confirmDelete = async () => {
    if (deleteJobId) {
      await removeJob(deleteJobId)
      setDeleteJobId(null)
      track(SCHEDULED_TASK_DELETED_EVENT)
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
      setSelectedTab('tasks')
      track(NEW_SCHEDULED_TASK_CREATED_EVENT, {
        scheduleType: data.scheduleType,
        interval: data.scheduleInterval,
        time: data.scheduleTime,
      })
    }
  }

  const handleToggle = async (jobId: string, enabled: boolean) => {
    await toggleJob(jobId, enabled)
    track(SCHEDULED_TASK_TOGGLED_EVENT)
  }

  const handleRun = async (jobId: string) => {
    await runJob(jobId)
    track(SCHEDULED_TASK_TESTED_EVENT)
  }

  const handleCancelRun = async (runId: string) => {
    await cancelJobRun(runId)
    track(SCHEDULED_TASK_CANCELLED_EVENT)
  }

  const handleRetryRun = async (jobId: string) => {
    await runJob(jobId)
    track(SCHEDULED_TASK_RETRIED_EVENT)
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
    <div className="fade-in slide-in-from-bottom-5 animate-in space-y-6 duration-500">
      <ScheduledTasksHeader onAddClick={handleAdd} />
      <Link
        to="/scheduled/native"
        className="inline-block text-primary text-sm hover:underline"
      >
        查看原生任务
      </Link>

      <Tabs value={activeTab} onValueChange={setSelectedTab}>
        <TabsList>
          <TabsTrigger value="results">运行结果</TabsTrigger>
          <TabsTrigger value="tasks">定时任务</TabsTrigger>
        </TabsList>

        <TabsContent value="results">
          <ScheduledTaskResults
            onViewRun={handleViewRun}
            onCancelRun={handleCancelRun}
            onRetryRun={handleRetryRun}
            onDeleteRun={setDeleteRunId}
          />
        </TabsContent>

        <TabsContent value="tasks">
          <ScheduledTasksList
            jobs={jobs}
            onEdit={handleEdit}
            onDelete={handleDelete}
            onToggle={handleToggle}
            onRun={handleRun}
            onViewRun={handleViewRun}
            onCancelRun={handleCancelRun}
            onRetryRun={handleRetryRun}
          />
        </TabsContent>
      </Tabs>

      <NewScheduledTaskDialog
        open={isDialogOpen}
        onOpenChange={(open) => {
          setIsDialogOpen(open)
          if (!open) setPrefillValues(null)
        }}
        initialValues={editingJob ?? prefillValues}
        onSave={handleSave}
      />

      <RunResultDialog
        run={viewingRun}
        jobName={
          viewingRun
            ? jobs.find((j) => j.id === viewingRun.jobId)?.name
            : undefined
        }
        onOpenChange={(open) => !open && setViewingRunId(null)}
        onCancelRun={handleCancelRun}
        onRetryRun={(jobId) => {
          handleRetryRun(jobId)
          setViewingRunId(null)
        }}
      />

      <AlertDialog
        open={deleteJobId !== null}
        onOpenChange={(open) => !open && setDeleteJobId(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除定时任务</AlertDialogTitle>
            <AlertDialogDescription>
              确定删除“{jobToDelete?.name}”吗？该任务的全部运行历史也将被删除。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={confirmDelete}>删除</AlertDialogAction>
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
    </div>
  )
}
