import { describe, expect, it } from 'bun:test'
import { groupExpertEvidence } from '@browseros/shared/finance-rag/evidence'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  ExpertEvidenceCitations,
  ExpertEvidenceDetails,
} from './ExpertEvidenceCitations'

const slice = {
  file_name: '按钮文件.xlsx',
  source_file: '原始文件.xlsx',
  chapter: '第一章',
  clause: '第二条 条例原文。',
}

describe('expert evidence citations', () => {
  it('renders one accessible file button per file without a source heading or download entry', () => {
    const html = renderToStaticMarkup(
      <ExpertEvidenceCitations
        slices={[slice, { ...slice, chapter: '第二章' }]}
      />,
    )
    expect(html.match(/class="citation-tag /g)).toHaveLength(1)
    expect(html).toContain('按钮文件.xlsx')
    expect(html).toContain('aria-haspopup="dialog"')
    expect(html).not.toContain('依据来源')
    expect(html).not.toContain('查看源文件')
    expect(html).not.toContain('href=')
    expect(html).not.toContain('原始文件.xlsx')
  })

  it('shows source_file, every chapter and every clause as inert text in the evidence view', () => {
    const files = groupExpertEvidence([
      slice,
      {
        ...slice,
        chapter: '第二章',
        clause: '<img src=x onerror=alert(1)>\n后续条款',
      },
    ])
    const html = renderToStaticMarkup(<ExpertEvidenceDetails file={files[0]} />)
    for (const text of [
      '引用文件',
      '对应章节',
      '对应条例内容',
      '原始文件.xlsx',
      '第一章',
      '第二章',
      '第二条 条例原文。',
      '后续条款',
    ])
      expect(html).toContain(text)
    expect(html).toContain('&lt;img')
    expect(html).not.toContain('<img')
    expect(html).not.toContain('href=')
  })

  it('renders nothing for empty evidence and explicit empty-state text for missing fields', () => {
    expect(renderToStaticMarkup(<ExpertEvidenceCitations slices={[]} />)).toBe(
      '',
    )
    const [file] = groupExpertEvidence([
      { ...slice, source_file: '', chapter: '', clause: '' },
    ])
    const html = renderToStaticMarkup(<ExpertEvidenceDetails file={file} />)
    expect(html).toContain('未提供引用文件')
    expect(html).toContain('未提供章节')
    expect(html).toContain('未提供条例内容')
  })
})
