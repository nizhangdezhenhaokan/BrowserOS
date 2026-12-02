import {
  catalogDescription,
  contextDigest,
} from '@browseros/harness-context/data'
import type { TurnSkillBinding } from '@browseros/harness-core-api/configuration'
import type { ContextDataContribution } from '@browseros/harness-core-api/ports/context'
import type { SkillCatalog } from '../registry'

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
