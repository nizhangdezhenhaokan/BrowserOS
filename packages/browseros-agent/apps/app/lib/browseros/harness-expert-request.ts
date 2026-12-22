import { storage } from '@wxt-dev/storage'
import { withSessionLock } from './harness-session-receipt'

type Pending<T> = { readonly owner: string; readonly request: Readonly<T> }

/** 每个 Profile、主体和操作只保留一条待核对请求。会话锁不覆盖任何 RPC。 */
export function createExpertRequestStore<T extends object>(
  action: 'registration' | 'unregistration' | 'config-change',
  schema: { parse(value: unknown): T },
  sameRequest: (a: T, b: T) => boolean,
) {
  const key = (owner: string) =>
    `session:harness.expert.${action}.${encodeURIComponent(owner)}` as const
  async function saved(owner: string): Promise<Pending<T> | undefined> {
    const value = await storage.getItem<unknown>(key(owner))
    if (value == null) return
    return { owner, request: schema.parse(value) }
  }
  async function reserve({ owner, request }: Pending<T>, signal: AbortSignal) {
    const result = await withSessionLock(
      key(owner),
      async () => {
        const existing = await saved(owner)
        if (existing) return { existing }
        signal.throwIfAborted()
        await storage.setItem(key(owner), request)
        return { existing: undefined }
      },
      signal,
    )
    if (!result) throw new Error('无法保存专家原请求')
    return result.existing
  }
  function release({ owner, request }: Pending<T>) {
    return withSessionLock(key(owner), async () => {
      const current = await saved(owner)
      if (!current) return true
      if (!sameRequest(current.request, request)) return false
      await storage.removeItem(key(owner))
      return true
    })
  }
  return { saved, reserve, release }
}
