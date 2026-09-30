import { describe, expect, it, mock } from 'bun:test'
import { createElement, type FC } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

mock.module('./local/LocalChatHistory', () => ({
  LocalChatHistory: () => createElement('div', { 'data-testid': 'local' }),
}))

const { ChatHistory } = (await import('./ChatHistory')) as { ChatHistory: FC }

function render() {
  return renderToStaticMarkup(createElement(ChatHistory))
}

describe('ChatHistory', () => {
  it('always shows the local list', () => {
    expect(render()).toContain('data-testid="local"')
  })

  it('never renders cloud history', () => {
    expect(render()).not.toContain('data-testid="cloud"')
  })

  it('renders the local list in one scroll container', () => {
    const html = render()
    expect((html.match(/<main/g) ?? []).length).toBe(1)
    expect(html).toContain('overflow-y-auto')
  })
})
