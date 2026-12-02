import {
  assistantProgress,
  driverEvents,
  executionKey,
} from '@browseros/harness-core/drivers/text-progress'
import type {
  DriverExecutionRequest,
  DriverResult,
  ExecutionDriver,
} from '@browseros/harness-core-api/execution-driver'
import type { StdioProcessAdmission } from '@browseros/harness-subprocess/api'
import { type AcpOutcome, acpPrompt, promptAcp } from './client'

type Request = DriverExecutionRequest<'acp'>

interface AcpDriverOptions {
  readonly hostEpoch: string
  readonly nextItemId: () => string
  readonly maxAssistantTextLength: number
  /** 固定引用解析完成后才允许打开当前 Turn 的受控进程。 */
  readonly resolveLaunch: (request: Request) =>
    | {
        readonly lifetime: AbortSignal
        readonly open: (signal: AbortSignal) => StdioProcessAdmission
      }
    | undefined
}

export const ACP_CAPABILITIES = Object.freeze({
  interrupt: true,
  resume: false,
  steer: false,
  approvalBridge: false,
  contextInspection: 'opaque',
} as const)

const interrupted = {
  status: 'interrupted',
  error: null,
  indeterminateInvocationIds: [],
} as const
const cancelled = {
  status: 'cancelled',
  error: null,
  indeterminateInvocationIds: [],
} as const

function failed(code: string): DriverResult {
  const messages: Record<string, string> = {
    'acp-input-capacity': 'ACP 输入超过单轮容量',
    'acp-launch-denied': '当前执行无法启动已接纳的 ACP 配置',
    'acp-budget-exhausted': '当前预算不允许提交 ACP 输入',
    'acp-start-failed': 'ACP 初始化或会话创建失败',
    'acp-stop-reason': 'ACP 未正常完成本轮',
  }
  return {
    status: 'failed',
    error: { code, message: messages[code] ?? 'ACP 执行失败' },
    indeterminateInvocationIds: [],
  }
}

/** 一个已接纳的 Turn 对应一个协议会话和一个直接子进程。 */
export function createAcpDriver(
  options: AcpDriverOptions,
): ExecutionDriver<'acp'> {
  const stopping = new AbortController()
  const active = new Map<
    string,
    { abort: AbortController; finished: Promise<void> }
  >()
  let draining: Promise<void> | undefined

  return Object.freeze<ExecutionDriver<'acp'>>({
    kind: 'acp',
    capabilities: ACP_CAPABILITIES,
    execute(request) {
      const { context } = request
      if (
        context.hostEpoch !== options.hostEpoch ||
        request.configuration.profileId !== context.principal.profileId ||
        request.configuration.driver.kind !== 'acp' ||
        context.lineage.type !== 'root'
      )
        throw new Error('ACP 请求与原执行身份不一致')
      const key = executionKey(context)
      if (stopping.signal.aborted || active.has(key))
        throw new Error('ACP 执行已关闭或重复启动')
      const abort = new AbortController()
      const signal = AbortSignal.any([
        context.signal,
        abort.signal,
        stopping.signal,
      ])
      const events = driverEvents(signal, () => abort.abort())

      async function run(): Promise<DriverResult> {
        if (signal.aborted) return cancelled
        const { maxSteps, maxModelAttempts } = context.budget.limits
        if (maxSteps === 0 || maxModelAttempts === 0)
          return failed('acp-budget-exhausted')
        const prompt = acpPrompt(request.input.input)
        if (!prompt) return failed('acp-input-capacity')
        let launched: StdioProcessAdmission
        try {
          const launch = options.resolveLaunch(request)
          if (!launch || launch.lifetime.aborted)
            return failed('acp-launch-denied')
          launched = launch.open(AbortSignal.any([signal, launch.lifetime]))
        } catch {
          return failed('acp-launch-denied')
        }
        if (launched.status !== 'opened')
          return signal.aborted ? cancelled : failed('acp-launch-denied')
        const { process } = launched
        const progress = assistantProgress(
          events.publish,
          options.nextItemId,
          process.signal,
        )
        const result: AcpOutcome = await promptAcp(
          process,
          prompt,
          options.maxAssistantTextLength,
          progress.append,
        )
        if (signal.aborted) return cancelled
        switch (result.status) {
          case 'completed':
            await progress.complete(result.text)
            return {
              status: 'completed',
              error: null,
              indeterminateInvocationIds: [],
            }
          case 'failed':
            return failed(result.code)
          case 'cancelled':
            return interrupted
          case 'interrupted':
            return interrupted
        }
      }

      const finished = Promise.resolve()
        .then(run)
        .then(
          (result) => {
            events.settle(signal.aborted ? cancelled : result)
            active.delete(key)
          },
          (cause) => {
            // 关闭未获证明时继续保留 owner，并通过 finished 报告未确认退出。
            events.settle(interrupted)
            throw cause
          },
        )
      active.set(key, { abort, finished })
      void finished.catch(() => {})
      return { events: events.events, finished }
    },
    async interrupt(target) {
      const run = active.get(executionKey(target))
      if (!run) return 'not-active'
      run.abort.abort()
      return 'requested'
    },
    dispose() {
      stopping.abort()
      draining ??= Promise.all(
        [...active.values()].map(({ finished }) => finished),
      ).then(() => {})
      return draining
    },
  })
}
