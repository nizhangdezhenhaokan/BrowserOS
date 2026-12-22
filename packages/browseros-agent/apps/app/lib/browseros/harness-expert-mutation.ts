import { JsonRpcResponseError } from '@browseros/harness-client/client'
import type {
  ExpertMutationStatus,
  PendingExpertMutation,
} from '@browseros/harness-client-ui/agent-list'
import {
  type AgentExpertRegistration,
  type AgentExpertRegistrations,
  type AgentExpertUnregistrationParams,
  type AgentExpertUnregistrationReceipt,
  matchesExpertRegistrationReceipt,
  sameExpertRegistrationRequest,
} from '@browseros/harness-protocol/app/agent'
import type { InitializeResult } from '@browseros/harness-protocol/app/initialize'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { HarnessErrorDataSchema } from '@browseros/harness-protocol/rpc/schema'
import { invalidateAgentDiscovery } from './harness-agent-refresh'
import type { createBrowserOSHarnessClient } from './harness-connection'
import { createExpertRequestStore } from './harness-expert-request'
import { captureHarnessReceiptBinding } from './harness-session-receipt'
import { unsupportedHarnessCapability } from './harness-subscription'

export type ExpertClient = ReturnType<typeof createBrowserOSHarnessClient>
type Client = ExpertClient
export class RegistrationSnapshotChanged extends Error {}

function errorCode(error: unknown) {
  return error instanceof JsonRpcResponseError
    ? HarnessErrorDataSchema.safeParse(error.data).data?.code
    : undefined
}

function ownerOf(connection: InitializeResult) {
  const { profileId, subjectId } = captureHarnessReceiptBinding(connection)
  return JSON.stringify([profileId, subjectId])
}

export async function optionalExpertRead<T>(
  signal: AbortSignal,
  read: () => Promise<T>,
) {
  signal.throwIfAborted()
  try {
    return await read()
  } catch (error) {
    if (
      unsupportedHarnessCapability(error) ||
      errorCode(error) === HARNESS_ERROR_CODES.PERMISSION_DENIED
    )
      return
    throw error
  }
}

// 只有明确拒绝可以直接结束。超时、断线及提交结果不明均保留原键。
function rejection(error: unknown): ExpertMutationStatus<never> | undefined {
  const code = errorCode(error)
  if (
    unsupportedHarnessCapability(error) ||
    code === HARNESS_ERROR_CODES.PERMISSION_DENIED
  )
    return { state: 'unsupported' }
  if (
    code === HARNESS_ERROR_CODES.STALE_RESOURCE ||
    code === HARNESS_ERROR_CODES.REQUEST_ID_CONFLICT
  )
    return { state: 'stale' }
  if (code === HARNESS_ERROR_CODES.HOST_UNAVAILABLE) return { state: 'failed' }
  return undefined
}

/** 从原注册移除流程提取。换版与移除共用一次发送、原键核对及精确释放，各持独立会话键。 */
export function createExpertMutation<
  Params extends AgentExpertUnregistrationParams,
  Receipt extends AgentExpertUnregistrationReceipt,
  Success extends { state: 'removed' | 'changed' },
>({
  action,
  schema,
  target,
  operation,
  send,
  read,
  confirmed,
}: {
  action: 'unregistration' | 'config-change'
  schema: { parse(value: unknown): Params }
  target?: { scope: string; afterDiscoveryId: string } | undefined
  operation?:
    | {
        kind: 'change' | 'remove'
        registration: AgentExpertRegistration
        expectedRevision: number
      }
    | { kind: 'check' | 'release'; original: PendingExpertMutation<Params> }
    | undefined
  send: (
    client: Client,
    params: Params,
    signal: AbortSignal,
  ) => Promise<Receipt>
  read: (
    client: Client,
    params: Params,
    signal: AbortSignal,
  ) => Promise<{ receipt: Receipt | null }>
  confirmed: (
    request: Params,
    proof: Receipt,
    registrations: AgentExpertRegistrations,
  ) => Success
}) {
  const { saved, reserve, release } = createExpertRequestStore<Params>(
    action,
    schema,
    sameExpertRegistrationRequest,
  )
  async function lookup(client: Client, request: Params, signal: AbortSignal) {
    try {
      return (await read(client, request, signal)).receipt
    } catch (error) {
      signal.throwIfAborted()
      const code = errorCode(error)
      // 换版还需验证原、目标两份可信摘要。版本冲突不等价于不存在原回执。
      if (
        action === 'unregistration' &&
        (code === HARNESS_ERROR_CODES.REQUEST_ID_CONFLICT ||
          code === HARNESS_ERROR_CODES.STALE_RESOURCE)
      )
        return null
      return undefined
    }
  }
  let original =
    operation && 'original' in operation ? operation.original : undefined
  let attempted = false
  let receipt: Receipt | undefined
  let result: ExpertMutationStatus<Params> | Success | undefined
  let notified = false

  function invalidate(request: Params) {
    if (notified) return
    notified = true
    invalidateAgentDiscovery(request.afterDiscoveryId)
  }

  async function submit(
    client: Client,
    connection: InitializeResult,
    signal: AbortSignal,
  ) {
    if (!target || !operation || !('registration' in operation) || attempted)
      return
    attempted = true
    if (
      !connection.capabilities.transport.subscriptions ||
      target.scope !== JSON.stringify(captureHarnessReceiptBinding(connection))
    )
      return
    const request = schema.parse({
      ...operation.registration,
      expectedRevision: operation.expectedRevision,
      afterDiscoveryId: target.afterDiscoveryId,
      requestId: crypto.randomUUID(),
    })
    const pending = { owner: ownerOf(connection), request }
    try {
      const existing = await reserve(pending, signal)
      if (existing) {
        original = existing
        return
      }
    } catch {
      signal.throwIfAborted()
      result = { state: 'storage-unavailable' }
      return
    }
    if (signal.aborted) {
      await release(pending)
      signal.throwIfAborted()
    }
    original = pending
    try {
      const response = await send(client, request, signal)
      if (matchesExpertRegistrationReceipt(request, response))
        receipt = response
    } catch (error) {
      result = rejection(error)
      if (result) await release(pending)
    } finally {
      // 即使发送页已卸载，其他视图也要重读 Host。消息里没有请求或专家内容。
      invalidate(request)
    }
  }

  async function reconcile(
    client: Client,
    connection: InitializeResult,
    registrations: AgentExpertRegistrations,
    signal: AbortSignal,
  ): Promise<ExpertMutationStatus<Params> | Success | undefined> {
    const owner = ownerOf(connection)
    if (original && original.owner !== owner) return
    if (result) return result
    // 会话记录损坏不能触发写入或覆盖原键，也不能让目录和启停操作一起失效。
    try {
      original ??= await saved(owner)
    } catch {
      return { state: 'storage-unavailable' }
    }
    if (!original) return
    signal.throwIfAborted()
    const { request } = original
    const proof = receipt ?? (await lookup(client, request, signal))
    signal.throwIfAborted()
    if (proof && matchesExpertRegistrationReceipt(request, proof)) {
      const success = confirmed(request, proof, registrations)
      await release(original)
      invalidate(request)
      result = success
      return result
    }
    if (
      proof === null &&
      operation?.kind === 'release' &&
      (await release(original))
    ) {
      result = { state: 'released' }
      return result
    }
    return { state: 'pending', original, missing: proof === null }
  }

  return {
    submit,
    reconcile,
    resumes: (connection: InitializeResult) =>
      original?.owner === ownerOf(connection),
  }
}
