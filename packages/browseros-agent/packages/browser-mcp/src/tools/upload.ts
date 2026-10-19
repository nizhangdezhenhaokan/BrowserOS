import { z } from 'zod/v4'
import { defineTool, errorResult, textResult } from './framework'

export const upload = defineTool({
  name: 'upload',
  description:
    '使用上一次快照中的元素引用，为文件输入框设置一个或多个本地文件路径。用于 <input type="file"> 文件上传流程，文件必须存在于服务端文件系统中。',
  input: z
    .object({
      page: z.number().int().describe('来自 `tabs` 的页面 ID。'),
      ref: z
        .string()
        .describe('<input type="file"> 元素的引用标识，例如 "e12"。'),
      file: z.string().optional().describe('要上传的单个本地文件路径。'),
      files: z
        .array(z.string())
        .optional()
        .describe('要上传的本地文件路径列表。'),
    })
    .strict(),
  annotations: {
    title: '向页面上传文件',
    destructiveHint: true,
  },
  handler: async (args, ctx) => {
    const files = args.files ?? (args.file === undefined ? [] : [args.file])
    if (files.length === 0) {
      return errorResult('upload: provide file or files[].')
    }

    await ctx.session.input(args.page).uploadFile(args.ref, files)
    return textResult(`Uploaded ${files.length} file(s) to ${args.ref}`, {
      page: args.page,
      ref: args.ref,
      files,
      uploaded: files.length,
    })
  },
})
