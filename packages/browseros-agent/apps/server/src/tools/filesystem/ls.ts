import type { Dirent } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { type Tool, tool } from 'ai'
import { z } from 'zod/v4'
import {
  DEFAULT_LS_LIMIT,
  executeWithErrorHandling,
  resolveWorkspacePathFromRoot,
  resolveWorkspaceRoot,
  toModelOutput,
} from './utils'

const TOOL_NAME = 'filesystem_ls'

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`
}

async function collectVisibleEntries(
  root: string,
  inputPath: string,
  resolved: string,
  entries: Dirent[],
): Promise<{ dirs: string[]; files: Array<{ name: string; size: number }> }> {
  const dirs: string[] = []
  const files: Array<{ name: string; size: number }> = []

  for (const entry of entries) {
    const childPath = join(inputPath, entry.name as string)
    try {
      await resolveWorkspacePathFromRoot(root, childPath)
    } catch {
      continue
    }

    if (entry.isDirectory()) {
      dirs.push(entry.name)
      continue
    }

    try {
      const info = await stat(join(resolved, entry.name))
      files.push({ name: entry.name, size: info.size })
    } catch {
      files.push({ name: entry.name, size: 0 })
    }
  }

  return { dirs, files }
}

function formatEntries(
  dirs: string[],
  files: Array<{ name: string; size: number }>,
  limit: number,
): string {
  dirs.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
  files.sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
  )

  const lines: string[] = []
  for (const dir of dirs) {
    if (lines.length >= limit) break
    lines.push(`${dir}/`)
  }
  for (const file of files) {
    if (lines.length >= limit) break
    lines.push(`${file.name} (${formatSize(file.size)})`)
  }

  if (lines.length === 0) return '(empty directory)'

  let result = lines.join('\n')
  const total = dirs.length + files.length
  if (total > limit) {
    result += `\n\n(Showing ${limit} of ${total} entries. Use limit=${limit * 2} to see more.)`
  }
  return result
}

export function createLsTool(cwd: string): Tool {
  return tool({
    description:
      '列出目录内容。先显示目录（名称后带 /），再显示文件及其大小；同类条目按名称排序。',
    inputSchema: z.object({
      path: z.string().optional().describe('相对于所选工作区的目录路径'),
      limit: z
        .number()
        .optional()
        .describe(`最多返回的条目数，默认为 ${DEFAULT_LS_LIMIT}`),
    }),
    execute: (params) =>
      executeWithErrorHandling(TOOL_NAME, async () => {
        const inputPath = params.path || '.'
        const root = await resolveWorkspaceRoot(cwd)
        const resolved = await resolveWorkspacePathFromRoot(root, inputPath)
        const limit = params.limit || DEFAULT_LS_LIMIT
        const entries = await readdir(resolved, { withFileTypes: true })
        const { dirs, files } = await collectVisibleEntries(
          root,
          inputPath,
          resolved,
          entries,
        )
        return { text: formatEntries(dirs, files, limit) }
      }),
    toModelOutput,
  })
}
