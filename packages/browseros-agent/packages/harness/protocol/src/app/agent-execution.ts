import { z } from 'zod'
import { DriverCapabilitiesSchema, DriverKindSchema } from './capabilities'
import { serviceRequest, serviceResponse } from './service-catalog'

const target = z
  .strictObject({
    threadId: z.string().min(1),
    turnId: z.string().min(1),
    acceptedSeq: z.int().min(2),
    throughSeq: z.int().min(2),
  })
  .refine((v) => v.acceptedSeq <= v.throughSeq)
export const AgentExecutionParamsSchema = target
export type AgentExecutionParams = z.infer<typeof target>
const revision = z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/u)
const identifier = z.string().regex(/^[a-z0-9][a-z0-9-]{0,127}$/u)
/** 只取原接纳的公开身份、版本及能力。不含 ACP Agent 配置身份、命令、会话、授权或工具参数。 */
export const AgentExecutionInfoSchema = z
  .strictObject({
    agentDefinitionId: identifier,
    agentRevision: revision,
    preset: z.strictObject({ presetId: identifier, revision }).nullable(),
    driver: DriverKindSchema,
    capabilities: DriverCapabilitiesSchema,
    acpRevision: revision.nullable(),
  })
  .refine((v) =>
    v.driver === 'acp'
      ? v.preset !== null && v.acpRevision !== null
      : v.acpRevision === null,
  )
export type AgentExecutionInfo = z.infer<typeof AgentExecutionInfoSchema>
export const AgentExecutionResultSchema = target.safeExtend({
  execution: AgentExecutionInfoSchema,
})
export type AgentExecutionResult = z.infer<typeof AgentExecutionResultSchema>
export const AgentExecutionRequestSchema = serviceRequest(
  'agent/execution/read',
  target,
)
export const AgentExecutionSuccessResponseSchema = serviceResponse(
  AgentExecutionResultSchema,
)
