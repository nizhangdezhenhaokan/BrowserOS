import {
  CancelTaskRequest,
  GetTaskRequest,
  SendMessageRequest,
  taskStateFromJSON,
} from '@browseros/a2a-wire/protojson'
import type {
  ExpertTaskAction,
  ExpertTaskRoute,
  RemoteTaskObservation,
  RemoteTaskState,
} from '@browseros/harness-core-api/ports/expert-task'
import { readCardBytes } from './agent-card'
import type { ExpertAccess } from './discovery'
import {
  type A2ANetworkPolicy,
  fetchPinnedA2A,
  httpUrl,
} from './network-policy'

export interface ExpertTaskClientOptions {
  readonly network: Pick<A2ANetworkPolicy, 'authorize'>
  readonly fetch: typeof fetch
  readonly isAllowed: (
    access: ExpertAccess,
    route: ExpertTaskRoute,
    action: ExpertTaskAction,
  ) => boolean
  readonly credential?: (
    access: ExpertAccess,
    route: ExpertTaskRoute,
    action: ExpertTaskAction,
    signal: AbortSignal,
  ) => Promise<{
    readonly key: string
    readonly isCurrent: () => boolean
  } | null>
}

type TaskIdentity = Extract<RemoteTaskObservation, { type: 'task' }>
type Request =
  | {
      readonly action: 'send'
      readonly messageId: string
      readonly text: string
    }
  | { readonly action: 'read' | 'cancel'; readonly task: TaskIdentity }

const states: readonly (RemoteTaskState | undefined)[] = [
  undefined,
  'submitted',
  'working',
  'completed',
  'failed',
  'canceled',
  'input-required',
  'rejected',
  'auth-required',
]
const methods = {
  send: 'SendMessage',
  read: 'GetTask',
  cancel: 'CancelTask',
} as const

function object(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('远端任务响应格式无效')
  return input as Record<string, unknown>
}

function identifier(input: unknown) {
  if (
    typeof input !== 'string' ||
    !input.trim() ||
    input.length > 256 ||
    /\p{Cc}/u.test(input)
  )
    throw new Error('远端任务响应标识无效')
  return input
}

function publicText(input: unknown, secrets: readonly string[]) {
  const { parts, messageId, taskId, contextId } = object(input)
  if (!Array.isArray(parts)) throw new Error('远端任务消息格式无效')
  let text = parts
    .slice(0, 32)
    .flatMap((part) => {
      const item = object(part)
      return typeof item.text === 'string' ? [item.text] : []
    })
    .join('\n')
  const ids = [messageId, taskId, contextId].filter(
    (id): id is string => typeof id === 'string' && id.length <= 256,
  )
  for (const secret of [...secrets, ...ids])
    if (secret) text = text.replaceAll(secret, '[已隐藏]')
  return Array.from(text).slice(0, 1024).join('')
}

function responseData(
  body: unknown,
  id: string,
  request: Request,
  secrets: readonly string[],
) {
  const envelope = object(body)
  if (
    envelope.jsonrpc !== '2.0' ||
    envelope.id !== id ||
    !Object.hasOwn(envelope, 'result') ||
    Object.hasOwn(envelope, 'error')
  )
    throw new Error('远端任务 JSON-RPC 回执无效')

  const result = object(envelope.result)
  const task = request.action === 'send' ? result.task : result
  if (request.action === 'send') {
    if (Object.hasOwn(result, 'task') === Object.hasOwn(result, 'message'))
      throw new Error('远端任务提交回执无效')
    if (!Object.hasOwn(result, 'task')) {
      const message = object(result.message)
      if (message.role !== 'ROLE_AGENT' && message.role !== 2)
        throw new Error('远端任务消息角色无效')
      const messageId = identifier(message.messageId)
      const text = publicText(message, [...secrets, messageId])
      if (!text.trim()) throw new Error('远端任务消息缺少文本')
      return { observation: { type: 'message', messageId } as const, text }
    }
  }

  const data = object(task)
  const remoteTaskId = identifier(data.id)
  const contextId = identifier(data.contextId)
  if (
    request.action !== 'send' &&
    (remoteTaskId !== request.task.remoteTaskId ||
      contextId !== request.task.contextId)
  )
    throw new Error('远端任务回执身份不匹配')
  const status = object(data.status)
  const rawState = status.state
  const state =
    (typeof rawState === 'string' || typeof rawState === 'number') &&
    states[taskStateFromJSON(rawState)]
  if (!state) throw new Error('远端任务状态无效')
  const text =
    status.message === undefined
      ? ''
      : publicText(status.message, [...secrets, remoteTaskId, contextId])
  return {
    observation: { type: 'task', remoteTaskId, contextId, state } as const,
    text,
  }
}

