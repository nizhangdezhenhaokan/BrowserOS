import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { MessageText } from '@deepseek-ai/dsh-client-ui-primitives/message-text'
import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react'
import type { ReadTaskResult } from '../store/task-progress'
import {
  type InstalledHistory,
  matchThreadSummary,
  type ThreadSummary,
} from '../store/thread-turn-summary'

type Result = string | ThreadSummary | null
type SummaryView =
  | { state: 'loading' }
  | { state: 'failed' }
  | { state: 'ready'; text: Result }

function Body({
  result,
  history,
  retry,
}: {
  result: Result
  history?: InstalledHistory | undefined
  retry: () => void
}) {
  if (typeof result === 'string') return <MessageText text={result} />
  const match = result && matchThreadSummary(result, history)
  if (!result || !match || match.kind === 'invalid') {
    return (
      <>
        {result ? '原摘要与已加载的助手消息不一致。' : '本次任务暂无网页摘要。'}{' '}
        <Button size="sm" variant="outline" onClick={retry}>
          重新核对摘要
        </Button>
      </>
    )
  }
  if (match.kind === 'linked') {
    return (
      <Button
        size="sm"
        variant="outline"
        onClick={(event) => {
          const row = event.currentTarget
            .closest('.history-messages')
            ?.querySelector<HTMLElement>(
              `article[data-chat-anchor-key="${match.key}"]`,
            )
          row?.focus({ preventScroll: true })
          row?.scrollIntoView?.({ block: 'nearest' })
        }}
      >
        定位摘要消息
      </Button>
    )
  }
  return (
    <>
      <small>
        原任务摘要 · 记录序号 {result.itemSeq}
        {history && ' · 当前窗口未载入'}
      </small>
      <MessageText text={result.text} />
    </>
  )
}

/** 正文仅保留在本次展开的面板中。查询失败不改变已确认的根任务终态。 */
export function BrowserTurnSummaryPanel({
  readSummary,
  history,
  expanded = false,
  onExpanded,
}: {
  readSummary: ReadTaskResult<Result>
  history?: InstalledHistory | undefined
  expanded?: boolean
  onExpanded?: (expanded: boolean) => void
}) {
  const id = useId()
  const [view, setView] = useState<SummaryView>()
  const binding = useRef<{
    read: typeof readSummary
    signal: AbortSignal
    busy: boolean
  } | null>(null)
  const restore = useRef(expanded)
  restore.current = expanded
  const load = useCallback(async () => {
    const current = binding.current
    if (!current || current.busy) return
    current.busy = true
    setView({ state: 'loading' })
    try {
      const text = await current.read(current.signal)
      if (!current.signal.aborted) setView({ state: 'ready', text })
    } catch {
      if (!current.signal.aborted) setView({ state: 'failed' })
    } finally {
      current.busy = false
    }
  }, [])
  useLayoutEffect(() => {
    const controller = new AbortController()
    binding.current = {
      read: readSummary,
      signal: controller.signal,
      busy: false,
    }
    setView(undefined)
    queueMicrotask(() => {
      if (!controller.signal.aborted && restore.current) void load()
    })
    return () => {
      binding.current = null
      controller.abort()
    }
  }, [readSummary, load])

  const loading = view?.state === 'loading'
  return (
    <>
      <button
        type="button"
        aria-controls={id}
        aria-expanded={view !== undefined}
        disabled={loading}
        onClick={() => {
          if (view?.state === 'ready') {
            setView(undefined)
            onExpanded?.(false)
            return
          }
          onExpanded?.(true)
          void load()
        }}
      >
        {view === undefined && '查看摘要'}
        {loading && '读取中…'}
        {view?.state === 'failed' && '重试读取'}
        {view?.state === 'ready' && '隐藏摘要'}
      </button>
      <section
        id={id}
        className="browser-turn-summary"
        aria-label="网页摘要正文"
        aria-live="polite"
        aria-busy={loading}
        hidden={view === undefined}
      >
        {loading && '正在读取摘要…'}
        {view?.state === 'failed' && '暂时无法读取原网页摘要。'}
        {view?.state === 'ready' &&
          (view.text === null && !onExpanded ? (
            '本次任务暂无网页摘要。'
          ) : (
            <Body result={view.text} history={history} retry={load} />
          ))}
      </section>
    </>
  )
}
