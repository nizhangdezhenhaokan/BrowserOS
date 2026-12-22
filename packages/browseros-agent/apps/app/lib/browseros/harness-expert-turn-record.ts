import { ExpertTurnAdmissionParamsSchema } from '@browseros/harness-protocol/app/expert-turn'
import { TurnStartResultSchema } from '@browseros/harness-protocol/app/turn'
import { storage } from '@wxt-dev/storage'
import { z } from 'zod'
import {
  type HarnessReceiptBinding,
  harnessReceiptBindingSchema,
  pendingAdmissionIdentity,
  sameHarnessReceiptBinding,
  watchSessionRecords,
  withSessionLock,
} from './harness-session-receipt'

const key = 'session:harness.expert.text-turn'
// 会话只保留原请求定位、正文指纹和待核对动作。没有原文、回复、决定、远端标识或可重放凭据。
const attempt = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('approval'),
    id: z.uuid(),
    approvalId: z.string().min(1),
    invocationId: z.string().min(1),
  }),
  z.strictObject({ kind: z.literal('interrupt'), id: z.uuid() }),
  z.strictObject({
    kind: z.literal('cancel'),
    id: z.uuid(),
    taskId: z.uuidv4(),
    expectedVersion: z.int().nonnegative(),
  }),
  z.strictObject({
    kind: z.literal('cancel-approval'),
    id: z.uuid(),
    taskId: z.uuidv4(),
    version: z.int().positive(),
    threadId: z.string().min(1),
    turnId: z.string().min(1),
    approvalId: z.string().min(1),
    invocationId: z.string().min(1),
  }),
  z.strictObject({
    kind: z.literal('query'),
    id: z.uuid(),
    taskId: z.uuidv4(),
    expectedVersion: z.int().nonnegative(),
  }),
])
const record = harnessReceiptBindingSchema
  .extend({
    request: ExpertTurnAdmissionParamsSchema,
    receipt: TurnStartResultSchema.optional(),
    attempt: attempt.optional(),
  })
  .refine((entry) =>
    entry.receipt
      ? entry.request.threadId === entry.receipt.threadId
      : !entry.attempt,
  )
export type ExpertTurnRecord = z.infer<typeof record>

export function recordId(saved: ExpertTurnRecord) {
  const { expertId, expertRevision, textDigest } = saved.request
  return JSON.stringify([
    pendingAdmissionIdentity(saved),
    expertId,
    expertRevision,
    textDigest,
  ])
}

export async function readExpertRecord() {
  const value = await storage.getItem<unknown>(key)
  return value == null ? null : record.parse(value)
}

export function watchExpertRecord(
  notify: (value: ExpertTurnRecord | null) => void,
) {
  return watchSessionRecords(
    key,
    () => readExpertRecord().catch(() => null),
    notify,
  )
}

function matches(current: ExpertTurnRecord | null, expected: ExpertTurnRecord) {
  return (
    !!current &&
    recordId(current) === recordId(expected) &&
    JSON.stringify(current.receipt) === JSON.stringify(expected.receipt) &&
    JSON.stringify(current.attempt) === JSON.stringify(expected.attempt)
  )
}

export async function requireExpertRecord(expected: ExpertTurnRecord) {
  if (!matches(await readExpertRecord(), expected))
    throw new Error('专家任务记录已变化')
}

/** 检查、登记分开于网络请求。每份答复只能推进它实际看到的登记。 */
export async function updateExpertRecord(
  expected: ExpertTurnRecord | null,
  next: ExpertTurnRecord | null,
  signal?: AbortSignal,
) {
  const saved = await withSessionLock(
    key,
    async () => {
      const current = await readExpertRecord()
      if (
        expected
          ? !matches(current, expected)
          : current && (!next || sameHarnessReceiptBinding(current, next))
      )
        return false
      signal?.throwIfAborted()
      if (next) await storage.setItem(key, record.parse(next))
      else await storage.removeItem(key)
      return true
    },
    signal,
  )
  return saved === true
}

function actionKey({ hostEpoch, profileId, subjectId }: HarnessReceiptBinding) {
  return JSON.stringify([key, 'action', hostEpoch, profileId, subjectId])
}

/** 写入占位会唤醒全部面板。等写请求离开后才为原记录取票，避免抢占两条连接。 */
export async function waitForExpertAction(
  saved: ExpertTurnRecord,
  signal: AbortSignal,
) {
  await globalThis.navigator?.locks?.request(
    actionKey(saved),
    { mode: 'shared', signal },
    async () => {},
  )
  signal.throwIfAborted()
  await requireExpertRecord(saved)
}

/** 命令同一时间只允许一个面板发出。不排队、不自动重复。网络失败不删除已写的定位。 */
export async function singleExpertAction<T>(
  binding: HarnessReceiptBinding,
  work: () => Promise<T>,
  busy?: T,
) {
  const locks = globalThis.navigator?.locks
  if (!locks) throw new Error('无法保护本次跨页操作')
  return locks.request(
    actionKey(binding),
    { ifAvailable: true },
    async (lock) => {
      if (!lock) {
        if (busy !== undefined) return busy
        throw new Error('另一个面板正在处理任务')
      }
      return work()
    },
  )
}

export { harnessTextDigest as expertTextDigest } from './harness-session-receipt'
