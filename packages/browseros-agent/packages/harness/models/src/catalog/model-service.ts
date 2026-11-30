import type { ExecutionPrincipal } from '@browseros/harness-core-api/execution-context'
import type { ModelService } from '@browseros/harness-core-api/ports/model'
import {
  createDeepSeekModelService,
  type DeepSeekModelOptions,
} from '../service'
import type { ModelCatalog } from './registry'

/** 仅解析已接纳的精确引用；准备和派发仍由原 DeepSeek 服务及其授权器持有。 */
export function createCatalogModelService(catalog: ModelCatalog): ModelService {
  return Object.freeze<ModelService>({
    async prepare(request) {
      const { context, model } = request
      context.signal.throwIfAborted()
      request.signal.throwIfAborted()
      if (context.hostEpoch !== catalog.hostEpoch)
        throw new Error('模型目录所属 Host 已失效')
      const service = catalog.serviceFor(context.principal, model)
      if (!service) throw new Error('已接纳的模型版本不可用')
      return service.prepare(request)
    },
  })
}

/** 将目录成员资格与原凭据授权合并，保留适配器在 fetch 前的同步复核。 */
export function createAuthorizedDeepSeekService(
  options: DeepSeekModelOptions,
  isCurrent: (principal: ExecutionPrincipal) => boolean,
): ModelService {
  const { resolveCredential } = options
  return createDeepSeekModelService({
    ...options,
    async resolveCredential(context, model, signal) {
      const current = () => isCurrent(context.principal)
      if (!current()) return null
      const credential = await resolveCredential(context, model, signal)
      if (!credential || !current()) return null
      return {
        ...credential,
        isCurrent: () => current() && (credential.isCurrent?.() ?? true),
      }
    },
  })
}
