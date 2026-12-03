import type {
  ToolExecutionRequest,
  ToolExecutionResult,
  ToolExecutor,
  ToolInvocationSnapshot,
  ToolRun,
} from '@browseros/harness-core-api/ports/tool-executor'
import { awaitRunExit } from '../runtime/run-exit'
import { sameToolData } from './tool-json'

type Binding = Pick<ToolInvocationSnapshot, 'invocationId' | 'origin' | 'tool'>
type RunFailure = { readonly cause: unknown }

export function matchesBinding(actual: Binding, binding: Binding): boolean {
  return (
    actual.invocationId === binding.invocationId &&
    sameToolData(actual.origin, binding.origin) &&
    sameToolData(actual.tool, binding.tool)
  )
}

/** 保留结果和流错误两条证据。发现协议异常仍排空原句柄。 */
async function drainToolRun(run: ToolRun, binding: Binding, abort: () => void) {
  let result: ToolExecutionResult | null = null
  let streamFailure: RunFailure | null = null
  let dispatched = false
  const invalid = (cause: unknown) => {
    streamFailure ??= { cause }
    abort()
  }
  try {
    for await (const event of run.events) {
      if (result !== null) {
        invalid(new Error('工具结算必须是唯一的流尾事件'))
        continue
      }
      if (event.type === 'settled') {
        if (
          event.result.status === 'recorded' &&
          !('output' in event.result.snapshot)
        ) {
          invalid(new Error('工具结算需要已提交的终态'))
          continue
        }
        const actual =
          event.result.status === 'recorded'
            ? event.result.snapshot
            : event.result
        if (matchesBinding(actual, binding)) result = event.result
        else invalid(new Error('工具结算与原调用不一致'))
      } else if (event.type === 'snapshot') {
        if (!matchesBinding(event.snapshot, binding))
          invalid(new Error('工具进展与原调用不一致'))
        else if (event.snapshot.status === 'dispatched') dispatched = true
      } else {
        if (
          event.type !== 'approval-required' ||
          event.approval.invocationId !== binding.invocationId
        )
          invalid(new Error('工具审批与原调用不一致'))
      }
    }
    if (result === null) invalid(new Error('工具流缺少结算'))
  } catch (cause) {
    invalid(cause)
  }
  return { result, streamFailure, dispatched }
}

/** 同时观察事件和 finished。先到的失败请求停止本调用，仍等待另一条通道。 */
export async function observeTool(
  executor: Pick<ToolExecutor, 'execute'>,
  request: ToolExecutionRequest,
  binding: Binding,
  controller: AbortController,
) {
  let run: ToolRun
  try {
    run = executor.execute(request)
  } catch (cause) {
    return {
      result: null,
      streamFailure: { cause },
      exitFailure: null,
      dispatched: false,
    }
  }
  const abort = () => controller.abort()
  const exit = awaitRunExit(() => run.finished).then(
    () => null,
    (cause: unknown) => {
      abort()
      return { cause }
    },
  )
  const [stream, exitFailure] = await Promise.all([
    drainToolRun(run, binding, abort),
    exit,
  ])
  return { ...stream, exitFailure }
}
