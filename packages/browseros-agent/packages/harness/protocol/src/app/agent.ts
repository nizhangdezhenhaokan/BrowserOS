import { z } from 'zod'
import { JsonRpcIdSchema, JsonValueSchema } from '../rpc/schema'
import { JSON_RPC_VERSION } from '../rpc/version'

// 与 Turn 接纳共用身份格式和容量。版本来自本地目录，不能由 Card 自报。
export const MAX_TURN_EXPERTS = 16
export const EXPERT_ID = /^[A-Za-z0-9_-]{1,64}$/u
export const EXPERT_CONFIG_REVISION = /^[A-Za-z0-9_.-]{1,128}$/u
export const EXPERT_REVISION =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u

/** 只列出产品已有的根入口。Browser 子委派没有独立的发起权。 */
const BuiltinAgentSchema = z.enum(['orchestrator', 'native-workspace-read'])
export type BuiltinAgent = z.infer<typeof BuiltinAgentSchema>

/** 只投影已授权的能力摘要，保留外部数据与内置入口的类型边界。 */
const DirectoryExpertSchema = z.strictObject({
  expertId: z.string().regex(EXPERT_ID),
  expertRevision: z.string().regex(EXPERT_REVISION),
  name: z.string().max(80),
  description: z.string().max(160),
  skillNames: z.array(z.string().max(80)).max(8),
  protocolBinding: z.enum(['JSONRPC', 'HTTP+JSON']),
  streaming: z.boolean(),
})
export type DirectoryExpert = z.infer<typeof DirectoryExpertSchema>

/** 调用方不得指定 Profile、主体、远端地址或专家。 */
export const AgentListParamsSchema = JsonValueSchema.pipe(z.strictObject({}))
export type AgentListParams = z.infer<typeof AgentListParamsSchema>
const catalogRevision = z
  .int()
  .nonnegative()
  .refine((value) => !Object.is(value, -0))
export const AgentListResultSchema = JsonValueSchema.pipe(
  z.strictObject({
    builtins: z.array(BuiltinAgentSchema).max(2),
    // 仅说明 Host 装配了签名文本任务控制。单个专家的执行权须另行核验。
    expertTextTasks: z.literal(true).exactOptional(),
    catalogRevision,
    experts: z.array(DirectoryExpertSchema).max(MAX_TURN_EXPERTS),
  }),
).refine(
  ({ builtins, catalogRevision, experts }) =>
    new Set(builtins).size === builtins.length &&
    (catalogRevision > 0 || experts.length === 0) &&
    new Set(experts.map(({ expertId }) => expertId)).size === experts.length,
)
export type AgentListResult = z.infer<typeof AgentListResultSchema>

export const AgentListRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal('agent/list'),
    params: AgentListParamsSchema,
  }),
)
export const AgentListSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    result: AgentListResultSchema,
  }),
)

// 明细只按本地目录签发的原版本读取。调用方不能指定 Profile、端点或远端技能 ID。
const expertReference = DirectoryExpertSchema.pick({
  expertId: true,
  expertRevision: true,
})
export const AgentExpertSkillsParamsSchema =
  JsonValueSchema.pipe(expertReference)
export type AgentExpertSkillsParams = z.infer<
  typeof AgentExpertSkillsParamsSchema
>
export const AgentExpertSkillsResultSchema = JsonValueSchema.pipe(
  expertReference.extend({
    catalogRevision: z.int().positive(),
    skills: z
      .array(
        z.strictObject({
          name: z.string().max(80),
          description: z.string().max(160),
          tags: z.array(z.string().max(32)).max(8),
        }),
      )
      .max(8),
  }),
)
export type AgentExpertSkillsResult = z.infer<
  typeof AgentExpertSkillsResultSchema
>
export const AgentExpertSkillsReadRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal('agent/expert/skills/read'),
    params: AgentExpertSkillsParamsSchema,
  }),
)
export const AgentExpertSkillsReadSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    result: AgentExpertSkillsResultSchema,
  }),
)

/** 兼容原启动观察。已有可读目录时始终报告该版本，新批次另行核对。 */
const discoveryFinished = z.union([
  z.strictObject({
    status: z.literal('ready'),
    catalogRevision: z.int().positive(),
  }),
  z.strictObject({
    status: z.literal('failed'),
    catalogRevision: catalogRevision.max(0),
  }),
])
export type AgentListChanged = z.infer<typeof discoveryFinished>
export const AgentListWatchResultSchema = JsonValueSchema.pipe(
  z.union([
    z.strictObject({
      status: z.enum(['inactive', 'discovering']),
      catalogRevision: catalogRevision.max(0),
    }),
    discoveryFinished,
  ]),
)
export type AgentListWatchResult = z.infer<typeof AgentListWatchResultSchema>

