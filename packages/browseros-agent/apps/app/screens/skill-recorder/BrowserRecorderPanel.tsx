import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Crosshair,
  ListFilter,
  Loader2,
  Pause,
  Play,
  Square,
  WandSparkles,
} from 'lucide-react'
import { type ReactNode, useEffect, useRef, useState } from 'react'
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
import { useAgentServerUrl } from '@/modules/browseros/agent-server-url.hooks'
import {
  flushRecordingInput,
  focusedRecordingWindow,
  markRecordingPage,
  type RecorderTab,
  refreshRecordingSession,
  returnToAutomationTask,
} from '@/modules/skill-recorder/browser-tab'
import {
  commandRecorderPanel,
  type RecorderPanelAction,
  type RecorderPanelStatus,
} from '@/modules/skill-recorder/client'
import type { EmbeddedBrowser } from '@/modules/skill-recorder/embedded-browser'
import {
  replayMarkerKeys,
  replayMarkerShortcut,
} from '@/modules/skill-recorder/markers'
import {
  formatElapsed,
  operationDescription,
  recordingEventsForDisplay,
} from '@/modules/skill-recorder/recording-events'
import { primaryButtonClass } from './AutomationTaskForm'
import { saveAutomationTaskRecording } from './automation-tasks'

const markerActions = [
  {
    kind: 'detail',
    shortcut: replayMarkerKeys.detail,
    label: '捕获当前界面数据',
    Icon: Crosshair,
  },
  {
    kind: 'list',
    shortcut: replayMarkerKeys.list,
    label: '循环获取当前界面列表中的数据',
    Icon: ListFilter,
  },
] as const

const eventLabels: Record<string, string> = {
  'session.start': '开始录制',
  'session.stop': '结束录制',
  'video.start': '开始捕获窗口',
  'video.stop': '结束捕获窗口',
  'frame.captured': '记录画面',
  'browser.url': '网页导航',
  marker: '添加标记',
}

type PanelEvent = RecorderPanelStatus['events'][number]
function EventLogRow({ event }: { event: PanelEvent }) {
  const operation = event.operation
  const tag =
    operation?.action === 'download_file'
      ? 'DOWNLOAD'
      : operation?.action.toUpperCase()
  return (
    <li className="flex items-start gap-1.5 rounded px-1 py-0.5 text-slate-300 leading-relaxed hover:bg-slate-900/60">
      <span aria-hidden="true" className="shrink-0 select-none text-slate-500">
        $
      </span>
      <span className="shrink-0 select-none text-amber-400/90">
        [{formatElapsed(event.t)}]
      </span>
      {operation && (
        <span className="shrink-0 font-bold text-teal-400">[{tag}]</span>
      )}
      <span className="min-w-0 flex-1 whitespace-pre-wrap break-all">
        {operation
          ? operationDescription(operation)
          : (eventLabels[event.type] ?? event.type)}
      </span>
    </li>
  )
}

const pendingLabels: Partial<Record<RecorderPanelAction, string>> = {
  start: '正在启动录制…',
  pause: '正在暂停录制…',
  resume: '正在继续录制…',
  stop: '正在保存录制…',
}

function LiveElapsedTime({ startedAt }: { startedAt: number }) {
  const [elapsed, setElapsed] = useState(() => Date.now() - startedAt)

  useEffect(() => {
    let timeout: number
    const tick = () => {
      const elapsed = Math.max(0, Date.now() - startedAt)
      setElapsed(elapsed)
      timeout = window.setTimeout(tick, 1000 - (elapsed % 1000))
    }
    tick()
    return () => window.clearTimeout(timeout)
  }, [startedAt])

  return formatElapsed(elapsed)
}

function recorderStatusText(status?: RecorderPanelStatus, hasError = false) {
  if (!status) return hasError ? '录制器连接失败' : '正在连接录制器…'
  if (status.saving) return pendingLabels.stop
  if (status.paused) return '录制已暂停'
  if (status.recording) return '录制中'
  if (status.processing) return '正在处理录制'
  return status.canReview ? '录制已完成' : '未开始'
}

