import {
  authorizeDiagnosticsExport,
  type CallerAccessResolver,
} from '@browseros/harness-core/access/caller-access'
import type { RecentDiagnosticsReader } from '@browseros/harness-core-api/ports/observability'
import type { HarnessPersistence } from '@browseros/harness-core-api/ports/persistence'
import type { DiagnosticsExportQuery } from '@browseros/harness-core-api/runtime-facade'
import type { createDiagnosticExportStore } from '@browseros/harness-observability/diagnostics/export-store'
import { DiagnosticsExportParamsSchema } from '@browseros/harness-protocol/app/diagnostics'
import { artifactPublishFailure, bindArtifactDownload } from './artifact-export'
import {
  bindAuthorizedThreadRead,
  confirmThread,
} from './authorized-thread-read'
import { confirmDiagnosticTarget } from './diagnostics-read'

/** 继续使用诊断导出权限及原观测窗口。 */
export function bindDiagnosticsExport(
  access: CallerAccessResolver,
  persistence: Pick<HarnessPersistence, 'read'>,
  readRecent: RecentDiagnosticsReader,
  store: ReturnType<typeof createDiagnosticExportStore>,
) {
  const scopedRead = bindAuthorizedThreadRead(
    access,
    persistence,
    authorizeDiagnosticsExport,
  )

  const create: DiagnosticsExportQuery = async (caller, input, options) => {
    const params = DiagnosticsExportParamsSchema.parse(input)
    const allowed = await scopedRead(
      caller,
      params,
      options,
      confirmDiagnosticTarget(params),
    )
    if (!allowed.ok) return allowed
    const signal = options?.signal
    signal?.throwIfAborted()
    const scope = allowed.value.scope
    const result = store.publish(scope, readRecent(scope, params), signal)
    return result.status === 'published'
      ? { ok: true, value: { artifact: result.ref } }
      : artifactPublishFailure(result.status)
  }

  const download = bindArtifactDownload(
    access.hostEpoch,
    store,
    (caller, threadId, signal) =>
      scopedRead(caller, { threadId }, { signal }, confirmThread),
  )
  return { create, download, discard: store.discard }
}
