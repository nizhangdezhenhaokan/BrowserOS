import { describe, expect, it } from 'bun:test'
import {
  Children,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { WelcomeStep } from './WelcomeStep'

type ClickableElement = ReactElement<{
  children?: ReactNode
  onClick?: () => void
}>

function getText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node)
  }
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
    const props = child.props as {
      children?: ReactNode
      onClick?: () => void
    }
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

describe('WelcomeStep', () => {
  it('renders the setup CTA', () => {
    const html = renderToStaticMarkup(
      <WelcomeStep onPrimary={() => undefined} onSkip={() => undefined} />,
    )

    expect(html).toContain('欢迎使用')
    expect(html).toContain('GensideAI')
    expect(html).toContain('导入浏览器数据')
    expect(html).toContain('开始设置')
  })

  it('wires the skip CTA to skip setup', () => {
    let skipped = false
    const tree = WelcomeStep({
      onPrimary: () => undefined,
      onSkip: () => {
        skipped = true
      },
    })

    const skipButton = findClickableByText(tree, '暂时跳过')
    expect(skipButton).not.toBeNull()

    skipButton?.props.onClick?.()
    expect(skipped).toBe(true)
  })
})
