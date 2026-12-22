import type {
  SkillDirectory,
  SkillReader,
} from '@browseros/harness-client-ui/services'
import type { SkillReadParams } from '@browseros/harness-protocol/app/skill'
import type { ModelDirectoryClient } from './harness-model-list'
import { checkedThreadRead } from './harness-thread-watch-connection'

function append(
  entries: Map<string, SkillDirectory['items'][number]>,
  items: SkillDirectory['items'],
) {
  for (const item of items) {
    if (entries.has(item.skillId) || entries.size >= 32)
      throw new Error('技能目录无效')
    entries.set(item.skillId, item)
  }
}

/** 所有页必须来自同一目录代。正文完全匹配原条目后才交付。 */
export function harnessSkillReader(
  client: ModelDirectoryClient,
  connected: AbortSignal,
): SkillReader {
  return {
    list(request) {
      return checkedThreadRead(connected, request, async (signal) => {
        const entries = new Map<string, SkillDirectory['items'][number]>()
        let revision: number | undefined
        for (;;) {
          const page = await client.request(
            'skill/list',
            revision === undefined
              ? {}
              : { catalogRevision: revision, offset: entries.size },
            { signal },
          )
          signal.throwIfAborted()
          revision ??= page.catalogRevision
          if (revision !== page.catalogRevision || page.offset !== entries.size)
            throw new Error('技能目录已换版')
          append(entries, page.items)
          if (page.nextOffset === null)
            return { catalogRevision: revision, items: [...entries.values()] }
          if (
            !page.items.length ||
            page.nextOffset !== entries.size ||
            entries.size >= 32
          )
            throw new Error('分页无效')
        }
      })
    },
    read(locator: SkillReadParams, request) {
      return checkedThreadRead(connected, request, async (signal) => {
        const { skillId, revision, digest, catalogRevision } = locator
        const result = await client.request(
          'skill/read',
          { skillId, revision, digest, catalogRevision },
          { signal },
        )
        if (
          result.catalogRevision !== catalogRevision ||
          result.revision !== revision ||
          result.skillId !== skillId ||
          result.digest !== digest
        )
          throw new Error('技能版本已变化')
        return result
      })
    },
  }
}
