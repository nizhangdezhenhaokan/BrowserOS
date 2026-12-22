import {
  sameTask,
  type TaskCenterWatch,
  type TaskKey,
  type TaskWatch,
  verifyWorkflow,
  type WorkflowReader,
  workflowKey,
} from '@browseros/harness-client-ui/background'
import {
  isFinalWorkflow,
  type SignedWorkflowReceipt,
  WorkflowChoiceSchema,
} from '@browseros/harness-protocol/app/workflow'
import { bindDiagnostics } from './harness-diagnostics'
import { harnessJobReader } from './harness-jobs'
import type { HarnessReceiptBinding } from './harness-session-receipt'
import {
  type TaskClient,
  taskActions,
  watchTaskDirectory,
} from './harness-task-actions'
import { checkedThreadRead } from './harness-thread-watch-connection'

function address({ threadId, id }: TaskKey) {
  return { threadId, workflowRunId: id }
}
function receipt(
  row: SignedWorkflowReceipt,
  original: { revision: string; requestId: string; choice: string },
) {
  const { revision, requestId, choice } = original
  const prefix = row.mode === 'queue' ? 'parent' : 'flow'
  if (
    row.revision !== revision ||
    row.requestId !== requestId ||
    row.choice !== choice ||
    row.threadId !== `${prefix}.${revision}.${requestId}`
  )
    throw Error('工作流原接纳不匹配')
  return row.mode === 'queue'
    ? { threadId: row.threadId, id: row.jobId, parent: true as const }
    : workflowKey(row)
}
export function harnessWorkflowReader(
  client: TaskClient,
  binding: HarnessReceiptBinding,
  connected: AbortSignal,
  watching: boolean,
): WorkflowReader {
  const read = async (key: TaskKey, signal: AbortSignal) =>
    client.request('workflow/read', address(key), { signal })
  return {
    inspection: bindDiagnostics(client, binding, connected),
    ...taskActions('workflow', binding, connected, {
      async submit(original, text, signal) {
        const { requestId, revision } = original
        const choice = WorkflowChoiceSchema.parse(original.choice)
        return receipt(
          await client.request(
            'workflow/submit',
            { requestId, revision, choice, text },
            { signal },
          ),
          original,
        )
      },
      async locate(original, signal) {
        const { requestId, revision, textDigest } = original
        const choice = WorkflowChoiceSchema.parse(original.choice)
        const found = await client.request(
          'workflow/admission/read',
          { requestId, revision, choice, textDigest },
          { signal },
        )
        return found.receipt ? receipt(found.receipt, original) : null
      },
      async cancel(key, signal) {
        const result = await client.request('workflow/cancel', address(key), {
          signal,
        })
        if (!sameTask(workflowKey(result), key)) throw Error('原取消目标已变化')
        return key
      },
      async cancelled(key, signal) {
        const { run, cancelRequested } = verifyWorkflow(
          key,
          null,
          await read(key, signal),
        )
        return isFinalWorkflow(run.status)
          ? 'terminal'
          : cancelRequested || run.status === 'cancelling'
            ? 'cancelling'
            : 'active'
      },
    }),
    watching,
    list(cursor, signal) {
      return checkedThreadRead(connected, signal, async (inner) => {
        const { items, nextCursor, ...config } = await client.request(
          'workflow/list',
          cursor ? { cursor } : {},
          { signal: inner },
        )
        return { items, nextCursor, config }
      })
    },
    detail(key, previous, signal) {
      return checkedThreadRead(connected, signal, async (inner) =>
        verifyWorkflow(key, previous, await read(key, inner)),
      )
    },
  }
}
/** 切换目录时转交本页已认证连接。切出后本次读写失效，不让旧面板继续提交。 */
const watchCenter = watchTaskDirectory(
  (client, binding, connected, watching) => (signal: AbortSignal) => {
    const live = AbortSignal.any([signal, connected])
    return {
      jobs: harnessJobReader(client, binding, live, watching),
      workflow: harnessWorkflowReader(client, binding, live, watching),
    }
  },
)
type Ready = Parameters<Parameters<typeof watchCenter>[1]['ready']>[0]
type Events = Parameters<typeof watchCenter>[1]
export function createHarnessTaskCenter(start = watchCenter): TaskCenterWatch {
  let channel: AbortController | undefined,
    reader: Ready | undefined,
    subscriber: Events | undefined
  function open() {
    const controller = new AbortController()
    channel = controller
    const live = () => channel === controller
    void start(controller.signal, {
      ready(value) {
        if (live()) {
          reader = value
          subscriber?.ready(value)
        }
      },
      changed() {
        if (live()) subscriber?.changed()
      },
      reconnecting() {
        if (live()) {
          reader = undefined
          subscriber?.reconnecting()
        }
      },
      offline(message) {
        if (live()) {
          reader = undefined
          subscriber?.offline(message)
        }
      },
    }).finally(() => {
      if (live()) {
        channel = undefined
        reader = undefined
      }
    })
  }
  function select<K extends keyof TaskCenterWatch>(
    kind: K,
  ): TaskWatch<ReturnType<Ready>[K]> {
    return async (signal, events) => {
      if (signal.aborted) return
      if (subscriber) throw Error('本页已有任务视图')
      const active: Events = {
        ...events,
        ready: (factory) => events.ready(factory(signal)[kind]),
      }
      subscriber = active
      signal.addEventListener(
        'abort',
        () => {
          if (subscriber !== active) return
          subscriber = undefined
          queueMicrotask(() => {
            if (!subscriber) {
              channel?.abort()
              channel = undefined
              reader = undefined
            }
          })
        },
        { once: true },
      )
      if (reader) active.ready(reader)
      if (!channel) open()
    }
  }
  return { jobs: select('jobs'), workflow: select('workflow') }
}
