/**
 * Core 使用的模型上下文组装端口，只消费已物化的可信快照并返回稳定数据。
 * 不读取公共 Item 摘要冒充完整历史，不派发模型/工具，也不在组装时提交压缩或改写事实。
 */

import type { ToolCallItemPayload } from '@browseros/harness-protocol/app/item'
import type { TurnError } from '@browseros/harness-protocol/app/turn'
import type { ThreadEventCursor } from '@browseros/harness-protocol/events/envelope'
import type { AgentDefinitionReference } from '../configuration'
import type {
  ExecutionResourceReference,
  TurnExecutionContext,
} from '../execution-context'
import type { DriverExecutionRequest } from '../execution-driver'
import type {
  ModelCallIdentity,
  ModelConfigurationSnapshot,
  ModelInput,
  ModelMessage,
  ModelRequestSnapshot,
  ModelResult,
  ModelTextPart,
  ModelToolDefinition,
} from './model'

/** Core 的内部模型历史生产与 Context 消费使用同一版本标记。 */
export const MODEL_HISTORY_PROJECTOR_VERSION = 1

/** 同一 Thread 的内部历史观察边界，独立记录事件水位、投影版本与有效历史版本。 */
export interface ContextHistoryBoundary {
  /** 真实 Profile 归属，须与执行主体及持久记录一致。 */
  readonly profileId: TurnExecutionContext['principal']['profileId']
  /** 仅限当前实际 Thread，不将父子 Thread 的序号放到同一坐标中比较。 */
  readonly threadId: TurnExecutionContext['execution']['threadId']
  /** 捕获的公共事实水位，不是历史数组下标或私有模型 attempt 的计数。 */
  readonly throughSeq: ThreadEventCursor
  /** 内部模型历史投影的正安全整数版本，独立于公共投影、事件格式和迁移版本。 */
  readonly projectorVersion: number
  /** 完整有效历史的不可变版本；私有记录或压缩改变时，即使水位不变也必须改变。 */
  readonly revision: string
}

/** 已提交的内部压缩检查点，不等于公开 context_compaction Item 的展示说明。 */
export interface ContextCompactionCheckpoint {
  /** Core/压缩服务分配的持久身份，不使用 RPC 或本次模型请求身份替代。 */
  readonly compactionId: string
  /** 检查点内容的不可变版本，不允许重放时直接改读最新摘要。 */
  readonly revision: string
  /** 创建摘要时使用的原始完整历史边界，须属于当前 Profile/Thread。 */
  readonly source: ContextHistoryBoundary
  /** 按当时历史顺序连续覆盖的非空单元集合，不用事件 seq 假装消息位置。 */
  readonly coveredUnitIds: readonly [string, ...string[]]
  /** 生成摘要的策略身份，具体算法留在 compaction 领域。 */
  readonly strategyId: string
  /** 固定策略版本，与模型/事件/投影版本分别管理。 */
  readonly strategyRevision: string
  /** 摘要以带来源的数据消息进入模型，不能提升为系统指令或捏造工具结果。 */
  readonly summary: Extract<ModelMessage, { role: 'user' }>
  /** 摘要内容摘要，格式和计算规则随生产者版本固定；不能当作访问凭据。 */
  readonly digest: string
}

