import { randomUUID } from 'node:crypto'
import type { ExecutionPrincipal } from '@browseros/harness-core-api/execution-context'
import type { PersistenceScope } from '@browseros/harness-core-api/ports/persistence'
import type { ArtifactRef } from '@browseros/harness-protocol/artifacts/reference'

export interface ArtifactExportStoreOptions {
  readonly maxArtifactBytes?: number
  readonly maxBytes?: number
  readonly maxArtifacts?: number
  readonly retentionMs?: number
}

type ReferenceFields = Pick<
  ArtifactRef,
  'artifactId' | 'byteLength' | 'expiresAt'
>

interface ExportBinding<T extends ArtifactRef> {
  readonly ref: Readonly<T>
  readonly scope: PersistenceScope
  readonly threadId: string
}

/** 每种产物有独立配额。只接纳完整 Blob，超限时保留原产物。 */
export function createArtifactExportStore<T extends ArtifactRef>(
  {
    maxArtifactBytes = 64 * 1024,
    maxBytes = 512 * 1024,
    maxArtifacts = 16,
    retentionMs = 5 * 60_000,
  }: ArtifactExportStoreOptions,
  now: () => number,
  makeReference: (fields: ReferenceFields) => T,
) {
  if (
    [maxArtifactBytes, maxBytes, maxArtifacts, retentionMs].some(
      (value) => !Number.isSafeInteger(value) || value < 1,
    )
  )
    throw new Error('导出容量和保留期必须为正安全整数')

  const maxPackageBytes = Math.min(maxArtifactBytes, maxBytes)
  const artifacts = new Map<
    string,
    { readonly binding: ExportBinding<T>; readonly body: Blob }
  >()
  let closed = false
  let bytes = 0
  let lastTime = 0

  function sweep() {
    const time = now()
    if (!Number.isSafeInteger(time) || time < 0) throw new Error('导出时钟无效')
    lastTime = Math.max(lastTime, time)
    for (const [id, { binding }] of artifacts) {
      if (binding.ref.expiresAt > lastTime) break
      artifacts.delete(id)
      bytes -= binding.ref.byteLength
    }
    return lastTime
  }

  return {
    maxPackageBytes,
    publish(
      scope: PersistenceScope,
      threadId: string,
      build: (createdAt: number, limit: number) => Blob | null,
      signal?: AbortSignal,
    ) {
      signal?.throwIfAborted()
      if (closed) return { status: 'closed' } as const
      const createdAt = sweep()
      if (createdAt > Number.MAX_SAFE_INTEGER - retentionMs)
        throw new Error('导出到期时间越界')
      if (artifacts.size >= maxArtifacts || bytes === maxBytes)
        return { status: 'full' } as const
      const body = build(createdAt, maxPackageBytes)
      if (!body || body.size > maxPackageBytes)
        return { status: 'too-large' } as const
      if (body.size > maxBytes - bytes) return { status: 'full' } as const
      const ref = Object.freeze(
        makeReference({
          artifactId: randomUUID(),
          byteLength: body.size,
          expiresAt: createdAt + retentionMs,
        }),
      )
      if (artifacts.has(ref.artifactId)) throw new Error('导出标识冲突')
      signal?.throwIfAborted()
      const binding = Object.freeze({ ref, scope, threadId })
      artifacts.set(ref.artifactId, { binding, body })
      bytes += body.size
      return { status: 'published', ref } as const
    },
    find(artifactId: string, principal: ExecutionPrincipal) {
      if (closed) return null
      sweep()
      const binding = artifacts.get(artifactId)?.binding
      if (
        !binding ||
        binding.scope.principal.profileId !== principal.profileId ||
        binding.scope.principal.subjectId !== principal.subjectId
      )
        return null
      return binding
    },
    /** 等待授权时只保留小型绑定，交付时核对原产物仍然存在。 */
    open(binding: ExportBinding<T>, signal: AbortSignal) {
      signal.throwIfAborted()
      if (closed) return null
      sweep()
      const stored = artifacts.get(binding.ref.artifactId)
      signal.throwIfAborted()
      return stored?.binding === binding ? stored.body : null
    },
    /** 仅原发布者持有的引用可以提前释放配额。 */
    discard(ref: T) {
      const saved = artifacts.get(ref.artifactId)
      if (saved?.binding.ref !== ref) return
      artifacts.delete(ref.artifactId)
      bytes -= ref.byteLength
    },
    stop() {
      closed = true
      artifacts.clear()
      bytes = 0
    },
  }
}
