import { isDeepStrictEqual } from 'node:util'
import type { ModelSelectionReference } from '@browseros/harness-core-api/configuration'
import type { ExecutionPrincipal } from '@browseros/harness-core-api/execution-context'
import type { ModelService } from '@browseros/harness-core-api/ports/model'
import {
  modelCount,
  modelString,
} from '@browseros/harness-core-api/ports/model-data'
import {
  type CatalogModel,
  CatalogModelReferenceSchema,
  CatalogModelSchema,
  MAX_CATALOG_MODELS,
  type ModelListResult,
} from '@browseros/harness-protocol/app/model'
import { type DeepSeekModelOptions, deepSeekCapabilities } from '../service'
import { createAuthorizedDeepSeekService } from './model-service'

type Transport = Pick<
  DeepSeekModelOptions,
  | 'baseURL'
  | 'adapterRevision'
  | 'maxRequestBytes'
  | 'maxStreamBytes'
  | 'maxParts'
  | 'idleTimeoutMs'
>
export interface CatalogProvider extends Transport {
  readonly providerId: string
  readonly providerRevision: string
  readonly models: readonly {
    readonly modelId: string
    readonly displayName: string
    readonly contextWindowTokens: number
    readonly maxOutputTokens: number
  }[]
}

const MAX_PROFILES = 128
const MAX_PROFILE_MODEL_VERSIONS = 1024

/** 只复制本地 HTTP 适配器使用的私有配置，目录元数据单独从白名单构造。 */
function captureTransport({
  baseURL,
  adapterRevision,
  maxRequestBytes,
  maxStreamBytes,
  maxParts,
  idleTimeoutMs,
}: Transport): Transport {
  if (
    modelString(baseURL).length > 2048 ||
    modelString(adapterRevision).length > 128
  )
    throw new Error('Provider 配置过长')
  return {
    baseURL,
    adapterRevision,
    maxRequestBytes,
    maxStreamBytes,
    maxParts,
    idleTimeoutMs,
  }
}

interface Route {
  readonly model: ModelSelectionReference
  readonly metadata: CatalogModel
  readonly service: ModelService
}
interface ProfileCatalog {
  readonly revision: number
  readonly selected: ModelSelectionReference | null
  readonly routes: ReadonlyMap<string, Route>
  // 保留有界的历史定义，防止撤下后用相同 Provider 版本换端点或能力。
  readonly definitions: ReadonlyMap<string, CatalogProvider>
}

/** Provider 和模型身份可含分隔符，使用结构化三元组作键。 */
function routeKey({
  providerId,
  providerRevision,
  modelId,
}: ModelSelectionReference) {
  return JSON.stringify([providerId, providerRevision, modelId])
}

export interface ModelCatalogOptions {
  readonly hostEpoch: string
  /** 当前主体对精确模型的权威策略，同步复核后即可派发。 */
  readonly isAllowed: (
    principal: ExecutionPrincipal,
    model: ModelSelectionReference,
  ) => boolean
  readonly resolveCredential: DeepSeekModelOptions['resolveCredential']
}

