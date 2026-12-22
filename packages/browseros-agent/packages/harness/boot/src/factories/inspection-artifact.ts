import { createHash } from 'node:crypto'
import {
  authorizeInspection,
  type CallerAccessResolver,
} from '@browseros/harness-core/access/caller-access'
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type { RuntimeReadOptions } from '@browseros/harness-core-api/runtime-facade'
import {
  ARTIFACT_CHUNK_BYTES,
  type InspectionMap,
  MAX_MANAGED_BYTES,
} from '@browseros/harness-protocol/app/inspection'
import type { ArtifactRef } from '@browseros/harness-protocol/artifacts/reference'
import type { ArtifactDownload } from './artifact-export'
import { sameThreadGrant, staleThread } from './authorized-thread-read'
import { success } from './background-control'
import {
  denied,
  type Evidence,
  type InspectionPolicy,
} from './inspection-target'

type Binding = {
  ref: ArtifactRef
  evidence: Evidence
  offset: number
  busy: boolean
  cancelled: boolean
  open: ArtifactDownload
  discard: () => void
  digest: ReturnType<typeof createHash>
  valid: () => boolean
}

/** 每条签名连接独占自己的发布引用和单向偏移。仅保留小型绑定，不复制或永久借出 Blob。 */
export function inspectionArtifacts(
  access: CallerAccessResolver,
  policy: InspectionPolicy,
  lifetime: AbortSignal,
  now: () => number,
) {
  const pending = new Map<string, Binding>()
  function release(binding: Binding) {
    if (pending.get(binding.ref.artifactId) !== binding) return
    pending.delete(binding.ref.artifactId)
    binding.discard()
  }
  lifetime.addEventListener(
    'abort',
    () => {
      for (const binding of pending.values()) release(binding)
    },
    { once: true },
  )
  function keep(
    ref: ArtifactRef,
    evidence: Evidence,
    open: ArtifactDownload,
    discard: () => void,
    valid: () => boolean,
  ) {
    for (const saved of pending.values()) if (!saved.valid()) release(saved)
    if (
      ref.byteLength > MAX_MANAGED_BYTES ||
      lifetime.aborted ||
      !valid() ||
      pending.has(ref.artifactId)
    ) {
      discard()
      return false
    }
    const active = () => !lifetime.aborted && now() < ref.expiresAt && valid()
    pending.set(ref.artifactId, {
      ref,
      evidence,
      offset: 0,
      busy: false,
      cancelled: false,
      open,
      discard,
      digest: createHash('sha256'),
      valid: active,
    })
    return true
  }
  async function read(
    caller: CallerContext,
    params: InspectionMap['artifact/read']['params'],
    options: RuntimeReadOptions,
  ) {
    const { threadId, artifactId, offset } = params
    const binding = pending.get(artifactId)
    if (
      caller.type !== 'connection' ||
      !binding ||
      binding.busy ||
      binding.evidence.target.threadId !== threadId ||
      offset !== binding.offset
    )
      return staleThread()
    const signal = options.signal ?? lifetime
    const valid = () =>
      !signal.aborted &&
      !binding.cancelled &&
      policy.allows('artifact/read') &&
      binding.valid()
    binding.busy = true
    try {
      if (!valid()) return denied()
      const authorize = () =>
        authorizeInspection(
          access,
          caller,
          { method: 'artifact/read', params },
          options,
        )
      const grant = await authorize()
      if (!grant.ok || !valid()) return denied()
      const { ref } = binding
      const result = await binding.open(
        grant.value.principal,
        artifactId,
        signal,
        caller,
      )
      if (
        !result ||
        result.kind !== ref.kind ||
        result.body.size !== ref.byteLength ||
        // Bun 为 UTF-8 文本 Blob 追加标准字符集，其他参数或媒体类型均拒绝。
        (result.body.type !== ref.mediaType &&
          result.body.type !== `${ref.mediaType};charset=utf-8`)
      )
        return staleThread()
      const block = Buffer.from(
        await result.body
          .slice(offset, offset + ARTIFACT_CHUNK_BYTES)
          .arrayBuffer(),
      )
      const current = await authorize()
      if (
        !current.ok ||
        !sameThreadGrant(grant.value, current.value) ||
        !valid() ||
        pending.get(artifactId) !== binding
      )
        return denied()
      binding.digest.update(block)
      binding.offset += block.length
      const complete = binding.offset === ref.byteLength
      const data = {
        ...params,
        byteLength: ref.byteLength,
        data: block.toString('base64'),
        sha256: complete ? binding.digest.digest('hex') : null,
      }
      if (complete) release(binding)
      return success({ data, canDeliver: valid })
    } finally {
      binding.busy = false
      // 中止、撤权或一次读取失败后不得继续消费原引用。
      if (binding.offset === offset || !valid()) release(binding)
    }
  }
  // 放弃下载时只收回同连接的内存引用。晚到释放不影响同一 Thread 的其他导出。
  async function abandon(
    caller: CallerContext,
    params: InspectionMap['artifact/release']['params'],
    options: RuntimeReadOptions,
  ) {
    const binding = pending.get(params.artifactId)
    if (
      caller.type !== 'connection' ||
      !binding ||
      binding.evidence.target.threadId !== params.threadId
    )
      return staleThread()
    const valid = () =>
      !options.signal?.aborted &&
      !lifetime.aborted &&
      policy.allows('artifact/read')
    if (!valid()) return denied()
    const grant = await authorizeInspection(
      access,
      caller,
      { method: 'artifact/release', params },
      options,
    )
    if (!grant.ok || !valid()) return denied()
    if (pending.get(params.artifactId) !== binding) return staleThread()
    binding.cancelled = true
    release(binding)
    return success({
      data: { ...params, released: true as const },
      canDeliver: valid,
    })
  }
  return { keep, read, abandon }
}
