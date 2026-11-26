import { lstat, readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import type { BrowserOutputFileAccess } from '@browseros/browser-mcp/output-file'
import type { AutomationTaskArtifact } from '@browseros/shared/schemas/recorded-replay'
import { type ToolSet, tool } from 'ai'
import { z } from 'zod'
import { runRecordedReplay } from './recorded-replay'
import { parseSkill } from './registry'

export interface AutomationTaskExecution extends AutomationTaskArtifact {
  markdown: string
}

/** 只解析录制器通过本地进程通道返回的产物目录。 */
export async function readAutomationTask(
  artifact: AutomationTaskArtifact,
): Promise<AutomationTaskExecution> {
  if (!(await lstat(artifact.directory)).isDirectory()) {
    throw new Error('自动化任务产物目录无效。')
  }
  const directory = await realpath(artifact.directory)
  const file = join(directory, 'SKILL.md')
  const info = await lstat(file)
  if (!info.isFile() || info.size > 256 * 1024) {
    throw new Error('自动化任务说明无效或过大。')
  }
  const markdown = await readFile(file, 'utf8')
  parseSkill(markdown)
  return { ...artifact, directory, markdown }
}

export const AUTOMATION_REPLAY_TOOL = {
  name: 'run_automation_replay',
  description: '使用本次自动化任务已校验的回放计划，返回生成的 JSON 文件。',
  inputSchema: z.object({}).strict(),
} as const

export const AUTOMATION_TASK_TOOL_NAMES = [
  'load_automation_task',
  AUTOMATION_REPLAY_TOOL.name,
] as const

export function buildAutomationTaskTools(
  task: AutomationTaskExecution,
  options: {
    resourcesDir?: string | null
    outputFileAccess: BrowserOutputFileAccess
  },
): ToolSet {
  const inputSchema = z.object({}).strict()
  let loaded = false
  let replay: Promise<{ files: string[] }> | undefined
  const tools: ToolSet = {
    load_automation_task: tool({
      description: '读取本次用户选择执行的自动化任务说明。',
      inputSchema,
      execute: async () => {
        loaded = true
        return { content: task.markdown, directory: task.directory }
      },
    }),
  }
  if (task.replayAvailable) {
    tools[AUTOMATION_REPLAY_TOOL.name] = tool({
      description: AUTOMATION_REPLAY_TOOL.description,
      inputSchema: AUTOMATION_REPLAY_TOOL.inputSchema,
      execute: async (_, { abortSignal }) => {
        if (!loaded) throw new Error('请先读取本次自动化任务。')
        // 同一执行会话里重复调用工具时复用回放结果，避免重复提交网页操作。
        replay ??= runRecordedReplay(task.directory, {
          abortSignal,
          resourcesDir: options.resourcesDir,
        }).then((result) => {
          for (const file of result.files) options.outputFileAccess.record(file)
          return result
        })
        return replay
      },
    })
  }
  return tools
}
