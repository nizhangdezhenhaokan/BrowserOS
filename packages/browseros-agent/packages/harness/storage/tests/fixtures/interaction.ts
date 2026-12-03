import type { RuntimeFacade } from '@browseros/harness-core-api/runtime-facade'
import {
  ASK_USER_QUESTION,
  type QuestionPrompt,
} from '@browseros/harness-protocol/domain/question'
import { createReadCurrentToolPolicy } from '../../../boot/src/factories/read-current-tool-policy'
import type {
  HostControlPlaneContext,
  HostLifecycle,
  HostRuntimeOptions,
} from '../../../boot/src/lifecycle/host-runtime'
import { caller, requireSuccess, scope } from './core-sqlite-harness'
import { loopFixture, modelFixture } from './native-loop'

const prompt = {
  question: '请选择交付形式',
  options: [
    { optionId: 'summary', label: '摘要' },
    { optionId: 'report', label: '报告' },
  ],
} satisfies QuestionPrompt

export function interactionFixture(
  path: string,
  epoch: string,
  settings: {
    readonly reading?: { allowed: boolean }
    readonly answering?: { allowed: boolean }
    readonly canAsk?: () => boolean
    readonly timeoutMs?: number
    readonly readOnly?: boolean
    readonly maxTools?: number
    readonly beforeStep?: NonNullable<
      Parameters<typeof modelFixture>[0]
    >['beforeStep']
  } = {},
) {
  const model = modelFixture({
    finalStep: 2,
    toolName: ASK_USER_QUESTION,
    argumentsText: () => JSON.stringify(prompt),
    ...(settings.beforeStep ? { beforeStep: settings.beforeStep } : {}),
  })
  const { options, scopes } = loopFixture(
    path,
    model,
    false,
    undefined,
    epoch,
    'static',
    undefined,
    undefined,
    undefined,
    (base) =>
      async (...args) => {
        const setup = await base(...args)
        return {
          ...setup,
          assembly: {
            ...setup.assembly,
            limits: {
              ...setup.assembly.limits,
              maxTools: settings.maxTools ?? 2,
            },
          },
          toolLimits: { ...setup.toolLimits, maxArgumentsBytes: 1024 },
        }
      },
  )
  const who = caller(epoch)
  const readQuestionPolicy = createReadCurrentToolPolicy({
    hostEpoch: epoch,
    scopes,
    now: options.core.clock.now,
    async readOwnerPolicy(_live, request) {
      return {
        binding: request.binding,
        policyRevision: request.intent.context.authorization.policyRevision,
        active: true,
        expiresAt: null,
        limits: { readOnly: false, effects: ['write'], capabilities: [] },
        resourceGrants: [],
        approval: null,
      }
    },
  })
  return {
    who,
    model,
    prompt,
    options: {
      ...options,
      interaction: {
        scopes,
        canAsk: settings.canAsk ?? (() => true),
        timeoutMs: settings.timeoutMs ?? 5000,
        async resolveScope(incoming, _target, operation) {
          if (
            incoming.principal.profileId !== who.principal.profileId ||
            incoming.principal.subjectId !== who.principal.subjectId ||
            (operation === 'answer'
              ? settings.answering?.allowed === false
              : settings.reading?.allowed === false)
          )
            return null
          return operation === 'read'
            ? scope(epoch, 'read')
            : scope(epoch, 'write')
        },
      },
      core: {
        ...options.core,
        async resolveAdmissionPlan(...args) {
          const admission = await options.core.resolveAdmissionPlan(...args)
          if (!admission.ok) return admission
          const { value } = admission
          return {
            ok: true,
            value: {
              ...value,
              authorization: {
                ...value.authorization,
                readOnly: settings.readOnly ?? false,
              },
            },
          }
        },
      },
      tools: {
        ...options.tools,
        readCurrent: (request) =>
          request.intent.descriptor.reference.toolName === ASK_USER_QUESTION
            ? readQuestionPolicy(request)
            : options.tools.readCurrent(request),
      },
    } satisfies HostRuntimeOptions['bootstrap'],
  }
}

export async function waitForInteraction<T>(read: () => Promise<T | null>) {
  const deadline = performance.now() + 5000
  do {
    const result = await read()
    if (result !== null) return result
    await Bun.sleep(5)
  } while (performance.now() < deadline)
  throw new Error('未观察到预期的问答或原 Turn 状态')
}

export async function createInteractionHost(
  createHost: (options: HostRuntimeOptions) => Promise<HostLifecycle>,
  bootstrap: HostRuntimeOptions['bootstrap'],
) {
  const control = Promise.withResolvers<HostControlPlaneContext>()
  const host = await createHost({
    bootstrap,
    startupRollbackTimeoutMs: 5_000,
    controlPlane: {
      async start(context) {
        control.resolve(context)
      },
      async close() {},
    },
  })
  return { host, control: control.promise }
}

export async function startInteractionTurn(
  facade: Pick<RuntimeFacade, 'createThread' | 'startTurn'>,
  who: ReturnType<typeof caller>,
) {
  const { thread } = requireSuccess(await facade.createThread(who, {}))
  const { threadId } = thread
  const { turnId } = requireSuccess(
    await facade.startTurn(who, {
      threadId,
      clientRequestId: 'interaction-turn',
      input: [{ type: 'text', text: '先询问交付形式' }],
      budget: { maxSteps: 2, maxModelAttempts: 2, maxToolCalls: 1 },
    }),
  )
  return { threadId, turnId }
}

export function interactionShutdown() {
  return { signal: AbortSignal.timeout(5000), deadlineAt: Date.now() + 5000 }
}
