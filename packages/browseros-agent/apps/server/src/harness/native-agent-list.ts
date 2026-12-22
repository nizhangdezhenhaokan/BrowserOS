import type { HarnessAppPeer } from '@browseros/harness-app-server/server'
import type { CoreBootstrapOptions } from '@browseros/harness-boot/core-bootstrap'
import { authorizeAgentList } from '@browseros/harness-core/access/caller-access'
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type {
  RuntimeReadOptions,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import type { ExpertAccess } from '@browseros/harness-experts/registry/catalog'
import { orchestratorDefinition } from '@browseros/harness-preset/agents/orchestrator'
import {
  type AgentListChanged,
  type AgentListParams,
  AgentListResultSchema,
  type AgentListWatchResult,
} from '@browseros/harness-protocol/app/agent'
import {
  type NativeProfileBinding,
  sameNativeProfileBinding,
} from '@browseros/harness-protocol/native/profile-binding'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { NATIVE_WORKSPACE_AGENT } from './native-workspace-task'

export type DirectoryHost = Pick<
  CoreBootstrapOptions,
  'hostEpoch' | 'core' | 'experts'
>
export type ObserveNativeExperts = (
  access: ExpertAccess,
  changed: (hint: AgentListChanged) => void,
) => { data: AgentListWatchResult; unsubscribe?: () => void } | null

export type GuardedExpertRead<T> = Promise<
  RuntimeResult<{ data: T; canDeliver: () => boolean }>
>

export async function guardExpertRead<T>(
  result: GuardedExpertRead<T>,
  signal?: AbortSignal,
) {
  const value = await result
  if (!value.ok) return value
  const { data, canDeliver } = value.value
  return {
    ok: true as const,
    value: { data, canDeliver: () => !signal?.aborted && canDeliver() },
  }
}

const denied = {
  ok: false,
  error: {
    message: 'Agent 目录读取未获授权',
    data: { code: HARNESS_ERROR_CODES.PERMISSION_DENIED, retryable: false },
  },
} as const

export function bindDirectoryAccess(
  { hostEpoch, core, experts }: DirectoryHost,
  principal: NativeProfileBinding,
) {
  if (experts && experts.hostEpoch !== hostEpoch)
    throw new Error('专家目录与当前 Host 不匹配')
  return (
    caller: CallerContext,
    params: AgentListParams,
    options: RuntimeReadOptions,
  ) => {
    if (
      caller.type !== 'connection' ||
      caller.hostEpoch !== hostEpoch ||
      !sameNativeProfileBinding(principal, caller.session)
    )
      return denied
    return authorizeAgentList(core.callerAccess, caller, params, options)
  }
}

/** 只有当前主体能观察本代启动发现。未启用时不暴露其他 Profile 的配置。 */
export function createNativeAgentWatch(
  host: DirectoryHost,
  principal: NativeProfileBinding,
  observe?: ObserveNativeExperts,
): NonNullable<HarnessAppPeer['watchAgents']> {
  const authorize = bindDirectoryAccess(host, principal)
  const { experts } = host
  return async (caller, params, changed, options) => {
    const scope = await authorize(caller, params, options)
    if (!scope.ok) return scope
    options.signal?.throwIfAborted()
    if (observe) {
      const value = observe(scope.value, changed)
      return value ? { ok: true, value } : denied
    }
    // 可信装配也可以直接提供已发布的目录。它没有待完成的启动批次。
    const catalogRevision =
      experts?.readDirectory(scope.value).catalogRevision ?? 0
    return {
      ok: true,
      value: {
        data: {
          status: catalogRevision ? 'ready' : 'inactive',
          catalogRevision,
        },
      },
    }
  }
}

/** 入口来自本代产品已装配的控制，目录只读已发布的 Card 摘要。 */
export function createNativeAgentList(
  host: DirectoryHost,
  principal: NativeProfileBinding,
  ready: {
    workspace: boolean
    orchestrator: boolean
    expertTextTasks?: boolean
  },
): NonNullable<HarnessAppPeer['listAgents']> {
  const authorize = bindDirectoryAccess(host, principal)
  const { experts } = host
  const builtins: string[] = []
  if (ready.orchestrator)
    builtins.push(orchestratorDefinition.agentDefinitionId)
  if (ready.workspace) builtins.push(NATIVE_WORKSPACE_AGENT)
  return async (caller, params, options) => {
    const scope = await authorize(caller, params, options)
    if (!scope.ok) return scope
    options.signal?.throwIfAborted()
    const directory = experts?.readDirectory(scope.value)
    const data = AgentListResultSchema.parse({
      builtins,
      ...(ready.expertTextTasks && { expertTextTasks: true }),
      catalogRevision: directory?.catalogRevision ?? 0,
      experts: directory?.experts ?? [],
    })
    return {
      ok: true,
      value: {
        data,
        canDeliver: () =>
          !options.signal?.aborted && (directory?.canDeliver() ?? true),
      },
    }
  }
}
