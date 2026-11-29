/** 本地协议对端和真实冒烟共同使用 Native Loop 与只读计数工具。 */
import { Database } from 'bun:sqlite'
import type { ModelRequestSnapshot } from '@browseros/harness-core-api/ports/model'
import type { ModelAttemptSettlement } from '@browseros/harness-core-api/ports/persistence'
import {
  type CredentialSource,
  credentialRef,
} from '@browseros/harness-credentials/api'
import { createCredentialResolver } from '@browseros/harness-credentials/service'
import {
  createDeepSeekModelService,
  type DeepSeekModelOptions,
} from '@browseros/harness-models/service'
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

export async function openDeepSeekLoop(
  path: string,
  composition: 'static' | 'cordis',
  endpoint: Pick<DeepSeekModelOptions, 'baseURL' | 'idleTimeoutMs'> & {
    modelId: string
    credentialSource: CredentialSource
    beforeCredentialCheck?: () => Promise<void> | void
    observability?: Parameters<typeof createCoreBootstrap>[0]['observability']
  },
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
  const grant = () =>
    credentials.grant(
      {
        principal: owner.principal,
        authorization: owner.authorization,
        model,
        purpose: MODEL_CREDENTIAL_PURPOSE,
      },
      deepSeekCredentialRef,
    )
  let credentialGrant = grant()
  const resolveCredential = createModelCredentialResolver(scopes, credentials)
  const service = createDeepSeekModelService({
    baseURL: endpoint.baseURL,
    idleTimeoutMs: endpoint.idleTimeoutMs,
    hostEpoch: host,
    profileId: owner.principal.profileId,
    model,
    adapterRevision: '1',
    contextWindowTokens: 4096,
    maxOutputTokens: 128,
    maxRequestBytes: 16_384,
    maxStreamBytes: 65_536,
    maxParts: 16,
    resolveCredential: endpoint.beforeCredentialCheck
      ? async (context, requested, signal) => {
          await endpoint.beforeCredentialCheck?.()
          return resolveCredential(context, requested, signal)
        }
      : resolveCredential,
  })
  const observed: number[] = []
  const { options } = loopFixture(
    path,
    service,
    false,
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
    core: {
      ...options.core,
      async resolveAdmissionPlan(
        ...input: Parameters<typeof options.core.resolveAdmissionPlan>
      ) {
        const result = await options.core.resolveAdmissionPlan(...input)
        if (!result.ok) return result
        const { configuration } = result.value
        if (configuration.driver.kind !== 'native-loop')
          throw new Error('冒烟装配需要 Native Loop')
        return {
          ok: true as const,
          value: {
            ...result.value,
            configuration: {
              ...configuration,
              driver: { ...configuration.driver, model },
            },
          },
        }
      },
    },
  }
  const boot = await (composition === 'static'
    ? createCoreBootstrap(configuration)
    : createPluginBootstrap(configuration))
  await boot.start()
  const who = caller(host)
  return {
    boot,
    who,
    observed,
    revokeCredential() {
      credentialGrant.revoke()
    },
    regrantCredential() {
      credentialGrant.revoke()
      credentialGrant = grant()
    },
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
      credentialGrant.revoke()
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
