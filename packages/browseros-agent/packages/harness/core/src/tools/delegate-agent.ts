import type {
  ToolInvocationIntent,
  ToolOutput,
} from '@browseros/harness-core-api/ports/tool-executor'
import {
  type TurnBudgetLimits,
  TurnBudgetLimitsSchema,
} from '@browseros/harness-protocol/app/turn'
import { DELEGATE_AGENT } from '../runtime/local-delegation-result'
import type { TurnControllerOwner } from '../runtime/turn-controller'
import { activeToolDispatch, toolBoundaryRejection } from './tool-dispatch'
import { withinToolJsonBytes } from './tool-json'
import type {
  ToolImplementation,
  ToolRegistrationDefinition,
} from './tool-registry'

export { DELEGATE_AGENT }

const resultFields = {
  delegationId: { type: 'string' },
  childThreadId: { type: 'string' },
  childTurnId: { type: 'string' },
  childThroughSeq: { type: 'integer' },
  status: {
    type: 'string',
    enum: ['completed', 'failed', 'cancelled', 'interrupted'],
  },
  summary: { type: 'string' },
  error: {
    oneOf: [
      { type: 'null' },
      {
        type: 'object',
        additionalProperties: false,
        required: ['code', 'message'],
        properties: { code: { type: 'string' }, message: { type: 'string' } },
      },
    ],
  },
  unresolved: { type: 'array', items: { type: 'string' } },
} as const

type Commands = Pick<
  TurnControllerOwner,
  'admitLocalDelegation' | 'collectLocalDelegation'
>
type ChildResult = NonNullable<
  Awaited<ReturnType<Commands['collectLocalDelegation']>>
>
export interface DelegateAgentOptions {
  /** Host 提供子额度，SQLite 仍核对父账户实际剩余。 */
  readonly budget: Readonly<TurnBudgetLimits>
  readonly timeoutMs?: number
}

function reject(intent: ToolInvocationIntent, code: string, message: string) {
  return toolBoundaryRejection(intent, {
    status: 'failed',
    dispatch: 'not-dispatched',
    output: null,
    error: { code, message },
  })
}

function modelFeedback(
  value: ToolOutput['value'],
  maximum: number,
  status: string,
) {
  const full = [{ type: 'text', text: JSON.stringify(value) }] as const
  if (withinToolJsonBytes(full, maximum)) return full
  const brief = [
    { type: 'text', text: `Browser 子执行状态：${status}` },
  ] as const
  return withinToolJsonBytes(brief, maximum) ? brief : []
}

/** 以真实工具封装计量，裁剪时保留子身份、终态与明确的省略标记。 */
export function boundedDelegateAgentOutput(
  result: ChildResult,
  limits: ToolInvocationIntent['limits'],
): ToolOutput | null {
  const { delegation, childThroughSeq, status, error, unresolved } = result
  const { delegationId, childThreadId, childTurnId } = delegation
  const characters = [...result.summary]
  const feedbackLimit = Math.min(
    limits.maxModelContentBytes,
    Math.floor(limits.maxResultBytes / 2),
  )
  for (let length = characters.length; ; length = Math.floor(length / 2)) {
    const value = {
      delegationId,
      childThreadId,
      childTurnId,
      childThroughSeq,
      status,
      error,
      summary: characters.slice(0, length).join(''),
      unresolved:
        length === characters.length
          ? unresolved
          : [...unresolved, '工具结果摘要已按字节上限裁剪'],
    }
    const output = {
      value,
      modelContent: modelFeedback(value, feedbackLimit, status),
      artifactIds: [],
      delegation,
      effects: { coverage: 'unknown' as const, resources: [] },
    }
    if (withinToolJsonBytes(output, limits.maxResultBytes)) return output
    // 子终态已经提交，结果封装太小时也不能把该次派发改报为未知。
    if (length === 0) return null
  }
}

