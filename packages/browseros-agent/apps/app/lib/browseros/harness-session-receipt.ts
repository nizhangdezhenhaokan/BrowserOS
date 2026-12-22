import {
  type InitializeResult,
  InitializeResultSchema,
  InitializeSessionSchema,
} from '@browseros/harness-protocol/app/initialize'
import { storage } from '@wxt-dev/storage'
import { z } from 'zod'

type ConnectionIdentity = Pick<InitializeResult, 'hostEpoch' | 'session'>

export const harnessReceiptBindingSchema = z.strictObject({
  hostEpoch: InitializeResultSchema.out.shape.hostEpoch,
  ...InitializeSessionSchema.out.pick({ profileId: true, subjectId: true })
    .shape,
})
export type HarnessReceiptBinding = z.infer<typeof harnessReceiptBindingSchema>

type AdmissionIdentity = HarnessReceiptBinding & {
  request: { threadId: string; clientRequestId: string }
}

/** 同一会话中的不同主体、Thread 和原请求键分别登记。 */
export function pendingAdmissionIdentity({
  hostEpoch,
  profileId,
  subjectId,
  request: { threadId, clientRequestId },
}: AdmissionIdentity) {
  return JSON.stringify([
    hostEpoch,
    profileId,
    subjectId,
    threadId,
    clientRequestId,
  ])
}

/** 一项损坏不能遮住其他请求。同一键只保留最新的有效登记。 */
export function parsePendingAdmissions<
  T extends AdmissionIdentity & { admissionOrder: number },
>(entries: unknown[], schema: z.ZodType<T>) {
  const valid = entries.flatMap((value) => {
    const parsed = schema.safeParse(value)
    return parsed.success ? [parsed.data] : []
  })
  const seen = new Set<string>()
  return valid
    .sort((left, right) => right.admissionOrder - left.admissionOrder)
    .filter((entry) => {
      const identity = pendingAdmissionIdentity(entry)
      if (seen.has(identity)) return false
      seen.add(identity)
      return true
    })
}

/** 只在读写会话存储时持锁。视图退出时可撤回尚未取得的锁。 */
export async function withSessionLock<T>(
  key: string,
  update: () => Promise<T>,
  signal?: AbortSignal,
) {
  try {
    const locks = globalThis.navigator?.locks
    if (!locks) return
    return signal
      ? await locks.request(key, { signal }, update)
      : await locks.request(key, update)
  } catch {
    // 会话存储不可用时，保留当前页的跟踪能力。
  }
}

/** 复用工作区的精确移除流程。重读与写回在同一把会话锁内，匹配规则由原请求类型提供。 */
export function dismissSessionAdmission<
  T extends AdmissionIdentity & { admissionOrder: number },
>(
  key: `session:${string}`,
  read: () => Promise<{ entries: T[]; lastAdmissionOrder?: number }>,
  matches: (entry: T) => boolean,
  signal?: AbortSignal,
) {
  return withSessionLock(
    key,
    async () => {
      const registry = await read()
      if (signal?.aborted) return
      const pending = registry.entries.find(matches)
      if (!pending) return false
      const entries = registry.entries.filter((entry) => entry !== pending)
      // 工作区在空列表中保存最大序号。网页摘要已有独立的次序键。
      if (registry.lastAdmissionOrder !== undefined || entries.length)
        await storage.setItem(key, { ...registry, entries })
      else await storage.removeItem(key)
      return true
    },
    signal,
  )
}

/** 变更只触发本地重读，迟到读取和已卸载页面都不能更新入口。 */
export function watchSessionRecords<T>(
  key: `session:${string}`,
  read: () => Promise<T>,
  onChange: (records: T) => void,
) {
  let generation = 0
  let disposed = false
  // 浏览器通知和主动重读共用读取代次，避免迟到快照覆盖最新状态。
  async function refresh() {
    if (disposed) return
    const requested = ++generation
    const records = await read()
    if (!disposed && requested === generation) onChange(records)
  }

  let stopWatching = () => {}
  try {
    // 先监听再读取，覆盖其他设置页在初始化期间的写入。
    stopWatching = storage.watch(key, () => {
      void refresh()
    })
  } catch {
    // 无法监听时仍加载一次会话记录。
  }
  void refresh()
  return {
    refresh,
    unwatch() {
      disposed = true
      stopWatching()
    },
  }
}

/** 只从已握手的连接提取可跨连接核对的身份。 */
export function captureHarnessReceiptBinding({
  hostEpoch,
  session: { profileId, subjectId },
}: ConnectionIdentity): HarnessReceiptBinding {
  return { hostEpoch, profileId, subjectId }
}

export function sameHarnessReceiptBinding(
  saved: HarnessReceiptBinding,
  current: HarnessReceiptBinding,
) {
  return (
    saved.hostEpoch === current.hostEpoch &&
    saved.profileId === current.profileId &&
    saved.subjectId === current.subjectId
  )
}

/** 换票可改变连接 ID。原 Profile、主体和 Host 代仍须相同。 */
export function matchesHarnessReceiptBinding(
  saved: HarnessReceiptBinding,
  connection: ConnectionIdentity | undefined,
) {
  return (
    connection !== undefined &&
    sameHarnessReceiptBinding(saved, captureHarnessReceiptBinding(connection))
  )
}

/** 对保留空白的 UTF-8 原文取指纹，仅用于同一请求的持久证据比对。 */
export async function harnessTextDigest(text: string) {
  const bytes = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(text),
  )
  return Array.from(new Uint8Array(bytes), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
}
