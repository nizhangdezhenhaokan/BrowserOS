import type { RecorderPanelEvent } from '@browseros/shared/schemas/recorded-replay'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Activity,
  Bot,
  FileText,
  FolderTree,
  Link2,
  Loader2,
  Play,
  Square,
  Tag,
  Terminal,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import { cn } from '@/lib/utils'
import {
  executeAutomationTask,
  requestRecordingAnalysis,
} from '@/modules/skill-recorder/client'
import {
  formatElapsed,
  operationDescription,
  recordingEventsForDisplay,
} from '@/modules/skill-recorder/recording-events'
import {
  requestSkills,
  SKILLS_QUERY_KEY,
  type Skill,
} from '@/modules/skills/skills.api'
import {
  AUDIT_AGENT,
  type AutomationTask,
  publishAutomationTaskRecording,
} from './automation-tasks'

const cardClass =
  'min-w-0 rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900'
const documentClass =
  'min-h-[300px] max-h-[480px] overflow-auto whitespace-pre-wrap rounded-xl border border-slate-200 bg-slate-50 p-4 font-mono text-[11px] text-slate-700 leading-relaxed [overflow-wrap:anywhere] dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200'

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
  return match
    ? markdown
        .slice(match.index + match[0].length)
        .split(/^#{1,2}\s/mu, 1)[0]
        .trim()
    : ''
}

const analysisProgress = {
  analyzing: { value: 30, label: '正在分析录制内容…' },
  building: { value: 80, label: '正在生成 SKILL.md…' },
  canceling: { value: 5, label: '正在恢复生成流程…' },
}

