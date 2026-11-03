import { describe, expect, it } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { Markdown } from './markdown'
import { normalizeInlineLatex } from './markdown-math'
import { MessageResponse } from './message'
import { Reasoning, ReasoningContent } from './reasoning'

const render = (text: string) =>
  renderToStaticMarkup(<Markdown mode="static">{text}</Markdown>)

describe('disabled source downloads in current and saved replies', () => {
  it('hides source sections in saved replies while preserving the answer body', () => {
    const html = render('回答正文。\n\n**依据来源：**\n\n- 不应输出的来源.pdf')
    expect(html).toContain('回答正文。')
    expect(html).not.toContain('依据来源')
    expect(html).not.toContain('不应输出的来源.pdf')
  })
  const url =
    'http://25.75.5.105:30000/dwp-admin-file/download?fileKey=docs/a.pdf'
  it.each([
    `[制度.pdf](${url}) [查看源文件](${url})`,
    `[制度.pdf][source]\n\n[source]: ${url}`,
    `<a href="${url}">制度.pdf</a>`,
  ])('removes the source download entry: %s', (text) => {
    const html = render(text)
    expect(html).toContain('制度.pdf')
    expect(html).not.toContain('查看源文件')
    expect(html).not.toContain('dwp-admin-file/download')
    expect(html).not.toContain('href=')
    expect(html).not.toContain('data-streamdown="link"')
  })

  it('preserves ordinary website links', () => {
    expect(render('[帮助](https://example.com/help)')).toContain(
      'data-streamdown="link"',
    )
  })
})

describe('message math rendering', () => {
  it('renders single-dollar arrows and Chinese text as inline math', () => {
    const html = render('提交 $\\rightarrow$ 审核，$\\text{审核通过}$。')

    expect(html.match(/class="katex"/g)).toHaveLength(2)
    expect(html).toContain('→')
    expect(html).toContain('审核通过')
    expect(html).not.toContain('katex-display')
    expect(html).not.toContain('katex-error')
  })

  it('preserves TeX backslashes and escaped dollars inside formulas', () => {
    const html = render('$\\frac{1}{2}$，$\\text{金额 \\$100}$')

    expect(html.match(/class="katex"/g)).toHaveLength(2)
    expect(html).toContain('金额')
    expect(html).toContain('$100')
    expect(html).not.toContain('katex-error')
  })

  it('renders existing double-dollar inline and display math', () => {
    const html = render('行内 $$x^2$$。\n\n$$\n\\frac{1}{2}\n$$')

    expect(html.match(/class="katex"/g)).toHaveLength(2)
    expect(html).toContain('katex-display')
    expect(html).not.toContain('katex-error')
  })

  it('leaves currency intact when it appears before and after a formula', () => {
    const html = render('预算 $100，支出 $20，步骤 $\\rightarrow$，余额 $80。')

    expect(html.match(/class="katex"/g)).toHaveLength(1)
    expect(html).toContain('预算 $100，支出 $20')
    expect(html).toContain('余额 $80')
    expect(html).toContain('→')
  })

  it('preserves escaped dollars as literal text', () => {
    const text = '\\$\\rightarrow\\$，\\$100 和 \\$200'

    expect(normalizeInlineLatex(text)).toBe(text)
    expect(render(text)).not.toContain('class="katex"')
  })

  it.each([
    ['inline code', '`$\\rightarrow$`'],
    ['multiple-backtick code', '```inline `$\\text{原文}$` code```'],
    ['fenced code', '```text\n$\\rightarrow$\n```'],
    ['longer closing fence', '```text\n$\\rightarrow$\n````'],
    ['tilde fence', '~~~text\n$\\rightarrow$\n~~~'],
    ['indented code', '    $\\rightarrow$'],
    ['tab-indented code', '\t$\\rightarrow$'],
    ['unfinished streaming fence', '```text\n$\\rightarrow$'],
    ['quoted fenced code', '> ```text\n> $\\rightarrow$\n> ```'],
    ['HTML code', '<code>$\\rightarrow$</code>'],
  ])('preserves %s verbatim', (_name, text) => {
    expect(normalizeInlineLatex(text)).toBe(text)
    expect(render(text)).not.toContain('class="katex"')
  })

  it('renders a formula following a code block without altering the code', () => {
    const html = render('```text\n$\\rightarrow$\n```\n\n$\\text{审核}$')

    expect(html.match(/class="katex"/g)).toHaveLength(1)
    expect(html).toContain('$\\rightarrow$')
    expect(html).toContain('审核')
  })

  it('renders math in nested lists and block quotes', () => {
    const html = render('- 步骤\n    - 审核 $\\rightarrow$\n\n> $\\text{说明}$')

    expect(html.match(/class="katex"/g)).toHaveLength(2)
    expect(html).toContain('说明')
  })

  it('waits for a closing single dollar before promoting streamed TeX', () => {
    const text = '$\\text{审核通过}$'
    for (let length = 1; length < text.length; length += 1) {
      const partial = text.slice(0, length)
      expect(normalizeInlineLatex(partial)).toBe(partial)
    }

    expect(render(text)).toContain('class="katex"')
  })

  it('keeps the rest of the message readable when TeX is invalid', () => {
    const html = render('开始 $\\text$，后续说明仍然可读。')

    expect(html).toContain('后续说明仍然可读')
    expect(html).toContain('katex-error')
  })

  it('uses the same math rendering in answers and reasoning', () => {
    const text = String.raw`$\rightarrow$`
    const answer = renderToStaticMarkup(
      <MessageResponse>{text}</MessageResponse>,
    )
    const reasoning = renderToStaticMarkup(
      <Reasoning open>
        <ReasoningContent>{text}</ReasoningContent>
      </Reasoning>,
    )

    expect(answer).toContain('class="katex"')
    expect(reasoning).toContain('class="katex"')
  })
})
