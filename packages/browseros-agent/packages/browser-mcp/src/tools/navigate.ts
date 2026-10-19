import { z } from 'zod/v4'
import { defineTool, errorResult } from './framework'

export const navigate = defineTool({
  name: 'navigate',
  description:
    '导航页面：加载 URL、后退、前进或刷新。返回操作后页面的新快照。导航会使之前的元素引用失效，旧的 [ref=eN] 不能继续使用。',
  input: z
    .object({
      page: z.number().int().describe('来自 `tabs` 的页面 ID。'),
      action: z.enum(['url', 'back', 'forward', 'reload']).default('url'),
      url: z.string().optional().describe('action="url" 时必须提供的网址。'),
    })
    .strict(),
  annotations: {
    title: '导航页面',
    destructiveHint: true,
  },
  handler: async (args, ctx, response) => {
    const nav = ctx.session.nav(args.page)
    switch (args.action) {
      case 'url':
        if (!args.url)
          return errorResult('navigate: url is required for action="url".')
        await nav.goto(args.url)
        break
      case 'back':
        await nav.back()
        break
      case 'forward':
        await nav.forward()
        break
      case 'reload':
        await nav.reload()
        break
    }

    const refreshed = await ctx.session.pages.refresh(args.page)
    const origin =
      refreshed?.url ?? ctx.session.pages.getInfo(args.page)?.url ?? 'unknown'
    response.text(`navigated (${args.action}) -> ${origin}`)
    response.data({ page: args.page, url: origin })
    response.includeSnapshot(args.page)
    return undefined
  },
})
