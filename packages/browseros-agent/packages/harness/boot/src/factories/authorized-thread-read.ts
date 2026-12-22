import type { CallerAccessResolver } from '@browseros/harness-core/access/caller-access'
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type {
  HarnessPersistence,
  PersistenceOperationOptions,
  PersistenceReadView,
  PersistenceScope,
} from '@browseros/harness-core-api/ports/persistence'
import type {
  RuntimeReadOptions,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import {
  type ThreadSnapshot,
  ThreadSnapshotSchema,
} from '@browseros/harness-protocol/app/thread'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'

type ThreadTarget = { readonly threadId: string }
type Authorize<Params extends ThreadTarget> = (
  access: CallerAccessResolver,
  caller: CallerContext,
  params: Readonly<Params>,
  options?: RuntimeReadOptions,
) => Promise<RuntimeResult<PersistenceScope>>

export function sameThreadGrant(
  left: PersistenceScope,
  right: PersistenceScope,
) {
  return (
    left.hostEpoch === right.hostEpoch &&
    left.principal.profileId === right.principal.profileId &&
    left.principal.subjectId === right.principal.subjectId &&
    left.authorization.scopeId === right.authorization.scopeId &&
    left.authorization.policyRevision === right.authorization.policyRevision
  )
}

export function staleThread(): RuntimeResult<never> {
  return {
    ok: false,
    error: {
      message: 'Thread 或事件边界不可读',
      data: { code: HARNESS_ERROR_CODES.STALE_RESOURCE, retryable: false },
    },
  }
}

/** 调用方选择具体方法的权限，读取只能在同一次 SQLite 视图中完成。 */
export function bindAuthorizedThreadRead<Params extends ThreadTarget>(
  access: CallerAccessResolver,
  persistence: Pick<HarnessPersistence, 'read'>,
  authorize: Authorize<Params>,
  priority?: PersistenceOperationOptions['priority'],
) {
  return async <Data>(
    caller: CallerContext,
    params: Readonly<Params>,
    options: RuntimeReadOptions | undefined,
    read: (
      view: PersistenceReadView,
      snapshot: ThreadSnapshot,
      scope: PersistenceScope,
    ) => Promise<RuntimeResult<Data>>,
  ): Promise<
    RuntimeResult<{ readonly scope: PersistenceScope; readonly data: Data }>
  > => {
    const signal = options?.signal
    const allowed = await authorize(access, caller, params, options)
    if (!allowed.ok) return allowed
    const scope = allowed.value
    const result = await persistence.read(
      scope,
      async (view): Promise<RuntimeResult<Data>> => {
        const raw = await view.threads.read(params.threadId)
        signal?.throwIfAborted()
        if (
          raw?.thread.threadId !== params.threadId ||
          raw.thread.profileId !== scope.principal.profileId
        )
          return staleThread()
        return read(view, ThreadSnapshotSchema.parse(raw), scope)
      },
      // 调度名额由可信工厂指定，只传给存储，调用方授权选项仍只允许 signal。
      priority ? { ...options, priority } : options,
    )
    signal?.throwIfAborted()
    if (!result.ok) return result

    // SQLite 等待期间可能已撤权或轮转。
    const current = await authorize(access, caller, params, options)
    if (!current.ok) return current
    if (!sameThreadGrant(scope, current.value))
      return {
        ok: false,
        error: {
          message: 'Thread 访问授权已变更',
          data: {
            code: HARNESS_ERROR_CODES.PERMISSION_DENIED,
            retryable: false,
          },
        },
      }
    signal?.throwIfAborted()
    return { ok: true, value: { scope: current.value, data: result.value } }
  }
}

export async function confirmThread(): Promise<RuntimeResult<void>> {
  return { ok: true, value: undefined }
}
