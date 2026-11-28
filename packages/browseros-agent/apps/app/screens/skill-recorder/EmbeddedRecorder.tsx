import { ArrowLeft, ArrowRight, RotateCw, X } from 'lucide-react'
import { useEffect, useReducer, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { EmbeddedBrowser } from '@/modules/skill-recorder/embedded-browser'
import { BrowserRecorderPanel } from './BrowserRecorderPanel'

export function EmbeddedRecorder({
  taskId,
  taskName,
  initialUrl,
  onClose,
}: {
  taskId: string
  taskName: string
  initialUrl: string
  onClose: () => void
}) {
  const [browser, setBrowser] = useState<EmbeddedBrowser>()
  const [error, setError] = useState('')
  const [, update] = useReducer((version: number) => version + 1, 0)
  const container = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const surface = new EmbeddedBrowser(crypto.randomUUID(), initialUrl, update)
    setBrowser(surface)
    window.addEventListener('pagehide', surface.close)
    return () => {
      window.removeEventListener('pagehide', surface.close)
      surface.close()
    }
  }, [initialUrl])

  useEffect(() => {
    if (!browser || !container.current) return
    let canceled = false
    void browser.initialize(container.current).catch((cause) => {
      if (!canceled)
        setError(cause instanceof Error ? cause.message : '无法打开内嵌网页。')
    })
    return () => {
      canceled = true
    }
  }, [browser])

  if (!browser) return null
  const active = browser.active
  return (
    <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_clamp(12rem,45%,22rem)] overflow-hidden rounded-xl border border-slate-200 bg-white text-slate-800 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-100">
      <section
        aria-label="录制网页"
        className="flex min-h-0 min-w-0 flex-col overflow-hidden border-slate-200 border-r dark:border-slate-800"
      >
        <nav
          aria-label="录制标签页"
          className="flex shrink-0 gap-1 overflow-x-auto border-slate-200 border-b bg-slate-100 px-3 pt-2 dark:border-slate-800 dark:bg-slate-900"
        >
          {browser.tabs.map((tab) => (
            <div
              key={tab.id}
              className={cn(
                'flex min-w-24 max-w-60 shrink-0 items-center rounded-t-lg border border-transparent px-2 py-1 text-xs',
                active === tab &&
                  'border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-950',
              )}
            >
              <button
                type="button"
                aria-current={active === tab}
                title={tab.url}
                onClick={() => browser.activate(tab)}
                className="min-w-0 flex-1 truncate text-left"
              >
                {tab.url.replace(/^https?:\/\//i, '') || '新标签页'}
              </button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="关闭标签页"
                className="size-6"
                onClick={() => browser.closeTab(tab)}
              >
                <X aria-hidden="true" className="size-3.5" />
              </Button>
            </div>
          ))}
        </nav>
        <div className="flex min-w-0 shrink-0 items-center gap-1 px-3 py-1.5">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7"
            aria-label="后退"
            disabled={!active?.canGoBack}
            onClick={() => browser.navigate('go_back')}
          >
            <ArrowLeft aria-hidden="true" className="size-4" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7"
            aria-label="前进"
            disabled={!active?.canGoForward}
            onClick={() => browser.navigate('go_forward')}
          >
            <ArrowRight aria-hidden="true" className="size-4" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7"
            aria-label={active ? '重新加载网页' : '打开初始网页'}
            disabled={!!error}
            onClick={() => browser.navigate('reload')}
          >
            <RotateCw aria-hidden="true" className="size-4" />
          </Button>
          <span
            className="min-w-0 flex-1 truncate rounded-md border px-2 py-1 font-mono text-xs"
            title={active?.url}
          >
            {active?.url ?? '未打开网页'}
          </span>
        </div>
        {(error || browser.error) && (
          <p
            role="alert"
            className="shrink-0 px-3 pb-2 text-destructive text-xs"
          >
            {error || browser.error}
          </p>
        )}
        <div
          ref={container}
          className="relative min-h-0 flex-1 overflow-hidden bg-white"
        />
      </section>
      <BrowserRecorderPanel
        panelId={browser.panelId}
        taskId={taskId}
        taskName={taskName}
        initialUrl={initialUrl}
        embedded={browser}
        onGenerated={onClose}
      />
    </div>
  )
}
