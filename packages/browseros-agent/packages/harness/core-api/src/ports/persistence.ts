import type {
  ContextEvidence,
  ContextReadResult,
  InspectionTarget,
} from '@browseros/harness-protocol/app/inspection'
/**
 * Core 的统一持久化端口，只声明事务、仓储与一致读取契约。
 * Core 决定领域规则和投影，Storage 实现原子性、隔离、约束与耐久性，不在此引入 SQL。
 */

import type { AgentExecutionResult } from '@browseros/harness-protocol/app/agent-execution'
import type {
  ApprovalRespondResult,
  PendingApproval,
} from '@browseros/harness-protocol/app/approval'
import type {
  EventsReadParams,
  EventsReadResult,
} from '@browseros/harness-protocol/app/event-stream'
import type {
  HistoryReadParams,
  HistoryReadResult,
} from '@browseros/harness-protocol/app/history'
import type {
  DelegationReference,
  ItemError,
  ThreadItem,
} from '@browseros/harness-protocol/app/item'
import type {
  Thread,
  ThreadListParams,
  ThreadListResult,
  ThreadSnapshot,
} from '@browseros/harness-protocol/app/thread'
import type {
  Turn,
  TurnSnapshot,
  TurnStartParams,
  TurnStartResult,
} from '@browseros/harness-protocol/app/turn'
import type {
  HarnessEventEnvelope,
  ThreadEventCursor,
} from '@browseros/harness-protocol/events/envelope'
import type {
  DelegationSettledEvent,
  HarnessLifecycleEvent,
} from '@browseros/harness-protocol/events/lifecycle'
import type { TurnConfigurationSnapshot } from '../configuration'
import type {
  ExecutionBudgetLimits,
  ExecutionContext,
  TurnExecutionContext,
  TurnExecutionIdentity,
} from '../execution-context'
import type { ContextCompactionCheckpoint } from './context'
import type { RemoteTaskReader, RemoteTaskRepository } from './expert-task'
import type {
  ModelCallIdentity,
  ModelRequestSnapshot,
  ModelResult,
  ModelTextPart,
} from './model'
import type {
  ToolApprovalConsumption,
  ToolEffects,
  ToolInvocationOrigin,
  ToolInvocationOutcome,
  ToolInvocationSnapshot,
} from './tool-executor'

/** 原父派发身份和独立子执行的私有关联。子接纳的有效额度即本边的预留。 */
export interface PersistedLocalDelegation {
  readonly parent: TurnExecutionIdentity
  readonly parentItemId: string
  readonly parentInvocationId: string
  readonly authorizationRevision: string
  readonly reference: DelegationReference
  readonly child: TurnExecutionIdentity
  readonly childRequestId: string
  readonly parentSeq: number
}

export interface LocalDelegationReader {
  /** 按原父调用查询已提交的子结算事实。 */
  readonly settlement?: (
    edge: PersistedLocalDelegation,
  ) => Promise<ReadonlyData<DelegationSettledEvent> | null>
  readonly find: (
    parentThreadId: string,
    parentInvocationId: string,
  ) => Promise<PersistedLocalDelegation | null>
  readonly parentOf: (
    childThreadId: string,
    childTurnId: string,
  ) => Promise<PersistedLocalDelegation | null>
  readonly children: (
    parentThreadId: string,
    parentTurnId: string,
    activeOnly?: boolean,
  ) => Promise<readonly PersistedLocalDelegation[]>
}

/** 只转换协议和持久数据，不将事务函数、signal 或仓储句柄转成 JSON。 */
type ReadonlyData<TData> = TData extends readonly (infer TItem)[]
  ? ReadonlyDataArray<TItem>
  : TData extends object
    ? { readonly [TKey in keyof TData]: ReadonlyData<TData[TKey]> }
    : TData

/** 延迟展开数组，保留持久记录和事件载荷的嵌套只读约束。 */
interface ReadonlyDataArray<TItem> extends ReadonlyArray<ReadonlyData<TItem>> {}

/** 已解析的持久化访问范围；它不是凭据，也不从工具执行的 readOnly 推导写权限。 */
export type PersistenceScope = Readonly<
  Pick<ExecutionContext, 'hostEpoch' | 'principal'>