function parameters(request: Request, route: ExpertTaskRoute) {
  const tenant = route.tenant ? { tenant: route.tenant } : {}
  if (request.action === 'send')
    return SendMessageRequest.toJSON(
      SendMessageRequest.fromJSON({
        ...tenant,
        message: {
          messageId: request.messageId,
          role: 'ROLE_USER',
          parts: [{ text: request.text }],
        },
        configuration: { returnImmediately: true },
      }),
    )
  const data = { ...tenant, id: request.task.remoteTaskId }
  return request.action === 'read'
    ? GetTaskRequest.toJSON(GetTaskRequest.fromJSON(data))
    : CancelTaskRequest.toJSON(CancelTaskRequest.fromJSON(data))
}

/** 仅执行一笔已批准的固定方法请求。派发许可在同步 fetch 边界生效。 */
export async function exchangeExpertTask(
  options: ExpertTaskClientOptions,
  {
    access,
    route,
    request,
    signal,
    revalidate,
    isCurrent,
    onDispatched,
  }: {
    readonly access: ExpertAccess
    readonly route: ExpertTaskRoute
    readonly request: Request
    readonly signal: AbortSignal
    readonly revalidate: () => Promise<boolean>
    readonly isCurrent: () => boolean
    readonly onDispatched: () => void
  },
) {
  const allowed = () => {
    signal.throwIfAborted()
    if (
      options.isAllowed(access, route, request.action) !== true ||
      !isCurrent()
    )
      throw new Error('远端任务路由授权已失效')
  }
  allowed()
  const url = httpUrl(route.endpoint)
  const destination = await options.network.authorize(url, signal)
  allowed()
  const material =
    route.authentication === 'bearer'
      ? await options.credential?.(access, route, request.action, signal)
      : undefined
  if (route.authentication === 'bearer' && !material?.isCurrent())
    throw new Error('远端任务凭据不可用')
  const headers = new Headers({
    accept: 'application/json',
    'content-type': 'application/json',
    'A2A-Version': '1.0',
  })
  if (material) headers.set('authorization', `Bearer ${material.key}`)
  const id = crypto.randomUUID()
  const body = JSON.stringify({
    jsonrpc: '2.0',
    id,
    method: methods[request.action],
    params: parameters(request, route),
  })
  if (!(await revalidate())) throw new Error('远端任务派发授权已失效')
  allowed()
  if (material?.isCurrent() === false) throw new Error('远端任务凭据已撤回')
  const response = await fetchPinnedA2A(
    options.fetch,
    url,
    destination,
    { method: 'POST', headers, body, credentials: 'omit' },
    signal,
    onDispatched,
  )
  if (
    !response.ok ||
    response.headers
      .get('content-type')
      ?.split(';', 1)[0]
      ?.trim()
      .toLowerCase() !== 'application/json'
  ) {
    await response.body?.cancel()
    throw new Error('远端任务 HTTP 回执不可用')
  }
  const bytes = await readCardBytes(response, 128 * 1024, signal)
  const data: unknown = JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(bytes),
  )
  return {
    ...responseData(data, id, request, [
      route.endpoint,
      route.tenant ?? '',
      material?.key ?? '',
      id,
      ...(request.action === 'send' ? [request.messageId] : []),
    ]),
    canDeliver: () =>
      isCurrent() &&
      options.isAllowed(access, route, request.action) === true &&
      material?.isCurrent() !== false,
  }
}
