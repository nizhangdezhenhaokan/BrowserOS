/** 解析边界提取自 DeepSeek Harness（MIT），来源见 vendor/deepseek-harness/UPSTREAM.json。 */
import { parse as parseYaml } from 'yaml'

/** 提取 DeepSeek 的逐行边界解析，保留块标量、CRLF 与正文原文。 */
function findClosingFrontmatter(raw: string, start: number) {
  let lineStart = start
  while (lineStart <= raw.length) {
    const nextNewline = raw.indexOf('\n', lineStart)
    const lineEnd = nextNewline < 0 ? raw.length : nextNewline
    if (raw.slice(lineStart, lineEnd).replace(/\r$/, '') === '---') {
      return {
        start: lineStart,
        bodyStart: nextNewline < 0 ? raw.length : nextNewline + 1,
      }
    }
    if (nextNewline < 0) return undefined
    lineStart = nextNewline + 1
  }
  return undefined
}

function parseFrontmatter(raw: string) {
  const firstLineEnd = raw.indexOf('\n')
  if (
    firstLineEnd < 0 ||
    raw.slice(0, firstLineEnd).replace(/\r$/, '') !== '---'
  )
    throw new Error('技能文档缺少 YAML frontmatter')
  const start = firstLineEnd + 1
  const closing = findClosingFrontmatter(raw, start)
  if (!closing) throw new Error('技能文档缺少 frontmatter 结束行')
  const parsed: unknown = parseYaml(raw.slice(start, closing.start), {
    maxAliasCount: 0,
  })
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
    throw new Error('技能 frontmatter 必须为对象')
  return {
    data: parsed as Record<string, unknown>,
    body: raw.slice(closing.bodyStart),
  }
}

/** 兼容 DeepSeek 的显式布尔写法，拒绝歧义旧键。 */
function frontmatterBoolean(data: Record<string, unknown>, key: string) {
  if (!Object.hasOwn(data, key)) return undefined
  const value = data[key]
  if (typeof value === 'boolean') return value
  if (value === 1 || value === '1') return true
  if (value === 0 || value === '0') return false
  if (typeof value === 'string') {
    switch (value.toLowerCase()) {
      case 'true':
      case 'yes':
      case 'on':
        return true
      case 'false':
      case 'no':
      case 'off':
        return false
    }
  }
  throw new Error('技能调用标记无效')
}

/** 只提取显示元数据及调用限制，未知 frontmatter 字段不会进入策略。 */
export function parseSkillDocument(raw: string) {
  const { data, body } = parseFrontmatter(raw.replace(/^\uFEFF/, ''))
  const { name, description } = data
  if (
    typeof name !== 'string' ||
    !name.trim() ||
    name.length > 200 ||
    typeof description !== 'string' ||
    !description.trim() ||
    description.length > 4000 ||
    !body.trim()
  )
    throw new Error('技能名称、描述或正文无效')
  if (
    ['disableModelInvocation', 'modelInvocable', 'userInvocable'].some((key) =>
      Object.hasOwn(data, key),
    )
  )
    throw new Error('技能调用标记使用了旧字段')
  frontmatterBoolean(data, 'user-invocable')
  return {
    name: name.trim(),
    description: description.trim(),
    modelInvocable:
      frontmatterBoolean(data, 'disable-model-invocation') !== true,
    body,
  }
}
