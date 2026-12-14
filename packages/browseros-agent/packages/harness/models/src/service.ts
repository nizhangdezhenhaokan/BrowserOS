/** 固定单路 DeepSeek 配置，模型请求的接纳、账本与重试由 Core 持有。 */
import { isDeepStrictEqual } from 'node:util'
import type { ModelSelectionReference } from '@browseros/harness-core-api/configuration'
import type { TurnExecutionContext } from '@browseros/harness-core-api/execution-context'
import type {
  ModelConfigurationSnapshot,
  ModelPrepareRequest,
  ModelService,
  PreparedModelCall,
} from '@browseros/harness-core-api/ports/model'
import {
  modelCount,
  modelString,
  parseModelCall,
  parseModelConfiguration,
  parseModelRequest,
  parseModelSettings,
} from '@browseros/harness-core-api/ports/model-data'
import { JsonValueSchema } from '@browseros/harness-protocol/rpc/schema'
import { runDeepSeek } from './adapters/deepseek/adapter'
import { DeepSeekFailure } from './adapters/deepseek/error'
import { MAX_TIMER_DELAY_MS } from './adapters/deepseek/idle-watchdog'
import { serializeRequest } from './adapters/deepseek/serialize'

interface DeepSeekCredential {
  readonly key: string
  readonly revision: string
  /** 宿主可在最后一个异步边界之后同步复核原授权。 */
  readonly isCurrent?: () => boolean
}

export interface DeepSeekModelOptions {
  readonly hostEpoch: string
  readonly profileId: string
  readonly model: ModelSelectionReference
  readonly adapterRevision: string
  readonly baseURL: string
  readonly contextWindowTokens: number
  readonly maxOutputTokens: number
  readonly maxRequestBytes: number
  readonly maxStreamBytes: number
  readonly maxParts: number
  readonly idleTimeoutMs: number
  /** 可信宿主核对当前执行权限及凭据版本，撤权返回 null。 */
  readonly resolveCredential: (
    context: TurnExecutionContext,
    model: ModelSelectionReference,
    signal: AbortSignal,
  ) => Promise<DeepSeekCredential | null>
}