> & {
  /** 持久化授权范围及策略版本关联，仍须核对当前权限和真实归属。 */
  readonly authorization: Readonly<
    Pick<ExecutionContext['authorization'], 'scopeId' | 'policyRevision'>
  >
} & (
    | {
        /** 只允许查询持久记录。 */
        readonly access: 'read'
      }
    | {
        /** 允许 Core 持久化事实，不代表可以写入工具目标资源。 */
        readonly access: 'write'
      }
  )

/** 单次数据库操作的取消和调度选项。 */
export interface PersistenceOperationOptions {
  /** 可信取消或审批操作可使用后端的保留名额。授权及事务规则仍按原 scope 核对。 */
  readonly priority?: 'control'

  /** 提交已确认后触发取消也不能把结果改成回滚；未知提交结果必须另行核对。 */
  readonly signal?: AbortSignal
}

/** 存储在当前事务内分配的元数据；事件工厂只补充业务内容，不能改写这些字段。 */
export type PersistenceEventPosition = Readonly<
  Pick<
    HarnessEventEnvelope,
    | 'schemaVersion'
    | 'eventId'
    | 'profileId'
    | 'threadId'
    | 'seq'
    | 'occurredAt'
  >
>

/** 不可变的 Turn 接纳记录。重复提交按原请求核对并返回原凭据。 */
export interface PersistedTurnAdmission {
  /** 保存已解析的 Turn 输入和请求预算。工具任务另保存私有摘要。 */
  readonly request: ReadonlyData<TurnStartParams>
  /** 仅内部工具任务保存原注册与参数的摘要。历史文本接纳省略此字段。 */
  readonly toolTaskFingerprint?: string
  /** 原 Tab 授予的私有摘要。重放不恢复活授权。 */
  readonly browserGrantFingerprint?: string
  /** 原 created 接纳凭据，不随当前 Turn 状态更新。 */
  readonly receipt: Readonly<TurnStartResult>
  /** 接纳时固定的非秘密配置引用。 */
  readonly configuration: TurnConfigurationSnapshot
  /**
   * 保存实际主体、执行/父子身份、有效预算、期限及历史授权关联。
   * 不保存 AbortSignal、活动资源句柄或原生 grants；重放不恢复旧权限或启动执行。
   */
  readonly context: Readonly<
    Pick<
      TurnExecutionContext,
      | 'hostEpoch'
      | 'principal'
      | 'execution'
      | 'lineage'
      | 'authorization'
      | 'budget'
      | 'deadlineAt'
    >
  >
}

/** 首次接纳保存真实来源的准备快照，后续才写入完整 intent 和授权。 */
export type InitialToolInvocation = Extract<
  ToolInvocationSnapshot,
  { status: 'prepared' }
> & {
  readonly intent: null
}

/** 私有审批保留原请求、事件定位及独立的一次性消费。 */
export interface PersistedToolApproval {
  readonly request: Readonly<PendingApproval>
  readonly itemId: ThreadItem['itemId']
  readonly requestedSeq: ThreadEventCursor
  readonly intentRevision: string
  readonly decision: Readonly<ApprovalRespondResult> | null
  readonly closed: 'expired' | 'cancelled' | null
  readonly consumption: ToolApprovalConsumption | null
}

/** 完整输出不合规时，保留已经观察到的有限派发和效果证据。 */
export interface PersistedToolObservation {
  readonly ok: false
  readonly observedStatus: ToolInvocationOutcome['status']
  readonly dispatch: ToolInvocationOutcome['dispatch']
  readonly error: Readonly<ItemError>
  readonly effects: ToolEffects | null
}

/** 模型调用点查关联同一执行实例、逻辑请求与尝试。 */
export interface ModelAttemptTarget {
  readonly execution: TurnExecutionContext['execution']
  readonly call: ModelCallIdentity
}

/** 当前执行原账户的可用模型余额。null 表示该项无上限。 */
export type RemainingModelBudget = Pick<
  ExecutionBudgetLimits,
  'maxModelAttempts' | 'maxInputTokens' | 'maxOutputTokens'
>

/** 保留监督结果和独立的 Provider 观察，取消后仍可有已知用量。 */
export interface ModelAttemptSettlement {
  readonly settledAt: number
  readonly status: ModelResult['status'] | 'faulted'
  readonly result: ModelResult | null
}

