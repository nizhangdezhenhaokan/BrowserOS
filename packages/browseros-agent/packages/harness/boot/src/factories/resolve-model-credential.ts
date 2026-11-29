import type { ModelSelectionReference } from '@browseros/harness-core-api/configuration'
import type { TurnExecutionContext } from '@browseros/harness-core-api/execution-context'
import type {
  ScopeRegistry,
  TurnScopeBinding,
} from '@browseros/harness-core/scopes/scope-registry'
import type { createCredentialResolver } from '@browseros/harness-credentials/service'

export const MODEL_CREDENTIAL_PURPOSE = 'model-request'

/** 仅允许原活跃 Turn 取得模型凭据，作用域重登记时旧准备句柄失效。 */
export function createModelCredentialResolver(
  scopes: Pick<ScopeRegistry, 'resolve'>,
  credentials: Pick<ReturnType<typeof createCredentialResolver>, 'resolve'>,
) {
  const generations = new WeakMap<TurnScopeBinding, string>()
  return async (
    context: TurnExecutionContext,
    model: ModelSelectionReference,
    signal: AbortSignal,
  ) => {
    if (signal.aborted || context.signal.aborted) return null
    const target = {
      hostEpoch: context.hostEpoch,
      principal: context.principal,
      execution: context.execution,
      resourceScopeId: context.resources.scopeId,
    }
    const scope = scopes.resolve(target)
    if (!scope) return null
    let generation = generations.get(scope)
    if (generation === undefined) {
      generation = crypto.randomUUID()
      generations.set(scope, generation)
    }
    const material = await credentials.resolve(
      context,
      model,
      MODEL_CREDENTIAL_PURPOSE,
      signal,
    )
    if (!material) return null
    const isCurrent = () =>
      material.isCurrent() && scopes.resolve(target) === scope
    if (!isCurrent()) return null
    return Object.freeze({
      key: material.key,
      revision: JSON.stringify([generation, material.revision]),
      isCurrent,
    })
  }
}