/** 可追踪来源的封闭联合；来源标签只是关联，不能证明授权、真实性或提升内容权限。 */
export type ContextSource =
  | {
      /** 当前 Thread 已提交事实的固定区间 (afterSeq, throughSeq]。 */
      readonly type: 'events'
      /** 左开边界，必须早于结束边界。 */
      readonly afterSeq: ThreadEventCursor
      /** 右闭边界，不能超过本次历史捕获水位。 */
      readonly throughSeq: ThreadEventCursor
    }
  | {
      /** 内部模型记录单独关联 attempt，不能从公共文本 Item 推断其完整内容。 */
      readonly type: 'model-response'
      /** 该历史调用的真实 Turn，可以早于当前 Turn，不能用当前活动 Turn 代替。 */
      readonly turnId: TurnExecutionContext['execution']['turnId']
      /** 实际历史模型调用身份，而非当前待生成请求的身份。 */
      readonly call: ModelCallIdentity
      /** 保留原结果分类；失败/取消内容如何入模仍须由可信投影明确处理。 */
      readonly status: ModelResult['status']
    }
  | {
      /** 指向实际执行账本，不能将模型 call ID 当作此身份。 */
      readonly type: 'tool-invocation'
      /** 原实际调用所属 Turn，与当前组装的 Turn 分开核对。 */
      readonly turnId: TurnExecutionContext['execution']['turnId']
      /** 与完整工具反馈配对的真实调用。 */
      readonly invocationId: ToolCallItemPayload['invocationId']
    }
  | {
      /** 可信 Host/平台发布的指令段，普通运行数据不能自报此来源获得指令权限。 */
      readonly type: 'platform-instruction'
      /** 指令段的稳定身份。 */
      readonly sectionId: string
      /** 固定发布版本。 */
      readonly revision: string
      /** 对应实际内容的非秘密摘要。 */
      readonly digest: string
    }
  | {
      /** 绑定本 Turn 的 Agent 定义中的明确指令段。 */
      readonly type: 'agent-definition'
      /** 复用已确定版本的定义身份，不重新声明完整 AgentDefinition。 */
      readonly definition: AgentDefinitionReference
      /** 定义内的指令段身份。 */
      readonly sectionId: string
      /** 对应实际内容的摘要。 */
      readonly digest: string
    }
  | {
      /** 已解析并允许作为指令加载的技能，出现引用不等于已授权。 */
      readonly type: 'skill'
      /** 技能服务中的稳定身份。 */
      readonly skillId: string
      /** 已加载内容版本，不在组装中读取最新技能。 */
      readonly revision: string
      /** 已加载内容的摘要。 */
      readonly digest: string
    }
  | {
      /** 页面、文件或专家输出等外部事实只能作为带来源数据。 */
      readonly type: 'resource'
      /** 复用受控资源引用，不接收本地路径、原生 grants 或凭据。 */
      readonly resource: ExecutionResourceReference
      /** 本次物化内容的版本，不是要求组装器读取 live 资源。 */
      readonly revision: string
      /** 物化内容摘要。 */
      readonly digest: string
    }
  | {
      /** 已捕获的时间/环境等运行事实，与平台指令分开。 */
      readonly type: 'runtime-fact'
      /** 事实生产者身份，不是服务容器或读取回调。 */
      readonly contributorId: string
      /** 本次事实快照的不可变版本。 */
      readonly revision: string
      /** 本次事实内容摘要。 */
      readonly digest: string
    }
  | {
      /** 对本次模型可见工具描述的版本关联，不授予执行权。 */
      readonly type: 'tool-definition'
      /** 必须与对应 ModelToolDefinition.name 一致。 */
      readonly toolName: ModelToolDefinition['name']
      /** 已捕获的注册/描述版本。 */
      readonly revision: string
      /** Schema 与描述的内容摘要，不能用名称替代版本检查。 */
      readonly digest: string
    }
  | {
      /** 已提交并校验过覆盖范围的内部压缩来源。 */
      readonly type: 'compaction'
      /** 完整摘要及其原始边界，不能从公共摘要说明反向补造。 */
      readonly checkpoint: ContextCompactionCheckpoint
    }

/** 可信历史投影提供的不可拆分单元，单元边界须保持工具提议/实际反馈配对。 */
export interface ContextHistoryUnit {
  /** 当前投影中稳定且唯一的单元身份，不是数组下标或 Thread seq。 */
  readonly unitId: string
  /** 当前输入、未决事项等 required 单元不得压缩或静默删除。 */
  readonly retention: 'required' | 'compactable'
  /** 非空来源集合，必须能在该历史版本中核对。 */
  readonly sources: readonly [ContextSource, ...ContextSource[]]
  /** 完整规范消息，保留角色、原始参数、真实 invocationId 和 indeterminate 状态。 */
  readonly messages: readonly [ModelMessage, ...ModelMessage[]]
}

