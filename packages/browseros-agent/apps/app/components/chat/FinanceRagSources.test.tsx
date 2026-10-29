import { describe, expect, it } from 'bun:test'
import { FINANCE_RAG_OBS_PREFIX } from '@browseros/shared/finance-rag/source-links'
import type { UIMessage } from 'ai'
import { renderToStaticMarkup } from 'react-dom/server'
import { FinanceRagSources } from './FinanceRagSources'
import { getFinanceRagSources } from './finance-rag-sources'

const retrieved = [
  {
    row_id: 'row-1',
    file_name: '差旅费.xlsx',
    download_url_suffix: '?fileKey=docs/a.xlsx',
    sheet_name: '问题答疑',
    row_number: 13,
  },
  {
    row_id: 'row-2',
    source_file: '制度 & 规范.pdf',
    download_url_suffix: '?fileKey=docs/b%20%26%20c.pdf',
    chapter: '第一章',
    page: 5,
  },
  { row_id: 'row-3', file_name: '旧文件.docx', download_url_suffix: '' },
]
export function financeSourceFixtureParts(): UIMessage['parts'] {
  return [
    {
      type: 'tool-finance_rag_ask',
      toolCallId: 'fixture',
      state: 'output-available',
      input: { query: '差旅制度' },
      output: { success: true, status: 'answered', retrieved },
    },
  ] as UIMessage['parts']
}

describe('finance RAG source display', () => {
  it('renders every filename with its own link and retains locations and legacy entries', () => {
    const parts = financeSourceFixtureParts()
    const sources = getFinanceRagSources(parts)
    expect(sources).toHaveLength(3)
    expect(sources[0].location).toContain('第 13 行')
    expect(sources[1].location).toContain('页码：5')
    const html = renderToStaticMarkup(<FinanceRagSources parts={parts} />)
    expect(html.match(/<a /g)).toHaveLength(2)
    expect(html).toContain(`${FINANCE_RAG_OBS_PREFIX}?fileKey=docs/a.xlsx`)
    expect(html).toContain(
      `${FINANCE_RAG_OBS_PREFIX}?fileKey=docs/b%20%26%20c.pdf`,
    )
    expect(html).toContain('制度 &amp; 规范.pdf')
    expect(html).toContain('旧文件.docx')
    expect(html).toContain('未提供下载链接')
    expect(html.match(/rel="noopener noreferrer"/g)).toHaveLength(2)
    expect(html).not.toContain('<iframe')
    expect(html).not.toContain('<img')
  })

  it('does not render failed, pending, unrelated tools or untrusted supplied links', () => {
    const parts = financeSourceFixtureParts()
    const pending = [
      { ...parts[0], state: 'input-available' },
    ] as UIMessage['parts']
    expect(getFinanceRagSources(pending)).toEqual([])
    expect(
      getFinanceRagSources([
        { ...parts[0], type: 'tool-unrelated' },
      ] as UIMessage['parts']),
    ).toEqual([])
    const failed = [
      { ...parts[0], output: { success: false, retrieved } },
    ] as UIMessage['parts']
    expect(renderToStaticMarkup(<FinanceRagSources parts={failed} />)).toBe('')
    const malicious = [
      {
        ...parts[0],
        output: {
          success: true,
          retrieved: [
            {
              file_name: '<script>bad</script>',
              download_url: 'javascript:alert(1)',
              download_url_suffix: '//untrusted.test',
            },
          ],
        },
      },
    ] as UIMessage['parts']
    const html = renderToStaticMarkup(<FinanceRagSources parts={malicious} />)
    expect(html).not.toContain('<a ')
    expect(html).not.toContain('<script>')
  })

  it('also supports dynamic tool parts and the successful standalone Python skill output', () => {
    const output = { success: true, retrieved }
    const dynamic = [
      {
        type: 'dynamic-tool',
        toolName: 'finance_rag_ask',
        toolCallId: 'dynamic',
        state: 'output-available',
        input: {},
        output,
      },
    ] as UIMessage['parts']
    expect(getFinanceRagSources(dynamic)).toHaveLength(3)
    const python = [
      {
        type: 'tool-run_python',
        toolCallId: 'python',
        state: 'output-available',
        input: { skill_id: 'caiwu-rag' },
        output: { exitCode: 0, standardOutput: JSON.stringify(output) },
      },
    ] as UIMessage['parts']
    expect(getFinanceRagSources(python)).toHaveLength(3)
    expect(
      getFinanceRagSources([
        { ...python[0], input: { skill_id: 'other' } },
      ] as UIMessage['parts']),
    ).toEqual([])
  })
})
