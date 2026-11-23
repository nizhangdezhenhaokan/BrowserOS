import { useQuery } from '@tanstack/react-query'
import {
  ArrowLeft,
  Bot,
  ExternalLink,
  FileClock,
  FileText,
  FolderTree,
  Link2,
  Loader2,
  Save,
  SlidersHorizontal,
  Terminal,
  Video,
} from 'lucide-react'
import { type FormEvent, useId, useState } from 'react'
import { Link } from 'react-router'
import { Button } from '@/components/ui/button'
import {
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import {
  requestSkills,
  SKILLS_QUERY_KEY,
  type Skill,
} from '@/modules/skills/skills.api'
import { useSkillCatalog } from '@/modules/skills/use-skill-catalog'
import { AutomationTaskFields, primaryButtonClass } from './AutomationTaskForm'
import {
  AUDIT_AGENT,
  type AutomationTask,
  editAutomationTask,
  readTaskForm,
} from './automation-tasks'

const panelClass =
  'rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900'

const views = [
  { id: 'document', label: '任务说明', icon: FileText, color: 'text-blue-600' },
  { id: 'steps', label: '操作步骤', icon: Terminal, color: 'text-emerald-600' },
  { id: 'agent', label: '关联智能体', icon: Bot, color: 'text-violet-600' },
] as const

function readSteps(markdown: string) {
  const match =
    /^##\s+(?:(?:\d+[.、]\s*)?(?:操作步骤|执行步骤|任务步骤|步骤)|Steps|Procedure)\s*$/imu.exec(
      markdown,
    )
  if (!match) return ''
  return markdown
    .slice(match.index + match[0].length)
    .split(/^#{1,2}\s/mu, 1)[0]
    .trim()
}

export function AutomationTaskDetails({
  task,
  baseUrl,
  canRecord,
  opening,
  onRecord,
  onLinkSkill,
}: {
  task: AutomationTask
  baseUrl: string | undefined
  canRecord: boolean
  opening: boolean
  onRecord: () => void
  onLinkSkill: () => void
}) {
  const formId = useId()
  const [view, setView] = useState<(typeof views)[number]['id']>('document')
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>(
    'idle',
  )
  const [error, setError] = useState('')
  const { skillId } = task
  const linkedSkill = useQuery({
    queryKey: [SKILLS_QUERY_KEY, baseUrl, 'automation-task', skillId],
    enabled: !!baseUrl && !!skillId,
    queryFn: ({ signal }) =>
      requestSkills<Skill>(
        baseUrl,
        `/${encodeURIComponent(skillId ?? '')}`,
        'GET',
        undefined,
        signal,
      ),
    retry: false,
  })

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setSaveState('saving')
    setError('')
    try {
      await editAutomationTask(task.id, readTaskForm(event.currentTarget))
      setSaveState('saved')
    } catch (cause) {
      setSaveState('idle')
      setError(cause instanceof Error ? cause.message : '无法保存任务。')
    }
  }

  function showSkill() {
    if (!baseUrl) return <p role="status">正在连接技能服务…</p>
    if (linkedSkill.isPending) return <p role="status">正在读取录制结果…</p>
    if (linkedSkill.isError)
      return (
        <p role="alert" className="text-destructive">
          {linkedSkill.error.message}
        </p>
      )
    const content = linkedSkill.data.content ?? ''
    if (view === 'steps') {
      return (
        <pre className="wrap-anywhere max-h-[480px] min-h-64 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-950 p-4 font-mono text-slate-200 text-xs leading-relaxed">
          {readSteps(content) || '技能文档中没有单独的操作步骤章节。'}
        </pre>
      )
    }
    return (
      <pre className="wrap-anywhere max-h-[480px] min-h-64 overflow-auto whitespace-pre-wrap rounded-lg bg-slate-50 p-4 font-mono text-slate-700 text-xs leading-relaxed dark:bg-slate-950 dark:text-slate-200">
        {content}
      </pre>
    )
  }

  return (
    <div className="space-y-3.5">
      <header
        className={cn(
          panelClass,
          'flex flex-wrap items-center justify-between gap-3 px-4 py-2.5',
        )}
      >
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <Button
            asChild
            size="sm"
            variant="secondary"
            className="h-[30px] rounded-lg text-xs"
          >
            <Link to="/skill-recorder">
              <ArrowLeft aria-hidden="true" />
              返回任务列表
            </Link>
          </Button>
          <h1 className="wrap-anywhere font-bold text-slate-800 text-sm dark:text-slate-100">
            {task.name}
          </h1>
          {task.agent === 'audit' && <AgentBadges task={task} />}
        </div>
        <div className="flex gap-2">
          <Button
            type="button"
            size="sm"
            disabled={!canRecord}
            onClick={onRecord}
            className="h-[30px] rounded-lg bg-rose-600 text-white text-xs [--ring:#e11d48] hover:bg-rose-700"
          >
            {opening ? (
              <Loader2 aria-hidden="true" className="animate-spin" />
            ) : (
              <Video aria-hidden="true" />
            )}
            {opening ? '正在打开…' : skillId ? '重新录制' : '开始录制'}
          </Button>
          <Button
            type="submit"
            form={formId}
            size="sm"
            disabled={saveState === 'saving'}
            className={primaryButtonClass}
          >
            <Save aria-hidden="true" />
            保存
          </Button>
        </div>
      </header>

      <div className="grid items-start gap-4 lg:grid-cols-3">
        <section
          className={cn(panelClass, 'min-w-0 space-y-3.5 p-5')}
          aria-label="基本任务信息"
        >
          <h2 className="flex items-center gap-1.5 border-slate-100 border-b pb-2 font-bold text-slate-800 text-xs dark:border-slate-800 dark:text-slate-100">
            <SlidersHorizontal
              aria-hidden="true"
              className="size-3.5 text-blue-600"
            />
            基本任务信息
          </h2>
          <form
            id={formId}
            onSubmit={(event) => void save(event)}
            onChange={() => setSaveState('idle')}
          >
            <fieldset disabled={saveState === 'saving'}>
              <AutomationTaskFields task={task} />
            </fieldset>
          </form>
          {task.url && (
            <a
              href={task.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 font-medium text-blue-700 text-xs hover:underline dark:text-blue-400"
            >
              打开初始地址
              <ExternalLink aria-hidden="true" className="size-3" />
            </a>
          )}
          {saveState === 'saved' && (
            <p
              role="status"
              className="text-emerald-700 text-xs dark:text-emerald-400"
            >
              任务已保存。
            </p>
          )}
          {error && (
            <p role="alert" className="wrap-anywhere text-destructive text-xs">
              {error}
            </p>
          )}
        </section>

        {skillId ? (
          <div className="min-w-0 space-y-3.5 lg:col-span-2">
            <section
              className={cn(panelClass, 'space-y-2.5 p-4')}
              aria-label="自动化任务"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-slate-100 border-b pb-2 dark:border-slate-800">
                <h2 className="flex items-center gap-1.5 font-bold text-slate-800 text-sm dark:text-slate-100">
                  <FolderTree
                    aria-hidden="true"
                    className="size-4 text-blue-600"
                  />
                  自动化任务
                </h2>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-[30px] rounded-lg text-xs"
                  onClick={onLinkSkill}
                >
                  <Link2 aria-hidden="true" />
                  更换关联技能
                </Button>
              </div>
              <div className="space-y-1 rounded-xl border border-slate-200 bg-slate-50 p-1.5 dark:border-slate-700 dark:bg-slate-950">
                {views.map(({ id, label, icon: Icon, color }) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={view === id}
                    onClick={() => setView(id)}
                    className={cn(
                      'flex w-full cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-left text-xs hover:bg-white dark:hover:bg-slate-900',
                      view === id
                        ? 'border-blue-200 bg-white font-bold text-blue-700 dark:border-blue-900 dark:bg-slate-900 dark:text-blue-300'
                        : 'border-transparent text-slate-700 dark:text-slate-300',
                    )}
                  >
                    <Icon aria-hidden="true" className={cn('size-4', color)} />
                    {label}
                  </button>
                ))}
              </div>
            </section>
            <section
              aria-label={views.find(({ id }) => id === view)?.label}
              className={cn(
                panelClass,
                'p-4 text-slate-600 text-xs dark:text-slate-300',
              )}
            >
              {view === 'agent' ? (
                task.agent === 'audit' ? (
                  <AgentBadges task={task} />
                ) : (
                  <p>尚未关联智能体。</p>
                )
              ) : (
                showSkill()
              )}
            </section>
          </div>
        ) : (
          <section
            aria-label="录制结果"
            className={cn(
              panelClass,
              'flex min-h-64 flex-col items-center justify-center gap-3 p-8 text-center lg:col-span-2 lg:min-h-[460px]',
            )}
          >
            <div className="grid size-12 place-items-center rounded-2xl border border-slate-200 bg-slate-50 text-slate-400 dark:border-slate-700 dark:bg-slate-950">
              <FileClock aria-hidden="true" className="size-6" />
            </div>
            <h2 className="font-bold text-slate-700 text-sm dark:text-slate-200">
              暂无自动化任务数据
            </h2>
            <p className="max-w-sm text-slate-500 text-xs leading-relaxed dark:text-slate-400">
              当前任务尚未录制动作脚本。请点击右上角【开始录制】启动独立浏览器录制器生成自动化任务。
            </p>
          </section>
        )}
      </div>
    </div>
  )
}

