import { MessageText } from '@deepseek-ai/dsh-client-ui-primitives/message-text'
import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react'
import type { ReadTaskResult } from '../store/task-progress'
import type { WorkspacePreview } from '../store/workspace-task-progress'

type PreviewView =
  | { state: 'loading' }
  | { state: 'failed' }
  | { state: 'ready'; preview: WorkspacePreview }

export function WorkspaceReadPreviewPanel({
  readPreview,
  expanded = false,
  onExpanded,
}: {
  expanded?: boolean
  onExpanded?: (expanded: boolean) => void
  readPreview: ReadTaskResult<WorkspacePreview>
}) {
  const id = useId()
  const [view, setView] = useState<PreviewView>()
  const binding = useRef<{
    read: typeof readPreview
    active: AbortController | null
  } | null>(null)
  const restore = useRef(expanded)
  restore.current = expanded
  const load = useCallback(async () => {
    const current = binding.current
    if (!current) return
    if (current.active) return
    const controller = new AbortController()
    const { signal } = controller
    current.active = controller
    setView({ state: 'loading' })

    const unavailable = () => {
      if (signal.aborted) return
      controller.abort()
      current.active = null
      setView({ state: 'failed' })
    }

    try {
      const preview = await current.read(signal)
      if (signal.aborted) return
      // 交付与绑定监听之间也可能撤权。隐藏后再次查看必须重新核验。
      if (preview.invalidated.aborted) return unavailable()
      preview.invalidated.addEventListener('abort', unavailable, {
        once: true,
        signal,
      })
      setView({ state: 'ready', preview })
    } catch {
      unavailable()
    }
  }, [])
  useLayoutEffect(() => {
    const current = { read: readPreview, active: null }
    binding.current = current
    setView(undefined)
    queueMicrotask(() => {
      if (binding.current === current && restore.current) void load()
    })
    return () => {
      binding.current?.active?.abort()
      binding.current = null
    }
  }, [readPreview, load])

  function toggle() {
    const current = binding.current
    if (!current) return
    if (view?.state === 'ready') {
      current.active?.abort()
      current.active = null
      setView(undefined)
      onExpanded?.(false)
    } else {
      onExpanded?.(true)
      void load()
    }
  }

  const loading = view?.state === 'loading'
  return (
    <>
      <button
        type="button"
        aria-controls={id}
        aria-expanded={view !== undefined}
        disabled={loading}
        onClick={toggle}
      >
        {view === undefined && '查看结果'}
        {loading && '读取中…'}
        {view?.state === 'failed' && '重试读取'}
        {view?.state === 'ready' && '隐藏结果'}
      </button>
      <section
        id={id}
        className="workspace-read-preview"
        aria-label="工作区读取结果"
        aria-live="polite"
        aria-busy={loading}
        hidden={view === undefined}
      >
        {loading && '正在读取结果…'}
        {view?.state === 'failed' &&
          '暂时无法预览，请在设置页检查工作区授权和连接。'}
        {view?.state === 'ready' && (
          <>
            <small>
              {view.preview.bytes === 0 ? '空文件' : '结果预览'}
              {view.preview.omittedBytes > 0 &&
                ` · 已省略 ${view.preview.omittedBytes} 字节`}
            </small>
            {view.preview.text && <MessageText text={view.preview.text} />}
          </>
        )}
      </section>
    </>
  )
}
