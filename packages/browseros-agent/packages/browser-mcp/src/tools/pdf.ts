import { z } from 'zod/v4'
import { defineTool, textResult } from './framework'
import { writeTempToolOutputBinaryFile } from './output-file'

export const pdf = defineTool({
  name: 'pdf',
  description:
    '将页面打印为 PDF，保存到 BrowserOS 输出文件并返回路径。适合归档页面或作为文档阅读；提取文本时优先使用 read。',
  input: z
    .object({
      page: z.number().int().describe('来自 `tabs` 的页面 ID。'),
      landscape: z.boolean().optional().describe('使用横向页面。'),
      background: z
        .boolean()
        .optional()
        .describe('printBackground 的兼容别名。'),
      printBackground: z.boolean().optional().describe('打印背景图形。'),
      preferCSSPageSize: z
        .boolean()
        .default(false)
        .describe('页面定义了 CSS 页面尺寸时使用该尺寸。'),
    })
    .strict(),
  annotations: { title: '将页面保存为 PDF', readOnlyHint: true },
  handler: async (args, ctx) => {
    const { session } = await ctx.session.pages.getSession(args.page)
    const { data } = await session.Page.printToPDF({
      landscape: args.landscape ?? false,
      printBackground: args.printBackground ?? args.background ?? true,
      preferCSSPageSize: args.preferCSSPageSize,
    })
    const bytes = Buffer.from(data, 'base64')
    const path = await writeTempToolOutputBinaryFile({
      toolName: 'pdf',
      extension: 'pdf',
      content: bytes,
    })
    return textResult(
      `Saved page ${args.page} as PDF (${bytes.length} bytes) to: ${path}`,
      {
        page: args.page,
        path,
        bytes: bytes.length,
      },
    )
  },
})
