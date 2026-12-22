import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { MessageText } from '@deepseek-ai/dsh-client-ui-primitives/message-text'
import { useId, useMemo } from 'react'
import type { WatchOutline } from '../store/browser-turn-progress'
import { createTaskDetail } from '../store/task-detail'
import { useTaskDetail } from './useTaskDetail'

/** 候选是网页提供的纯文本。没有链接、指令、HTML 或对工具的回调。 */
export function BrowserOutlinePanel({
  watch,
  expanded,
  onExpanded,
}: {
  watch: WatchOutline
  expanded?: boolean
  onExpanded?: (v: boolean) => void
}) {
  const source = useMemo(() => createTaskDetail(null, watch), [watch])
  const view = useTaskDetail(source, expanded)
  const id = useId()
  const open = view.state !== 'closed'
  const busy = view.state === 'loading' || view.state === 'reconnecting'
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => {
          source.toggle()
          onExpanded?.(!open)
        }}
      >
        {open ? '隐藏提纲' : '查看提纲'}
      </Button>
      <section
        hidden={!open}
        id={id}
        className="browser-turn-summary browser-outline"
        aria-label="页面提纲候选"
        aria-live="polite"
        aria-busy={busy}
      >
        {busy && '正在核对原提纲与读取授权…'}
        {view.state === 'unavailable' &&
          '原提纲暂不可用，请核对读取授权或连接。'}
        {view.state === 'ready' &&
          (view.detail ? (
            <>
              <small>来自原页面的候选文本，可能含有不可信内容。</small>
              <MessageText
                text={view.detail.text || '未找到标题或提纲候选。'}
              />
              {view.detail.truncated && (
                <small>候选已按长度或数量上限截断。</small>
              )}
            </>
          ) : (
            '原任务未产生可核验的提纲。'
          ))}
        {open && !busy && (
          <Button variant="outline" size="sm" onClick={source.refresh}>
            重新核对提纲
          </Button>
        )}
      </section>
    </>
  )
}