export interface PersistedModelAttempt {
  readonly hostEpoch: TurnExecutionContext['hostEpoch']
  readonly execution: ModelAttemptTarget['execution']
  readonly recordedAt: number
  readonly request: ModelRequestSnapshot
  /** 完整输入的预留上界。旧记录或未计量记录保留 null。 */
  readonly inputUpperBoundTokens: number | null
  /** null 表示原结算尚未记录，重启后派发与计费仍可能未知。 */
  readonly settlement: ModelAttemptSettlement | null
}

/** 同一次读取事务中的历史事实，Core 从完整输入、结果和工具反馈重建模型消息。 */
export interface PersistedModelHistoryFacts {
  /** 有效历史的顺序索引只带身份，摘要正文来自已校验的检查点。 */
  readonly effective?: {
    readonly order: readonly string[]
    readonly checkpoints: readonly ContextCompactionCheckpoint[]
  }
  readonly throughSeq: ThreadEventCursor
  readonly activeTurnId: ThreadSnapshot['activeTurnId']
  readonly inputs: readonly {
    readonly turnId: Turn['turnId']
    readonly seq: ThreadEventCursor
    readonly content: readonly ModelTextPart[]
  }[]
  /** 普通 step 的投影事实，辅助压缩尝试按原调用身份点查。 */
  readonly attempts: readonly {
    readonly turnId: Turn['turnId']
    readonly call: ModelCallIdentity
    readonly settlement: ModelAttemptSettlement | null
  }[]
  readonly tools: readonly (ToolInvocationSnapshot & {
    readonly origin: Extract<ToolInvocationOrigin, { source: 'model' }>
  })[]
}

/** 公共 Thread/Turn/Item 投影检查点，不冒充完整执行状态或模型上下文检查点。 */
export interface ThreadProjectionCheckpoint {
  /** Core 投影算法的正安全整数版本，独立于事件格式及数据库迁移版本。 */
  readonly projectorVersion: number
  /** 检查点的 Profile/Thread 与 throughSeq 从同一快照取得。 */
  readonly snapshot: ReadonlyData<ThreadSnapshot>
  /** 该边界上的完整公共 Turn 投影，不能混入之后的状态。 */
  readonly turns: readonly ReadonlyData<Turn>[]
  /** 该边界上的完整公共 Item 投影，按创建序号排列。 */
  readonly items: readonly ReadonlyData<ThreadItem>[]
}

/**
 * 同一读取快照中的受控仓储，只读入口不启动运行、不修复日志，也不提供 SQL/KV 逃生口。
 * 所有查询由外层 scope 绑定 Profile/主体/授权范围，不能先跨范围读取再靠 UI 过滤。
 * 句柄仅在回调期间有效；可返回已物化数据，不能让游标、事务或仓储逃逸后继续使用。
 */
