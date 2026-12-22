import type { McpServerView } from '@browseros/harness-protocol/app/mcp'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { Pill } from '@deepseek-ai/dsh-client-ui-primitives/pill'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/state-dot'
import { useSyncExternalStore } from 'react'
import type { McpPanelSource } from '../store/mcp'

const stateLabels = {
  configured: '已配置，尚未连接',
  discovering: '正在发现工具',
  published: '已发布',
  failed: '发现失败',
  invalidated: '连接或工具目录已失效',
} as const

function ServiceRow({
  row,
  source,
  locked,
}: {
  row: McpServerView
  source: McpPanelSource
  locked: boolean
}) {
  const { serverId, serverRevision, name, state, published, canDiscover } = row
  const busy = state === 'discovering'
  const tone = busy
    ? 'ongoing'
    : state === 'published'
      ? 'done'
      : state === 'failed'
        ? 'error'
        : 'warning'
  return (
    <article data-mcp={serverId} data-mcp-state={state}>
      <header>
        <strong>{name}</strong>
        <Pill>
          <StateDot state={tone} /> {stateLabels[state]}
        </Pill>
        {canDiscover ? (
          <Button
            size="sm"
            variant="outline"
            disabled={locked || busy}
            onClick={() => void source.discover(row)}
          >
            {state === 'configured' ? '发现工具' : '重新发现'}
          </Button>
        ) : (
          <Pill>仅查看</Pill>
        )}
      </header>
      <small>
        {serverId} · 配置 {serverRevision}
      </small>
      {published ? (
        <>
          <small>已连接 · 工具目录 {published.catalogRevision}</small>
          {state === 'failed' && <p>本次更新未发布，仍显示有效的原版本。</p>}
          {published.tools.length ? (
            <ul aria-label="已发布的只读工具">
              {published.tools.map((tool) => (
                <li key={tool}>
                  <code>{tool}</code>
                </li>
              ))}
            </ul>
          ) : (
            <p>当前没有获准的工具。</p>
          )}
        </>
      ) : (
        <p>暂无已发布工具。</p>
      )}
    </article>
  )
}

export function McpPanel({ source }: { source: McpPanelSource }) {
  const { status, servers, submitting, uncertain } = useSyncExternalStore(
    source.subscribe,
    source.getSnapshot,
  )
  if (status === 'idle') return null
  const loading = status === 'loading'
  return (
    <section aria-label="原生出站 MCP" aria-busy={loading}>
      <header>
        <h3>出站 MCP 服务</h3>
        <Button
          size="sm"
          variant="outline"
          disabled={loading}
          onClick={() => void source.refresh()}
        >
          核对已发布目录
        </Button>
      </header>
      <p>
        仅“发现工具”和“重新发现”会连接远端服务。目录可见不授予对话调用权限。
      </p>
      {loading && <p role="status">正在核对本地目录…</p>}
      {status === 'unavailable' && (
        <p role="status">MCP 目录不可用，请核对当前身份和授权。</p>
      )}
      {uncertain && (
        <p role="status">
          本次发现回执未确认，请以核对后的目录为准。不会自动重发。
        </p>
      )}
      {status === 'ready' && !servers.length && <p>未配置获准的出站服务。</p>}
      {servers.map((row) => (
        <ServiceRow
          key={row.serverId}
          row={row}
          source={source}
          locked={!!submitting}
        />
      ))}
    </section>
  )
}
