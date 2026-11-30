/** 本地协议对端和真实冒烟共同使用 Native Loop 与只读计数工具。 */
import { Database } from 'bun:sqlite'
import type { ModelSelectionReference } from '@browseros/harness-core-api/configuration'
import type { ModelRequestSnapshot } from '@browseros/harness-core-api/ports/model'
import type { ModelAttemptSettlement } from '@browseros/harness-core-api/ports/persistence'
import {
  type CredentialSource,
  credentialRef,
} from '@browseros/harness-credentials/api'
import { createCredentialResolver } from '@browseros/harness-credentials/service'
import { createCatalogModelService } from '@browseros/harness-models/catalog/model-service'
import {
  type CatalogProvider,
  createModelCatalog,
  type ModelCatalogOptions,
} from '@browseros/harness-models/catalog/registry'
import type { DeepSeekModelOptions } from '@browseros/harness-models/service'
import { createCoreBootstrap } from '../../../boot/src/core-bootstrap'
import {
  createModelCredentialResolver,
  MODEL_CREDENTIAL_PURPOSE,
} from '../../../boot/src/factories/resolve-model-credential'
import { createPluginBootstrap } from '../../../boot/src/plugin-bootstrap'
import { createScopeRegistry } from '../../../core/src/scopes/scope-registry'
import { caller, requireSuccess, scope } from './core-sqlite-harness'
import { loopFixture } from './native-loop'

export const deepSeekCredentialRef = credentialRef('HARNESS_DEEPSEEK_API_KEY')

type Endpoint = Pick<DeepSeekModelOptions, 'baseURL' | 'idleTimeoutMs'> & {
  modelId: string
  credentialSource: CredentialSource
  beforeCredentialCheck?: () => Promise<void> | void
  isAllowed?: ModelCatalogOptions['isAllowed']
  observability?: Parameters<typeof createCoreBootstrap>[0]['observability']
}

/** 冒烟与目录联调共用真实凭据、版本路由及 Native Loop。 */
export function deepSeekLoopFixture(
  path: string,
  endpoint: Endpoint,
  webSocket = false,
) {
  const host = `deepseek-${crypto.randomUUID()}`
  const owner = scope(host, 'write')
  const model = {
    providerId: 'deepseek',
    providerRevision: 'test-1',
    modelId: endpoint.modelId,
  }
  const scopes = createScopeRegistry(host)
  const credentials = createCredentialResolver(host, endpoint.credentialSource)
  const grant = (reference: ModelSelectionReference = model) =>
    credentials.grant(
      {
        principal: owner.principal,
        authorization: owner.authorization,
        model: reference,
        purpose: MODEL_CREDENTIAL_PURPOSE,
      },
      deepSeekCredentialRef,
    )
  let credentialGrant = grant()
  const resolveCredential = createModelCredentialResolver(scopes, credentials)
  const catalog = createModelCatalog({
    hostEpoch: host,
    isAllowed:
      endpoint.isAllowed ??
      ((principal) =>
        principal.profileId === owner.principal.profileId &&
        principal.subjectId === owner.principal.subjectId),
    resolveCredential: endpoint.beforeCredentialCheck
      ? async (context, requested, signal) => {
          await endpoint.beforeCredentialCheck?.()
          return resolveCredential(context, requested, signal)
        }
      : resolveCredential,
  })
  const provider: CatalogProvider = {
    providerId: model.providerId,
    providerRevision: model.providerRevision,
    baseURL: endpoint.baseURL,
    idleTimeoutMs: endpoint.idleTimeoutMs,
    adapterRevision: '1',
    maxRequestBytes: 16_384,
    maxStreamBytes: 65_536,
    maxParts: 16,
    models: [
      {
        modelId: model.modelId,
        displayName: 'DeepSeek',
        contextWindowTokens: 4096,
        maxOutputTokens: 128,
      },
    ],
  }
  catalog.publish(owner.principal.profileId, 1, [provider], model)
  const service = createCatalogModelService(catalog)
  const observed: number[] = []
  const { options, guest } = loopFixture(
    path,
    service,
    webSocket,
    undefined,
    host,
    'static',
    {
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['value'],
        properties: { value: { type: 'integer' } },
      },
      async execute({ arguments: args }) {
        if (
          !args ||
          typeof args !== 'object' ||
          !('value' in args) ||
          typeof args.value !== 'number'
        )
          throw new Error('未收到规范计数参数')
        observed.push(args.value)
        return {
          value: args.value,
          modelContent: [{ type: 'text', text: `count=${args.value}` }],
          artifactIds: [],
          delegation: null,
          effects: { coverage: 'complete', resources: [] },
        }
      },
    },
    {
      maxOutputTokens: 128,
      temperature: null,
      reasoningEffort: 'off',
      stop: [],
    },
    scopes,
  )
  const configuration = {
    ...options,
    ...(endpoint.observability
      ? { observability: endpoint.observability }
      : {}),
    core: { ...options.core, modelCatalog: catalog },
  }
  return {
    configuration,
    catalog,
    grant,
    provider,
    model,
    own: owner.principal,
    guest,
    observed,
    revokeCredential() {
      credentialGrant.revoke()
    },
    regrantCredential() {
      credentialGrant.revoke()
      credentialGrant = grant()
    },
  }
}

