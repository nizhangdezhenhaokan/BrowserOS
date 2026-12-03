import { z } from 'zod'
import { JsonValueSchema } from '../rpc/schema'
import { JobTargetSchema } from './job'

export const ASK_USER_QUESTION = 'ask_user_question'

const identity = JobTargetSchema.out.shape.jobId
const optionId = z
  .string()
  .min(1)
  .max(40)
  .regex(/^[a-zA-Z0-9_-]+$/)
const label = z
  .string()
  .min(1)
  .max(80)
  .refine((value) => value.trim().length > 0)
const revision = z.int().positive()
const at = z.int().nonnegative()

/** 固定选项身份，显示文本与答复键分开。 */
export const QuestionPromptSchema = z
  .strictObject({
    question: z
      .string()
      .min(1)
      .max(512)
      .refine((value) => value.trim().length > 0),
    options: z.array(z.strictObject({ optionId, label })).min(2).max(3),
  })
  .refine(
    ({ options }) =>
      new Set(options.map(({ optionId }) => optionId)).size === options.length,
  )

export const QuestionTurnTargetSchema = JsonValueSchema.pipe(
  z.strictObject({ threadId: identity, turnId: identity }),
)
export const QuestionTargetSchema = JsonValueSchema.pipe(
  QuestionTurnTargetSchema.out.extend({ questionId: identity }),
)
export const QuestionAnswerSchema = JsonValueSchema.pipe(
  QuestionTargetSchema.out.extend({
    expectedRevision: revision,
    requestId: identity,
    optionId,
  }),
)

const receipt = z.strictObject({
  ...QuestionTargetSchema.out.shape,
  requestId: identity,
  optionId,
  revision,
  answeredAt: at,
})

export const QuestionSnapshotSchema = z
  .strictObject({
    ...QuestionTargetSchema.out.shape,
    profileId: identity,
    itemId: identity,
    invocationId: identity,
    prompt: QuestionPromptSchema,
    expiresAt: at,
    createdAt: at,
    updatedAt: at,
    revision,
    status: z.enum([
      'pending',
      'answered',
      'expired',
      'cancelled',
      'interrupted',
    ]),
    answer: receipt.nullable(),
  })
  .refine((value) => {
    const {
      status,
      answer,
      prompt,
      revision,
      createdAt,
      updatedAt,
      expiresAt,
    } = value
    return (
      expiresAt > createdAt &&
      updatedAt >= createdAt &&
      (status === 'pending'
        ? revision === 1 && createdAt === updatedAt
        : revision === 2) &&
      (status !== 'expired' || updatedAt >= expiresAt) &&
      (status === 'answered') === (answer !== null) &&
      (answer === null ||
        (answer.questionId === value.questionId &&
          answer.threadId === value.threadId &&
          answer.turnId === value.turnId &&
          answer.revision === revision &&
          answer.answeredAt === updatedAt &&
          answer.answeredAt < expiresAt &&
          offeredQuestionOption(prompt, answer.optionId) !== undefined))
    )
  })

export type QuestionPrompt = z.infer<typeof QuestionPromptSchema>
export type QuestionTurnTarget = Readonly<
  z.infer<typeof QuestionTurnTargetSchema>
>
export type QuestionTarget = Readonly<z.infer<typeof QuestionTargetSchema>>
export type QuestionAnswer = Readonly<z.infer<typeof QuestionAnswerSchema>>
export type QuestionReceipt = Readonly<z.infer<typeof receipt>>
export type QuestionSnapshot = Readonly<z.infer<typeof QuestionSnapshotSchema>>

/** 适配 DeepSeek matchesQuestions 的原选项集合校验，首片以稳定选项 ID 单选。 */
export function offeredQuestionOption(prompt: QuestionPrompt, id: string) {
  return prompt.options.find(({ optionId }) => optionId === id)
}
