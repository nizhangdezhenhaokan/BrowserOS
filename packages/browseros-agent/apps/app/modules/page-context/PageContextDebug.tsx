import { usePageContext } from './PageContextProvider'

/** Opt in via ?pageContextDebug=1 or a development build; metadata only. */
export function PageContextDebug() {
  const { snapshot, error, refresh } = usePageContext()
  if (
    !import.meta.env.DEV &&
    new URL(location.href).searchParams.get('pageContextDebug') !== '1'
  )
    return null
  return (
    <details
      data-private
      data-sentry-mask
      className="ph-no-capture ph-mask fixed top-12 right-2 left-2 z-50 max-h-64 overflow-auto rounded border bg-background p-2 text-xs shadow"
    >
      <summary>本地页面采集调试 · {snapshot?.pages.length ?? 0} 个绑定</summary>
      <button className="my-1 underline" type="button" onClick={refresh}>
        重新采集
      </button>
      {error && <p role="alert">{error}</p>}
      {snapshot?.pages.map((page) => (
        <div className="my-2 break-all" key={page.tabId}>
          <p>
            {page.title} · tab {page.tabId} / window {page.windowId}
          </p>
          <p>{page.url}</p>
          <p>
            规则：{page.matchedRuleId ?? '未匹配'} · 状态：{page.status}
          </p>
          <p>文档：{page.documentId ?? '—'}</p>
          <p>
            时间：
            {page.capturedAt ? new Date(page.capturedAt).toLocaleString() : '—'}{' '}
            · DOM：{page.domLength} 字符
          </p>
          {page.error && (
            <p>
              {page.error.code}：{page.error.message}
            </p>
          )}
        </div>
      ))}
    </details>
  )
}
