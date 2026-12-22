# @browseros/harness-core-api

## 可信 Browser 只读提纲

[Turn 配置快照](src/configuration.ts)在 Native Loop 下可选固定 `TurnBrowserRead`。只保留已核验的选择、父调用和选中子工具引用、原 Tab 资源摘要。[持久解析](src/configuration-data.ts)拒绝坏版本、非预期键或无效摘要。原摘要与其他驱动不增加该字段。

## 可信插件目录与 Host 启停

[插件设置端口](src/ports/plugin-settings.ts)仅在独立存储范围提供已确认配置的最新有效行、按原请求键查回执和条件写入。服务按 Profile 与主体决定是否提供这些端口。执行驱动、历史查询和普通工具没有设置写入能力。

GensideAI Native Harness 的进程内契约包，定义执行内核、App Server 和领域服务之间的调用接口。实施依据见 [Native Harness 实施方案](../../../GensideAI_Native_Harness_Implementation_V1.md)第 5.1、6、8、9、10、14.4–14.5、15 和 16.1 节。

## 当前状态

- 包版本为 `0.1.0`，private、ESM，依赖 `@browseros/harness-protocol`。模型数据校验子入口复用 protocol 运行时 Schema，Context 端口还提供共享的内部历史投影版本。
- [execution-context.ts](src/execution-context.ts) 已声明调用者、通用执行与 Turn 执行上下文，共 11 个类型或接口，均附简短中文注释。
- [configuration.ts](src/configuration.ts) 已声明 Agent/模型/ACP 版本引用、Driver 配置联合和 Turn 配置快照，共 5 个类型或接口，均附简短中文注释。
- [execution-driver.ts](src/execution-driver.ts) 已声明驱动输入、顶层可判别请求、精确目标、进展、明确结果、单轮退出屏障及执行/中断/释放接口，共 11 个类型或接口，均附简短中文注释。
- [runtime-facade.ts](src/runtime-facade.ts) 已声明业务失败/结果、独立读取取消选项、持久事实投递、事件流句柄和 Core 门面，共 6 个类型或接口，均附简短中文注释。
- [ports/persistence.ts](src/ports/persistence.ts) 已声明持久化访问范围、Turn 接纳记录、模型尝试与内部历史事实、工具调用和审批账本、公共检查点及统一读写视图。
- [ports/model.ts](src/ports/model.ts) 已声明单次模型请求的消息、配置、attempt、准备句柄、完整快照、用量、结果与退出屏障，共 20 个类型或接口，均附简短中文注释。
- [ports/context.ts](src/ports/context.ts) 已声明固定模型历史、内容来源、指令/数据/工具贡献、完整请求与容量计量、压缩需求及组装端口，共 17 个类型或接口，均附简短中文注释。
- Compaction 端口声明单次受监督摘要回调、固定输入和待提交候选。 [ports/compaction.ts](src/ports/compaction.ts)
- [ports/tool-executor.ts](src/ports/tool-executor.ts) 已声明工具描述/固定注册、三类真实来源、执行请求/规范 intent、审批消费/派发授权、操作观察/持久快照/提交确认、单次事件/退出及只读核对端口，共 19 个类型或接口，均附简短中文注释。
- [ports/policy.ts](src/ports/policy.ts) 已声明审批要求、明确拒绝、带阶段的评估回执、三类来源请求、准备决定与派发复核及强制策略端口，共 8 个类型或接口，均附简短中文注释。
- [ports/observability.ts](src/ports/observability.ts) 已声明固定操作、显式追踪关联/单 span、低基数指标、诊断白名单/本地投递、累计缺口及 Host 限时收尾控制器，共 19 个类型或接口，均附简短中文注释。
- 公开的模型数据窄入口为 `@browseros/harness-core-api/ports/model-data`。Core 监督和 SQLite 仓储在各自捕获有限 JSON 后共用此校验。 [model-data.ts](src/ports/model-data.ts)
- 根 workspace 已有 `packages/harness/*` 配置。包的 `exports` 包含 `./ports/compaction` 子入口，继续使用现有依赖声明和锁文件条目。
- [执行上下文消费者](tests/execution-context.types.ts)、[配置消费者](tests/configuration.types.ts)、[驱动消费者](tests/execution-driver.types.ts)、[门面消费者](tests/runtime-facade.types.ts)、[持久化消费者](tests/persistence.types.ts)、[模型消费者](tests/model.types.ts)、[上下文消费者](tests/context.types.ts)、[工具消费者](tests/tool-executor.types.ts)、[策略消费者](tests/policy.types.ts)与[观察消费者](tests/observability.types.ts)覆盖正常组合及不应通过编译的用法；验证范围见下文。
- 2026-11-06 组合审查发现的三处类型契约问题已修复并补回归；四组实现前接线事项仍待实现，详见下文组合审查，不将首期声明齐全当作已通过运行时验收。
- 本包尚未实现认证、授权、预算治理、取消传播、资源释放、持久化或任何具体 Driver。声明接口不代表这些行为已经运行或通过验收。

## 普通对话的接纳证据

[持久化端口](src/ports/persistence.ts)的 `admissions.ownsTranscript(threadId, agentDefinitionId)` 使用事务既有的 Profile 与主体，只返回布尔值。新建空根会话允许第一轮。已有 Turn 必须逐一具备同主体、同类根接纳证据。此可选读能力缺失时，普通文本的新接纳和原请求查询均拒绝，不影响已有适配器的其他业务。专用提交保留在 Host Owner 侧，`RuntimeFacade` 不增加通用写权限。

## 维护约定

每次新增或修改本模块，都在同一次变更中更新对应正文、目录/导出与文末变更记录，记录日期、兼容性影响和实际验证。计划、已声明契约与仍待运行时验证的行为分别说明。代码中的接口、类型及必要约束使用简单清楚的中文注释；新增源码参考同步记录采纳内容和差异。

修改 protocol 时还须同步其 [README](../protocol/README.md) 正文和文末变更记录。

## 职责与依赖

依赖方向为 `core-api → protocol`；Core 实现执行控制与门面，Storage 等服务实现相应端口，App Server 和领域服务调用注入的接口。boot 先静态装配，后续 Cordis 负责插件装配与生命周期。本包不反向依赖 core，也不加载数据库、模型 SDK、WebSocket、CDP、React 或 Cordis。

公共 JSON-RPC、DTO、状态、事件、Schema 和版本属于 protocol。本包复用 `InitializeSession`、`InitializeResult`、`Turn`、`TurnBudgetLimits`、`ThreadOrigin`、`ThreadItem`、`ToolCallItemPayload` 和 `PendingApproval` 的相关类型，不重建它们的 wire 格式。

配置文件另复用 `Thread` 的 Agent 定义身份、`DriverKind` 和 `DriverCapabilities`，不重新声明驱动枚举，也不复制当前连接的 `HarnessCapabilities` 或传输限制。

RuntimeFacade 通过 protocol 的方法映射派生业务参数和结果，并复用 HarnessErrorData、订阅确认水位和通知中的事实载荷。Client 继续只依赖 protocol；领域/Cordis 服务调用注入的门面，工具仍走 Executor，Chromium 网关属于具体工具/领域适配器，不通过门面暴露原生连接或 grants。

HarnessPersistence 是 Core 使用的内部统一事务设施，复用 protocol 的事件、快照、状态、分页及请求/凭据类型，不把仓储直接注入任意插件。Core 决定状态迁移、幂等比较、投影与恢复规则；Storage 落实同一数据库事务、范围过滤、外键/唯一约束、稳定数据物化和耐久提交。

ModelService 由 models 服务实现，Core 经窄端口准备和执行单次请求。ContextService 消费 Core 提供的完整历史、版本化贡献和已准备模型配置，复用模型类型组装请求；它不接收活动模型句柄、数据库事务或通用容器。模型适配器和 Context 都不拥有 Loop、工具执行或 Turn 终态；Cordis 只负责后续装配，Client 不依赖这些进程内端口，Chromium 网关也不进入上下文组装器。

ToolExecutor 由 Core 实现，Loop、ToolTaskDriver 与外部 MCP 的可信入口调用同一契约；注册表持有实际工具实现，领域适配器执行具体 I/O，Policy/Approval 是强制服务调用，Chromium 网关保留最终原生授权。端口只提供 execute/read，不把函数、grants 或通用服务容器放入调用请求，也不直接公开给 Client。

PolicyService 由策略服务实现并注入 Executor，读取当前主体/scope、祖先上限、可信 action/资源规则，分别提供准备评估和派发前复核。它只作策略决定，不创建审批、不消费批准、不写派发授权或运行工具；Core/Approval/Storage 协作落实持久状态和一次消费，领域服务及 Chromium 在实际操作点核对当前资源权限。Policy 类型复用 ToolExecutor 的规范 intent/授权，不要求 Executor 反向导入 Policy，保持类型依赖无环。

Observability 是注入 Core/领域服务的窄观察面；boot/Host 单独持有 ObservabilityController，负责适配器配置、缺口统计和限时收尾。本包复用真实执行/模型/工具身份及事件元数据，不把整个 ExecutionContext 或公共事实 payload 交给 logger。观察失败只降低诊断能力，Policy 拒绝与 Persistence 关键事务失败仍必须按各自强制语义处理；Pino、OTel、文件/网络 sink 和 stdio 接线均留在 Host/领域适配器，Client 不依赖本端口。

接口包允许 `AbortSignal` 等进程内对象；它们不能直接放入公共 RPC、事件或模型请求。输入解析、数据库读取和跨进程校验仍由对应实现负责，不能用 TypeScript 类型断言代替校验。

## execution-context.ts

| 导出 | 用途 |
| --- | --- |
| `ExecutionPrincipal` | 复用初始化身份中的只读 Profile/subject，不要求内部入口伪造 connectionId |
| `CallerContext` | 区分已认证初始化连接与可信内部调用，均绑定 hostEpoch |
| `ExecutionAuthorization` | 授权 scope、策略版本及有效只读约束的关联 |
| `ExecutionBudgetLimits` | 从 protocol 预算字段派生的完整、只读有效上限 |
| `ExecutionBudget` | 有效上限与权威预算账户关联 |
| `ExecutionResourceReference` | 命名空间与不透明资源身份 |
| `ExecutionResources` | 资源清理作用域、可选工作区及其他资源引用 |
| `ExecutionContext` | 通用执行的主体、授权、预算、signal、deadline 与资源 |
| `TurnExecutionIdentity` | 持久 Thread/Turn 与 Agent 运行实例身份 |
| `TurnExecutionLineage` | root 或带真实父 Turn/Item/invocation 的 delegation 关联 |
| `TurnExecutionContext` | 通用执行上下文加上 Turn 定位及父子关联 |

### 身份与生命周期

`CallerContext` 的 connection 分支复用完整只读 `InitializeSession`；internal 分支携带实际主体。它们均由可信入口构造，公共请求不能选择 Profile、subject 或连接身份。internal 只表示调用来源，不自动赋予权限。

通用 `ExecutionContext` 不要求 Thread/Turn，因此外部 MCP 单次调用无需伪造用户 Turn。`TurnExecutionContext` 才要求 `execution` 与 `lineage`，由 TurnController 在持久接纳后构造。配置与 Driver 选择由 configuration 单独声明，已接纳输入由 execution-driver 组合传递，不在上下文中混入配置覆盖参数。

连接身份不进入执行上下文的显式字段。执行级 signal 的控制器由运行 owner 持有；已接纳 Turn 不能直接绑定 HTTP 请求取消、WebSocket 关闭或订阅释放。取消后是否停止派发、如何等待在途调用、如何记录未知结果，须由 Core/Driver/Executor 实现。signal 的触发本身不证明副作用已回滚。

`hostEpoch`、Profile、主体、Thread/Turn、资源与授权之间的实际归属要在运行时核对。普通字符串和对象类型可被同进程代码构造，既不是不可伪造凭据，也不能证明数据库外键或资源权限。

### 授权、预算与截止时间

`authorization.scopeId` 是策略服务解析的最大范围关联，`policyRevision` 记录接纳时版本，`readOnly` 记录有效只读约束。这些字段不包含秘密或原生 grants，不可作为 bearer token。执行点须核对当前主体、目标、资源及策略；`readOnly=false` 不代表任意操作获准。审批决定、一次性消费与实际派发仍是不同步骤。

`ExecutionBudgetLimits` 通过映射类型复用 protocol 的八个预算字段，并要求全部显式填写。每项为原协议的数值类型或 null；null 仅表示本层未设置该项上限，不取消根账户、Host、模型、工具或父执行的其他限制。它没有默认额度；请求中省略字段的可选 `TurnBudgetLimits` 不能直接充当有效上限。

