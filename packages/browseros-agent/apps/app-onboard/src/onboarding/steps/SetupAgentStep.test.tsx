import { describe, expect, it } from 'bun:test'
import {
  Children,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { SetupAgentStep } from './SetupAgentStep'

type ClickableElement = ReactElement<{
  children?: ReactNode
  onClick?: () => void
}>

function getText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (!isValidElement(node)) {
    return Children.toArray(node).map(getText).join('')
  }
  const props = node.props as { children?: ReactNode }
  return getText(props.children)
}

function findClickableByText(
  node: ReactNode,
  label: string,
): ClickableElement | null {
  for (const child of Children.toArray(node)) {
    if (!isValidElement(child)) continue
    const props = child.props as { children?: ReactNode; onClick?: () => void }
    if (
      typeof props.onClick === 'function' &&
      getText(props.children).includes(label)
    ) {
      return child as ClickableElement
    }
    const nested = findClickableByText(props.children, label)
    if (nested) return nested
  }
  return null
}

describe('SetupAgentStep', () => {
  it('renders only the supported provider brand marks', () => {
    const html = renderToStaticMarkup(
      <SetupAgentStep onSetup={() => undefined} onLater={() => undefined} />,
    )

    expect(html).toContain('设置你的')
    expect(html).toContain('支持的大模型服务提供商')
    expect(html).toContain('DeepSeek')
    expect(html).toContain('Qwen')
    expect(html).toContain('设置我的智能体')
    expect((html.match(/<svg/g) ?? []).length).toBe(3)
  })

  it('wires the primary CTA to setup', () => {
    let setup = false
    const tree = SetupAgentStep({
      onSetup: () => {
        setup = true
      },
      onLater: () => undefined,
    })

    const button = findClickableByText(tree, '设置我的智能体')
    expect(button).not.toBeNull()

    button?.props.onClick?.()
    expect(setup).toBe(true)
  })
})
