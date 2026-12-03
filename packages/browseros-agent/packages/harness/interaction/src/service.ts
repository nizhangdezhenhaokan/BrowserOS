import { isDeepStrictEqual } from 'node:util'
import type {
  QuestionBinding,
  QuestionClosure,
} from '@browseros/harness-core-api/ports/interaction'
import type {
  HarnessPersistence,
  PersistenceScope,
} from '@browseros/harness-core-api/ports/persistence'
import type { RuntimeResult } from '@browseros/harness-core-api/runtime-facade'
import {
  type QuestionAnswer,
  QuestionAnswerSchema,
  type QuestionReceipt,
  type QuestionTarget,
  QuestionTargetSchema,
  type QuestionTurnTarget,
  QuestionTurnTargetSchema,
} from '@browseros/harness-protocol/domain/question'
import type { HarnessErrorCode } from '@browseros/harness-protocol/rpc/errors'
import { JsonValueSchema } from '@browseros/harness-protocol/rpc/schema'
import type {
  InteractionAccess,
  InteractionCaller,
  InteractionService,
} from './api'

type WriteScope = Extract<PersistenceScope, { access: 'write' }>

type WaitResult =
  | { readonly status: 'answered'; readonly receipt: QuestionReceipt }
  | { readonly status: QuestionClosure }

interface QuestionWaiter {
  readonly scope: WriteScope
  readonly target: QuestionTarget
  readonly current: () => boolean
  wake: ReturnType<typeof Promise.withResolvers<void>>
}

class InteractionError extends Error {
  constructor(
    readonly code: Exclude<HarnessErrorCode, 'CURSOR_EXPIRED'>,
    message: string,
    readonly retryable = false,
  ) {
    super(message)
  }
}

function stale() {
  return new InteractionError('STALE_RESOURCE', '问题已失效或答复版本已变更')
}

function unavailable() {
  return new InteractionError(
    'HOST_UNAVAILABLE',
    'Interaction 当前不可用',
    true,
  )
}

function originalReceipt(
  answer: QuestionReceipt | null | undefined,
  input: QuestionAnswer,
) {
  return answer?.requestId === input.requestId &&
    answer.optionId === input.optionId &&
    answer.revision === input.expectedRevision + 1
    ? answer
    : null
}

function sameOpening(
  original: QuestionBinding | null,
  expected: QuestionBinding,
) {
  if (!original) return false
  const { snapshot: first, ...identity } = expected
  const { snapshot, ...stored } = original
  return (
    isDeepStrictEqual(stored, identity) &&
    isDeepStrictEqual(
      {
        ...snapshot,
        status: first.status,
        answer: first.answer,
        revision: first.revision,
        updatedAt: first.updatedAt,
      },
      first,
    )
  )
}

function parse<T>(
  schema: {
    safeParse(value: unknown): { success: true; data: T } | { success: false }
  },
  input: unknown,
) {
  const result = schema.safeParse(input)
  if (!result.success)
    throw new InteractionError('CAPABILITY_UNSUPPORTED', '问题请求格式无效')
  return result.data
}

