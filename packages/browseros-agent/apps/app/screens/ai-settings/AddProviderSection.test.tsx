import { describe, expect, it, mock } from 'bun:test'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { providerTemplates } from '@/lib/llm-providers/providerTemplates'
import { setupReactRoot } from '../../../../packages/harness/client-ui/tests/react-root'
import type { AddProviderSectionProps } from './AddProviderSection'

mock.module('@/lib/llm-providers/providerIcons', () => ({
  ProviderIcon: ({ type }: { type: string }) => (
    <span data-provider-icon={type} />
  ),
}))

const { AddProviderSection } = await import('./AddProviderSection')
let root: Root
let container: HTMLElement
setupReactRoot((renderRoot, element) => {
  root = renderRoot
  container = element
})

async function render() {
  const onCreateAgent = mock(() => {})
  const onCreateCustomAgent = mock(() => {})
  const onUseTemplate = mock<AddProviderSectionProps['onUseTemplate']>(() => {})
  await act(async () => {
    root.render(
      <AddProviderSection
        onCreateAgent={onCreateAgent}
        onCreateCustomAgent={onCreateCustomAgent}
        onUseTemplate={onUseTemplate}
      />,
    )
  })
  return { onCreateAgent, onCreateCustomAgent, onUseTemplate }
}

describe('AddProviderSection', () => {
  it('只展示 OpenAI 兼容模型，保留旧回调也不会开放其他入口', async () => {
    await render()
    expect(container.querySelector('h3')?.textContent).toBe('添加模型')
    expect(container.querySelectorAll('button, a, input')).toHaveLength(1)
    const button = container.querySelector('button')
    expect(button?.type).toBe('button')
    expect(button?.textContent).toContain('OpenAI 兼容模型')
    expect(button?.getAttribute('aria-label')).toBe('添加 OpenAI 兼容模型')
    expect(button?.querySelector('[aria-hidden="true"]')?.textContent).toBe(
      '添加',
    )
    expect(
      button?.querySelector('[data-provider-icon="openai-compatible"]'),
    ).not.toBeNull()
  })

  it('缺少兼容模板时隐藏入口，不回退到其他提供商', async () => {
    const originals = providerTemplates
    try {
      mock.module('@/lib/llm-providers/providerTemplates', () => ({
        providerTemplates: originals.filter(
          ({ id }) => id !== 'openai-compatible',
        ),
      }))
      const { onUseTemplate } = await render()
      expect(container.childElementCount).toBe(0)
      expect(onUseTemplate).not.toHaveBeenCalled()
    } finally {
      mock.module('@/lib/llm-providers/providerTemplates', () => ({
        providerTemplates: originals,
      }))
    }
  })

  it('仅在点击时传递原始兼容模板一次，不创建智能体', async () => {
    const { onUseTemplate, onCreateAgent, onCreateCustomAgent } = await render()
    const template = providerTemplates.find(
      ({ id }) => id === 'openai-compatible',
    )
    if (!template) throw new Error('缺少 OpenAI 兼容模型模板')
    expect(onUseTemplate).not.toHaveBeenCalled()
    await act(async () => container.querySelector('button')?.click())
    expect(onUseTemplate).toHaveBeenCalledTimes(1)
    expect(onUseTemplate.mock.calls[0]?.[0]).toBe(template)
    expect(onCreateAgent).not.toHaveBeenCalled()
    expect(onCreateCustomAgent).not.toHaveBeenCalled()
  })
})
