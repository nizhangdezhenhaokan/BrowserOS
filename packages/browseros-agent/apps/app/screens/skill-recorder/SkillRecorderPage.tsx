import {
  CircleDashed,
  CirclePlay,
  Ellipsis,
  Inbox,
  Info,
  Pencil,
  Plus,
  Search,
  Trash2,
  TriangleAlert,
  Video,
} from 'lucide-react'
import { useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { toast } from 'sonner'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Dialog } from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { useAgentServerUrl } from '@/modules/browseros/agent-server-url.hooks'
import { openRecorderTab } from '@/modules/skill-recorder/browser-tab'
import { supportsEmbeddedBrowser } from '@/modules/skill-recorder/embedded-browser'
import './automation-center.css'
import {
  AgentBadges,
  AutomationTaskDetails,
  LinkAutomationSkillDialog,
} from './AutomationTaskDetails'
import {
  CreateAutomationTaskDialog,
  primaryButtonClass,
} from './AutomationTaskForm'
import {
  AUDIT_AGENT,
  type AutomationTask,
  type TaskFields,
  updateAutomationTasks,
  useAutomationTasks,
} from './automation-tasks'
import { EmbeddedRecorder } from './EmbeddedRecorder'

type TaskConfirmation = {
  type: 'record' | 'delete'
  task: AutomationTask
  open: boolean
}

