/**
 * 纯函数：生成会话运行中 MCP、工作区与模式变化时供模型阅读的说明文本。
 */

/** 通知模型自定义 MCP 服务集合发生变更。 */
export function describeMcpChange(
  previousMcpKey: string | undefined,
  currentMcpKey: string,
): string {
  const oldServers = new Set((previousMcpKey ?? '').split(',').filter(Boolean))
  const newServers = new Set(currentMcpKey.split(',').filter(Boolean))
  const added = [...newServers].filter((server) => !oldServers.has(server))
  const removed = [...oldServers].filter((server) => !newServers.has(server))

  const parts: string[] = []
  if (removed.length > 0) {
    parts.push(
      `以下自定义 MCP 服务已移除：${removed.join(', ')}。它们的工具已不可用。`,
    )
  }
  if (added.length > 0) {
    parts.push(
      `以下自定义 MCP 服务已添加：${added.join(', ')}。它们的工具现已可用。`,
    )
  }
  return (
    parts.join(' ') ||
    '本次会话中的自定义 MCP 服务发生变化。请仅使用当前已注册的工具。'
  )
}

/** Notice for a workspace connect, disconnect, or switch mid-conversation. */
export function describeWorkspaceChange(
  previousWorkingDir: string | undefined,
  currentWorkingDir: string | undefined,
  chatMode: boolean,
): string {
  if (!currentWorkingDir) {
    return [
      '用户已在本次会话中断开工作区。',
      '工作区文件系统工具（filesystem_write、filesystem_edit、filesystem_bash、filesystem_grep、filesystem_find、filesystem_ls 以及工作区文件读取）已不可用。',
      'filesystem_read 只能读取本次会话中返回的 BrowserOS 生成的输出文件。',
      '其他结果请直接在聊天中返回。',
      '如果用户要求操作文件，请建议其从聊天工具栏中选择一个工作目录。',
    ].join(' ')
  }
  if (!previousWorkingDir) {
    return chatMode
      ? [
          '用户已在本次会话中连接工作区，但只读聊天模式不能使用工作区文件系统工具。',
          'filesystem_read 只能读取本次会话中返回的 BrowserOS 生成的输出文件。',
        ].join(' ')
      : `用户已在本次会话中连接工作区。文件系统工具现已可用。工作目录：${currentWorkingDir}`
  }
  return chatMode
    ? [
        '用户已在本次会话中切换工作区，但只读聊天模式不能使用工作区文件系统工具。',
        'filesystem_read 只能读取本次会话中返回的 BrowserOS 生成的输出文件。',
      ].join(' ')
    : `用户已在本次会话中切换工作区。文件系统工具现在使用新的工作目录：${currentWorkingDir}`
}

/** Notice for a chat/agent mode switch mid-conversation. */
export function describeModeChange(
  chatMode: boolean,
  workspaceConnected: boolean,
): string {
  if (chatMode) {
    return workspaceConnected
      ? '用户已在本次会话中切换到只读聊天模式。你可以观察页面，但不能再与页面交互；除读取 BrowserOS 输出文件外，工作区文件系统工具均已不可用。'
      : '用户已在本次会话中切换到只读聊天模式。你可以观察页面，但不能再与页面交互或修改文件。'
  }
  return workspaceConnected
    ? '用户已在本次会话中切换到智能体模式。你可以重新与页面交互并执行浏览器操作，工作区文件系统工具也已恢复可用。此前关于只读聊天模式禁止这些操作的说明不再适用。'
    : '用户已在本次会话中切换到智能体模式。你可以重新与页面交互并执行浏览器操作。'
}
