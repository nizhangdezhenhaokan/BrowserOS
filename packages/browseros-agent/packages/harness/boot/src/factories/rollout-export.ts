import { setImmediate as yieldTurn } from 'node:timers/promises'
import {
  authorizeRolloutExport,
  type CallerAccessResolver,
} from '@browseros/harness-core/access/caller-access'
import type {
  HarnessPersistence,
  PersistenceReadView,
} from '@browseros/harness-core-api/ports/persistence'
import type {
  RolloutExportQuery,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import {
  type ArtifactExportStoreOptions,
  createArtifactExportStore,
} from '@browseros/harness-observability/artifacts/export-store'
import { createRolloutJsonl } from '@browseros/harness-observability/rollout/export-jsonl'
import { EventsReadResultSchema } from '@browseros/harness-protocol/app/event-stream'
import {
  isPublicChatEvent,
  ROLLOUT_MANIFEST_VERSION,
  type RolloutExportParams,
  RolloutExportParamsSchema,
  type RolloutManifest,
} from '@browseros/harness-protocol/app/rollout'
import type { ThreadSnapshot } from '@browseros/harness-protocol/app/thread'
import {
  ROLLOUT_ARTIFACT_MEDIA_TYPE,
  type RolloutArtifactRef,
} from '@browseros/harness-protocol/artifacts/reference'
import { HARNESS_EVENT_SCHEMA_VERSION } from '@browseros/harness-protocol/events/envelope'
import { artifactPublishFailure, bindArtifactDownload } from './artifact-export'
import {
  bindAuthorizedThreadRead,
  confirmThread,
  staleThread,
} from './authorized-thread-read'

export interface RolloutExportOptions extends ArtifactExportStoreOptions {
  readonly maxEvents?: number
}

const PAGE_SIZE = 16
type ConfigurationVersion = RolloutManifest['configurationVersions'][number]

/** 只从原接纳取版本；私有请求、凭据与运行配置都留在该读取视图内。 */
async function readVersion(
  view: PersistenceReadView,
  threadId: string,
  profileId: string,
  turn: {
    readonly clientRequestId: string
    readonly turnId: string
    readonly acceptedSeq: number
  },
): Promise<ConfigurationVersion> {
  const admission = await view.admissions.find(threadId, turn.clientRequestId)
  if (
    admission?.receipt.turnId !== turn.turnId ||
    admission.receipt.acceptedSeq !== turn.acceptedSeq ||
    admission.configuration.profileId !== profileId
  )
    throw new Error('公开事件缺少匹配的原接纳版本')
  return {
    turnId: turn.turnId,
    acceptedSeq: turn.acceptedSeq,
    configurationRevision: admission.configuration.revision,
    agentRevision: admission.configuration.agent.revision,
  }
}

async function readRollout(
  view: PersistenceReadView,
  snapshot: ThreadSnapshot,
  params: RolloutExportParams,
  maxEvents: number,
  maxBytes: number,
  signal?: AbortSignal,
  signed = false,
): Promise<
  RuntimeResult<{ readonly throughSeq: number; readonly body: Blob }>
> {
  const { threadId, profileId } = snapshot.thread
  const throughSeq = params.throughSeq ?? snapshot.throughSeq
  if (throughSeq > snapshot.throughSeq) return staleThread()
  if (throughSeq > maxEvents) return artifactPublishFailure('too-large')
  const writer = createRolloutJsonl(maxBytes)
  const configurationVersions: ConfigurationVersion[] = []
  let afterSeq = 0
  while (afterSeq < throughSeq) {
    signal?.throwIfAborted()
    const page = EventsReadResultSchema.parse(
      await view.events.read({
        threadId,
        afterSeq,
        throughSeq,
        limit: PAGE_SIZE,
      }),
    )
    if (
      page.threadId !== threadId ||
      page.profileId !== profileId ||
      page.afterSeq !== afterSeq ||
      page.throughSeq !== throughSeq ||
      page.events.length === 0
    )
      throw new Error('导出事件页与原快照不一致')
    for (const event of page.events) {
      signal?.throwIfAborted()
      if (event.seq !== afterSeq + 1) throw new Error('导出前缀缺少事件')
      if (signed && !isPublicChatEvent(event)) return staleThread()
      if (!writer.append(event)) return artifactPublishFailure('too-large')
      if (event.type === 'turn/created')
        configurationVersions.push(
          await readVersion(view, threadId, profileId, event.payload.turn),
        )
      afterSeq = event.seq
    }
    if (page.nextAfterSeq !== (afterSeq < throughSeq ? afterSeq : null))
      throw new Error('导出事件页结束位置无效')
    // 让传输断线与 Host 停止信号在页间生效。
    if (afterSeq < throughSeq) await yieldTurn()
  }
  signal?.throwIfAborted()
  const body = writer.finish({
    type: 'rollout-manifest',
    version: ROLLOUT_MANIFEST_VERSION,
    eventSchemaVersion: HARNESS_EVENT_SCHEMA_VERSION,
    projectorVersion: view.projectorVersion,
    threadId,
    profileId,
    throughSeq,
    content: 'public-events',
    attachments: 'references-only',
    configurationVersions,
  })
  return body
    ? { ok: true, value: { throughSeq, body } }
    : artifactPublishFailure('too-large')
}

/** 固定 SQLite 快照，离开读事务并复核授权后才发布产物。 */
export function bindRolloutExport(
  access: CallerAccessResolver,
  persistence: Pick<HarnessPersistence, 'read'>,
  { maxEvents = 1024, ...options }: RolloutExportOptions,
  now: () => number,
  signed = false,
) {
  if (!Number.isSafeInteger(maxEvents) || maxEvents < 1)
    throw new Error('会话日志事件上限必须为正安全整数')
  const store = createArtifactExportStore(
    { maxArtifactBytes: 512 * 1024, maxBytes: 2 * 1024 * 1024, ...options },
    now,
    (fields): RolloutArtifactRef => ({
      ...fields,
      kind: 'thread-rollout',
      mediaType: ROLLOUT_ARTIFACT_MEDIA_TYPE,
    }),
  )
  const scopedRead = bindAuthorizedThreadRead(
    access,
    persistence,
    authorizeRolloutExport,
  )
  const create: RolloutExportQuery = async (caller, input, options) => {
    const params = RolloutExportParamsSchema.parse(input)
    const signal = options?.signal
    const captured = await scopedRead(
      caller,
      params,
      options,
      (view, snapshot) =>
        readRollout(
          view,
          snapshot,
          params,
          maxEvents,
          store.maxPackageBytes,
          signal,
          signed,
        ),
    )
    if (!captured.ok) return captured
    const { scope, data } = captured.value
    const issued = store.publish(
      scope,
      params.threadId,
      () => data.body,
      signal,
    )
    return issued.status === 'published'
      ? {
          ok: true,
          value: { artifact: issued.ref, throughSeq: data.throughSeq },
        }
      : artifactPublishFailure(issued.status)
  }

  const download = bindArtifactDownload(
    access.hostEpoch,
    store,
    (caller, threadId, signal) =>
      scopedRead(caller, { threadId }, { signal }, confirmThread),
  )
  return { create, download, stop: store.stop, discard: store.discard }
}
