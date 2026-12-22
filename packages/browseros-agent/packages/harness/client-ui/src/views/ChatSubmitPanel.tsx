import { SignedTurnTextSchema } from '@browseros/harness-protocol/app/common'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/state-dot'
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import { SlotErrorBoundary } from '../slots/SlotOutlet'
import type { ChatSubmit } from '../store/chat-submit'
import {
  AdmissionDismissConfirmation,
  useAdmissionDismissFocus,
} from './AdmissionDismissConfirmation'
import { PresetPanel } from './PresetPanel'

export function NativeChatEntry({ open }: { open: () => void }) {
  return (
    <Button
      size="sm"
      variant="outline"
      className="native-chat-entry"
      onClick={open}
    >
      原生对话
    </Button>
  )
}

const notice = {
  pending: '发送结果尚未确认。请核对原请求，不要重复发送。',
  'not-found': '尚未查到原接纳记录。可以稍后再核对。',
  busy: '另一个面板正在处理这次对话。',
  unavailable: '暂时无法保护或读取本地登记，发送已暂停。',
  denied: '当前身份没有普通对话执行授权。',
  unsupported: '当前服务未启用普通对话。',
  conflict: '请求或会话版本已变化。请先刷新并核对最新消息。',
  changed: '原登记已变化，正在核对本地记录。',
  dismissed: '已移除本地登记。原任务未被取消。',
  accepted: '已确认接纳。执行状态见对话记录。',
}
const blocked = {
  offline: '正在等待连接和会话核对。',
  loading: '正在核对对话。',
  active: '本轮执行中，结束后可继续发送。',
  updated: '请先查看更新，再继续发送。',
  more: '请加载到最新一页，再继续发送。',
}

function CheckAdmission({ source }: { source: ChatSubmit }) {
  const {
    pending,
    busy,
    ready,
    block,
    notice: message,
  } = useSyncExternalStore(source.subscribe, source.getSnapshot)
  const [ack, setAck] = useState<boolean | null>(null)
  const confirming = ack !== null && message === 'not-found'
  const actions = useAdmissionDismissFocus(confirming ? 'chat' : undefined)
  if (!pending) return null
  const disabled = !!busy || !ready || block === 'offline'
  return (
    <div ref={actions} className="native-chat-actions">
      {confirming ? (
        <AdmissionDismissConfirmation
          busy={disabled}
          confirmation={{
            key: pending.clientRequestId,
            title: '移除此对话的待核对登记？',
            acknowledged: ack,
            acknowledge: setAck,
            cancel: () => setAck(null),
            confirm: () => {
              if (ack && !disabled) void source.dismiss(pending.clientRequestId)
            },
          }}
        />
      ) : (
        <>
          <Button
            size="sm"
            variant="primary"
            disabled={disabled}
            onClick={() => void source.verify()}
          >
            {busy === 'verify' ? '正在核对…' : '核对原请求'}
          </Button>
          {message === 'not-found' && (
            <Button
              size="sm"
              variant="outline"
              disabled={disabled}
              data-dismiss-order="chat"
              onClick={() => setAck(false)}
            >
              移除登记
            </Button>
          )}
        </>
      )}
    </div>
  )
}

/** Shell 独占普通对话的编辑与发送。提取上游 InputBar 的输入法、换行和重复按键保护。 */
export function ChatSubmitPanel({ source }: { source: ChatSubmit }) {
  const {
    draft,
    pending,
    busy,
    notice: message,
    ready,
    block,
  } = useSyncExternalStore(source.subscribe, source.getSnapshot)
  const composing = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const label = useId()
  const valid = SignedTurnTextSchema.safeParse(draft).success
  const invalid = !!draft.trim() && !valid
  const locked = !!busy || !!pending || !ready
  const preset = useSyncExternalStore(
    source.preset.subscribe,
    source.preset.getSnapshot,
  )
  const disabled = locked || !!block || !valid || preset.blocked
  const reason = block ? blocked[block] : null
  const hint =
    busy === 'submit'
      ? '正在提交…'
      : invalid
        ? '请使用有效文本，最多 4096 字节，转义后最多 6144 字节。'
        : message && message !== 'accepted'
          ? notice[message]
          : (reason ??
            (message ? notice[message] : '只发送文本，不附带当前网页。'))
  return (
    <section aria-label="原生文本输入" className="native-chat-composer">
      <SlotErrorBoundary
        fallback={
          <p role="alert">
            配置面板暂不可用。
            {preset.staged ? (
              <>
                {'本轮预设为 '}
                {preset.staged.presetId} · {preset.staged.revision}。
                <Button
                  size="sm"
                  variant="outline"
                  disabled={locked}
                  onClick={() => source.preset.choose()}
                >
                  改用默认
                </Button>
              </>
            ) : (
              '本轮使用 Host 默认配置。'
            )}
          </p>
        }
      >
        <PresetPanel source={source.preset} locked={locked} />
      </SlotErrorBoundary>
      <textarea
        rows={2}
        aria-label="原生对话消息"
        aria-describedby={label}
        aria-invalid={invalid}
        placeholder="输入消息，Shift + Enter 换行"
        value={draft}
        readOnly={locked}
        onInput={(event) => source.edit(event.currentTarget.value)}
        onCompositionStart={() => {
          clearTimeout(timer.current)
          composing.current = true
        }}
        onCompositionEnd={() => {
          timer.current = setTimeout(() => {
            composing.current = false
          }, 10)
        }}
        onKeyDown={(event) => {
          if (
            event.key !== 'Enter' ||
            event.shiftKey ||
            composing.current ||
            event.nativeEvent.isComposing ||
            event.nativeEvent.keyCode === 229
          )
            return
          event.preventDefault()
          if (!event.repeat && !disabled) void source.submit()
        }}
      />
      <div className="native-chat-actions">
        <small role="status" id={label}>
          {busy && <StateDot state="ongoing" />} {hint}
        </small>
        {!ready && message === 'unavailable' ? (
          <Button size="sm" variant="outline" onClick={() => source.reload()}>
            重读登记
          </Button>
        ) : pending ? (
          ready && (
            <CheckAdmission key={pending.clientRequestId} source={source} />
          )
        ) : (
          <Button
            size="sm"
            disabled={disabled}
            variant="primary"
            aria-label="发送原生消息"
            onClick={() => {
              if (!composing.current) void source.submit()
            }}
          >
            发送
          </Button>
        )}
      </div>
    </section>
  )
}
