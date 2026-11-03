/** Source document downloads are disabled, including links in older conversations. */
export function isSourceFileDownloadUrl(value: string): boolean {
  try {
    const url = new URL(value, 'https://invalid.local')
    return (
      /\/dwp-admin-file\/download\/?$/i.test(url.pathname) ||
      url.searchParams.has('fileKey')
    )
  } catch {
    return false
  }
}

const actionLabel = '查看源文件'

const sourceLabels = ['依据来源', '检索来源', '参考来源']
const sourceHeading =
  /(?:^|\n)[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)?(?:#{1,6}[ \t]*)?(?:\*\*|__)?(?:依据来源|检索来源|参考来源)(?:\*\*|__)?[ \t]*(?:[：:]|(?=\r?\n))/u
const finalSourceHeading =
  /(?:^|\n)[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)?(?:#{1,6}[ \t]*)?(?:\*\*|__)?(?:依据来源|检索来源|参考来源)(?:\*\*|__)?[ \t]*$/u

export function stripSourceSections(text: string): string {
  const match = sourceHeading.exec(text) ?? finalSourceHeading.exec(text)
  return match ? text.slice(0, match.index).trimEnd() : text
}

/** Suppress source headings before any part of the heading reaches the UI. */
export class SourceSectionFilter {
  private pending = ''
  private atLineStart = true
  private hidden = false

  push(text: string, flush = false): string {
    if (this.hidden) return ''
    this.pending += text
    const offset = this.atLineStart ? 0 : 1
    const candidate = `${offset ? 'x' : ''}${this.pending}`
    const match =
      sourceHeading.exec(candidate) ??
      (flush ? finalSourceHeading.exec(candidate) : null)
    if (match) {
      this.hidden = true
      const visible = candidate.slice(offset, match.index).trimEnd()
      this.pending = ''
      return visible
    }
    const lineStart = this.pending.lastIndexOf('\n') + 1
    const tail = this.pending.slice(lineStart)
    const prefix = tail.replace(
      /^[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+)?(?:#{1,6}[ \t]*)?(?:\*\*|__)?/u,
      '',
    )
    const possible =
      (lineStart > 0 || this.atLineStart) &&
      (/^[ \t#*_\d.+()-]*$/u.test(tail) ||
        sourceLabels.some(
          (label) =>
            label.startsWith(prefix) ||
            (prefix.startsWith(label) &&
              /^[ \t*_]*$/u.test(prefix.slice(label.length))),
        ))
    const end = !flush && possible ? lineStart : this.pending.length
    const visible = this.pending.slice(0, end)
    this.pending = this.pending.slice(end)
    if (visible) this.atLineStart = visible.endsWith('\n')
    return visible
  }
}

function closing(
  text: string,
  start: number,
  open: string,
  close: string,
): number {
  let depth = 0
  let angle = false
  for (let index = start; index < text.length; index++) {
    const char = text[index]
    if (char === '\\') {
      index++
      continue
    }
    if (open === '(') {
      if (char === '<') angle = true
      if (char === '>') angle = false
      if (angle) continue
    }
    if (char === open) depth++
    if (char === close) {
      depth--
      if (depth === 0) return index
    }
  }
  return -1
}

type Token = { length: number; text: string }

function linkLabel(label: string, url: string, original: string): string {
  if (label.includes(actionLabel)) return ''
  return isSourceFileDownloadUrl(url) ? label : original
}

function markdownToken(text: string, flush: boolean): Token | undefined {
  const labelEnd = closing(text, 0, '[', ']')
  if (labelEnd < 0 || labelEnd + 1 === text.length)
    return flush
      ? { length: text.length, text: text.replaceAll(actionLabel, '') }
      : undefined
  if (text[labelEnd + 1] !== '(')
    return {
      length: labelEnd + 1,
      text: text.slice(0, labelEnd + 1).replaceAll(actionLabel, ''),
    }
  const end = closing(text, labelEnd + 1, '(', ')')
  if (end < 0 && !flush) return undefined
  const length = end < 0 ? text.length : end + 1
  const target = text
    .slice(labelEnd + 2, end < 0 ? undefined : end)
    .trim()
    .replace(/^<|>$/g, '')
  return {
    length,
    text: linkLabel(
      text.slice(1, labelEnd),
      target.split(/\s+["']/)[0],
      text.slice(0, length),
    ),
  }
}

function anchorToken(text: string, flush: boolean): Token | undefined {
  const end = /<\/a\s*>/i.exec(text)
  if (!end && !flush) return undefined
  const length = end ? end.index + end[0].length : text.length
  const token = text.slice(0, length)
  const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(token)
  return {
    length,
    text: linkLabel(
      token.slice(token.indexOf('>') + 1, end?.index),
      href?.[1] ?? href?.[2] ?? href?.[3] ?? '',
      token,
    ),
  }
}

function urlToken(text: string, flush: boolean): Token | undefined {
  const offset = text.startsWith('<') ? 1 : 0
  const boundary = text.slice(offset).search(/[\s<>"'`。，；！？]/u)
  if (boundary < 0 && !flush) return undefined
  const length = boundary < 0 ? text.length : boundary + offset
  const token = text.slice(0, length)
  if (!isSourceFileDownloadUrl(token.replace(/^</, '')))
    return { length, text: token }
  return { length: length + (text[length] === '>' ? 1 : 0), text: '' }
}

function partialPrefixLength(text: string): number {
  let keep = 0
  const lower = text.toLowerCase()
  for (const prefix of [
    '<a ',
    'http://',
    'https://',
    '<http://',
    '<https://',
    actionLabel,
  ])
    for (let size = 1; size < prefix.length; size++)
      if (lower.endsWith(prefix.slice(0, size))) keep = Math.max(keep, size)
  return keep
}

/** Only hold a possible link token; ordinary answer text continues streaming. */
export class SourceFileDownloadFilter {
  private pending = ''

  push(text: string, flush = false): string {
    this.pending += text
    let result = ''
    while (this.pending) {
      const match = /\[|<a(?:\s|>)|<?https?:\/\/|查看源文件/iu.exec(
        this.pending,
      )
      if (!match) {
        const end =
          this.pending.length - (flush ? 0 : partialPrefixLength(this.pending))
        result += this.pending.slice(0, end)
        this.pending = this.pending.slice(end)
        break
      }
      result += this.pending.slice(0, match.index)
      this.pending = this.pending.slice(match.index)
      let token: Token | undefined
      if (this.pending.startsWith(actionLabel))
        token = { length: actionLabel.length, text: '' }
      else if (this.pending[0] === '[')
        token = markdownToken(this.pending, flush)
      else if (/^<a(?:\s|>)/i.test(this.pending))
        token = anchorToken(this.pending, flush)
      else token = urlToken(this.pending, flush)
      if (!token) break
      result += token.text
      this.pending = this.pending.slice(token.length)
    }
    return result
  }
}

export function stripSourceFileDownloads(text: string): string {
  return new SourceFileDownloadFilter().push(text, true)
}
