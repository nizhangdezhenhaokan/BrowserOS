import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { DisclosureRow } from '@deepseek-ai/dsh-client-ui-primitives/disclosure-row'
import { useEffect, useMemo, useState } from 'react'
import { SlotErrorBoundary } from '../slots/SlotOutlet'
import { createMcpPanel, type McpReader } from '../store/mcp'
import { createPluginPanel, type PluginReader } from '../store/plugin-directory'
import { createSkillPanel, type SkillReader } from '../store/skill'
import { McpPanel } from './McpPanel'
import { PluginInventoryPanel } from './PluginInventoryPanel'
import { SkillPanel } from './SkillPanel'

type Readers = { skills?: SkillReader; mcp?: McpReader; plugins?: PluginReader }
export type ServiceWatch = (
  signal: AbortSignal,
  events: {
    ready(readers: Readers): void
    changed(): void
    reconnecting(): void
    offline(message: string): void
  },
) => Promise<void>

function ServiceContents({
  watch,
  retry,
}: {
  watch: ServiceWatch
  retry(): void
}) {
  const plugins = useMemo(createPluginPanel, [])
  const [connection, setConnection] = useState<{
    reader: PluginReader | undefined
  }>()
  const [expanded, expand] = useState(false)
  useEffect(() => {
    if (expanded) void plugins.connect(connection?.reader)
    else void plugins.connect(undefined)
  }, [expanded, connection, plugins])
  const skills = useMemo(createSkillPanel, [])
  const mcp = useMemo(createMcpPanel, [])
  const [status, setStatus] = useState<string | null>(null)
  useEffect(() => {
    let owner: AbortController | undefined
    function clear() {
      setConnection(undefined)
      void plugins.connect(undefined)
      void skills.connect(undefined)
      void mcp.connect(undefined)
    }
    function stop() {
      owner?.abort()
      owner = undefined
      clear()
    }
    function start() {
      if (document.hidden || owner) return
      owner = new AbortController()
      const signal = owner.signal
      let current: Readers | undefined
      const changed = () => {
        if (signal.aborted || !current) return
        setConnection({ reader: current.plugins })
        void skills.connect(current.skills)
        void mcp.connect(current.mcp)
      }
      function offline(reason: string) {
        if (signal.aborted) return
        current = undefined
        clear()
        setStatus(reason)
      }
      setStatus(null)
      void watch(signal, {
        ready(readers) {
          if (signal.aborted) return
          current = readers
          setStatus('')
          changed()
        },
        changed,
        reconnecting() {
          if (signal.aborted) return
          current = undefined
          clear()
          setStatus(null)
        },
        offline,
      }).catch(() => offline('无法核对原生服务。'))
    }
    function visible() {
      if (document.hidden) stop()
      else start()
    }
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
  }, [watch, skills, mcp, plugins])
  return (
    <>
      {status === null && <p role="status">正在连接原生服务…</p>}
      {status && (
        <p role="status">
          {status}{' '}
          <Button size="sm" variant="outline" onClick={retry}>
            重新连接
          </Button>
        </p>
      )}
      <SlotErrorBoundary fallback={<p>可信插件暂时无法显示。</p>}>
        <Button
          size="sm"
          variant="outline"
          aria-expanded={expanded}
          onClick={() => expand((value) => !value)}
        >
          可信插件
        </Button>
        {expanded && <PluginInventoryPanel source={plugins} />}
      </SlotErrorBoundary>
      <SlotErrorBoundary fallback={<p>出站 MCP 暂时无法显示。</p>}>
        <McpPanel source={mcp} />
      </SlotErrorBoundary>
      <SlotErrorBoundary fallback={<p>原生技能暂时无法显示。</p>}>
        <SkillPanel source={skills} />
      </SlotErrorBoundary>
    </>
  )
}
export function ServiceCatalogPanel({ watch }: { watch: ServiceWatch }) {
  const [attempt, retry] = useState(0)
  const [open, setOpen] = useState(false)
  return (
    <DisclosureRow
      title="原生服务"
      icon={<span aria-hidden="true">{open ? '▾' : '▸'}</span>}
      className="native-services"
      open={open}
      expandable
      expandOnRowClick
      onToggle={() => setOpen((value) => !value)}
    >
      {open && (
        <ServiceContents
          key={attempt}
          watch={watch}
          retry={() => retry((n) => n + 1)}
        />
      )}
    </DisclosureRow>
  )
}
