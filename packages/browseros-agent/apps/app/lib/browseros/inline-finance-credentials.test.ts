import { describe, expect, it } from 'bun:test'
import { containsRetiredFinanceCredentials } from './inline-finance-credentials'

describe('retired finance credential input', () => {
  it.each([
    '帮我激活会计处取数\n账号：fixture-user\n密码：fixture-pass',
    '商旅取数，username=fixture-user，password=fixture-pass',
    '财务取数\n密码：fixture-pass',
  ])('blocks the format previously accepted by the bundled skill', (text) => {
    expect(containsRetiredFinanceCredentials(text)).toBe(true)
  })

  it('leaves other messages available', () => {
    expect(containsRetiredFinanceCredentials('请解释财务报告')).toBe(false)
    expect(
      containsRetiredFinanceCredentials('如何配置 password: 示例字段'),
    ).toBe(false)
    expect(containsRetiredFinanceCredentials('帮我查看会计处通知')).toBe(false)
  })
})