export const AgentListWatchRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    method: z.literal('agent/list/watch'),
    params: AgentListParamsSchema,
  }),
)
export const AgentListWatchSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    id: JsonRpcIdSchema,
    result: AgentListWatchResultSchema,
  }),
)

/** 通知只提示本批已结束，展示内容须用 agent/list 重新核权。 */
export const AGENT_LIST_CHANGED = 'agent/list/changed'
export const AgentListChangedNotificationSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: z.literal(JSON_RPC_VERSION),
    method: z.literal(AGENT_LIST_CHANGED),
    params: discoveryFinished,
  }),
)

// 每个 Host 生成批次 ID。即使内容不变、发现失败或目录仍为空也会换批。
const discoveryId = z.uuidv4()
export const AgentDiscoveryRefreshParamsSchema = JsonValueSchema.pipe(
  z.strictObject({ afterDiscoveryId: discoveryId }),
)
export type AgentDiscoveryRefreshParams = z.infer<
  typeof AgentDiscoveryRefreshParamsSchema
>

/** 同一已结束批次只允许一个后继。回执仅证明接纳，不宣告发布成功。 */
const receipt = z.strictObject({
  previousDiscoveryId: discoveryId,
  discoveryId,
})
const distinct = (value: {
  discoveryId: string
  previousDiscoveryId: string | null
}) => value.discoveryId !== value.previousDiscoveryId
export const AgentDiscoveryReceiptSchema = JsonValueSchema.pipe(
  receipt.refine(distinct),
)
export type AgentDiscoveryReceipt = z.infer<typeof AgentDiscoveryReceiptSchema>
const batch = receipt.extend({
  previousDiscoveryId: discoveryId.nullable(),
  catalogRevision,
})
// 重新发现期间或失败后仍能读取上一版。只有启动批次没有前驱。
const changed = z.union([
  batch.extend({
    status: z.literal('ready'),
    catalogRevision: z.int().positive(),
  }),
  batch.extend({ status: z.literal('failed') }),
])
const validBatch = (value: z.infer<typeof batch> & { status: string }) =>
  distinct(value) &&
  (value.previousDiscoveryId !== null ||
    value.status === 'ready' ||
    value.catalogRevision === 0)
export type AgentDiscoveryChanged = z.infer<typeof changed>
export const AgentDiscoveryStateSchema = JsonValueSchema.pipe(
  z
    .union([changed, batch.extend({ status: z.literal('discovering') })])
    .refine(validBatch),
)
export type AgentDiscoveryState = z.infer<typeof AgentDiscoveryStateSchema>

const envelope = {
  jsonrpc: z.literal(JSON_RPC_VERSION),
  id: JsonRpcIdSchema,
}
export const AgentDiscoveryRefreshRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...envelope,
    method: z.literal('agent/discovery/refresh'),
    params: AgentDiscoveryRefreshParamsSchema,
  }),
)
export const AgentDiscoveryRefreshSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({ ...envelope, result: AgentDiscoveryReceiptSchema }),
)
export const AgentDiscoveryWatchRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...envelope,
    method: z.literal('agent/discovery/watch'),
    params: AgentListParamsSchema,
  }),
)
export const AgentDiscoveryWatchSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({ ...envelope, result: AgentDiscoveryStateSchema }),
)
export const AGENT_DISCOVERY_CHANGED = 'agent/discovery/changed'
export const AgentDiscoveryChangedNotificationSchema = JsonValueSchema.pipe(
  z.strictObject({
    jsonrpc: envelope.jsonrpc,
    method: z.literal(AGENT_DISCOVERY_CHANGED),
    params: changed.refine(validBatch),
  }),
)

// 配置身份来自可信启动清单。revision 是该配置的持久启停版本，与 Card 版本分开。
const expertConfig = z.strictObject({
  expertId: z.string().regex(EXPERT_ID),
  configRevision: z.string().regex(EXPERT_CONFIG_REVISION),
})
const setting = expertConfig.extend({
  enabled: z.boolean(),
  revision: catalogRevision,
})
export const AgentExpertSettingSchema = JsonValueSchema.pipe(
  setting.refine((item) => item.revision !== 0 || item.enabled),
)
export type AgentExpertSetting = z.infer<typeof AgentExpertSettingSchema>

