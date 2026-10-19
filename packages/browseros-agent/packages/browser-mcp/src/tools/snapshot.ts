import { z } from 'zod/v4'
import { defineTool, textResult } from './framework'
import { formatSnapshotResult } from './snapshot-format'

export const snapshot = defineTool({
  name: 'snapshot',
  description:
    '获取页面的缩进式无障碍结构树。每个可操作元素包含稳定的 [ref=eN] 引用，可传给 `act`。iframe 内容会内联到结构树中。导航或页面大幅变化后应重新获取快照，因为原有引用已失效。操作流程从这里开始：snapshot → act → 读取返回的差异。',
  input: z
    .object({
      page: z.number().int().describe('来自 `tabs` 或 `navigate` 的页面 ID。'),
    })
    .strict(),
  annotations: { title: '获取页面无障碍快照', readOnlyHint: true },
  handler: async (args, ctx) => {
    const { text } = await ctx.session.observe(args.page).snapshot()
    const origin = ctx.session.pages.getInfo(args.page)?.url ?? 'unknown'
    const formatted = await formatSnapshotResult(text, origin)
    return textResult(formatted.text, {
      page: args.page,
      ...formatted.structured,
    })
  },
})