export interface PersistenceReadView {
  /** 签名检查只读取原主体的接纳边界、脱敏计量和公开压缩信息。 */
  readonly inspection?: {
    readonly currentHost: (
      target: InspectionTarget & { throughSeq: number },
    ) => Promise<boolean>
    readonly background: (
      threadId: string,
      turnId: string,
    ) => Promise<
      | { threadId: string; workflowRunId: string }
      | { threadId: string; jobId: string }
      | null
    >
    readonly owns: (
      target: InspectionTarget & { throughSeq: number },
    ) => Promise<boolean>
    readonly context: (
      target: InspectionTarget & { throughSeq: number },
      latestThroughSeq: number,
      publicSummary: boolean,
    ) => Promise<ContextReadResult>
  }
  readonly jobs?: import('./job-execution').JobReader
  /** 可信 Host 范围下的独立 Goal 投影。 */
  readonly goals?: import('./goal').GoalReader
  /** 可信 Host 的计划草稿与确认关联。 */
  readonly questions?: import('./interaction').QuestionReader
  readonly plans?: import('./plan').PlanReader
  readonly workflows?: import('./workflow').WorkflowReader
  readonly expertTasks?: RemoteTaskReader
  /** 仅限专用配置范围，目录读取和任务授权不隐含此能力。 */
  readonly expertRegistrations?: import('./expert-registration').ExpertRegistrationReader
  readonly expertConfigChanges?: import('./expert-config-change').ExpertConfigChangeReader
  readonly expertUnregistrations?: import('./expert-registration').ExpertUnregistrationReader
  readonly pluginSettings?: import('./plugin-settings').PluginSettingsReader
  readonly expertSettings?: import('./expert-settings').ExpertSettingsReader
  /** 只按当前授权读取，涉及父子两条 Thread。 */
  readonly delegations?: LocalDelegationReader
  /** 当前公共投影版本；不支持的检查点不能按当前结构直接加载。 */
  readonly projectorVersion: ThreadProjectionCheckpoint['projectorVersion']
  /** 事件页必须校验为已知 lifecycle，固定数字窗口内不得静默漏失或忽略未来版本。 */
  readonly events: {
    /** 上界省略时在本快照中捕获；后续页仍须沿用返回的 throughSeq。 */
    readonly read: (
      params: ReadonlyData<EventsReadParams>,
    ) => Promise<ReadonlyData<EventsReadResult>>
  }
  /** Thread 元数据及活跃槽位投影；null 仅表示已授权范围内没有该记录。 */
  readonly threads: {
    /** 读取同一边界的元数据、activeTurnId 和 throughSeq。 */
    readonly read: (
      threadId: Thread['threadId'],
    ) => Promise<ReadonlyData<ThreadSnapshot> | null>
    /** 列表 cursor 仍不透明，授权先于筛选和分页；可返回带续页的空扫描页。 */
    readonly list: (
      params: ReadonlyData<ThreadListParams>,
    ) => Promise<ReadonlyData<ThreadListResult>>
  }
  /** Turn 定位必须同时提供 Thread 和 Turn，不能依赖调用者自报 Profile。 */
  readonly turns: {
    /** 仅供精确根会话定位范围使用，按接纳序号向前读取一个引用。 */
    readonly locate?: (
      threadId: string,
      throughSeq: number,
    ) => Promise<Readonly<{
      threadId: string
      turnId: string
      acceptedSeq: number
    }> | null>
    /** 返回同一快照边界上的状态，不以原接纳凭据替代当前状态。 */
    readonly read: (
      threadId: Thread['threadId'],
      turnId: Turn['turnId'],
    ) => Promise<ReadonlyData<TurnSnapshot> | null>
  }
  /** 公共展示投影与固定历史页，不包含完整工具参数、输出或模型请求。 */
  readonly items: {
    /** 读取当前快照中的指定 Item。 */
    readonly read: (
      threadId: Thread['threadId'],
      itemId: ThreadItem['itemId'],
    ) => Promise<ReadonlyData<ThreadItem> | null>
    /** 在当前读视图点查原 Turn 最后一条已完成的助手正文。 */
    readonly lastCompletedAssistant?: (
      threadId: Thread['threadId'],
      turnId: Turn['turnId'],
    ) => Promise<Readonly<{
      itemId: string
      itemSeq: number
      text: string
    }> | null>
    /** 旧 throughSeq 须读取其历史版本或重建，不能简单过滤掉已被更新的当前 Item。 */
    readonly history: (
      params: ReadonlyData<HistoryReadParams>,
    ) => Promise<ReadonlyData<HistoryReadResult>>
  }
  /** 接纳记录的唯一键为 scope Profile + Thread + clientRequestId，不能随内存清理丢失。 */
  readonly admissions: {
    /** 仅签名原执行授权可查固定目标。返回公开驱动投影，不借出原始接纳。 */
    readonly execution?: () => Promise<AgentExecutionResult | null>
    /** 续写前确认整条既有对话每一轮均有本主体的同类根接纳。没有证据时不得将历史交给模型。 */
    readonly ownsTranscript?: (
      threadId: string,
      agentDefinitionId: string,
    ) => Promise<boolean>
    /** 查找原始请求和凭据；Core 比较输入并判定重试或冲突。 */
    readonly find: (
      threadId: Thread['threadId'],
      clientRequestId: TurnStartParams['clientRequestId'],
    ) => Promise<PersistedTurnAdmission | null>
  }
  /** 当前主体获准查看的私有模型记录。调用身份与执行实例均须匹配。 */
  readonly modelAttempts: {
    readonly read: (
      target: ModelAttemptTarget,
    ) => Promise<PersistedModelAttempt | null>
    /** 默认读取原始记录。effective 仅对仍生效的检查点和未覆盖记录计数，超限时整次读取失败。 */
    readonly history: (
      threadId: Thread['threadId'],
      maxRecords: number,
      mode?: 'effective',
    ) => Promise<PersistedModelHistoryFacts | null>
    /** 只读取真实活跃执行的剩余额度。首次接纳在写事务中重新核对。 */
    readonly remainingBudget: (
      execution: ModelAttemptTarget['execution'],
    ) => Promise<RemainingModelBudget | null>
  }
  /** 同一事务快照内当前主体的私有上下文压缩检查点。 */
  readonly contextCompactions: {
    /** 按首次写入的 ID、检查点 revision 和完整来源边界核对提交。 */
    readonly read: (
      target: Pick<
        ContextCompactionCheckpoint,
        'compactionId' | 'revision' | 'source'
      >,
    ) => Promise<ContextCompactionCheckpoint | null>
    /** 按持久写入顺序返回同一 Thread 的检查点，超过上限时拒绝。 */
    readonly list: (
      threadId: Thread['threadId'],
      maxRecords: number,
    ) => Promise<readonly ContextCompactionCheckpoint[]>
  }
  /** 私有调用按当前 Profile、主体和原调用所属 Thread 的授权范围点查。 */
  readonly toolInvocations: {
    /** 原 Host 的历史记录可读，未找到当前范围内的记录时返回 null。 */
    readonly read: (
      invocationId: string,
    ) => Promise<ToolInvocationSnapshot | null>
    /** 用同一读视图定位固定任务的原调用，最多返回两条以识别歧义。 */
    readonly readTask?: (
      threadId: Thread['threadId'],
      turnId: Turn['turnId'],
    ) => Promise<
      readonly {
        readonly snapshot: ToolInvocationSnapshot
        readonly claimed: boolean
        /** 核销时的授权快照版本。派发和结算会继续推进 snapshot.revision。 */
        readonly claimedRevision?: string | null
      }[]
    >
    /** 私有审计能力由支持独立调用的后端提供。客户端来自已认证连接，Storage 另核对当前授权。 */
    readonly readAudit?: (
      target: { readonly clientId: string; readonly auditId: string },
      revision?: string,
    ) => Promise<{
      readonly hostEpoch: string
      readonly snapshot: ToolInvocationSnapshot
      readonly evidenceRevision: string
      readonly evidence: {
        readonly claimed: boolean
        readonly observation: PersistedToolObservation | null
      }
    } | null>
    /** 恢复查询保留排他占用和指定快照版本上的作用证据。 */
    readonly evidence: (
      invocationId: ToolInvocationSnapshot['invocationId'],
      revision: string,
    ) => Promise<{
      readonly claimed: boolean
      readonly observation: PersistedToolObservation | null
    } | null>
  }
  /** 当前主体可按真实调用身份读取唯一审批。 */
  readonly toolApprovals: {
    readonly read: (
      invocationId: string,
    ) => Promise<PersistedToolApproval | null>
    /** 读取本代 Turn 中原工具的待决候选，最多两条以检出歧义。 */
    readonly pendingForTurn?: (
      threadId: Thread['threadId'],
      turnId: Turn['turnId'],
      toolName: PendingApproval['toolName'],
      now: number,
    ) => Promise<readonly PersistedToolApproval[]>
  }
  /** 只读取公共投影检查点，恢复/回放仍由 Core 选择并校验事件后缀。 */
  readonly checkpoints: {
    /** 返回指定版本中不晚于目标边界的最近检查点，没有则 null；不得退回其他版本。 */
    readonly latest: (
      threadId: Thread['threadId'],
      throughSeq: ThreadEventCursor,
      projectorVersion: ThreadProjectionCheckpoint['projectorVersion'],
    ) => Promise<ThreadProjectionCheckpoint | null>
  }
}

