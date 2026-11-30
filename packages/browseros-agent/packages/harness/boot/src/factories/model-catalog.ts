import type {
  AdmissionPlan,
  AdmissionPlanResolver,
} from '@browseros/harness-core/access/admission-resolver'
import { authorizeModelList } from '@browseros/harness-core/access/caller-access'
import type { HarnessCoreDependencies } from '@browseros/harness-core/create-harness-core'
import type { DriverConfigurationSnapshot } from '@browseros/harness-core-api/configuration'
import type {
  ModelListQuery,
  RuntimeResult,
} from '@browseros/harness-core-api/runtime-facade'
import type { ModelCatalog } from '@browseros/harness-models/catalog/registry'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'

type Native = Extract<DriverConfigurationSnapshot, { kind: 'native-loop' }>
type UnboundPlan = Omit<AdmissionPlan, 'configuration'> & {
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

export function bindModelCatalog(
  catalog: ModelCatalog,
  access: HarnessCoreDependencies['callerAccess'],
  resolvePlan: CatalogPlanResolver,
) {
  if (catalog.hostEpoch !== access.hostEpoch)
    throw new Error('模型目录与 CallerAccess 所属 Host 不一致')
  const listModels: ModelListQuery = async (caller, params, options) => {
    const result = await authorizeModelList(access, caller, params, options)
    if (!result.ok) return result
    options?.signal?.throwIfAborted()
    return { ok: true, value: catalog.list(result.value) }
  }
  const resolveAdmissionPlan: AdmissionPlanResolver = async (
    request,
    signal,
  ) => {
    const plan = await resolvePlan(request, signal)
    if (!plan.ok) return plan
    signal.throwIfAborted()
    const configuration = plan.value.configuration
    const base = configuration.driver
    let driver: DriverConfigurationSnapshot
    if (base.kind === 'native-loop') {
      const model = catalog.select(request.principal)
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
      value: { ...plan.value, configuration: { ...configuration, driver } },
    }
  }
  return { listModels, resolveAdmissionPlan }
}
