import '@/styles/harness-inspection.css'
import {
  SlotErrorBoundary,
  SlotRegistry,
} from '@browseros/harness-client-ui/slots'
import {
  createThreadDirectory,
  cycleDialogFocus,
  ThreadExpertRenderers,
  ThreadListPanel,
} from '@browseros/harness-client-ui/thread-history'
import { CHAT_TURN_AGENT } from '@browseros/harness-protocol/app/chat-turn'
import { X } from 'lucide-react'
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react'
import { harnessThreadHistory } from '@/lib/browseros/harness-thread-history'
import { harnessThreadDirectory } from '@/lib/browseros/harness-thread-list-watch'

import { expertResultBindings } from './ExpertResultContribution'

function NativeHistory({ preferChat }: { preferChat: boolean }) {
  const [source] = useState(() =>
    createThreadDirectory({
      ...harnessThreadDirectory,
      recall() {
        const saved = harnessThreadDirectory.recall()
        return preferChat && saved?.agentDefinitionId !== CHAT_TURN_AGENT
          ? undefined
          : saved
      },
    }),
  )
  // 与进度面板使用同一份随包清单，历史视图有独立的挂载范围，不能抢占另一视图的同名 key。
  const [renderers] = useState(() => ({
    registry: new SlotRegistry(),
    bindings: expertResultBindings,
    onConflict() {
      /* ExpertResultPanel 自动降级，避免上传结果或错误正文。 */
    },
  }))
  useLayoutEffect(
    () => renderers.registry.declare('sidebar.expert-result'),
    [renderers],
  )
  return (
    <ThreadExpertRenderers.Provider value={renderers}>
      <ThreadListPanel source={source} history={harnessThreadHistory} />
    </ThreadExpertRenderers.Provider>
  )
}

/** 历史属于 Shell。两个来源互斥挂载，签名失败时不向旧服务发出查询。 */
export function HarnessThreadHistory({
  onOpenChange,
  preferChat = false,
  children,
}: {
  onOpenChange: (open: boolean) => void
  preferChat?: boolean
  children: ReactNode
}) {
  const available =
    typeof globalThis.chrome?.browserOS?.getHarnessConnection === 'function'
  const [native, showNative] = useState(available)
  const [visible, setVisible] = useState(() => !document.hidden)
  const close = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    const opener = document.activeElement
    close.current?.focus()
    const dialog = close.current?.closest<HTMLElement>('[role="dialog"]')
    function onDialogKey(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229)
        return
      if (event.key === 'Escape') onOpenChange(false)
      else if (dialog) cycleDialogFocus(dialog, event)
    }
    const sync = () => setVisible(!document.hidden)
    const hide = () => setVisible(false)
    window.addEventListener('keydown', onDialogKey)
    window.addEventListener('pagehide', hide)
    window.addEventListener('pageshow', sync)
    document.addEventListener('visibilitychange', sync)
    return () => {
      window.removeEventListener('keydown', onDialogKey)
      window.removeEventListener('pagehide', hide)
      window.removeEventListener('pageshow', sync)
      document.removeEventListener('visibilitychange', sync)
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus()
    }
  }, [onOpenChange])

  return (
    <div className="absolute inset-0 z-50 bg-background/55 p-2 backdrop-blur-[1px]">
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="conversation-history-title"
        className="mx-auto flex max-h-full w-full max-w-xl flex-col overflow-hidden rounded-xl border border-border bg-background text-foreground shadow-2xl"
      >
        <div className="flex items-center justify-between gap-2 px-3 py-2">
          <h2
            id="conversation-history-title"
            className="font-semibold text-base"
          >
            {preferChat && native ? '原生对话' : '历史对话记录'}
          </h2>
          <button
            type="button"
            ref={close}
            onClick={() => onOpenChange(false)}
            className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
            title="关闭历史对话记录"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        {available && (
          <fieldset className="history-sources" aria-label="历史来源">
            <button
              type="button"
              aria-pressed={native}
              onClick={() => showNative(true)}
            >
              原生会话
            </button>
            <button
              type="button"
              aria-pressed={!native}
              onClick={() => showNative(false)}
            >
              旧版对话
            </button>
          </fieldset>
        )}
        {native ? (
          <SlotErrorBoundary
            fallback={<p role="alert">原生会话目录暂时不可用。</p>}
          >
            {visible && <NativeHistory preferChat={preferChat} />}
          </SlotErrorBoundary>
        ) : (
          children
        )}
      </section>
    </div>
  )
}
