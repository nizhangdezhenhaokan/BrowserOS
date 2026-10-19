import { z } from 'zod/v4'
import { formatDiffResult } from './diff-format'
import { defineTool, textResult } from './framework'

export const diff = defineTool({
  name: 'diff',
  description:
    '显示自上次快照或差异读取以来的页面变化，无需重新输出完整页面结构即可检查操作效果。',
  input: z.object({ page: z.number().int() }).strict(),
  annotations: { title: '查看页面变化', readOnlyHint: true },
  handler: async (args, ctx) => {
    const d = await ctx.session.observe(args.page).diff()
    const origin =
      d.afterUrl ?? ctx.session.pages.getInfo(args.page)?.url ?? 'unknown'
    const formatted = await formatDiffResult(d, origin)
    return textResult(formatted.text, formatted.structured)
  },
})
