import { expect, test } from 'bun:test'
import type { TurnExecutionContext } from '@browseros/harness-core-api/execution-context'
import { createScopeRegistry } from '@browseros/harness-core/scopes/scope-registry'
import { credentialRef } from '@browseros/harness-credentials/api'
import { createCredentialResolver } from '@browseros/harness-credentials/service'
import {
  createModelCredentialResolver,
  MODEL_CREDENTIAL_PURPOSE,
} from '../src/factories/resolve-model-credential'

test('相同执行定位重登记也会使旧凭据和在途读取失效', async () => {
  const signal = new AbortController().signal
  const context: TurnExecutionContext = {
    hostEpoch: 'host',
    principal: { profileId: 'profile', subjectId: 'subject' },
    authorization: {
      scopeId: 'policy-scope',
      policyRevision: '1',
      readOnly: true,
    },
    execution: { threadId: 'thread', turnId: 'turn', agentInstanceId: 'agent' },
    budget: {
      accountId: 'budget',
      limits: {
        maxSteps: null,
        maxModelAttempts: null,
        maxToolCalls: null,
        maxInputTokens: null,
        maxOutputTokens: null,
        timeoutMs: null,
        maxConcurrency: null,
        maxArtifactBytes: null,
      },
    },
    deadlineAt: null,
    signal,
    lineage: { type: 'root' },
    resources: { scopeId: 'resource-scope', workspace: null, references: [] },
  }
  const model = {
    providerId: 'provider',
    providerRevision: '1',
    modelId: 'model',
  }
  const binding = {
    hostEpoch: context.hostEpoch,
    principal: context.principal,
    execution: context.execution,
    resourceScopeId: context.resources.scopeId,
  }
  const scopes = createScopeRegistry(context.hostEpoch)
  const entered = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  let reads = 0
  const credentials = createCredentialResolver(context.hostEpoch, async () => {
    if (++reads === 2) {
      entered.resolve()
      await finish.promise
    }
    return { key: 'synthetic-credential', revision: 'source-1' }
  })
  credentials.grant(
    {
      principal: context.principal,
      authorization: context.authorization,
      model,
      purpose: MODEL_CREDENTIAL_PURPOSE,
    },
    credentialRef('TEST_PROVIDER_KEY'),
  )
  const resolve = createModelCredentialResolver(scopes, credentials)
  expect(await resolve(context, model, signal)).toBeNull()
  expect(reads).toBe(0)
  const original = scopes.register(binding)
  const first = await resolve(context, model, signal)
  expect(first?.isCurrent()).toBe(true)
  const waiting = resolve(context, model, signal)
  await entered.promise
  original.dispose()
  const replacement = scopes.register(binding)
  finish.resolve()
  expect(await waiting).toBeNull()
  const current = await resolve(context, model, signal)
  expect(current?.isCurrent()).toBe(true)
  expect(current?.revision).not.toBe(first?.revision)
  expect(first?.isCurrent()).toBe(false)
  // 旧句柄不得撤销后继登记，即使所有可见定位字段相同。
  original.dispose()
  expect(current?.isCurrent()).toBe(true)
  replacement.dispose()
  expect(current?.isCurrent()).toBe(false)
})