function RecordedTaskDocument({
  sessionId,
  taskId,
  taskName,
  baseUrl,
  hidden,
  pending,
}: {
  sessionId: string
  taskId: string
  taskName: string
  baseUrl?: string
  hidden: boolean
  pending?: boolean
}) {
  const navigate = useNavigate()
  const client = useQueryClient()
  const queryKey = ['automation-task-analysis', baseUrl, sessionId]
  const query = useQuery({
    queryKey,
    enabled: !!baseUrl,
    queryFn: async ({ signal }) => {
      if (!baseUrl) throw new Error('本地服务尚未连接。')
      const status = await requestRecordingAnalysis(
        baseUrl,
        { sessionId, action: 'status' },
        signal,
      )
      const result =
        status.phase === 'idle'
          ? await requestRecordingAnalysis(
              baseUrl,
              { sessionId, action: 'start' },
              signal,
            )
          : status
      if (pending && result.phase === 'ready') {
        await publishAutomationTaskRecording(taskId, sessionId)
      }
      return result
    },
    retry: false,
    refetchInterval: ({ state }) => {
      const phase = state.data?.phase
      return phase && phase in analysisProgress ? 1_000 : false
    },
  })
  const retry = useMutation({
    mutationFn: async () => {
      if (!baseUrl) throw new Error('本地服务尚未连接。')
      await client.cancelQueries({ queryKey })
      const result = await requestRecordingAnalysis(baseUrl, {
        sessionId,
        action: 'start',
      })
      if (pending && result.phase === 'ready') {
        await publishAutomationTaskRecording(taskId, sessionId)
      }
      return result
    },
    onSuccess: (status) => client.setQueryData(queryKey, status),
  })
  const execution = useMutation({
    mutationFn: async () => {
      if (!baseUrl) throw new Error('本地服务尚未连接。')
      return executeAutomationTask(baseUrl, { sessionId, taskName })
    },
    onSuccess: ({ conversationId }) => {
      navigate(
        `/home/chat?${new URLSearchParams({ conversationId, run: 'automation' })}`,
      )
    },
  })
  const status = query.data
  const phase = status?.phase
  const error =
    retry.error?.message ??
    query.error?.message ??
    (status?.phase === 'failed' ? status.error : undefined)
  const progress =
    phase && phase !== 'ready' && phase !== 'failed' && phase !== 'idle'
      ? analysisProgress[phase]
      : {
          value: baseUrl ? 5 : 0,
          label: baseUrl ? '正在准备录制分析…' : '正在连接本地服务…',
        }

  if (status?.phase === 'ready') {
    return (
      <section
        className={cn(cardClass, 'space-y-3 text-xs')}
        aria-label="任务说明"
        hidden={hidden}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold text-slate-800 dark:text-slate-200">
            SKILL.md
          </h3>
          <Button
            type="button"
            size="sm"
            className="h-[30px] rounded-lg bg-blue-600 text-white text-xs hover:bg-blue-700"
            disabled={!baseUrl || pending || execution.isPending}
            onClick={() => execution.mutate()}
          >
            {execution.isPending ? (
              <Loader2 aria-hidden="true" className="animate-spin" />
            ) : (
              <Play aria-hidden="true" />
            )}
            {execution.isPending ? '正在启动执行…' : '执行自动化任务'}
          </Button>
        </div>
        {status.replayError && (
          <p className="wrap-anywhere rounded-lg bg-amber-50 p-2.5 text-amber-800 dark:bg-amber-950 dark:text-amber-300">
            {status.replayError}
          </p>
        )}
        {execution.error && (
          <p role="alert" className="wrap-anywhere text-destructive">
            {execution.error.message}
          </p>
        )}
        <pre className={documentClass}>{status.markdown}</pre>
      </section>
    )
  }

  const failed = error && !retry.isPending
  return (
    <section
      className={cn(
        cardClass,
        'flex min-h-64 flex-col items-center justify-center gap-4 p-6 text-center sm:p-8',
      )}
      aria-label="任务说明"
      hidden={hidden}
    >
      {failed ? (
        <>
          <h3 className="font-bold text-slate-800 text-sm dark:text-slate-100">
            自动生成失败
          </h3>
          <p role="alert" className="wrap-anywhere text-destructive text-xs">
            {error}
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-[30px] rounded-lg text-xs"
            disabled={!baseUrl}
            onClick={() => retry.mutate()}
          >
            重试生成
          </Button>
        </>
      ) : (
        <>
          <div className="grid size-14 shrink-0 place-items-center rounded-2xl border border-blue-100 bg-blue-50 text-blue-600 shadow-inner dark:border-blue-900 dark:bg-blue-950 dark:text-blue-300">
            <Loader2 aria-hidden="true" className="size-7 animate-spin" />
          </div>
          <div className="min-w-0 space-y-1">
            <h3 className="font-bold text-slate-800 text-sm dark:text-slate-100">
              正在生成自动化任务…
            </h3>
            <p className="max-w-md text-slate-500 text-xs leading-relaxed dark:text-slate-400">
              正在分析本次录制的网页操作并生成任务说明。
            </p>
          </div>
          <Progress
            aria-label="自动化任务生成进度"
            value={progress.value}
            className="max-w-sm bg-slate-100 shadow-inner dark:bg-slate-800 [&>[data-slot=progress-indicator]]:rounded-full [&>[data-slot=progress-indicator]]:bg-indigo-600 [&>[data-slot=progress-indicator]]:duration-300"
          />
          <p
            role="status"
            className="flex flex-wrap justify-center gap-x-2 gap-y-1 font-mono text-[11px] text-slate-500 dark:text-slate-400"
          >
            <span className="shrink-0 font-bold text-blue-600 dark:text-blue-300">
              {progress.value}%
            </span>
            <span
              aria-hidden="true"
              className="text-slate-300 dark:text-slate-700"
            >
              |
            </span>
            <span>{progress.label}</span>
          </p>
        </>
      )}
    </section>
  )
}

