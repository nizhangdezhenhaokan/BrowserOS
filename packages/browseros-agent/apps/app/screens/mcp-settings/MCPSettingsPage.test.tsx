import { beforeAll, describe, expect, it, mock } from 'bun:test'
import { createElement, type FC } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

mock.module('./server-health', () => ({
  waitForServerHealth: async () => true,
}))

mock.module('@/lib/metrics/track', () => ({
  track: () => {},
}))

mock.module('./MCPToolsSection', () => ({
  MCPToolsSection: () => createElement('div', null, 'tools'),
}))

mock.module('./SkillsSection', () => ({
  SkillsSection: () => createElement('div', null, 'skills'),
}))

mock.module('@/modules/agents/a2a-agents.hooks', () => ({
  useA2AExperts: () => ({
    agents: [],
    ready: true,
    loading: false,
    error: null,
    create: {},
    update: {},
    refresh: {},
    remove: {},
  }),
}))

mock.module('@/lib/browseros/helpers', () => ({
  getMcpServerUrl: async () => 'http://127.0.0.1:9200/mcp',
  getProxyPort: async () => 9200,
}))

let MCPSettingsPage: FC
let MCPServerHeader: typeof import('./MCPServerHeader').MCPServerHeader

beforeAll(async () => {
  MCPSettingsPage = (await import('./MCPSettingsPage')).MCPSettingsPage
  MCPServerHeader = (await import('./MCPServerHeader')).MCPServerHeader
})

function expectEndpointControls(html: string, enabled: boolean) {
  for (const title of ['复制 URL', '重启服务器']) {
    const button = html.match(new RegExp(`<button[^>]*title="${title}"[^>]*>`))
    expect(button).not.toBeNull()
    expect(/ disabled(?=[\s=>])/.test(button?.[0] ?? '')).toBe(!enabled)
  }
}

describe('MCPSettingsPage', () => {
  it('renders the retained MCP configuration sections', () => {
    const html = renderToStaticMarkup(createElement(MCPSettingsPage))

    expect(html).toContain('MCP 服务器')
    expect(html).toContain('专业智能体')
    expect(html).toContain('注册')
    expect(html).toContain('智能体中心')
    expect(html).toContain('通过 A2A 协议接入专业智能体')
    expect(html).not.toContain('已授权的 A2A 专家')
    expect(html).not.toContain('A2A 接入即将开放')
    expect(html).not.toContain('Claude Code')
    expect(html).not.toContain('Codex')
    expect(html).not.toContain('VS Code')
    expect(html).toContain('tools')
    expect(html).toContain('skills')
    expect(html).not.toContain('取数服务')
    expect(html).not.toContain('工作区只读任务')
    expect(html).not.toContain('网页摘要')
  })

  it('shows the workspace entry when Chromium exposes the picker and connection APIs', () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'chrome')
    // 服务端渲染仅检查可用性，不打开选择器或连接。
    Object.defineProperty(globalThis, 'chrome', {
      configurable: true,
      value: {
        browserOS: {
          chooseHarnessWorkspace: () => {},
          getHarnessConnection: () => {},
          grantHarnessBrowserSnapshot: () => {},
        },
        tabs: { query: () => Promise.resolve([]) },
      },
    })
    try {
      const html = renderToStaticMarkup(createElement(MCPSettingsPage))
      expect(html).toContain('已授权的 A2A 专家')
      expect(html).toContain('aria-haspopup="dialog"')
      expect(html).not.toContain('尚未注册专业智能体')
      expect(html).not.toContain('通过 A2A 协议接入专业智能体')
      expect(html).toContain('工作区只读任务')
      expect(html).toContain('文件相对路径')
      expect(html).toContain('授权并提交网页摘要')
    } finally {
      if (original) Object.defineProperty(globalThis, 'chrome', original)
      else Reflect.deleteProperty(globalThis, 'chrome')
    }
  })

  // 检查真实页头的控件，旧地址未确认时不挂载端口编辑器。
  it.each([
    { isLoading: true, error: null },
    { isLoading: false, error: 'Proxy server port not configured.' },
  ])('closes old controls when the endpoint is unavailable %o', (state) => {
    const html = renderToStaticMarkup(
      createElement(MCPServerHeader, { serverUrl: null, ...state }),
    )
    expect(html).not.toContain('编辑服务器端口')
    expectEndpointControls(html, false)
  })

  it('keeps the old controls available for a confirmed legacy endpoint', () => {
    const serverUrl = 'http://127.0.0.1:9200/mcp'
    const html = renderToStaticMarkup(
      createElement(MCPServerHeader, {
        serverUrl,
        isLoading: false,
        error: null,
      }),
    )
    expect(html).toContain(serverUrl)
    expect(html).toContain('编辑服务器端口')
    expectEndpointControls(html, true)
  })
})
