import { DiagnosticsExportPackageSchema } from '@browseros/harness-protocol/app/diagnostics'
import {
  type InspectionTarget,
  inspectionResults,
  MAX_MANAGED_BYTES,
} from '@browseros/harness-protocol/app/inspection'
import {
  isPublicChatEvent,
  RolloutManifestSchema,
} from '@browseros/harness-protocol/app/rollout'
import {
  type ArtifactRef,
  ArtifactRefSchema,
} from '@browseros/harness-protocol/artifacts/reference'
import { HarnessLifecycleEventSchema } from '@browseros/harness-protocol/events/lifecycle'
import type { TaskClient } from './harness-task-actions'

// DeepSeek Harness packages/session-query/session-log-export/src/client/controller.ts
export function downloadUrl(url: string, filename: string): void {
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
}

function invalid(): never {
  throw Error('产物完整性或范围核验失败')
}

function verifyLog(
  text: string,
  profileId: string,
  { threadId, throughSeq, execution }: InspectionTarget,
) {
  if (!throughSeq || execution || !text.endsWith('\n')) invalid()
  const [header, ...lines] = text.slice(0, -1).split('\n')
  if (!header || lines.length !== throughSeq) invalid()
  const manifest = RolloutManifestSchema.parse(JSON.parse(header))
  if (
    manifest.projectorVersion !== 1 ||
    manifest.profileId !== profileId ||
    manifest.threadId !== threadId ||
    manifest.throughSeq !== throughSeq
  )
    invalid()
  let versions = 0
  for (const [index, line] of lines.entries()) {
    const event = HarnessLifecycleEventSchema.parse(JSON.parse(line))
    if (
      event.profileId !== profileId ||
      event.threadId !== threadId ||
      event.seq !== index + 1 ||
      event.schemaVersion !== manifest.eventSchemaVersion ||
      !isPublicChatEvent(event) ||
      (index === 0) !== (event.type === 'thread/created')
    )
      invalid()
    if (event.type === 'turn/created') {
      const version = manifest.configurationVersions[versions++]
      if (
        !version ||
        version.turnId !== event.turnId ||
        version.acceptedSeq !== event.seq
      )
        invalid()
    }
  }
  if (!versions || versions !== manifest.configurationVersions.length) invalid()
}

function verifyContent(
  bytes: Uint8Array,
  ref: ArtifactRef,
  profileId: string,
  target: InspectionTarget,
) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  if (ref.kind === 'thread-rollout') {
    verifyLog(text, profileId, target)
    return 'gensideai-rollout.jsonl'
  }
  const { diagnostics, manifest } = DiagnosticsExportPackageSchema.parse(
    JSON.parse(text),
  )
  if (
    diagnostics.threadId !== target.threadId ||
    manifest.createdAt >= ref.expiresAt ||
    (target.execution &&
      diagnostics.entries.some((e) => e.turnId !== target.execution?.turnId))
  )
    invalid()
  return 'gensideai-diagnostics.json'
}

/** 单次连接、一次一片。校验完整正文后才向浏览器交付，不获取 HTTP 地址或授予文件系统权限。 */
export async function readArtifact(
  client: TaskClient,
  profileId: string,
  target: InspectionTarget,
  raw: ArtifactRef,
  signal: AbortSignal,
  progress: (received: number) => void,
) {
  const ref = ArtifactRefSchema.parse(raw)
  const { artifactId, byteLength, expiresAt } = ref
  if (
    byteLength > MAX_MANAGED_BYTES ||
    (ref.kind === 'thread-diagnostics' && byteLength > 64 * 1024)
  )
    invalid()
  const live = () => {
    signal.throwIfAborted()
    if (Date.now() >= expiresAt) invalid()
  }
  live()
  const bytes = new Uint8Array(byteLength)
  let offset = 0
  let hash: string | null = null
  while (offset < byteLength) {
    live()
    const part = inspectionResults['artifact/read'].parse(
      await client.request(
        'artifact/read',
        { artifactId, threadId: target.threadId, offset },
        { signal },
      ),
    )
    live()
    if (
      part.byteLength !== byteLength ||
      part.threadId !== target.threadId ||
      part.artifactId !== artifactId ||
      part.offset !== offset
    )
      invalid()
    const data = atob(part.data)
    for (let i = 0; i < data.length; i++) bytes[offset + i] = data.charCodeAt(i)
    offset += data.length
    hash = part.sha256
    progress(offset)
  }
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  if (
    Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join(
      '',
    ) !== hash
  )
    invalid()
  const name = verifyContent(bytes, ref, profileId, target)
  live()
  const url = URL.createObjectURL(new Blob([bytes], { type: ref.mediaType }))
  try {
    live()
    downloadUrl(url, name)
  } finally {
    URL.revokeObjectURL(url)
  }
}