function RecordedSteps({ events }: { events: RecorderPanelEvent[] }) {
  const [position, setPosition] = useState(0)
  const [playing, setPlaying] = useState(false)
  const log = useRef<HTMLOListElement>(null)
  const finished = position >= events.length

  useEffect(() => {
    if (!playing || finished) return
    const timer = window.setTimeout(() => setPosition(position + 1), 180)
    return () => window.clearTimeout(timer)
  }, [finished, playing, position])

  useEffect(() => {
    if (log.current && position)
      log.current.scrollTop = log.current.scrollHeight
  }, [position])

  return (
    <section
      aria-label="操作步骤"
      className="min-w-0 space-y-3 rounded-xl border border-slate-800 bg-slate-950 p-4 font-mono text-[11px] text-slate-300 shadow-sm"
    >
      <div className="flex justify-end">
        <Button
          size="sm"
          type="button"
          className="h-7 rounded-lg bg-blue-600 text-white text-xs hover:bg-blue-700"
          title="按顺序展示录制操作"
          disabled={!events.length}
          onClick={() => {
            if (playing && !finished) {
              setPlaying(false)
              return
            }
            if (finished) setPosition(0)
            setPlaying(true)
          }}
        >
          {playing && !finished ? (
            <Square aria-hidden="true" />
          ) : (
            <Play aria-hidden="true" className="fill-current" />
          )}
          {playing && !finished ? '暂停回放' : '回放操作'}
        </Button>
      </div>
      <ol
        ref={log}
        className="max-h-[480px] min-h-[300px] space-y-1 overflow-auto [overflow-wrap:anywhere]"
      >
        {position === 0 && (
          <li className="pt-8 text-center text-slate-400">
            {events.length
              ? '点击右上角【回放操作】按顺序查看录制事件。'
              : '本次录制暂无网页操作。'}
          </li>
        )}
        {events.slice(0, position).map(
          ({ seq, t, operation }) =>
            operation && (
              <li key={seq} className="flex items-start gap-1.5">
                <span aria-hidden="true" className="select-none text-slate-500">
                  $
                </span>
                <span className="shrink-0 text-amber-400/90">
                  [{formatElapsed(t)}]
                </span>
                <strong className="shrink-0 text-teal-400">
                  [
                  {operation.action === 'download_file'
                    ? 'DOWNLOAD'
                    : operation.action.toUpperCase()}
                  ]
                </strong>
                <span className="min-w-0 whitespace-pre-wrap">
                  {operationDescription(operation)}
                </span>
              </li>
            ),
        )}
      </ol>
      <div
        aria-hidden="true"
        className="flex gap-1 border-slate-800 border-t pt-1.5 text-blue-400"
      >
        <span className="text-slate-500">$</span>
        <span className={playing && !finished ? 'animate-pulse' : undefined}>
          _
        </span>
      </div>
    </section>
  )
}

function AgentDetails({ task }: { task: AutomationTask }) {
  return (
    <section
      aria-label="关联智能体"
      className={cn(cardClass, 'space-y-3 text-xs')}
    >
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-[150px] flex-1 space-y-1 rounded-xl border border-blue-100 bg-blue-50/50 p-3 dark:border-blue-900 dark:bg-blue-950/40">
          <span className="block text-[11px] text-slate-500 dark:text-slate-400">
            智能体名称
          </span>
          <div className="flex items-center gap-1 font-bold text-slate-800 dark:text-slate-100">
            <Bot
              aria-hidden="true"
              className="size-3.5 shrink-0 text-slate-400"
            />
            {task.agent === 'audit' ? AUDIT_AGENT : '未关联'}
          </div>
        </div>
        <div className="min-w-[150px] flex-1 space-y-1 rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-950">
          <span className="block text-[11px] text-slate-500 dark:text-slate-400">
            所属专业领域
          </span>
          <div className="flex items-center gap-1 font-bold text-slate-800 dark:text-slate-100">
            <Tag
              aria-hidden="true"
              className="size-3.5 shrink-0 text-slate-400"
            />
            {task.agent === 'audit' ? task.department : '—'}
          </div>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-7 rounded-lg text-blue-700 text-xs"
          disabled
          title="未配置数据上传服务端 API 地址"
        >
          <Activity aria-hidden="true" className="size-3.5" />
          联通测试
        </Button>
      </div>
      <div className="space-y-1.5 rounded-xl border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-950">
        <span className="block text-[11px] text-slate-500 dark:text-slate-400">
          数据上传服务端 API 地址
        </span>
        <p className="rounded-lg border border-slate-200 bg-white p-2.5 font-mono text-[11px] text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
          未配置
        </p>
      </div>
    </section>
  )
}

