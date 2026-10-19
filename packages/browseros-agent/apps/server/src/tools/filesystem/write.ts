import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { type Tool, tool } from 'ai'
import { z } from 'zod/v4'
import {
  executeWithErrorHandling,
  resolveWorkspaceWritePath,
  toModelOutput,
} from './utils'

const TOOL_NAME = 'filesystem_write'

export function createWriteTool(cwd: string): Tool {
  return tool({
    description:
      '创建或覆盖文件，父目录不存在时会自动创建。用于新增文件或完整替换文件内容。',
    inputSchema: z.object({
      path: z.string().describe('相对于所选工作区的文件路径'),
      content: z.string().describe('要写入的完整文件内容'),
    }),
    execute: (params) =>
      executeWithErrorHandling(TOOL_NAME, async () => {
        const resolved = await resolveWorkspaceWritePath(cwd, params.path)
        await mkdir(dirname(resolved), { recursive: true })
        await writeFile(resolved, params.content, 'utf-8')
        const bytes = Buffer.byteLength(params.content, 'utf-8')
        return { text: `Wrote ${bytes} bytes to ${params.path}` }
      }),
    toModelOutput,
  })
}
