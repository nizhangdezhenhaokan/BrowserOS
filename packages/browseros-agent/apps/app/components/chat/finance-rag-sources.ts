import { financeRagDownloadUrl } from '@browseros/shared/finance-rag/source-links'
import type { UIMessage } from 'ai'

export interface FinanceRagSource {
  id: string
  filename: string
  location: string
  downloadUrl?: string
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function label(value: unknown): string {
  return typeof value === 'string'
    ? value.trim()
    : typeof value === 'number' && Number.isSafeInteger(value)
      ? String(value)
      : ''
}

export function getFinanceRagSources(
  parts: UIMessage['parts'],
): FinanceRagSource[] {
  const sources: FinanceRagSource[] = []
  for (const part of parts) {
    const tool = part as unknown as Record<string, unknown>
    if (tool.state !== 'output-available') continue
    const name =
      part.type === 'dynamic-tool'
        ? tool.toolName
        : part.type.replace(/^tool-/, '')
    let output = record(tool.output)
    if (name === 'run_python' && record(tool.input)?.skill_id === 'caiwu-rag') {
      if (output?.exitCode !== 0 || typeof output.standardOutput !== 'string')
        continue
      try {
        output = record(JSON.parse(output.standardOutput))
      } catch {
        continue
      }
    } else if (name !== 'finance_rag_ask') continue
    if (
      output?.success !== true ||
      output.isError ||
      !Array.isArray(output.retrieved)
    )
      continue
    for (const [index, item] of output.retrieved.entries()) {
      const source = record(item)
      if (!source) continue
      const row = label(source.row_number)
      const page = label(source.page)
      sources.push({
        id: `${tool.toolCallId}-${index}`,
        filename:
          label(source.file_name) ||
          label(source.source_file) ||
          '未命名源文件',
        location: [
          label(source.chapter),
          label(source.clause),
          label(source.sheet_name),
          row && `第 ${row} 行`,
          page && `页码：${page}`,
        ]
          .filter(Boolean)
          .join(' · '),
        downloadUrl: financeRagDownloadUrl(source.download_url_suffix),
      })
    }
  }
  return sources
}
