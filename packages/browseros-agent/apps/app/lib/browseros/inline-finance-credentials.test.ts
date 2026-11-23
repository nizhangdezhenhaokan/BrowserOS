import { afterEach, describe, expect, it } from 'bun:test'
import {
  extractInlineFinanceCredentials,
  prepareFinanceDraft,
  prepareFinanceMessage,
} from './inline-finance-credentials'

const originalChrome = globalThis.chrome
afterEach(() => {
  globalThis.chrome = originalChrome
})

describe('inline finance credentials', () => {
  it('keeps the ordinary no-credential task unchanged for the normal form flow', async () => {
    expect(await prepareFinanceMessage('帮我激活会计处取数')).toBe(
      '帮我激活会计处取数',
    )
  })

  it('extracts labelled credentials without putting them in the outgoing message', () => {
    for (const message of [
      '帮我激活会计处取数\n账号：fixture-user\n密码：fixture-pass',
      '帮我激活会计处取数，账号：fixture-user，密码：fixture-pass',
      '商旅取数\nusername=fixture-user\npassword=fixture-pass',
    ]) {
      const result = extractInlineFinanceCredentials(message)
      expect(result.credentials).toEqual({
        account: 'fixture-user',
        password: 'fixture-pass',
      })
      expect(result.text).not.toContain('fixture-user')
      expect(result.text).not.toContain('fixture-pass')
      expect(result.text).toContain('本地安全通道')
    }
  })

  it('preserves quoted password spaces and punctuation', () => {
    expect(
      extractInlineFinanceCredentials(
        '会计处取数\n账号：user\n密码："  a,b;:= 密码  "',
      ).credentials,
    ).toEqual({ account: 'user', password: '  a,b;:= 密码  ' })
  })

  it('does not expose the next line of a malformed quoted credential', () => {
    const result = extractInlineFinanceCredentials(
      '会计处取数\n账号：user\n密码："first\nprivate-next-line"',
    )
    expect(result.credentials).toBeUndefined()
    expect(result.text).not.toContain('private-next-line')
    expect(result.text).not.toContain('first')
  })

  it('redacts incomplete or ambiguous inputs and leaves them to the normal form', async () => {
    for (const fields of [
      '账号：fixture-user',
      '密码：fixture-pass',
      '账号：fixture-user\n密码：',
      '账号：one\n账号：two\n密码：fixture-pass',
      '账号：user\n密码：ambiguous value',
    ]) {
      const message = `会计处取数\n${fields}`
      const result = extractInlineFinanceCredentials(message)
      expect(result.credentials).toBeUndefined()
      expect(result.text).not.toContain('fixture-user')
      expect(result.text).not.toContain('fixture-pass')
      expect(result.text).toContain('专用账号密码表单')
      expect(await prepareFinanceMessage(message)).toBe(result.text)
    }
  })

  it('uses only the native credential API before returning redacted text', async () => {
    const calls: unknown[] = []
    globalThis.chrome = {
      runtime: {},
      browserOS: {
        provideTemporaryCredentials: (
          skill: string,
          account: string,
          password: string,
          callback: (value: boolean) => void,
        ) => {
          calls.push([skill, account, password])
          callback(true)
        },
      },
    } as never
    const text = await prepareFinanceMessage(
      '会计处取数\n账号：fixture-user\n密码：fixture-pass',
    )
    expect(calls).toEqual([
      ['trigger-finance-audit', 'fixture-user', 'fixture-pass'],
    ])
    expect(text).not.toContain('fixture-')
    expect(new URLSearchParams({ q: text }).toString()).not.toContain(
      'fixture-',
    )
  })

  it('accepts a credential-only reply when a finance form is pending', async () => {
    globalThis.chrome = {
      runtime: {},
      browserOS: {
        getTemporaryCredentialRequest: (
          _id: string,
          callback: (value: unknown) => void,
        ) => callback({ skillId: 'trigger-finance-audit' }),
        provideTemporaryCredentials: (
          _skill: string,
          _account: string,
          _password: string,
          callback: (value: boolean) => void,
        ) => callback(true),
      },
    } as never
    expect(
      await prepareFinanceMessage(
        '账号：user\n密码：pass',
        crypto.randomUUID(),
      ),
    ).toContain('本地安全通道')
  })

  it('does not reinterpret an unrelated task', async () => {
    const message = '访问测试网站\n账号：user\n密码：pass'
    expect(await prepareFinanceMessage(message)).toBe(message)
  })

  it('stops sending if the native credential store rejects the input', async () => {
    globalThis.chrome = {
      runtime: {},
      browserOS: {
        provideTemporaryCredentials: (
          _skill: string,
          _account: string,
          _password: string,
          callback: (value: boolean) => void,
        ) => callback(false),
      },
    } as never
    await expect(
      prepareFinanceMessage('会计处取数\n账号：user\n密码：pass'),
    ).rejects.toThrow('无法安全接收')
  })

  it('does not send plaintext when native support is missing or submission fails', async () => {
    const message = '会计处取数\n账号：user\n密码：pass'
    globalThis.chrome = undefined as never
    await expect(prepareFinanceMessage(message)).rejects.toThrow('无法安全接收')
    globalThis.chrome = {
      runtime: {},
      browserOS: {
        provideTemporaryCredentials: () => {
          throw new Error('private argument data')
        },
      },
    } as never
    await expect(prepareFinanceMessage(message)).rejects.toThrow('无法安全接收')
  })
  it('rebases skill positions after redaction and discards chips inside a credential', async () => {
    const text = '账号：expense-review\n请用 单据审核 做会计处取数'
    const draft = await prepareFinanceDraft({
      text,
      skillMentions: [
        {
          skillId: 'expense-review',
          name: 'expense-review',
          start: text.indexOf('expense-review'),
        },
        {
          skillId: 'review',
          name: '单据审核',
          start: text.indexOf('单据审核'),
        },
      ],
    })
    expect(draft.text).not.toContain('expense-review')
    expect(draft.skillMentions).toEqual([
      { skillId: 'review', name: '单据审核', start: 3 },
    ])
  })
})
