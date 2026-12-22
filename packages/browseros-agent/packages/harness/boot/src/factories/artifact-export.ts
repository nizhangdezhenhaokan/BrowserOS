import type {
  CallerContext,
  ExecutionPrincipal,
} from '@browseros/harness-core-api/execution-context'
import type { PersistenceScope } from '@browseros/harness-core-api/ports/persistence'
import type { RuntimeResult } from '@browseros/harness-core-api/runtime-facade'
import type { createArtifactExportStore } from '@browseros/harness-observability/artifacts/export-store'
import {
  ArtifactIdSchema,
  type ArtifactRef,
} from '@browseros/harness-protocol/artifacts/reference'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { sameThreadGrant } from './authorized-thread-read'

/** HTTP 从受管产物取得类型和完整正文。 */
export type ArtifactDownload = (
  principal: ExecutionPrincipal,
  artifactId: string,
  signal: AbortSignal,
  signedCaller?: Extract<CallerContext, { type: 'connection' }>,
) => Promise<{ readonly kind: ArtifactRef['kind']; readonly body: Blob } | null>

export function bindArtifactDownload<T extends ArtifactRef>(
  hostEpoch: CallerContext['hostEpoch'],
  store: Pick<ReturnType<typeof createArtifactExportStore<T>>, 'find' | 'open'>,
  authorize: (
    caller: CallerContext,
    threadId: string,
    signal: AbortSignal,
  ) => Promise<RuntimeResult<{ readonly scope: PersistenceScope }>>,
): ArtifactDownload {
  return async (principal, artifactId, signal, signedCaller) => {
    if (
      signedCaller &&
      (signedCaller.type !== 'connection' ||
        signedCaller.hostEpoch !== hostEpoch ||
        signedCaller.session.profileId !== principal.profileId ||
        signedCaller.session.subjectId !== principal.subjectId)
    )
      return null
    signal.throwIfAborted()
    const parsed = ArtifactIdSchema.safeParse(artifactId)
    if (!parsed.success) return null
    const original = store.find(parsed.data, principal)
    if (!original) return null
    const allowed = await authorize(
      signedCaller ?? { type: 'internal', principal, hostEpoch },
      original.threadId,
      signal,
    )
    if (!allowed.ok || !sameThreadGrant(original.scope, allowed.value.scope))
      return null
    const body = store.open(original, signal)
    return body ? { body, kind: original.ref.kind } : null
  }
}

export function artifactPublishFailure(
  status: 'closed' | 'full' | 'too-large',
): RuntimeResult<never> {
  if (status === 'closed')
    return {
      ok: false,
      error: {
        message: '导出已关闭',
        data: { code: HARNESS_ERROR_CODES.HOST_UNAVAILABLE, retryable: true },
      },
    }
  return {
    ok: false,
    error: {
      message: '产物超出导出容量',
      data: {
        code: HARNESS_ERROR_CODES.RESOURCE_EXHAUSTED,
        retryable: status === 'full',
      },
    },
  }
}

/** 同一 HTTP 路由借用已启用的产物服务，两者各自核对原绑定。 */
export function combineArtifactDownloads(
  diagnostics?: ArtifactDownload,
  rollout?: ArtifactDownload,
): ArtifactDownload | null {
  if (!diagnostics) return rollout ?? null
  if (!rollout) return diagnostics
  return async (...args) => (await diagnostics(...args)) ?? rollout(...args)
}
