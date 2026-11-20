import type { ConversationRoutes } from '@browseros/server'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { UIMessage } from 'ai'
import { hc } from 'hono/client'
import { clearTemporaryCredentials } from '@/lib/browseros/temporary-credentials'
import { removeConversationExecutionHistory } from '@/lib/execution-history/storage'
import { resolveAgentServerUrlWithRetry } from '@/modules/browseros/agent-server-url.helpers'
import { useAgentServerUrl } from '@/modules/browseros/agent-server-url.hooks'

export const SERVER_CONVERSATIONS_QUERY_KEY = 'server-conversations'

export interface ServerConversationSummary {
  id: string
  title?: string
  lastMessagedAt: number
  lastUserMessage: string
}

export interface ServerConversation {
  id: string
  title?: string
  messages: UIMessage[]
  targetType: 'browseros' | 'claude' | 'codex' | 'custom'
  agentId?: string
}

async function conversationsClient() {
  const baseUrl = await resolveAgentServerUrlWithRetry()
  return hc<ConversationRoutes>(`${baseUrl}/conversations`)
}

export async function fetchServerConversations(
  search = '',
  signal?: AbortSignal,
): Promise<ServerConversationSummary[]> {
  const client = await conversationsClient()
  const response = await client.index.$get(
    { query: search.trim() ? { q: search.trim() } : {} },
    { init: { signal } },
  )
  if (!response.ok) {
    throw new Error(`Failed to load conversations (${response.status})`)
  }
  const { conversations } = await response.json()
  return conversations.map((conversation) => ({
    id: conversation.id,
    title: conversation.title,
    lastMessagedAt: conversation.lastMessagedAt,
    lastUserMessage: conversation.lastUserMessage ?? '',
  }))
}

export async function fetchServerConversation(
  conversationId: string,
  signal?: AbortSignal,
): Promise<ServerConversation | null> {
  signal?.throwIfAborted()
  const client = await conversationsClient()
  signal?.throwIfAborted()
  const response = await client[':conversationId'].$get(
    { param: { conversationId } },
    { init: { signal } },
  )
  if (response.status === 404) return null
  if (!response.ok) {
    throw new Error(`Failed to load conversation (${response.status})`)
  }
  const data = await response.json()
  if (!('conversation' in data)) {
    throw new Error('Failed to load conversation')
  }
  // hc applies a JSON transform to the response type, and UIMessage[]'s union is
  // too deep for the compiler to instantiate through it (TS2589). The runtime
  // shape is UIMessage[] exactly as the server stored it, so assert it here at
  // the JSON boundary.
  const messages = data.conversation.messages as UIMessage[]
  return {
    id: data.conversation.id,
    title: data.conversation.title,
    messages,
    targetType: data.conversation.targetType,
    agentId: data.conversation.agentId,
  }
}

/** Deletes only the server row (tolerating 404); leaves execution history. */
export async function deleteServerConversationRow(
  conversationId: string,
): Promise<void> {
  await clearTemporaryCredentials(conversationId)
  const client = await conversationsClient()
  const response = await client[':conversationId'].$delete({
    param: { conversationId },
  })
  if (!response.ok && response.status !== 404) {
    throw new Error(`Failed to delete conversation (${response.status})`)
  }
}

export async function deleteServerConversation(
  conversationId: string,
): Promise<void> {
  await deleteServerConversationRow(conversationId)
  await removeConversationExecutionHistory(conversationId)
}

export async function renameServerConversation(input: {
  conversationId: string
  title: string
}): Promise<void> {
  const client = await conversationsClient()
  const response = await client[':conversationId'].$patch({
    param: { conversationId: input.conversationId },
    json: { title: input.title },
  })
  if (!response.ok) throw new Error(`重命名失败（${response.status}）`)
}

export async function generateServerConversationTitle(
  conversationId: string,
): Promise<void> {
  const client = await conversationsClient()
  const response = await client[':conversationId'].title.$post({
    param: { conversationId },
  })
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null)
    const message =
      body &&
      typeof body === 'object' &&
      'error' in body &&
      typeof body.error === 'string'
        ? body.error
        : `生成标题失败（${response.status}），请重试。`
    throw new Error(message)
  }
}

export function useRenameServerConversation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: renameServerConversation,
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: [SERVER_CONVERSATIONS_QUERY_KEY],
      }),
  })
}

export function useServerConversations(
  enabled = true,
  refetchInterval?: number,
  search = '',
) {
  const { baseUrl, isLoading } = useAgentServerUrl()
  return useQuery({
    queryKey: [SERVER_CONVERSATIONS_QUERY_KEY, baseUrl, search.trim()],
    queryFn: ({ signal }) => fetchServerConversations(search, signal),
    // Even if discovery failed, let the query report/retry that failure instead
    // of leaving history in a permanently disabled "pending" state.
    enabled: !isLoading && enabled,
    refetchInterval,
  })
}

export function useDeleteServerConversation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: deleteServerConversation,
    onSuccess: () =>
      queryClient.invalidateQueries({
        queryKey: [SERVER_CONVERSATIONS_QUERY_KEY],
      }),
  })
}

export function useDeleteServerConversations() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (conversationIds: string[]) => {
      await Promise.all(conversationIds.map(deleteServerConversation))
    },
    onSettled: () =>
      queryClient.invalidateQueries({
        queryKey: [SERVER_CONVERSATIONS_QUERY_KEY],
      }),
  })
}
