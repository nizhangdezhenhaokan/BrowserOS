import { isDeepStrictEqual } from 'node:util'
import {
  authorizeChatTurn,
  type CallerAccessResolver,
  type ChatTurnOperation,
} from '@browseros/harness-core/access/caller-access'
import type { HarnessCore } from '@browseros/harness-core/create-harness-core'
import { findRootChatTurnAdmission } from '@browseros/harness-core/runtime/turn-admission'
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type { HarnessPersistence } from '@browseros/harness-core-api/ports/persistence'
import type {
  RuntimeReadOptions,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import {
  CHAT_TURN_AGENT,
  type ChatTurnAdmissionParams,
  type ChatTurnAdmissionResult,
  isChatThread,
} from '@browseros/harness-protocol/app/chat-turn'
import type {
  HarnessRequestParams,
  HarnessRequestResult,
} from '@browseros/harness-protocol/app/methods'
import { bindAuthorizedThreadRead, staleThread } from './authorized-thread-read'
import type { bindChatDirectory } from './preset-directory'

type Operation<M extends ChatTurnOperation['method']> = (
  caller: CallerContext,
  params: HarnessRequestParams<M>,
  options: RuntimeReadOptions,
) => Promise<RuntimeResult<HarnessRequestResult<M>>>
export interface ChatTurnControls {
  canDeliverModels: (
    caller: CallerContext,
    data: HarnessRequestResult<'model/list'>,
  ) => boolean
  presets: (
    caller: CallerContext,
    params: HarnessRequestParams<'preset/list'>,
    options: RuntimeReadOptions,
  ) => Promise<
    RuntimeResult<{
      data: HarnessRequestResult<'preset/list'>
      canDeliver: () => boolean
    }>
  >
  createThread: Operation<'chat/turn/thread/create'>
  start: Operation<'chat/turn/start'>
  admission: Operation<'chat/turn/admission'>
}

/** 只接收已兑换票据的连接。专用入口不把内部 thread/create、turn/start 授予连接。 */
export function bindChatTurnControls(
  access: CallerAccessResolver,
  persistence: HarnessPersistence,
  runtime: HarnessCore,
  directory: ReturnType<typeof bindChatDirectory> | undefined,
): ChatTurnControls | null {
  if (!directory) return null
  async function authorize(
    caller: CallerContext,
    operation: ChatTurnOperation,
    options?: RuntimeReadOptions,
  ) {
    if (caller.type !== 'connection') return staleThread()
    return authorizeChatTurn(access, caller, operation, options)
  }
  const read = bindAuthorizedThreadRead<ChatTurnAdmissionParams>(
    access,
    persistence,
    (_, caller, params, options) =>
      authorize(caller, { method: 'chat/turn/admission', params }, options),
  )
  return {
    canDeliverModels(caller, data) {
      return (
        caller.type === 'connection' &&
        isDeepStrictEqual(directory.list(caller.session).models, data)
      )
    },
    async presets(caller, params, options) {
      const grant = await authorize(
        caller,
        { method: 'preset/list', params },
        options,
      )
      if (!grant.ok) return grant
      const current = () => directory.list(grant.value.principal).directory
      const data = current()
      return {
        ok: true,
        value: {
          data,
          canDeliver: () =>
            !options.signal?.aborted && isDeepStrictEqual(current(), data),
        },
      }
    },
    async createThread(caller, params, options) {
      const grant = await authorize(
        caller,
        { method: 'chat/turn/thread/create', params },
        options,
      )
      if (!grant.ok) return grant
      const { principal, hostEpoch } = grant.value
      return runtime.facade.createThread(
        { type: 'internal', principal, hostEpoch },
        { agentDefinitionId: CHAT_TURN_AGENT },
      )
    },
    async start(caller, params, options) {
      const grant = await authorize(
        caller,
        { method: 'chat/turn/start', params },
        options,
      )
      if (!grant.ok) return grant
      return runtime.owner.startChatTurn(
        grant.value.principal,
        params,
        (configuration) =>
          directory.isCurrent(
            grant.value.principal,
            configuration,
            !!params.selection,
          ),
      )
    },
    async admission(caller, params, options) {
      const result = await read<ChatTurnAdmissionResult>(
        caller,
        params,
        options,
        async (view, snapshot, scope) => {
          if (
            !isChatThread(snapshot.thread) ||
            snapshot.throughSeq < params.expectedThroughSeq
          )
            return staleThread()
          const found = await findRootChatTurnAdmission(view, scope, params)
          if (!found.ok) return found
          if (
            found.value.receipt &&
            found.value.receipt.acceptedSeq >= snapshot.throughSeq
          )
            return staleThread()
          return found
        },
      )
      return result.ok ? { ok: true, value: result.value.data } : result
    },
  }
}