export function SkillRecorderPage() {
  const [params, setParams] = useSearchParams()
  const { tasks, error: storageError } = useAutomationTasks()
  const taskId = params.get('task')
  const selectedTask = tasks.find(({ id }) => id === taskId)
  const [search, setSearch] = useState('')
  const [creating, setCreating] = useState(false)
  const [linking, setLinking] = useState(false)
  const [confirmation, setConfirmation] = useState<TaskConfirmation | null>(
    null,
  )
  const [deleting, setDeleting] = useState(false)
  const { baseUrl, error: serviceError } = useAgentServerUrl(5000)
  const [opening, setOpening] = useState(false)
  const [embedded, setEmbedded] = useState<{ taskId: string; url: string }>()
  const recording = embedded?.taskId === selectedTask?.id ? embedded : undefined
  const openingRecorder = useRef(false)
  const canRecord = !opening
  const taskToDelete =
    confirmation?.type === 'delete' ? confirmation.task : null

  async function openRecorder(task: AutomationTask) {
    if (openingRecorder.current) return
    openingRecorder.current = true
    setOpening(true)
    try {
      if (!task.url) throw new Error('请先填写并保存初始 URL。')
      if (supportsEmbeddedBrowser()) {
        setEmbedded({ taskId: task.id, url: task.url })
      } else {
        await openRecorderTab(task)
      }
    } catch (cause) {
      toast.error(
        cause instanceof Error ? cause.message : '无法打开录制器，请重试。',
      )
      // biome-ignore lint/suspicious/noConsole: 本地故障日志保留异常上下文。
      console.error('打开技能记录器失败', cause)
    } finally {
      openingRecorder.current = false
      setOpening(false)
    }
  }

  async function createTask(fields: TaskFields, record: boolean) {
    const task = { ...fields, id: crypto.randomUUID() }
    await updateAutomationTasks((current) => [task, ...current])
    setCreating(false)
    setParams({ task: task.id })
    if (record) void openRecorder(task)
  }

  function recordTask(task: AutomationTask) {
    if (task.recording || task.pendingRecording || task.skillId)
      setConfirmation({ type: 'record', task, open: true })
    else void openRecorder(task)
  }

  function closeConfirmation() {
    // 保留当前确认项，供弹窗播放退出动画。
    setConfirmation((current) =>
      current?.open ? { ...current, open: false } : current,
    )
  }

  async function confirmAction() {
    if (!confirmation?.open || deleting) return
    if (confirmation.type === 'record') {
      closeConfirmation()
      await openRecorder(confirmation.task)
      return
    }
    setDeleting(true)
    try {
      await updateAutomationTasks((current) =>
        current.filter(({ id }) => id !== confirmation.task.id),
      )
      closeConfirmation()
      toast.success('任务已删除。')
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : '无法删除任务。')
    } finally {
      setDeleting(false)
    }
  }

  const query = search.trim().toLocaleLowerCase()
  const visibleTasks = tasks.filter((task) =>
    [
      task.name,
      task.description,
      ...(task.agent === 'audit' ? [AUDIT_AGENT, task.department] : []),
    ].some((value) => value.toLocaleLowerCase().includes(query)),
  )

  return (
    <main
      className={cn(
        'bg-slate-100 p-4 dark:bg-slate-950',
        recording
          ? 'flex h-dvh min-h-96 flex-col gap-2.5'
          : 'min-h-screen space-y-2.5',
      )}
    >
      {(storageError || serviceError) && (
        <p
          role="alert"
          className="wrap-anywhere shrink-0 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-rose-800 text-xs dark:border-rose-900 dark:bg-rose-950 dark:text-rose-200"
        >
          {storageError ?? serviceError?.message}
        </p>
      )}
      {selectedTask ? (
        <AutomationTaskDetails
          key={selectedTask.id}
          task={selectedTask}
          baseUrl={baseUrl}
          canRecord={canRecord}
          opening={opening}
          onRecord={() => recordTask(selectedTask)}
          onLinkSkill={() => setLinking(true)}
          recordingArea={
            recording && (
              <EmbeddedRecorder
                taskId={selectedTask.id}
                taskName={selectedTask.name}
                initialUrl={recording.url}
                onClose={() => setEmbedded(undefined)}
              />
            )
          }
          onCloseRecording={() => setEmbedded(undefined)}
        />
      ) : (
        <>
          <header className="px-1">
            <h1 className="font-bold text-slate-800 text-sm dark:text-slate-100">
              浏览器自动化中心
            </h1>
          </header>
          <div className="flex flex-wrap items-center justify-between gap-3 px-1 pt-0.5">
            <div className="relative w-full sm:w-96">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute top-2 left-2.5 size-3.5 text-slate-400"
              />
              <Input
                type="search"
                aria-label="搜索自动化任务"
                placeholder="搜索任务名称 / 描述 / 关联智能体 / 所属专业…"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                className="h-[30px] rounded-lg border-slate-200 bg-white pl-8 text-slate-700 text-xs shadow-2xs focus:border-blue-500 focus:shadow-none focus-visible:border-blue-500 focus-visible:ring-0 md:text-xs dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 dark:focus:border-blue-500"
              />
            </div>
            <Button
              type="button"
              size="sm"
              className={primaryButtonClass}
              disabled={!!storageError}
              onClick={() => setCreating(true)}
            >
              <Plus aria-hidden="true" className="size-3.5" />
              创建自动化任务
            </Button>
          </div>
          {taskId && (
            <p role="status" className="px-1 text-muted-foreground text-xs">
              找不到所选任务。
            </p>
          )}
          {visibleTasks.length ? (
            <div className="grid gap-4 min-[1201px]:grid-cols-3 min-[769px]:grid-cols-2">
              {visibleTasks.map((task) => (
                <AutomationTaskCard
                  key={task.id}
                  task={task}
                  canRecord={canRecord}
                  onRecord={() => {
                    setParams({ task: task.id })
                    recordTask(task)
                  }}
                  onDelete={() =>
                    setConfirmation({ type: 'delete', task, open: true })
                  }
                />
              ))}
            </div>
          ) : (
            <div
              role="status"
              className="flex flex-col items-center gap-2 py-16 text-slate-500 text-xs dark:text-slate-400"
            >
              <Inbox
                aria-hidden="true"
                className="size-9 text-slate-400 dark:text-slate-600"
              />
              {query ? '暂无匹配的自动化任务' : '暂无自动化任务'}
            </div>
          )}
        </>
      )}

      <Dialog open={creating} onOpenChange={setCreating}>
        {creating && (
          <CreateAutomationTaskDialog
            canRecord={canRecord}
            onClose={() => setCreating(false)}
            onCreate={createTask}
          />
        )}
      </Dialog>
      <Dialog open={linking && !!selectedTask} onOpenChange={setLinking}>
        {linking && selectedTask && (
          <LinkAutomationSkillDialog
            key={selectedTask.id}
            task={selectedTask}
            onClose={() => setLinking(false)}
          />
        )}
      </Dialog>
      <AlertDialog
        open={confirmation?.open ?? false}
        onOpenChange={(open) => !open && !deleting && closeConfirmation()}
      >
        <AlertDialogContent
          className={cn(
            'w-[calc(100%-2rem)] gap-4 rounded-2xl border-slate-200 bg-white p-5 shadow-2xl dark:border-slate-800 dark:bg-slate-900',
            taskToDelete ? 'max-w-sm sm:max-w-sm' : 'max-w-md sm:max-w-md',
          )}
        >
          <AlertDialogHeader className="flex-row items-center gap-3 text-left">
            <div
              className={cn(
                'grid shrink-0 place-items-center rounded-full',
                taskToDelete
                  ? 'size-9 bg-rose-50 text-rose-600 dark:bg-rose-950 dark:text-rose-400'
                  : 'size-10 border border-amber-200/60 bg-amber-50 text-amber-600 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-400',
              )}
            >
              <TriangleAlert aria-hidden="true" className="size-5" />
            </div>
            <div className="min-w-0">
              <AlertDialogTitle className="font-bold text-slate-800 text-sm dark:text-slate-100">
                {taskToDelete ? '确认删除该自动化任务？' : '确认重新录制任务？'}
              </AlertDialogTitle>
              <AlertDialogDescription className="mt-0.5 text-slate-500 text-xs dark:text-slate-400">
                {taskToDelete
                  ? '删除后无法恢复。'
                  : '当前任务已包含已生成的自动化脚本与动作流水。'}
              </AlertDialogDescription>
            </div>
          </AlertDialogHeader>
          {taskToDelete ? (
            <p
              className="min-w-0 truncate rounded-lg border border-slate-100 bg-slate-50 p-2.5 font-medium text-slate-700 text-xs dark:border-slate-800 dark:bg-slate-950 dark:text-slate-200"
              title={`任务：${taskToDelete.name}`}
            >
              任务：{taskToDelete.name}
            </p>
          ) : (
            <div className="space-y-1 rounded-xl border border-amber-200/80 bg-amber-50/70 p-3 text-amber-800 text-xs leading-relaxed dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-200">
              <div className="flex items-center gap-1 font-semibold">
                <Info
                  aria-hidden="true"
                  className="size-3.5 text-amber-600 dark:text-amber-400"
                />
                <span>操作覆盖提示</span>
              </div>
              <p className="text-[11.5px] text-amber-700 dark:text-amber-300">
                重新录制将会覆盖原有的任务脚本与动作流水。点击【确认重新录制】后将开启录制视窗，在录制视窗中点击【生成自动化任务】后才会真正更新覆盖。
              </p>
            </div>
          )}
          <AlertDialogFooter
            className={cn(
              'flex-row justify-end pt-1',
              !taskToDelete &&
                'items-center border-slate-100 border-t dark:border-slate-800',
            )}
          >
            <AlertDialogCancel
              className="h-[30px] rounded-lg border-slate-200 bg-white px-3.5 text-slate-600 text-xs shadow-none hover:bg-slate-100 hover:text-slate-800 focus-visible:border-blue-500 focus-visible:ring-0 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:focus-visible:border-blue-500 dark:hover:bg-slate-800 dark:hover:text-slate-100"
              disabled={deleting}
            >
              取消
            </AlertDialogCancel>
            <Button
              type="button"
              size="sm"
              className={cn(
                'h-[30px] rounded-lg px-4 font-semibold text-white text-xs shadow-2xs focus-visible:outline-1 focus-visible:outline-blue-500 focus-visible:outline-solid focus-visible:ring-0 active:scale-95',
                taskToDelete
                  ? 'bg-rose-600 hover:bg-rose-700'
                  : 'bg-amber-600 hover:bg-amber-700',
              )}
              disabled={
                deleting || (confirmation?.type === 'record' && !canRecord)
              }
              onClick={() => void confirmAction()}
            >
              {taskToDelete ? '确认删除' : '确认重新录制'}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </main>
  )
}

