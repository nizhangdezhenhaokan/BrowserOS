/** 浏览器页面保留录制入口，实际操作使用技能记录器原有的窗口和前端组件。 */
import { FileText, Loader2, ScanText, Video } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { useAgentServerUrl } from '@/modules/browseros/agent-server-url.hooks'
import { launchSkillRecorder } from '@/modules/skill-recorder/client'

export function SkillRecorderPage() {
  const { baseUrl, isLoading, error: serviceError } = useAgentServerUrl()
  const [opened, setOpened] = useState(false)
  const [opening, setOpening] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const operation = useRef<AbortController | null>(null)

  const openRecorder = async () => {
    if (!baseUrl || operation.current) return
    const controller = new AbortController()
    operation.current = controller
    setOpening(true)
    setError(null)
    try {
      await launchSkillRecorder(baseUrl, controller.signal)
      if (!controller.signal.aborted) setOpened(true)
    } catch (cause) {
      if (controller.signal.aborted) return
      setError(
        cause instanceof Error ? cause.message : '无法打开技能记录器，请重试。',
      )
      // biome-ignore lint/suspicious/noConsole: 本地故障记录包含时间和异常上下文，不发送遥测。
      console.error(new Date().toISOString(), '打开技能记录器失败', {
        function: 'SkillRecorderPage.openRecorder',
        error: cause,
      })
    } finally {
      if (operation.current === controller) {
        operation.current = null
        setOpening(false)
      }
    }
  }
  useEffect(
    () => () => {
      operation.current?.abort()
      operation.current = null
    },
    [],
  )
  const failure = error ?? serviceError?.message

  return (
    <div className="space-y-6">
      <header className="space-y-2">
        <h1 className="font-semibold text-2xl tracking-tight">技能录制</h1>
        <p className="text-muted-foreground text-sm">
          录制一次操作过程，将经验整理为可重复使用的技能。
        </p>
      </header>
      <section className="rounded-xl border bg-card p-6 sm:p-8">
        <div className="mb-5 flex size-12 items-center justify-center rounded-xl bg-orange-500/10 text-orange-500">
          <Video className="size-6" />
        </div>
        <h2 className="font-semibold text-lg">打开技能记录器</h2>
        <p className="mt-2 max-w-xl text-muted-foreground text-sm leading-6">
          在录制窗口中选择屏幕并开始录制。完成后，可查看和修正分析结果，审阅技能文档后保存到浏览器技能库。
        </p>
        <Button
          className="mt-6"
          disabled={opening || isLoading || !baseUrl}
          onClick={() => void openRecorder()}
        >
          {opening ? (
            <Loader2 className="size-4 animate-spin" />
          ) : (
            <Video className="size-4" />
          )}
          {opening
            ? '正在打开…'
            : error
              ? '重试打开'
              : opened
                ? '再次打开技能录制器'
                : '打开技能录制器'}
        </Button>
        {opened && !failure && (
          <p role="status" className="mt-4 text-muted-foreground text-sm">
            技能记录器已打开，请在录制窗口中操作。
          </p>
        )}
        {failure && (
          <p
            role="alert"
            className="mt-4 whitespace-pre-wrap break-words text-destructive text-sm"
          >
            {failure}
          </p>
        )}
      </section>
      <div className="grid gap-4 sm:grid-cols-3">
        {[
          {
            icon: Video,
            title: '录制操作',
            detail: '记录屏幕和操作过程，保留任务证据。',
          },
          {
            icon: ScanText,
            title: '确认分析',
            detail: '审阅任务目标与步骤，修正遗漏或偏差。',
          },
          {
            icon: FileText,
            title: '保存技能',
            detail: '审阅后直接保存到浏览器的 .skills 技能库。',
          },
        ].map(({ icon: Icon, title, detail }) => (
          <div key={title} className="rounded-lg border p-5">
            <Icon className="mb-3 size-5 text-muted-foreground" />
            <h3 className="font-medium text-sm">{title}</h3>
            <p className="mt-2 text-muted-foreground text-sm leading-6">
              {detail}
            </p>
          </div>
        ))}
      </div>
      <p className="text-muted-foreground text-xs leading-5">
        录制将在单独窗口中进行，离开此页面不会停止录制。开始前请确认屏幕中没有不希望记录的敏感内容。
      </p>
    </div>
  )
}
