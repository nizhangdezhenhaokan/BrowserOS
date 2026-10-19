import { z } from 'zod/v4'
import { defineTool, errorResult, textResult } from './framework'

export const tabs = defineTool({
  name: 'tabs',
  description:
    '管理浏览器标签页：`list` 返回所有已打开页面，`active` 显示当前前台页面，`new` 打开新页面，`close` 关闭页面。如果任务会干扰用户正在使用的标签页，应优先复制该页面：从 `list` 取得其 URL，再通过 `tabs new` 打开副本并在其中操作。',
  input: z
    .object({
      action: z.enum(['list', 'active', 'new', 'close']).default('list'),
      url: z
        .string()
        .optional()
        .describe('action="new" 时打开的网址，默认为 about:blank。'),
      background: z
        .boolean()
        .default(true)
        .describe('action="new" 时在后台打开，不抢占焦点。'),
      page: z
        .number()
        .int()
        .optional()
        .describe('action="close" 时要关闭的页面 ID。'),
    })
    .strict(),
  annotations: {
    title: '管理标签页',
    destructiveHint: true,
    openWorldHint: true,
  },
  handler: async (args, ctx) => {
    switch (args.action) {
      case 'list': {
        const pages = await ctx.session.pages.list()
        const lines = pages.map(formatPageLine)
        return textResult(lines.join('\n') || '(no open pages)', {
          pages: pages.map((p) => ({
            page: p.pageId,
            url: p.url,
            title: p.title,
          })),
        })
      }
      case 'active': {
        const page = await ctx.session.pages.getActive()
        if (!page) {
          return errorResult('tabs active: no active page found.')
        }
        return textResult(`Active page: ${formatPageLine(page)}`, {
          action: 'active',
          page,
        })
      }
      case 'new': {
        const page = await ctx.session.pages.newPage(
          args.url ?? 'about:blank',
          {
            background: args.background,
            windowId: ctx.defaultWindowId,
            tabGroupId: ctx.defaultTabGroupId,
          },
        )
        return textResult(`opened page ${page}`, { page })
      }
      case 'close': {
        if (args.page === undefined) {
          return errorResult('tabs close: page is required.')
        }
        await ctx.session.pages.close(args.page)
        return textResult(`closed page ${args.page}`, { page: args.page })
      }
      default:
        return errorResult('tabs: unsupported action.')
    }
  },
})

function formatPageLine(page: { pageId: number; url: string; title?: string }) {
  return `[${page.pageId}] ${page.url}${page.title ? ` (${page.title})` : ''}`
}
