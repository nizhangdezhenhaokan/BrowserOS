import { createMathPlugin } from '@streamdown/math'
import { type ComponentProps, useMemo } from 'react'
import { Streamdown, type StreamdownTranslations } from 'streamdown'
import { normalizeInlineLatex } from './markdown-math'

const math = createMathPlugin()

const linkTranslations: Partial<StreamdownTranslations> = {
  openExternalLink: '是否打开外部链接？',
  externalLinkWarning: '即将访问外部网站。',
  copyLink: '复制链接',
  copied: '已复制',
  openLink: '打开链接',
  close: '关闭',
}

export function Markdown({
  children,
  plugins,
  translations,
  ...props
}: ComponentProps<typeof Streamdown>) {
  const content = useMemo(
    () => normalizeInlineLatex(children ?? ''),
    [children],
  )

  return (
    <Streamdown
      {...props}
      plugins={{ ...plugins, math }}
      translations={{ ...linkTranslations, ...translations }}
    >
      {content}
    </Streamdown>
  )
}
