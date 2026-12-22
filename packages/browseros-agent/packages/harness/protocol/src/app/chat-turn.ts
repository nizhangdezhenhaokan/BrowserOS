import { z } from 'zod'
import { JsonRpcIdSchema, JsonValueSchema } from '../rpc/schema'
import { JSON_RPC_VERSION } from '../rpc/version'
import { SignedTurnTextSchema } from './common'
import {
  CHAT_TURN_AGENT,
  ChatPresetSelectionSchema,
  sameChatSelection,
} from './preset'
import { type Thread, ThreadCreateResultSchema } from './thread'
import { type TurnStartResult, TurnStartResultSchema } from './turn'

export { CHAT_TURN_AGENT } from './preset'
export function isChatThread(thread: Thread) {
  return (
    thread.agentDefinitionId === CHAT_TURN_AGENT &&
    thread.driver === 'native-loop' &&
    thread.origin.type === 'root'
  )
}

export const ChatTurnCreateParamsSchema = z.strictObject({})
export type ChatTurnCreateParams = z.infer<typeof ChatTurnCreateParamsSchema>
export const ChatTurnCreateResultSchema = ThreadCreateResultSchema.refine(
  (snapshot) =>
    isChatThread(snapshot.thread) &&
    !snapshot.thread.archived &&
    snapshot.throughSeq === 1 &&
    snapshot.activeTurnId === null,
)

/** 同一会话的两个面板不能同时基于同一份历史追加两轮。版本由 Host 在原接纳事务内核实。 */
const address = z.strictObject({
  threadId: z.string().min(1).max(128),
  expectedThroughSeq: z
    .int()
    .positive()
    .max(Number.MAX_SAFE_INTEGER - 2),
  clientRequestId: z.uuidv4(),
  selection: ChatPresetSelectionSchema.exactOptional(),
})
export const ChatTurnStartParamsSchema = address.extend({
  text: SignedTurnTextSchema,
})
export type ChatTurnStartParams = z.infer<typeof ChatTurnStartParamsSchema>
export const ChatTurnAdmissionParamsSchema = address.extend({
  includeConfiguration: z.literal(true).exactOptional(),
  textDigest: z.string().regex(/^[a-f0-9]{64}$/u),
})
export type ChatTurnAdmissionParams = z.infer<
  typeof ChatTurnAdmissionParamsSchema
>
export const ChatTurnAdmissionResultSchema = z
  .strictObject({
    receipt: TurnStartResultSchema.nullable(),
    configuration: ChatPresetSelectionSchema.exactOptional(),
  })
  .refine((row) => !row.configuration || !!row.receipt)
export type ChatTurnAdmissionResult = z.infer<
  typeof ChatTurnAdmissionResultSchema
>

export function sameChatRequest(
  a: ChatTurnAdmissionParams,
  b: ChatTurnAdmissionParams,
) {
  return (
    a.threadId === b.threadId &&
    a.clientRequestId === b.clientRequestId &&
    a.expectedThroughSeq === b.expectedThroughSeq &&
    a.textDigest === b.textDigest &&
    sameChatSelection(a.selection, b.selection)
  )
}

export function matchesChatReceipt(
  request: Pick<ChatTurnAdmissionParams, 'threadId' | 'expectedThroughSeq'>,
  receipt: TurnStartResult,
) {
  return (
    receipt.threadId === request.threadId &&
    receipt.status === 'created' &&
    receipt.acceptedSeq === request.expectedThroughSeq + 1
  )
}

const envelope = { jsonrpc: z.literal(JSON_RPC_VERSION), id: JsonRpcIdSchema }
export const ChatTurnCreateRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...envelope,
    method: z.literal('chat/turn/thread/create'),
    params: ChatTurnCreateParamsSchema,
  }),
)
export const ChatTurnCreateSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...envelope,
    result: ChatTurnCreateResultSchema,
  }),
)
export const ChatTurnStartRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...envelope,
    method: z.literal('chat/turn/start'),
    params: ChatTurnStartParamsSchema,
  }),
)
export const ChatTurnAdmissionRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...envelope,
    method: z.literal('chat/turn/admission'),
    params: ChatTurnAdmissionParamsSchema,
  }),
)
export const ChatTurnAdmissionSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...envelope,
    result: ChatTurnAdmissionResultSchema,
  }),
)
