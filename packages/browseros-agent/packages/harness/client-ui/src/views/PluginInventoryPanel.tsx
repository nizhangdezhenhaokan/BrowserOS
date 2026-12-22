import type { PluginEntry } from '@browseros/harness-protocol/app/plugins'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/button'
import { Input } from '@deepseek-ai/dsh-client-ui-primitives/input'
import { Pill } from '@deepseek-ai/dsh-client-ui-primitives/pill'
import { StateDot } from '@deepseek-ai/dsh-client-ui-primitives/state-dot'
import { useState, useSyncExternalStore } from 'react'
import type { PluginPanelSource } from '../store/plugin-directory'
import { ExpertPresentationPanel } from './ExpertPresentationPanel'
import { PluginControls, PluginReceiptCheck } from './PluginControls'

const phases: Record<PluginEntry['phase'], string> = {
  active: '已就绪',
  blocked: '缺少浏览器依赖',
  disabled: '已停用',
  loading: '正在激活',
  draining: '已撤下，等待在途调用退出',
  failed: '激活或释放失败',
  local: '由各面板独立加载',
}

export function PluginInventoryPanel({
  source,
}: {
  source: PluginPanelSource
}) {
  const { status, inventory, pending, busy, dismiss, message } =
    useSyncExternalStore(source.subscribe, source.getSnapshot)
  const [filter, setFilter] = useState('')
  const query = filter.trim().toLowerCase()
  const entries = inventory?.settings.entries.filter((item) =>
    [item.displayName, item.pluginId].some((name) =>
      name.toLowerCase().includes(query),
    ),
  )
  return (
    <section aria-label="可信插件目录" data-plugin-list={status}>
      <header>
        <h3>已安装的可信插件</h3>
        <Button
          size="sm"
          variant="outline"
          disabled={status === 'loading' || status === 'idle'}
          onClick={() => void source.refresh()}
        >
          核对插件目录
        </Button>
      </header>
      {status === 'loading' && <p role="status">正在核对原生插件…</p>}
      {status === 'unsupported' && (
        <p role="status">
          此 Host 不支持管理可信插件。其他原生服务仍可独立使用。
        </p>
      )}
      {status === 'unavailable' && (
        <p role="status">插件目录未获授权、版本已变化或校验失败。</p>
      )}
      {inventory && (
        <>
          <small>
            设置修订 {inventory.settings.revision} · 发布修订{' '}
            {inventory.settings.catalogRevision} ·{' '}
            {inventory.observing ? '自动同步' : '请手动刷新'}
          </small>
          {message && <p role="status">{message}</p>}
          {pending && (
            <PluginReceiptCheck
              key={pending}
              id={pending}
              source={source}
              locked={busy}
              dismiss={dismiss}
            />
          )}
          <Input
            aria-label="筛选已安装插件"
            placeholder="按名称或标识筛选"
            value={filter}
            onInput={(event) => setFilter(event.currentTarget.value)}
          />
          {!entries?.length && (
            <p>{query ? '没有符合条件的插件。' : '当前没有获准的插件。'}</p>
          )}
          {entries?.map((item) => {
            const published =
              item.side === 'host' &&
              inventory.plugins.find(
                (p) =>
                  p.pluginId === item.pluginId && p.version === item.version,
              )
            return (
              <article
                data-plugin={item.pluginId}
                data-phase={item.phase}
                key={`${item.side}/${item.pluginId}/${item.generation}`}
              >
                <header>
                  <strong>{item.displayName}</strong>
                  <Pill>
                    {item.side === 'host' ? 'Host 能力' : 'Client 视图'}
                  </Pill>
                  <Pill>
                    <StateDot
                      state={
                        item.phase === 'active'
                          ? 'done'
                          : item.phase === 'failed'
                            ? 'error'
                            : item.phase === 'loading' ||
                                item.phase === 'draining'
                              ? 'ongoing'
                              : 'warning'
                      }
                    />{' '}
                    {phases[item.phase]}
                  </Pill>
                </header>
                <small>
                  {item.pluginId} · 版本 {item.version} · 配置
                  {item.enabled ? '启用' : '停用'}
                </small>
                {published && published.contributions.length === 0 && (
                  <p>未获准查看工具明细</p>
                )}
                {published && published.contributions.length > 0 && (
                  <p>
                    已发布工具{' '}
                    {published.contributions
                      .map((tool) => tool.toolName)
                      .join('、')}
                  </p>
                )}
                {item.canChange ? (
                  <PluginControls
                    item={item}
                    source={source}
                    locked={busy || pending !== null}
                  />
                ) : (
                  <Pill>仅查看</Pill>
                )}
              </article>
            )
          })}
          {inventory.presentation && !query && (
            <ExpertPresentationPanel
              data={inventory.presentation}
              source={source}
              locked={busy || pending !== null}
            />
          )}
        </>
      )}
    </section>
  )
}
