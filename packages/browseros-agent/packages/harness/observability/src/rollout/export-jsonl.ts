import type { PersistenceReadView } from '@browseros/harness-core-api/ports/persistence'
import {
  type RolloutManifest,
  RolloutManifestSchema,
} from '@browseros/harness-protocol/app/rollout'
import { ROLLOUT_ARTIFACT_MEDIA_TYPE } from '@browseros/harness-protocol/artifacts/reference'

type Event = Awaited<
  ReturnType<PersistenceReadView['events']['read']>
>['events'][number]

/** 提取 DeepSeek Harness eventLines 的非打包分支，逐行计算实际 UTF-8 字节。 */
export function createRolloutJsonl(maxBytes: number) {
  const lines: string[] = []
  let bytes = 0

  return {
    append(event: Event) {
      const line = `${JSON.stringify(event)}\n`
      const length = Buffer.byteLength(line, 'utf8')
      if (length > maxBytes - bytes) return false
      lines.push(line)
      bytes += length
      return true
    },
    finish(input: RolloutManifest) {
      const manifest = RolloutManifestSchema.parse(input)
      if (lines.length !== manifest.throughSeq)
        throw new Error('导出正文与固定事件前缀不一致')
      const first = `${JSON.stringify(manifest)}\n`
      if (Buffer.byteLength(first, 'utf8') > maxBytes - bytes) return null
      return new Blob([first, ...lines], { type: ROLLOUT_ARTIFACT_MEDIA_TYPE })
    },
  }
}