/**
 * 同一写事务中的事件与类型化仓储；派生状态由 Core 计算，经此事务一起保存。
 * 任何写操作失败都使事务不可提交，即使回调捕获错误也不能提交部分结果。
 * 回调内可见自己的暂存写入；只有提交前校验完成的投影才可对外发布。
 */
export interface PersistenceTransaction extends PersistenceReadView {
  readonly writeJobs?: import('./job-execution').JobWriter
  readonly writeGoals?: import('./goal').GoalWriter
  /** 在同一 Turn 终态事务关闭遗留问答。 */
  readonly writeQuestions?: import('./interaction').QuestionWriter
  readonly writePlans?: import('./plan').PlanWriter
  readonly writeWorkflows?: import('./workflow').WorkflowWriter
  readonly writeExpertTasks?: RemoteTaskRepository
  readonly writeExpertRegistrations?: import('./expert-registration').ExpertRegistrationWriter
  readonly writeExpertConfigChanges?: import('./expert-config-change').ExpertConfigChangeWriter
  readonly writeExpertUnregistrations?: import('./expert-registration').ExpertUnregistrationWriter
  readonly writePluginSettings?: import('./plugin-settings').PluginSettingsWriter
  readonly writeExpertSettings?: import('./expert-settings').ExpertSettingsWriter
  /** 检查原授权占用、父子生存性与账户余额，再在同一事务预留并保存边。 */
  readonly insertLocalDelegation?: (
    record: PersistedLocalDelegation,
  ) => Promise<boolean>
  /** 支持增量投影的后端按提交水位维护完整检查点。只返回目标 Turn 的 Item、
   * 目标和活跃 Turn 的行，供本次写事务演算，不可将此工作集作为完整检查点保存。 */
  readonly readTurnProjection?: (
    threadId: string,
    turnId: string,
  ) => Promise<Pick<ThreadProjectionCheckpoint, 'turns' | 'items'>>

