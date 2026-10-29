import type { UIMessage } from 'ai'
import { createRoot } from 'react-dom/client'
import { FinanceRagSources } from '../FinanceRagSources'

const container = document.getElementById('root')
if (!container) throw new Error('Missing fixture root')
const parts = [
  {
    type: 'tool-finance_rag_ask',
    toolCallId: 'browser-fixture',
    state: 'output-available',
    input: { query: '模拟问题' },
    output: {
      success: true,
      retrieved: [
        {
          file_name: '差旅费 办法.pdf',
          download_url_suffix: '?fileKey=docs/差旅费 办法.pdf',
          chapter: '第一章',
          page: 5,
        },
        {
          file_name: '报销标准.xlsx',
          download_url_suffix: '?fileKey=docs/a%20%26%20b.xlsx',
          sheet_name: '标准',
          row_number: 13,
        },
        { file_name: '旧制度.docx', download_url_suffix: '' },
      ],
    },
  },
] as UIMessage['parts']
createRoot(container).render(
  <main style={{ maxWidth: 440, margin: '24px auto', padding: 16 }}>
    <p>以下为用于验证源文件查看的模拟回答。</p>
    <FinanceRagSources parts={parts} />
  </main>,
)