function RecorderReadout({
  status,
  pendingAction,
  submittedAt,
  hasError,
}: {
  status?: RecorderPanelStatus
  pendingAction?: RecorderPanelAction
  submittedAt: number
  hasError: boolean
}) {
  const startedAt = status?.startedAt
  const freezing = pendingAction === 'pause' || pendingAction === 'stop'
  const fallbackElapsed = status?.elapsedMs ?? status?.events.at(-1)?.t ?? 0
  const elapsed =
    freezing && startedAt != null ? submittedAt - startedAt : fallbackElapsed
  const dot =
    status?.paused || status?.saving || freezing
      ? 'bg-amber-500'
      : status?.recording
        ? 'bg-rose-500'
        : 'bg-slate-400'

  return (
    <div className="flex items-center justify-between gap-2 text-xs">
      <span className="flex items-center gap-2 font-semibold">
        <span aria-hidden="true" className={`size-2 rounded-full ${dot}`} />
        <span role="status">
          {(pendingAction && pendingLabels[pendingAction]) ||
            recorderStatusText(status, hasError)}
        </span>
      </span>
      <time className="font-mono tabular-nums">
        {startedAt == null || freezing || status?.saving ? (
          formatElapsed(elapsed)
        ) : (
          <LiveElapsedTime key={startedAt} startedAt={startedAt} />
        )}
      </time>
    </div>
  )
}

type RecorderSurface =
  | {
      tabId: number
      embedded?: undefined
      browserContent?: never
      onGenerated?: never
    }
  | {
      tabId?: never
      embedded: EmbeddedBrowser
      browserContent: ReactNode
      onGenerated: () => void
    }

function RecorderEventLog({
  status,
  embedded,
}: {
  status?: RecorderPanelStatus
  embedded: boolean
}) {
  const eventLog = useRef<HTMLOListElement>(null)
  const events = recordingEventsForDisplay(status?.events ?? [])
  const eventCount = status
    ? status.eventCount - (status.events.length - events.length)
    : 0
  const latestEvent = events.at(-1)
  useEffect(() => {
    const log = eventLog.current
    if (log && latestEvent) log.scrollTop = log.scrollHeight
  }, [latestEvent])

  return (
    <section
      aria-label="操作事件"
      className={`flex min-h-0 flex-col gap-2 p-3 ${embedded ? 'h-32 shrink-0' : 'flex-1'}`}
    >
      <div className="flex items-center justify-between gap-2 text-xs">
        <h2 className="font-bold">操作事件</h2>
        <span className="text-slate-500 dark:text-slate-400">
          {eventCount} 项操作
        </span>
      </div>
      <ol
        ref={eventLog}
        className="min-h-0 flex-1 space-y-1 overflow-y-auto rounded-xl bg-slate-950 p-2.5 font-mono text-[11px] text-slate-200 dark:border dark:border-slate-800"
      >
        {events.length ? (
          events.map((event) => <EventLogRow key={event.seq} event={event} />)
        ) : (
          <li className="text-slate-400">暂无录制事件</li>
        )}
      </ol>
    </section>
  )
}

function useRecorderControls(
  { panelId, tabId, initialUrl, embedded }: RecorderTab & RecorderSurface,
  baseUrl: string | undefined,
) {
  const client = useQueryClient()
  const connectedUrl = useRef<string | null>(null)
  const queryKey = ['browser-recorder-panel', baseUrl, panelId]
  const surface = embedded ?? {
    flush: () => flushRecordingInput(tabId),
    recordingWindow: () => focusedRecordingWindow(tabId, initialUrl),
    mark: (kind: (typeof markerActions)[number]['kind']) =>
      markRecordingPage(tabId, kind),
  }

  const command = useMutation({
    mutationFn: async (options: {
      action: RecorderPanelAction
      privacyAcknowledged?: boolean
    }) => {
      if (!baseUrl) throw new Error('本地服务尚未连接。')
      await client.cancelQueries({ queryKey })
      if (options.action === 'pause' || options.action === 'stop') {
        await surface.flush()
      }
      const window =
        options.action === 'start'
          ? await surface.recordingWindow(baseUrl)
          : undefined
      const status = await commandRecorderPanel(
        baseUrl,
        panelId,
        options.action,
        {
          ...options,
          window,
        },
      )
      if (embedded && status) {
        client.setQueryData(queryKey, status)
        await embedded.setRecordingStatus(baseUrl, status)
      }
      return status
    },
    onSuccess: (status, { action }) => {
      if (status) client.setQueryData(queryKey, status)
      if (
        !embedded &&
        status?.recording &&
        !status.paused &&
        (action === 'start' || action === 'resume')
      ) {
        void refreshRecordingSession(tabId).catch(() => undefined)
      }
    },
  })

  const connection = useQuery({
    queryKey,
    enabled: !!baseUrl,
    queryFn: async ({ signal }) => {
      if (!baseUrl) throw new Error('本地服务尚未连接。')
      embedded?.connect(baseUrl)
      const action = connectedUrl.current === baseUrl ? 'status' : 'connect'
      const status = await commandRecorderPanel(baseUrl, panelId, action, {
        signal,
      })
      if (!status) throw new Error('录制器未返回当前状态。')
      connectedUrl.current = baseUrl
      return status
    },
    retry: false,
    refetchOnWindowFocus: false,
    refetchInterval: (query) =>
      command.isPending || query.state.error ? false : 800,
  })
  const reconnect = () => {
    connectedUrl.current = null
    command.reset()
    void connection.refetch()
  }

  return { command, connection, mark: surface.mark.bind(surface), reconnect }
}

