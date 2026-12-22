import type {
  AdmissionPlan,
  AdmissionPlanResolver,
} from '@browseros/harness-core/access/admission-resolver'
import { authorizeModelList } from '@browseros/harness-core/access/caller-access'
import type { HarnessCoreDependencies } from '@browseros/harness-core/create-harness-core'
import type {
  DriverConfigurationSnapshot,
  ModelSelectionReference,
} from '@browseros/harness-core-api/configuration'
import type { ExecutionPrincipal } from '@browseros/harness-core-api/execution-context'
import type {
  ModelListQuery,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import type { ModelCatalog } from '@browseros/harness-models/catalog/registry'
import type { ModelListResult } from '@browseros/harness-protocol/app/model'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'

type Native = Extract<DriverConfigurationSnapshot, { kind: 'native-loop' }>
export type UnboundPlan = Omit<AdmissionPlan, 'configuration'> & {
  readonly configuration: Omit<AdmissionPlan['configuration'], 'driver'> & {
    readonly driver:
      | Exclude<DriverConfigurationSnapshot, Native>
      | Omit<Native, 'model'>
  }
}
/** 启用目录的 Host 只须提供其余接纳配置，模型由目录选定。 */
export type CatalogPlanResolver = (
  ...args: Parameters<AdmissionPlanResolver>
) => Promise<RuntimeResult<UnboundPlan>>

/** 可选的可信 Preset 收紧点先固定定义，再由目录授权精确模型。 */
type BindCatalogPlan = (
  request: Parameters<CatalogPlanResolver>[0],
  plan: UnboundPlan,
) => RuntimeResult<{ plan: UnboundPlan; model?: ModelSelectionReference }>

export function bindModelCatalog(
  catalog: ModelCatalog,
  access: HarnessCoreDependencies['callerAccess'],
  resolvePlan: CatalogPlanResolver,
  bindPlan?: BindCatalogPlan,
  visible?: (
    principal: ExecutionPrincipal,
    catalog: ModelListResult,
  ) => ModelListResult,
) {
  if (catalog.hostEpoch !== access.hostEpoch)
    throw new Error('模型目录与 CallerAccess 所属 Host 不一致')
  const listModels: ModelListQuery = async (caller, params, options) => {
    const result = await authorizeModelList(access, caller, params, options)
    if (!result.ok) return result
    options?.signal?.throwIfAborted()
    const list = catalog.list(result.value)
    return { ok: true, value: visible ? visible(result.value, list) : list }
  }
  const resolveAdmissionPlan: AdmissionPlanResolver = async (
    request,
    signal,
  ) => {
    const plan = await resolvePlan(request, signal)
    if (!plan.ok) return plan
    signal.throwIfAborted()
    const binding = bindPlan?.(request, plan.value)
    if (binding && !binding.ok) return binding
    const fixed = binding?.value.plan ?? plan.value
    const configuration = fixed.configuration
    const base = configuration.driver
    let driver: DriverConfigurationSnapshot
    if (base.kind === 'native-loop') {
      const model = catalog.select(request.principal, binding?.value.model)
      if (!model)
        return {
          ok: false,
          error: {
            message: '当前主体没有可接纳的模型版本',
            data: {
              code: HARNESS_ERROR_CODES.PERMISSION_DENIED,
              retryable: false,
            },
          },
        }
      driver = { ...base, model }
    } else driver = base
    return {
      ok: true,
      value: { ...fixed, configuration: { ...configuration, driver } },
    }
  }
  return { listModels, resolveAdmissionPlan }
}
