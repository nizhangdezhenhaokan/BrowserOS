import { fromMarkdown } from 'mdast-util-from-markdown'

type MarkdownNode = {
  type: string
  position?: { start: { offset?: number }; end: { offset?: number } }
  children?: MarkdownNode[]
}

/**
 * Streamdown's math plugin uses $$ by default to leave currency alone. Promote
 * single-dollar expressions containing TeX commands without changing raw chat
 * messages, code, escaped dollars, or existing double-dollar math.
 */
export function normalizeInlineLatex(markdown: string): string {
  if (!markdown.includes('$') || !/\\[a-zA-Z]+/.test(markdown)) return markdown

  const parts: string[] = []
  let offset = 0
  // Use CommonMark positions so nested lists, block quotes, HTML, and both
  // kinds of code fences keep their literal source rather than being rewritten.
  const pending: MarkdownNode[] = [fromMarkdown(markdown)]
  while (pending.length > 0) {
    const node = pending.pop()
    if (!node) continue
    if (['code', 'inlineCode', 'html'].includes(node.type)) {
      const start = node.position?.start.offset
      let end = node.position?.end.offset
      if (start !== undefined && end !== undefined && start >= offset) {
        const tag = /^<(code|pre)\b/i.exec(markdown.slice(start, end))?.[1]
        if (node.type === 'html' && tag) {
          const closing = new RegExp(`</${tag}\\s*>`, 'i').exec(
            markdown.slice(end),
          )
          end = closing
            ? end + closing.index + closing[0].length
            : markdown.length
        }
        parts.push(promoteCommands(markdown.slice(offset, start)))
        parts.push(markdown.slice(start, end))
        offset = end
      }
    } else if (node.children) {
      for (let index = node.children.length - 1; index >= 0; index -= 1) {
        pending.push(node.children[index])
      }
    }
  }
  parts.push(promoteCommands(markdown.slice(offset)))
  return parts.join('')
}

function promoteCommands(markdown: string): string {
  const parts: string[] = []
  let offset = 0
  while (offset < markdown.length) {
    if (markdown[offset] === '\\') {
      parts.push(markdown.slice(offset, offset + 2))
      offset += 2
      continue
    }

    if (markdown[offset] === '$') {
      const width = markdown.startsWith('$$', offset) ? 2 : 1
      const end = findMathEnd(markdown, offset, width)
      if (width === 2) {
        const stop = end < 0 ? markdown.length : end
        parts.push(markdown.slice(offset, stop))
        offset = stop
        continue
      }
      if (end >= 0) {
        const formula = markdown.slice(offset + 1, end - 1)
        if (/\\[a-zA-Z]+/.test(formula)) {
          parts.push(`$${markdown.slice(offset, end)}$`)
          offset = end
          continue
        }
      }
    }

    parts.push(markdown[offset])
    offset += 1
  }
  return parts.join('')
}

function findMathEnd(markdown: string, start: number, width: number): number {
  for (let offset = start + width; offset < markdown.length; offset += 1) {
    if (markdown[offset] === '\\') {
      offset += 1
      continue
    }
    if (width === 1 && /[\r\n]/.test(markdown[offset])) return -1
    if (markdown[offset] !== '$') continue
    if (width === 1) {
      return markdown[offset + 1] === '$' ? -1 : offset + 1
    }
    if (markdown[offset + 1] === '$') return offset + 2
  }
  return -1
}