  /** 事件唯一追加入口，不允许覆盖/删除已提交事实或直接传入陌生事件名。 */
  readonly events: PersistenceReadView['events'] & {
    /**
     * 按 expectedThroughSeq 检查事务内当前日志头，分配下一正安全整数序号与唯一身份。
     * 纯同步工厂每次 append 最多调用一次；返回值须通过 lifecycle Schema，元数据须原样匹配。
     * 跨异步等待前物化稳定 JSON 快照，校验值必须就是保存值，不能再次读取 getter 或可变别名。
     * 返回仍是未提交事实；Thread 创建占 seq=1，其余事实/引用及 UTF-16 边界继续严格校验。
     */
    readonly append: <TEvent extends ReadonlyData<HarnessLifecycleEvent>>(
      threadId: Thread['threadId'],
      expectedThroughSeq: ThreadEventCursor,
      create: (position: PersistenceEventPosition) => TEvent,
    ) => Promise<ReadonlyData<TEvent>>
  }
  /** Thread 写入与创建事实/逻辑活跃槽位一起提交；此端口不决定公共或内部创建权限。 */
  readonly threads: PersistenceReadView['threads'] & {
    /** 暂存新 Thread，初始投影水位为 0 且无活跃 Turn；提交前必须补齐创建事实。 */
    readonly insert: (thread: ReadonlyData<Thread>) => Promise<void>
    /** 按旧投影水位比较更新；它与 append 的日志头比较是不同职责。 */
    readonly save: (
      snapshot: ReadonlyData<ThreadSnapshot>,
      expectedThroughSeq: ThreadEventCursor,
    ) => Promise<void>
  }
  /** Turn 状态仍由控制器决定，存储用外键/唯一约束阻止多活跃 Turn 与错误归属。 */
  readonly turns: PersistenceReadView['turns'] & {
    /** 只插入已接纳 created Turn，接纳记录和对应事实必须同事务存在。 */
    readonly insert: (
      turn: ReadonlyData<Turn> & { readonly status: 'created' },
    ) => Promise<void>
    /** 按当前状态比较更新，终态不可重开；cancelling 仍占活跃槽位。 */
    readonly save: (
      turn: ReadonlyData<Turn>,
      expectedStatus: Turn['status'],
    ) => Promise<void>
  }
  /** Item 只是可重建的公共投影，不能通过它反向派发工具或消费审批。 */
  readonly items: PersistenceReadView['items'] & {
    /** 首次记录必须与 item/created 事实和创建序号一致。 */
    readonly insert: (item: ReadonlyData<ThreadItem>) => Promise<void>
    /** 按旧 lastSeq 比较更新；新 lastSeq、文本累计和对应事实须一致。 */
    readonly save: (
      item: ReadonlyData<ThreadItem>,
      expectedLastSeq: ThreadItem['lastSeq'],
    ) => Promise<void>
  }
  /** 幂等记录只允许首次插入，不能将冲突输入覆盖为“重试成功”。 */
  readonly admissions: PersistenceReadView['admissions'] & {
    /** 核对所有身份、配置、预算与序号关联，并与 created Turn/事实一起提交。 */
    readonly insert: (admission: PersistedTurnAdmission) => Promise<void>
  }
  readonly modelAttempts: PersistenceReadView['modelAttempts'] & {
    /** 按原接纳预算核对累计额度并暂存原请求。只有确认首次提交才可派发。 */
    readonly admit: (
      attempt: Pick<
        PersistedModelAttempt,
        'execution' | 'recordedAt' | 'request'
      >,
      budget?: {
        /** Core 捕获的原预算，与事务内接纳事实一致才可登记。 */
        readonly expectedBudget: TurnExecutionContext['budget']
        /** 同一完整请求的输入上界。有限输入额度要求此值已知。 */
        readonly inputUpperBoundTokens: PersistedModelAttempt['inputUpperBoundTokens']
        readonly contextEvidence?: ContextEvidence
      },
    ) => Promise<boolean>
    /** 只结算原未结算尝试。返回 false 时按原身份只读核对，不能重发模型请求。 */
    readonly settle: (
      target: ModelAttemptTarget,
      settlement: ModelAttemptSettlement,
    ) => Promise<boolean>
  }
  readonly contextCompactions: PersistenceReadView['contextCompactions'] & {
    /** Core 先复核完整历史；过期水位、重复身份或已使用的来源版本返回 false。 */
    readonly insert: (
      checkpoint: ContextCompactionCheckpoint,
    ) => Promise<boolean>
  }
  /** 首次接纳由全库唯一 invocationId 保护，记录归属从可信写范围取得。 */
  readonly toolInvocations: PersistenceReadView['toolInvocations'] & {
    /** true 仅表示已暂存。重复时返回 false，调用方应回滚本次接纳事务。 */
    readonly admit: (initial: InitialToolInvocation) => Promise<boolean>
    /** 原版本和内容匹配才推进，必要审批在授权写入时原子消费。 */
    readonly advance: (
      previous: ToolInvocationSnapshot,
      next: ToolInvocationSnapshot,
    ) => Promise<boolean>
    /** 同一已授权版本只能占用一次，仍须在实际边界复核资源权限。 */
    readonly claim: (
      snapshot: Extract<ToolInvocationSnapshot, { status: 'authorized' }>,
    ) => Promise<boolean>
    /** 在占用事务内核对同 Profile 与预算账户的次数，统计包含本次暂存占用。 */
    readonly withinDispatchBudget: (
      snapshot: Extract<ToolInvocationSnapshot, { status: 'authorized' }>,
    ) => Promise<boolean>
    /** 在原快照和占用上保存证据，重复的同一证据可核对。 */
    readonly retain: (
      snapshot: ToolInvocationSnapshot,
      observation: PersistedToolObservation,
    ) => Promise<boolean>
  }
  readonly toolApprovals: PersistenceReadView['toolApprovals'] & {
    /** 请求、决定和撤回必须引用本事务追加的相同审批事实。 */
    readonly insert: (approval: PersistedToolApproval) => Promise<void>
    readonly decide: (result: Readonly<ApprovalRespondResult>) => Promise<void>
    readonly close: (
      invocationId: string,
      closed: NonNullable<PersistedToolApproval['closed']>,
    ) => Promise<void>
  }
  /** 检查点与所属事实在同一事务范围，不存通用 JSON blob 或执行句柄。 */
  readonly checkpoints: PersistenceReadView['checkpoints'] & {
    /** 校验版本、完整性、归属和边界；同一版本/Thread/边界的不同内容不得覆盖。 */
    readonly insert: (checkpoint: ThreadProjectionCheckpoint) => Promise<void>
  }
}