/** Core 在同一逻辑观察点取得的完整内部历史，不是 history/read 的公共分页结果。 */
export interface ContextHistorySnapshot {
  /** 事件和私有模型/工具记录共同对应的稳定边界，不允许跨观察点拼接。 */
  readonly boundary: ContextHistoryBoundary
  /** 当前授权主体的活跃接纳输入定位，已结束或当前主体不可见时为 null。 */
  readonly activeInput: {
    readonly turnId: TurnExecutionContext['execution']['turnId']
    readonly unitId: ContextHistoryUnit['unitId']
  } | null
  /** 全部有效历史按顺序物化；当前已接纳输入已经在其中，不再另行追加一次。 */
  readonly units: readonly ContextHistoryUnit[]
}

/** 已解析指令贡献，仅接受明确受信任的指令来源，并保持传入顺序。 */
export interface ContextInstruction {
  /** resource/runtime-fact/模型/工具/压缩来源不能直接提升为系统指令。 */
  readonly source: Extract<
    ContextSource,
    { type: 'platform-instruction' | 'agent-definition' | 'skill' }
  >
  /** 非空文本集合，实际原文、摘要及版本仍须核对。 */
  readonly content: readonly [ModelTextPart, ...ModelTextPart[]]
}

/** 已物化的动态数据，组装器按固定策略加来源标识并放入 user 数据消息。 */
export interface ContextDataContribution {
  /** 外部资源和运行事实分别保留来源，不能传入助手角色或工具结果。 */
  readonly source: Extract<ContextSource, { type: 'resource' | 'runtime-fact' }>
  /** 非空原文，标注和包装也必须计入最终 token/字节容量。 */
  readonly content: readonly [ModelTextPart, ...ModelTextPart[]]
}

/** 当前工具描述与其固定来源配对，不在组装阶段查询/执行 live 工具。 */
export interface ContextToolContribution {
  /** 必须核对当前注册、名称及摘要，来源标签不代替权限判断。 */
  readonly source: Extract<ContextSource, { type: 'tool-definition' }>
  /** 复用模型端口的纯数据 Schema，不复制工具 DTO 或派发接口。 */
  readonly definition: ModelToolDefinition
}

/** Core 解析的本次容量限制，显式给出且不得被贡献者或组装器放宽。 */
export interface ContextLimits {
  /** 完整请求输入 token 上限，已预留模型输出及安全余量；未知模型上限不是无限。 */
  readonly maxInputTokens: number
  /** 规范 ModelInput 的完整 UTF-8 JSON 字节上限，不等于 Provider wire 字节数。 */
  readonly maxInputBytes: number
  /** 最终消息数上限，不能只限制历史而漏算动态数据与摘要包装。 */
  readonly maxMessages: number
  /** 最终工具数上限，允许 0；工具可见性仍不授予执行权限。 */
  readonly maxTools: number
  /** 最终指令文本块数上限，贡献展开后仍须检查。 */
  readonly maxInstructionParts: number
  /** 边界、组装版本、来源与 token 估算元数据的字节上限，不包含请求正文。 */
  readonly maxMetadataBytes: number
}

/** 完整输入及适配器封装开销的 token 估算；估算值不是 Provider 已报告用量。 */
export interface ContextTokenEstimate {
  /** 与精确模型/适配器匹配的估算器身份。 */
  readonly estimatorId: string
  /** 固定算法、词表与封装规则的版本。 */
  readonly estimatorRevision: string
  /** 有依据的估计值；无法估算时为 null，不能当作 0。 */
  readonly estimatedTokens: number | null
  /** 可保证的保守上界；仅有经验估计时仍为 null，不能冒充确定上界。 */
  readonly upperBoundTokens: number | null
}

