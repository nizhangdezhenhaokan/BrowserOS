import { createMathPlugin } from '@streamdown/math'
import { type ComponentProps, useMemo } from 'react'
import { Streamdown } from 'streamdown'
import { normalizeInlineLatex } from './markdown-math'

const math = createMathPlugin()

export function Markdown({
  children,
  plugins,
  ...props
}: ComponentProps<typeof Streamdown>) {
  const content = useMemo(
    () => normalizeInlineLatex(children ?? ''),
    [children],
  )

  return (
    <Streamdown {...props} plugins={{ ...plugins, math }}>
      {content}
    </Streamdown>
  )
}
