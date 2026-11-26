import { describe, expect, it } from 'bun:test'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { ConversationInput } from './ConversationInput'

function renderComposer(streaming: boolean, automation = false) {
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <ConversationInput
        variant="home"
        automationTasks={automation ? [] : undefined}
        streaming={streaming}
        disabled={streaming}
        allowSendWhileStreaming={false}
        placeholder="向智慧小财神发送指令或问答"
        onSend={() => {}}
        onStop={() => {}}
      />
    </QueryClientProvider>,
  )
}

describe('ConversationInput action', () => {
  it('replaces the sending spinner with one enabled stop button during execution', () => {
    const html = renderComposer(true)
    const buttons = html.match(/<button\b[^>]*>/g) ?? []
    const stopButtons = buttons.filter((button) =>
      button.includes('aria-label="停止当前对话"'),
    )

    expect(stopButtons).toHaveLength(1)
    expect(stopButtons[0]).not.toContain(' disabled=""')
    expect(html).not.toContain('id="ft-send-btn"')
    expect(html).not.toContain('animate-spin')
  })

  it('shows the send action while the conversation is idle', () => {
    const html = renderComposer(false)

    expect(html).toContain('id="ft-send-btn"')
    expect(html).toContain('aria-label="发送消息"')
    expect(html).not.toContain('aria-label="停止当前对话"')
  })

  it('shows the skill shortcut with the keyboard controls', () => {
    const html = renderComposer(false)

    expect(html).toContain('aria-placeholder="向智慧小财神发送指令或问答"')
    expect(html).toMatch(/<kbd[^>]*>\/<\/kbd>插入技能/)
  })

  it('includes automation tasks in the shortcut hint on the home composer', () => {
    expect(renderComposer(false, true)).toMatch(
      /<kbd[^>]*>\/<\/kbd>插入技能或自动化任务/,
    )
  })
})