/** 当前完整候选的计量，所有数值和安全整数关系由实现核对。 */
export interface ContextMeasurement {
  /** 最终规范 ModelInput 的 UTF-8 JSON 字节数。 */
  readonly inputBytes: number
  /** 对 { boundary, assemblyRevision, provenance, tokens } 作紧凑 JSON 的 UTF-8 字节数。 */
  readonly metadataBytes: number
  /** 包含指令、历史、工具描述、动态数据和模型封装的累计 token 估算。 */
  readonly tokens: ContextTokenEstimate
}

/** 最终输入位置与来源的完整对应；不能用消息位置或来源标签伪装事件身份。 */
export type ContextProvenance =
  | {
      /** 每个实际指令块都须有且只有一个对应项。 */
      readonly target: 'instruction'
      /** ModelInput.instructions 中从 0 开始的块位置。 */
      readonly index: number
      /** 不允许外部资源被映射为指令。 */
      readonly sources: readonly [
        ContextInstruction['source'],
        ...ContextInstruction['source'][],
      ]
    }
  | {
      /** 每条实际消息都须有且只有一个对应项，历史单元可以展开为多条消息。 */
      readonly target: 'message'
      /** ModelInput.messages 中从 0 开始的位置。 */
      readonly index: number
      /** 该条消息的非空真实来源，不能静默删除失败/取消/未知结果关联。 */
      readonly sources: readonly [ContextSource, ...ContextSource[]]
    }
  | {
      /** 每个实际工具描述都须有且只有一个对应项。 */
      readonly target: 'tool'
      /** ModelInput.tools 中从 0 开始的位置。 */
      readonly index: number
      /** 与本工具名称、描述及 Schema 完全对应的固定来源。 */
      readonly sources: readonly [
        ContextToolContribution['source'],
        ...ContextToolContribution['source'][],
      ]
    }

/** 可供 Core 记录并派发的数据结果，仍须由 Core 确认目标、预算和当前权限。 */
export interface ContextSnapshot {
  /** 本次固定历史边界，不能在返回时改成 live 最新水位。 */
  readonly boundary: ContextHistoryBoundary
  /** 固定组装/来源标注/归一化规则的版本，不是数据库迁移版本。 */
  readonly assemblyRevision: string
  /** 复用完整模型请求快照；call/configuration 必须与准备阶段捕获值一致。 */
  readonly request: ModelRequestSnapshot
  /** 完整来源映射，不因消息已被压缩就删除其检查点关联。 */
  readonly provenance: readonly ContextProvenance[]
  /** ready 必须有可验证的 token 上界，不能把经验估计或未知当作已满足容量。 */
  readonly measurement: ContextMeasurement & {
    /** 收窄为已知上界，实际是否小于有效限制仍须运行时检查。 */
    readonly tokens: ContextTokenEstimate & {
      readonly upperBoundTokens: number
    }
  }
}

/** 只描述安全压缩候选，实际摘要生成、预算、版本比较及提交由 Core 协调。 */
export interface ContextCompactionPlan {
  /** 候选来自的精确历史版本；提交时要比较 revision，不能只比较 throughSeq。 */
  readonly boundary: ContextHistoryBoundary
  /** 有序连续且均为 compactable 的非空单元，两侧工具配对必须平衡。 */
  readonly unitIds: readonly [string, ...string[]]
  /** 重新组装后的完整输入目标，不是允许摘要单独占用的 token 数。 */
  readonly targetInputTokens: ContextLimits['maxInputTokens']
}