/** 业务参数只成为有序子输入，父身份和预算仍由实际派发和 Host 提供。 */
function delegateTask(intent: ToolInvocationIntent, budget: TurnBudgetLimits) {
  const args = intent.arguments
  if (
    !args ||
    typeof args !== 'object' ||
    Array.isArray(args) ||
    !('agentId' in args) ||
    args.agentId !== 'browser' ||
    !('task' in args) ||
    typeof args.task !== 'string' ||
    !args.task.trim() ||
    !withinToolJsonBytes(args, Math.min(8192, intent.limits.maxArgumentsBytes))
  )
    throw reject(
      intent,
      'delegate-invalid-arguments',
      'Browser 委派需要有效任务及有界输入',
    )
  const input = [
    ...('input' in args
      ? [
          {
            type: 'text' as const,
            text: `业务输入：${JSON.stringify(args.input)}`,
          },
        ]
      : []),
    ...('expectedOutput' in args
      ? [
          {
            type: 'text' as const,
            text: `期望结果字段：${JSON.stringify(args.expectedOutput)}`,
          },
        ]
      : []),
  ]
  return { targetAgentId: args.agentId, task: args.task, input, budget }
}

/** 工具只处理业务参数；父身份和权限来自原 ToolExecutor 派发。 */
export function createDelegateAgentTool(
  options: DelegateAgentOptions,
  commands: () => Commands,
) {
  const budget = TurnBudgetLimitsSchema.parse(options.budget)
  const timeoutMs = options.timeoutMs ?? 60_000
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0)
    throw new Error('委派工具期限无效')
  const definition = {
    toolName: DELEGATE_AGENT,
    revision: '1',
    namespace: 'local-delegation',
    schemaVersion: 1,
    description:
      '将单个独立浏览器任务交给 Browser Agent，等待子执行结束并返回有界结果。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['agentId', 'task'],
      properties: {
        agentId: { type: 'string', const: 'browser' },
        task: { type: 'string' },
        input: { type: 'object', additionalProperties: true },
        expectedOutput: {
          type: 'object',
          additionalProperties: false,
          required: ['fields'],
          properties: { fields: { type: 'array', items: { type: 'string' } } },
        },
      },
    },
    outputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: resultFields,
      required: Object.keys(resultFields),
    },
    effects: ['write'],
    requiredCapabilities: [],
    timeoutMs,
    concurrencyKey: null,
    idempotency: 'none',
  } satisfies Omit<ToolRegistrationDefinition, 'ownerId' | 'scopeId'>

  const implementation: ToolImplementation = {
    reportsDispatch: true,
    async execute(intent, signal) {
      const proof = activeToolDispatch(intent)
      if (
        proof?.snapshot.origin.source !== 'model' ||
        proof.snapshot.origin.lineage.type !== 'root' ||
        intent.context.authorization.readOnly
      )
        throw reject(
          intent,
          'delegate-permission-denied',
          '当前执行无权委派 Browser',
        )
      if (signal.aborted)
        throw toolBoundaryRejection(intent, {
          status: 'cancelled',
          dispatch: 'not-dispatched',
          output: null,
          error: null,
        })
      const task = delegateTask(intent, budget)
      const owner = commands()
      if (!(await proof.revalidate()))
        throw reject(intent, 'delegate-permission-denied', '委派派发授权已失效')
      const admission = await owner.admitLocalDelegation(intent, task)
      if (admission.status === 'rejected')
        throw reject(intent, admission.error.data.code, admission.error.message)
      // 已确认接纳或结果未知都已跨过事务边界。明确拒绝从 authorized 直接结算。
      proof.markEntered()
      const result =
        admission.status === 'unconfirmed'
          ? null
          : await owner.collectLocalDelegation(intent, admission)
      if (!result)
        throw toolBoundaryRejection(intent, {
          status: 'indeterminate',
          dispatch: 'unknown',
          output: null,
          error: {
            code: 'delegate-result-unconfirmed',
            message: '委派结果待核对',
          },
        })
      const { status, error } = result
      const output = boundedDelegateAgentOutput(result, intent.limits)
      if (!output && status === 'completed')
        throw toolBoundaryRejection(intent, {
          status: 'failed',
          dispatch: 'dispatched',
          output: null,
          error: {
            code: 'delegate-result-capacity',
            message: '已结算子结果超出工具返回容量',
          },
        })
      if (output && status === 'completed') return output
      if (status === 'cancelled')
        throw toolBoundaryRejection(intent, {
          status,
          dispatch: 'dispatched',
          output,
          error: null,
        })
      throw toolBoundaryRejection(intent, {
        status: status === 'interrupted' ? 'indeterminate' : 'failed',
        dispatch: 'dispatched',
        output,
        error: error ?? {
          code: 'delegate-interrupted',
          message: '子执行已中断，效果可能待核对',
        },
      })
    },
  }
  return { definition, implementation }
}