/** 回调必须显式选择提交或回滚；返回业务失败对象本身不决定事务结果。 */
export interface PersistenceDecision<TValue> {
  /** rollback 撤销本次全部写入，适合返回命令服务已经判定的业务拒绝。 */
  readonly action: 'commit' | 'rollback'
  /** 仅返回已物化数据；不得返回事务句柄或把未提交事实提前广播。 */
  readonly value: TValue
  /** 提交前同步复核外部授权。返回替换值时回滚，且不发布本轮事实。 */
  readonly checkCommit?: () => { readonly value: TValue } | undefined
}

/** 已观察到的事务结果；unknown cause 只供内部诊断，不能原样发送给 Client。 */
export type PersistenceWriteResult<TValue> =
  | {
      /** 仅在确认耐久提交后返回，取消或后续观察者失败不能改写此事实。 */
      readonly status: 'committed'
      /** 回调的已提交结果，不代表整个 Turn 已完成。 */
      readonly value: TValue
      /** 本次实际追加的有界事实批次；各 Thread 内有序，跨 Thread 无全局 seq。 */
      readonly events: readonly ReadonlyData<HarnessLifecycleEvent>[]
      /** 已提交结果不混入原始失败。 */
      readonly cause?: never
    }
  | {
      /** 回调主动选择回滚，且存储确认没有提交任何本次写入。 */
      readonly status: 'rolled-back'
      /** 供 Core 返回业务拒绝或原幂等凭据，不是假装发生了新提交。 */
      readonly value: TValue
      /** 回滚不能携带可广播的事实。 */
      readonly events: readonly []
      /** 主动回滚与基础设施异常分开。 */
      readonly cause?: never
    }
  | {
      [TStatus in 'failed' | 'indeterminate']: {
        /** 两种状态独立可提取：failed 确认未提交，indeterminate 须核对且不能自动重做。 */
        readonly status: TStatus
        /** 回调、校验、取消或数据库错误，必须隔离并脱敏。 */
        readonly cause: unknown
        /** 失败或结果未知不能发布成功值。 */
        readonly value?: never
        /** 未确认提交不能提供可广播批次。 */
        readonly events?: never
      }
    }['failed' | 'indeterminate']