/** 一次普通 native-loop step 的组装输入，所有贡献都已由可信 owner 物化。 */
export interface ContextAssemblyRequest {
  /** 真实执行主体、授权、预算、资源和独立 Turn 取消。 */
  readonly context: TurnExecutionContext
  /** 复用模型调用身份；压缩辅助请求另由 Core 监督，不能在此递归组装主 Loop。 */
  readonly call: ModelCallIdentity & {
    /** 这里只接受普通 step，静态拒绝 compaction 用途的递归入口。 */
    readonly purpose: Extract<ModelCallIdentity['purpose'], { type: 'step' }>
  }
  /** 复用已有 native-loop 配置分支，保留 Agent/整份配置版本，拒绝 ACP/tool-task。 */
  readonly turnConfiguration: DriverExecutionRequest<'native-loop'>['configuration']
  /** 已准备模型的固定配置和能力；不传入可 execute 的模型句柄。 */
  readonly model: ModelConfigurationSnapshot
  /** 已固定的组装规则，失效时失败，不在运行中改读最新规则或 Hook 集合。 */
  readonly assemblyRevision: string
  /** 当前 Thread 的完整模型历史快照，不自行打开数据库或用公共摘要补齐。 */
  readonly history: ContextHistorySnapshot
  /** 按可信 owner 已确定的顺序输入指令贡献。 */
  readonly instructions: readonly ContextInstruction[]
  /** 按固定规则注入并标注来源的数据，不自动读取页面、文件或系统时钟。 */
  readonly data: readonly ContextDataContribution[]
  /** 固定且已过滤的工具描述，名称唯一性及注册/版本仍须核对。 */
  readonly tools: readonly ContextToolContribution[]
  /** 与最终工具列表保持一致，不允许空工具列表仍使用 auto。 */
  readonly toolChoice: ModelInput['toolChoice']
  /** 可信 Core 解析的有效限制，输出预留不得小于已准备 maxOutputTokens。 */
  readonly limits: ContextLimits
  /** 本次组装取消；与 context.signal 任一触发都停止本操作，不能反向取消整个 Turn。 */
  readonly signal: AbortSignal
}

/** 只有 ready 携带可派发快照；容量/压缩需求不伪装成已完成的请求。 */
export type ContextAssemblyResult =
  | {
      /** 全部变换、来源和容量检查结束后的稳定结果。 */
      readonly status: 'ready'
      /** Core 仍须保存该请求和来源，并核对准备句柄及当前执行资格后才能派发。 */
      readonly snapshot: ContextSnapshot
      /** ready 不同时携带未执行的压缩计划。 */
      readonly plan?: never
    }
  | {
      /** 尚无可派发请求，Core 可选择压缩服务并监督独立辅助请求。 */
      readonly status: 'compaction-required'
      /** 安全候选不保证摘要成功或一定变小；提交后必须重新组装并计量。 */
      readonly plan: ContextCompactionPlan
      /** 完整候选的计量，不是已经压缩后的结果。 */
      readonly measurement: ContextMeasurement
      /** 未完成容量检查的候选不能作为快照发布。 */
      readonly snapshot?: never
    }
  | {
      /** 没有安全可派发结果，也没有可自动执行的压缩动作。 */
      readonly status: 'blocked'
      /** 内部分类，未新增公共 RPC 错误码。 */
      readonly reason:
        | 'capacity'
        | 'token-count-unknown'
        | 'invalid-history'
        | 'unsupported'
      /** 复用脱敏错误摘要，不传递底层异常、秘密或 AbortSignal.reason。 */
      readonly error: Readonly<TurnError>
      /** 历史无效等情况下可以没有计量，null 不能当作零容量。 */
      readonly measurement: ContextMeasurement | null
      /** blocked 不带可派发快照。 */
      readonly snapshot?: never
      /** blocked 不要求 Core 自动执行压缩。 */
      readonly plan?: never
    }

/** context 服务实现的窄端口，不拥有运行 Loop、持久化、模型派发或服务容器。 */
export interface ContextService {
  /**
   * 在固定边界/版本上组装完整输入，变换全部完成后再物化来源、计量与稳定快照。
   * 身份/版本/配对/required 保留及完整容量关系须检查；不补造缺失工具结果。
   * 已取消不启动，期间取消 reject；返回/拒绝前收回本操作资源，不转移活动句柄。
   * 结果不保留 signal 控制，之后取消由 Core 继续阻止派发；真正的请求记录另行提交。
   */
  readonly assemble: (
    request: ContextAssemblyRequest,
  ) => Promise<ContextAssemblyResult>
}
