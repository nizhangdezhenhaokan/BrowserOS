import {
  MAX_PRESET_ID_LENGTH,
  PRESET_ID,
  PRESET_REVISION,
} from '@browseros/harness-core-api/preset-data'
import { CatalogModelReferenceSchema } from '@browseros/harness-protocol/app/model'
import { TurnBudgetLimitsSchema } from '@browseros/harness-protocol/app/turn'
import { JsonValueSchema } from '@browseros/harness-protocol/rpc/schema'
import { z } from 'zod'

const id = z.string().max(MAX_PRESET_ID_LENGTH).regex(PRESET_ID)
const revision = z.string().regex(PRESET_REVISION)
const tools = z
  .array(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/u))
  .max(64)
  .refine(unique)

function unique(values: readonly string[]) {
  return new Set(values).size === values.length
}

const reference = z.strictObject({ presetId: id, revision })

/** 纯数据字段白名单；授权、凭据、入口函数和资源句柄仍归 Host。 */
const agent = z
  .strictObject({
    agentDefinitionId: id,
    revision,
    driver: z.enum(['native-loop', 'acp']),
    creation: z.enum(['root', 'delegation']),
    instructions: z
      .array(
        z
          .string()
          .min(1)
          .max(4096)
          .refine((text) => text.trim().length > 0),
      )
      .min(1)
      .max(16),
    tools,
    budget: TurnBudgetLimitsSchema,
    delegationTargets: z.array(id).max(16).refine(unique),
  })
  .refine(
    (value) =>
      (value.agentDefinitionId !== 'browser' ||
        (value.creation === 'delegation' && value.driver === 'native-loop')) &&
      (value.agentDefinitionId !== 'orchestrator' ||
        (value.creation === 'root' && value.driver === 'native-loop')) &&
      (value.creation === 'root' || value.delegationTargets.length === 0) &&
      (value.driver !== 'acp' ||
        (value.creation === 'root' &&
          value.tools.length === 0 &&
          value.delegationTargets.length === 0)),
  )

/** ACP 引用只含版本，进程命令与私有配置仍归 Host。 */
const preset = reference
  .extend({
    agent,
    model: CatalogModelReferenceSchema.exactOptional(),
    acp: z.strictObject({ agentId: id, revision }).exactOptional(),
    tools: tools.exactOptional(),
    budget: TurnBudgetLimitsSchema.exactOptional(),
  })
  .refine((value) =>
    value.agent.driver === 'acp'
      ? value.acp !== undefined &&
        value.model === undefined &&
        (value.tools?.length ?? 0) === 0
      : value.acp === undefined,
  )

/** 新 Turn 从 agents 选择，已绑定 Turn 还能使用显式保留的精确版本。 */
export const PresetPublicationSchema = JsonValueSchema.pipe(
  z.strictObject({
    revision: z.int().positive(),
    defaultRootAgentId: id.nullable(),
    agents: z.array(preset).max(32),
    /** 同根定义的显式模型组合，不参与隐式选取。 */
    alternatives: z.array(preset).max(7).exactOptional(),
    retained: z.array(reference).max(128).exactOptional(),
  }),
)

export type PresetDefinition = z.infer<typeof preset>
export type PresetPublication = z.infer<typeof PresetPublicationSchema>
export type AgentDefinition = z.infer<typeof agent>
