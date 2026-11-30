/** 仅由 tsc 检查配置消费者；静态拒绝样例不执行，不证明真实解析或冻结。 */

import type {
  AcpAgentSelectionReference,
  AgentDefinitionReference,
  DriverConfigurationSnapshot,
  ModelSelectionReference,
  TurnConfigurationSnapshot,
  TurnSkillBinding,
} from '@browseros/harness-core-api/configuration'
import type { TurnExecutionContext } from '@browseros/harness-core-api/execution-context'
import type {
  DriverCapabilities,
  DriverKind,
} from '@browseros/harness-protocol/app/capabilities'

/** 对照协议检查闭合 Driver 分支，协议增加种类后不能静默遗漏配置。 */
type Assert<T extends true> = T

/** 双向可赋值用于核对字段类型，避免只验证单向兼容。 */
type Same<Left, Right> = [Left] extends [Right]
  ? [Right] extends [Left]
    ? true
    : false
  : false

/** 配置种类与能力继续使用 protocol，所有 Driver 都有相应配置分支。 */
export type ProtocolCoverage = [
  Assert<Same<DriverConfigurationSnapshot['kind'], DriverKind>>,
  Assert<
    Same<
      DriverConfigurationSnapshot['capabilities'],
      Readonly<DriverCapabilities>
    >
  >,
]

/** 正常定义与模型引用仅保存身份和版本，不包含秘密或服务对象。 */
export const agent: AgentDefinitionReference = {
  agentDefinitionId: 'orchestrator',
  revision: 'agent-revision-1',
}

/** Provider 配置版本与整份 Turn 快照版本分别记录。 */
export const model: ModelSelectionReference = {
  providerId: 'provider-1',
  providerRevision: 'provider-revision-1',
  modelId: 'model-1',
}

/** ACP 选择引用平台配置，不传入模型选择或外部会话 ID。 */
export const acp: AcpAgentSelectionReference = {
  agentId: 'acp-agent-1',
  revision: 'acp-revision-1',
}

/** 能力描述来自已注册 Driver，不是客户端能力或授权范围。 */
export const capabilities: Readonly<DriverCapabilities> = {
  interrupt: true,
  resume: false,
  steer: false,
  approvalBridge: true,
  contextInspection: 'full',
}

/** 内置 Loop 必须固定 Provider、版本与具体模型。 */
export const nativeConfiguration: TurnConfigurationSnapshot = {
  revision: 'turn-configuration-1',
  profileId: 'profile-1',
  agent,
  driver: { kind: 'native-loop', capabilities, model },
}

/** Native Loop 可追加版本化技能引用，旧构造继续兼容。 */
const skills: TurnSkillBinding = {
  catalogRevision: 1,
  entries: [
    { skillId: 'example', revision: 'a'.repeat(64), digest: 'b'.repeat(64) },
  ],
}
export const nativeWithSkills: DriverConfigurationSnapshot = {
  kind: 'native-loop',
  capabilities,
  model,
  skills,
}
const acpWithSkills = { kind: 'acp' as const, capabilities, acp, skills }
// @ts-expect-error ACP 不能带本地 Skill 绑定。
export const mixedAcpSkills: DriverConfigurationSnapshot = acpWithSkills

/** ACP 使用自己的配置与真实能力，不要求平台读取其内部模型。 */
export const acpConfiguration: TurnConfigurationSnapshot = {
  revision: 'turn-configuration-2',
  profileId: 'profile-1',
  agent: { agentDefinitionId: 'external-agent', revision: 'agent-revision-2' },
  driver: {
    kind: 'acp',
    capabilities: { ...capabilities, contextInspection: 'opaque' },
    acp,
  },
}

/** 确定性工具任务不提供本地模型或 ACP 选择。 */
export const toolConfiguration: TurnConfigurationSnapshot = {
  revision: 'turn-configuration-3',
  profileId: 'profile-1',
  agent: { agentDefinitionId: 'tool-agent', revision: 'agent-revision-3' },
  driver: { kind: 'tool-task', capabilities },
}

/** 后续 Driver 可显式组合两份契约，目标关联仍由运行时核对。 */
export type DriverInputSample = Readonly<{
  context: TurnExecutionContext
  configuration: TurnConfigurationSnapshot
}>

/** 按 kind 消费对应引用，禁止把可选模型当成三个 Driver 的公共配置。 */
export function selectedConfiguration(
  configuration: TurnConfigurationSnapshot,
): string {
  const driver = configuration.driver
  switch (driver.kind) {
    case 'native-loop':
      return driver.model.providerRevision
    case 'acp':
      return driver.acp.revision
    case 'tool-task':
      return configuration.agent.revision
    default: {
      // 新增 Driver 后必须补充消费分支。
      const exhaustive: never = driver
      return exhaustive
    }
  }
}

/** 消费者不能修改已捕获的定义、选择和能力数据。 */
export function rejectMutations(
  configuration: TurnConfigurationSnapshot,
): void {
  // @ts-expect-error 整份快照版本只读。
  configuration.revision = 'other-configuration'
  // @ts-expect-error 配置 Profile 不能被消费者切换。
  configuration.profileId = 'other-profile'
  // @ts-expect-error 不能替换已选 Driver。
  configuration.driver = toolConfiguration.driver
  // @ts-expect-error Agent 定义引用只读。
  configuration.agent.revision = 'other-agent-revision'
  // @ts-expect-error 捕获的 Driver 能力不能被消费者扩大。
  configuration.driver.capabilities.resume = true
  if (configuration.driver.kind === 'native-loop') {
    // @ts-expect-error 模型选择只读。
    configuration.driver.model.modelId = 'other-model'
    // @ts-expect-error Provider 固定版本只读。
    configuration.driver.model.providerRevision = 'latest'
  }
  if (configuration.driver.kind === 'acp') {
    // @ts-expect-error ACP 配置引用只读。
    configuration.driver.acp.agentId = 'other-acp-agent'
  }
}