export function BrowserRecorderPanel(props: RecorderTab & RecorderSurface) {
  const {
    panelId,
    taskName,
    taskId,
    sourceTabId,
    tabId,
    embedded,
    browserContent,
    onGenerated,
  } = props
  const { baseUrl, error: serviceError } = useAgentServerUrl(5000)
  const { command, connection, mark, reconnect } = useRecorderControls(
    props,
    baseUrl,
  )
  const [privacyOpen, setPrivacyOpen] = useState(false)
  const status = connection.data
  const {
    mutate: markPage,
    isPending: markingPage,
    error: markerError,
  } = useMutation({ mutationFn: mark })
  const returnToTask = useMutation({
    mutationFn: async () => {
      if (!taskId) throw new Error('无法定位任务卡片，请从任务详情开始录制。')
      if (!baseUrl) throw new Error('本地服务尚未连接。')
      const status = await commandRecorderPanel(baseUrl, panelId, 'result')
      if (!status?.result) throw new Error('录制器未返回已保存的结果。')
      await saveAutomationTaskRecording(taskId, status.result)
      if (embedded) onGenerated()
      else await returnToAutomationTask(tabId, { taskId, sourceTabId })
    },
  })
  const error =
    returnToTask.error ??
    connection.error ??
    command.error ??
    (status?.recording ? markerError : null) ??
    serviceError
  const pendingAction = command.isPending
    ? command.variables?.action
    : undefined
  const saving = pendingAction === 'stop' || status?.saving
  const disabled =
    command.isPending || returnToTask.isPending || connection.isError || saving
  const changingRecording =
    pendingAction === 'start' ||
    pendingAction === 'pause' ||
    pendingAction === 'resume'
  const recording = status?.recording ?? false
  const paused = status?.paused ?? false
  const toggleLabel = paused ? '继续录制' : recording ? '暂停录制' : '开始录制'
  const ToggleIcon = recording && !paused ? Pause : Play
  const stopLabel = '停止录制并准备生成任务'
  const canMark = recording && !paused && !disabled && !markingPage

  useEffect(() => {
    if (!canMark) return
    const onKeyDown = (event: KeyboardEvent) => {
      const kind = replayMarkerShortcut(event)
      if (!kind || !event.isTrusted) return
      event.preventDefault()
      if (!event.repeat) markPage(kind)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [canMark, markPage])

  return (
    <section
      aria-label="技能录制器"
      className={`flex min-h-0 flex-col bg-white text-slate-800 dark:bg-slate-950 dark:text-slate-100 ${embedded ? 'overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800' : 'h-dvh'}`}
    >
      <header className="space-y-2 border-slate-200 border-b bg-slate-50 px-3 py-3 dark:border-slate-800 dark:bg-slate-900">
        <p
          className="truncate text-slate-500 text-xs dark:text-slate-400"
          title={taskName}
        >
          {taskName}
        </p>
        <RecorderReadout
          status={status}
          pendingAction={pendingAction}
          submittedAt={command.submittedAt}
          hasError={!!error}
        />
        <div
          className={
            embedded
              ? 'grid max-w-sm grid-cols-2 gap-2'
              : 'grid grid-cols-2 gap-2'
          }
        >
          <Button
            type="button"
            size="sm"
            className="h-[30px] rounded-lg bg-emerald-600 text-white [--ring:#059669] hover:bg-emerald-700 active:scale-95"
            aria-label={toggleLabel}
            title={toggleLabel}
            disabled={
              disabled ||
              !status ||
              (!recording && !!embedded && !embedded.active?.ready)
            }
            onClick={() => {
              if (recording) {
                command.mutate({ action: paused ? 'resume' : 'pause' })
                return
              }
              command.reset()
              setPrivacyOpen(true)
            }}
          >
            {changingRecording ? (
              <Loader2 aria-hidden="true" className="animate-spin" />
            ) : (
              <ToggleIcon aria-hidden="true" className="fill-current" />
            )}
          </Button>
          <Button
            type="button"
            size="sm"
            className="h-[30px] rounded-lg bg-rose-600 text-white [--ring:#e11d48] hover:bg-rose-700 active:scale-95"
            aria-label={stopLabel}
            title={stopLabel}
            disabled={command.isPending || saving || !recording}
            onClick={() => command.mutate({ action: 'stop' })}
          >
            {saving ? (
              <Loader2 aria-hidden="true" className="animate-spin" />
            ) : (
              <Square aria-hidden="true" className="fill-current" />
            )}
          </Button>
        </div>
        <div
          className={
            embedded ? 'grid max-w-2xl grid-cols-2 gap-2' : 'space-y-1.5 pt-0.5'
          }
        >
          {markerActions.map(({ kind, shortcut, label, Icon }) => (
            <button
              key={kind}
              type="button"
              aria-label={label}
              aria-keyshortcuts={shortcut}
              disabled={!canMark}
              className="flex w-full cursor-pointer items-center gap-2 rounded-lg border border-blue-200/80 bg-blue-50/70 px-2.5 py-1.5 text-left text-slate-900 shadow-2xs transition-all hover:border-blue-300 hover:bg-blue-100/80 focus-visible:outline-2 focus-visible:outline-blue-600 active:scale-95 disabled:cursor-default disabled:opacity-60 disabled:active:scale-100 dark:border-blue-900 dark:bg-blue-950/40 dark:text-slate-100 dark:hover:bg-blue-900/40"
              onClick={() => markPage(kind)}
            >
              <kbd className="shrink-0 rounded bg-blue-600 px-1.5 py-0.5 font-bold font-mono text-[10.5px] text-white shadow-2xs">
                {shortcut}
              </kbd>
              <span className="min-w-0 flex-1 font-bold text-xs">{label}</span>
              <Icon
                aria-hidden="true"
                className="size-3.5 shrink-0 text-blue-500"
              />
            </button>
          ))}
        </div>
        {error && !privacyOpen && (
          <div className="space-y-2">
            <p role="alert" className="wrap-anywhere text-destructive text-xs">
              {error.message}
            </p>
            {(connection.isError || serviceError) && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!baseUrl || connection.isFetching}
                onClick={reconnect}
              >
                重新连接
              </Button>
            )}
          </div>
        )}
      </header>

      {browserContent}

      <RecorderEventLog status={status} embedded={!!embedded} />

      <footer className="border-slate-200 border-t p-3 dark:border-slate-800">
        <Button
          type="button"
          size="sm"
          className="w-full rounded-lg bg-blue-600 text-white hover:bg-blue-700"
          disabled={disabled || !status?.canReview}
          onClick={() => returnToTask.mutate()}
        >
          {returnToTask.isPending ? (
            <Loader2 aria-hidden="true" className="animate-spin" />
          ) : (
            <WandSparkles aria-hidden="true" />
          )}
          {returnToTask.isPending ? '正在保存任务结果…' : '生成自动化任务'}
        </Button>
      </footer>

      <AlertDialog open={privacyOpen} onOpenChange={setPrivacyOpen}>
        <AlertDialogContent className="rounded-xl p-4">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-sm">录制前须知</AlertDialogTitle>
            <AlertDialogDescription className="text-xs leading-relaxed">
              {embedded
                ? '技能记录器会采集录制区内的网页操作。生成自动化任务时，浏览器当前配置的模型服务会分析这些操作。请勿在录制时展示密码、密钥和其他敏感信息。'
                : '技能记录器会采集当前浏览器窗口的画面和网页操作。生成自动化任务时，浏览器当前配置的模型服务会分析录制事件和按需提取的截图。请勿在录制时展示密码、密钥和其他敏感信息。'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="flex-row justify-end">
            <AlertDialogCancel
              className="h-[30px] rounded-lg px-3 text-xs [--ring:#2563eb]"
              disabled={command.isPending}
            >
              取消
            </AlertDialogCancel>
            <Button
              type="button"
              size="sm"
              className={primaryButtonClass}
              disabled={command.isPending}
              onClick={() => {
                setPrivacyOpen(false)
                command.mutate({ action: 'start', privacyAcknowledged: true })
              }}
            >
              开始录制
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