/**
 * 由可信 Core owner 使用的统一事务设施，不作为任意插件可写仓储公开。
 * Storage 须绑定同一事务连接、范围过滤、Host 写入隔离与必要约束；read 范围禁止写。
 * 不公开手动 commit/rollback/close，也不自动重试已经开始的回调、模型或工具副作用。
 */
export interface HarnessPersistence {
  /** 队列和工作流的无正文提交后提示，涵盖不追加 Thread 事件的事务。 */
  readonly watchBackgroundCommits?: (
    principal: { profileId: string; subjectId: string },
    notify: (
      target:
        | { threadId: string; jobId: string }
        | { threadId: string; workflowRunId: string },
    ) => void,
  ) => () => void
  /** 仅供已授权的 Host 目录观察者使用。内部候选没有可见性含义，可能来自未确认提交。
   * 逐个按已授权根目录和持久水位核对后才可通知，不能把标识或水位交给 UI。 */
  readonly watchThreadDirectoryCommits?: (
    profileId: Thread['profileId'],
    wake: (threadId: Thread['threadId'], throughSeq: number) => void,
  ) => () => void

  /** 观察指定 Thread 的提交提示，由 Core 在授权后使用。提示可能合并、重复或来自未确认提交，
   * 消费者须重新授权并从持久游标回读。同步返回释放函数。 */
  readonly watchThreadCommits?: (
    profileId: Thread['profileId'],
    threadId: Thread['threadId'],
    wake: () => void,
  ) => () => void

  /**
   * 在单次一致数据库快照中执行有限读取，结束即释放；失败 reject，不修复或启动执行。
   * 分页请求可使用不同读事务，但固定窗口/cursor 的历史边界必须保持一致。
   */
  readonly read: <TValue>(
    scope: PersistenceScope,
    work: (view: PersistenceReadView) => Promise<TValue>,
    options?: PersistenceOperationOptions,
  ) => Promise<TValue>
  /**
   * 回调最多执行一次，先取得写入资格，再开始读取；不得嵌套事务或等待模型/工具/网络。
   * 所有操作收尾后核对事件、投影、幂等及活跃槽位一致性，再原子提交或完整回滚。
   * 提交后的事实供 Core Dispatcher 按日志顺序读取；订阅原子交接不由本接口自动实现。
   * 已观察失败须归入明确结果；意外 reject 也不能被解释为“已回滚，可以重做”。
   */
  readonly write: <TValue>(
    scope: Extract<PersistenceScope, { access: 'write' }>,
    work: (
      transaction: PersistenceTransaction,
    ) => Promise<PersistenceDecision<TValue>>,
    options?: PersistenceOperationOptions,
  ) => Promise<PersistenceWriteResult<TValue>>
}