/** 启动配置与请求派发使用同一个地址校验，错误不含配置值。 */
export function deepSeekChatCompletionsEndpoint(baseURL: string) {
  const url = URL.parse(baseURL)
  if (!url) throw new Error('DeepSeek 服务地址无效')
  const loopback = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
  if (
    (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error('DeepSeek 服务地址无效')
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/chat/completions`
  return url.href
}

/** 启动检查与发请求前的凭据格式一致。 */
export function isDeepSeekApiKey(value: unknown): value is string {
  return typeof value === 'string' && /^[!-~]{1,4096}$/.test(value)
}

/** 目录公布与准备句柄使用同一组适配器能力。 */
export function deepSeekCapabilities({
  contextWindowTokens,
  maxOutputTokens,
}: Pick<DeepSeekModelOptions, 'contextWindowTokens' | 'maxOutputTokens'>) {
  return Object.freeze({
    contextWindowTokens,
    maxOutputTokens,
    toolCalls: true,
    reasoning: true,
  })
}

function configurationFor(
  options: DeepSeekModelOptions,
  request: ModelPrepareRequest,
) {
  const { maxOutputTokens, temperature, reasoningEffort, stop } =
    parseModelSettings(JsonValueSchema.parse(request.settings))
  const nonThinking = reasoningEffort === 'off' || reasoningEffort === 'none'
  if (
    (reasoningEffort !== null &&
      !['off', 'none', 'low', 'high', 'max'].includes(reasoningEffort)) ||
    (temperature !== null &&
      (!nonThinking || temperature < 0 || temperature > 2)) ||
    stop.length > 16 ||
    stop.some((part) => !part || Buffer.byteLength(part, 'utf8') > 512)
  )
    throw new Error('DeepSeek 不支持本次生成设置')
  const configuration: ModelConfigurationSnapshot = Object.freeze({
    model: options.model,
    adapterId: 'deepseek-chat-completions',
    adapterRevision: options.adapterRevision,
    settings: Object.freeze({
      maxOutputTokens,
      temperature,
      reasoningEffort,
      stop: Object.freeze([...stop]),
    }),
    capabilities: deepSeekCapabilities(options),
  })
  parseModelConfiguration(JsonValueSchema.parse(configuration))
  return configuration
}

export function createDeepSeekModelService(
  input: DeepSeekModelOptions,
): ModelService {
  const options = { ...input, model: Object.freeze({ ...input.model }) }
  const { hostEpoch, profileId, resolveCredential, model } = options
  const endpoint = deepSeekChatCompletionsEndpoint(options.baseURL)
  modelString(hostEpoch)
  modelString(profileId)
  for (const value of [
    options.contextWindowTokens,
    options.maxOutputTokens,
    options.maxRequestBytes,
    options.maxStreamBytes,
    options.maxParts,
    options.idleTimeoutMs,
  ])
    modelCount(value, 1)
  if (options.idleTimeoutMs > MAX_TIMER_DELAY_MS)
    throw new Error('DeepSeek 空闲期限超过计时器上限')

  return Object.freeze<ModelService>({
    async prepare(request) {
      const { context } = request
      const signal = AbortSignal.any([context.signal, request.signal])
      const call = structuredClone(
        parseModelCall(JsonValueSchema.parse(request.call)),
      )
      if (
        signal.aborted ||
        context.hostEpoch !== hostEpoch ||
        context.principal.profileId !== profileId ||
        !isDeepStrictEqual(request.model, model)
      )
        throw new DeepSeekFailure('deepseek-authority')
      const configuration = configurationFor(options, request)
      const owner = Object.freeze({
        ...context,
        principal: Object.freeze({ ...context.principal }),
        execution: Object.freeze({ ...context.execution }),
        authorization: Object.freeze({ ...context.authorization }),
        resources: Object.freeze({ ...context.resources }),
      })

      async function credential(active: AbortSignal) {
        try {
          if (active.aborted) throw new DeepSeekFailure('deepseek-authority')
          const value = await resolveCredential(owner, model, active)
          if (
            active.aborted ||
            !value ||
            typeof value.revision !== 'string' ||
            !value.revision ||
            !isDeepSeekApiKey(value.key)
          )
            throw new DeepSeekFailure('deepseek-authority')
          const check = value.isCurrent?.bind(value)
          const isCurrent = () => {
            try {
              return !active.aborted && (check?.() ?? true)
            } catch {
              return false
            }
          }
          if (!isCurrent()) throw new DeepSeekFailure('deepseek-authority')
          return { key: value.key, revision: value.revision, isCurrent }
        } catch {
          throw new DeepSeekFailure('deepseek-authority')
        }
      }

      const fixed = await credential(signal)
      let used = false
      let run: ReturnType<typeof runDeepSeek> | undefined
      return Object.freeze<PreparedModelCall>({
        configuration,
        execute(snapshot) {
          if (used || signal.aborted) throw new Error('DeepSeek 准备句柄已失效')
          used = true
          const request = parseModelRequest(JsonValueSchema.parse(snapshot))
          if (
            !isDeepStrictEqual(request.call, call) ||
            !isDeepStrictEqual(request.configuration, configuration)
          )
            throw new Error('DeepSeek 请求与已准备配置不一致')
          // 序列化在第一次等待前完成，防止变更别名影响已记录的请求。
          const body = JSON.stringify(serializeRequest(request))
          if (Buffer.byteLength(body, 'utf8') > options.maxRequestBytes)
            throw new DeepSeekFailure('deepseek-capacity')

          run = runDeepSeek({
            endpoint,
            body,
            signal,
            maxStreamBytes: options.maxStreamBytes,
            maxParts: options.maxParts,
            idleTimeoutMs: options.idleTimeoutMs,
            allowTools: request.input.toolChoice === 'auto',
            async authorize(active) {
              const current = await credential(active)
              if (
                current.revision !== fixed.revision ||
                current.key !== fixed.key
              )
                throw new DeepSeekFailure('deepseek-authority')
              return {
                key: current.key,
                isCurrent: () => fixed.isCurrent() && current.isCurrent(),
              }
            },
          })
          return run
        },
        async dispose() {
          used = true
          await run?.dispose()
        },
      })
    },
  })
}
