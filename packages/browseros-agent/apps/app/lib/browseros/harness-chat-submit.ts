import { JsonRpcResponseError } from '@browseros/harness-client/client'
import type {
  ChatCreateResult,
  ChatRecord,
  ChatSubmitChannel,
  ChatSubmitResult,
} from '@browseros/harness-client-ui/thread-history'
import {
  ChatTurnAdmissionParamsSchema,
  ChatTurnStartParamsSchema,
  isChatThread,
  matchesChatReceipt,
  sameChatRequest,
} from '@browseros/harness-protocol/app/chat-turn'
import type { Thread } from '@browseros/harness-protocol/app/thread'
import { TurnStartResultSchema } from '@browseros/harness-protocol/app/turn'
import { HARNESS_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import { HarnessErrorDataSchema } from '@browseros/harness-protocol/rpc/schema'
import { storage } from '@wxt-dev/storage'
import { z } from 'zod'
import type { createBrowserOSHarnessClient } from './harness-connection'
import { bindPresetReads } from './harness-preset'
import {
  type HarnessReceiptBinding,
  harnessTextDigest,
  watchSessionRecords,
} from './harness-session-receipt'
import { unsupportedHarnessCapability } from './harness-subscription'

type Client = Pick<ReturnType<typeof createBrowserOSHarnessClient>, 'request'>
const recordSchema = z
  .strictObject({
    request: ChatTurnAdmissionParamsSchema,
    receipt: TurnStartResultSchema.nullable(),
  })
  .refine(
    ({ request, receipt }) => !receipt || matchesChatReceipt(request, receipt),
  )

function refusal(error: unknown) {
  if (unsupportedHarnessCapability(error)) return 'unsupported'
  if (!(error instanceof JsonRpcResponseError)) return
  switch (HarnessErrorDataSchema.safeParse(error.data).data?.code) {
    case HARNESS_ERROR_CODES.PERMISSION_DENIED:
      return 'denied'
    case HARNESS_ERROR_CODES.STALE_RESOURCE:
    case HARNESS_ERROR_CODES.TURN_ALREADY_ACTIVE:
    case HARNESS_ERROR_CODES.REQUEST_ID_CONFLICT:
      return 'conflict'
  }
}

// 创建和发送是两个独立手势。未收到创建回执时只能回到目录核实，不能重建或自动发送。
export async function createHarnessChat(
  client: Client,
  binding: HarnessReceiptBinding,
  lifetime: AbortSignal,
): Promise<ChatCreateResult> {
  const signal = AbortSignal.any([lifetime, AbortSignal.timeout(10_000)])
  try {
    signal.throwIfAborted()
    const snapshot = await client.request(
      'chat/turn/thread/create',
      {},
      { signal },
    )
    signal.throwIfAborted()
    if (snapshot.thread.profileId !== binding.profileId) return 'unknown'
    return snapshot
  } catch (error) {
    return refusal(error) ?? 'unknown'
  }
}

/** 普通文本只借用原生正文的本代签名连接。观察恢复不会重发创建或提交。 */
export function bindChatSubmit(
  client: Client,
  binding: HarnessReceiptBinding,
  thread: Thread,
  lifetime: AbortSignal,
): ChatSubmitChannel | undefined {
  if (
    !isChatThread(thread) ||
    thread.archived ||
    thread.profileId !== binding.profileId
  )
    return
  const { threadId } = thread
  const id = JSON.stringify([
    binding.profileId,
    binding.subjectId,
    binding.hostEpoch,
    threadId,
  ])
  const key = `session:harness.chat.turn.${id}` as const

  // 查无记录只对本连接、本次核对的原请求有效。核对资格不写入跨页存储。
  let notFound: ChatRecord['request'] | undefined
  async function read() {
    const stored = await storage.getItem<unknown>(key)
    if (stored == null) return null
    const record = recordSchema.parse(stored)
    if (record.request.threadId !== threadId)
      throw new Error('原生对话登记不匹配')
    return record
  }
  async function exclusively(
    work: (
      record: ChatRecord | null,
      signal: AbortSignal,
    ) => Promise<ChatSubmitResult>,
  ): Promise<ChatSubmitResult> {
    const signal = AbortSignal.any([lifetime, AbortSignal.timeout(10_000)])
    try {
      signal.throwIfAborted()
      return await navigator.locks.request(
        key,
        { ifAvailable: true },
        async (lock) => {
          if (!lock) return 'busy' as const
          const current = await read()
          signal.throwIfAborted()
          return work(current, signal)
        },
      )
    } catch {
      return 'unavailable'
    }
  }
  async function accept(
    request: ChatRecord['request'],
    receipt: NonNullable<ChatRecord['receipt']>,
  ): Promise<ChatSubmitResult> {
    if (!matchesChatReceipt(request, receipt)) return 'pending'
    await storage.setItem(key, { request, receipt })
    return { request, receipt }
  }
  return {
    id,
    ...bindPresetReads(client, lifetime),
    watch(notify) {
      const subscription = watchSessionRecords(
        key,
        () => read().catch(() => 'unavailable' as const),
        notify,
      )
      return subscription.unwatch
    },
    submit({ text, expectedThroughSeq, clientRequestId, selection }) {
      return exclusively(async (current, signal) => {
        if (
          current &&
          (!current.receipt || current.receipt.acceptedSeq > expectedThroughSeq)
        )
          return 'busy'
        const params = ChatTurnStartParamsSchema.parse({
          threadId,
          expectedThroughSeq,
          clientRequestId,
          ...(selection && { selection }),
          text,
        })
        const request = {
          threadId,
          expectedThroughSeq,
          clientRequestId,
          ...(params.selection && { selection: params.selection }),
          textDigest: await harnessTextDigest(text),
        }
        signal.throwIfAborted()
        // 先持久登记，再发一次请求。存储或跨页锁不可用时不派发，正文不落扩展存储。
        await storage.setItem(key, { request, receipt: null })
        if (signal.aborted) {
          await storage.removeItem(key)
          return 'unavailable'
        }
        try {
          const receipt = await client.request('chat/turn/start', params, {
            signal,
          })
          return await accept(request, receipt)
        } catch (error) {
          const rejected = refusal(error)
          if (!rejected) return 'pending'
          await storage.removeItem(key)
          return rejected
        }
      })
    },
    verify(expected) {
      return exclusively(async (current, signal) => {
        notFound = undefined
        if (
          !current ||
          current.receipt ||
          !sameChatRequest(current.request, expected)
        )
          return 'changed'
        try {
          const { receipt } = await client.request(
            'chat/turn/admission',
            current.request,
            { signal },
          )
          signal.throwIfAborted()
          if (receipt !== null) return await accept(current.request, receipt)
          notFound = current.request
          return 'not-found'
        } catch (error) {
          return refusal(error) ?? 'pending'
        }
      })
    },
    dismiss(expected) {
      return exclusively(async (current) => {
        if (
          !current ||
          current.receipt ||
          !notFound ||
          !sameChatRequest(notFound, expected) ||
          !sameChatRequest(current.request, expected)
        )
          return 'changed'
        notFound = undefined
        await storage.removeItem(key)
        return 'dismissed'
      })
    },
  }
}
