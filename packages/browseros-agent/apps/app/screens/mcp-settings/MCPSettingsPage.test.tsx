import { beforeAll, describe, expect, it, mock } from 'bun:test'
import { createElement, type FC } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

mock.module('./MCPServerHeader', () => ({
  MCPServerHeader: () => createElement('div', null, 'server-header'),
}))

mock.module('./MCPToolsSection', () => ({
  MCPToolsSection: () => createElement('div', null, 'tools'),
}))

mock.module('./SkillsSection', () => ({
  SkillsSection: () => createElement('div', null, 'skills'),
}))

mock.module('@/lib/browseros/helpers', () => ({
  getMcpServerUrl: async () => 'http://127.0.0.1:9200/mcp',
}))

let MCPSettingsPage: FC

beforeAll(async () => {
  MCPSettingsPage = (await import('./MCPSettingsPage')).MCPSettingsPage
})

describe('MCPSettingsPage', () => {
  it('renders the retained MCP configuration sections', () => {
    const html = renderToStaticMarkup(createElement(MCPSettingsPage))

    expect(html).toContain('server-header')
    expect(html).toContain('专业智能体')
    expect(html).toContain('A2A 接入即将开放')
    expect(html).not.toContain('Claude Code')
    expect(html).not.toContain('Codex')
    expect(html).not.toContain('VS Code')
    expect(html).toContain('tools')
    expect(html).toContain('skills')
  })
})
