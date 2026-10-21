import type { A2AExpertRoutes } from '@browseros/server'
import type {
  RegisterA2AExpert,
  UpdateA2AExpert,
} from '@browseros/shared/schemas/a2a-agent'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { hc } from 'hono/client'
import { useAgentServerUrl } from '@/modules/browseros/agent-server-url.hooks'

const KEY = 'a2a-experts'
async function readResult<T>(response: {
  ok: boolean
  json(): Promise<T>
}): Promise<T> {
  const body = await response.json()
  if (!response.ok) {
    const error = body as { error?: { message?: string } }
    throw new Error(error.error?.message ?? '无法完成专家智能体操作')
  }
  return body
}

export function useA2AExperts() {
  const { baseUrl, isLoading, error: urlError } = useAgentServerUrl()
  const cache = useQueryClient()
  function client() {
    if (!baseUrl) throw new Error('GensideAI 服务尚未就绪')
    return hc<A2AExpertRoutes>(`${baseUrl}/a2a/agents`)
  }
  const invalidate = () => cache.invalidateQueries({ queryKey: [KEY] })
  const query = useQuery({
    queryKey: [KEY, baseUrl],
    enabled: Boolean(baseUrl) && !isLoading,
    queryFn: async () => readResult(await client().index.$get()),
    refetchInterval: 15_000,
  })
  const create = useMutation({
    mutationFn: async (input: RegisterA2AExpert) =>
      readResult(await client().index.$post({ json: input })),
    onSuccess: invalidate,
  })
  const update = useMutation({
    mutationFn: async ({ id, patch }: { id: string; patch: UpdateA2AExpert }) =>
      readResult(await client()[':id'].$put({ param: { id }, json: patch })),
    onSuccess: invalidate,
  })
  const refresh = useMutation({
    mutationFn: async (id: string) =>
      readResult(await client()[':id'].refresh.$post({ param: { id } })),
    onSuccess: invalidate,
  })
  const remove = useMutation({
    mutationFn: async (id: string) =>
      readResult(await client()[':id'].$delete({ param: { id } })),
    onSuccess: invalidate,
  })
  return {
    agents: query.data?.agents ?? [],
    loading: isLoading || query.isLoading,
    error: query.error ?? urlError,
    ready: Boolean(baseUrl) && !isLoading,
    refetch: query.refetch,
    create,
    update,
    refresh,
    remove,
  }
}
