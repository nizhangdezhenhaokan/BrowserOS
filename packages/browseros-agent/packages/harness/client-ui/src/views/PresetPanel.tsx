import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { DisclosureRow } from '@deepseek-ai/dsh-client-ui-primitives/disclosure-row'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/state-dot'
import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import {
  createModelPreset,
  type ModelPreset,
  type ModelPresets,
} from '../store/model-preset'
import { ConfigIdentity, ModelSelectPanel } from './ModelSelectPanel'

export function PresetPanel({
  source,
  locked,
  settings = false,
}: {
  source: ModelPreset
  locked: boolean
  settings?: boolean
}) {
  const view = useSyncExternalStore(source.subscribe, source.getSnapshot)
  const panel = useRef<HTMLElement>(null)
  const visible = view.available || !!view.staged
  useEffect(() => {
    const container = panel.current?.parentElement
    if (!visible || !view.open || !container) return
    function close(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing)
        return
      event.preventDefault()
      source.toggle()
      container
        ?.querySelector<HTMLElement>('[data-disclosure-row]')
        ?.focus({ preventScroll: true })
    }
    container.addEventListener('keydown', close)
    return () => container.removeEventListener('keydown', close)
  }, [view.open, visible, source])
  if (!visible) return null
  const title = settings
    ? '原生对话配置'
    : view.blocked
      ? '请重新选择配置'
      : view.staged
        ? `本轮 · ${view.staged.presetId}`
        : '本轮 · Host 默认'
  const loading = view.state === 'loading'
  return (
    <DisclosureRow
      title={title}
      icon={<span aria-hidden="true">{view.open ? '▾' : '▸'}</span>}
      open={view.open}
      expandable
      expandOnRowClick
      onToggle={source.toggle}
      className="native-preset-panel"
    >
      <section ref={panel} aria-label="原生配置目录" aria-busy={loading}>
        {settings && (
          <p>
            仅展示当前身份获准的配置。请在原生对话发送前选择，已接纳的任务保持原版本。
          </p>
        )}
        {view.blocked && (
          <p role="alert">
            本轮配置待核验或已失效。请刷新、重选或明确改用默认配置。
          </p>
        )}
        {view.state === 'failed' && (
          <p role="status">
            暂时无法读取配置。请核对授权或 Host
            版本。如果连接已满，请先收起其他面板再刷新。
          </p>
        )}
        {loading && (
          <p>
            <StateDot state="ongoing" /> 正在核对配置…
          </p>
        )}
        {view.directory && (
          <ModelSelectPanel
            directory={view.directory}
            staged={view.staged}
            locked={locked}
            {...(!settings && { choose: source.choose })}
          />
        )}
        {view.applied && (
          <p>
            最近接纳 ·{' '}
            {view.applied === 'unavailable' ? (
              '无法核对原版本'
            ) : (
              <ConfigIdentity value={view.applied} />
            )}
          </p>
        )}
        <Button
          size="sm"
          variant="outline"
          disabled={locked || loading}
          onClick={() => void source.refresh()}
        >
          刷新配置
        </Button>
        {view.staged && (
          <Button
            size="sm"
            variant="outline"
            disabled={locked}
            onClick={() => source.choose()}
          >
            改用默认
          </Button>
        )}
      </section>
    </DisclosureRow>
  )
}

export function PresetSettingsPanel({
  read,
}: {
  read: (signal: AbortSignal) => Promise<ModelPresets>
}) {
  const source = useMemo(() => createModelPreset(), [])
  useEffect(() => {
    // 设置页只读。后台页和前进后退缓存不保留已核对的目录或换票请求。
    const connect = () => {
      if (!document.hidden) source.connect({ presets: read })
    }
    function change() {
      if (document.hidden) source.reset()
      else connect()
    }
    document.addEventListener('visibilitychange', change)
    window.addEventListener('pagehide', source.reset)
    window.addEventListener('pageshow', connect)
    connect()
    return () => {
      document.removeEventListener('visibilitychange', change)
      window.removeEventListener('pagehide', source.reset)
      window.removeEventListener('pageshow', connect)
      source.reset()
    }
  }, [source, read])
  return <PresetPanel source={source} settings locked={false} />
}
