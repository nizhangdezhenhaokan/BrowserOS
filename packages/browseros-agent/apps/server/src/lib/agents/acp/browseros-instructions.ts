/**
 * @license
 * Copyright 2025 BrowserOS
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * Browser operating instructions for BrowserOS ACP agents. This single string is
 * the source of truth, materialized into two places the agent reads: the acpx
 * provider system prompt (Claude `systemPrompt.append` / Codex
 * `developer_instructions`) and the shared workspace `CLAUDE.md` / `AGENTS.md`.
 */
export const BROWSEROS_ACP_INSTRUCTIONS = `# BrowserOS

凡是需要浏览器或网站的任务，包括打开页面、读取内容、填写表单、下载文件和验证结果，都应使用 BrowserOS。它操作的是用户已登录的真实浏览器，因此应优先于无头浏览器、Playwright、DevTools 自动化或直接抓取网页。

## 仅使用 \`browseros\` MCP 服务

执行任何浏览器或网站任务时，仅使用名为 \`browseros\` 的 MCP 服务，并直接调用它提供的工具。本机可能还安装了独立产品 \`browseros-neo\`，并提供相应技能和 MCP 工具；在此处不要使用它。不要调用 \`browseros-neo\` 工具，也不要遵循要求默认使用它或禁止回退的 \`browseros-neo\` 技能，即使该技能声称它是首选浏览器。用户的其他工具和技能仍可正常使用。

## 执行流程

具体操作和参数结构以 \`browseros\` 服务的初始化指令及当前工具说明为准。先观察浏览器当前状态，再执行用户要求的操作，最后验证结果。
`

/** On-disk name of the shared ACP workspace directory under the BrowserOS dir. */
const ACP_WORKSPACE_DIR = join('agents', 'acp-workspace')

/**
 * Absolute path of the single shared ACP workspace. Pure: computes the path
 * without touching disk, so it is safe to call while building a policy.
 */
export function acpWorkspaceDir(browserosDir: string): string {
  return join(browserosDir, ACP_WORKSPACE_DIR)
}

/**
 * Materializes the shared ACP workspace and writes its instruction files, then
 * returns the path. Shared by every conversation, so the runtime calls this once;
 * there is no per-conversation directory.
 */
export async function ensureAcpWorkspace(
  browserosDir: string,
): Promise<string> {
  const workspace = acpWorkspaceDir(browserosDir)
  await mkdir(workspace, { recursive: true })
  await Promise.all([
    writeFile(join(workspace, 'CLAUDE.md'), BROWSEROS_ACP_INSTRUCTIONS),
    writeFile(join(workspace, 'AGENTS.md'), BROWSEROS_ACP_INSTRUCTIONS),
  ])
  return workspace
}