export async function openDeepSeekLoop(
  path: string,
  composition: 'static' | 'cordis',
  endpoint: Endpoint,
) {
  const { configuration, observed, revokeCredential, regrantCredential } =
    deepSeekLoopFixture(path, endpoint)
  const boot = await (composition === 'static'
    ? createCoreBootstrap(configuration)
    : createPluginBootstrap(configuration))
  await boot.start()
  const who = caller(configuration.hostEpoch)
  return {
    boot,
    who,
    observed,
    revokeCredential,
    regrantCredential,
    async start(prompt: string, timeoutMs = 5000) {
      const { thread } = requireSuccess(await boot.facade.createThread(who, {}))
      const { turnId } = requireSuccess(
        await boot.facade.startTurn(who, {
          threadId: thread.threadId,
          clientRequestId: 'deepseek-acceptance',
          input: [{ type: 'text', text: prompt }],
          budget: {
            maxSteps: 2,
            maxModelAttempts: 2,
            maxToolCalls: 1,
            maxInputTokens: 2048,
            maxOutputTokens: 256,
            timeoutMs,
          },
        }),
      )
      return { threadId: thread.threadId, turnId }
    },
    async terminal(
      target: { threadId: string; turnId: string },
      timeoutMs = 4000,
    ) {
      const signal = AbortSignal.timeout(timeoutMs)
      for (;;) {
        signal.throwIfAborted()
        const { turn } = requireSuccess(await boot.facade.readTurn(who, target))
        if (
          ['completed', 'failed', 'interrupted', 'cancelled'].includes(
            turn.status,
          )
        )
          return turn
        await Bun.sleep(5)
      }
    },
    async close() {
      revokeCredential()
      const result = await boot.shutdown({
        signal: AbortSignal.timeout(5000),
        deadlineAt: Date.now() + 5000,
      })
      if (result.status !== 'stopped')
        throw new Error('Provider 测试装配未完成排空')
    },
  }
}

export function readDeepSeekAttempts(path: string) {
  const db = new Database(path, { readonly: true })
  try {
    return db
      .query<{ request_json: string; settlement_json: string | null }, []>(
        `SELECT request_json, settlement_json FROM harness_model_attempts
       ORDER BY json_extract(request_json, '$.call.purpose.step'), attempt`,
      )
      .all()
      .map(({ request_json, settlement_json }) => ({
        request: JSON.parse(request_json) as ModelRequestSnapshot,
        settlement:
          settlement_json === null
            ? null
            : (JSON.parse(settlement_json) as ModelAttemptSettlement),
        requestJson: request_json,
      }))
  } finally {
    db.close()
  }
}

/** 本地 SSE 夹具按真实 wire 发送分片、用量和结束标记。 */
export const toolStart = {
  choices: [
    {
      delta: {
        tool_calls: [
          { index: 0, id: 'call-7', function: { arguments: '{"val' } },
        ],
      },
    },
  ],
}
export const toolEnd = {
  choices: [
    {
      delta: {
        tool_calls: [
          { index: 0, function: { name: 'echo-count', arguments: 'ue":7}' } },
        ],
      },
      finish_reason: 'tool_calls',
    },
  ],
}
export const usage = {
  choices: [],
  usage: {
    prompt_tokens: 30,
    completion_tokens: 10,
    prompt_cache_hit_tokens: 5,
  },
}
export const done = 'data: [DONE]\n\n'
export const sseHeaders = {
  'content-type': 'text/event-stream',
  'x-request-id': 'provider-test-1',
}
export const frame = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`
