import { describe, expect, it } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { SetupStep } from './SetupStep'

describe('SetupStep', () => {
  it('announces preparation with an indeterminate themed indicator', () => {
    const html = renderToStaticMarkup(
      <SetupStep failed={false} onRetry={() => {}} />,
    )
    expect(html).toContain('正在完成设置')
    expect(html).toContain(
      '正在准备 GensideAI，请稍候。',
    )
    expect(html).toContain('role="status"')
    expect(html).toContain('motion-safe:animate-spin')
    expect(html).toContain('text-accent')
    expect(html).not.toContain('aria-valuenow')
    expect(html).not.toContain('重试')
  })

  it('announces a recoverable failure with one primary Retry action', () => {
    const html = renderToStaticMarkup(<SetupStep failed onRetry={() => {}} />)
    expect(html).toContain('设置未完成')
    expect(html).toContain('role="alert"')
    expect(html).toContain('重试')
    expect(html).toContain('bg-primary')
    expect(html).not.toContain('animate-spin')
    expect(html.match(/<button/g)).toHaveLength(1)
  })
})
