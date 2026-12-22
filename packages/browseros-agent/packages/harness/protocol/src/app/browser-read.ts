import { z } from 'zod'

/** 只在请求了 Browser 选项的签名读中返回。原地固定，不透露工具句柄或授予。 */
export const BrowserReadSelectionSchema = z.strictObject({
  purpose: z.literal('page_outline'),
  pluginId: z.literal('browseros.page-outline'),
  version: z.literal('1'),
  schemaVersion: z.literal(1),
  generation: z.uuid(),
  configRevision: z.string().regex(/^[a-f0-9]{64}$/u),
})
export type BrowserReadSelection = z.infer<typeof BrowserReadSelectionSchema>

export const BROWSER_OUTLINE_BYTES = 2600
const encoder = new TextEncoder()
/** 只读候选格式。AX name 可含换行，不能当作 DOM 层次。 */
export function validOutlineText(text: string) {
  if (encoder.encode(JSON.stringify(text)).length > BROWSER_OUTLINE_BYTES)
    return false
  if (!text) return true
  const lines = text.split('\n')
  return (
    lines.length <= 12 &&
    lines.every(
      (line) =>
        /^(标题|提纲)候选 · [^\p{Cs}\p{Cc}\u2028-\u202e\u2066-\u2069]{1,128}$/u.test(
          line,
        ) &&
        line.slice(7).trim() === line.slice(7) &&
        line.length > 7,
    )
  )
}
