import { JsonRpcResponseError } from '@browseros/harness-client/client'
import {
  sameTask,
  type TaskActions,
  type TaskAnswer,
  type TaskKey,
} from '@browseros/harness-client-ui/background'
import { SignedTurnTextSchema } from '@browseros/harness-protocol/app/common'
import {
  BackgroundDigestSchema,
  BackgroundIdSchema,
} from '@browseros/harness-protocol/app/jobs'
import { HarnessErrorDataSchema } from '@browseros/harness-protocol/rpc/schema'
import { storage } from '@wxt-dev/storage'
import { z } from 'zod'
import type { createBrowserOSHarnessClient } from './harness-connection'
import {
  type HarnessReceiptBinding,
  harnessTextDigest,
  watchSessionRecords,
} from './harness-session-receipt'
import { watchThreadConnection } from './harness-thread-watch-connection'

export type TaskClient = Pick<
  ReturnType<typeof createBrowserOSHarnessClient>,
  'request'
>
const target = z.strictObject({
  threadId: BackgroundIdSchema,
  id: BackgroundIdSchema,
})
const base = { requestId: z.uuidv4(), hostEpoch: z.string().min(1) }
const submission = z.strictObject({
  ...base,
  operation: z.literal('submit'),
  revision: BackgroundDigestSchema,
  choice: BackgroundIdSchema,
  textDigest: BackgroundDigestSchema,
})
const pending = z.discriminatedUnion('operation', [
  submission,
  z.strictObject({ ...base, operation: z.literal('cancel'), target }),
])
type Pending = z.infer<typeof pending>
type Submit = z.infer<typeof submission>
const destination = target.extend({ parent: z.literal(true).exactOptional() })
type Destination = z.infer<typeof destination>
function submitted(value: Destination, message: string) {
  const { parent, ...key } = destination.parse(value)
  return parent
    ? { parent: key, message: '已核对父任务接纳。运行将在出队后关联。' }
    : { accepted: key, message }
}
type Backend = {
  submit: (
    original: Submit,
    text: string,
    signal: AbortSignal,
  ) => Promise<Destination>
  locate: (original: Submit, signal: AbortSignal) => Promise<Destination | null>
  cancel: (target: TaskKey, signal: AbortSignal) => Promise<TaskKey>
  cancelled: (
    target: TaskKey,
    signal: AbortSignal,
  ) => Promise<'cancelling' | 'terminal' | 'active'>
}
function refused(error: unknown) {
  if (!(error instanceof JsonRpcResponseError)) return false
  const code = HarnessErrorDataSchema.safeParse(error.data).data?.code
  return (
    code === 'PERMISSION_DENIED' ||
    code === 'REQUEST_ID_CONFLICT' ||
    code === 'RESOURCE_EXHAUSTED' ||
    code === 'CAPABILITY_UNSUPPORTED'
  )
}
const busy = { message: '另一面板已处理或正在核对，请以当前记录为准。' }
const unknown = { message: '未收到确认。只可核对原请求，不会自动重发。' }