`accountId` 定位运行时的权威预算账本。本地子委派沿用根任务账户，并以更严格的本轮上限约束自己。SQLite 模型账本核对累计次数和 token 预留，结算有已知用量时用实际值更新占用。子委派运行接线随对应入口建设。 [SQLite 模型仓储](../storage/README.md#私有模型调用仓储)

`deadlineAt` 使用 Unix 毫秒安全整数或 null。Turn 的有效截止时间须由接纳时间、timeoutMs、父 deadline 和适用资源有效期收紧；审批和远端等待计入 protocol 定义的墙钟预算。null 仅表示本层无截止时间。安全整数、数值范围以及 deadline/timeout/父执行之间的关系由运行时校验，本文件不计算时间或创建计时器。

### 资源与委派

资源引用只携带 `namespace/resourceId`，解析器属于相应领域服务；工作区为引用或 null，文件服务解析实际路径。此处不提前定义 Chromium grant、Tab/document、数据库或操作系统后端格式。引用不能夹带本地路径、凭据或原生授权 token；出现引用不代表授权成功。

`resources.scopeId` 标识拥有本次租约和清理登记的资源作用域，与授权 scope 分开。运行 owner 在收尾时释放本次作用域的资源句柄；借用资源仍由其原所有者管理，不能因当前作用域释放就无条件关闭或删除底层对象。上下文不暴露任意服务查找、资源执行函数或 dispose 句柄；资源 scope 也不表示 OS 沙箱。

`TurnExecutionLineage` 复用 `ThreadOrigin` 的 root/delegation 分支。委派额外保留 `parentTurnId`、`parentItemId` 和 `parentInvocationId`；既有分支提供 delegationId 与 parentThreadId。实际子 Thread/Turn/AgentInstance 位于当前 `execution` 中，Profile 来自 `principal`。它不保存父子流序号，也不把父调用身份替换成子调用身份。

父子同 Profile、身份独立、委派记录与子接纳同事务、单层串行、父取消传播、权限交集及共享预算都尚待运行时验证。上下文持有来源字段不等于这些关联已经存在。

本包声明的数据字段及嵌套预算、资源和来源记录提供只读视图，AbortSignal 保留标准事件接口。`readonly` 不会自动复制或冻结对象，也不会阻止创建者通过其他可写引用修改原对象。可信构造者仍需在发布前校验并建立稳定快照。

## configuration.ts

Native Loop 可保存 `TurnSkillBinding`，包含 `catalogRevision` 和最多 32 条 `SkillVersionReference`。每条记录固定技能 ID、文件版本和原文摘要。Core、Context 和 Storage 通过 `./configuration-data` 共用捕获与校验。旧记录可省略该字段。 [配置数据](src/configuration-data.ts)

| 导出 | 用途 |
| --- | --- |
| `AgentDefinitionReference` | 本轮绑定的 Agent 定义身份与不可变版本 |
| `ModelSelectionReference` | 明确的 Provider 配置身份、版本与具体模型 |
| `AcpAgentSelectionReference` | ACP Agent 独立配置身份与版本 |
| `DriverConfigurationSnapshot` | 所选 Driver、只读实际能力及与种类对应的选择 |
| `TurnConfigurationSnapshot` | 整份已解析配置的版本、所属 Profile、Agent 定义和唯一 Driver |

### 版本与选择

`TurnConfigurationSnapshot.revision` 标识本轮接纳时确定的整份有效配置；`agent.revision`、`model.providerRevision` 和 `acp.revision` 分别标识所属服务中的具体配置版本。它们是不同版本关联，不要求相等，不限定 SemVer，也不承担包、协议、事件格式、投影或数据库迁移版本的职责。

Agent 定义引用定位已确定版本的指令、工具集合和相关设置，本文件不重建完整 AgentDefinition 或其 Schema。`profileId` 复用 ExecutionPrincipal 的字段类型，运行时须核对配置、上下文主体和目标 Thread 的归属，并核对 Thread 的 Agent/Driver 绑定。

`ModelSelectionReference` 是内置 Loop 的非秘密选择引用：Provider 身份、Provider 配置版本和具体 modelId 都必填。它不包含 apiKey、headers、baseUrl、SDK 对象、reasoning/sampling 参数或自动 fallback。ports/model 已声明完整请求配置、模型能力与每次 attempt 的请求快照，ports/context 已声明组装端口；这三个字段本身不足以重建完整模型请求，实际配置解析与组装仍待服务实现。

ACP 选择独立的 Agent 配置，而不是本地 LLM Provider。`agentId` 定位平台 ACP 配置目录，区别于外层 AgentDefinition、AgentInstance 和外部 ACP session ID。启动参数、工作目录解析、凭据与会话池属于对应领域/适配器；确定性工具任务由 execution-driver 的 DriverToolTaskInput 另行携带数据输入。

配置服务须在接纳前完成明确选择、默认值解析、版本可用性与权限检查，再发布快照。指定版本失效或模型不可用时明确失败，不得在 Driver 开始执行时改读最新配置或悄悄选择另一个默认模型。运行期撤权和注册撤销仍须阻止新调用；固定版本不表示旧权限可继续使用。

`TurnMcpBinding` 保存出站 Server 配置版本、连接代次、目录版本和原工具注册引用。Native Loop 可选携带该绑定，Core、Context 与 SQLite 共用字段、名称唯一和容量校验。地址、凭据和会话句柄由可信 Host 持有。 [配置数据边界](src/configuration-data.ts)

`TurnExpertBinding` 保存本轮已接纳的 A2A 目录和专家版本。Core、Context 和 SQLite 共用字段、身份唯一性与容量校验。未配置的 Native Loop 可省略该绑定。 [快照校验](src/configuration-data.ts)

专家 ID、版本格式与 16 项容量由 [protocol 的目录契约](../protocol/src/app/agent.ts) 定义。[configuration-data.ts](src/configuration-data.ts) 沿用原有导出和快照校验。目录返回的是当前可见摘要，接纳事实仍固定原版本，侧栏选择不会更新已接纳的 Turn。

`PresetReference` 只保存 `presetId` 与不可变 `revision`。它是 Native Loop 和 ACP 的 `TurnConfigurationSnapshot` 可选字段。Core、Storage 和 Context 由 `preset-data.ts` 共用严格字段及身份校验，同时读回省略此字段的历史记录。 [契约](src/configuration.ts) · [校验](src/preset-data.ts)

### Driver 与能力

| kind | 必须提供 | 必须省略 |
| --- | --- | --- |
| `native-loop` | `model` | `acp` |
| `acp` | `acp` | `model` |
| `tool-task` | 无额外模型/ACP 选择 | `model`、`acp` |

三个分支均要求完整的只读 DriverCapabilities。禁止字段使用可选 never，配合 exactOptionalPropertyTypes 拒绝显式 undefined；消费者可以按 kind 收窄。这避免将 ACP 当作本地单步模型运行，或给确定性工具任务附带另一个循环。类型只能检查当前对象的组合，不能证明运行时确实只启动了一个 Driver。

`capabilities` 复用 protocol 的实际 Driver 能力，包括 interrupt、resume、steer、approvalBridge 和 contextInspection。它不包含 UI 自报能力、WebSocket/订阅上限或原生 grants。能力为 true 不代表当前协议已提供对应方法，也不表示当前执行有权调用；Thread/resume 仍不自动恢复旧 Turn。

本次先保留有实际协议依据的 Driver 能力快照，不新增任意字符串键的通用 feature 表。config 服务后续有真实功能消费点时，再定义其明确开关与门禁；功能启用、Driver 可用性、当前策略和最终资源授权不能仅凭快照放行。

### 与执行上下文的组合

配置快照描述本轮选择，execution-context 描述谁在执行、有效授权与预算、取消时限和资源 ownership。两份契约保持分开，由 execution-driver 的 DriverExecutionRequest 显式组合，没有修改 TurnExecutionContext。模型选择不改变主体或预算，配置 revision 也不能代替 policyRevision 或预算账户。

快照中的数据记录均提供嵌套只读视图，但没有创建复制、冻结、缓存、配置加载器或解析函数。TypeScript 的 readonly、必填字段和字符串类型不证明版本存在、字符串非空或内容不含秘密；运行时发布时须按白名单提取、校验并保存稳定快照，不能将整个 Provider/旧 Agent 配置对象直接塞入引用。

## execution-driver.ts

| 导出 | 用途 |
| --- | --- |
| `DriverTurnInput` | native-loop/ACP 的已接纳 protocol Turn 输入，只读保留顺序与原文 |
| `DriverToolTaskInput` | 可信内部确定性任务的工具名称与真实 JSON 参数 |
| `DriverExecutionRequest` | 按顶层 kind 成组关联上下文、固定配置与正确输入 |
| `DriverExecutionTarget` | 精确控制目标，复用 Host、主体、Thread/Turn/AgentInstance 定位 |
| `DriverStatusEvent` | running、waiting_approval、waiting_remote 的非权威状态进展 |
| `DriverAssistantEvent` | 助手 Item 开始、追加文本及展示收敛进展 |
| `DriverResult` | 四种明确终态、相应错误及已知 indeterminate 调用引用 |
| `DriverEvent` | 状态、助手进展和末尾 settled 结果的闭合进程内联合 |
| `DriverInterruptResult` | requested、not-active 或 unsupported 的请求确认 |
| `DriverRun` | 每次 execute 的单消费者进展流与独立 finished 退出屏障 |
| `ExecutionDriver` | 按 kind 配对并返回单轮句柄的执行、精确中断和实例释放接口 |

### 请求与职责

`DriverExecutionRequest<TKind>` 将顶层 kind、TurnExecutionContext、对应种类的 TurnConfigurationSnapshot 和输入成组传递；默认泛型是保留配对的联合，不是独立配置联合与输入联合的任意组合。顶层 kind 复用 protocol DriverKind，必须与 configuration.driver.kind 和实际 Driver 一致。调度器应按 request.kind 收窄整个请求，再核对 driver.kind；只检查深层 configuration.driver.kind 不会令 TypeScript 收窄整个外层联合。

`ExecutionDriver<TKind>` 使用相同种类关联其 execute 参数，未指定泛型时也是按 kind 可收窄的联合。持久消费者已覆盖三个默认联合分支的分发，不使用宽泛断言；函数属性继续保留 strictFunctionTypes，避免方法参数双变绕过专用执行器的输入要求。来自存储或 JavaScript 的请求仍须实际校验，顶层标签不能替代归属、配置及预算检查。

native-loop 与 ACP 都使用 DriverTurnInput，复用 protocol TurnInput 的递归只读视图；输入的 JSON 合法性、非空和持久接纳仍须由可信入口保证。tool-task 使用 DriverToolTaskInput，只接收工具名称和真实 JSON 参数，不接受 execute 函数或已完成结果；Executor 仍须查注册、规范化和验证参数、检查当前授权/预算，再分配实际 invocationId 并记录 intent。公共 argumentsSummary 不能替代执行参数。

本次未修改 protocol，公共 turn/start 仍只接收文本；工具任务输入是未来可信内部命令的数据契约，没有新增可由 Client 任意指定工具/Driver 的 RPC。内部任务的持久接纳与工具 intent 记录尚待 Core/Storage/Executor 实现。

Driver 不创建第二套 Thread/Turn 管理器，不接收通用服务容器，也不在此构造模型、工具、数据库或 Chromium 连接。Native Loop 消费注入的单步模型/上下文/Executor 端口，ACP 由外部 Agent 管理自身循环，tool-task 只调用统一 Executor。具体构造和依赖端口仍未实现。

### 进展与持久事实

DriverEvent 绑定其 execute 请求的实际执行范围，放在返回的 DriverRun.events 中，由 Core 的单个消费者持续读取；Client 不持有该迭代器，断连只影响订阅。Driver 输出不携带 seq、eventId、schemaVersion、previousSeq、textOffset 或时间戳；它不是 HarnessLifecycleEvent，也不是可直接转发给 Client 的 JSON-RPC 通知。

DriverStatusEvent 只是等待/恢复进展。TurnController 须核对实际 pending 审批、远端等待和当前状态后决定迁移；created、cancelling 和终态不能作为普通 Driver 状态更新提交。接纳幂等、活跃互斥、取消优先和唯一终态仍由 Core 保证。

助手进展只包含 `assistant/started`、`assistant/text-delta` 和 `assistant/settled`。Item 身份从 Core ID 分配设施取得，控制器仍须核对归属、新建唯一性、先开始后增量/收敛及收敛后禁止继续追加。started 表示请求创建空的 in_progress 助手 Item；settled 复用公共 AssistantMessageItemPayload，并将展示状态收紧为 completed 或 interrupted，不能据此推断整个 Turn 的终态。

Controller/Storage 分配事件元数据和 Thread 序号，计算已提交 Item 的 previousSeq、UTF-16 text.length 位置及安全整数结束边界，核对最终文本与已接受的增量累计文本完全一致，再形成已知 lifecycle 事实。一次性完整消息也须先归一化为相应追加进展，不能通过 settled 覆盖已经接受的文本。消息字节、文本与队列上限也须由实现检查；不得直接信任 Driver 的 ID、非空字符串或类型断言。事实只在持久提交后广播。

当前 DriverEvent 刻意只覆盖状态、助手展示和明确结果。工具/审批/委派的权威事实由相应服务经同一持久化设施提交，不从公共 Item 摘要反向还原调用，也不能把已提交事实作为 Driver 进展重复写入。模型 attempt/usage、完整工具输出、ACP 可观察工具和权限更新的具体端口，随相应服务的实际消费需求补充；当前类型不代表 ACP 归一化、预算计量或工具链路已经完成。ACP 的不可观察内部动作也不能伪报为受平台完整治理。

### 结算、中断与释放

每次 execute 同步返回独立的 DriverRun，包含 events 和 finished，而不是裸迭代器。句柄返回前抛错须回收本次准备资源；返回后，异常、取消或消费停止仍须触发本轮收尾并结算 finished，不能留下没有 owner 的后台活动。

events 必须恰好 yield 一条 `type=settled`，并且它是流的最后一条消息。普通 EOF、iterator 返回值、异常抛出、finished fulfill 或助手消息完成都不能替代明确结果。缺失/重复结算、结算后继续产出和非法文本顺序属于驱动协议异常；Controller 必须核对并按异常中断收尾，不能默认成功，也不能直接重做模型或工具。取消与完成竞争仍由权威状态迁移判定。

finished 只表示这一轮 Driver 已停止派发，其拥有的活动和租约/资源已经收尾；它不表示持久终态、其他轮次退出或外部副作用回滚。业务结果为 failed/cancelled 时，只要清理成功仍应正常 fulfill；无法确认收尾才 reject，Controller 继续取消、撤销派发资格、核对权威调用记录并按期限监督。未知调用与外部活动覆盖仍不能由此 Promise 代替。

正常结算需要分别取得合法的唯一 settled、完整读流结束和 finished fulfill，再由 Controller 完成其在途活动/Item 处理并持久提交唯一终态。流 EOF 可能先于清理完成，finished 也可能在缓冲进展读完前完成，二者不能互相替代。Core 须从开始就同时观察事件消费和退出 Promise，持续处理背压流；不能先等待 finished 而停止读流，或因一条通道失败就丢下另一条通道。异常路径即使缺少合法结果，也必须完成相应停止/收尾核对后才能按 interrupted 等权威状态结算。

DriverResult 复用四种 TurnTerminalStatus，各终态为独立成员，可按单一 status 用 Extract 提取完整载荷：failed 必须有 TurnError，interrupted 可为摘要或 null，completed/cancelled 的 error 为 null。它不是持久 TurnSnapshot，也不会释放活跃执行槽位；Controller 收尾在途活动和 Item、核对调用/授权并提交唯一终态后，才能完成运行结算。

`indeterminateInvocationIds` 必填，记录已知结果未知的实际调用引用；没有时显式传空数组。它不创建/更新调用状态，也不是完整工具覆盖证明，控制器仍须核对权威调用记录和实际执行范围。indeterminate 不自动意味着整轮失败：Turn 可以解释未知结果后完成或取消，但不能把调用伪报为失败、成功、已回滚，或据此自动重试副作用。引用列表也不能代替对未停止活动的监督。

interrupt 只由已完成权限检查的 Core 控制服务调用，目标完整匹配 hostEpoch、principal 与 Thread/Turn/AgentInstance；禁止改为停止该 Thread 的当前另一个 Turn。requested 仅表示停止请求已发出，不保证 quiescence、终态或回滚；单轮停止另等对应 DriverRun.finished。not-active 不证明已提交终态，Controller 须查自己的记录；不支持中断时返回 unsupported，不能假报取消。实际 signal、外部取消、在途收尾与控制面能力错误映射尚待实现。

dispose 由注册 owner 调用，须幂等：先阻止新 execute，再取消/等待本实例各轮 finished，释放它自己的资源/租约；共享存储、全局服务及其他 owner 的资源不由它关闭。它用于实例卸载/关闭，不能为等待单轮退出而连带停止其他 Thread。控制器继续监督并消费既有执行流，不能因先等待释放而堵住结果消费；Host 关闭时的限时 drain、未知调用记录和终态提交另有运行时责任。接口没有 resume/steer 函数，能力描述不会隐式开放这些操作。

上述只读视图没有实现冻结或输入校验。事件顺序、结算次数、跨记录目标关系、真实停止与清理都无法由 AsyncIterable 或 TypeScript 类型本身保证，必须在后续运行时提供检查与集成测试。

## runtime-facade.ts

| 导出 | 用途 |
| --- | --- |
| `ModelListQuery` | Boot 的可选目录查询，复用 Caller、协议参数/结果和操作级取消选项 |
| `RuntimeFailure` | 复用已有业务错误详情的脱敏失败，不包含 RPC 数字码和请求 ID |
| `RuntimeResult` | 明确区分成功值与业务失败的只读联合 |
| `RuntimeReadOptions` | 五个查询及订阅准备的进程内取消选项，与执行级 signal 分开 |
| `RuntimeEventDelivery` | 从 thread/event 派生的 afterSeq 与只读持久事实，省去连接订阅身份 |
| `RuntimeEventStream` | 单消费者、原子回补/实时交接、独立拥有并可异步释放的读取句柄 |
| `RuntimeFacade` | 10 个业务命令/查询及独立事件流打开入口 |

### 命令与查询

| 函数 | protocol 参数/结果来源 | Core 的责任 |
| --- | --- | --- |
| `createThread` | `thread/create` | 只创建 root Thread，授权并固定 Agent/Driver 绑定 |
| `readThread` | `thread/read` | 读取同一边界的 Thread 快照 |
| `listThreads` | `thread/list` | 先限定授权范围，再筛选并使用不透明 cursor 分页 |
| `resumeThread` | `thread/resume` | 恢复可读资源，不自动重启旧 Turn、重做工具或订阅 |
| `startTurn` | `turn/start` | 持久幂等、活跃互斥与接纳提交，返回原接纳凭据 |
| `readTurn` | `turn/read` | 读取精确 Thread/Turn 的一致快照 |
| `interruptTurn` | `turn/interrupt` | 精确目标检查与取消收尾，cancelling 仍占活跃槽位 |
| `respondApproval` | `approval/respond` | 核对审批/Thread/Turn/invocation、当前有效性并持久记录决定 |
| `readEvents` | `events/read` | 固定数字窗口 (afterSeq, throughSeq] 的已提交事实分页 |
| `readHistory` | `history/read` | 固定 throughSeq 与不透明 cursor 的公共 Item 投影分页 |
| `openThreadEvents` | 复用 `ThreadSubscribeParams`，返回内部句柄 | 原子捕获交接水位，提供完整回补与实时接续 |

前十个函数逐方法复用 HarnessRequestParams/HarnessRequestResult，不定义另一套 Thread、Turn、Item、预算或接纳 DTO。参数及成功 DTO 提供递归只读视图；函数属性本身也只读。它们仍没有复制、冻结或 Schema 实现，持有其他可写引用的创建者仍能修改原对象。RuntimeResult 的泛型值原样保留类型，不将句柄、函数或 AsyncIterable 当作 JSON 递归转换。

readThread、listThreads、readTurn、readEvents、readHistory 及 openThreadEvents 接受可选第三参数 RuntimeReadOptions；其 signal 只控制本次读取或订阅准备。原有两参数调用仍有效，选项不进入 protocol params，也不允许覆盖身份。createThread、resumeThread、startTurn、interruptTurn、respondApproval 仍保持原有两参数命令签名；不能将 Client 的查询信号转接为已接纳 Turn 的 execution.signal。

操作开始前 signal 已取消时不得开始查询/准备；过程中取消须终止等待、释放本次读事务/租约/缓冲，并以 Promise reject 结束，不能把取消伪装成空页或业务成功。完成后解除本次监听。取消原因只供进程内识别，不新增 wire 方法或业务错误码；入口须区分本地等待取消、连接失效和未知实现异常，不对关闭连接或已收尾请求重复发送响应。

每次调用显式传入独立的 CallerContext。App Server 在认证、Origin 和初始化检查后构造 connection caller，可信调度服务使用 internal caller；internal 不获得隐含授权。Core 仍须检查 hostEpoch、当前主体/Profile、Thread/Turn/资源归属、当前权限及功能能力；内部调用也要校验参数。TypeScript 的结构类型不能拒绝所有变量中的额外字段，不能证明外键、权限或 root 来源，不能用类型断言代替实际校验。

startTurn 的成功只表示输入、幂等记录、接纳事实和逻辑活跃槽位已同事务提交；重复相同请求返回原凭据，冲突由既有业务错误表达。当前状态另查 readTurn。断连、查询停止、事件流释放都不撤销已接纳执行。审批 recorded 同样只表示决定已提交，有效凭据、一次性消费与执行前重新授权/派发继续分开。

初始化/initialized、健康、连接可见能力、RPC 等待表及消息字节限制属于 Host/App Server；本门面不复制完整 RPC dispatcher。公共入口处理根文本接纳。可信本地委派命令由 Core owner 提供，确定性任务接纳留待对应服务实施。门面不返回具体 Thread/Driver 管理器、任意仓储写入或关闭整个 Core 的句柄。

### 业务失败

RuntimeFailure 直接复用 HarnessErrorData 的九类业务标识、retryable 和目标关联；CURSOR_EXPIRED 仍必须携带 snapshotThroughSeq。它只保留可展示的 message 与业务 data，不复制 JSON-RPC 数字码、请求 ID、原始异常或内部堆栈。retryable 不表示可以重做工具或撤销已提交事务。

RuntimeResult 通过 ok 收窄，只能携带 value 或 error。读取取消和未知实现异常都可导致 Promise reject，入口须分别识别、隔离并脱敏；它们不能被假装成空历史、普通业务拒绝或执行成功。App Server 在响应前把可预期业务失败映射为既有 Harness RPC 错误，将未知异常映射为标准内部错误；本地取消按本次等待/连接状态收尾，不直接当作业务错误或原样转发 reason。成功结果按原请求方法校验并封装响应。调用已提交但响应丢失时，仍使用原持久幂等身份核对，不能因传输异常自动重做操作。

### 事件句柄与连接订阅

openThreadEvents 成功时就必须完成授权、范围校验和 backlog/live 原子交接，不能将注册延迟到第一次迭代。boundary 复用 ThreadSubscribeResult 的 profileId、threadId、afterSeq、throughSeq，并另关联创建时 hostEpoch；throughSeq 是交接水位，既不是 Client 已收到的边界，也不是已经应用的确认。打开失败要撤销本次资源，不能破坏已有句柄。

订阅准备的取消信号只在成功 Promise resolve 前有效，包括句柄已经准备好但尚未移交的阶段；此时取消必须释放新句柄和相关资源再 reject，旧订阅保持不变。成功 resolve 是 ownership 移交边界，准备信号随后解除，不能再自动关闭已返回的流。App Server 收到句柄后仍须核对连接是否存活；失效时 dispose 句柄，正常时先发送成功响应再消费，后续断连通过句柄释放处理。

events 先覆盖固定 (afterSeq, throughSeq]，再持续产出其后的已提交已知 lifecycle 事实。每个句柄只有一个消费者，Profile/Thread 不变且 seq 递增；第一条投递的 afterSeq 为请求起点，后续为上一条产出事实的 seq，不是文本 Item 的 previousSeq，也不要求 seq 数值连续相邻。空回补立即进入实时等待；Turn 结束不自动结束 Thread 订阅。读取、重放和订阅都不重做模型或工具。

App Server 每次成功订阅分配新 subscriptionId，并串行处理同连接/Thread 的替换；失败不撤销旧绑定。它在发送成功响应后才消费新句柄、组装 thread/event 通知，精确匹配 Thread/subscriptionId 后只释放对应句柄，不能让旧取消或旧读取任务释放替换后的绑定。发送失败、断连或打开完成时连接已经失效，都要回收本次句柄。此处不在 Core 中保存连接订阅表，也不向 Client 传送进程内迭代器。

Core 须保证队列有界、等待期间可取消、当前权限变更会停止后续投递，且存储失败、游标失效或溢出不能静默漏事件或无限保留内存。已知失败作为最后一条 ok=false 结果后结束；未知异常或意外 EOF 也必须由消费者处理，均不等于 Turn 终态。失败结果只供进程内处理，不能作为 thread/event 事实转发。当前协议没有独立订阅错误通知；成功响应后流失败或异常结束时，App Server 应释放绑定并关闭相应连接，让 Client 重连恢复，不能对同一个 RPC 再发第二次响应。Client 从实际已应用边界重新读取并去重。

消费方在 finally 中 await dispose；未开始消费的句柄也可释放。dispose 须幂等，释放本句柄的读事务/租约、等待与缓冲，唤醒阻塞迭代；不取消 Turn、不关闭共享存储、不影响其他句柄。只读声明、AsyncIterable 和释放函数类型都不能证明原子交接、响应先行、实际清理或去重，这些仍须后续 Core/App Server/Storage 运行时联合验证。

## ports/expert-registration.ts

[注册端口](src/ports/expert-registration.ts)由 [HarnessPersistence](src/ports/persistence.ts) 按本代 Host 和签名主体提供。`expertRegistrations.read` 根据可信专家 ID 和配置版本恢复注册，`findRequest` 按原请求 ID 查回执。记录包含私有配置摘要和提交回执，摘要不进入应用协议。`writeExpertRegistrations.insert` 只新增，原配置、请求或发现前驱已占用时返回 `false`。网络校验在事务之前结束，事务提交前再检查发布资格。

[移除端口](src/ports/expert-registration.ts)沿用同一持久化入口，另设 `expertUnregistrations.findRequest` 和 `writeExpertUnregistrations.remove`。写事务核对原注册、可信配置摘要和启停版本，再原子归档双回执、解除活动注册和清除该代设置。冲突返回 `false`。原注册的 `findRequest` 可查归档，配置恢复的 `read` 只查活动行。端口不执行发现或取消任务。

[配置换版端口](src/ports/expert-config-change.ts)以 `expertConfigChanges.findRequest` 回读原请求，`writeExpertConfigChanges.change` 比较活动注册、有效版本、双端摘要及启停修订。写入回执和迁移启用行在一次事务内完成。[活动注册](src/ports/expert-registration.ts)可附带按提交顺序排列的后继版本及摘要，初始回执不变。端口只保存版本、摘要和请求绑定，可信端点和凭据解析归 Host。

## ports/expert-settings.ts

[专家启停端口](src/ports/expert-settings.ts)使用 `PersistenceScope` 绑定本代 Host、Profile 和主体。可信启动配置提供 `expertId` 与 `configRevision`。可选的 `expertSettings.read` 只读原键，未设置时返回启用且版本为 0。写事务通过 `writeExpertSettings.set(previous, enabled)` 比较原键、版本和原状态，成功时返回后继行，冲突返回 `null`。提交或回滚仍由 [HarnessPersistence](src/ports/persistence.ts) 决定。

设置与 `TurnExpertBinding` 分开。端口没有修改服务地址、重写既有 Turn、执行发现或授予模型工具的能力。

[持久化读视图](src/ports/persistence.ts) 可实现 `turns.locate`，仅在精确授权范围返回一条接纳引用。无此能力时不扫描事件或从正文推断原任务。

## ports/persistence.ts

| 导出 | 用途 |
| --- | --- |
| `PersistenceScope` | 绑定 Host、主体、持久化授权关联和独立的 read/write 访问类型 |
| `PersistenceOperationOptions` | 单次数据库操作的取消和控制调度选项 |
| `PersistenceEventPosition` | 存储在事务内分配的事件格式、身份、范围、序号和时间 |
| `PersistedTurnAdmission` | 公共 turn/start 的完整原请求、原凭据、配置及无运行句柄的执行快照 |
| `InitialToolInvocation` | 可首次接纳的 `prepared` 工具快照，含独立 MCP 来源 |
| `PersistedToolApproval` | 原请求、事件位置、第一份决定及一次性消费 |
| `PersistedToolObservation` | 规范输出缺失时保留的原派发状态、错误和效果 |
| `ModelAttemptTarget` | 原执行实例与逻辑模型请求、attempt 和用途的点查关联 |
| `RemainingModelBudget` | 原账户当前可用的模型次数和输入、输出 token 额度 |
| `PersistedModelAttempt` / `ModelAttemptSettlement` | 原 Host、完整冻结请求、输入 token 预留、监督状态以及原规范结果和累计用量 |
| `PersistedModelHistoryFacts` | 同一快照的事件水位、原输入、私有模型记录和实际工具反馈 |
| `ThreadProjectionCheckpoint` | 有版本的完整公共 Thread/Turn/Item 投影检查点 |
| `PersistenceReadView` | 同一读取快照中的受控只读仓储 |
| `PersistenceTransaction` | 同一写事务中的事件追加及类型化仓储写入 |
| `PersistenceDecision` | 回调显式选择 commit 或 rollback，并返回已物化的业务值。提交可以附加同步授权检查。 |
| `PersistenceWriteResult` | 已提交、主动回滚、确认失败或提交结果未知的明确结果 |
| `HarnessPersistence` | 统一一致读取/写事务入口，管理事务连接及视图生命周期 |
| `PersistedLocalDelegation` / `LocalDelegationReader` | 私有父调用、原授权版本和实际子执行。按父调用或子执行定位，查询范围同时覆盖父子 Thread |

### 访问范围与统一事务

`toolInvocations.readTask` 是可选的私有读取端口。按原 Thread 与 Turn 返回最多两条调用快照及核销事实，供消费者判定所需调用是否唯一。结果消费方在同一视图中核对原 Turn 状态和工具注册引用。

Browser 委派读取需要把 [`readTask`](src/ports/persistence.ts) 的 `claimedRevision` 与 `PersistedLocalDelegation.authorizationRevision` 对照。它记录原派发核销时的快照版本，后续派发与结算可能已推进当前调用版本。该字段为可选的私有存储信息，旧消费者可继续使用 `claimed`。缺少必要的版本证据时，Host 不交付依赖该次核销的 Browser 结果。

PersistenceScope 绑定 hostEpoch、principal、持久化授权 scopeId/policyRevision 和 access。授权关联复用执行上下文的字段类型，但应解析为实际持久记录的访问范围；引用和普通字符串都不能充当凭据。Storage 必须在查询中限定 Profile，并落实获准的 Thread/资源范围，Core/策略服务仍须核对当前权限。hostEpoch 字符串不能代替实际单 Host 写入隔离、锁或租约，旧 owner 必须被拒绝。

支持本地委派的适配器通过可选 `delegations` 读取关联，并在写视图通过 `insertLocalDelegation` 锁定原父调用、同事务检查并预留子额度。子接纳有效额度与关联同事务保存，查询与重放沿用原凭据。 [端口](src/ports/persistence.ts) · [SQLite 实现](../storage/README.md#本地委派事务与预算)

`LocalDelegationReader.settlement` 是可选的精确点查端口。父调用和原关联共同定位已经提交的 `delegation/settled`，结果沿用既有事件 DTO。 [端口](src/ports/persistence.ts)

access 分为 read 和 write；HarnessPersistence.write 只接收 write 分支，read 接收两种分支。它独立于 ExecutionAuthorization.readOnly：只读浏览器/文件任务仍须正常持久化接纳、执行和工具事实，而持久化 write 不授权修改工具目标资源。同进程代码仍能伪造对象或使用类型断言，因此适配器必须检查实际访问范围，不能只信任 TypeScript 收窄。

read 回调在一次一致数据库快照中读取，结束后释放视图；查询不创建运行、不修复日志、不重做模型或工具。只能将已物化数据带出回调，不能让事务、仓储、活动 cursor 或 iterator 逃逸后继续使用。write 先取得写入资格再读取，全部仓储绑定同一事务连接；跨 Thread 的同 Profile 变更也不能拆成独立提交。

写回调最多执行一次，只允许有限的数据库工作，不在其中调用模型、工具、网络、插件 Hook 或广播，也不嵌套事务。只在进入回调前、尚无事务工作开始的安全边界处理写入竞争，不能隐式重跑已经开始的回调。Storage 须跟踪所有已开始操作并完成收尾，任何仓储操作失败都会使事务不可提交，即使调用方捕获异常也不能留下部分成功。回调完成后的新操作须被拒绝。

PersistenceOperationOptions.signal 只控制当前数据库操作；尚未开始时已取消不得调用回调，提交前取消须尝试完整回滚，已确认提交后取消不能改写结果。它不进入记录，也不直接取消已接纳 Turn。read 的失败可以 reject；write 的已观察结果必须按下述四种状态分类，意外 reject 也不能被解释为安全回滚。

可选端口 [`watchThreadDirectoryCommits`](src/ports/persistence.ts) 按 Profile 订阅候选提交，覆盖尚未列出的新 Thread。回调只在 Host 内交接 `threadId` 和该 Thread 的批次末尾 `throughSeq`，不授予任何读取权限。回调可合并，提交确认丢失时仍需以原目录范围和持久快照核对。不同 Thread 的序号不能比较。返回的释放函数只解除当前监听，既有 `watchThreadCommits` 和未提供目录监听的适配器保持兼容。

可信取消与审批可通过 `priority: 'control'` 使用后端的保留队列。支持 `watchThreadCommits` 的持久化适配器提供 Profile 和 Thread 范围内的提交提示。Core 按原订阅授权从持久游标读取事件，提示本身可以合并，也可能来自需要核对的提交。

### 仓储与事实

| 仓储 | 只读视图 | 写事务扩展 |
| --- | --- | --- |
| `events` | 固定数字窗口的 lifecycle 事件页；写事务可见本次暂存 | 以预期日志头和同步工厂追加一个事实 |
| `threads` | 当前 ThreadSnapshot、授权筛选及不透明 cursor 列表 | 新建 Thread、按旧投影水位保存快照 |
| `turns` | 精确 Thread/Turn 的一致 TurnSnapshot | 新建 created Turn、按预期当前状态更新 |
| `items` | 单 Item 和固定历史窗口 | 新建 Item、按旧 lastSeq 更新公共投影 |
| `admissions` | 按 Profile/Thread/clientRequestId 查原接纳 | 仅首次插入不可变接纳记录 |
| `modelAttempts` | 按原执行和 attempt 点查，或按 Thread 有界读取内部历史事实 | 首次记录以及原记录的唯一结算 |
| `toolInvocations` | 按当前授权点查快照、占用及指定版本的效果证据 | 首次接纳、比较推进、排他占用和效果留存 |
| `toolApprovals` | 按真实调用点查原请求、决定和消费 | 保存请求、决定或撤回，授权推进时消费 |
| `checkpoints` | 选择指定版本且不晚于目标边界的最近检查点 | 仅插入完整公共投影检查点 |

事件元数据由存储事务分配后传给纯同步工厂，方便 Core 将当前 seq 写入 acceptedSeq、createdSeq、lastSeq 等业务关联。工厂每次 append 最多调用一次，不允许异步等待；Storage 必须检查 expectedThroughSeq 与事务内当前日志头一致，安全分配下一序号/身份/时间，并核对工厂返回元数据没有被替换。时间戳仍不承担全局排序。

输入必须经过严格 JSON 和 HarnessLifecycleEventSchema 校验，跨等待前完成稳定数据物化，检查的值必须就是保存的值。类型不证明 JSON 合法性，也不会自动复制或冻结共享对象。未知事实、未来事件格式、隐藏属性/getter、非法序号/关联及 UTF-16 文本结束位置都不能靠类型断言放行；seq=1 仍专属 thread/created。本次没有修改 protocol 或放宽事件联合。

threads.insert 可在事务内暂存 throughSeq=0、无活跃 Turn 的新行，但提交前必须补齐 thread/created 和对应投影。threads.save 的 expectedThroughSeq 比较旧投影水位，events.append 比较日志头，不能把二者混为同一检查。Turn/Item 更新还分别核对预期状态和旧 lastSeq；数据库外键、事件身份唯一、Thread/seq、幂等键及非终态 Turn 唯一约束仍须存在，cancelling 继续占活跃槽位。

Core 计算状态与投影，Storage 在提交前保证事实、Thread/Turn/Item 必需投影、接纳记录和活跃槽位一起一致落库；缺少事实、投影滞后、错误外键或无关联写入不能形成部分提交。写回调中可以读到自己的暂存变更，不代表这些中间值已成为可发布的公共快照。端口没有手动 commit/rollback/close、底层连接、通用 KV、事件覆盖/删除或任意 SQL 入口。

写事务可提供 `readTurnProjection(threadId, turnId)`，返回指定 Turn 的 Item 以及指定和活跃 Turn 的行。支持此入口的后端负责按水位生成、校验和轮转完整公共检查点。Core 继续为使用完整检查点接口的其他适配器保存完整前态。 [事务契约](src/ports/persistence.ts)

### 接纳、历史与检查点

PersistedTurnAdmission 保存完整已解析 TurnStartParams，包括原请求预算，以及原 created 凭据、固定配置和实际执行身份/父子关联、有效预算、期限、历史授权关联。Core 比较完整请求，不能只比较文本，也不能用最新默认配置重新解释原请求；相同请求返回原凭据，冲突不得覆盖记录。记录与 created Turn、输入所需公共事实及接纳事件同事务存在，在约定重试窗口内不得因清理内存或 Turn 结束而丢失。

可选的 `browserGrantFingerprint` 绑定可信 Browser Turn 的原授予。该字段只承载摘要，用于核对同一请求的原接纳。历史接纳记录可省略此字段。 [持久化端口](src/ports/persistence.ts)

支持最终助手正文点查的后端可实现 `items.lastCompletedAssistant(threadId, turnId)`。视图按原 Thread 和 Turn 返回最后一条已完成的公开助手 Item 标识、序号及正文。调用方在同一授权视图核对业务证据和读水位。 [持久化端口](src/ports/persistence.ts)

存储可实现 `toolApprovals.pendingForTurn`，在当前读视图中按原 Turn、工具和查询时间返回最多两条待决候选。调用方用两条候选检出歧义，并核对原调用及存储中的审批投影。 [持久化端口](src/ports/persistence.ts)

模型尝试须在派发前取得首次提交确认。结算可保留取消后收到的规范回复与用量，监督状态单独表达。结算缺失时保留原请求，派发和计费可能仍未知。读取历史事实时以同一快照的事件水位和当前授权主体归属为界。`modelAttempts.history(threadId, maxRecords, 'effective')` 返回仍生效的检查点及未覆盖记录，二者合计超限时失败。省略第三个参数时按原始记录计数。Core 将这些事实投影为 `ContextHistorySnapshot`。 [SQLite 模型仓储](../storage/README.md#私有模型调用仓储)

`modelAttempts.admit()` 在原写事务中读取当前 Turn 的持久预算，累计普通 step 和辅助摘要的用量，并暂存新请求及完整输入上界。Core 提供的预算快照用于核对原接纳归属，有限输入额度要求可验证的上界。首次点查中的 `inputUpperBoundTokens` 允许为 null，用于保留缺少原预留的记录。 [模型接纳端口](src/ports/persistence.ts)

`modelAttempts.remainingBudget()` 按当前授权和实际执行身份读取原账户余额，可与有效历史在同一读事务获取。各额度保留 `null` 表示无上限，已耗尽的额度返回 `0`。外层 `null` 表示没有匹配的活跃执行。派发资格仍由接纳时的写事务核验。 [余额端口](src/ports/persistence.ts)

`contextCompactions` 与模型账本共用事务视图，直接使用 `ContextCompactionCheckpoint`。`read` 按原检查点身份、revision 及完整来源边界确认一条记录。`list` 按持久写入顺序提供完整且有界的结果。写事务的 `insert` 只接受首次暂存，Core 在同一事务中复核完整有效历史及覆盖范围后决定提交。 [SQLite 压缩检查点仓储](../storage/README.md#私有上下文压缩检查点)

`InitialToolInvocation` 从统一工具快照收窄到首次准备记录，保留 model、tool-task 或 external-mcp 的实际来源，`intent` 和 `authorization` 为 `null`。`admit` 返回 `true` 表示在写事务中已暂存，重复 ID 返回 `false` 并由调用方决定回滚。点查按当前授权读取，可返回原 Host 的历史快照及占用证据。`advance` 比较当前快照，授权推进与必要的审批消费在同一事务提交。

支持独立调用的后端提供可选 `toolInvocations.readAudit({ clientId, auditId }, revision?)`。身份和授权取自当前持久化范围，仓储在其中核对原客户端及审计引用。返回原 `hostEpoch`、最新 `snapshot` 和 `evidenceRevision` 对应的占用与效果信息。显式版本选择效果证据，最新快照与证据各自保留真实版本。 [端口](src/ports/persistence.ts) · [真实后端回归](../storage/tests/integration/external-mcp-audit-sqlite.test.ts)

持久记录不包含 AbortSignal、活动资源句柄、Provider 凭据或原生 grants。历史 scope、policyRevision 和预算关联不恢复当前授权；重启核对/中断与重新授权由 Core/Storage 启动恢复负责，不由普通 read、thread/resume 或检查点读取触发。首期接纳记录只针对公共 turn/start，内部确定性工具任务和子委派的专用接纳记录尚未定义。

事件页继续使用固定 (afterSeq, throughSeq]；history 继续使用固定 throughSeq 和绑定授权范围/版本/排序的不透明 cursor。每次请求可使用不同读事务，但窗口不能跟随新事件漂移。历史页必须返回该边界上的 Item 内容，不能用“当前 Item.lastSeq 小于上界”简单过滤掉已被后续更新的旧 Item；实际历史版本读取或只读重建由实现提供。通用 Thread 列表仍允许带 nextCursor 的空扫描页，不套用历史/事件的全部限制。

ThreadProjectionCheckpoint 明确保存一个 projectorVersion 下完整的 ThreadSnapshot、公共 Turn 和 Item 投影；范围和 throughSeq 从 snapshot 取得。版本是正安全整数，独立于包、事件格式和数据库迁移。latest 不得静默返回其他版本，insert 不得覆盖同版本/Thread/边界的不同内容，完整性、身份关联、序号边界和容量都须校验。它不保存完整模型上下文、实际工具参数/输出、审批消费状态或原生资源，也不能代替对应内部仓储或被当作可执行快照。

### 提交结果与后续边界

PersistenceDecision 要求回调显式返回 action=commit 或 rollback；仅返回一个业务失败对象不会自动回滚。PersistenceWriteResult 的四种结果各为独立成员，即使失败载荷形状相同，也可按单一 status 用 Extract 提取确认未提交或提交核对处理器的完整输入。其语义为：

- committed：确认耐久提交后才提供 value 和本次实际追加的有界事实批次；没有新事件时可为空。各 Thread 内有序，跨 Thread 不比较 seq。
- rolled-back：回调主动回滚且确认未提交，保留业务值（如拒绝或原幂等凭据），events 必须为空。
- failed：回调、校验、取消或存储失败，且已确认本次没有提交；只提供内部 cause，不发布成功值或事实。
- indeterminate：无法确认是否提交；只提供内部 cause，Core 须按原持久身份核对，不能自动重跑回调或副作用操作。存储提交未知与工具调用结果未知分别处理，不能由此推断某个 invocation 已派发或已回滚。

cause 是进程内 unknown，必须隔离并脱敏，不能原样成为 RPC 数据。提交确认后，通知/诊断观察者失败不能把结果改成 failed 或诱导重试。events 批次不是第二个事实源或可任意顺序广播的队列；Core Dispatcher 继续读取同一日志并按 Thread 顺序投递。RuntimeFacade 的原子 backlog/live 交接还需要 Core Dispatcher/Storage 协调，本文件不自动建立监听或证明响应先行。

本次只声明类型和写入前后约束，没有 SQLite、迁移、事务管理器、投影算法、游标 codec 或运行时校验实现。工具 invocation、审批决定的一次性消费、委派私有仓储、模型 attempt、预算账本及其他领域记录，待相应端口明确后纳入同一事务设施；公共工具/审批 Item 不等于这些权威内部记录已经实现。相关行为仍待 Core/Storage 集成与真实后端验证。

## ports/model.ts

| 导出 | 用途 |
| --- | --- |
| `ModelTextPart` | 复用 protocol 文本数据形状的只读视图 |
| `ModelReasoningPart` | 仅供内部上下文使用的明文推理块 |
| `ModelToolCallPart` | 带模型 call ID 和原始参数文本的工具提议 |
| `ModelAssistantMessage` | 保留文本、推理与工具块顺序的内部回复 |
| `ModelMessage` | 用户、助手及带真实 invocationId/状态的工具历史 |
| `ModelToolDefinition` | 纯 JSON Schema 工具描述，无执行函数 |
| `ModelInput` | 已组装的系统指令、历史、工具与明确工具选择 |
| `ModelGenerationSettings` | 显式输出上限、温度、reasoning effort 与停止序列 |
| `ModelCapabilities` | 精确模型的上下文/输出上限及工具/明文推理能力 |
| `ModelConfigurationSnapshot` | 模型版本、适配器注册版本、设置及能力的固定关联 |
| `ModelCallIdentity` | 逻辑模型请求、attempt 及 step/辅助压缩用途 |
| `ModelPrepareRequest` | 真实 Turn 上下文、选择、设置和独立取消信号 |
| `ModelRequestSnapshot` | 派发前记录的 call、固定配置与完整输入 |
| `ModelUsage` | 含明确未知值及子集语义的单次累计 token 用量 |
| `ModelFailure` | 复用错误摘要并携带等待提示，不授予重试权限 |
| `ModelResult` | 正常模型结束、失败或取消的明确结果 |
| `ModelEvent` | 块开始、追加与唯一结果的封闭内部进展联合 |
| `ModelRun` | 本次流与本地活动/租约的退出屏障 |
| `PreparedModelCall` | 固定注册的一次性执行入口及本次释放责任 |
| `ModelService` | 准备单次模型调用的窄服务端口 |

### 首次专家回执的私有查询

[RemoteTaskReader.findByInvocation](src/ports/expert-task.ts) 在当前持久化视图内按 `threadId`、`turnId` 和 `invocationId` 查找原派发绑定。即时消息没有可供客户端反查的任务句柄，也可按同一调用查证。实现需沿用 Profile 与主体隔离，未命中返回 `null`。远端标识、路由和凭据不进入公开回执。已有 `find(threadId, taskId)` 仍按原任务查询。

[RemoteTaskRepository.linkReader](src/ports/expert-task.ts) 在同一 Profile、主体和首次任务绑定下，用当前版本关联唯一的管理线程 `readerThreadId`。仅有发送授权或旧数据时该字段可缺省。关联后保持首次观察，后续结果各自随工具执行结算。`RemoteTaskReader.queryTurn` 可按 `read` 或 `cancel` 点查最近尝试或最近成功，省略动作时取整条线程。比较前驱 `expectedVersion` 始终沿整条线程计算。

仅开查询的 Host 沿用 `native-expert-task-read`。启用取消时，Host 的 `native-expert-task-control` 线程串行管理原任务。[isExpertCancelAdmission](src/ports/expert-task.ts) 核对专用 Agent、`native-expert-task-cancel`、固定请求键格式和唯一输入。Core 和任务工厂继续核对原资源、绑定、工具引用与单次审批。三个动作的凭据用途互不代用。

### 准备、记录与派发

本文件复用 ModelSelectionReference、TurnExecutionContext、TurnInputItem、ToolCallItemPayload/ToolInvocationStatus、TurnError 和 JsonObject，不重复定义公共 RPC、事件或 Item。模型消息是完整模型输入的内部契约，不是公共展示 DTO；其校验也不能直接套用公共 TurnInputSchema 的全部限制，例如流中允许从空内容开始追加。

Core 先为逻辑请求分配 modelRequestId 和从 1 开始的 attempt，并记录普通 step 或辅助 compaction 用途。重试仍属于同一固定逻辑请求，但必须有新的 attempt；输入或请求语义改变时建立新的逻辑请求。压缩沿用真实 Turn 的预算、授权与取消，不得自行运行第二个 Agent Loop。

ModelService.prepare 只解析精确模型、固定版本、设置、能力和凭据，不发起模型生成。服务必须在同一适配器注册下完成解析并捕获不可变 adapterRevision，返回非秘密 ModelConfigurationSnapshot；只有 models/credentials 持有秘密和 SDK/连接。maxOutputTokens 必须显式给出且不得放宽，非法或不支持的设置明确拒绝；temperature/reasoningEffort 的 null 表示不发送该控制。平台默认值由可信配置解析者在准备前确定，最终快照中的 null/空数组保留明确省略语义，不在派发时补默认值，也不承诺固定 Provider 的远端内部默认行为。

随后 Context 根据相同能力和配置组装 ModelInput 并产出稳定 ModelRequestSnapshot，Core 核对并记录 attempt/预算、实际请求及来源后才调用 prepared.execute。执行点必须核对 call/configuration 与准备时捕获值，重新检查当前权限、注册、信号和期限；准备后撤权或注册不可用须失败，不能悄悄切换新注册、Provider 或默认模型。模型目录展示缺失也不能单独作为拒绝精确模型的依据。

一次准备入口最多 execute 一次，包括同步失败；一次 attempt 至多派发一次生成请求。端口没有自动重试、模型回退、工具执行、会话读写或完整 Agent 方法。Core 决定是否重试及其等待/预算，适配器不能在一次 attempt 内偷偷重复生成请求；Provider 连接、SDK 自动重试及凭据刷新流程也必须遵守这个边界。

readonly 只提供静态约束。可信构造者必须在记录前建立稳定数据，实际保存值与派发值一致；models 在跨等待前校验并物化数据，不能在记录后重新读取 getter 或可变别名。数值安全、严格 JSON、工具 Schema 子集、模型上下文容量和真实请求字节数仍须运行时验证，类型不会查询已持久的请求或代替预算预留。request 快照不得存入 signal、凭据或活动句柄；其中的内部元数据也不能原样变成 Provider wire 参数。

### 内容、工具与用量

首期只声明文本、明文 reasoning、工具提议和文本工具反馈。ModelToolCallPart.modelCallId 只负责模型消息配对，实际执行仍使用 Core/Executor 的 invocationId。原始 argumentsText 可能是不完整或非法 JSON；即使模型正常以 tool-calls 结束，也必须先完成严格 JSON、工具 Schema、当前注册、权限、审批及派发前检查。工具描述可见不等于获准调用，工具反馈中的 indeterminate 不能改写成 failed 或已回滚；反馈裁剪必须按明确 Context 策略处理，公共 argumentsSummary/resultSummary 不能直接冒充完整反馈。

ModelEvent 使用从 0 开始的连续块位置，每块只开始一次，开始内容和之后原文 delta 一起重建最后 response；delta 可交错到已打开块，但不能改写种类、工具 ID 或名称。追加后的 UTF-16 长度和整流字节、块数、队列大小都必须有界。无需 Provider 真正流式传输时，可先发包含完整内容的 part/started，再发 settled，不能仅靠无内容 EOF 结束。

ModelRun 返回后的正常/已识别失败/取消路径须恰好产生一次末尾 settled，并继续读到 EOF；缺失、重复、未知事件或内容不一致是协议异常。正常 completed 只表示模型生成结束：stop 不应附带工具提议，tool-calls 必须包含完整提议，length/content-filter 仍可能是截断，不能据此执行工具或宣布 Turn 成功。失败/取消保留已观察内容及已知用量，半截工具调用不能派发；消费者提前停止或意外读流异常时，Core 可能收不到 settled，仍须中断本次 attempt、清理并记录未知项，不能自动复用原句柄或当作零成本。

ModelUsage 是单次 attempt 的累计快照，四个字段都必须显式给值。已知数值为非负安全整数，null 表示未报告；inputTokens 包含缓存命中，outputTokens 包含推理，cacheReadInputTokens 与 reasoningOutputTokens 分别是前两项的子集，不能重复相加。适配器须按 Provider 的真实口径归一化，未知用量不能补成 0 或据此释放全部预算；用量不是计费金额或整个 Turn 的精确总额。ModelFailure 的等待提示不决定重试，失败也不证明远端从未接收请求。Provider 请求 ID 只用于受控诊断，不替代 Core 请求身份。

reasoning 只留在允许访问的内部请求/结果中，不直接转为 DriverAssistantEvent、公共助手文本或可丢弃诊断属性。图像、多媒体、签名/加密推理状态及其他无损 Provider continuation 不在首期范围；适配器若必须依赖这些状态才能正确往返，需要明确报不支持，不能悄悄丢弃后宣称可重放。后续按具体 Provider 消费需求扩展契约，不以任意 providerOptions/unknown SDK 块绕开边界。

### 本次调用的取消与收尾

ModelPrepareRequest.signal 由 Core 为这次 attempt 单独拥有，context.signal 仍是独立 Turn 信号；任一取消都须停止本次准备、新派发并清理本次本地活动，不能通过取消单次调用反向中止整个 Turn。已取消时不开始准备；准备失败/取消 reject 并释放尚未交付的资源。成功交付后这两个信号继续约束 PreparedModelCall，不采用 RuntimeFacade 读取准备成功后解绑的规则。

Core 是准备句柄的 owner。组装/持久记录失败或尚未执行时，调用 dispose 撤销本次准备；execute 返回前抛错须收尾已取得的资源，返回 ModelRun 后，流失败、取消或消费者提前 return 也不能遗留无人监督的活动。迭代器提前 return 须触发本次本地取消/收尾；仅停止轮询不证明已退出，Core 仍须处理信号、队列上限及期限。执行中 dispose 取消并等待该轮 finished，完成后 dispose 仍须安全幂等。它不能关闭其他请求或共享 models 服务。

events、唯一明确结果、EOF 和 finished 含义不同。Core 必须并行消费进展并等待本次退出屏障，避免背压死锁；finished 正常完成只证明本次拥有的本地活动与准备/执行租约已收尾，缓冲事件仍可能未读完。清理不明时 reject，Core 继续撤销派发资格、按期限监督及记录未知状态；这不证明远端计算已停止、计费结束、外部副作用回滚、Turn 已持久结算或其他请求退出。

`ports/model-data` 提供请求、配置、内容块、结果与 usage 的共用结构校验。原流和最终回复继续由 Core 监督核对。SQLite 提供模型尝试及内部历史事实，Context 使用这些事实和注入的估算器生成请求。 [Core 模型监督](../core/README.md#单次模型调用监督) · [Context 服务](../context/README.md)

## ports/context.ts

| 导出 | 用途 |
| --- | --- |
| `ContextHistoryBoundary` | 同一 Profile/Thread 的事件水位、内部投影版本和历史 revision |
| `ContextCompactionCheckpoint` | 完整压缩摘要、原覆盖单元、来源边界及策略版本。正式入历史前须确认提交 |
| `ContextSource` | 事件、原 Turn 模型/工具、指令、技能、资源、运行事实、工具描述与压缩来源 |
| `ContextHistoryUnit` | 保持调用/反馈配对的不可拆分历史单元及保留要求 |
| `ContextHistorySnapshot` | 固定逻辑观察点的全部有效内部历史 |
| `ContextInstruction` | 受信任的固定指令贡献 |
| `ContextDataContribution` | 只作为带来源数据注入的已捕获资源/运行事实 |
| `ContextToolContribution` | 固定工具描述与注册/Schema 来源 |
| `ContextLimits` | 完整输入 token、字节、消息、工具、指令块和元数据限制 |
| `ContextTokenEstimate` | 带估算器版本的估计值与独立可保证上界 |
| `ContextMeasurement` | 完整规范输入和元数据的字节/模型封装 token 计量 |
| `ContextProvenance` | 最终指令、消息、工具位置与实际来源的完整映射 |
| `ContextSnapshot` | 含完整 ModelRequestSnapshot、来源、边界及已知上界的稳定结果 |
| `ContextCompactionPlan` | 固定历史版本内可安全压缩的连续单元候选 |
| `ContextAssemblyRequest` | 普通 native-loop step 的固定配置、完整历史、贡献、限制与独立取消 |
| `ContextAssemblyResult` | ready、compaction-required 或 blocked 的可判别结果 |
| `ContextService` | 不含模型/工具派发或事实写入的组装入口 |

### 完整历史、固定边界与来源

execution-context.ts 承载谁在执行、授权/预算/资源关联及取消；本端口承载每次模型请求的内容组装。Core 先准备模型，再把真实 TurnExecutionContext、已有 native-loop 配置分支和准备句柄的非秘密 ModelConfigurationSnapshot 交给 ContextService。这里只接受普通 step；辅助压缩的模型请求使用独立的 compaction 用途由 Core 监督，不能递归开启第二个主 Loop。

ContextHistorySnapshot 由可信 Core 投影 owner 在同一逻辑观察点取得。它包含全部有效 ModelMessage，已接纳用户输入恰好出现一次。实际调用参数、反馈和状态来自权威内部记录，Core 从真实 SQLite 接纳、模型及工具账本重建这些事实。公共历史、展示摘要和公共压缩说明各自保留原有用途。 [内部历史账本](../core/README.md#sqlite-模型调用账本与内部历史)

边界同时记录 Profile、Thread、throughSeq、内部模型历史 projectorVersion 与 revision。throughSeq 只标识公共 Thread 事实水位；私有 attempt 或有效历史因压缩改变时，水位可能不变，revision 仍须变化。Core 与 Context 共用 `MODEL_HISTORY_PROJECTOR_VERSION`。历史通过 `activeInput` 标记实际活跃 Turn 和接纳输入单元，无可见活跃输入时为 `null`。组装校验该定位、原事件和当前执行，历史模型/工具另保留原 turnId。

历史以稳定、唯一的 unitId 排列成不可拆分单元，工具提议与反馈不能被切开；缺失、重复或错配时返回 invalid-history，不能补造 aborted/succeeded 或把未知当作失败。实现必须按模型 call ID、真实 invocationId、原 Turn 和历史范围核对具体配对，不能只比较工具调用/结果的数量。失败/取消回复中未成形提议的入模规则属于可信投影；不能保真表达时阻止组装，不能补造反馈通过配对检查。当前接纳输入及未决/未知结果必须保留，required 不得静默压缩或删除；不能仅信任调用者填写的 retention 标签而跳过实际检查。

ContextInstruction 仅接受经过可信 owner 解析的 platform-instruction、agent-definition 或 skill 来源；Agent 定义身份/版本须与本 Turn 绑定核对，技能引用不能自行赋权。页面、文件、专家返回及时间/环境事实分别以 resource/runtime-fact 进入 ContextDataContribution，按固定 assemblyRevision 加来源标识并作为 user 数据消息，不能变成系统指令、助手决策或工具结果。运行事实已捕获，不在 assemble 内读取最新页面、文件或系统时钟。工具描述使用 ModelToolDefinition，名称、版本、Schema 摘要仍需校验，模型可见不等于获准执行。

来源标签与 digest 仅用于关联，不能代替授权、内容物化或真实性检查。摘要算法/编码随对应生产者版本固定，并由具体服务核对；本接口不把字符串当作不可伪造凭据。最终每个指令块、消息及工具位置都必须有且只有一个非空来源映射，位置是数组下标而非 Thread seq；输出顺序和所有变换必须可归因，变换失败不能静默忽略。指令贡献和动态贡献保持可信入口已确定的顺序，具体来源包装/插入/归一化规则由固定 assemblyRevision 定义，规则不可用时明确失败。

### 容量判定与压缩协作

ContextLimits 的六项限制都由 Core 显式解析；token 限额来自有效剩余预算、模型已知上下文上限、至少预留已准备 maxOutputTokens 的输出空间及安全余量的交集，不能用模型上限 null 推导无限输入。组装器核对已知模型上限与输入/输出合计；未知 Provider 容量仍可在明确的 Host 策略限额下判断本地容量，但不能宣称 Provider 一定接受请求。所有限制不得被贡献者或组装器放宽。

计量覆盖最终完整 ModelInput：指令、历史、工具 Schema、动态数据的来源包装以及模型编码/封装 token 开销，不能只计算聊天文本。inputBytes 使用稳定规范 ModelInput 的紧凑 JSON UTF-8 字节；metadataBytes 计量紧凑对象 `{ boundary, assemblyRevision, provenance, tokens }`，其中 tokens 是本次 token 估算，避免将计数字段本身递归计入计量。它们均不是实际 Provider wire 字节数，真实请求大小还由 models/传输实现检查；最终消息数、工具数、指令块数与上述两类字节都须独立满足限制，元数据也不能无界。

ContextTokenEstimate 明确区分 estimatedTokens 与可保证的 upperBoundTokens，并固定精确模型/适配器对应的估算器/词表/封装规则版本。未知为 null，不能补为 0、无限或用经验估计冒充上界；ready 静态要求已知上界，运行时还须检查上界、所有容量、安全整数、配置和实际内容关系。仅有估计而无可靠上界时返回 token-count-unknown；估算不等于 ModelUsage 或 Provider 已报告用量，也不能因此跳过实际用量结算。

只有 ready 携带稳定 ContextSnapshot，内部 request 直接复用 ModelRequestSnapshot；Core 继续核对 call/model 配置与准备句柄，记录请求、来源和预算后才派发。compaction-required 只含同一历史版本内连续、非空且工具两侧配对平衡的 compactable 单元候选和完整候选计量，不返回可提前派发的半成品输入。若指令、工具、required 单元或单个不可拆分结果本身无法满足容量，且不存在有用安全候选，则 blocked，不能通过任意截断抹去原始参数、调用状态或未决事项。

本期把压缩需求显式交还 Core，由其协调 compaction 领域服务；压缩如需模型，通过独立 modelRequestId/attempt、同一预算/授权/取消监督执行。组装端口没有可调用模型句柄、CompactionService 实现或自动循环。候选不保证摘要会变小，Core 必须限制重试/无进展次数；压缩提交前按原 Profile/Thread/revision/覆盖单元检查，不能只比较 seq，也不能在 Context 内删除原事实。摘要仅在提交后作为带来源的 user 数据重新投影，保留策略版本、完整摘要和覆盖单元，不把公开 context_compaction.summary 当内部摘要。

压缩后重新取得有效历史 revision、重新组装及完整计量。输入语义改变时新建逻辑模型请求。普通模型重试沿用固定输入和来源，使用新 attempt。候选构造与持久读取通过 `ports/context-data` 共用摘要单元和有效历史 revision 的生成规则。 [共享数据规则](src/ports/context-data.ts)

### 取消、稳定结果与实现范围

本次 assemble 使用独立 signal，同时受 context.signal 与执行期限约束；任一信号触发都应停止本次本地工作，已取消时不得开始。取消 reject 并回收本操作资源，不能返回伪造 ready 或空成功；单次取消不能反向中止整个 Turn。assemble 的 Promise 覆盖本操作，不转移活动句柄，完成/拒绝前须收回本次活动；Core 仍需限时监督清理异常。成功返回的只读数据不再由该组装信号控制，之后取消仍由 Core 与已准备模型句柄阻止新派发。

readonly 不自动复制/冻结，来源和数值类型也不会证明数据库归属或真实上界。可信入口须先物化稳定历史/贡献，所有变换结束后再校验完整请求、来源和容量；跨等待前处理严格 JSON、getter/隐藏属性/非法原型/循环等问题，实际记录和派发必须使用同一份最终数据，不能在检查后改读可变别名。已识别问题用 blocked 的内部分类与脱敏 TurnError 摘要表示，没有新增公共 RPC 错误码；授权/取消及意外实现错误仍可 reject，不能原样暴露异常或 AbortSignal.reason。

`@browseros/harness-context/service` 已实现固定快照、配对与来源校验、容量计量、候选压缩及取消等待。真实 SQLite 与 FakeModel 的组合验证覆盖实际请求落盘和派发。生产 tokenizer、压缩策略及运行接线各自沿用对应端口。 [Context 实现](../context/README.md) · [压缩端口](#portscompactionts)

## ports/compaction.ts

| 导出 | 用途 |
| --- | --- |
| `CompactionModelInput` | 复用 `ModelInput`，固定空工具列表与 `toolChoice: 'none'` |
| `CompactionRequest` | 原计划、原快照、固定检查点身份、合并的取消信号及 Core 摘要回调 |
| `CompactionResult` | 复用检查点和有效历史类型，承载待提交的冻结候选 |
| `CompactionService` | 一次候选校验、摘要请求和检查点构造 |

Core 核对计划与本次执行的归属，物化同一边界下的历史，并合并 Turn、单次操作和期限信号。Compaction 核对完整原边界与覆盖单元，校验通过后至多调用一次 `runModel(input, signal)`。该回调只接收规范模型数据和本次信号。Core 捕获原 Turn 的授权、预算及模型配置，分配辅助 `compaction` attempt，在派发前记录请求并确认本次收尾及结果、用量结算后交回 `completed`。取消、故障和未确认的 attempt 通过拒绝结束。完成原因和摘要文本仍由策略校验。

调用开始前及回调收尾后检查取消。构造成功时返回的 `checkpoint` 和 `effectiveHistory` 是待提交数据。Core 负责在写事务中再次核对原 Profile、Thread、事件水位、投影版本、历史 revision 和覆盖区间。提交未知时沿用原身份核对。确认提交后重新组装并对完整输入计量。

Compaction 已实现 `compact()` 的候选编排。Core 的 `runCompaction()` 提供受监督回调、事务内复核以及确认提交后的重新计量。真实 SQLite 集成使用 FakeModel 验证调用与结算。 [服务实现](../compaction/README.md#服务入口) · [Core 压缩](../core/README.md#core-上下文压缩)

DeepSeek Harness `47f943859b` 的 `RegionDependencies.summarize` 将区间组装和摘要执行分开，但输入和执行关联基于 Agent 与 Session，`CompactionEngine` 持有 Cordis 服务与历史替换职责。Codex `67f0994b53` 由 `run_auto_compact()` 选择压缩实现，局部实现收齐完整输出并记录用量。这里复用本项目 Context 与 Model 数据类型，采用单次 Core 回调和候选提交流程。 [DeepSeek 回调](../../../../../../deepseek-harness/packages/compaction/compaction-basic/src/region.ts#L27) · [DeepSeek 服务](../../../../../../deepseek-harness/packages/compaction/compaction/src/index.ts#L96) · [Codex 调度](../../../../../../codex/codex-rs/core/src/session/turn.rs#L1592) · [Codex 结果收尾](../../../../../../codex/codex-rs/core/src/compact.rs#L825)

## ports/tool-executor.ts

| 导出 | 用途 |
| --- | --- |
| `ToolEffect` | 受信任策略使用的 read/write/external/process 效果类别 |
| `ToolRegistrationReference` | 固定工具名称、注册身份与不可变版本 |
| `ToolDescriptor` | 注册 owner/scope、输入输出 Schema、效果、能力、超时、串行组及去重说明 |
| `ToolInvocationOrigin` | 模型 step、确定性任务或独立外部 MCP 的真实来源 |
| `ToolExecutionLimits` | 完整参数/结果/模型文本字节与 artifact/资源变化数量限制 |
| `ToolExecutionRequest` | 顶层 source 与正确上下文、原始 JSON 参数、固定工具和独立取消配对 |
| `ToolInvocationIntent` | 变换后参数、绑定摘要、实际效果/资源及非秘密上下文的稳定快照 |
| `ToolApprovalConsumption` | approve_once 决定的一次性消费记录及 intent 版本 |
| `ToolDispatchAuthorization` | 当前策略/范围与 intent/审批消费的持久授权关联 |
| `ToolResourceEffect` | 对受控资源已观察到的创建/更新/删除事实 |
| `ToolEffects` | 适配器声明范围内的完整/部分/未知观察覆盖 |
| `ToolOutput` | 完整 JSON 值、有界模型投影、artifact/委派身份与已知变化 |
| `ToolInvocationOutcome` | 派发位置与成功/失败/取消/未知操作结果的关联 |
| `ToolInvocationSnapshot` | 复用协议七态的已提交账本快照，含原 intent/授权和结果 |
| `ToolExecutionResult` | recorded 终态或提交未确认及已观察操作结果 |
| `ToolExecutionEvent` | 已提交活跃快照、待决审批及唯一明确结算 |
| `ToolRun` | 单次事件流与本地活动/租约退出屏障 |
| `ToolInvocationReadRequest` | 独立认证身份和取消信号下的只读账本核对 |
| `ToolExecutor` | Core 实现的统一 execute/read 窄入口 |

### 来源、注册和规范参数

ToolExecutor 的入口属于可信 Core 调用面，外部 MCP 参数和模型提议先由各自入口解析为受控请求。source 在顶层区分 model、tool-task 和 external-mcp，默认联合可直接收窄对应上下文；模型只允许普通 step，保留真实 Turn/AgentInstance/lineage、modelRequestId/attempt、modelCallId 和展示 itemId。实际执行去重始终使用 invocationId，不用这些关联身份替代。

独立 MCP 使用通用 ExecutionContext、认证 clientId 与持久 auditId，不要求创建用户 Thread/Turn，也不能通过结构兼容借用交互 Agent 的 execution/lineage 或活动租约。其预算、资源 scope 和授权由可信入口独立解析；身份对象和普通字符串可被同进程代码构造，实际主体/Profile/资源归属仍须运行时检查。MCP 若需要人工审批而当前没有可用的受权交互通道，应在派发前拒绝，不能伪造用户 Turn、套用另一用户的审批或默认放行。

请求只携带已捕获的 ToolRegistrationReference 与真实 JSON 参数，名称/版本来自可信注册解析，不接受 execute、approved、效果分类、原生 grants 或任意容器。ToolDescriptor 复用模型工具描述/Schema 字段，增加 Core 所需的完整注册元数据；本文件没有注册表 API、工具实现函数或插件 Loader。未知名称由可信注册解析拒绝，失效/撤销的固定引用还须在 Executor 与执行边界再次检查，不得悄悄转给同名新注册。注册 owner 卸载须先停止新接纳，排空或中断本注册在途调用，再撤销实现/租约，不关闭无关调用。

同一注册可同时具有 read/write 等效果，聚合工具必须按真实 action、规范参数和实际目标解析本次效果/资源。MCP readOnlyHint、描述元数据、模型声明或 readOnly=false 均不构成最终授权；只读、当前运行状态、撤权、预算、并发组及资源能力必须由强制 Policy/Approval/Executor 和领域所有者落实。Hook 只能收紧或参与明确的参数变换，不能替代这些服务或修改 invocationId、主体、grants 与已提交事实。

规范化及全部参数变换后再建立 ToolInvocationIntent，记录完整固定描述、真实参数、argumentsDigest、实际效果/目标、来源与显式投影的非秘密上下文；不能把整个 request/ExecutionContext 通过类型断言直接当持久 JSON，因为其中含有 signal。落盘、摘要、审批绑定和实际派发必须使用同一份稳定数据，跨等待前执行严格 JSON/Schema 校验与物化，拒绝 getter、隐藏字段、非法原型、循环、稀疏数组或非有限数值等。readonly 不自动复制/冻结，也不证明摘要真实或数据库外键有效。

### 授权、审批消费与派发事务

管线依次落实固定注册/参数、有效只读/运行/预算/资源策略、必要审批、持久 intent/授权，确认提交后才越过工具执行边界。不能在数据库事务中等待人工审批、工具/网络返回或观察者；执行等待在事务外，短事务分别完成必要记录/消费/比较更新。预算预留、单 Thread 活跃约束、同 step 顺序工具派发及取消后停止新派发由 Core 实现，descriptor.concurrencyKey=null 不解除这些约束。

ToolApprovalConsumption 复用 approve_once 的原记录凭据，另有消费身份、intentRevision 和 consumedAt。客户端 approval/respond 成功、批准被一次性消费、授权记录提交、工具实际派发是四个不同事实。消费必须查询原审批绑定的 Profile/Thread/Turn/invocation、规范参数、资源、策略版本和有效期，原子保证只消费一次；reject、过期、撤权或已经消费都不能形成可用批准。ToolDispatchAuthorization 是已提交的授权关联普通数据，不是可转交的执行 grant；approval=null 仅表示当前策略无需人工审批，不表示缓存了会话/永久批准。

参数或资源在审批后变化，要重新规范化、校验、生成 intent 版本并重新判定/审批；已消费批准不能迁移到另一个版本或 invocation。工具已派发后更不能修改同一 ID 的输入并再执行。实际操作点仍须核对当前注册/授权、租约、资源与 epoch：Core 的授权关联不能代替 Chromium Gateway 或其他资源所有者的最终检查。descriptor.idempotency=invocation-keyed 只是执行边界去重能力说明，去重范围和 epoch/保留期限由对应适配器核对，不承诺跨进程 exactly-once 或浏览器重启后去重。

ToolInvocationSnapshot 保留协议 prepared、authorized、dispatched、succeeded、failed、cancelled、indeterminate 七态，不重定义另一套公共生命周期；授权与派发分支也可分别通过 Extract 提取。prepared 尚可没有完整 intent，authorized 不证明已发出，dispatched 不证明远端已接收或结果已知。已派发或发送窗口未知的终态必须保留原 intent/授权；验证拒绝和派发前取消则可以尚无这些完整记录。

当前 HarnessPersistence 仍只有公共投影/接纳等仓储，没有实现本文件的 invocation/审批消费/授权/输出私有仓储。类型要求这些事实与必要公共事件/Item 在同一事务设施内提交，不代表已具备存储方法或真正原子性；后续扩展 Persistence/Core 时落实，不在此新增 SQL、传输或浏览器实现。

### 操作观察、提交确认和模型反馈

ToolInvocationOutcome 独立表达实际操作观察。成功必须对应已派发和完整 ToolOutput；参数/权限拒绝可在未派发时明确失败，派发后也可有权威确认的失败。派发前取消没有工具输出；派发后只有执行边界已确认的取消才可记录 cancelled，并保留已观察部分结果/变化，仍不代表副作用回滚。发送窗口、超时、断管道或进程丢失导致无法确认操作结果时使用 indeterminate，不能改成普通失败或自动重做。

ToolExecutionResult 再单独区分 recorded 和 unconfirmed：只有确认结果记录提交，才返回含终态快照的 recorded；即使操作已经成功，提交失败/未知仍可返回 unconfirmed，保留规范 success 观察，不把工具改报失败。outcome=null 表示尚未形成可安全记录的规范观察，不证明操作没发生；Core 必须保留可核对证据并按同一 invocationId 查账本/执行边界，不能创建新 ID 自动重做。实际操作未知与数据库提交未知分别核对，结果补写不重新派发，也不再次消费审批。

unconfirmed 必须显式提供顶层 dispatch=not-dispatched/dispatched/unknown，便于直接收窄整个结果；非空 outcome.dispatch 必须与它一致。只有确认未派发的准备失败/取消允许 intent 或授权尚不存在；已派发或发送窗口未知必须保留完整 intent 和原 ToolDispatchAuthorization，即使 outcome=null 也不能丢弃。unknown 位置只能携带 indeterminate 或 null，不能配已确认成功/取消等观察；位置和证据均为只读。此收紧影响内部生产者，不改变 recorded、公共 DTO 或 wire 状态，也不能由普通字段代替真实账本/授权核对。

无法形成完整输出时，unconfirmed 可携带只读的 partialObservation。它保存原边界报告的状态、已通过容量和形状校验的 effects，以及输出诊断。结果自己的 error 仍用于说明本次未确认的原因，调用 owner 可以用原 invocationId 继续核对这些独立证据。

ToolOutput.value 保留通过严格 JSON/输出 Schema 的完整值，JSON null 是合法值；modelContent 是按明确策略生成的有界文本投影，两者都不能被公共 resultSummary 代替。artifactIds 和本地委派导航复用现有 DTO 身份，真实 artifact 访问、字节预算、委派父子关系、结果摘要/证据/未决事项仍由领域输出 Schema 和 Core 核对。ToolResourceEffect 只报告已观察变化，ToolEffects.coverage 的 complete 仅指本适配器明确声明的可见范围，空数组不证明没有副作用，ACP/远端不可见活动不得被伪称已覆盖。

maxArgumentsBytes 在参数变换后重新检查；maxResultBytes 计量完整 ToolOutput 的紧凑 JSON UTF-8 字节，含结构化值、模型投影、artifact/委派与变化元数据；maxModelContentBytes 单独限制完整投影数组，另有 artifact 与资源变化数量限制。注册 Schema/元数据、进展队列和原生请求另受 Core/领域可信配置的有界限制。大结果只能按明确领域策略使用受权 artifact 或裁剪模型投影并标明，不得静默裁剪真实参数、伪称完整值或丢弃变化后继续声称完整覆盖；实际 artifact 字节计入共享预算。

输出 Schema、容量或渲染失败如果发生于实际派发后，不证明工具没执行；不能因此重复执行。已经确认的操作成功不能被取消竞争、模型投影失败、展示 effects 或观察者异常覆盖成 failed/cancelled。无法形成合法有界结果记录时保留 unconfirmed 及可核对证据，不能伪造已提交成功；操作本身不能确认时再使用 indeterminate。派发后的领域事务与观察隔离需由运行时实现，不能靠类型断言证明。

### 事件、单次退出与只读核对

execute 同步返回 ToolRun 表示取得本次监督句柄。已接纳调用的 snapshot 事件只投递已提交活跃快照，approval-required 只投递本调用已提交且真实绑定的待决审批。持久事件、Thread seq 和订阅通知仍由 Core Dispatcher 管理。已接纳调用沿正常、已识别失败或取消路径交付恰好一条末尾 settled 并结束事件流。缺失、重复或外来事件属于协议异常，操作结果由匹配的 settled 交付。

本 invocation 的 signal 与 context.signal 任一取消都停止新派发，不反向取消整个 Turn。deadlineAt 使用安全整数 Unix 毫秒，只能按注册 timeoutMs、上下文/父期限与有效预算收紧，审批/排队等待计入本次期限；到期后能否证明没有派发或确认操作结果，需要由执行点判断，不能统一当作 cancelled。返回句柄前抛错须收回本次资源且不影响已经存在的调用；返回后即使读流失败、取消或消费者提前 return，也须停止本次本地工作并结算 finished。

Core 须并行消费有界事件流并等待 finished，避免背压死锁；finished fulfill 仅证明本次不再派发、其拥有的本地活动/租约收尾，缓冲事件可能尚未读完。清理不明则 reject 并由 owner 限时监督，不能宣称远端停止、副作用回滚、结果已落库或其他 invocation 已退出。归还本次取得的租约不能无条件关闭借用资源、整个 Executor 或其他调用，活跃 Turn/并发槽与持久终态释放仍由 Core 协调。

派发后工具仍未返回时，期限到达即可用一次 settled 交付操作未知，finished 继续监督原适配器及本地收尾。原调用的晚到证据可在原账本版本上核对，已提交变化由 read 返回。待核对证据的移交无法确认时，finished 的拒绝携带原证据，调用 owner 须保留这份交付。

同 invocationId 只有一次接纳和派发机会。返回 ToolRun 后才确认重复时，事件流交付接纳错误，finished 继续确认本地收尾。调用者使用独立 caller 和 signal 的 read 查询授权范围内当前已提交且符合对应阶段的快照。null 仅表示当前授权范围内未找到记录。当前 Host 认证可读取获准的旧 hostEpoch 记录。远端查询、记录修复、执行资格或恢复均由对应 owner 在独立路径核对。

本包仅完成类型契约和消费者，没有 ToolExecutor/ToolRegistry、Policy/Approval、预算/租约、私有账本、事务、观察者或 Chromium/MCP 工具实现；真实幂等、一次消费、撤权、意图提交先于派发、结果核对与取消/收尾由对应运行时验证。观察隔离的双装配证据见 [本地运行时](../observability/README.md)。Policy 与 Observability 的调用契约见后文。

## ports/policy.ts

| 导出 | 用途 |
| --- | --- |
| `ToolPolicyApprovalRequirement` | 复用待决审批的脱敏说明和最晚有效时间，不创建审批或决定 |
| `ToolPolicyDenial` | 复用 ItemError 的字段，并封闭策略拒绝原因 |
| `ToolPolicyEvaluation` | 区分 preparation/dispatch 阶段并关联实际调用、intent、scope、当前版本与检查时间 |
| `ToolPolicyEvaluationRequest` | 按三类真实来源配对实时执行上下文、完整规范 intent 与调用级 signal |
| `ToolPolicyDecision` | 准备阶段的 allow、deny、approval-required 三分支 |
| `ToolPolicyDispatchRequest` | 原允许/需审批评估加上 Core 已提交的完整派发授权 |
| `ToolPolicyDispatchDecision` | 最后复核只允许 allow 或 deny，不能再次等待审批 |
| `PolicyService` | 强制的 evaluate/revalidateDispatch 函数属性，不暴露规则引擎或执行函数 |

### 当前策略与权限上限

evaluate 消费规范化和全部变换之后的完整 ToolInvocationIntent。请求复用 ToolExecutionRequest 的来源/上下文配对：模型保留实际 Turn 和普通 step，确定性任务保留真实子身份及祖先，独立 MCP 使用自己的上下文和审计来源，不能借入活动用户 Turn。完整 intent 继续记录固定工具、参数/摘要、实际效果/目标、期限及容量，不能仅凭工具名、摘要、展示说明或模型/MCP hints 判定授权。

Policy 从权威服务读取当前有效规则及 scope/owner/注册/资源关联，核对请求上下文和 intent 的 hostEpoch、Profile/subject、来源、祖先权限和目标等。上下文中的授权 scope 是最大范围关联，接纳时 policyRevision 仅作历史记录，不能把旧版本当作当前策略，也不能借策略更新扩大原最大权限。当前只读规则对真实动作的硬禁止不能转成审批；readOnly=false 同样不能代替能力和资源检查。实际 action 分类必须由受信任的本地规则确认，未知 action、目标不明或分类不足均阻断；子委派权限始终与祖先及当前策略取交集。

ToolPolicyEvaluation 记录服务分配的 evaluationId、明确 phase、实际 invocationId/intentRevision、scopeId、实际 policyRevision 和 evaluatedAt。调用与不可变 intent 版本绑定整份稳定内容，不能只比较参数摘要而漏掉来源、注册、资源、期限或上限；普通字段和 readonly 都不证明引用真实、内容未被别名修改或已入库。成功/需审批必须报告明确当前版本；无法确定版本时只能拒绝并以 null 如实表达，不能伪造当前版本。准备回执的 phase=preparation，派发回执为 dispatch，两者即使都为 allow 也不能互相充当。

ToolPolicyDenial 使用封闭原因区分上下文/intent 无效、scope/工具不可用、只读、能力/资源拒绝、策略变化、审批无效、取消、到期和策略不可用。message 必须脱敏、有界；字符串、安全整数、严格 JSON、真实外键、资源归属和当前状态仍由实现校验。evaluate 或 revalidateDispatch 抛错/取消、策略插件或后端不可用、非法返回均停止该次新派发，不能以缺少结果为默认允许，也不能吞错后绕过强制服务。

### 审批要求、消费与最后复核

准备 allow 只表示当前策略不要求人工审批；approval=null 不是会话批准或 bearer token。approval-required 只返回从 PendingApproval 派生的 reason、argumentsSummary、resourceScopeSummary 和 expiresAt 模板。Core/Approval 按实际来源建立真实审批和事件，绑定 Profile/Thread/Turn/invocation、固定工具、整份 intent、参数摘要、目标及本次实际策略版本；展示摘要不能成为机器授权规则。expiresAt 是最晚有效时间，须晚于真实 requestedAt，且不晚于 invocation/父期限和当前策略期限；排队、等待人工审批都计入墙钟预算。

当前公共 PendingApproval 要求真实 Thread/Turn，独立 MCP 如果需要人工批准而没有可用的独立审批通道，Executor 必须在派发前明确拒绝，不能借用交互 Turn、伪造审批身份或因通道缺失默认允许。用户 approve_once 的已记录凭据、一次性消费、完整授权提交和实际派发是不同事实；Policy 不创建/消费审批，Core/Approval/Storage 在短事务中核对有效性、唯一消费和授权绑定，并确认提交，不在事务内等待用户或工具。

revalidateDispatch 要求原 allow/approval-required 评估以及 Core 已提交的 ToolDispatchAuthorization，deny 不能进入此阶段；原审批响应或消费记录本身也不能代替完整授权。类型进一步配对：原 allow 对应 approval=null，原 approval-required 对应非空消费记录。服务紧邻实际派发重新读取当前策略和权威授权/消费记录，核对原评估、当前 intent、注册 owner、host/scope/资源、期限和必要审批。初次 allow 要与不需审批的授权一致，需审批分支必须关联本次有效的一次消费；仅传入一个外观正确的对象不能证明已经消费或落盘。复核只验证原消费，不再次消费，也不在这里补发审批。

首期采用整份策略版本变化即阻断的规则：即使新规则看起来更宽，也不能沿用旧评估/审批/授权。Core 必须在尚未派发的前提下重新评估并建立新的授权；必要时重新审批，旧消费不能搬到新版本。参数、目标或其他 intent 内容变化同样先生成新 intentRevision 并重走准备，不能原地改写。撤权、过期、已派发或派发状态不明都阻断新派发；核对已有结果不会重新调用策略去补发工具。

最后复核的 allow 只允许继续到执行边界，不是 Chromium grant，也不承诺从策略读取到工具操作之间的跨服务原子性。Core 仍负责当前 Turn/调用状态、共享预算、并发槽、取消和短事务比较更新；资源所有者/Chromium 在操作点执行最终授权及 epoch/租约检查。context.signal、调用 signal 或有效 deadline 任一失效都停止后续新派发，取消/撤权竞争中若操作已经越过边界，仍按 ToolExecutor 的已知/未知结果结算，不能把拒绝回执解释为副作用已回滚。

本次只声明上述强制调用契约及消费者，没有 PolicyService 具体实现、规则配置/预设/热更新 API、scope 创建器、ApprovalService、调用账本或数据库事务。评估回执与授权关联的实际保存需随 Core/Persistence 私有仓储一起落实；没有新增存储、传输、Cordis、Chromium、Node 或 Provider 依赖，Client 继续只消费 protocol。真实撤权、权限交集、一次消费、提交先于派发、取消竞态及最终边界授权仍待运行时验证。

## ports/observability.ts

| 导出 | 用途 |
| --- | --- |
| `ObservationOperation` | 固定的 21 类观察操作，拒绝用执行 ID、工具/模型名或路径造动态名称 |
| `TraceReference` | traceId/spanId 与采样标记，只作关联，不承担认证或授权 |
| `TraceContext` | Host、Profile、Thread、Turn、模型 attempt 和真实工具来源的显式关联联合 |
| `ObservationOutcome` | ok/error/cancelled/indeterminate 操作观察，不代替领域状态迁移 |
| `ObservationDelivery` | 本地 queued 或带有限原因的 dropped，不是持久提交或远端送达凭据 |
| `TraceSpanEnd` | 成功/错误/取消/未知分别收尾，保留安全错误或 null |
| `TraceSpan` | 单 span 的只读关联和同步 end，不持有业务资源或取消权 |
| `TraceSpanStart` | 固定操作、显式父关联和有界 links，不接受任意属性或 headers |
| `Tracer` | 同步创建单 span 或返回 null，并记录采样/容量/关闭等缺口 |
| `MetricSample` | 九种固定指标名称及对应种类/单位/低基数标签的封闭联合 |
| `MetricRecorder` | 同步有界投递指标，不维护预算或计费账本 |
| `DiagnosticEventReference` | 复用已提交事件最少元数据，不复制 payload |
| `DiagnosticRecord` | 严重性、固定操作、最少关联、脱敏说明/错误及可选事实引用 |
| `DiagnosticSink` | 进队列前校验、白名单、脱敏、物化与限额，尽力投递 |
| `Observability` | 只向 Core 注入 tracer、metrics、diagnostics 三个观察端口 |
| `ObservabilityStats` | 当前 owner 的累计丢弃/采样下界和覆盖未知标记 |
| `ObservabilityDrainOptions` | Host 独立收尾 signal 和包含全部等待的明确期限 |
| `ObservabilityDrainResult` | 本次边界 drained 或 incomplete，以及剩余记录与累计缺口 |
| `ObservabilityController` | Host 专有的观察面分发、独立统计、flush/shutdown 控制器 |

### 关联、span 与只读边界

TraceContext 通过 scope 区分六种实际关联。Host 尚无认证主体时不伪造 Profile；Thread 操作不伪造 Turn；Turn/模型复用只读主体、实际执行和 lineage，模型另复用 ModelCallIdentity 的请求/attempt/普通 step 或辅助压缩用途。工具通过独立 invocationId 和 ToolInvocationOrigin 保留模型、确定性任务或外部 MCP 的真实来源；外部 MCP 不需要借入用户 Turn。所有分支只有最少关联和可选 span，不包含授权、预算、signal、资源句柄、原始参数或凭据。

Tracer.start 明确读取 context.span 作为父引用，span=null 时创建新 trace，不从全局活动上下文隐式选一个无关父 span。TraceReference 使用非全零的 32/16 位小写十六进制 traceId/spanId；生成与格式校验、外部输入的信任判定和传播由边界适配器负责。外部关联只能作为受控 parent/link，不能选择主体、开放任意属性或授予权限；baggage、tracestate、headers、SDK Context 与 exporter 配置不进入本端口。本地父子可用 lineage 和有界 links 关联，ACP/远端只记录平台可见阶段。Job/Workflow/Node 等尚无本包真实来源契约，后续随对应领域明确扩展，不用任意字典提前填充。

start 同步返回本地 TraceSpan 或 null，关闭/采样/容量/适配器不可用时仍须保留缺口统计。句柄保留原业务关联，只替换当前 span；owner 在有限工作结束或 finally 中调用 end。首次 end 释放自身观察状态，重复 end 按 closed 丢弃，不能重复记录操作结果。耗时由本地单调时钟计算，源时间只作定位，不能相减多个服务的墙钟来推导精确耗时。ok 没有错误，error 必须有安全摘要，取消/未知保留原观察；任何 span 结局都不证明远端停止、事务提交或副作用回滚。

### 固定指标与安全诊断

MetricSample 固定九种指标：operation.duration、model.first-output.duration、approval.wait.duration、turn.cancel.duration、model.tokens、turn.active、turn.admission.rejected、events.backpressure、observability.dropped。名称与 histogram/counter/gauge、ms/tokens/turns/requests/events/records 单位配对，每个名称均可通过 Extract 单独提取完整分支；四种 span outcome 也分别保持独立成员。标签只取固定 operation/outcome、输入输出、既有 Driver 枚举或有限原因/通道，拒绝 Profile/subject/Thread/Turn/请求/工具/模型 ID、URL 和错误文本等高基数维度。Host 也不能从 trace 关联隐式追加这些标签，仍需限制最终指标序列数量。

所有指标值是有限非负数，计数/数量为安全整数，耗时允许有限小数。turn.active 是按 Driver 聚合的绝对数量，不是 +1/-1 指令。model.tokens 只投影已结算 attempt 的已知输入/输出总数，每份结算至多计一次，不累计反复出现的累计快照，不把缓存/推理子集重复相加，未知不补 0。指标可丢失、重复观察或因进程退出不完整，不能反向用于预算、计费、幂等和业务统计；这些仍从持久 usage 事实读取。

DiagnosticRecord 只有明确字段；event 为 null 或当前已提交事件的 schemaVersion/eventId/Profile/Thread/seq 元数据引用，真实归属与关联仍需核对，不复制完整 envelope/payload。message 使用调用点静态说明或已经过明确策略处理的有限文本，error 只复用安全 ItemError 摘要。普通日志不能默认记录 prompt、reasoning、DOM、截图、完整参数/结果、headers、URL、路径、AbortSignal.reason 或原始堆栈；确需内容诊断时另走授权与保留策略管理的 artifact，不通过这里增加原文开关。

所有进入 trace/log 队列的对象都须在入队前执行严格字段白名单、JSON/数值/ID 校验、脱敏、稳定物化和真实 UTF-8 字节/数量限制。readonly 不等于复制/冻结，TypeScript 结构兼容与字符串类型也不能证明无额外字段或秘密；不能把已通过编译当作运行时白名单，不能先保存原文后异步脱敏，也不能只靠敏感键名匹配声称任意文本安全。links、活动 span、队列记录数/字节数与轮转/保留期限均由可信 Host 配置限制。

### 投递、缺口与 Host 收尾

Tracer.start、span.end、metrics.record 和 diagnostics.emit 都是同步有界热路径，不等待磁盘、网络或 exporter；返回明确对象/null，避免 void 签名意外容纳隐藏的异步等待。queued 只表示本地队列接纳，后端之后仍可能丢弃；dropped 区分 disabled、sampled-out、capacity、invalid、closed 和 sink-unavailable。适配器和隔离层必须兜底意外观察异常，既不能让已成功工具改报失败，也不能自动重试模型/工具或延迟必要事实提交。有限同步工作须由可信实现保证，单靠 try/catch 不能消除阻塞实现。

ObservabilityStats 通过独立本地计数读取，不能再依赖故障 sink 或可能已丢失的指标。一个逻辑记录指一次 span 创建/收尾观察、一个指标样本或一次诊断投递，非 exporter 拆分后的包数；同一记录的同次丢弃只计一次，采样排除单列，后端后续拒收也要反映。droppedRecords/sampledOutRecords 是自 owner 启动以来的非负安全整数下界，溢出、后端覆盖不明或尾部无法核实时设 lossUnknown=true，不编造精确总数。采样或已知丢弃应标记诊断不完整，即使零计数也不证明远端收到全部记录，更不证明权威执行日志完整。丢弃统计或兜底警告不能递归写回同一个失败后端，observability.dropped 指标也只是独立统计的可选投影。

Core 只取得 Observability，不能 shutdown 整个观察后端；TraceSpan 也不能取消业务或释放租约。boot/Host 持有 ObservabilityController，flush 捕获调用时已接纳记录的有限边界，后续持续生产不能让它无限等待；owner 串行协调 flush/shutdown，避免 SDK 并发收尾丢尾。Host 先完成必要事实提交，调用 shutdown 时先停止新观察接纳，再排空当前边界并收回自身状态；尚未 end 的 span 只记观察缺口，不代替 Core 结算/取消业务。

收尾使用独立 Host signal 与明确 deadlineAt，期限包含进入队列、等待前一个收尾任务和整个 SDK forceFlush/shutdown，不能只给一次 exporter HTTP 请求设 timeout。drained 只表示本次边界没有尚待本地处理的记录，累计 stats 不清零，也不保证历史无丢弃或远端耐久接收；incomplete 明确原因，未完成数量不可确定时用 null。到期/取消后及时返回并继续观察后台 Promise，不能产生未处理 reject；incomplete 不证明后台已静止，最终进程资源处置由 Host 监督。重复关闭不重开后端或重复导出，后续拒收仍须反映缺口。

本次只声明类型、编译消费者及 Host/Core 边界，没有实现 noop、隔离包装、采样器、队列、logger、OTel SDK、Collector/exporter、文件轮转、诊断读取/导出或 stdio 重定向。Exporter 由 Host 按明确配置注入，默认不因引用本包开启外发；无 Collector 时 Core 仍应正常执行。新 Host 的 stdout 仅供协议，应用/依赖日志进入 stderr 或文件；旧 logger 的 stdout 行为不能用来声称此项已经成立。本地 sink 已验证脱敏、字节与条数容量、失败隔离、缺口统计及限时收尾。双装配均覆盖关键 EventStore 失败传播。开启 span 的配对、外部 Collector 及二进制 stdio 另行验收。[运行时证据](../observability/README.md)

## ports/job-execution.ts

`AgentJobExecution` 由当前 Core owner 持有，为 Jobs 提供原认领的 Turn 接纳和精确中断。其 `reconcileAdmissions()` 请求 Core 核对当前 Host 持有的编排接纳或结算尝试。Core 保持原异步核对句柄，关闭等待收齐结果。端口只需触发核对，真正的事务检查及 Turn 终态由 Core 处理。 [端口](src/ports/job-execution.ts) · [Core](../core/README.md#编排-turn-的接纳收尾)

## ports/goal.ts

`GoalReader` 按授权范围读原请求、目标快照和指定版本。`GoalWriter.insert` 绑定同事务入队的原 Agent Job。Goal 的状态写入由 SQLite 的原 Job 事务触发，端口不接收调用方传入的终态或判定。 [端口](src/ports/goal.ts)

## ports/plan.ts

`PlanReader` 按授权范围读取草稿及确认关联。`PlanWriter` 负责基于预期 revision 的编辑、确认和草稿取消。确认只能绑定同事务新接纳的原 Workflow，节点内容复用现有协议 Schema。 [端口](src/ports/plan.ts)

`QuestionReader` 按授权范围查询原 Turn 的待答问题或指定原问题。`QuestionWriter` 绑定原工具派发与执行实例，使用预期 revision 提交答复，并为原 Turn 终态事务关闭待答项。 [端口](src/ports/interaction.ts)

## 源码参考

以下参考来自本地实际源码。Codex 当前 HEAD 为 `67f0994b53`，DeepSeek Harness 当前 HEAD 为 `47f943859b`；引用本地工作树用于职责核对，不保证其与任一上游版本兼容。

| 源码 | 采纳内容与差异 |
| --- | --- |
| [Codex TurnContext](../../../../../../codex/codex-rs/core/src/session/turn_context.rs) | 每轮捕获执行环境、父线程和权限关联；本包只保留必要类型，不引入 Config、AuthManager、模型 Provider 或 OS 实现 |
| [Codex ThreadConfigSnapshot](../../../../../../codex/codex-rs/core/src/codex_thread.rs)、[ResolvedStepSettings](../../../../../../codex/codex-rs/core/src/session/step_settings.rs) | 区分配置输入与已解析选择，捕获后的设置不被后续更新改写；本包首期固定每轮选择，不复制上游 live settings patch、环境对象或完整 Config |
| [Codex Prompt / ResponseStream](../../../../../../codex/codex-rs/core/src/client_common.rs)、[ModelClientSession.stream](../../../../../../codex/codex-rs/core/src/client.rs) | 采纳单次模型请求与 Loop 分离、显式传入本次设置及消费停止通知生产者的职责；本包使用规范消息、单次准备句柄及本地 finished 屏障，不复制上游 Provider wire、传输回退或 Rust Stream 实现 |
| [Codex ContextManager](../../../../../../codex/codex-rs/core/src/context_manager/history.rs)、[历史归一化](../../../../../../codex/codex-rs/core/src/context_manager/normalize.rs)、[压缩元数据](../../../../../../codex/codex-rs/core/src/compact.rs) | 采纳历史观察快照/独立历史版本、token 计量边界和压缩元数据与替换内容分离；本包固定事件水位加内部 revision，工具缺失则阻止组装，不复制上游补造 aborted 输出、Rust 会话状态或直接运行压缩模型的流程 |
| [Codex ToolOrchestrator](../../../../../../codex/codex-rs/core/src/tools/orchestrator.rs)、[审批/执行 traits](../../../../../../codex/codex-rs/core/src/tools/sandboxing.rs) | 采纳授权决定、实际运行及本次清理分工；本包使用独立 invocationId、稳定 intent、一次消费及最终边界检查，不复制 Session 依赖、会话批准缓存、沙箱升级或自动重试路径 |
| [Codex ExecPolicyManager](../../../../../../codex/codex-rs/core/src/exec_policy.rs) | 实际阅读命令规则评估到 Forbidden/NeedsApproval/NeedsHumanApproval/Skip 的转换，采纳硬拒绝、人工批准与免审批的职责分离；本包针对完整工具 intent 返回三分支并单列派发复核，不复制命令前缀规则、策略修改建议、sandbox bypass 或上游 fallback |
| [Codex trace_context](../../../../../../codex/codex-rs/otel/src/trace_context.rs)、[MetricsClient](../../../../../../codex/codex-rs/otel/src/metrics/client.rs)、[OtelProvider](../../../../../../codex/codex-rs/otel/src/provider.rs) | 采纳显式父关联/无效输入不回退无关 span、指标种类/单位与数值校验、整段 shutdown 限时的职责；本包使用纯数据关联、固定名称/标签和独立 Host owner，不复制 OTel/Rust 对象、全局环境、任意标签或后台线程实现 |
| [Codex InternalSessionParent](../../../../../../codex/codex-rs/core/src/thread_manager.rs) | 父身份、认证和共享预算由创建者捕获；本包用真实父调用关联及共享账户表达，具体核对由运行时完成 |
| [Codex SessionTask / abort_turn_if_active](../../../../../../codex/codex-rs/core/src/tasks/mod.rs)、[任务生命周期](../../../../../../codex/codex-rs/core/src/tasks/lifecycle.rs) | 借鉴任务 Future 完成、取消令牌、目标匹配和清理与会话生命周期的分工；本包用按 kind 配对的函数属性、明确结果流及每轮 finished 屏障，不导入 Rust Session，也不允许 Driver 直接发布持久事实 |
| [Codex ThreadManager](../../../../../../codex/codex-rs/core/src/thread_manager.rs)、[start_turn_if_idle](../../../../../../codex/codex-rs/core/src/codex_thread.rs)、[ThreadListenerCommand](../../../../../../codex/codex-rs/app-server/src/thread_state.rs)、[thread_lifecycle](../../../../../../codex/codex-rs/app-server/src/request_processors/thread_lifecycle.rs) | 核对线程查找、Core 内接纳互斥、listener 安装与恢复响应串行处理的职责；本包用 protocol 派生业务结果和独立原子事件句柄，将连接订阅身份与响应发送留给 App Server，不复制 Tokio 队列、历史构造器或运行实例卸载机制 |
| [Codex ThreadStore](../../../../../../codex/codex-rs/thread-store/src/store.rs)、[SQLite 写入边界](../../../../../../codex/codex-rs/state/src/sqlite/busy_retry.rs)、[GoalStore 原子快照](../../../../../../codex/codex-rs/state/src/runtime/goals.rs) | 采纳存储中立边界、同连接事务和提交后返回，以及只在写入资格阶段处理竞争、不重跑已经开始的事务；本包不复制 as_any 逃生口、允许后台持久化的 PersistContext、SQLx 或上游独立表布局，而是统一事件/投影/接纳事务 |
| [DeepSeek CreateAgentOptions / AgentHandle / AgentFactory](../../../../../../deepseek-harness/packages/core/agent/src/index.ts) | 区分创建阶段 signal 与运行生命周期，准备完成后解除信号关联，保留显式 owner 与释放责任；本包的读取/订阅准备使用 RuntimeReadOptions，不接收 Cordis Context 或通用容器，也不向门面消费者授予释放整个运行的句柄 |
| [DeepSeek Agent](../../../../../../deepseek-harness/packages/core/agent/src/runtime-types.ts) | 核对 cancel 确认与 whenIdle 静止等待的区别；上游 whenIdle 面向整个 Agent，本包将 finished 绑定每次 execute，避免等待其他轮次。仍区分 Thread、Turn、AgentInstance，不采用单一 Agent/Session 身份或 inbox/steer 行为 |
| [DeepSeek ModelSelection / ModelSelectionRef](../../../../../../deepseek-harness/packages/core/agent/src/model-selection.ts)、[LlmCallConfig](../../../../../../deepseek-harness/packages/llm/llm/src/call-config.ts)、[PreparedLlmCall](../../../../../../deepseek-harness/packages/llm/llm/src/index.ts) | 采纳成组捕获选择、准备时固定配置、固定适配器注册及单次消费入口；本包由可信入口先解析平台默认值，另外声明 attempt/稳定完整请求、显式输出预算与取消/退出责任，不复制 Cordis waterfall、可变 Ref、deepFreeze、SDK 参数或自动重试策略 |
| [DeepSeek SessionQueryEngine](../../../../../../deepseek-harness/packages/session-query/session-query/src/index.ts)、[Session/SessionStore](../../../../../../deepseek-harness/packages/core/session/src/index.ts)、[SessionPersistence](../../../../../../deepseek-harness/packages/session/session-persistence/src/index.ts) | 采纳不使会话变活跃的查询、单次观察快照与观察者失败隔离的分工；上游 session/event 发生于内存 log.push 后，持久化另有 append/flush。本包要求数据库关键事实提交后才投递，使用公共 Item 投影与固定水位，不复制原始全日志读取、Cordis 事件或插件写盘链路 |
| [DeepSeek PersistenceCoordinator](../../../../../../deepseek-harness/packages/session/session-persistence/src/coordinator.ts)、[SQLite appendBatch](../../../../../../deepseek-harness/packages/session/session-persistence-sqlite/src/index.ts) | 采纳一次稳定 JSON 物化、序号检查、整批原子持久化和提交后推进水位；本包由存储分配元数据，禁止未知事实写入，使用明确提交结果与同事务类型化仓储，不复制 Cordis、write-behind 或在普通 load 中持久修复尾部的行为 |
| [现有 ConversationRuns](../../../apps/server/src/api/services/conversation-runs.ts) | 订阅取消仅移除视图，显式 stop 才取消执行；本包声明相同生命周期要求，不依赖旧类、内存 chunk 或 UIMessage |
| [DeepSeek StreamChunk](../../../../../../deepseek-harness/packages/llm/llm/src/types.ts)、[Agent Loop](../../../../../../deepseek-harness/packages/core/agent-loop/src/agent.ts) | 采纳模型块/原始工具参数、显式 finish 与整轮结果分离；本包分别使用 ModelEvent 和 DriverEvent 的封闭联合，不复制可扩展映射、inbox/steer 或任意 replayState。上游输入与缓存计数分开相加，本包输入总数包含缓存、输出总数包含推理，适配器须转换口径，未知为 null |
| [DeepSeek SystemPrompt / PromptAssembly](../../../../../../deepseek-harness/packages/core/system-prompt/src/index.ts)、[RuntimeContextProjection](../../../../../../deepseek-harness/packages/core/agent-loop/src/runtime-context.ts) | 采纳有序指令/动态数据/工具分工、动态数据作为有来源快照，以及最终模型请求冻结前完成组装；本包输入均为已物化数据，来源联合封闭，不复制 Cordis provider 回调、waterfall、模板插值或 live session 提交 |
| [DeepSeek CompactionEngine](../../../../../../deepseek-harness/packages/compaction/compaction/src/index.ts)、[工具配对边界](../../../../../../deepseek-harness/packages/compaction/compaction/src/tool-pairing.ts) | 采纳压缩候选两侧配对平衡、历史变换版本和不可压缩单元的明确失败；本包按完整 unitId 顺序选择并另核对真实调用身份，压缩需求交还 Core，不复制仅按数量折叠的检查、直接修改 Session 或内置模型调用 |
| [DeepSeek ToolRuntime / prepareExecution / dispatchToolBody](../../../../../../deepseek-harness/packages/core/tools/src/index.ts) | 采纳参数稳定物化、派发前 guard/取消及融合信号后等待本次活动收尾的职责；本包强制显式 Policy/Approval 与持久提交，保留 indeterminate 和提交未确认，不复制 Cordis waterfall、可选审批通道、代码模式/通用调度，或把调用后取消一律覆盖为 ABORTED 的结果规则 |
| [DeepSeek ApprovalService.request / decide](../../../../../../deepseek-harness/packages/interaction/user-approval/src/index.ts) | 采纳当前策略在服务内强制检查、一次决定、不可用通道拒绝和审批审计与实际执行分离；本包的 Policy 不问用户或消费审批，Core/Approval 另行落实同事务记录，不复制可选 Context 查找、Session fold、waterfall 或内存 append 作为持久提交的组织方式 |
| [DeepSeek SessionTelemetryCoordinator](../../../../../../deepseek-harness/packages/session/session-telemetry/src/coordinator.ts)、[OTel 后端](../../../../../../deepseek-harness/packages/session/session-telemetry-otel/src/index.ts) | 实际阅读投递前处理、逐条异常隔离、同步 emit、handoff 非送达确认及整个 SDK 关闭期限，采纳尽力观察/单独收尾和避免并发 flush 丢尾；本包不复制事件正文、Cordis waterfall/WeakMap 游标、SDK 参数透传或后台上传模式，另行声明固定白名单和独立缺口统计 |
| [现有 Pino logger](../../../apps/server/src/lib/logger.ts)、[DiagnosticsSnapshot](../../../packages/diagnostics/src/contract.ts) | 核对结构化日志后端和有限系统诊断白名单可复用的职责；本包不导入 Pino/Node、旧类或系统 diagnostics v1，不沿用旧生产 stdout 输出，也不把会话正文塞入系统诊断契约 |
| [现有 ResolvedAgentConfig](../../../apps/server/src/agent/types.ts) | 核对旧模型选择所需职责；本包不导入旧类型，其 apiKey、headers、SDK/平台设置等不会进入非秘密版本引用 |

Codex 的 [core-api](../../../../../../codex/codex-rs/core-api/src/lib.rs) 依赖并重新导出 core；本包采用 `core → core-api → protocol` 的方向，因此不复制它的公共门面组织。

## 验证

在 browseros-agent 根目录执行：

```powershell
bun run --filter @browseros/harness-core-api typecheck
node node_modules/@biomejs/biome/bin/biome check packages/harness/core-api
git -c core.whitespace=cr-at-eol diff --check
bun install --offline --ignore-scripts --frozen-lockfile --filter @browseros/harness-core-api
```

契约的 `.types.ts` 消费者只参与编译。模型数据校验由 Core FakeModel 和真实 SQLite 组合用例覆盖。TypeScript 配置覆盖源码和消费者样例，开启 strict 与 exactOptionalPropertyTypes，使用标准 ES/DOM 类型，不自动引入 Node/Bun 全局类型。

包级 TypeScript 检查通过，覆盖执行上下文的 27 处、配置的 28 处、Driver 的 48 处、门面的 48 处、持久化的 54 处、模型的 56 处、上下文的 57 处、工具执行的 77 处、策略的 55 处及观察的 58 处 `@ts-expect-error` 拒绝样例，共 508 处。2026-11-06 修复新增 17 处，覆盖未确认结果在成功/失败/取消/未知/空观察时丢失证据、两层 dispatch 矛盾、位置缺失和只读等用法，并补充 Driver/事务每种完整成员可单独提取及字段关系断言。合法准备失败、已知成功但提交未知、已派发/未知窗口下的空观察仍可表达，消费者按顶层位置直接收窄且无类型断言。全模块 Biome 通过（22 个文件）。这些静态回归不证明真实事务、授权、退出或恢复已经运行。

临时 Bun 消费者验证十个公开子入口均可解析且没有运行时导出，浏览器构建结果分别为 0 字节；根 barrel 和未声明的子入口仍不能导入，十个源码文件没有剩余空占位。README 的 126 个公共类型说明和 71 处本地链接、组合审查报告的 12 处本地链接核对通过，10 个本地源码模块的类型依赖无环，外部类型依赖仅指向 protocol；本轮八个目标文件的空白与末尾换行检查通过。

首期建包的离线 frozen-lockfile 验证已通过；本轮没有改动包配置、依赖或锁文件，也没有重新安装依赖。操作前记录的 74 个非目标文件哈希保持不变，包括用户已有修改的实施方案、根 package.json/bun.lock、core-api 包配置/tsconfig、未修改的七份契约和七份消费者，以及 55 个 protocol 文件。只修改 Driver/persistence/tool-executor 三份契约及其消费者、本文和审查报告，没有新增文件；Git 差异空白检查通过。

以上是静态类型、包接线和类型擦除检查，不能证明真实认证、授权、预算、取消、资源释放、委派监督或事务行为；尚未验证 WebSocket、SQLite、Chromium 和工具执行链路。

## 组合审查（2026-11-06）

完整证据、影响与修复复核见[组合审查报告](AUDIT_2026-11-06.md)。三处问题均已修复：ToolExecutionResult.unconfirmed 按显式 dispatch 强制保留派发证据并配对观察；DriverResult 四终态及 PersistenceWriteResult 四种结果均可按单一状态提取。原始复现保留为审查历史，当前持久消费者已覆盖对应回归。

另外明确四组接线事项：同事务私有仓储、可信授权/配置/资源解析 owner、调用结算/本地退出监督、Core/boot 构造与关闭。这些仍属于后续实现，不将其报成已经发生的运行时漏洞；真实认证、事务、撤权、预算和资源行为依然未验收。本次只修契约及回归/文档，没有启动下一模块。

原审查临时编译探针确认了正常配对及三处问题；本次用持久编译回归要求缺证据结果被拒绝、逐状态提取有完整成员，并重新核对跨端口配对。拒绝样例从 491 增至 508，均只编译不执行；运行时行为仍需后续模块验证。

## 后续计划

三处契约问题已经修复，接下来建立 Core 纯状态规则与投影、SQLite/控制器/FakeDriver 闭环，并尽早用薄 boot 测试组合验证启停。随后补同事务工具/审批记录与 Executor，再接模型/Context/内部历史和 NativeLoop，最后暴露 App Server/真实传输；恢复、取消和失败注入随各阶段推进。首个业务文件建议为 core/src/state/turn-state.ts；除契约修复外，这些施工步骤尚未执行。

观察适配器、工具注册、领域实现、内部任务/子委派与 Job/Workflow 来源按对应 owner 的真实消费点扩展。本包没有剩余空占位，也不按目录完整度推导运行时已完成；后续接口变更继续补正文、消费者、窄导出和记录。

## 普通原生对话的模型与预设

[preset-data.ts](src/preset-data.ts) 的 `SELECTED_CHAT_CONFIGURATION` 标识显式选择。原 `TurnConfigurationSnapshot` 的 `preset`、`agent` 和 `driver.model` 保存实际组合。省略选择与显式选择默认项有不同的请求语义。

## 原生技能查看与原文件授权

技能 ID 规则由协议层统一导出，保留原 `SKILL_ID_PATTERN` 导入方式。签名查看不产生 `TurnSkillBinding`，模型加载仍核对持久原授权。

## 出站 MCP 目录和显式发现

MCP 的原 ID、公开名称、版本及工具容量约束共用协议常量。保留接纳端重导出及 `TurnMcpBinding` 原结构。

## Jobs 任务中心

[JobReader](src/ports/job-execution.ts) 的 listRoots/readRoot 用同一授权过滤。持久化接口增加按 Profile 与主体监听后台提交的可选回调。目标只用于 Host 复核，连接只收失效提示。

## 工作流执行与节点详情

[WorkflowReader](src/ports/workflow.ts) 暴露按授权过滤的原运行目录、点查及原检查点核对。后台变化可定位 Job 或 Workflow，仍在原事务提交后触发。

## 执行诊断、上下文与签名下载

[持久化端口](src/ports/persistence.ts)增加可选 `inspection`。原接纳身份、原 Host、后台根关系与上下文读取共用同一快照。模型尝试的可选来源统计只包含来源类别计数、组装水位、投影版本和计量。无证据的历史记录允许空值。

## 原执行驱动、配置和子委派

`PersistenceReadView.admissions.execution` 是可选的原配置投影。它只在精确的执行详情读取范围中可用，缺失能力时读者拒绝交付。

## 变更记录

- 2026-12-22 PR-16 第五十五片 原生接纳配置支持可选 Browser 只读用途。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-browser-page-outline)

- 2026-12-22 PR-16 第五十三片 持久化事务增加插件设置读写端口。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-host-plugins)

- 2026-12-21 PR-16 第五十二片 补原执行投影及接纳时的组装统计。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-diagnostics)

- 2026-12-21 PR-16 第五十一片 增加持久工作流目录与检查点验证端口。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-workflow)

- 2026-12-21 PR-16 第五十片 补充后台目录和内部提交监听端口。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-jobs)

- 2026-12-21 PR-16 第四十九片 增加原接纳最小投影，沿用原配置快照。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-agent-execution)

- 2026-12-21 PR-16 第四十八片 统一协议与持久化的 MCP 身份约束。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-mcp-inventory)

- 2026-12-21 PR-16 第四十七片 共用技能 ID 约束。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-skill-directory)

- 2026-12-21 PR-16 第四十六片 沿用原配置快照和版本字段。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-chat-presets)

- 2026-12-21 PR-16 第四十二片 增加可选的历史归属核验端口，供原生普通对话使用。 [阶段 B 验收](../../../GensideAI_Native_Harness_PR16_Stage_B_Acceptance.md)

- 2026-12-20 PR-16 第三十九片 从原生会话显式定位已离槽执行并核对网页摘要，已加载的助手正文只展示一次。定位、执行状态和原摘要独立授权。验证了 SQLite 连续任务、固定窗口、两页签名读取和重挂。
- 2026-12-20 PR-16 第三十三片增加按 Profile 监听的可选持久化端口。已通过[真实提交、错主体、合并及释放](../storage/tests/integration/native-thread-list-watch-sqlite.test.ts)验证。

- 2026-12-20 PR-16 第三十片保留管理 Agent 的既有导出，让查询、取消和根目录使用同一组常量。[分类测试](../protocol/tests/app/thread.test.ts)
- 2026-12-20 PR-16 第二十八片限定专用 ToolTask 的取消请求与管理前驱。[接纳约束](../core/tests/access/admission-resolver.test.ts) · [持久核对](../storage/tests/integration/native-expert-cancel-sqlite.test.ts)
- 2026-12-20 PR-16 第二十七片增加首次绑定关联读取线程及查询定位端口，复用[任务状态契约](../protocol/src/app/expert-task.ts)。[SQLite 实测](../storage/tests/integration/native-expert-task-sqlite.test.ts)
- 2026-12-20 PR-16 第二十六片为任务读取端口增加按原调用反查的必需方法。通过[SQLite 双装配测试](../storage/tests/integration/native-expert-turn-sqlite.test.ts)，覆盖即时消息与远端任务首次回执。

- 2026-12-20 PR-16 第二十四片增加换版端口和活动注册的版本链。通过[SQLite 版本迁移与历史核对](../storage/tests/expert-config-change-repository.test.ts)。

- 2026-12-19 PR-16 第二十三片增加独立的移除读写端口。通过[真实 SQLite 原子归档与作用域测试](../storage/tests/expert-registration-repository.test.ts)。

- 2026-12-19 PR-16 第二十二片增加专家注册独立读写端口。通过[SQLite 作用域与唯一键验证](../storage/tests/expert-registration-repository.test.ts)和[提交结果核对](../storage/tests/integration/expert-registration-commit-sqlite.test.ts)。

- 2026-12-19 PR-16 第二十一片增加可选的专家启停读写端口。通过包类型检查和[SQLite 授权、比较写入及重启测试](../storage/tests/expert-settings-repository.test.ts)。

- 2026-12-19 PR-16 第十七片让原 `TurnExpertBinding` 与 `agent/list` 共用身份和数量约束。旧字段、导入路径与 SQLite 格式不变。通过包类型检查、[协议用例](../protocol/tests/app/agent.test.ts)和[专家版本校验](../experts/tests/expert-catalog.test.ts)。

- 2026-12-18 PR-16 第十四片复用 SQLite 现有的派发核销版本，保留 `readTask` 旧调用方兼容性。该版本不进入应用协议。已验证[双装配读取和错版本拒绝](../storage/tests/fixtures/browser-turn-evidence.ts)。

- 2026-12-08 持久化事务决定支持可选的同步提交检查。返回回滚值会撤销暂存写入，SQLite 用例核对真实事务和回滚结果。 [持久化端口](src/ports/persistence.ts) · [事务测试](../storage/tests/unit-of-work.test.ts)

- 2026-12-08 增加可选的按 Turn 查询待决审批端口，SQLite 静态和 Cordis 联调使用同一实现。 [双装配联调](../storage/tests/integration/native-browser-turn-control-sqlite.test.ts)

- 2026-12-07 可信 Browser Turn 的私有接纳记录可保存原授予摘要，静态和 Cordis 使用同一 SQLite 核对。 [双装配联调](../storage/tests/integration/native-browser-turn-admission-sqlite.test.ts)
- 2026-12-08 受控读视图增加原 Turn 最终助手 Item 的可选点查，供签名 Browser 摘要读取。 [双装配联调](../storage/tests/integration/native-browser-turn-control-sqlite.test.ts)

- 2026-12-05 私有读视图可按原 Thread 和 Turn 读取固定工具任务的结果候选及核销事实，最多两条用于检出歧义。共享 `./text/utf8-prefix` 供进程输出和结果预览保留 UTF-8 边界。 [读取端口](src/ports/persistence.ts) · [复用函数](src/text/utf8-prefix.ts)

- 2026-12-03 增加 Plan 持久化视图及确认关联契约。 [Plan](../plan/README.md)

- 2026-12-03 增加 Goal 授权视图、同事务接纳与原版本读取。 [Goal](../goal/README.md)

- 2026-12-03 增加内部编排接纳核对入口。静态与 Cordis 通过 SQLite 同一 Host 的确认丢失回归。 [Jobs 联调](../storage/tests/integration/jobs-sqlite.test.ts)

- 2026-12-02 增加产品工具和启动恢复共用的委派结算点查端口。公开协议与事件版本沿用 1。

- 2026-12-02 增加可选的 `PresetReference` 和三个消费端共用的配置字段校验。协议、事件、投影和 SQLite 版本沿用原值。 [原接纳联调](../storage/tests/integration/preset-sqlite.test.ts)
- 2026-12-03 严格配置校验接受 ACP 的可选 Preset 版本，并沿用已有 ACP Agent 引用。 [ACP 联调](../storage/tests/integration/acp-driver-sqlite.test.ts)

- 2026-11-30 增加 Native Loop 的可选技能版本绑定与共享校验，ACP 和确定性工具任务继续使用各自配置。

- 2026-11-30 增加 `ModelListQuery` 供 Boot 和 App Server 共用查询契约，既有 Core 门面调用保持兼容。 [正式 Client 验收](../storage/tests/integration/model-catalog-sqlite.test.ts)

- 2026-11-29 增加本地委派的可选读写仓储契约，复用原 Turn 与委派类型。 [端口](src/ports/persistence.ts)

### 2026-11-03：建立执行上下文契约

- 填写 execution-context.ts，声明 11 个类型或接口，区分可信调用者、通用执行与 Turn 执行，关联授权、有效预算、资源作用域和真实父委派。
- 填写包配置与 TypeScript 配置，公开 execution-context 子入口，建立本 README 与持久类型消费者样例。
- 离线更新 bun.lock，仅新增本包的 workspace 与包名解析条目；根 package.json 和既有 protocol 内容保持不变。
- 兼容性：新增内部契约包；没有修改 protocol、wire DTO、方法、事件或版本。其他源码占位保持未实现。
- 验证：包级 TypeScript（含 27 处静态拒绝样例）、整个模块 Biome、公开入口及类型擦除/浏览器构建、占位子入口拒绝、离线 frozen-lockfile 和差异空白检查均通过。运行时行为仍待后续 Core/领域服务集成验证。

### 2026-11-03：补充只读配置快照契约

- 填写 configuration.ts，声明 5 个类型或接口，固定配置/Agent/Provider/ACP 版本，按 Driver 区分模型与外部 Agent 选择，复用 protocol 能力描述。
- 新增 configuration 子入口与持久类型消费者，更新本文状态、职责、源码参考及待实现范围。
- 兼容性：新增内部类型与子入口，包版本保持 0.1.0；未修改 protocol、依赖、锁文件或 execution-context，未引入配置加载/冻结和具体适配器实现。
- 验证：包级 TypeScript（新增 28 处、累计 55 处静态拒绝样例）、整个模块 Biome（14 个文件）、双入口类型擦除/浏览器构建、未实现子入口拒绝、16 个公共类型说明及 17 处本地链接、离线 frozen-lockfile、文件哈希与空白检查均通过。真实配置解析、版本固定、撤权和 Driver 选择仍待运行时集成验证。

### 2026-11-03：补充执行驱动契约

- 填写 execution-driver.ts，声明 10 个类型或接口，按 Driver 配对上下文/配置/输入，定义最小进展流、四种明确结果、未知调用引用、精确中断与异步释放责任。
- 新增 execution-driver 子入口和持久类型消费者；更新本说明、源码参考、当前状态及待实现范围，明确进展与持久事实分工。
- 兼容性：新增内部契约与子入口，包版本保持 0.1.0；未修改 protocol、既有上下文/配置、依赖或锁文件。方案中仅 turnId 的中断示意在此收紧为精确执行目标，void 确认改为显式内部确认类型；没有改变公共 RPC。
- 验证：包级 TypeScript（新增 38 处、累计 93 处静态拒绝样例）、整个模块 Biome（15 个文件）、三个公共入口及类型擦除/浏览器构建、占位子入口拒绝、26 个公共类型说明和 23 处本地链接、离线 frozen-lockfile、文件哈希与空白检查均通过。Driver、序列监督、取消/释放与真实执行链路仍待运行时实现和验证。

### 2026-11-04：补充运行时门面契约

- 填写 runtime-facade.ts，声明 5 个类型或接口，复用 protocol 业务参数/结果及错误详情，提供 10 个业务入口和独立原子事件流句柄。
- 明确 Core/连接订阅责任、响应先行、句柄 ownership、有界队列、失败/EOF 和取消执行的区别；新增窄子入口、门面类型消费者及实际源码参考。
- 兼容性：新增内部契约与子入口，包版本保持 0.1.0；未修改 protocol、既有上下文/配置/Driver、依赖或锁文件。公共协议的 subscribe/unsubscribe 仍由 App Server 适配，不将连接 DTO 整体搬入 Core。
- 验证：包级 TypeScript（新增 40 处、累计 133 处静态拒绝样例）、整个模块 Biome（16 个文件）、四个公共入口及类型擦除/浏览器构建、端口占位入口拒绝、31 个公共类型说明和 32 处本地链接、离线 frozen-lockfile、文件哈希与空白检查均通过。持久幂等、授权、事务、订阅原子交接及真实传输/存储行为仍待运行时实现和验证。

### 2026-11-04：补充统一持久化端口契约

- 填写 ports/persistence.ts，声明 10 个类型或接口，聚合同一事务内的已知事实、Thread/Turn/Item 投影、公共接纳记录和公共投影检查点；复用 protocol DTO，不引入 SQL 或任意 KV。
- 区分持久化 read/write 访问与工具任务 readOnly，明确写回调只执行一次、稳定 JSON 物化、显式 commit/rollback 决策和四种提交结果；新增窄子入口、持久化类型消费者及实际源码参考。
- 兼容性：新增内部契约与子入口，包版本保持 0.1.0；未修改 protocol、既有上下文/配置/Driver/门面、依赖或锁文件。检查点只覆盖公共投影，工具/审批消费等私有仓储仍待对应服务建立。
- 验证：包级 TypeScript（新增 54 处、累计 187 处静态拒绝样例）、整个模块 Biome（17 个文件）、五个公共入口及类型擦除/浏览器构建、剩余占位入口拒绝、41 个公共类型说明和 39 处本地链接、离线 frozen-lockfile、71 个非目标文件哈希及空白检查均通过。真实原子性、耐久性、隔离、约束、恢复及订阅交接仍待运行时验证。

### 2026-11-04：修复请求分发、读取取消和单轮退出屏障

- 为 DriverExecutionRequest 增加与配置/输入关联的顶层 kind，补充三种默认联合的无断言分发消费者，修复只检查深层标签无法收窄请求的问题。
- 新增 RuntimeReadOptions，五个查询和订阅准备接收独立 signal；明确取消时回收准备资源、成功移交后解除监听，以及已接纳 Turn 使用独立执行信号。
- 新增 DriverRun，execute 返回 events 与每轮 finished；区分明确结果、流结束、退出确认和实例 dispose，控制器须同时监督两个通道并在持久结算后释放活跃槽位。
- 兼容性：内部 Driver 契约不兼容变更，请求必须带 kind、execute 必须返回单轮句柄；现有类型消费者已同步。查询新增可选第三参数，既有两参数调用保持有效；未修改 protocol、配置/上下文、持久化端口、包导出、依赖或锁文件。
- 验证：包级 TypeScript（新增 18 处、累计 205 处静态拒绝样例及三种无断言分发）、整个模块 Biome（17 个文件）、五个入口与类型擦除/浏览器构建、43 个公共类型说明及 39 处本地链接、离线 frozen-lockfile、70 个非目标文件哈希与空白检查均通过。真实准备取消、移交竞争、finished 清理时机和异常收尾仍待后续运行时验证。

### 2026-11-04：补充单次模型调用端口契约

- 填写 ports/model.ts，声明 20 个类型或接口，复用协议文本/工具身份/状态/错误及既有模型选择、Turn 上下文，区分内部完整消息与公共 Item 摘要；所有声明附中文注释。
- 定义同注册版本的准备、完整请求快照及单次 execute，step/compaction 各自关联 modelRequestId/attempt；明确独立取消、句柄 ownership、流结果/EOF/本地 finished 的区别，不允许模型服务隐藏重试、工具执行或另建 Agent Loop。
- 定义原始工具参数、真实 invocationId/indeterminate 反馈、未知用量及总量/子集口径，明确 reasoning 的内部边界和多媒体/不透明 Provider 状态尚未支持。增加窄子入口、模型类型消费者，更新正文及 Codex/DeepSeek 实际源码参考与设计差异。
- 兼容性：新增内部契约与子入口，包版本仍为 0.1.0；未修改 protocol、既有上下文/配置/Driver/门面/持久化、依赖或锁文件。模型请求/attempt 仓储、Context 组装和真实 models 服务尚未实现。
- 验证：包级 TypeScript（新增 56 处、累计 261 处静态拒绝样例）、整个模块 Biome（18 个文件）、六个入口与类型擦除/浏览器构建、63 个公共类型说明及 43 处本地链接、四个占位入口拒绝、离线 frozen-lockfile、72 个非目标文件哈希与空白检查均通过。真实 Provider、配置/注册绑定、预算/取消、一次性派发、流重建与退出时机仍待运行时验证。

### 2026-11-04：补充模型上下文组装端口契约

- 填写 ports/context.ts，声明 17 个类型或接口，复用模型输入/消息/工具/完整请求与已有 native-loop 配置，定义固定完整历史、原 Turn 模型/工具来源、受信任指令和动态数据、版本化工具描述及最终来源映射；所有声明附中文注释。
- 分别记录公共 throughSeq、内部模型历史 projectorVersion/revision 与组装规则版本，不把公共 Item、接纳记录或压缩展示说明当成完整内部上下文。定义不可拆分历史单元、required 保留及内部压缩检查点；缺失真实反馈时阻止组装，不补造成功/失败或丢弃未知状态。
- 定义六项显式容量限制、完整计量及已知 token 上界要求，区分 ready、compaction-required 与 blocked；仅 ready 返回完整稳定请求，压缩候选交还 Core 监督辅助模型/预算并在提交后重新组装，Context 不直接派发或写入事实。
- 明确单次组装与 Turn 的取消边界、稳定数据和来源/摘要的运行时责任；新增窄子入口、上下文类型消费者，以及 Codex ContextManager/归一化/压缩元数据和 DeepSeek 指令组装/运行数据/配对边界的实际源码参考与差异。
- 兼容性：新增内部契约与子入口，包版本保持 0.1.0；未修改 protocol、既有执行/配置/门面/模型/持久化、依赖或锁文件。没有 ContextService、私有历史/请求/压缩仓储、tokenizer 或真实压缩实现。
- 验证：包级 TypeScript（新增 57 处、累计 318 处静态拒绝样例）、整个模块 Biome（19 个文件）、七个入口与类型擦除/浏览器构建、80 个公共类型说明及 52 处本地链接、三个占位入口拒绝、本地类型依赖无环、离线 frozen-lockfile、73 个非目标文件哈希与空白检查均通过。真实固定快照、来源/配对、容量/上界、取消和压缩提交行为仍待运行时验证。

### 2026-11-05：补充统一工具执行端口契约

- 填写 ports/tool-executor.ts，声明 19 个类型或接口，复用执行上下文、模型工具 Schema/文本、实际调用/Item/artifact/委派身份、协议七态和一次性审批 DTO；所有声明附中文注释。
- 定义固定注册描述、顶层来源与对应上下文、规范 intent、显式容量和期限，覆盖普通模型、确定性任务及无用户 Turn 的独立 external-mcp；保持真实父子关联，独立入口不能借入活动 Turn/租约。
- 分开审批决定记录、一次性消费、派发授权和实际派发，要求 intent/授权提交确认及边界最终授权；分开操作观察、账本提交确认和本地退出，保留派发后未知、部分变化以及成功但结果记录未确认，重复 execute 不重做。
- 定义有界模型投影、资源变化覆盖、已提交事件/唯一结果与本次 finished，以及独立认证信号下的只读账本核对；新增窄子入口、类型消费者、README 正文和 Codex/DeepSeek 实际工具管线参考及差异。
- 兼容性：新增内部契约与子入口，包版本保持 0.1.0；未修改 protocol、既有接口/消费者、依赖或锁文件，保留用户已有实施方案修改。ToolExecutor/Registry、Policy/Approval、私有仓储与真实适配器仍待实现。
- 验证：包级 TypeScript（新增 60 处、累计 378 处静态拒绝样例）、整个模块 Biome（20 个文件）、八个入口与类型擦除/浏览器构建、99 个公共类型说明及 57 处本地链接、两个占位入口拒绝、本地类型依赖无环、离线 frozen-lockfile、75 个非目标文件哈希与空白检查均通过。真实策略/审批消费、持久幂等、提交先于派发、超时/未知核对、取消收尾及观察隔离仍待运行时验证。

### 2026-11-05：补充强制策略端口契约

- 填写 ports/policy.ts，声明 8 个类型或接口，复用已有执行上下文、规范工具 intent、派发授权、PendingApproval 展示字段及 ItemError，不重复定义公共 DTO；所有声明附中文注释。
- 将准备 evaluate 的允许/拒绝/需一次审批，与持久授权后的 revalidateDispatch 允许/拒绝分开，phase 防止两阶段结果混用；按三类真实来源配对请求，按原决定配对免审批/已消费授权。
- 明确当前策略/最大 scope 与祖先交集、硬拒绝不可通过审批放宽、版本变化阻断、审批决定/消费/授权分离、权威记录核对及资源点最终授权；没有增加规则引擎、审批消费、存储或网关实现。
- 新增 ports/policy 子入口和持久类型消费者，更新本文状态、职责、源码参考、验证与后续计划。实际阅读 Codex 规则评估/Orchestrator 和 DeepSeek 准备 guard/审批服务，采纳明确分支、强制检查及不可用拒绝，不复制上游规则语言、会话缓存、可选审批或沙箱升级流程。
- 兼容性：新增内部类型和第九个子入口；包版本保持 0.1.0，未修改 protocol、既有契约/消费者、用户实施方案、根配置、依赖或 bun.lock。
- 验证：包级 TypeScript（新增 55 处、累计 433 处静态拒绝样例）、整个模块 Biome（21 个文件）、九个入口与类型擦除/浏览器构建、107 个公共类型说明及 61 处本地链接、剩余占位入口拒绝、本地类型依赖无环、离线 frozen-lockfile、76 个非目标文件哈希与空白检查均通过。真实策略加载、撤权、权限交集、一次消费、事务/取消竞态和最终边界授权仍待运行时验证。

### 2026-11-05：补充尽力观察端口契约

- 填写 ports/observability.ts，声明 19 个类型或接口，复用实际执行/模型/工具身份、Driver 枚举、ItemError 和事件最少元数据；所有声明附中文注释，没有复制公共 DTO 或引用 SDK。
- 声明显式父关联/links、单 span 同步收尾、九种固定低基数指标、诊断字段白名单和 queued/dropped 本地投递；各指标名称和 span 结局可独立提取，未知结果、采样与累计缺口保留，不作为恢复、授权、预算或计费依据。
- 将 Core 的 Observability 观察面与 Host 的 ObservabilityController 分开，收尾使用独立 signal/完整期限、有限投递边界和明确 drained/incomplete，超时不宣称后台已退出；强制策略与关键事务失败不能按诊断失败忽略。
- 新增 ports/observability 子入口和持久类型消费者，更新本文状态、职责、参考及后续范围。实际阅读 Codex trace context/指标/provider、DeepSeek capture/OTel 后端和现有 logger/系统诊断；采纳明确关联、同步投递、逐条隔离和整个关闭期限，不复制原始正文、Cordis/SDK 接线、任意标签或旧 stdout 行为。
- 兼容性：新增内部类型和第十个子入口；包版本保持 0.1.0，未修改 protocol、既有契约/消费者、用户实施方案、根配置、依赖或 bun.lock。十份源码均已声明，具体服务和适配器仍未实现。
- 验证：包级 TypeScript（新增 58 处、累计 491 处静态拒绝样例）、整个模块 Biome（22 个文件）、十个入口与类型擦除/浏览器构建、126 个公共类型说明及 70 处本地链接、未声明入口拒绝、无空占位、本地类型依赖无环、离线 frozen-lockfile、77 个非目标文件哈希与空白检查均通过。真实脱敏、数值/字节/序列容量、采样、背压、失败隔离、缺口、限时关闭和 stdio 行为仍待运行时验证。

### 2026-11-06：全模块组合审查与 Core/boot 顺序确认

- 新增 AUDIT_2026-11-06.md，按身份、状态、授权、事务和生命周期复核十份契约及组合关系，记录三处待修正问题与四组实现前接线事项；没有修改契约源码、消费者或 protocol。
- 用临时编译探针确认 unconfirmed 缺证据结构被接纳，以及 Driver/事务结果逐状态提取得到 never；正常跨端口配对另作对照。现有消费者仍通过，不将其等同组合问题已解决，也不把类型问题冒充已经运行的授权漏洞。
- 明确“修契约 → Core 状态/投影 → SQLite/控制器/FakeDriver → 最小 boot → 工具/审批/Executor → 模型/Context/Loop → App Server”的施工顺序、逐阶段验收和 Host 启停 owner，下一模块尚未创建。
- 兼容性：仅审查文档和后续计划更新；包版本、公共内部类型、exports、依赖、锁文件及用户已有实施方案保持不变。
- 验证：包级 TypeScript（491 处既有静态拒绝样例）、全模块 Biome（22 个文件）、临时组合探针、十个入口与类型擦除/浏览器构建、126 个公共类型说明、README 71 处及报告本地链接、本地依赖无环、80 个非目标文件哈希和空白检查通过。未验证真实 SQLite/WebSocket/Chromium/模型/工具链路，三处问题仍待修复。

### 2026-11-06：修复三处组合契约问题

- A-01：unconfirmed 新增必填顶层 dispatch，规范观察与位置配对；已派发/发送窗口未知在 outcome=null 时也须保留 intent 和原授权，只有确认未派发才允许缺失。补充中文注释、合法生产/消费及 17 处静态拒绝回归。
- A-02/A-03：Driver 完成/取消及事务失败/提交未知拆为独立成员，四终态/四事务结果可逐状态 Extract，补充各状态和错误字段关系断言；既有提交/取消/未知语义不变。
- 同步本文正文、当前统计、后续计划和审查报告状态，保留修复前复现为历史证据；四组运行时接线事项仍待实现，未创建 Core/boot。
- 兼容性：有意收紧内部未确认结果的必填字段和证据配对，生产者需明确 dispatch；recorded、protocol DTO/状态/方法/事件、exports、包版本 0.1.0、依赖/锁文件及用户实施方案不变。
- 验证：包级 TypeScript（累计 508 处静态拒绝）、全模块 Biome（22 个文件）、跨端口配对及分支回归、十个入口/类型擦除/浏览器构建、126 个公共类型说明、README 71 处/审查报告 12 处链接、类型依赖无环、74 个非目标文件哈希和空白检查通过。仍未验证真实 SQLite/WebSocket/Chromium/模型或工具执行行为。

### 2026-11-20 工具部分证据与超时退出

- unconfirmed 增加可选的 partialObservation，供 Core 交付无法形成完整输出时已观察的有界效果和诊断。补充超时结算与本地退出的独立语义，以及原 owner 对未移交证据的责任。
- 仅编译的工具消费者覆盖该新增字段，core-api TypeScript 和 Biome 检查通过。公共协议保持原有版本。

### 2026-11-21 明确重复接纳的拒绝方式

- 补充已返回 ToolRun 后确认重复时的事件流错误、finished 本地收尾和独立 read 核对语义。此次调整限于契约说明。

### 2026-11-21 声明工具接纳和点查仓储

- 读写事务视图新增 `toolInvocations`，复用统一工具调用快照和现有范围、提交结果。已有事务替身补齐未消费的仓储方法。编译用例核对只读视图和点查入参边界。

### 2026-11-21 补充工具审批、状态推进和证据契约

- 新增 `toolApprovals` 及私有审批、效果观察类型。统一事务可比较推进快照、记录排他占用和留存原版本证据。审批决定复用公共凭据，消费由私有调用的授权推进原子完成。

### 2026-11-22 派发占用预算核验

- 写事务的工具调用视图新增 `withinDispatchBudget(snapshot)`。调用方先核对原接纳的预算账户与限额。仓储确认本次暂存占用后，以同 Profile 与账户下的持久记录核对上限，结果包含本次暂存占用。 [Boot 装配](../boot/README.md#派发占用核验)

### 2026-11-22 声明私有模型调用与内部历史事实

- 统一视图增加 `modelAttempts`，复用 `ModelRequestSnapshot`、`ModelResult` 和原执行身份，提供首次记录、单次结算、原身份核对和一致历史读取。共用的 `ports/model-data` 由 Core 和 SQLite 两处消费。 [持久化端口](src/ports/persistence.ts) · [模型数据校验](src/ports/model-data.ts)

### 2026-11-23 标记活跃历史输入并复用模型消息校验

- 内部历史增加 `activeInput` 和共享投影版本，供 Context 核对当前 Turn 的接纳输入。提取同一个规范消息校验供最终模型请求和历史消费。 [Context 端口](src/ports/context.ts) · [模型数据校验](src/ports/model-data.ts)

### 2026-11-23 声明 Compaction 协作端口

- 新增 `ports/compaction` 包子入口，固定单次 Core 回调的输入、完成结果和取消边界。摘要策略及检查点构造已使用共享类型，服务编排、模型调用和事务提交随对应实现接线。 [端口](src/ports/compaction.ts) · [编译期消费者](tests/compaction.types.ts)
- Harness 类型检查通过，覆盖有工具输入、普通 step 关联、取消结果和越权提交的拒绝样例。29 项 Compaction、19 项 Context、7 项真实 SQLite 模型账本回归及 Biome 检查通过。真实压缩回调与提交待运行时接线验证。

### 2026-11-23 Compaction 服务消费协作端口

- Compaction 已通过现有端口编排校验、单次摘要回调和候选构造。7 项服务测试验证回调调用范围和取消等待，类型检查通过。 [服务编排](../compaction/README.md#服务入口)

### 2026-11-23 接入私有压缩检查点事务视图

- 统一读写视图新增 `contextCompactions`，复用既有检查点类型。真实 SQLite 集成覆盖按原身份核对、范围隔离和回滚，编译检查覆盖所有事务视图消费者。 [仓储](../storage/README.md#私有上下文压缩检查点)

### 2026-11-24 共用压缩替换规则

- `ports/context-data` 提取已用的区间定位、身份和替换算法，由 Compaction 构造和 Core 重放共同消费。模型历史事实只包含普通步骤，辅助 attempt 继续通过原账本关联点查。Harness 编译检查通过。 [共享规则](src/ports/context-data.ts)

### 2026-11-24 模型接纳携带预算和输入上界

- 模型接纳和点查复用原尝试身份，增加预算核对和输入预留。真实 SQLite 集成验证累计次数、用量缺失、结算差额和拒绝零派发。 [预算实现](../core/src/loop/model-attempt-budget.ts)

### 2026-11-24 暴露普通步骤的模型余额

- 复用原有效预算字段声明 `RemainingModelBudget`，供普通步骤与历史同事务预读。真实 SQLite 验证结算与摘要之后的新余额，以及写事务的重新核验。 [普通模型步骤](../core/README.md#普通模型步骤)

- 2026-11-25 新增有效历史读取模式，原始读取调用保持兼容。普通模型步骤的文件库集成验证了两种模式在同一记录上限下的行为。 [回归测试](../storage/tests/integration/context-compaction-sqlite.test.ts)

- 2026-11-25 写事务增加可选的单轮投影读取入口，支持后端定期生成完整公共检查点。SQLite 集成验证短回复多轮写入和重开回放。 [回归测试](../storage/tests/integration/core-sqlite.test.ts)

- 2026-11-25 持久化端口增加可选的控制调度和提交提示，保持授权事件窗口与事务确认规则。 [契约](src/ports/persistence.ts)

- 2026-11-28 补充原观察契约在本地 sink、Core 与双装配中的运行时验证范围。端口签名沿用原版。[双装配验收](../storage/tests/integration/observability-composition.test.ts)

- 2026-11-29 放宽首次接纳类型以保留独立 MCP 来源，增加按原审计引用点查的可选读能力。已有仅支持 Turn 的后端可以继续实现原读面。 [编译期契约](tests/persistence.types.ts) · [运行时与来源记录](../storage/README.md#无-thread-的外部-mcp-私有审计)

### 2026-11-30 出站 MCP 的 Turn 快照

为 Native Loop 增加可选 MCP 版本绑定，兼容此前的接纳记录。

### 2026-11-30 A2A 专家版本绑定

Native Loop 接纳数据可保存可选的专家目录版本与精确引用。

### 远端专家任务持久化端口

[专家端口](src/ports/expert-task.ts) 继续导出 `EXPERT_TASK_READ_AGENT` 和 `EXPERT_TASK_CONTROL_AGENT`，定义与 [Thread 元数据](../protocol/src/app/thread.ts) 共用。两者标识宿主的专用管理执行，前者负责查询，后者串行承载查询与单独审批的取消。用户原始专家会话仍可按目录权限读取。未修改 `RuntimeFacade` 或持久化参数。

私有 `RemoteTaskBinding` 固定源 Tool 占用、执行归属、专家路由和版本。仓库通过原事务视图暴露有作用域的读取、首次提交占用和回执更新，CAS 保留原远端任务与 Context 身份。公开 Turn、事件与 Item 协议继续使用版本 1。 [绑定契约](src/ports/expert-task.ts) · [事务视图](src/ports/persistence.ts)

- 2026-12-01 增加 `PluginsSnapshotQuery`。Boot 仅在 Host 装配插件目录时向已认证控制面发布此只读查询，参数和结果复用 Protocol 的公开类型。 [查询类型](src/runtime-facade.ts) · [公开契约](../protocol/src/app/plugins.ts)

- 2026-12-02 `DiagnosticsReadQuery` 复用现有 Caller 读取签名和 Protocol 的请求／结果。Boot 持有可选的 `ObservabilityController.readRecentDiagnostics`，只有通过 Caller 与 SQLite 归属核对后才借用该本地窗口。Core 继续使用原同步观察端口。 [查询契约](src/runtime-facade.ts) · [观察端口](src/ports/observability.ts)

- 2026-12-02 `DiagnosticsExportQuery` 复用 Caller 与操作级取消选项。公开结果使用 Protocol 的 `ArtifactRef`。Boot 持有诊断包和下载入口。 [调用契约](src/runtime-facade.ts)

- 2026-12-02 加入 `RolloutExportQuery`。Boot 使用现有 `PersistenceReadView` 的 Thread、事件页和原接纳仓储，在同一租用内物化只读产物。 [调用契约](src/runtime-facade.ts) · [只读租用](src/ports/persistence.ts)
