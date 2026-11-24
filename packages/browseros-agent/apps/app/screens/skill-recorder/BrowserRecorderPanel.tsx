import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Circle, Loader2, Square, WandSparkles } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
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
import type { RecorderTab } from '@/modules/skill-recorder/browser-tab'
import {
  commandRecorderPanel,
  type RecorderPanelAction,
  type RecorderPanelStatus,
} from '@/modules/skill-recorder/client'

const eventLabels: Record<string, string> = {
  'session.start': '开始录制',
  'session.stop': '结束录制',
  'video.start': '开始捕获屏幕',
  'video.stop': '结束捕获屏幕',
  'frame.captured': '记录画面',
  'browser.url': '网页导航',
  'app.activate': '切换活动窗口',
  'app.title-change': '窗口标题更新',
  'clipboard.change': '剪贴板变化',
  marker: '添加标记',
}

function formatElapsed(ms: number) {
  const seconds = Math.floor(Math.max(0, ms) / 1000)
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
}

function recorderStatusText(status?: RecorderPanelStatus, hasError = false) {
  if (!status) return hasError ? '录制器连接失败' : '正在连接录制器…'
  if (status.recording) return '录制中'
  if (status.processing) return '正在处理录制'
  return status.canReview ? '录制已完成' : '未开始（待命）'
}

