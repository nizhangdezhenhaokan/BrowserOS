/**
 * Harness 每轮执行的只读配置快照，只声明解析后的选择与版本关联。
 * 配置加载、默认值解析、版本核对和实际复制/冻结由运行时负责。
 */

import type { BrowserReadSelection } from '@browseros/harness-protocol/app/browser-turn'
import type {
  DriverCapabilities,
  DriverKind,
} from '@browseros/harness-protocol/app/capabilities'
import type { Thread } from '@browseros/harness-protocol/app/thread'
import type { ExecutionPrincipal } from './execution-context'
import type { ToolRegistrationReference } from './ports/tool-executor'

/** 仅供宿主冻结原委派及只读工具的版本。身份引用不代表当前获权。 */
export interface TurnBrowserRead {
  readonly selection: Readonly<BrowserReadSelection>
  readonly delegate: ToolRegistrationReference
  readonly tool: ToolRegistrationReference
  readonly resourceDigest: string
}

/** 已选 Agent 定义的版本引用，不在接口包中复制提示词、工具或权限定义。 */
export interface AgentDefinitionReference {
  /** 复用 Thread 绑定的定义身份，实际可用性与访问权限仍须检查。 */
  readonly agentDefinitionId: Thread['agentDefinitionId']
  /** 本轮使用的不可变定义版本，不得在执行中改读最新版本。 */
  readonly revision: string
}

/** 仅保存 Profile 内精确的 Preset 身份和不可变版本。 */
export interface PresetReference {
  readonly presetId: string
  readonly revision: string
}

/** 内置 Loop 的模型选择引用；模型参数与请求格式由后续模型端口定义。 */
export interface ModelSelectionReference {
  /** 模型服务中已解析的 Provider 配置身份，不是 SDK 厂商枚举或凭据。 */
  readonly providerId: string
  /** 本轮固定的 Provider 配置版本，版本不可用时明确失败，不静默回退。 */
  readonly providerRevision: string
  /** 由该 Provider 解释的具体模型身份，不能留空等待调用时选择默认模型。 */
  readonly modelId: string
}

/** 保存技能的版本和原文件摘要，正文与本地定位留在技能服务。 */
export interface SkillVersionReference {
  readonly skillId: string
  readonly revision: string
  readonly digest: string
}

/** 同一已接纳 Turn 的有界技能目录。 */
export interface TurnSkillBinding {
  readonly catalogRevision: number
  readonly entries: readonly SkillVersionReference[]
}

/** 出站连接与目录的精确身份。运行时路由和凭据不进入快照。 */
export interface McpServerReference {
  readonly serverId: string
  readonly serverRevision: string
}

export interface TurnMcpBinding extends McpServerReference {
  readonly connectionId: string
  readonly catalogRevision: string
  readonly tools: readonly ToolRegistrationReference[]
}

/** 目录引用只包含本地身份与不可变专家版本。 */
export interface ExpertVersionReference {
  readonly expertId: string
  readonly expertRevision: string
}

export interface TurnExpertBinding {
  readonly catalogRevision: number
  readonly entries: readonly ExpertVersionReference[]
}

/** ACP Agent 的独立配置选择，不把外部 Agent 当成本地单步模型 Provider。 */
export interface AcpAgentSelectionReference {
  /** 平台 ACP 配置目录中的身份，不是 AgentDefinition、进程或 ACP session ID。 */
  readonly agentId: string
  /** 已解析的 ACP 配置版本；启动参数、凭据与会话句柄留在适配器中。 */
  readonly revision: string
}

/** 所选 Driver 的实际能力快照；能力声明不能代替功能开放、授权或当前可用性检查。 */
type DriverSnapshot<TKind extends DriverKind> = {
  /** 固定驱动种类，取值必须属于 protocol 的 DriverKind。 */
  readonly kind: TKind
  /** 复用 protocol 能力类型，仅将数据字段改为只读，不重建能力集合。 */
  readonly capabilities: Readonly<DriverCapabilities>
}

/**
 * 每个 Turn 只选择一个 Driver：内置 Loop 必须选模型，ACP 必须选独立 Agent 配置。
 * tool-task 运行确定性工具任务，不携带本地模型选择；任务输入由执行入口另行提供。
 */
export type DriverConfigurationSnapshot =
  | (DriverSnapshot<'native-loop'> & {
      /** 已解析的本地单步模型选择，不允许 Driver 自行读取另一个默认模型。 */
      readonly model: ModelSelectionReference
      /** 可选的本地只读技能绑定，历史记录可省略。 */
      readonly skills?: TurnSkillBinding
      /** Turn 接纳所绑定的出站 MCP 注册。 */
      readonly mcp?: readonly TurnMcpBinding[]
      /** 宿主选定的只读 A2A 专家目录。 */
      readonly experts?: TurnExpertBinding
      readonly browserRead?: TurnBrowserRead
      /** 内置 Loop 不同时驱动外部 ACP Agent。 */
      readonly acp?: never
    })
  | (DriverSnapshot<'acp'> & {
      /** 外部 Agent 的固定配置，不暴露其内部模型和工具循环。 */
      readonly acp: AcpAgentSelectionReference
      /** ACP 的内部模型由外部 Agent 管理，不再嵌套本地 Loop。 */
      readonly model?: never
      readonly skills?: never
    })
  | (DriverSnapshot<'tool-task'> & {
      /** 确定性工具任务不启动本地模型循环。 */
      readonly model?: never
      /** 确定性工具任务不启动外部 ACP 循环。 */
      readonly acp?: never
      readonly skills?: never
    })

/**
 * 接纳时由服务端确定的本轮配置；配置更新只影响后续显式解析的执行。
 * 不包含身份凭据、授权、预算、资源或传输限制；它们保留各自的权威来源。
 */
export interface TurnConfigurationSnapshot {
  /** 整份已解析快照的版本，独立于包、应用协议、事件格式和数据库版本。 */
  readonly revision: string
  /** 配置所属 Profile，运行时须与上下文主体及目标 Thread 核对。 */
  readonly profileId: ExecutionPrincipal['profileId']
  /** 本轮绑定的 Agent 定义与版本，客户端参数不能覆盖已接纳绑定。 */
  readonly agent: AgentDefinitionReference
  /** Native Loop 和 ACP 可固定已接纳的 Preset，旧记录可省略。 */
  readonly preset?: PresetReference
  /** 唯一驱动、实际能力和相应选择，不表示驱动当前仍然可派发。 */
  readonly driver: DriverConfigurationSnapshot
}