/** WXT 会话存储只保留原定位和摘要。Web Lock 覆盖登记、唯一一次发送和回执落定。 */
export function taskActions(
  kind: 'jobs' | 'workflow',
  binding: HarnessReceiptBinding,
  connected: AbortSignal,
  backend: Backend,
) {
  const { profileId, subjectId, hostEpoch } = binding
  const key =
    `session:harness.background.${kind}.${JSON.stringify([profileId, subjectId])}` as const
  const peerKey =
    `session:harness.background.${kind === 'jobs' ? 'workflow' : 'jobs'}.${JSON.stringify([profileId, subjectId])}` as const
  const lockKey = `harness.background.action.${JSON.stringify([profileId, subjectId])}`
  const identity = JSON.stringify([profileId, subjectId, hostEpoch])
  const selectionKey = `harness.selected.${JSON.stringify([kind, profileId, subjectId, hostEpoch])}`
  let missing: string | undefined
  async function read() {
    const stored = await storage.getItem<unknown>(key)
    return stored == null ? null : pending.parse(stored)
  }
  async function locked(
    run: (previous: Pending | null, signal: AbortSignal) => Promise<TaskAnswer>,
    waitForReceipt = false,
  ): Promise<TaskAnswer> {
    const signal = AbortSignal.any([connected, AbortSignal.timeout(10000)])
    try {
      signal.throwIfAborted()
      return await navigator.locks.request(
        lockKey,
        // 写请求不排队。显式只读核对可以等前一面板落定后再检查原键。
        waitForReceipt ? { signal } : { ifAvailable: true },
        async (lock) => {
          if (!lock) return busy
          const previous = await read()
          signal.throwIfAborted()
          return run(previous, signal)
        },
      )
    } catch {
      return { message: '未能核实本页记录，请重新连接并检查原任务。' }
    }
  }
  async function send(
    record: Pending,
    signal: AbortSignal,
    invoke: () => Promise<Destination>,
  ) {
    signal.throwIfAborted()
    await storage.setItem(key, pending.parse(record))
    try {
      signal.throwIfAborted()
      const received = await invoke()
      const accepted =
        record.operation === 'submit'
          ? destination.parse(received)
          : target.parse(received)
      signal.throwIfAborted()
      if (record.operation === 'cancel' && !sameTask(accepted, record.target))
        return unknown
      await storage.removeItem(key)
      return record.operation === 'submit'
        ? {
            ...submitted(accepted, '已接纳。实际进度以持久记录为准。'),
            clearDraft: true,
          }
        : { accepted, message: '已收到取消调用回执，请核对实际终态。' }
    } catch (error) {
      if (!signal.aborted && refused(error)) {
        await storage.removeItem(key)
        return {
          message: '未获准操作，或配置、容量、原请求有冲突。请刷新核对。',
        }
      }
      return unknown
    }
  }
  const actions: TaskActions = {
    watch(notify) {
      return watchSessionRecords(
        key,
        async () => {
          try {
            const row = await read()
            return row && { operation: row.operation, requestId: row.requestId }
          } catch {
            return 'blocked' as const
          }
        },
        notify,
      ).unwatch
    },
    submit({ revision, choice, text }) {
      return locked(async (previous, signal) => {
        if (previous) return busy
        const original = submission.parse({
          operation: 'submit',
          requestId: crypto.randomUUID(),
          hostEpoch,
          revision,
          choice,
          textDigest: await harnessTextDigest(SignedTurnTextSchema.parse(text)),
        })
        return send(original, signal, () =>
          backend.submit(original, text, signal),
        )
      })
    },
    cancel(address) {
      return locked(async (previous, signal) => {
        if (previous) return busy
        // 父 Job 和排队运行共用一条原根。跨页未确认时，另一入口也只能回到原界面核对。
        const peer = await storage.getItem<unknown>(peerKey)
        if (peer != null) {
          const other = pending.parse(peer)
          if (
            other.operation === 'cancel' &&
            other.target.threadId === address.threadId
          )
            return {
              message: '另一目录有该任务待核对的取消请求，请先核对原取消。',
            }
        }
        const original = {
          operation: 'cancel' as const,
          requestId: crypto.randomUUID(),
          hostEpoch,
          target: target.parse(address),
        }
        return send(original, signal, () =>
          backend.cancel(original.target, signal),
        )
      })
    },
    verify(expected) {
      return locked(async (record, signal) => {
        missing = undefined
        if (
          !record ||
          record.requestId !== expected.requestId ||
          record.operation !== expected.operation
        )
          return busy
        if (record.operation === 'submit') {
          const accepted = await backend.locate(record, signal)
          signal.throwIfAborted()
          if (!accepted) {
            missing = record.requestId
            return {
              notFound: true,
              message: '未查到原接纳，不能据此断言未执行。',
            }
          }
          const verified = submitted(accepted, '已核对原接纳记录。')
          await storage.removeItem(key)
          return verified
        }
        const state = await backend.cancelled(record.target, signal)
        signal.throwIfAborted()
        if (state === 'active')
          return {
            accepted: record.target,
            message: '尚未见到取消或终态证据，请稍后再次核对原任务。',
          }
        await storage.removeItem(key)
        return {
          accepted: record.target,
          message:
            state === 'terminal'
              ? '原执行已结算，无法证明本次取消是否生效。'
              : '原执行正在取消，无法确认由哪次请求触发。',
        }
      }, true)
    },
    dismiss(expected) {
      return locked(async (record) => {
        if (
          record?.operation !== 'submit' ||
          record.requestId !== expected.requestId ||
          record.requestId !== missing
        )
          return busy
        await storage.removeItem(key)
        missing = undefined
        return { message: '已移除本地记录，原任务不会因此停止。' }
      })
    },
  }
  return {
    ...actions,
    identity,
    selection() {
      try {
        return target.parse(
          JSON.parse(sessionStorage.getItem(selectionKey) ?? 'null'),
        )
      } catch {
        return null
      }
    },
    remember(value: TaskKey | null) {
      try {
        if (value)
          sessionStorage.setItem(
            selectionKey,
            JSON.stringify(target.parse(value)),
          )
        else sessionStorage.removeItem(selectionKey)
      } catch {
        /* 私有页禁用存储时，只保留当前挂载选择。 */
      }
    },
  }
}

export function watchTaskDirectory<T>(
  reader: (
    client: TaskClient,
    binding: HarnessReceiptBinding,
    connected: AbortSignal,
    watching: boolean,
  ) => T,
) {
  return async (
    lifetime: AbortSignal,
    events: {
      ready(channel: T): void
      changed(): void
      offline(reason: string): void
      reconnecting(): void
    },
  ) => {
    const owner = new AbortController()
    const signal = AbortSignal.any([lifetime, owner.signal])
    try {
      await watchThreadConnection(undefined, signal, {
        method: 'jobs/changed',
        subscribe: (client, signal) =>
          client.request('jobs/watch', {}, { signal }),
        ready(client, watching, connected, scope) {
          events.ready(reader(client, scope, connected, watching))
        },
        changed: events.changed,
        reconnecting: events.reconnecting,
        unavailable() {
          owner.abort()
          events.offline('任务中心授权已失效。')
        },
      })
    } catch {
      if (!signal.aborted)
        events.offline(
          '原生任务暂时无法连接，请核对授权、Host 版本及连接占用。',
        )
    } finally {
      owner.abort()
    }
  }
}