export function createModelCatalog({
  hostEpoch,
  isAllowed,
  resolveCredential,
}: ModelCatalogOptions) {
  modelString(hostEpoch)
  const profiles = new Map<string, ProfileCatalog>()
  function resolve(
    principal: ExecutionPrincipal,
    model: ModelSelectionReference,
  ) {
    const route = profiles.get(principal.profileId)?.routes.get(routeKey(model))
    return route && isAllowed(principal, route.model) === true
      ? route
      : undefined
  }

  return Object.freeze({
    hostEpoch,
    /** 校验整批和历史身份后，一次替换 Profile 快照。空批可撤回全部路由。 */
    publish(
      profileId: string,
      revision: number,
      providers: readonly CatalogProvider[],
      selected: ModelSelectionReference | null,
    ) {
      modelString(profileId)
      modelCount(revision, 1)
      const previous = profiles.get(profileId)
      if (
        (!previous && profiles.size >= MAX_PROFILES) ||
        !profileId.trim() ||
        profileId.length > 128 ||
        !Array.isArray(providers) ||
        providers.length > MAX_CATALOG_MODELS ||
        revision < (previous?.revision ?? 0)
      )
        throw new Error('模型目录容量或版本无效')
      const selection =
        selected === null
          ? null
          : Object.freeze(CatalogModelReferenceSchema.parse(selected))
      const routes = new Map<string, Route>()
      const definitions = new Map(previous?.definitions)
      const providerKeys = new Set<string>()
      for (const source of providers) {
        const { providerId, providerRevision } = source
        const key = JSON.stringify([providerId, providerRevision])
        if (
          providerKeys.has(key) ||
          !Array.isArray(source.models) ||
          !source.models.length ||
          routes.size + source.models.length > MAX_CATALOG_MODELS
        )
          throw new Error('目录含重复 Provider、空模型集或超出容量')
        providerKeys.add(key)
        const transport = captureTransport(source)
        const models = Array.from(
          source.models,
          ({ modelId, displayName, contextWindowTokens, maxOutputTokens }) => {
            const metadata = CatalogModelSchema.parse({
              providerId,
              providerRevision,
              modelId,
              displayName,
              capabilities: deepSeekCapabilities({
                contextWindowTokens,
                maxOutputTokens,
              }),
            })
            const model = Object.freeze({
              providerId,
              providerRevision,
              modelId,
            })
            const id = routeKey(model)
            if (routes.has(id)) throw new Error('目录含重复模型')
            let route = previous?.routes.get(id)
            if (!route) {
              // 保留版本复用原服务；撤回再发布时取得新实例，使旧准备句柄失效。
              const service: ModelService = createAuthorizedDeepSeekService(
                {
                  ...transport,
                  hostEpoch,
                  profileId,
                  model,
                  contextWindowTokens,
                  maxOutputTokens,
                  resolveCredential,
                },
                (principal) => resolve(principal, model)?.service === service,
              )
              route = { model, metadata, service }
            }
            routes.set(id, route)
            return {
              modelId,
              displayName: metadata.displayName,
              contextWindowTokens,
              maxOutputTokens,
            }
          },
        )
        const definition = {
          providerId,
          providerRevision,
          ...transport,
          models,
        }
        const known = definitions.get(key)
        if (known && !isDeepStrictEqual(known, definition))
          throw new Error('已发布的 Provider 版本不能更换内容')
        definitions.set(key, definition)
      }
      if (selection && !routes.has(routeKey(selection)))
        throw new Error('接纳模型必须属于本次发布')
      if (previous?.revision === revision) {
        if (
          !isDeepStrictEqual(previous.selected, selection) ||
          !isDeepStrictEqual([...previous.routes.keys()], [...routes.keys()])
        )
          throw new Error('相同目录版本不能更换内容')
        return
      }
      if (
        [...definitions.values()].reduce(
          (sum, provider) => sum + provider.models.length,
          0,
        ) > MAX_PROFILE_MODEL_VERSIONS
      )
        throw new Error('Profile 历史模型版本已满')
      profiles.set(profileId, {
        revision,
        selected: selection,
        routes,
        definitions,
      })
    },
    /** 仅复制公开 DTO，Caller 每次读取都重新核对当前模型策略。 */
    list(principal: ExecutionPrincipal): ModelListResult {
      const profile = profiles.get(principal.profileId)
      const models: CatalogModel[] = []
      if (profile)
        for (const route of profile.routes.values()) {
          if (isAllowed(principal, route.model) === true)
            models.push({
              ...route.metadata,
              capabilities: { ...route.metadata.capabilities },
            })
        }
      return { catalogRevision: profile?.revision ?? 0, models }
    },
    /** 精确选择与默认选择共用原 Profile 权限和路由，失效的精确版本不回退。 */
    select(principal: ExecutionPrincipal, exact?: ModelSelectionReference) {
      const selected = exact ?? profiles.get(principal.profileId)?.selected
      return selected ? resolve(principal, selected)?.model : undefined
    },
    serviceFor(principal: ExecutionPrincipal, model: ModelSelectionReference) {
      return resolve(principal, model)?.service
    },
  })
}
export type ModelCatalog = ReturnType<typeof createModelCatalog>
