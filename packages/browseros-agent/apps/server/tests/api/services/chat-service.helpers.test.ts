import { describe, expect, it } from 'bun:test'
import {
  describeMcpChange,
  describeModeChange,
  describeWorkspaceChange,
} from '../../../src/api/services/chat-service.helpers'

describe('describeMcpChange', () => {
  it('reports a newly connected integration', () => {
    expect(describeMcpChange('github', 'slack,github')).toBe(
      '以下自定义 MCP 服务已添加：slack。它们的工具现已可用。',
    )
  })

  it('reports a disconnected integration', () => {
    expect(describeMcpChange('slack,github', 'github')).toBe(
      '以下自定义 MCP 服务已移除：slack。它们的工具已不可用。',
    )
  })

  it('reports both additions and removals in one notice', () => {
    expect(describeMcpChange('slack,github', 'notion,github')).toBe(
      '以下自定义 MCP 服务已移除：slack。它们的工具已不可用。 以下自定义 MCP 服务已添加：notion。它们的工具现已可用。',
    )
  })

  it('ignores ordering changes in the registered set', () => {
    expect(describeMcpChange('slack,github', 'github,slack')).toBe(
      '本次会话中的自定义 MCP 服务发生变化。请仅使用当前已注册的工具。',
    )
  })

  it('falls back to a generic notice when nothing meaningful changed', () => {
    expect(describeMcpChange('slack', 'slack')).toBe(
      '本次会话中的自定义 MCP 服务发生变化。请仅使用当前已注册的工具。',
    )
  })

  it('treats an undefined previous key as no prior integrations', () => {
    expect(describeMcpChange(undefined, 'slack')).toBe(
      '以下自定义 MCP 服务已添加：slack。它们的工具现已可用。',
    )
  })
})

describe('describeWorkspaceChange', () => {
  it('describes a workspace disconnect', () => {
    const notice = describeWorkspaceChange('/ws', undefined, false)
    expect(notice).toContain('用户已在本次会话中断开工作区')
    expect(notice).toContain('已不可用')
  })

  it('describes a workspace connect in agent mode', () => {
    expect(describeWorkspaceChange(undefined, '/ws', false)).toBe(
      '用户已在本次会话中连接工作区。文件系统工具现已可用。工作目录：/ws',
    )
  })

  it('describes a workspace connect in read-only chat mode', () => {
    expect(describeWorkspaceChange(undefined, '/ws', true)).toBe(
      '用户已在本次会话中连接工作区，但只读聊天模式不能使用工作区文件系统工具。 filesystem_read 只能读取本次会话中返回的 BrowserOS 生成的输出文件。',
    )
  })

  it('describes a workspace switch in agent mode', () => {
    expect(describeWorkspaceChange('/old', '/new', false)).toBe(
      '用户已在本次会话中切换工作区。文件系统工具现在使用新的工作目录：/new',
    )
  })

  it('describes a workspace switch in read-only chat mode', () => {
    expect(describeWorkspaceChange('/old', '/new', true)).toBe(
      '用户已在本次会话中切换工作区，但只读聊天模式不能使用工作区文件系统工具。 filesystem_read 只能读取本次会话中返回的 BrowserOS 生成的输出文件。',
    )
  })
})

describe('describeModeChange', () => {
  it('describes switching to chat mode with a workspace connected', () => {
    expect(describeModeChange(true, true)).toContain(
      '除读取 BrowserOS 输出文件外，工作区文件系统工具均已不可用',
    )
  })

  it('describes switching to chat mode without a workspace', () => {
    expect(describeModeChange(true, false)).toBe(
      '用户已在本次会话中切换到只读聊天模式。你可以观察页面，但不能再与页面交互或修改文件。',
    )
  })

  it('describes switching to agent mode with a workspace connected', () => {
    expect(describeModeChange(false, true)).toContain(
      '工作区文件系统工具也已恢复可用',
    )
  })

  it('describes switching to agent mode without a workspace', () => {
    expect(describeModeChange(false, false)).toBe(
      '用户已在本次会话中切换到智能体模式。你可以重新与页面交互并执行浏览器操作。',
    )
  })
})
