import { type Tool, tool } from 'ai'
import { z } from 'zod/v4'
import {
  DEFAULT_FIND_LIMIT,
  executeWithErrorHandling,
  resolveWorkspacePath,
  toModelOutput,
  walkFiles,
} from './utils'

const TOOL_NAME = 'filesystem_find'

export function createFindTool(cwd: string): Tool {
  return tool({
    description:
      '使用 glob 模式递归查找文件，跳过 node_modules、.git、dist 等常见构建目录。返回相对文件路径。',
    inputSchema: z.object({
      pattern: z
        .string()
        .describe('文件匹配模式，例如 "*.ts"、"**/*.json"、"src/**/*.test.ts"'),
      path: z.string().optional().describe('相对于所选工作区的搜索目录'),
      limit: z
        .number()
        .optional()
        .describe(`最多返回的结果数，默认为 ${DEFAULT_FIND_LIMIT}`),
    }),
    execute: (params) =>
      executeWithErrorHandling(TOOL_NAME, async () => {
        const searchPath = await resolveWorkspacePath(cwd, params.path || '.')
        const limit = params.limit || DEFAULT_FIND_LIMIT

        let effectivePattern = params.pattern
        if (
          !effectivePattern.includes('/') &&
          !effectivePattern.includes('**')
        ) {
          effectivePattern = `**/${effectivePattern}`
        }

        const glob = new Bun.Glob(effectivePattern)
        const matches: string[] = []

        for await (const file of walkFiles(searchPath, searchPath)) {
          if (glob.match(file.path)) {
            matches.push(file.path)
            if (matches.length >= limit) break
          }
        }

        if (matches.length === 0) {
          return { text: `No files matching "${params.pattern}" found.` }
        }

        matches.sort()
        let result = matches.join('\n')
        if (matches.length >= limit) {
          result += `\n\n(Showing first ${limit} results. Use limit=${limit * 2} to see more.)`
        }

        return { text: result }
      }),
    toModelOutput,
  })
}