/** 包括已禁用和尚未发现的条目。只给管理方配置引用，不提供地址或认证信息。 */
export const AgentExpertSettingsSchema = JsonValueSchema.pipe(
  z
    .strictObject({
      discoveryId,
      items: z.array(AgentExpertSettingSchema).min(1).max(MAX_TURN_EXPERTS),
    })
    .refine(
      ({ items }) =>
        new Set(items.map((item) => item.expertId)).size === items.length,
    ),
)
export type AgentExpertSettings = z.infer<typeof AgentExpertSettingsSchema>

/** 显式写入目标状态。原批次防止跨 Host 代次操作，行版本防止停用再启用后的旧请求。 */
export const AgentExpertEnabledParamsSchema = JsonValueSchema.pipe(
  expertConfig.extend({
    enabled: z.boolean(),
    expectedRevision: catalogRevision,
    afterDiscoveryId: discoveryId,
  }),
)
export type AgentExpertEnabledParams = z.infer<
  typeof AgentExpertEnabledParamsSchema
>

/** 只确认配置已提交。重新启用后须经发现和目录读取确认实际可用性。 */
export const AgentExpertEnabledReceiptSchema = JsonValueSchema.pipe(
  setting
    .extend({ ...receipt.shape, revision: z.int().positive() })
    .refine(distinct),
)
export type AgentExpertEnabledReceipt = z.infer<
  typeof AgentExpertEnabledReceiptSchema
>

export const AgentExpertSettingsReadRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...envelope,
    method: z.literal('agent/expert/settings/read'),
    params: AgentListParamsSchema,
  }),
)
export const AgentExpertSettingsReadSuccessResponseSchema =
  JsonValueSchema.pipe(
    z.strictObject({ ...envelope, result: AgentExpertSettingsSchema }),
  )
export const AgentExpertEnabledSetRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...envelope,
    method: z.literal('agent/expert/enabled/set'),
    params: AgentExpertEnabledParamsSchema,
  }),
)
export const AgentExpertEnabledSetSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({ ...envelope, result: AgentExpertEnabledReceiptSchema }),
)

// 候选项来自原 Profile 的可信清单。列表可以为空，客户端无权指定地址或凭据。
export type AgentExpertCandidate = z.infer<typeof expertConfig>
export const AgentExpertCandidatesSchema = JsonValueSchema.pipe(
  z
    .strictObject({
      discoveryId,
      discovering: z.boolean(),
      items: z.array(expertConfig).max(MAX_TURN_EXPERTS),
    })
    .refine(
      ({ items }) =>
        new Set(items.map((item) => item.expertId)).size === items.length,
    ),
)
export type AgentExpertCandidates = z.infer<typeof AgentExpertCandidatesSchema>

const registration = expertConfig.extend({ requestId: z.uuidv4() })
/** 写入和只读核对使用同一个原请求。旧批次只能用于核对，不能新建注册。 */
export const AgentExpertRegistrationParamsSchema = JsonValueSchema.pipe(
  registration.extend({ afterDiscoveryId: discoveryId }),
)
export type AgentExpertRegistrationParams = z.infer<
  typeof AgentExpertRegistrationParamsSchema
>
export const AgentExpertRegistrationReceiptSchema = JsonValueSchema.pipe(
  registration.extend(receipt.shape).refine(distinct),
)
export type AgentExpertRegistrationReceipt = z.infer<
  typeof AgentExpertRegistrationReceiptSchema
>

/** 回执绑定的是提交事实。当前能否使用仍需看同一身份的最新目录。 */
export const AgentExpertRegistrationResultSchema = JsonValueSchema.pipe(
  z.strictObject({ receipt: AgentExpertRegistrationReceiptSchema.nullable() }),
)
export type AgentExpertRegistrationResult = z.infer<
  typeof AgentExpertRegistrationResultSchema
>
export const AgentExpertCandidatesReadRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...envelope,
    method: z.literal('agent/expert/candidates/read'),
    params: AgentListParamsSchema,
  }),
)
export const AgentExpertCandidatesReadSuccessResponseSchema =
  JsonValueSchema.pipe(
    z.strictObject({ ...envelope, result: AgentExpertCandidatesSchema }),
  )
