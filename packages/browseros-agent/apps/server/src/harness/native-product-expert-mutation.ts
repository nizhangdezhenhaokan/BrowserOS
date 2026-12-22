import type {
  HarnessPersistence,
  PersistenceScope,
  PersistenceTransaction,
} from '@browseros/harness-core-api/ports/persistence'
import type { HarnessErrorCode } from '@browseros/harness-protocol/rpc/errors'

export function expertFailure(
  code: Exclude<HarnessErrorCode, 'CURSOR_EXPIRED'>,
  message: string,
) {
  return {
    ok: false,
    error: { message, data: { code, retryable: false } },
  } as const
}

/** 一次事务只尝试一次。结果未知时只能按原请求回读并比对预先分配的后继批次。 */
export async function persistExpertMutation<
  Row extends { receipt: { discoveryId: string } },
>(
  storage: HarnessPersistence,
  scope: Extract<PersistenceScope, { access: 'write' }>,
  signal: AbortSignal,
  operation: {
    valid: () => boolean
    write: (tx: PersistenceTransaction) => Promise<boolean>
    find: () => Promise<Row | null>
    matches: (stored: Row) => boolean
    discoveryId: string
  },
) {
  const result = await storage
    .write(
      scope,
      async (tx) => {
        if (!operation.valid() || !(await operation.write(tx)))
          return { action: 'rollback', value: false }
        return {
          action: 'commit',
          value: true,
          checkCommit: () => (operation.valid() ? undefined : { value: false }),
        }
      },
      { signal },
    )
    .catch(() => undefined)
  if (result?.status === 'committed') return result.value === true
  if (result?.status === 'rolled-back') return false
  if (result?.status === 'failed') return 'failed'
  const row = await operation.find()
  if (!row) return false
  if (
    !operation.matches(row) ||
    row.receipt.discoveryId !== operation.discoveryId
  )
    throw new Error('专家操作回执与原提交不符')
  return true
}
