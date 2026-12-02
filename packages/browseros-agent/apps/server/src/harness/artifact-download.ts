import type { HostControlPlaneContext } from '@browseros/harness-boot/lifecycle/host-lifecycle'
import type { ExecutionPrincipal } from '@browseros/harness-core-api/execution-context'
import {
  ArtifactIdSchema,
  DIAGNOSTICS_ARTIFACT_MEDIA_TYPE,
  ROLLOUT_ARTIFACT_MEDIA_TYPE,
} from '@browseros/harness-protocol/artifacts/reference'

export const ARTIFACT_DOWNLOAD_PREFIX = '/harness/artifacts/'

type Download = NonNullable<
  ReturnType<HostControlPlaneContext['getServices']>
>['downloadArtifact']

const artifactHeaders = {
  'thread-diagnostics': {
    mediaType: DIAGNOSTICS_ARTIFACT_MEDIA_TYPE,
    filename: 'thread-diagnostics.json',
  },
  'thread-rollout': {
    mediaType: ROLLOUT_ARTIFACT_MEDIA_TYPE,
    filename: 'thread-rollout.jsonl',
  },
} as const

function empty(status: number) {
  return new Response(null, {
    status,
    headers: { 'cache-control': 'no-store' },
  })
}

/** 下载与 RPC 共用 Host 认证。只在完成当前授权后交给 Bun 发送完整附件。 */
export function createArtifactDownloadHandler(
  authenticate: (request: Request) => ExecutionPrincipal | null,
  origins: ReadonlySet<string>,
  maxPending: number,
) {
  const pending = new Set<Promise<Response>>()

  async function requestArtifact(
    request: Request,
    artifactId: string,
    download: Download,
    lifetime: AbortSignal,
  ): Promise<Response> {
    if (request.method !== 'GET') return empty(405)
    if (!download || !ArtifactIdSchema.safeParse(artifactId).success)
      return empty(404)
    const origin = request.headers.get('origin')
    if (origin !== null && !origins.has(origin)) return empty(403)
    const principal = authenticate(request)
    if (!principal) return empty(401)

    const signal = AbortSignal.any([request.signal, lifetime])
    try {
      signal.throwIfAborted()
      const { profileId, subjectId } = principal
      const artifact = await download(
        { profileId, subjectId },
        artifactId,
        signal,
      )
      signal.throwIfAborted()
      if (!artifact) return empty(404)
      const { mediaType, filename } = artifactHeaders[artifact.kind]
      return new Response(artifact.body, {
        headers: {
          'cache-control': 'no-store',
          'content-type': mediaType,
          'content-disposition': `attachment; filename="${filename}"`,
          'content-length': String(artifact.body.size),
          'x-content-type-options': 'nosniff',
        },
      })
    } catch {
      // 底层异常可能含路径或策略细节，HTTP 端只返回状态。
      return empty(signal.aborted ? 503 : 500)
    }
  }

  return {
    handle(
      request: Request,
      path: string,
      download: Download,
      lifetime: AbortSignal,
    ) {
      if (lifetime.aborted) return empty(503)
      if (pending.size >= maxPending) return empty(429)
      const task = requestArtifact(
        request,
        path.slice(ARTIFACT_DOWNLOAD_PREFIX.length),
        download,
        lifetime,
      ).finally(() => pending.delete(task))
      pending.add(task)
      return task
    },
    async drain() {
      await Promise.all(pending)
    },
  }
}