export const AgentExpertRegisterRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...envelope,
    method: z.literal('agent/expert/register'),
    params: AgentExpertRegistrationParamsSchema,
  }),
)
export const AgentExpertRegisterSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({ ...envelope, result: AgentExpertRegistrationReceiptSchema }),
)
export const AgentExpertRegistrationReadRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...envelope,
    method: z.literal('agent/expert/registration/read'),
    params: AgentExpertRegistrationParamsSchema,
  }),
)
export const AgentExpertRegistrationReadSuccessResponseSchema =
  JsonValueSchema.pipe(
    z.strictObject({
      ...envelope,
      result: AgentExpertRegistrationResultSchema,
    }),
  )

// 原注册批次在刷新与启停后保持不变。同名专家重新注册后获得新身份。
const registeredExpert = expertConfig.extend({ registrationId: discoveryId })
export type AgentExpertRegistration = z.infer<typeof registeredExpert>

/** 只投影运行时注册。包含已禁用项，预置项没有可移除身份。 */
export const AgentExpertRegistrationsSchema = JsonValueSchema.pipe(
  z
    .strictObject({
      discoveryId,
      items: z.array(registeredExpert).max(MAX_TURN_EXPERTS),
    })
    .refine(
      ({ items }) =>
        new Set(items.map((item) => item.expertId)).size === items.length &&
        new Set(items.map((item) => item.registrationId)).size === items.length,
    ),
)
export type AgentExpertRegistrations = z.infer<
  typeof AgentExpertRegistrationsSchema
>

const registrationMutation = registeredExpert.extend({
  requestId: z.uuidv4(),
  expectedRevision: catalogRevision,
})
export const AgentExpertUnregistrationParamsSchema = JsonValueSchema.pipe(
  registrationMutation.extend({ afterDiscoveryId: discoveryId }),
)
export type AgentExpertUnregistrationParams = z.infer<
  typeof AgentExpertUnregistrationParamsSchema
>

/** 证明这一代注册已经移除。不能据此推断同名配置的当前注册状态。 */
export const AgentExpertUnregistrationReceiptSchema = JsonValueSchema.pipe(
  registrationMutation
    .extend(receipt.shape)
    .refine(
      (value) => distinct(value) && value.discoveryId !== value.registrationId,
    ),
)
export type AgentExpertUnregistrationReceipt = z.infer<
  typeof AgentExpertUnregistrationReceiptSchema
>
export const AgentExpertUnregistrationResultSchema = JsonValueSchema.pipe(
  z.strictObject({
    receipt: AgentExpertUnregistrationReceiptSchema.nullable(),
  }),
)
export type AgentExpertUnregistrationResult = z.infer<
  typeof AgentExpertUnregistrationResultSchema
>

export const AgentExpertRegistrationListRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...envelope,
    method: z.literal('agent/expert/registration/list'),
    params: AgentListParamsSchema,
  }),
)
export const AgentExpertRegistrationListSuccessResponseSchema =
  JsonValueSchema.pipe(
    z.strictObject({ ...envelope, result: AgentExpertRegistrationsSchema }),
  )
export const AgentExpertUnregisterRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...envelope,
    method: z.literal('agent/expert/unregister'),
    params: AgentExpertUnregistrationParamsSchema,
  }),
)
export const AgentExpertUnregisterSuccessResponseSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...envelope,
    result: AgentExpertUnregistrationReceiptSchema,
  }),
)
export const AgentExpertUnregistrationReadRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...envelope,
    method: z.literal('agent/expert/unregistration/read'),
    params: AgentExpertUnregistrationParamsSchema,
  }),
)
export const AgentExpertUnregistrationReadSuccessResponseSchema =
  JsonValueSchema.pipe(
    z.strictObject({
      ...envelope,
      result: AgentExpertUnregistrationResultSchema,
    }),
  )

// 只公开当前注册的直接后继。地址、认证引用和配置摘要始终留在 Host。
const nextRevision = { targetConfigRevision: expertConfig.shape.configRevision }
const differentRevision = (item: {
  configRevision: string
  targetConfigRevision: string
}) => item.configRevision !== item.targetConfigRevision
const configCandidate = registeredExpert
  .extend(nextRevision)
  .refine(differentRevision)