function AutomationTaskCard({
  task,
  canRecord,
  onRecord,
  onDelete,
}: {
  task: AutomationTask
  canRecord: boolean
  onRecord: () => void
  onDelete: () => void
}) {
  const recorded = !!(task.recording || task.pendingRecording || task.skillId)
  const Icon = recorded ? CirclePlay : CircleDashed
  const to = { pathname: '/skill-recorder', search: `?task=${task.id}` }

  return (
    <article className="group relative flex min-h-[154px] min-w-0 flex-col justify-between gap-2 rounded-[13px] border border-[#e4e9f0] bg-white px-[18px] py-4 shadow-[0_2px_8px_rgba(15,23,42,.03)] transition-shadow hover:border-blue-200 hover:shadow-md dark:border-slate-800 dark:bg-slate-900 dark:hover:border-blue-800">
      <div className="min-w-0 space-y-2 pr-7">
        <div className="flex min-w-0 items-center gap-2.5">
          <div
            className={cn(
              'grid size-8 shrink-0 place-items-center rounded-lg',
              recorded
                ? 'bg-blue-50 text-blue-600 dark:bg-blue-950 dark:text-blue-400'
                : 'bg-amber-50 text-amber-700 dark:bg-amber-950 dark:text-amber-400',
            )}
          >
            <Icon aria-hidden="true" className="size-4" />
          </div>
          <h2 className="min-w-0 truncate font-bold text-[13.5px] text-slate-800 dark:text-slate-100">
            <Link
              to={to}
              className="after:absolute after:inset-0 after:rounded-[13px] hover:text-blue-700 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-blue-600 dark:hover:text-blue-400"
            >
              {task.name}
            </Link>
          </h2>
          <span
            className={cn(
              'inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 font-medium text-[10px]',
              recorded
                ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                : 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-300',
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                'size-1.5 rounded-full',
                recorded ? 'bg-emerald-500' : 'bg-amber-500',
              )}
            />
            {recorded ? '已录制' : '未录制'}
          </span>
        </div>
        <p className="wrap-anywhere line-clamp-2 pl-10.5 text-slate-500 text-xs leading-relaxed dark:text-slate-400">
          {task.description}
        </p>
      </div>
      {task.agent === 'audit' && <AgentBadges task={task} />}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={`${task.name}更多操作`}
            className="absolute top-2.5 right-2.5 z-10 size-7 rounded-lg text-slate-500"
          >
            <Ellipsis aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-36 rounded-lg">
          <DropdownMenuItem asChild className="text-xs">
            <Link to={to}>
              <Pencil aria-hidden="true" className="text-blue-600" />
              编辑
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!canRecord}
            onSelect={onRecord}
            className="text-xs"
          >
            <Video aria-hidden="true" className="text-rose-600" />
            {recorded ? '重新录制' : '开启录制'}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            onSelect={onDelete}
            className="text-xs"
          >
            <Trash2 aria-hidden="true" />
            删除
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </article>
  )
}
