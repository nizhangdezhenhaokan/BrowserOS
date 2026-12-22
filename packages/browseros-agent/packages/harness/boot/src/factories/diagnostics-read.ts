import {
  authorizeDiagnosticsRead,
  type CallerAccessResolver,
} from '@browseros/harness-core/access/caller-access'
import type { RecentDiagnosticsReader } from '@browseros/harness-core-api/ports/observability'
import type {
  HarnessPersistence,
  PersistenceReadView,
} from '@browseros/harness-core-api/ports/persistence'
import type { DiagnosticsReadQuery } from '@browseros/harness-core-api/runtime-facade'
import {
  type DiagnosticsReadParams,
  DiagnosticsReadParamsSchema,
} from '@browseros/harness-protocol/app/diagnostics'
import type { ThreadSnapshot } from '@browseros/harness-protocol/app/thread'
import {
  bindAuthorizedThreadRead,
  confirmThread,
  staleThread,
} from './authorized-thread-read'

/** 通用 Runtime 也不能将错误的 acceptedSeq 作为仅按 turnId 过滤的读取。 */
export function confirmDiagnosticTarget({
  threadId,
  execution,
}: DiagnosticsReadParams) {
  if (!execution) return confirmThread
  return async (view: PersistenceReadView, { throughSeq }: ThreadSnapshot) =>
    (await view.inspection?.owns({ threadId, throughSeq, execution }))
      ? confirmThread()
      : staleThread()
}

/** 按 Caller 授权和真实 Thread 归属读取本地诊断窗口。 */
export function bindDiagnosticsRead(
  access: CallerAccessResolver,
  persistence: Pick<HarnessPersistence, 'read'>,
  readRecent: RecentDiagnosticsReader,
): DiagnosticsReadQuery {
  const scopedRead = bindAuthorizedThreadRead(
    access,
    persistence,
    authorizeDiagnosticsRead,
  )
  return async (caller, input, options) => {
    const params = DiagnosticsReadParamsSchema.parse(input)
    const allowed = await scopedRead(
      caller,
      params,
      options,
      confirmDiagnosticTarget(params),
    )
    if (!allowed.ok) return allowed
    options?.signal?.throwIfAborted()
    return { ok: true, value: readRecent(allowed.value.scope, params) }
  }
}