export function BrowserRecorderPanel({ panelId, taskName }: RecorderTab) {
  const { baseUrl, error: serviceError } = useAgentServerUrl(5000)
  const client = useQueryClient()
  const connectedUrl = useRef<string | null>(null)
  const eventLog = useRef<HTMLOListElement>(null)
  const [privacyOpen, setPrivacyOpen] = useState(false)
  const queryKey = ['browser-recorder-panel', baseUrl, panelId]

  const command = useMutation({
    mutationFn: async (options: {
      action: RecorderPanelAction
      sourceId?: string
      privacyAcknowledged?: boolean
    }) => {
      if (!baseUrl) throw new Error('本地服务尚未连接。')
      await client.cancelQueries({ queryKey })
      return commandRecorderPanel(baseUrl, panelId, options.action, options)
    },
    onSuccess: (status) => {
      if (status) client.setQueryData(queryKey, status)
      setPrivacyOpen(false)
    },
  })

  const connection = useQuery({
    queryKey,
    enabled: !!baseUrl,
    queryFn: async ({ signal }) => {
      if (!baseUrl) throw new Error('本地服务尚未连接。')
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

  const status = connection.data
  const events = status?.events
  const latestEvent = events?.at(-1)
  const error = connection.error ?? command.error ?? serviceError
  const disabled = command.isPending || connection.isError

  useEffect(() => {
    const log = eventLog.current
    if (log && latestEvent) log.scrollTop = log.scrollHeight
  }, [latestEvent])

  return (
    <main className="flex h-dvh min-h-0 flex-col bg-white text-slate-800 dark:bg-slate-950 dark:text-slate-100">
      <header className="space-y-2 border-slate-200 border-b bg-slate-50 px-3 py-3 dark:border-slate-800 dark:bg-slate-900">
        <h1 className="font-bold text-sm">技能记录器</h1>
        <p
          className="truncate text-slate-500 text-xs dark:text-slate-400"
          title={taskName}
        >
          {taskName}
        </p>
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="flex items-center gap-2 font-semibold">
            <span
              aria-hidden="true"
              className={
                status?.recording
                  ? 'size-2 rounded-full bg-rose-500'
                  : 'size-2 rounded-full bg-slate-400'
              }
            />
            {recorderStatusText(status, !!error)}
          </span>
          <time className="font-mono tabular-nums">
            {formatElapsed(
              status?.startedAt
                ? Date.now() - status.startedAt
                : (events?.at(-1)?.t ?? 0),
            )}
          </time>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label="开始录制"
            title="开始录制"
            disabled={disabled || !status?.selectedScreen || status.recording}
            onClick={() =>
              status?.privacyWarningRequired
                ? setPrivacyOpen(true)
                : command.mutate({ action: 'start' })
            }
          >
            {command.isPending && command.variables?.action === 'start' ? (
              <Loader2 className="animate-spin" />
            ) : (
              <Circle
                aria-hidden="true"
                className="fill-current text-rose-600"
              />
            )}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label="停止录制"
            title="停止录制"
            disabled={command.isPending || !status?.recording}
            onClick={() => command.mutate({ action: 'stop' })}
          >
            <Square aria-hidden="true" className="fill-current" />
          </Button>
        </div>
        <label className="grid gap-1.5 text-xs">
          <span>录制屏幕</span>
          <select
            value={status?.selectedScreen ?? ''}
            disabled={!status?.screens.length || disabled || status.recording}
            onChange={(event) =>
              command.mutate({
                action: 'select-screen',
                sourceId: event.target.value,
              })
            }
            className="h-8 min-w-0 rounded-lg border border-slate-200 bg-white px-2 dark:border-slate-700 dark:bg-slate-950"
          >
            {!status?.selectedScreen && <option value="">暂无可用屏幕</option>}
            {status?.screens.map(({ id, label }) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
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
                onClick={() => {
                  connectedUrl.current = null
                  command.reset()
                  void connection.refetch()
                }}
              >
                重新连接
              </Button>
            )}
          </div>
        )}
      </header>

      <section
        aria-label="操作事件"
        className="flex min-h-0 flex-1 flex-col gap-2 p-3"
      >
        <div className="flex items-center justify-between gap-2 text-xs">
          <h2 className="font-bold">操作事件</h2>
          <span className="text-slate-500 dark:text-slate-400">
            {status?.eventCount ?? 0} 项操作
          </span>
        </div>
        <ol
          ref={eventLog}
          className="min-h-0 flex-1 space-y-1 overflow-y-auto rounded-xl bg-slate-950 p-2.5 font-mono text-[11px] text-slate-200 dark:border dark:border-slate-800"
        >
          {events?.length ? (
            events.map((event) => (
              <li key={event.seq} className="flex gap-2">
                <span className="shrink-0 text-slate-400">
                  {formatElapsed(event.t)}
                </span>
                <span>{eventLabels[event.type] ?? event.type}</span>
              </li>
            ))
          ) : (
            <li className="text-slate-400">暂无录制事件</li>
          )}
        </ol>
      </section>

      <footer className="border-slate-200 border-t p-3 dark:border-slate-800">
        <Button
          type="button"
          size="sm"
          className="w-full rounded-lg bg-blue-600 text-white hover:bg-blue-700"
          disabled={disabled || !status?.canReview}
          onClick={() => command.mutate({ action: 'review' })}
        >
          <WandSparkles aria-hidden="true" />
          查看录制并生成技能
        </Button>
      </footer>

      <AlertDialog open={privacyOpen} onOpenChange={setPrivacyOpen}>
        <AlertDialogContent className="rounded-xl p-4">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-sm">录制前须知</AlertDialogTitle>
            <AlertDialogDescription className="text-xs leading-relaxed">
              技能记录器会采集所选屏幕及系统活动。请勿在录制时展示密码、密钥和其他敏感信息。
            </AlertDialogDescription>
          </AlertDialogHeader>
          {command.error && (
            <p role="alert" className="wrap-anywhere text-destructive text-xs">
              {command.error.message}
            </p>
          )}
          <AlertDialogFooter className="flex-row justify-end">
            <AlertDialogCancel disabled={command.isPending}>
              取消
            </AlertDialogCancel>
            <Button
              type="button"
              disabled={command.isPending}
              onClick={() =>
                command.mutate({ action: 'start', privacyAcknowledged: true })
              }
            >
              开始录制
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </main>
  )
}
