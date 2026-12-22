import { storage } from '@wxt-dev/storage'
import { z } from 'zod'
import { createSessionInterruptRegistry } from './harness-session-interrupt'
import {
  recentHarnessWorkspaceReceiptSchema,
  withWorkspaceSessionLock,
} from './harness-workspace-receipt'

export { isInterruptSettled as isWorkspaceInterruptSettled } from './harness-session-interrupt'

const pendingKey = 'session:harness.workspace.pending-interrupt'
const pendingSchema = z.strictObject({
  attemptId: z.uuid(),
  target: recentHarnessWorkspaceReceiptSchema,
  hiddenFromList: z.literal(true).optional(),
})

export type PendingHarnessWorkspaceInterrupt = z.infer<typeof pendingSchema>
const registry = createSessionInterruptRegistry(pendingKey, pendingSchema)
export const {
  read: readPendingHarnessWorkspaceInterrupts,
  reserve: reservePendingHarnessWorkspaceInterrupt,
  watch: watchPendingHarnessWorkspaceInterrupts,
  matches: matchesHarnessWorkspaceInterrupt,
  clear: clearPendingHarnessWorkspaceInterrupt,
} = registry

/** 在原登记位置切换显示状态，保留尝试的防重和只读核对能力。 */
export function setPendingHarnessWorkspaceInterruptHidden(
  selected: PendingHarnessWorkspaceInterrupt,
  hidden: boolean,
) {
  return withWorkspaceSessionLock(pendingKey, async () => {
    const entries = await registry.readStoredInterrupts()
    const pending = entries.find((stored) =>
      registry.matchesAttempt(stored, selected),
    )
    if (!pending) return false
    const { hiddenFromList, ...entry } = pending
    if (Boolean(hiddenFromList) === hidden) return true
    const updated = hidden ? { ...entry, hiddenFromList: true } : entry
    await storage.setItem(pendingKey, {
      entries: entries.map((stored) => (stored === pending ? updated : stored)),
    })
    return true
  })
}