// @ts-expect-error Agent 定义身份不能缺少明确版本。
export const missingAgentRevision: AgentDefinitionReference = {
  agentDefinitionId: 'orchestrator',
}
// @ts-expect-error 模型选择不能留待调用时再解析 Provider 版本。
export const missingProviderRevision: ModelSelectionReference = {
  providerId: 'provider-1',
  modelId: 'model-1',
}
// @ts-expect-error Provider 选择不能缺少具体模型。
export const missingModel: ModelSelectionReference = {
  providerId: 'provider-1',
  providerRevision: 'provider-revision-1',
}
// @ts-expect-error ACP 选择必须固定其独立配置版本。
export const missingAcpRevision: AcpAgentSelectionReference = {
  agentId: 'acp-agent-1',
}

/** 完整对象先被推导，再赋值给联合，验证互斥不只依赖字面量多余字段检查。 */
const nativeWithoutModel = { kind: 'native-loop' as const, capabilities }
// @ts-expect-error native-loop 分支必须带模型。
export const missingNativeModel: DriverConfigurationSnapshot =
  nativeWithoutModel
const acpWithoutSelection = { kind: 'acp' as const, capabilities }
// @ts-expect-error acp 分支必须带 ACP 配置。
export const missingAcpSelection: DriverConfigurationSnapshot =
  acpWithoutSelection
const nativeWithAcp = { kind: 'native-loop' as const, capabilities, model, acp }
// @ts-expect-error native-loop 不同时运行 ACP。
export const mixedNative: DriverConfigurationSnapshot = nativeWithAcp
const acpWithModel = { kind: 'acp' as const, capabilities, acp, model }
// @ts-expect-error ACP 不能夹带本地 Loop 模型。
export const mixedAcp: DriverConfigurationSnapshot = acpWithModel
const toolWithModel = { kind: 'tool-task' as const, capabilities, model }
// @ts-expect-error tool-task 不启动模型循环。
export const mixedToolModel: DriverConfigurationSnapshot = toolWithModel
const toolWithAcp = { kind: 'tool-task' as const, capabilities, acp }
// @ts-expect-error tool-task 不启动 ACP 循环。
export const mixedToolAcp: DriverConfigurationSnapshot = toolWithAcp
const undefinedToolModel = {
  kind: 'tool-task' as const,
  capabilities,
  model: undefined,
}
// @ts-expect-error 禁止字段不能用显式 undefined 绕过。
export const undefinedModel: DriverConfigurationSnapshot = undefinedToolModel
const undefinedNativeAcp = {
  kind: 'native-loop' as const,
  capabilities,
  model,
  acp: undefined,
}
// @ts-expect-error native-loop 同样必须省略禁止字段。
export const undefinedAcp: DriverConfigurationSnapshot = undefinedNativeAcp
const incompleteCapabilities = {
  kind: 'tool-task' as const,
  capabilities: { interrupt: true },
}
// @ts-expect-error 能力描述不能以缺失字段的局部对象代替完整 DriverCapabilities。
export const missingCapabilities: DriverConfigurationSnapshot =
  incompleteCapabilities
const unknownDriver = { kind: 'other-driver' as const, capabilities }
// @ts-expect-error 未知 Driver 不能混入闭合配置联合。
export const unsupportedDriver: DriverConfigurationSnapshot = unknownDriver

// @ts-expect-error 整份配置必须提供独立快照版本。
export const missingSnapshotRevision: TurnConfigurationSnapshot = {
  profileId: 'profile-1',
  agent,
  driver: toolConfiguration.driver,
}
// @ts-expect-error 每份配置必须关联实际 Profile。
export const missingProfile: TurnConfigurationSnapshot = {
  revision: 'configuration-1',
  agent,
  driver: toolConfiguration.driver,
}

/** 普通模型引用不接受凭据或 SDK 对象；运行时仍须白名单提取字段。 */
export const modelWithSecret: ModelSelectionReference = {
  ...model,
  // @ts-expect-error 凭据不属于可记录的模型选择。
  apiKey: 'not-a-credential',
}

/** 模型引用不接收完整 Provider 请求或传输配置。 */
export const modelWithTransport: ModelSelectionReference = {
  ...model,
  // @ts-expect-error 请求 headers 由凭据/模型适配器按用途解析。
  headers: {},
}

/** 身份、预算及资源保留在现有上下文中。 */
export const configurationWithBudget: TurnConfigurationSnapshot = {
  ...toolConfiguration,
  // @ts-expect-error 配置快照不再保存另一份有效预算。
  budget: { maxSteps: 20 },
}

/** 当前连接限制不进入 Turn 配置。 */
export const configurationWithTransport: TurnConfigurationSnapshot = {
  ...toolConfiguration,
  // @ts-expect-error WebSocket 及订阅上限由连接和 app-server 管理。
  transport: { kind: 'websocket' },
}
