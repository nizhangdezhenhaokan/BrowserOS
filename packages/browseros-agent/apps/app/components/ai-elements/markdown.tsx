import {
  isSourceFileDownloadUrl,
  stripSourceFileDownloads,
  stripSourceSections,
} from '@browseros/shared/finance-rag/source-downloads'
import { createMathPlugin } from '@streamdown/math'
import { type ComponentProps, useMemo } from 'react'
import {
  defaultRehypePlugins,
  Streamdown,
  type StreamdownTranslations,
} from 'streamdown'
import { normalizeInlineLatex } from './markdown-math'

const math = createMathPlugin()

// Also cover reference-style links and raw HTML in saved conversations.
function rehypeDisableSourceDownloads() {
  type Node = {
    tagName?: string
    properties?: Record<string, unknown>
    children?: Node[]
  }
  return (tree: Node) => {
    const visit = (node: Node) => {
      if (
        node.tagName === 'a' &&
        typeof node.properties?.href === 'string' &&
        isSourceFileDownloadUrl(node.properties.href)
      ) {
        node.tagName = 'span'
        node.properties = {}
      }
      node.children?.forEach(visit)
    }
    visit(tree)
  }
}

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
  rehypePlugins,
  ...props
}: ComponentProps<typeof Streamdown>) {
  const content = useMemo(
    () =>
      normalizeInlineLatex(
        stripSourceFileDownloads(stripSourceSections(children ?? '')),
      ),
    [children],
  )

  return (
    <Streamdown
      {...props}
      plugins={{ ...plugins, math }}
      rehypePlugins={[
        ...(rehypePlugins ?? Object.values(defaultRehypePlugins)),
        rehypeDisableSourceDownloads,
      ]}
      translations={{ ...linkTranslations, ...translations }}
    >
      {content}
    </Streamdown>
  )
}
