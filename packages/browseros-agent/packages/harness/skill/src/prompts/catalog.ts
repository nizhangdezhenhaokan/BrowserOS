import { contextDigest } from '@browseros/harness-context/data'
import type { TurnSkillBinding } from '@browseros/harness-core-api/configuration'
import type { ContextDataContribution } from '@browseros/harness-core-api/ports/context'
import type { SkillCatalog } from '../registry'

/** 提取 DeepSeek 展示摘要限长。正文、路径和执行许可均留在各自边界。 */
function catalogDescription(value: string, maxLength: number): string {
  const normalized = value.replaceAll(/\s+/g, ' ').trim()
  return normalized.length <= maxLength
    ? normalized
    : `${normalized.slice(0, maxLength - 3)}...`
}

export function renderSkillCatalog(
  entries: ReturnType<SkillCatalog['describe']>,
  revision: TurnSkillBinding['catalogRevision'],
): ContextDataContribution {
  const content = [
    {
      type: 'text',
      text: JSON.stringify({
        tool: 'load_skill',
        skills: entries.map(({ skillId, name, description }) => ({
          id: skillId,
          name: catalogDescription(name, 80),
          description: catalogDescription(description, 160),
        })),
      }),
    },
  ] as const
  return {
    source: {
      type: 'runtime-fact',
      contributorId: 'skill-catalog',
      revision: String(revision),
      digest: contextDigest(content),
    },
    content,
  }
}
