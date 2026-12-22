import type { PersistenceScope } from '@browseros/harness-core-api/ports/persistence'
import {
  DIAGNOSTICS_PACKAGE_VERSION,
  DiagnosticsExportPackageSchema,
  type DiagnosticsReadResult,
} from '@browseros/harness-protocol/app/diagnostics'
import {
  DIAGNOSTICS_ARTIFACT_MEDIA_TYPE,
  type DiagnosticsArtifactRef,
} from '@browseros/harness-protocol/artifacts/reference'
import {
  type ArtifactExportStoreOptions,
  createArtifactExportStore,
} from '../artifacts/export-store'

export type DiagnosticExportStoreOptions = ArtifactExportStoreOptions

/** 保留诊断包格式和配额，复用完整产物的保留及授权绑定。 */
export function createDiagnosticExportStore(
  options: DiagnosticExportStoreOptions,
  now: () => number,
) {
  const store = createArtifactExportStore(
    options,
    now,
    (fields): DiagnosticsArtifactRef => ({
      ...fields,
      kind: 'thread-diagnostics',
      mediaType: DIAGNOSTICS_ARTIFACT_MEDIA_TYPE,
    }),
  )
  return {
    find: store.find,
    discard: store.discard,
    open: store.open,
    stop: store.stop,
    publish(
      scope: PersistenceScope,
      diagnostics: DiagnosticsReadResult,
      signal?: AbortSignal,
    ) {
      return store.publish(
        scope,
        diagnostics.threadId,
        (createdAt, limit) => {
          const payload = DiagnosticsExportPackageSchema.parse({
            manifest: {
              version: DIAGNOSTICS_PACKAGE_VERSION,
              kind: 'thread-diagnostics',
              createdAt,
            },
            diagnostics,
          })
          const json = JSON.stringify(payload)
          return Buffer.byteLength(json, 'utf8') > limit
            ? null
            : new Blob([json], { type: DIAGNOSTICS_ARTIFACT_MEDIA_TYPE })
        },
        signal,
      )
    },
  }
}
