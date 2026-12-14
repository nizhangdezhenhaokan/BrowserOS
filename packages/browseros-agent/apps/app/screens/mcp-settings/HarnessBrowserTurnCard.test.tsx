import { expect, mock, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { HarnessBrowserTurnCard } from './HarnessBrowserTurnCard'

/** 挂载只检查 API 是否可用，用户明确选定 Tab 后才允许提交。 */
test('只在 Chromium 提供选项与签名 API 时显示卡片，初始提交禁用', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'chrome')
  const query = mock(() => Promise.resolve([]))
  const grantHarnessBrowserSnapshot = mock(() => {})
  const getHarnessConnection = mock(() => {})
  const stub = {
    tabs: { query },
    browserOS: { grantHarnessBrowserSnapshot, getHarnessConnection },
  }
  function install(value: object) {
    Object.defineProperty(globalThis, 'chrome', { configurable: true, value })
  }
  try {
    for (const value of [
      {},
      { ...stub, browserOS: { getHarnessConnection } },
      { ...stub, browserOS: { grantHarnessBrowserSnapshot } },
      { browserOS: stub.browserOS },
      { ...stub, extension: { inIncognitoContext: true } },
    ]) {
      install(value)
      expect(renderToStaticMarkup(<HarnessBrowserTurnCard />)).toBe('')
    }
    install(stub)
    const html = renderToStaticMarkup(<HarnessBrowserTurnCard />)
    expect(html).toContain('选择标签页')
    expect(html).toMatch(
      /<button[^>]*disabled[^>]*>授权并提交网页摘要<\/button>/,
    )
    expect(query).toHaveBeenCalledTimes(0)
    expect(grantHarnessBrowserSnapshot).toHaveBeenCalledTimes(0)
    expect(getHarnessConnection).toHaveBeenCalledTimes(0)
  } finally {
    if (original) Object.defineProperty(globalThis, 'chrome', original)
    else Reflect.deleteProperty(globalThis, 'chrome')
  }
})