export function createInteractionService(
  options: InteractionAccess & {
    readonly hostEpoch: string
    readonly persistence: HarnessPersistence
    readonly now: () => number
    readonly scheduleDeadline: (at: number, due: () => void) => () => void
  },
) {
  const { hostEpoch, persistence, now, scheduleDeadline } = options
  const resolveScope = options.resolveScope.bind(options)
  const lifetime = new AbortController()
  const { signal } = lifetime
  let accepting = false
  const operations = new Set<Promise<unknown>>()
  const waiters = new Map<string, QuestionWaiter>()

  async function authorize(
    caller: InteractionCaller,
    target: QuestionTurnTarget,
    operation: 'read' | 'answer',
  ) {
    JsonValueSchema.parse(caller)
    const subject = structuredClone(caller)
    if (subject.type !== 'internal' || subject.hostEpoch !== hostEpoch)
      throw new InteractionError(
        'PERMISSION_DENIED',
        '调用者不属于当前可信 Host',
      )
    const scope = await resolveScope(subject, target, operation, signal)
    if (
      !scope ||
      scope.hostEpoch !== hostEpoch ||
      !isDeepStrictEqual(scope.principal, subject.principal) ||
      scope.access !== (operation === 'read' ? 'read' : 'write')
    )
      throw new InteractionError('PERMISSION_DENIED', '问题访问范围未获授权')
    return scope
  }

  function invoke<T>(work: () => Promise<T>): Promise<RuntimeResult<T>> {
    const task = (async () => {
      try {
        if (!accepting) throw unavailable()
        return { ok: true, value: await work() } as const
      } catch (cause) {
        const error = cause instanceof InteractionError ? cause : unavailable()
        return {
          ok: false,
          error: {
            message: error.message,
            data: { code: error.code, retryable: error.retryable },
          },
        } as const
      }
    })()
    operations.add(task)
    void task.then(() => operations.delete(task))
    return task
  }

  async function read(
    scope: PersistenceScope,
    target: QuestionTarget,
    readSignal?: AbortSignal,
  ) {
    return persistence.read(
      scope,
      async (view) => {
        if (!view.questions) throw unavailable()
        return view.questions.read(target)
      },
      readSignal && { signal: readSignal },
    )
  }

  function matchingWaiter(scope: PersistenceScope, target: QuestionTarget) {
    const waiting = waiters.get(target.questionId)
    return waiting &&
      isDeepStrictEqual(waiting.target, target) &&
      isDeepStrictEqual(waiting.scope.principal, scope.principal)
      ? waiting
      : undefined
  }

  async function recordAnswer(scope: WriteScope, request: QuestionAnswer) {
    const { threadId, turnId, questionId } = request
    const target = { threadId, turnId, questionId }
    const waiter = matchingWaiter(scope, target)
    const result = await persistence.write(
      scope,
      async (tx) => {
        const current = await tx.questions?.read(target)
        if (!current) throw stale()
        // 原答复幂等读取也适用于已经退出的 Turn。
        if (current.snapshot.status === 'pending' && !waiter?.current())
          throw stale()
        if (!tx.writeQuestions) throw unavailable()
        const answered = await tx.writeQuestions.answer(request)
        if (answered === 'conflict')
          throw new InteractionError(
            'REQUEST_ID_CONFLICT',
            '答复请求键已绑定其他答案或版本',
          )
        if (answered === 'invalid')
          throw new InteractionError(
            'CAPABILITY_UNSUPPORTED',
            '选项不属于原问题',
          )
        if (!answered?.answer) throw stale()
        return { action: 'commit', value: answered.answer }
      },
      { signal, priority: 'control' },
    )
    if (result.status === 'failed') throw result.cause
    // 通知只提示原 waiter 检查持久事实，也覆盖提交回执丢失。
    waiter?.wake.resolve()
    if (result.status === 'committed') return result.value
    if (result.status === 'indeterminate') {
      const original = await read(scope, target).catch(() => null)
      const receipt = originalReceipt(original?.snapshot.answer, request)
      if (receipt) return receipt
      throw new InteractionError(
        'RESULT_INDETERMINATE',
        '答复提交待核对原问题',
        true,
      )
    }
    throw unavailable()
  }

  const service = Object.freeze<InteractionService>({
    pending: (caller, input) =>
      invoke(async () => {
        const target = parse(QuestionTurnTargetSchema, input)
        const scope = await authorize(caller, target, 'read')
        const question = await persistence.read(
          scope,
          (view) => view.questions?.pending(target) ?? Promise.resolve(null),
          { signal },
        )
        return question && now() < question.expiresAt ? question : null
      }),
    read: (caller, input) =>
      invoke(async () => {
        const target = parse(QuestionTargetSchema, input)
        const scope = await authorize(caller, target, 'read')
        const binding = await read(scope, target, signal)
        if (!binding) throw stale()
        return binding.snapshot
      }),
    answer: (caller, input) =>
      invoke(async () => {
        const request = parse(QuestionAnswerSchema, input)
        const scope = await authorize(
          caller,
          { threadId: request.threadId, turnId: request.turnId },
          'answer',
        )
        if (scope.access !== 'write') throw unavailable()
        return recordAnswer(scope, request)
      }),
  })

  async function open(
    binding: QuestionBinding,
    waiter: QuestionWaiter,
    activeSignal: AbortSignal,
  ) {
    const { scope, current, target } = waiter
    const result = await persistence.write(
      scope,
      async (tx) => {
        if (!current() || !tx.writeQuestions)
          return { action: 'rollback', value: false }
        const inserted = await tx.writeQuestions.open(binding)
        return { action: inserted ? 'commit' : 'rollback', value: inserted }
      },
      { signal: activeSignal },
    )
    if (result.status === 'indeterminate')
      return sameOpening(await read(scope, target).catch(() => null), binding)
    return result.status === 'committed' && result.value
  }

  async function waitForAnswer(
    waiter: QuestionWaiter,
    activeSignal: AbortSignal,
  ) {
    const { current, target } = waiter
    const readScope = { ...waiter.scope, access: 'read' as const }
    while (current()) {
      const persisted = await read(readScope, target, activeSignal).catch(
        (cause: unknown) => {
          if (!activeSignal.aborted) throw cause
          return null
        },
      )
      if (!current() || !persisted) break
      if (persisted.snapshot.answer) return persisted.snapshot.answer
      if (persisted.snapshot.status !== 'pending') break
      await waiter.wake.promise
      waiter.wake = Promise.withResolvers<void>()
    }
    return null
  }

  function closeReason(
    expiresAt: number,
    activeSignal: AbortSignal,
  ): QuestionClosure {
    if (now() >= expiresAt) return 'expired'
    return activeSignal.aborted ? 'cancelled' : 'interrupted'
  }

  /** 等待期间释放数据库连接，由原 ToolRun 持有实际退出责任。 */
  async function ask(
    binding: QuestionBinding,
    scope: WriteScope,
    isLive: () => boolean,
    ownerSignal: AbortSignal,
  ): Promise<WaitResult> {
    const activeSignal = AbortSignal.any([signal, ownerSignal])
    const { threadId, turnId, questionId, expiresAt } = binding.snapshot
    const target = { threadId, turnId, questionId }
    const current = () =>
      accepting && !activeSignal.aborted && now() < expiresAt && isLive()
    if (!current()) return { status: 'cancelled' }
    const waiter = {
      scope,
      target,
      current,
      wake: Promise.withResolvers<void>(),
    }
    if (waiters.has(questionId)) throw new Error('原问题已经有等待者')
    waiters.set(questionId, waiter)
    const onWake = () => waiter.wake.resolve()
    activeSignal.addEventListener('abort', onWake, { once: true })
    let releaseTimer: (() => void) | undefined
    let opened = false
    let answered = false
    try {
      releaseTimer = scheduleDeadline(expiresAt, onWake)
      opened = await open(binding, waiter, activeSignal)
      const receipt = opened ? await waitForAnswer(waiter, activeSignal) : null
      answered = receipt !== null
      return receipt
        ? { status: 'answered', receipt }
        : { status: closeReason(expiresAt, activeSignal) }
    } finally {
      releaseTimer?.()
      activeSignal.removeEventListener('abort', onWake)
      waiters.delete(questionId)
      if (opened && !answered) {
        const reason = closeReason(expiresAt, activeSignal)
        // 已答复的记录保持原凭据。终态事务还会核对遗留的待答项。
        await persistence.write(
          scope,
          async (tx) => {
            await tx.writeQuestions?.close(target, reason)
            return { action: 'commit', value: null }
          },
          { priority: 'control' },
        )
      }
    }
  }

  return {
    service,
    ask,
    start() {
      if (!signal.aborted) accepting = true
    },
    stop() {
      accepting = false
      lifetime.abort()
    },
    async drain() {
      await Promise.all(operations)
    },
  }
}
