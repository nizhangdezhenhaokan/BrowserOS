import { useQuery } from '@tanstack/react-query'
import { resolveAgentServerUrlWithRetry } from '@/modules/browseros/agent-server-url.helpers'
import { useAgentServerUrl } from '@/modules/browseros/agent-server-url.hooks'
import {
  requestSkills,
  SKILLS_QUERY_KEY,
  type SkillCatalog,
} from '@/modules/skills/skills.api'

export function useScheduledTaskSkills(active: boolean) {
  const { baseUrl, isLoading: isResolvingServer } = useAgentServerUrl()
  const catalog = useQuery({
    queryKey: [SKILLS_QUERY_KEY, baseUrl],
    enabled: active && !isResolvingServer,
    queryFn: async ({ signal }) =>
      requestSkills<SkillCatalog>(
        baseUrl ?? (await resolveAgentServerUrlWithRetry()),
        '',
        'GET',
        undefined,
        signal,
      ),
    retry: false,
  })
  return { catalog, isResolvingServer }
}
