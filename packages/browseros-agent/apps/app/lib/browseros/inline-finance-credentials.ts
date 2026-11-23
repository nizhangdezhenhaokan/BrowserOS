/// <reference path="./chrome-browser-os.d.ts" />

import {
  readSkillMentions,
  type SkillMention,
} from '@browseros/shared/skill-mentions'

export interface InlineFinanceCredentials {
  account: string
  password: string
}

const financeIntent =
  /trigger-finance-audit|会计处|商旅|最晚付款|预算处|财务.*取数|取数.*财务/u
const suppliedNotice = '（本次登录凭据已通过本地安全通道更新，无需再次输入。）'
const missingNotice =
  '（消息中的账号密码已隐藏，凭据未完整提供；需要时请通过专用账号密码表单输入。）'

function readCredentialValue(
  text: string,
  start: number,
  initialEnd: number,
  next: number,
) {
  let end = initialEnd
  let value = text.slice(start, end).trim()
  if (next === end && next < text.length)
    value = value.replace(/[,，;；]+$/u, '').trimEnd()
  const quote = ({ '"': '"', "'": "'", '“': '”' } as Record<string, string>)[
    value[0]
  ]
  if (quote) {
    if (value.endsWith(quote) && value.length > 1) value = value.slice(1, -1)
    else {
      // An unfinished quoted value can span lines. Hide it completely.
      const closing = text.indexOf(quote, start + 1)
      end = closing >= end ? closing + 1 : text.length
      value = ''
    }
  } else if (/\s/u.test(value)) value = ''
  return { value, end }
}

/** Parse explicit labels locally. No model, storage, URL or logging is involved. */
export function extractInlineFinanceCredentials(
  text: string,
  mentions: SkillMention[] = [],
): {
  text: string
  credentials?: InlineFinanceCredentials
  hasCredentialFields: boolean
  skillMentions?: SkillMention[]
} {
  const fields = [
    ...text.matchAll(
      /(^|[\s,，;；])(?:登录)?(账号|用户名|密码|account|username|password)[ \t]*[:：=][ \t]*/gimu,
    ),
  ]
  if (!fields.length) return { text, hasCredentialFields: false }
  const values = { account: [] as string[], password: [] as string[] }
  const ranges: Array<{ start: number; end: number }> = []
  for (const [index, field] of fields.entries()) {
    const start = field.index + field[1].length
    const valueStart = field.index + field[0].length
    const newline = text.indexOf('\n', valueStart)
    const next = fields[index + 1]?.index ?? text.length
    const { value, end } = readCredentialValue(
      text,
      valueStart,
      Math.min(newline < 0 ? text.length : newline, next),
      next,
    )
    const key = /^(?:密码|password)$/iu.test(field[2]) ? 'password' : 'account'
    values[key].push(key === 'account' ? value.trim() : value)
    ranges.push({ start, end })
  }
  const merged: Array<{ start: number; end: number }> = []
  for (const range of ranges) {
    const previous = merged.at(-1)
    if (previous && range.start <= previous.end)
      previous.end = Math.max(previous.end, range.end)
    else merged.push(range)
  }
  let sanitized = text
  for (const range of [...merged].reverse())
    sanitized = sanitized.slice(0, range.start) + sanitized.slice(range.end)
  const trimmedStart = sanitized.length - sanitized.trimStart().length
  const skillMentions = mentions.flatMap((mention) => {
    const end = mention.start + mention.name.length
    let start = mention.start - trimmedStart
    for (const range of merged) {
      if (end <= range.start) break
      // Never send a chip whose displayed name overlaps credential text.
      if (mention.start < range.end) return []
      start -= range.end - range.start
    }
    return [{ ...mention, start }]
  })
  const account = values.account[0] ?? ''
  const password = values.password[0] ?? ''
  const complete =
    values.account.length === 1 &&
    values.password.length === 1 &&
    account &&
    password &&
    !account.includes('\0') &&
    !password.includes('\0') &&
    new TextEncoder().encode(account).length <= 1024 &&
    new TextEncoder().encode(password).length <= 4096
  return {
    text: `${sanitized.trim()}\n${complete ? suppliedNotice : missingNotice}`.trim(),
    hasCredentialFields: true,
    ...(mentions.length ? { skillMentions } : {}),
    ...(complete ? { credentials: { account, password } } : {}),
  }
}

async function hasPendingFinanceRequest(
  conversationId?: string,
): Promise<boolean> {
  if (
    !conversationId ||
    typeof chrome === 'undefined' ||
    typeof chrome.browserOS?.getTemporaryCredentialRequest !== 'function'
  )
    return false
  return new Promise((resolve) => {
    chrome.browserOS.getTemporaryCredentialRequest(
      conversationId,
      (request) => {
        const failed = !!chrome.runtime.lastError
        resolve(!failed && request?.skillId === 'trigger-finance-audit')
      },
    )
  })
}

/** Must run before staging a message, building a URL, or adding chat history. */
export async function prepareFinanceMessage(
  text: string,
  conversationId?: string,
): Promise<string> {
  return (await prepareFinanceDraft({ text }, conversationId)).text
}

export async function prepareFinanceDraft(
  draft: { text: string; skillMentions?: SkillMention[] },
  conversationId?: string,
) {
  const { text } = draft
  const mentions = readSkillMentions(text, draft.skillMentions)
  const extracted = extractInlineFinanceCredentials(text, mentions)
  if (!extracted.hasCredentialFields) return { text, skillMentions: mentions }
  if (
    !financeIntent.test(text) &&
    !mentions.some(({ skillId }) => skillId === 'trigger-finance-audit') &&
    !(await hasPendingFinanceRequest(conversationId))
  )
    return { text, skillMentions: mentions }
  const sanitized = {
    text: extracted.text,
    skillMentions: readSkillMentions(extracted.text, extracted.skillMentions),
  }
  if (!extracted.credentials) return sanitized
  const credentials = extracted.credentials
  try {
    if (
      typeof chrome === 'undefined' ||
      typeof chrome.browserOS?.provideTemporaryCredentials !== 'function'
    ) {
      throw new Error('unavailable')
    }
    const accepted = await new Promise<boolean>((resolve) => {
      chrome.browserOS.provideTemporaryCredentials(
        'trigger-finance-audit',
        credentials.account,
        credentials.password,
        (value) => {
          const failed = !!chrome.runtime.lastError
          resolve(!failed && value)
        },
      )
    })
    if (!accepted) throw new Error('rejected')
    return sanitized
  } catch {
    // Do not forward native errors, which can include argument validation data.
    throw new Error(
      '无法安全接收消息中的登录凭据，请更新浏览器，或仅发送取数指令后通过专用表单输入账号和密码。',
    )
  } finally {
    credentials.account = ''
    credentials.password = ''
  }
}
