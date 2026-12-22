/** 提取 DeepSeek InputBar 的组合输入、提交锁和草稿处理。MIT 来源见 vendor/deepseek-harness。 */
import { ExpertTurnTextSchema } from '@browseros/harness-protocol/app/expert-turn'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { Input } from '@deepseek-ai/dsh-client-ui-primitives/input'
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react'
import type {
  ExpertComposerActions,
  ExpertTextTarget,
} from '../store/expert-turn'

const Actions = createContext<ExpertComposerActions | null>(null)
export const ExpertComposerShell = Actions.Provider

export function ExpertTextComposer({
  target,
  onSubmitted,
}: {
  target: ExpertTextTarget
  onSubmitted: () => void
}) {
  const actions = useContext(Actions)
  const [text, edit] = useState('')
  const [notice, report] = useState('')
  const [state, update] = useState<
    'checking' | 'hidden' | 'error' | 'ready' | 'sending'
  >('checking')
  const [retry, check] = useState(0)
  const lifetime = useRef<AbortController | null>(null)
  const composing = useRef(false)
  const compositionEnd = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  )
  const sending = useRef(false)
  const id = useId()
  useEffect(() => {
    if (!actions) return
    if (retry > 0) report('')
    const request = new AbortController()
    const { signal } = request
    lifetime.current = request
    update('checking')
    sending.current = false
    queueMicrotask(async () => {
      if (signal.aborted || !target.isCurrent()) return
      try {
        const visible = await actions.available(target, signal)
        if (!signal.aborted && target.isCurrent())
          update(visible ? 'ready' : 'hidden')
      } catch {
        if (!signal.aborted && target.isCurrent()) update('error')
      }
    })
    return () => {
      request.abort()
      clearTimeout(compositionEnd.current)
      composing.current = false
      lifetime.current = null
    }
  }, [actions, target, retry])
  const valid = ExpertTurnTextSchema.safeParse(text).success
  const busy = state === 'sending'
  async function send() {
    const signal = lifetime.current?.signal
    if (
      !actions ||
      !signal ||
      signal.aborted ||
      !valid ||
      sending.current ||
      composing.current ||
      state !== 'ready' ||
      !target.isCurrent()
    )
      return
    sending.current = true
    update('sending')
    report('')
    try {
      const result = await actions.submit(target, text, signal)
      if (signal.aborted || !target.isCurrent()) return
      if (result === 'occupied')
        report('请先核对或移除侧栏中的上次专家任务记录。')
      else {
        edit('')
        onSubmitted()
      }
    } catch {
      if (!signal.aborted && target.isCurrent())
        report('无法提交，请检查授权和连接。已登记的请求可在下方核对。')
    } finally {
      if (!signal.aborted) {
        sending.current = false
        update('ready')
      }
    }
  }
  if (!actions || state === 'hidden' || state === 'checking') return null
  if (state === 'error')
    return (
      <Button
        size="sm"
        variant="ghost"
        onClick={() => check((count) => count + 1)}
      >
        重新检查任务权限
      </Button>
    )
  return (
    <div className="expert-text-composer" aria-busy={busy}>
      <label htmlFor={id}>
        单次文本任务 · <bdi>{target.expertId}</bdi>
      </label>
      <p id={`${id}-description`}>
        提交后模型会读取原文。批准一次后才会发给外部专家。
      </p>
      <div className="expert-text-fields">
        <Input
          id={id}
          aria-describedby={`${id}-description`}
          value={text}
          autoComplete="off"
          spellCheck={false}
          placeholder="输入要交给专家的任务"
          disabled={busy}
          onInput={(event) => {
            edit(event.currentTarget.value)
            report('')
          }}
          onCompositionStart={() => {
            clearTimeout(compositionEnd.current)
            composing.current = true
          }}
          onCompositionEnd={() => {
            // 某些输入法的最后一个 Enter 晚于 compositionend，沿用 InputBar 的保护窗口。
            clearTimeout(compositionEnd.current)
            compositionEnd.current = setTimeout(() => {
              composing.current = false
            }, 10)
          }}
          onKeyDown={(event) => {
            if (
              event.key !== 'Enter' ||
              event.shiftKey ||
              event.nativeEvent.isComposing ||
              composing.current ||
              event.nativeEvent.keyCode === 229
            )
              return
            event.stopPropagation()
            event.preventDefault()
            if (!event.repeat) void send()
          }}
        />
        <Button
          size="sm"
          variant="primary"
          disabled={busy || !valid}
          onClick={() => void send()}
        >
          {busy ? '提交中…' : '提交任务'}
        </Button>
      </div>
      {text && !valid && (
        <p role="alert">
          请输入非空文本，最多 4096 字节。请减少过多的转义字符。
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
    </div>
  )
}
