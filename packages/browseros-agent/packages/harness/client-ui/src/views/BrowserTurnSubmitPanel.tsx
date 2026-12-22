/** 提取 DeepSeek ConversationRoot 与 InputBar 的辅助操作和焦点保持。MIT 来源见 vendor/deepseek-harness。 */
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { type Ref, useId } from 'react'
import {
  BrowserAdmissionActions,
  type BrowserAdmissionChecks,
} from './BrowserAdmissionActions'

type Props = {
  open: boolean
  choices: readonly { id: number; title: string; url: string }[] | null
  selectedId?: number
  listFailed: boolean
  status?: 'submitting' | 'accepted' | 'rejected' | 'unconfirmed'
  notice?: string
  hint?: string
  recovery?: BrowserAdmissionChecks
  toggleRef?: Ref<HTMLDivElement>
  onToggle: () => void
  onSelect: (value: string) => void
  onRefresh: () => void
  onSubmit: () => void
  onInspect?: () => void
  extraction?: 'loading' | 'ready' | 'absent' | 'unavailable' | undefined
  onExtract?: () => void
}

function submitStatus(status: Props['status'], hint: string | undefined) {
  switch (status) {
    case 'submitting':
      return '正在提交…'
    case 'unconfirmed':
      return '接纳未确认'
    case 'accepted':
      return hint ? `已接纳 · ${hint}` : '已接纳'
    case 'rejected':
      return '提交未成功'
  }
}

/** 只接收选项与展示文字。票据、原请求与接纳凭据留在扩展内。 */
export function BrowserTurnSubmitPanel({
  open,
  choices,
  selectedId,
  listFailed,
  status,
  notice,
  hint,
  recovery,
  toggleRef,
  onToggle,
  onSelect,
  onRefresh,
  onSubmit,
  onInspect,
  extraction,
  onExtract,
}: Props) {
  const id = useId()
  const busy = status === 'submitting'
  const locked =
    busy ||
    status === 'unconfirmed' ||
    !!recovery?.busy ||
    !!recovery?.confirmation
  const disabled =
    locked ||
    selectedId === undefined ||
    !choices?.some((tab) => tab.id === selectedId)
  return (
    <section
      className="browser-turn-submit"
      aria-label="网页摘要快捷操作"
      onKeyDown={(event) => {
        if (open && event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault()
          event.stopPropagation()
          onToggle()
          event.currentTarget
            .querySelector('button')
            ?.focus({ preventScroll: true })
        }
      }}
    >
      <div ref={toggleRef} className="browser-submit-bar">
        <Button
          variant="outline"
          size="sm"
          aria-expanded={open}
          aria-controls={id}
          onMouseDown={(event) => event.preventDefault()}
          onClick={onToggle}
        >
          网页摘要
        </Button>
        <span role="status" aria-atomic="true" title={notice}>
          {submitStatus(status, hint)}
        </span>
      </div>
      <div
        id={id}
        hidden={!open}
        className="browser-submit-body"
        aria-busy={busy || !!recovery?.busy}
      >
        {open && (
          <>
            {!recovery?.confirmation && notice && <p role="status">{notice}</p>}
            {!recovery?.confirmation && recovery?.notice && (
              <p role="status">{recovery.notice}</p>
            )}
            {recovery && (
              <BrowserAdmissionActions recovery={recovery} disabled={busy} />
            )}
            {status !== 'unconfirmed' && !recovery?.confirmation && (
              <>
                <select
                  aria-label="选择网页标签页"
                  title={choices?.find((tab) => tab.id === selectedId)?.url}
                  value={selectedId ?? ''}
                  disabled={locked || !choices?.length}
                  onChange={(event) => onSelect(event.currentTarget.value)}
                >
                  <option value="">
                    {listFailed
                      ? '无法读取标签页列表'
                      : !choices
                        ? '正在读取标签页…'
                        : choices.length
                          ? '请选择一个网页标签页'
                          : '当前没有可选的网页标签页'}
                  </option>
                  {choices?.map(({ id, title, url }) => (
                    <option key={id} value={id}>
                      {title === url ? url : `${title} · ${url}`}
                    </option>
                  ))}
                </select>
                <div className="browser-submit-actions">
                  <p className="browser-submit-hint">将替换上次授权</p>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label="刷新标签页"
                    title="刷新标签页"
                    disabled={locked}
                    onClick={onRefresh}
                  >
                    刷新
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={disabled}
                    onClick={onSubmit}
                  >
                    {busy ? '正在提交…' : '授权并提交网页摘要'}
                  </Button>
                </div>
                {onInspect && (
                  <div className="browser-submit-actions browser-extraction">
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-expanded={!!extraction}
                      disabled={locked}
                      onClick={onInspect}
                    >
                      {extraction ? '收起提取插件' : '查看提取插件'}
                    </Button>
                    {extraction === 'ready' && onExtract ? (
                      <Button
                        size="sm"
                        variant="outline"
                        title="授权并只读提取一次页面标题和提纲候选"
                        disabled={disabled}
                        onClick={onExtract}
                      >
                        提取页面提纲
                      </Button>
                    ) : (
                      extraction && (
                        <span role="status">
                          {extraction === 'loading'
                            ? '正在核对插件…'
                            : extraction === 'absent'
                              ? '暂无可用插件'
                              : '插件查询失败，请重新打开'}
                        </span>
                      )
                    )}
                  </div>
                )}
              </>
            )}
          </>
        )}
      </div>
    </section>
  )
}
