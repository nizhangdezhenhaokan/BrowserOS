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
  it('renders the import entry as the only button', () => {
    const html = renderToStaticMarkup(
      <WelcomeStep onPrimary={() => undefined} />,
    )

    expect(html).toContain('欢迎使用')
    expect(html).toContain('智慧小财神')
    expect(html).toContain('导入浏览器数据')
    expect(html.match(/<button\b/g)).toHaveLength(1)
  })

  it('wires the button to open the import step', () => {
    let openedImport = false
    const tree = WelcomeStep({
      onPrimary: () => {
        openedImport = true
      },
    })

    const importButton = findClickableByText(tree, '导入浏览器数据')
    expect(importButton).not.toBeNull()

    importButton?.props.onClick?.()
    expect(openedImport).toBe(true)
  })
})