export type AgentExpertConfigCandidate = z.infer<typeof configCandidate>
export const AgentExpertConfigCandidatesSchema = JsonValueSchema.pipe(
  z
    .strictObject({
      discoveryId,
      items: z.array(configCandidate).max(MAX_TURN_EXPERTS),
    })
    .refine(
      ({ items }) =>
        new Set(items.map((item) => item.expertId)).size === items.length &&
        new Set(items.map((item) => item.registrationId)).size === items.length,
    ),
)
export type AgentExpertConfigCandidates = z.infer<
  typeof AgentExpertConfigCandidatesSchema
>

// 原注册在换版后保持不变。原请求同时绑定两个配置版本、启停版本和提交前批次。
const configChange = registrationMutation.extend(nextRevision)
export const AgentExpertConfigChangeParamsSchema = JsonValueSchema.pipe(
  configChange
    .extend({ afterDiscoveryId: discoveryId })
    .refine(differentRevision),
)
export type AgentExpertConfigChangeParams = z.infer<
  typeof AgentExpertConfigChangeParamsSchema
>
export const AgentExpertConfigChangeReceiptSchema = JsonValueSchema.pipe(
  configChange
    .extend(receipt.shape)
    .refine(differentRevision)
    .refine(
      (value) => distinct(value) && value.discoveryId !== value.registrationId,
    ),
)
export type AgentExpertConfigChangeReceipt = z.infer<
  typeof AgentExpertConfigChangeReceiptSchema
>
export const AgentExpertConfigChangeResultSchema = JsonValueSchema.pipe(
  z.strictObject({ receipt: AgentExpertConfigChangeReceiptSchema.nullable() }),
)
export type AgentExpertConfigChangeResult = z.infer<
  typeof AgentExpertConfigChangeResultSchema
>

export const AgentExpertConfigCandidatesReadRequestSchema =
  JsonValueSchema.pipe(
    z.strictObject({
      ...envelope,
      method: z.literal('agent/expert/config/candidates/read'),
      params: AgentListParamsSchema,
    }),
  )
export const AgentExpertConfigCandidatesReadSuccessResponseSchema =
  JsonValueSchema.pipe(
    z.strictObject({ ...envelope, result: AgentExpertConfigCandidatesSchema }),
  )
export const AgentExpertConfigChangeRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...envelope,
    method: z.literal('agent/expert/config/change'),
    params: AgentExpertConfigChangeParamsSchema,
  }),
)
export const AgentExpertConfigChangeSuccessResponseSchema =
  JsonValueSchema.pipe(
    z.strictObject({
      ...envelope,
      result: AgentExpertConfigChangeReceiptSchema,
    }),
  )
export const AgentExpertConfigChangeReadRequestSchema = JsonValueSchema.pipe(
  z.strictObject({
    ...envelope,
    method: z.literal('agent/expert/config/change/read'),
    params: AgentExpertConfigChangeParamsSchema,
  }),
)
export const AgentExpertConfigChangeReadSuccessResponseSchema =
  JsonValueSchema.pipe(
    z.strictObject({
      ...envelope,
      result: AgentExpertConfigChangeResultSchema,
    }),
  )

/** 移除和换版使用同一原请求比较规则，不能把不同的目标版本或批次视为重发。 */
type RegistrationOperation =
  | AgentExpertUnregistrationParams
  | AgentExpertConfigChangeParams
export function sameExpertRegistrationRequest(
  a: Readonly<RegistrationOperation>,
  b: Readonly<RegistrationOperation>,
) {
  return (
    a.requestId === b.requestId &&
    a.registrationId === b.registrationId &&
    a.expertId === b.expertId &&
    a.configRevision === b.configRevision &&
    a.expectedRevision === b.expectedRevision &&
    a.afterDiscoveryId === b.afterDiscoveryId &&
    ('targetConfigRevision' in a ? a.targetConfigRevision : undefined) ===
      ('targetConfigRevision' in b ? b.targetConfigRevision : undefined)
  )
}

export function matchesExpertRegistrationReceipt(
  request: Readonly<RegistrationOperation>,
  receipt: Readonly<
    AgentExpertUnregistrationReceipt | AgentExpertConfigChangeReceipt
  >,
) {
  return (
    sameExpertRegistrationRequest(request, {
      ...receipt,
      afterDiscoveryId: receipt.previousDiscoveryId,
    }) &&
    receipt.discoveryId !== request.afterDiscoveryId &&
    receipt.discoveryId !== request.registrationId
  )
}
