import { storage } from '@wxt-dev/storage'
import { z } from 'zod'

const key = 'session:harness.workspace.grant-invalidation'
const sourceId = crypto.randomUUID()
const hintSchema = z.strictObject({
  changeId: z.uuid(),
  sourceId: z.uuid(),
})

/** 参考项目的跨页 revision 监听。会话存储只承载变更提示，授权由 Host 提供。 */
export async function publishHarnessWorkspaceGrantInvalidation() {
  try {
    await storage.setItem(key, { changeId: crypto.randomUUID(), sourceId })
  } catch {
    // 提示发送故障不改变原生授权操作的回执。
  }
}

export function watchHarnessWorkspaceGrantInvalidation(onChange: () => void) {
  try {
    return storage.watch<unknown>(key, (value) => {
      const hint = hintSchema.safeParse(value)
      if (hint.success && hint.data.sourceId !== sourceId) onChange()
    })
  } catch {
    // 会话存储不可用时，当前页继续沿用 Host 查询和原生回执。
    return () => {}
  }
}
