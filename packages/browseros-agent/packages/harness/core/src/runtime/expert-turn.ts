import {
  type ExpertTurnSelection,
  type ExpertTurnStartParams,
  ExpertTurnStartParamsSchema,
} from '@browseros/harness-protocol/app/expert-turn'
import type { TurnStartParams } from '@browseros/harness-protocol/app/turn'
import { turnTextDigest as expertTextDigest } from './text-digest'

export { EXPERT_TURN_AGENT } from '@browseros/harness-protocol/app/expert-turn'

export { expertTextDigest }

export interface ExpertTurnBinding extends ExpertTurnSelection {
  readonly textDigest: string
}
export interface ExpertTurnCommand {
  readonly expert: ExpertTurnBinding
  readonly isCurrent: () => boolean
}

/** 固定字段顺序，原专家、原版本和未裁剪的正文一起进入既有接纳比较和历史。 */
export function expertTurnRequest({
  threadId,
  clientRequestId,
  expertId,
  expertRevision,
  text,
}: ExpertTurnStartParams): TurnStartParams {
  return {
    threadId,
    clientRequestId,
    input: [
      {
        type: 'text',
        text: JSON.stringify({ expertId, expertRevision, text }),
      },
    ],
  }
}

export function captureExpertTurn(
  input: ExpertTurnStartParams,
  isCurrent: (selection: ExpertTurnSelection) => boolean,
) {
  const params = ExpertTurnStartParamsSchema.parse(input)
  const { expertId, expertRevision, text } = params
  const selection = Object.freeze({ expertId, expertRevision })
  return {
    params: expertTurnRequest(params),
    command: Object.freeze({
      expert: Object.freeze({
        ...selection,
        textDigest: expertTextDigest(text),
      }),
      isCurrent: () => isCurrent(selection) === true,
    }),
  }
}
