import {
  authorizeDiagnosticsRead,
  type CallerAccessResolver,
} from '@browseros/harness-core/access/caller-access'
import type { RecentDiagnosticsReader } from '@browseros/harness-core-api/ports/observability'
import type { HarnessPersistence } from '@browseros/harness-core-api/ports/persistence'
import type { DiagnosticsReadQuery } from '@browseros/harness-core-api/runtime-facade'
import { DiagnosticsReadParamsSchema } from '@browseros/harness-protocol/app/diagnostics'
import {
  bindAuthorizedThreadRead,
  confirmThread,
} from './authorized-thread-read'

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
    const allowed = await scopedRead(caller, params, options, confirmThread)
    if (!allowed.ok) return allowed
    options?.signal?.throwIfAborted()
    return { ok: true, value: readRecent(allowed.value.scope, params) }
  }
}
