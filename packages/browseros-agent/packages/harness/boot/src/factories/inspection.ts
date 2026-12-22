import type { CallerAccessResolver } from '@browseros/harness-core/access/caller-access'
import type { CallerContext } from '@browseros/harness-core-api/execution-context'
import type { HarnessPersistence } from '@browseros/harness-core-api/ports/persistence'
import type {
  DiagnosticsReadQuery,
  RuntimeReadOptions,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import {
  type DiagnosticsReadResult,
  DiagnosticsReadResultSchema,
} from '@browseros/harness-protocol/app/diagnostics'
import type {
  InspectionAccess,
  InspectionMethod,
  InspectionTarget,
} from '@browseros/harness-protocol/app/inspection'
import type {
  HarnessRequestParams,
  HarnessRequestResult,
} from '@browseros/harness-protocol/app/methods'
import { staleThread } from './authorized-thread-read'
import { type BackgroundPolicy, success } from './background-control'
import type { bindDiagnosticsExport } from './diagnostics-export'
import { inspectionArtifacts } from './inspection-artifact'
import {
  createInspectionTarget,
  denied,
  type InspectionPolicy,
} from './inspection-target'
import type { bindRolloutExport } from './rollout-export'

type Methods =
  | InspectionMethod
  | 'diagnostics/read'
  | 'diagnostics/export'
  | 'rollout/export'
type Controls = {
  [M in Methods]: (
    caller: CallerContext,
    params: HarnessRequestParams<M>,
    options: RuntimeReadOptions,
  ) => Promise<
    RuntimeResult<{ data: HarnessRequestResult<M>; canDeliver: () => boolean }>
  >
}
type Services = {
  read: DiagnosticsReadQuery | null
  diagnostic: ReturnType<typeof bindDiagnosticsExport> | undefined
  rollout: ReturnType<typeof bindRolloutExport> | undefined
}
function sized(result: DiagnosticsReadResult, currentHost: boolean) {
  const entries = result.entries.slice()
  const out = { ...result, entries }
  if (!entries.length && !currentHost && !result.unavailable)
    out.unavailable = 'previous-host'
  // 为 RPC envelope、原请求 ID 与错误替换预留空间。省略按原窗口中的整条记录计数。
  while (entries.length && Buffer.byteLength(JSON.stringify(out)) > 6400) {
    entries.pop()
    out.omittedInWindow++
  }
  return out
}

export function bindInspection(
  access: CallerAccessResolver,
  persistence: HarnessPersistence,
  configured: InspectionPolicy | undefined,
  background: BackgroundPolicy | undefined,
  services: Services,
  now: () => number,
) {
  if (!configured) return null
  const policy = configured
  const locate = createInspectionTarget(access, persistence, policy, background)
  return (
    lifetime: AbortSignal,
    disconnect: () => void,
    protectBackground: () => boolean,
  ): Controls => {
    const artifacts = inspectionArtifacts(access, policy, lifetime, now)
    let observing = false
    function observe() {
      if (lifetime.aborted) return false
      if (observing) return true
      try {
        const close = policy.onRevoke(disconnect)
        if (lifetime.aborted) {
          close()
          return false
        }
        observing = true
        lifetime.addEventListener('abort', close, { once: true })
        return true
      } catch {
        return false
      }
    }
    async function verify(
      caller: CallerContext,
      target: InspectionTarget,
      options: RuntimeReadOptions,
      method: Parameters<typeof locate>[3] = 'diagnostics/access',
    ) {
      if (!policy.allows('diagnostics/access') || !observe()) return denied()
      const result = await locate(caller, target, options, method)
      if (!result.ok) return result
      const { role, canDeliver } = result.value
      if (
        (role === 'jobs/read' || role === 'workflow/read') &&
        !protectBackground()
      )
        return denied()
      if (!canDeliver() || lifetime.aborted) return denied()
      return result
    }
    const allows = policy.allows
    return {
      'diagnostics/access': async (caller, params, options) => {
        const result = await verify(caller, params, options)
        if (!result.ok) return result
        const { role, target, canDeliver } = result.value
        const diagnosticsExport =
          !!services.diagnostic && allows('diagnostics/export')
        const rolloutExport =
          role === 'chat' &&
          !target.execution &&
          !!services.rollout &&
          allows('rollout/export')
        const data: InspectionAccess = {
          ...target,
          diagnostics: !!services.read && allows('diagnostics/read'),
          context: allows('context/read'),
          diagnosticsExport,
          rolloutExport,
          download:
            (diagnosticsExport || rolloutExport) && allows('artifact/read'),
        }
        return success({ data, canDeliver })
      },
      'context/read': async (caller, params, options) => {
        if (!allows('context/read')) return denied()
        const result = await verify(caller, params, options, 'context/read')
        if (!result.ok) return result
        const { context, canDeliver } = result.value
        return context ? success({ data: context, canDeliver }) : staleThread()
      },
      'diagnostics/read': async (caller, params, options) => {
        if (!services.read || !allows('diagnostics/read')) return denied()
        const { threadId, execution } = params
        const result = await verify(
          caller,
          { threadId, ...(execution && { execution }) },
          options,
          'diagnostics/read',
        )
        if (!result.ok) return result
        const { currentHost, canDeliver } = result.value
        const read = await services.read(caller, params, options)
        if (!read.ok) return read
        return success({
          data: sized(
            DiagnosticsReadResultSchema.parse(read.value),
            currentHost,
          ),
          canDeliver: () => canDeliver() && allows('diagnostics/read'),
        })
      },
      'diagnostics/export': async (caller, params, options) => {
        const service = services.diagnostic
        if (!service || !allows('diagnostics/export')) return denied()
        const { threadId, execution } = params
        const result = await verify(
          caller,
          { threadId, ...(execution && { execution }) },
          options,
          'diagnostics/export',
        )
        if (!result.ok) return result
        const output = await service.create(caller, params, options)
        if (!output.ok) return output
        const ref = output.value.artifact
        const valid = () =>
          result.value.canDeliver() && allows('diagnostics/export')
        if (
          !artifacts.keep(
            ref,
            result.value,
            service.download,
            () => service.discard(ref),
            valid,
          )
        )
          return staleThread()
        return success({
          data: output.value,
          canDeliver: () => valid() && now() < ref.expiresAt,
        })
      },
      'rollout/export': async (caller, params, options) => {
        const service = services.rollout
        if (!service || !params.throughSeq || !allows('rollout/export'))
          return denied()
        const result = await verify(caller, params, options)
        if (!result.ok) return result
        if (result.value.role !== 'chat') return denied()
        const output = await service.create(caller, params, options)
        if (!output.ok) return output
        const ref = output.value.artifact
        const valid = () =>
          result.value.canDeliver() && allows('rollout/export')
        if (
          !artifacts.keep(
            ref,
            result.value,
            service.download,
            () => service.discard(ref),
            valid,
          )
        )
          return staleThread()
        return success({
          data: output.value,
          canDeliver: () => valid() && now() < ref.expiresAt,
        })
      },
      'artifact/read': artifacts.read,
      'artifact/release': artifacts.abandon,
    }
  }
}