export function AgentBadges({ task }: { task: AutomationTask }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
      <span className="inline-flex items-center gap-1 rounded-md border border-blue-100 bg-blue-50 px-2 py-0.5 text-blue-700 dark:border-blue-900 dark:bg-blue-950 dark:text-blue-300">
        <Bot aria-hidden="true" className="size-3" />
        {AUDIT_AGENT}
      </span>
      <span className="rounded-md border border-slate-200 bg-slate-100 px-2 py-0.5 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
        {task.department}
      </span>
    </div>
  )
}

export function LinkAutomationSkillDialog({
  task,
  onClose,
}: {
  task: AutomationTask
  onClose: () => void
}) {
  const { catalog, isResolvingServer } = useSkillCatalog(true)
  const [skillId, setSkillId] = useState(task.skillId ?? '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const skills = catalog.data?.skills ?? []
  const loading = isResolvingServer || catalog.isPending

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!skills.some((skill) => skill.id === skillId)) return
    setSaving(true)
    setError('')
    try {
      await editAutomationTask(task.id, { skillId })
      onClose()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '无法关联技能。')
      setSaving(false)
    }
  }

  return (
    <DialogContent className="rounded-xl border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
      <DialogTitle className="font-bold text-sm">关联已保存技能</DialogTitle>
      <DialogDescription className="text-xs">
        从技能中心选择录制器保存的技能。
      </DialogDescription>
      <form onSubmit={(event) => void submit(event)} className="space-y-4">
        <label className="block space-y-1 text-xs">
          <span>技能</span>
          <select
            value={skillId}
            onChange={(event) => setSkillId(event.target.value)}
            required
            disabled={loading || !skills.length || saving}
            className="block h-8 w-full rounded-lg border border-slate-200 bg-white px-2 dark:border-slate-700 dark:bg-slate-950"
          >
            <option value="">{loading ? '正在加载技能…' : '请选择技能'}</option>
            {skills.map((skill) => (
              <option key={skill.id} value={skill.id}>
                {skill.name}
              </option>
            ))}
          </select>
        </label>
        {!loading && !catalog.isError && !skills.length && (
          <p role="status" className="text-muted-foreground text-xs">
            技能中心暂无已保存的技能。
          </p>
        )}
        {(error || catalog.error) && (
          <p role="alert" className="wrap-anywhere text-destructive text-xs">
            {error || catalog.error?.message}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-[30px] rounded-lg text-xs"
            disabled={loading || saving || catalog.isFetching}
            onClick={() => void catalog.refetch()}
          >
            刷新技能
          </Button>
          <Button
            type="submit"
            size="sm"
            className={primaryButtonClass}
            disabled={saving || !skills.some((skill) => skill.id === skillId)}
          >
            确认关联
          </Button>
        </div>
      </form>
    </DialogContent>
  )
}
