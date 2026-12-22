import { SignedTurnTextSchema } from '@browseros/harness-protocol/app/common'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { Input } from '@deepseek-ai/dsh-client-ui-primitives/input'
import { MessageText } from '@deepseek-ai/dsh-client-ui-primitives/message-text'
import { Pill } from '@deepseek-ai/dsh-client-ui-primitives/pill'
import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useState,
  useSyncExternalStore,
} from 'react'
import type {
  BackgroundReader,
  TaskDirectory,
  TaskLink,
  TaskSubmission,
  TaskWatch,
} from '../store/task-directory'
import { ExpertRiskConfirmation } from './ExpertRiskButton'

/** Modal 通过 Portal 挂在 body，但按键仍沿 React 组件树冒泡。只处理目录自身的 Esc。 */
export function isTaskEscape(event: KeyboardEvent<HTMLElement>) {
  return (
    event.key === 'Escape' &&
    !event.defaultPrevented &&
    !event.nativeEvent.isComposing &&
    event.currentTarget.contains(event.target as Node)
  )
}

export function useTaskDirectory<R, D, C>(
  source: TaskDirectory<R, D, C>,
  watch: TaskWatch<BackgroundReader<R, D, C>>,
  link?: TaskLink,
) {
  const view = useSyncExternalStore(source.subscribe, source.getSnapshot)
  const [attempt, retry] = useState(0)
  const [offline, setOffline] = useState('')
  useEffect(() => {
    let active: AbortController | undefined
    let initial = link
    function stop() {
      active?.abort()
      active = undefined
      void source.connect(undefined)
    }
    function start() {
      if (active || document.hidden) return
      active = new AbortController()
      const { signal } = active
      const clear = (message = '') => {
        if (signal.aborted) return
        setOffline(message)
        void source.connect(undefined)
      }
      clear()
      void watch(signal, {
        ready(reader) {
          if (!signal.aborted) {
            void source.connect(reader, initial)
            initial = undefined
          }
        },
        changed() {
          if (!signal.aborted) void source.refresh()
        },
        reconnecting: () => clear(),
        offline: clear,
      }).catch(() =>
        clear(attempt ? '重新连接原生任务失败。' : '原生任务连接失败。'),
      )
    }
    const visible = () => (document.hidden ? stop() : start())
    document.addEventListener('visibilitychange', visible)
    window.addEventListener('pagehide', stop)
    window.addEventListener('pageshow', start)
    start()
    return () => {
      document.removeEventListener('visibilitychange', visible)
      window.removeEventListener('pagehide', stop)
      window.removeEventListener('pageshow', start)
      stop()
    }
  }, [source, watch, attempt, link])
  return { view, offline, reconnect: () => retry((v) => v + 1) }
}

export function TaskRiskButton({
  kind,
  disabled,
  onConfirm,
}: {
  kind: '任务' | '工作流' | '记录'
  disabled: boolean
  onConfirm: () => void
}) {
  const [trigger, setTrigger] = useState<HTMLButtonElement>()
  const title =
    kind === '记录'
      ? '移除本地待核对记录'
      : kind === '任务'
        ? '取消后台任务'
        : '取消工作流'
  const close = () => setTrigger(undefined)
  useEffect(() => {
    if (disabled) setTrigger(undefined)
  }, [disabled])
  return (
    <>
      <Button
        disabled={disabled}
        variant="outline"
        size="sm"
        aria-haspopup="dialog"
        onClick={(e) => setTrigger(e.currentTarget)}
      >
        {title}
      </Button>
      {trigger && !disabled && (
        <ExpertRiskConfirmation
          trigger={trigger}
          copy={{
            title,
            description:
              kind === '记录'
                ? '未查到原请求。移除后将失去此处的核对入口，已接纳的任务仍可运行。'
                : '只请求停止这一次执行。已发生的操作无法撤销，最终结果需以持久记录为准。',
            acknowledgeLabel: '我已了解影响',
            confirmLabel: kind === '记录' ? '确认移除' : '确认取消',
          }}
          cancel={close}
          confirm={() => {
            close()
            onConfirm()
          }}
        />
      )}
    </>
  )
}
export function TaskCommand<R, D, C>({
  source,
  form,
  label,
  children,
}: {
  source: TaskDirectory<R, D, C>
  form: Omit<TaskSubmission, 'text'> | null
  label: string
  children?: ReactNode
}) {
  const view = useSyncExternalStore(source.subscribe, source.getSnapshot)
  const [text, setText] = useState('')
  const valid = SignedTurnTextSchema.safeParse(text).success
  const locked = view.busy || !!view.pending
  return (
    <section aria-label="任务操作">
      {children}
      {form ? (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (!valid || locked) return
            void source.submit({ ...form, text })?.then((answer) => {
              if (answer?.clearDraft)
                setText((current) => (current === text ? '' : current))
            })
          }}
        >
          <Input
            aria-label={label}
            value={text}
            disabled={locked}
            placeholder="输入要处理的文本"
            onInput={(e) => setText(e.currentTarget.value)}
          />
          <Button type="submit" disabled={locked || !valid}>
            {label}
          </Button>
          {text && !valid && (
            <small>请填写有效文本，最多 4096 个 UTF-8 字节。</small>
          )}
        </form>
      ) : (
        <p>当前仅能查看已获授权的记录。</p>
      )}
      {view.pending === 'blocked' ? (
        <p role="status">正在核对本地登记。存储不可用时不发送操作。</p>
      ) : (
        view.pending && (
          <header>
            <Pill>待核对</Pill>
            <Button
              size="sm"
              variant="outline"
              disabled={view.busy}
              onClick={() => void source.verify()}
            >
              {view.pending.operation === 'submit'
                ? '核对原接纳'
                : '核对原取消'}
            </Button>
            {view.dismissible && (
              <TaskRiskButton
                key={view.pending.requestId}
                kind="记录"
                disabled={view.busy}
                onConfirm={() => void source.dismiss()}
              />
            )}
          </header>
        )
      )}
      {view.message && (
        <div role="status">
          <MessageText text={view.message} />
        </div>
      )}
    </section>
  )
}
export function TaskConnection({
  state,
  offline,
  reconnect,
  refresh,
  watching,
}: {
  state: string
  offline: string
  reconnect: () => void
  refresh: () => void
  watching: boolean
}) {
  if (offline || state === 'unavailable')
    return (
      <div role="status">
        {offline || '无法核对当前目录，授权或版本可能已变化。'}
        <Button size="sm" variant="outline" onClick={reconnect}>
          重新连接
        </Button>
      </div>
    )
  if (state === 'idle') return <p role="status">正在连接原生任务…</p>
  return (
    <header>
      <Pill>{watching ? '自动更新' : '手动更新'}</Pill>
      <Button
        size="sm"
        variant="outline"
        disabled={state === 'loading'}
        onClick={refresh}
      >
        刷新目录
      </Button>
    </header>
  )
}
