import { describe, expect, it } from 'bun:test'
import {
  SourceFileDownloadFilter,
  SourceSectionFilter,
  stripSourceFileDownloads,
  stripSourceSections,
} from './source-downloads'

describe('source sections are suppressed', () => {
  it.each([
    '依据来源：',
    '**依据来源：**',
    '**依据来源**：',
    '### 依据来源',
    '检索来源：',
    '__参考来源__：',
    '- 依据来源：',
  ])('filters %s across every stream split', (heading) => {
    const text = `回答正文。\n\n${heading}\n- 不应输出的来源.pdf`
    expect(stripSourceSections(text)).toBe('回答正文。')
    for (let split = 0; split <= text.length; split++) {
      const filter = new SourceSectionFilter()
      const visible =
        filter.push(text.slice(0, split)) +
        filter.push(text.slice(split)) +
        filter.push('', true)
      expect(visible.trimEnd()).toBe('回答正文。')
    }
    const filter = new SourceSectionFilter()
    const chunks = [...text].map((char) => filter.push(char))
    expect(chunks.join('').trimEnd()).toBe('回答正文。')
    expect(chunks.join('')).not.toContain('依据来源')
  })

  it('streams ordinary answer text and preserves substantive sentences about sources', () => {
    const filter = new SourceSectionFilter()
    expect(filter.push('回答正文。')).toBe('回答正文。')
    expect(filter.push('\n依据来源的含义需要解释。')).toContain(
      '依据来源的含义需要解释。',
    )
  })
})

const url =
  'http://25.75.5.105:30000/dwp-admin-file/download?fileKey=docs/a(1).pdf'

describe('source downloads are disabled', () => {
  it.each([
    [`正文 [查看源文件](<${url}>) 完成`, '正文  完成'],
    [`正文 [制度.pdf](${url}) 完成`, '正文 制度.pdf 完成'],
    [`正文 <${url}> 完成`, '正文  完成'],
    [`正文 ${url} 完成`, '正文  完成'],
    [`正文 ${url}。后续说明`, '正文 。后续说明'],
    [`正文 <a href="${url}">制度.pdf</a> 完成`, '正文 制度.pdf 完成'],
    ['正文 [查看源文件](https://other.example/file) 完成', '正文  完成'],
    [`正文 [制度.pdf](<${url}> "来源") 完成`, '正文 制度.pdf 完成'],
    ['正文 查看源文件 完成', '正文  完成'],
    [
      '正文 [说明](https://example.com/help) 完成',
      '正文 [说明](https://example.com/help) 完成',
    ],
    ['正文 [普通文本] 和 $x^2$ 完成', '正文 [普通文本] 和 $x^2$ 完成'],
    [`正文 [制度.pdf](${url}`, '正文 制度.pdf'],
  ])(
    'filters complete text and every possible stream split: %s',
    (text, expected) => {
      expect(stripSourceFileDownloads(text)).toBe(expected)
      for (let split = 0; split <= text.length; split++) {
        const filter = new SourceFileDownloadFilter()
        expect(
          filter.push(text.slice(0, split)) +
            filter.push(text.slice(split)) +
            filter.push('', true),
        ).toBe(expected)
      }
      const filter = new SourceFileDownloadFilter()
      expect(
        [...text].map((char) => filter.push(char)).join('') +
          filter.push('', true),
      ).toBe(expected)
    },
  )

  it('emits ordinary text immediately and withholds an unfinished download link', () => {
    const filter = new SourceFileDownloadFilter()
    expect(filter.push('正在流式回答。')).toBe('正在流式回答。')
    expect(filter.push('[制度.pdf](http://')).toBe('')
    expect(
      filter.push('25.75.5.105:30000/dwp-admin-file/download?fileKey=a.pdf)'),
    ).toBe('制度.pdf')
    expect(filter.push('后续正文。')).toBe('后续正文。')
  })
})