export function AutomationTaskResult({
  task,
  baseUrl,
  onLinkSkill,
}: {
  task: AutomationTask
  baseUrl?: string
  onLinkSkill: () => void
}) {
  const [view, setView] = useState<(typeof views)[number]['id']>('document')
  const [showPrevious, setShowPrevious] = useState(false)
  const { skillId, recording, pendingRecording } = task
  const viewingPrevious = !!pendingRecording && showPrevious
  const latestRecording = pendingRecording ?? recording
  const selectedRecording = viewingPrevious ? recording : latestRecording
  const linkedSkill = useQuery({
    queryKey: [SKILLS_QUERY_KEY, baseUrl, 'automation-task', skillId],
    enabled: !selectedRecording && !!baseUrl && !!skillId,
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

  function content() {
    if (view === 'agent') return <AgentDetails task={task} />
    if (selectedRecording)
      return view === 'steps' ? (
        <RecordedSteps
          key={selectedRecording.sessionId}
          events={recordingEventsForDisplay(selectedRecording.events)}
        />
      ) : null
    const label = views.find(({ id }) => id === view)?.label
    return (
      <section className={cardClass} aria-label={label}>
        {linkedSkill.isError ? (
          <p role="alert" className="text-destructive text-xs">
            {linkedSkill.error.message}
          </p>
        ) : linkedSkill.data ? (
          <pre
            className={cn(
              documentClass,
              view === 'steps' &&
                'border-slate-800 bg-slate-950 text-slate-200',
            )}
          >
            {view === 'steps'
              ? readSteps(linkedSkill.data.content ?? '') ||
                '技能文档中没有单独的操作步骤章节。'
              : linkedSkill.data.content}
          </pre>
        ) : (
          <p role="status" className="text-slate-500 text-xs">
            {baseUrl ? '正在读取录制结果…' : '正在连接技能服务…'}
          </p>
        )}
      </section>
    )
  }

  return (
    <div className="min-w-0 space-y-4 lg:col-span-2">
      <section className={cn(cardClass, 'space-y-2.5')} aria-label="自动化任务">
        <div className="flex items-center justify-between gap-2 border-slate-100 border-b pb-2 dark:border-slate-800">
          <h2 className="flex items-center gap-1.5 font-bold text-slate-800 text-sm dark:text-slate-100">
            <FolderTree aria-hidden="true" className="size-4 text-blue-600" />
            自动化任务
          </h2>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {pendingRecording && (recording || skillId) && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-[30px] rounded-lg text-xs"
                onClick={() => {
                  setShowPrevious(!showPrevious)
                  setView('document')
                }}
              >
                {viewingPrevious ? '查看本次录制' : '查看上次结果'}
              </Button>
            )}
            {skillId && (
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
            )}
          </div>
        </div>
        <div className="space-y-1 rounded-xl border border-slate-200 bg-slate-50/90 p-1.5 dark:border-slate-700 dark:bg-slate-950">
          {views.map(({ id, label, icon: Icon, color }) => (
            <button
              key={id}
              type="button"
              aria-pressed={view === id}
              onClick={() => setView(id)}
              className={cn(
                'flex w-full cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2 text-left text-xs hover:bg-white dark:hover:bg-slate-900',
                view === id
                  ? 'border-blue-200 bg-white font-bold text-blue-700 shadow-sm dark:border-blue-900 dark:bg-slate-900 dark:text-blue-300'
                  : 'border-transparent text-slate-700 dark:text-slate-300',
              )}
            >
              <Icon aria-hidden="true" className={cn('size-4', color)} />
              {label}
            </button>
          ))}
        </div>
      </section>
      {latestRecording && (
        <RecordedTaskDocument
          sessionId={latestRecording.sessionId}
          taskId={task.id}
          taskName={task.name}
          pending={!!pendingRecording}
          baseUrl={baseUrl}
          hidden={view !== 'document' || viewingPrevious}
        />
      )}
      {viewingPrevious && recording && (
        <RecordedTaskDocument
          sessionId={recording.sessionId}
          taskId={task.id}
          taskName={task.name}
          baseUrl={baseUrl}
          hidden={view !== 'document'}
        />
      )}
      {content()}
    </div>
  )
}
