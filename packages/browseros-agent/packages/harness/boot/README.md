# Harness Boot

## 可信 Browser 只读提纲

[只读选择](src/factories/browser-read.ts)在受信根提交和父审批后核对原 Tab、父派发及活实例。子任务只继承原 Tab，模型工具集合固定为原摘要 `snapshot` 或本次 `page_outline` 之一。[原委派证据](src/factories/browser-turn-evidence.ts)验证父审批、单一子调用、精确引用、输出与结算。仅原提纲完成且当前读权有效时由[结果读取器](src/factories/browser-turn-outline.ts)交付。只撤销插件执行不抹除持久证据，撤销读取权会结束展示观察。

## Client 插件与原专家展示绑定

[展示工厂](src/factories/expert-presentation.ts)声明报告、问答、技能的描述，不指定 UI 组件。控制命令在提交前校验注册身份、原版本、目录修订、原设置和 Client 实例代。设置读取只描述各页期望值。展示变化不重新注册 Host 工具。历史已占满观察时用原执行提示补读当前授权。

[服务目录](src/factories/service-catalog.ts)区分缺少插件来源与来源被拒。前者保留既有可选能力行为，后者明确拒绝插件快照、设置、启停、变更核对、展示读取和绑定。两种装配共用这条边界，技能与 MCP 不继承插件权限。

## 可信插件目录与 Host 启停

[受信目录](src/factories/plugin-directory.ts)在启动恢复时核对配置，读取 SQLite 原记录，再向同一 ToolRegistry 发布就绪项。显式写入在[提交前](src/catalog/plugin-settings.ts)再次检查原实例与修订，提交后再通知。[禁用](src/catalog/plugin-lifecycle.ts)立即阻断新借用，先排空已进入的调用，再退休 Hook 与实例。发布失败回收本次注册，旧引用不会复活。静态路径不导入 Cordis。

`@browseros/harness-boot` 提供 Harness Host 的静态与 Cordis 装配。`createCoreBootstrap()` 按依赖顺序装配 SQLite、Core 和可选的工具运行服务，`createPluginBootstrap()` 通过薄插件调用同一工厂。工具接线使用 `createResolveToolPolicy()` 读取产品 Host 提供的权威状态。

| 文件 | 职责 |
| --- | --- |
| [core-bootstrap.ts](src/core-bootstrap.ts) | 装配 SQLite、Core、工具策略与账本，提供 Host 启停句柄 |
| [plugin-bootstrap.ts](src/plugin-bootstrap.ts) | 按依赖顺序组合静态插件，返回同一 CoreBootstrap 契约 |
| [plugins/core-plugin.ts](src/plugins/core-plugin.ts) | 持有唯一 Core 实例，向插件发布借用服务，登记构造回滚 |
| [lifecycle/host-lifecycle.ts](src/lifecycle/host-lifecycle.ts) | 管理产品 Host 就绪、控制面接纳、启动回滚和关闭顺序 |
| [lifecycle/shutdown-task.ts](src/lifecycle/shutdown-task.ts) | 共享原关闭任务，独立处理每次等待的取消、期限与时钟异常 |
| [lifecycle/startup-recovery.ts](src/lifecycle/startup-recovery.ts) | 将可信恢复工作集、原批次核对和排空屏障接入启动检查 |
| [read-current-tool-policy.ts](src/factories/read-current-tool-policy.ts) | 用活跃 Turn 登记与资源 owner 的当前规则实现 Host 查询 |
| [thread-tool-policy-owner.ts](src/factories/thread-tool-policy-owner.ts) | 为活跃根 Turn 签发和撤销当前 Thread 的只读授权，提供当前策略读面 |
| [tool-approval-waiter.ts](src/factories/tool-approval-waiter.ts) | 发布已落盘的待审请求，并在答复后重新读取已提交的决定 |
| [verify-dispatch-claim.ts](src/factories/verify-dispatch-claim.ts) | 在派发占用事务内核对原执行、接纳授权及工具次数预算 |
| [resolve-tool-policy.ts](src/factories/resolve-tool-policy.ts) | 按权威读取结果核对主体、执行及祖先链，组装策略快照 |
| [core-bootstrap.test.ts](tests/core-bootstrap.test.ts) | 用真实 SQLite 验证启停、权威复核、审批消费和重开 |
| [plugin-bootstrap.test.ts](tests/plugin-bootstrap.test.ts) | 验证单实例、依赖消费者、插件回滚及排空后释放 |
| [composition-equivalence.test.ts](tests/composition-equivalence.test.ts) | 同 fixtures 下对比真实 WS、正式 Client、持久事件、投影和工具结果 |
| [resolve-tool-policy.test.ts](tests/resolve-tool-policy.test.ts) | 验证范围绑定、祖先约束、撤权、过期和版本更新 |

目录沿用 [实施方案 §15.2](../../../GensideAI_Native_Harness_Implementation_V1.md#152-harness-workspace-包目录)，包与 TypeScript 配置沿用现有 [Core](../core/package.json) 的工作区约定。

## Cordis 装配与实例所有权

从 `@browseros/harness-boot/plugin-bootstrap` 导入 `createPluginBootstrap(options, extensions?)`，返回与静态装配相同的 `start()`、门面、审批、Driver 描述、`stop()` 与 `shutdown()`。Core 插件只调用一次原 Core 工厂，数据库、执行器和持久化端口继续由该工厂装配。Host 独占生命周期句柄；其他插件声明 `inject: [CORE_SERVICE]` 后，通过 `getCoreServices(ctx)` 借用原 `facade`、`approvals`、`respondApproval` 与 `driverDescriptors`。

`extensions` 使用 Cordis 模块现有的静态入口表和实例配置：

| 字段 | 用法 |
| --- | --- |
| `catalog` | 可信插件定义；整批配置在取得 Core 资源前校验 |
| `beforeCore` | 工具和其他前置服务的实例，先注册再构造 Driver |
| `afterCore` | 借用 Core 服务的消费者实例 |
| `toolRegistry` | 插件使用的完整注册表，启用工具时必须与 `options.tools.executor.registry` 为同一实例 |
| `scopedServices` | 按 `scopeId` 隔离的业务服务；Core 服务必须在 Host 内共享 |

Cordis Boot 从 Base Bundle 获取必装 Core 的标识与配置，绑定本次 Host 的 scope，并将同一 Core 工厂交给薄插件。未提供工具注册表时不发布对应 Cordis 服务，缺失必需依赖会拒绝装配。Core 服务发布时尚未启动，门面仍受原启动与恢复检查约束。配置、插件应用或依赖就绪检查失败会按逆序回收原注册；Core 构造成功后立即登记 effect，后续服务发布失败也会关闭原实例。 [Base Bundle](../bundle/README.md)

正常关闭依次停止接纳、排空控制面、排空 Core 执行、逆序释放插件，最后关闭 SQLite。Core 插件的 disposer 在正常排空后只撤销服务，避免递归关闭。插件构造失败时则通过原 Core 的关闭句柄回收未启动实例。Model、Driver 与工具资源仍遵循原 owner 契约，插件贡献的注册由所属 Fiber 精确撤销。

插件异步释放超时或等待被取消时，`shutdown()` 返回 `incomplete`，保留原清理任务和数据库资格。下次调用可以继续等待；实际 disposer 抛错会使关闭拒绝并保留 SQLite。Core 工厂的可选 `beforeStorageClose` 回调用于这一排空后、存储关闭前的释放阶段。

### 工具 Hook 接线

Host 创建一个 `createHookRegistry({ hostEpoch, maxRegistrations, maxPendingObservers, onDiagnostic })`，通过 `bootstrap.core.hooks` 提供。静态和 Cordis 装配将该原实例同时交给 TurnController 与 ToolExecutor；未配置时沿用原执行路径。Plugin Bootstrap 自动把它发布为 `HOOK_REGISTRY_SERVICE`，Hook 插件声明对应 inject 后调用 `registerPluginHook()`。插件实例 owner/scope 绑定注册，业务定义另行指定 Profile 和适用能力。

Core 在接纳开始前固定集合，工具消费同一原执行的快照。关闭时先排空 Core，再等待 Registry 的独立观察任务，随后释放插件和 SQLite。观察超时仍在运行时 `shutdown()` 可以返回 `incomplete`；再次关闭继续等待原任务。静态 Host 自己持有注册返回的 disposer，Cordis 注册由所属 Fiber 持有。[Hook 契约与复用](../core/README.md#最小工具-hookregistry)

Native Loop 经 `createDrivers(executor, persistence, observability, stepHooks?)` 借用同一个 Registry 的 `assembleContext` 和 `prepareModelRequest`，按已接纳 Agent 取固定集合。原 Driver 等待处理器退出后才释放插件和 SQLite。静态注册和 Cordis Fiber 注册使用同一消费入口。 [上下文组装 Hook](../core/README.md#上下文组装-hook) · [模型准备与上游复用](../core/README.md#模型准备-hook) · [模型准备双装配](../storage/tests/integration/model-prepare-hooks-sqlite.test.ts)

Turn 开始与终态由 Controller 在提交确认后投递到接纳时固定的 Registry。取消终态的观察信号由 Registry 单独管理。静态与 Cordis 的关闭验收均验证观察超时后 SQLite 仍保留原 Host 写入资格，原 Promise 退出后才完成释放。Cordis 用例同时核对插件 Fiber 的释放时机。 [双装配验收](../storage/tests/integration/turn-hooks-sqlite.test.ts) · [Controller 消费点](../core/README.md#turn-提交后通知)

## 模型目录与接纳

设置 `bootstrap.core.modelCatalog`，并将同一目录的 `createCatalogModelService(catalog)` 交给 Native Loop。启用目录时，宿主的 `resolveAdmissionPlan` 可省略 native-loop 的模型字段。Boot 在可信配置解析完成后按原主体取当次选定的模型，将精确引用交给原 Core 接纳事务。目录无可用选择时返回 `PERMISSION_DENIED`。 [Boot 工厂](src/factories/model-catalog.ts) · [DeepSeek 装配示例](../storage/tests/fixtures/deepseek-provider.ts)

静态与 Cordis 的就绪控制面发布同一 `listModels` 入口。它把认证 Caller 和本次查询信号交给 `callerAccess.resolve`，再按授权结果中的主体读取模型。未装配目录的 Host 对 `model/list` 返回 `CAPABILITY_UNSUPPORTED`。 [真实 WS 与 SQLite 验收](../storage/tests/integration/model-catalog-sqlite.test.ts)

## Preset 与 Agent 定义

Host 将已发布的 `PresetRegistry` 传给 `bootstrap.presets`，并提供同一 Host 的模型目录与工具注册表。在此模式下 Boot 用目录和实际 Native Loop 描述解析 Thread 绑定。公开创建按 Profile 选择根 Agent，内部委派从活跃父 Turn 的精确配置核对目标。接纳仍通过原 `resolveAdmissionPlan` 提供授权、资源和预算，再由 Boot 固定 Preset、Agent 与模型版本，取静态预算上限的最小值。

同时装配 ToolTask Driver 的可信 Host 可在 `tools.fixedToolTaskAgentDefinitionId` 保留一个固定 Agent。明确请求该 Agent 创建根 Thread 时，由原 Host 校验主体及绑定。原 ToolTask 接纳计划直接保留其预算和资源，无需加载模型。默认根与委派仍由 Preset 目录解析，固定 Agent 无法从委派进入。 [绑定工厂](src/factories/preset.ts) · [双装配联调](../storage/tests/integration/native-workspace-browser-coexistence-sqlite.test.ts)

`tools.createDrivers` 的第六个参数是可选的 `resolvePreset`。将它直接传给 `createNativeLoopDriver`，Driver 在原 `resolveTurnSetup` 返回全部工具贡献后收紧描述和派发引用，并将 Preset 的撤销信号传入模型和工具活动。静态和 Cordis 共用同一 Core Bootstrap。 [目录与发布](../preset/README.md) · [真实 Provider 装配示例](../storage/tests/integration/preset-sqlite.test.ts)

可信 Native Browser Turn 的原 Tab 资源引用随根 Orchestrator 接纳计划传给 Browser 工厂。工厂通过当前 Profile 的 ScopeRegistry 解析给定引用。引用已失效时返回 `STALE_RESOURCE`，仅在调用未提供引用时使用既有 Tab 选择器。父子委派继续沿用已绑定资源、原审批和只读快照策略。 [Browser 工厂](src/factories/browser.ts)

[签名接纳核对](src/factories/browser-turn-admission.ts)仅在 Browser 启用时装配。静态与 Cordis 共用 `bindAuthorizedThreadRead`，读取前后复核同一授权。只允许当前 Profile 下未归档的 Orchestrator 原生循环根线程，查空同样检查。命中时把 Core 点查的原接纳与同一视图的 Turn 投影逐项比对，复用原审批与正文的归属条件。原 Tab 撤权后仍可核对接纳事实，不能借此恢复授权。

[原根取消](src/factories/browser-turn-interrupt.ts)随 Browser 和前台委派一起装配。就绪的[生命周期入口](src/lifecycle/host-runtime.ts)先核对原根快照读权限，复用 [readOriginalBrowserTurn](src/factories/browser-turn-approval.ts) 校验未归档的 Orchestrator、原 Browser 指纹、Host 代、主体和接纳，再比较 `acceptedSeq`。非终态必须是原 Thread 当前执行。原 Tab 授予撤销后仍可停止已接纳任务。

[授权读](src/factories/authorized-thread-read.ts)在同一读视图前后复核访问范围。只有 SQLite 读接收工厂指定的 `control` 优先级。通过核对后调用 [Core interruptTurn](../core/src/runtime/turn-controller.ts)，由 Core 单独验证写权限、记录取消并沿持久委派关系停止原执行。取消不代答审批，不改变已经持久化的决定。

固定 Browser 待决审批查询在同一授权视图中核对原接纳、当前快照、原 `delegate_agent` 调用及待决审批投影。Host 交付前复用 BrowserService 再查该调用绑定的原 Tab 授予。授予失效时保留原 Turn 快照，审批为空。[Browser 策略](src/factories/browser-policy.ts)要求工具只引用与原上下文匹配的一份资源。资源不符、委派意图不符或无法确认原根接纳时，相应的查询函数返回 `undefined`。 [审批查询工厂](src/factories/browser-turn-approval.ts)

签名 Browser 审批答复在原账本事务内复用同一接纳和调用核验，接受 `approve_once` 和 `reject`。首次决定提交前复核原 Tab 授予和审批期限。同决定按原归属返回持久回执，不同决定返回 `REQUEST_ID_CONFLICT`。等待器按原 invocation 读取提交事实，拒绝交由原工具结算路径处理。 [审批答复工厂](src/factories/browser-turn-approval-response.ts)

[Browser 委派查询](src/factories/browser-turn-delegation.ts)随原 Browser 和委派工厂一起装配。静态与 Cordis 的 Host 只在就绪阶段提供 `readBrowserTurnDelegation`。复用授权读，前后各核验一次主体和授权范围。在同一 SQLite 读视图匹配根接纳及 `acceptedSeq`，再读取[共享执行证据](src/factories/browser-turn-evidence.ts)。

- 先定位唯一父调用，核对模型来源、工具注册、原审批卡、决定和一次性消费。批准、派发、子接纳分别判断。没有对应接纳时不构造子任务。
- 按原父执行、调用、派发核销版本及 Item 找到 Browser 子关系，核对子 Thread、接纳、Agent 实例、父子来源、原主体和 Host 代。只读实际子 Turn 和同一 Tab 资源的 AX 调用，沿用 Core 历史 Schema 检查和工具派发占用。多个候选、错误归属或互相矛盾的证据均拒绝交付。
- 分别读取子任务的当前状态与父流的结算事实，用原工具的输出约束复算委派结果，核对子身份、终态、水位、摘要与模型反馈。用 [Browser 快照格式](../browser/src/tools/snapshot.ts)复核已封装 AX 输出。只有原委派和 AX 同时成功且子执行结算为完成时才给正文选择器提供父流水位。原网页、子回复、调用标识和私有错误不进入委派详情。

[根会话执行状态](src/factories/thread-turn-read.ts)由静态与 Cordis 共用的 [Core 装配](src/core-bootstrap.ts)提供给就绪 Host。`bindThreadTurnRead` 仅接受连接调用方。通过 [bindAuthorizedThreadRead](src/factories/authorized-thread-read.ts) 在事务前后核对主体、Host 代、授权目标和策略版本，复用 Core 原执行与活动槽检查。拒绝未来水位和接纳前的引用，成功时仅构造八字段状态视图。无额外观察、执行或退出所有权。

[根会话目录观察](src/factories/thread-list-watch.ts)由 [Core 装配](src/core-bootstrap.ts)提供给[就绪 Host](src/lifecycle/host-runtime.ts)，静态与 Cordis 共用。先取得 `thread/list/watch` 与 `thread/list` 许可，再按 Profile 监听提交。复用 [createCommitWake](src/factories/thread-commit-wake.ts)，事务外按 Thread 合并候选，保留最早的待核对序号。只用目录范围点查持久快照。只要有一个根会话达到该序号即可提示重读整份目录。单轮最多暂存 256 个不同 Thread，超过预算又无法证明有可见变化时断开补查。核对前后比较 Host 代、主体、Profile、范围与策略版本，失效即释放并交付一次 `unavailable`。关闭等待在途核对退出。

[根会话历史观察](src/factories/thread-history-watch.ts)通过静态和 Cordis 共用的 [Core 装配](src/core-bootstrap.ts)绑定，仅在持久化提供 `watchThreadCommits` 且 Host 就绪时可用。[原线程核验](src/factories/authorized-thread-read.ts)在读前后检查观察权限，再核对独立的正文授权。挂接后立即补查，消除首读与注册之间的空隙。若原快照已落后，先排队一次变更提示。

历史与委派共用[提交合并](src/factories/thread-commit-wake.ts)。并发唤醒合并成串行复查，监听器不读取正文或写入事件。只有持久水位增加时才发送变更，当前 Turn 结束后仍观察同一个 Thread。原身份、两项授权版本、会话归属或水位失效时撤下监听，关闭等待在途核验退出。

[委派观察](src/factories/browser-turn-delegation-watch.ts)与详情查询共用原根和执行证据的核对逻辑，单独申请观察权限。提供 `watchThreadCommits` 时，静态与 Cordis 装配都可借出 `watchBrowserTurnDelegation`。

1. 先核对原接纳。根任务已结束时直接结束观察，否则监听原根 Thread。核对原委派唯一对应的 Browser 子任务后，再监听它的 Thread。子线程标识留在 Host。
2. 每次安装监听后补读，覆盖提交与安装之间的间隔。把读取期间的唤醒合并，在写事务回调之外重新核对。父子流各自比较 `throughSeq`，父流未推进时也能报告 AX 调用变化。
3. 根任务进入终态才发结束提示。子任务完成、AX 失败或取消请求本身都不能判定根任务已经退出。授权范围改变、归属冲突或水位回退时解绑并结束这条连接。关闭观察会等待自己的在途读取退出，执行仍由 Host 监督。

Browser 根摘要读取在同一授权 SQLite 视图中核对原接纳、批准消费、父调用和子 AX 的成功结算。正文取自原父 Turn 工具结算之后最后一条完成的助手 Item。原 Tab 授予结束后，仍可在同 Host 代按原主体和当前正文权限查已提交摘要。 [正文读取工厂](src/factories/browser-turn-result.ts)

审批回执只读核对复用原接纳、委派 intent 和 SQLite 审批点查。已提交决定按原主体和 Host 代绑定，原 Tab 撤权及 Turn 结束后仍可读取。授权视图只交付原回执或空值。 [审批回执工厂](src/factories/browser-turn-approval-receipt.ts)

## 技能目录与接纳

Host 先创建并刷新 `createSkillCatalog()`。调用 `bindSkillCatalog(catalog, scopes, now)`，将返回对象用作 `bootstrap.skills`。其中 `scopes` 与 Core 使用同一 `ScopeRegistry`。Boot 在已有模型/配置解析完成后把可读技能引用和 `harness-skill` 资源定位交给原接纳事务。 [装配工厂](src/factories/skill-catalog.ts)

Host 将 `binding.tool` 的 Schema、效果和执行函数交给正常静态注册或 Cordis Fiber 注册。Executor 在已核对的注册引用上调用 `binding.tool.resolveAction(args, context)`，权威策略为实际主体和资源范围提供对应的逐项读授予。Native Loop 在原 `resolveTurnSetup` 上应用 `binding.bindTurnSetup(resolve, descriptor)`，借用同一工具注册，按已接纳目录产生摘要和工具描述。没有可读技能时模型只得到既有准备结果中的其余贡献。 [真实双装配](../storage/tests/integration/skill-catalog-sqlite.test.ts)

## 出站 MCP 工具与接纳

可信 Host 为相同的 Profile、主体、授权范围和策略版本登记 `mcp-request` 凭据与只读 Server 工具。使用同一 ToolRegistry 和 ScopeRegistry 创建 `createOutboundMcpTools()`，作为 `bootstrap.outboundMcp` 传入。通过返回的 Server 句柄显式刷新。Native Loop 用 `outboundMcp.bindTurnSetup(resolveTurnSetup)` 组装已接纳工具。权威工具策略继续逐项检查 `mcp-tool` 资源引用与原调用。 [工厂](src/factories/mcp-tools.ts) · [装配示例](../storage/tests/fixtures/outbound-mcp.ts)

Boot 将精确目录绑定交给原接纳事务，并将原注册引用用于统一 Executor 的作用域和动作解析。停止时先撤下目录并中止出站 HTTP，确认 Core 和出站 owner 排空后释放 SQLite。静态和 Cordis 共享此接线。 [双装配](../storage/tests/integration/mcp-client-sqlite.test.ts) · [出站 MCP](../mcp/README.md)

## 原专家执行定位与观察

[定位器](src/factories/expert-turn-evidence.ts) 由原根执行和接纳还原完整请求，复用首次回执的全部校验。[观察器](src/factories/expert-turn-watch.ts) 先授权原执行、原接纳和原专家版本，再安装根线程、目录发布及任务绑定监听。只有已获准读取管理结果时才观察对应持久管理线程。内部比较版本、阶段、审批与结算变化，向外只送重查或撤回提示。

## 签名普通文本对话

[bindChatTurnControls](src/factories/chat-turn.ts)仅在可信 Host 显式启用 `chatTurn` 时装配。静态与 Cordis 共用此工厂。三个操作都要求连接 Caller，创建只指定 `native-chat`，提交调用专用 Owner，原请求核对复用 `bindAuthorizedThreadRead` 的读前和读后检查。创建与提交的授权不能代替目录、正文、观察或原执行读取的授权。连接结束只释放等待，已接纳请求继续由 Host 管理。

## 签名专家文本任务

产品在同时具备任务授权和模型时装配 [bindExpertTasks](src/factories/expert-tasks.ts) 的 `singleSendOnly` 选项。静态与 Cordis 共用 [Core 装配](src/core-bootstrap.ts)。[专家捕获](src/factories/expert-catalog.ts)只保留用户选择的已授权版本。任务管理资源绑定原文摘要。模型只允许 `call_expert_agent`，不向 Browser、工作区或其他角色添加工具。原通用 A2A 装配仍支持独立的读、取消等操作。

[签名控制器](src/factories/expert-turn.ts)核对原连接和逐方法授权。审批沿用 Browser 的事务入口，附加原接纳、调用、目标版本、原文和有效期核验。[首次回执](src/factories/expert-turn-evidence.ts)使用同一只读视图联查任务、审批决定及消费、[工具调用证据](src/factories/turn-tool-evidence.ts)与私有 A2A 绑定。未确认的外发只报告未知，已失效的引用不能交付审批原文或结果。停止只走原本地 Turn，任务退出仍由 Host 负责。

[启动示例与授权边界](../../../apps/server/README.md#native-expert-text) · [签名与双装配验证](../storage/tests/integration/native-expert-turn-sqlite.test.ts)

### 原专家任务的签名查询

启用独立查询许可时，`signedRead` 为 Host 注册 `get_expert_task`。[控制器](src/factories/expert-task-control.ts)在同一读视图校验原接纳、审批消费、派发及首次 Task 句柄，核对发送和查询两种授权。仅启用查询时，首次显式刷新为原绑定关联独立的 `native-expert-task-read` 线程。用绑定版本和前次接纳序号构造幂等请求键，交给 Core 的 ToolTask 入口执行。并发、陈旧版本、未结算查询和远端终态拒绝新派发。

[读取线程](src/factories/expert-task-reader.ts)只在受信接纳期间提供任务、专家、原线程和绑定版本四项引用。没有模型、工作区或委派权限。[任务工厂](src/factories/expert-tasks.ts)复用 ToolExecutor、活动派发占用及 A2A Client，取凭据后重查绑定和派发许可。[观察核验](src/factories/expert-task-evidence.ts)按查询线程、原接纳、工具占用、投影和实际输出读取最近一次成功结果。失败不覆盖上次观察，重连不重发，Host 拥有已接纳的执行。[双装配验证](../storage/tests/integration/native-expert-task-sqlite.test.ts)

### 原专家任务的签名取消

[签名控制器](src/factories/expert-task-control.ts)只在注入 `signedCancel` 后注册取消接纳与审批答复。原发送权限和独立取消权限缺一不可。按 Host 代、Profile、主体和本地任务句柄互斥，接纳后由同一 `native-expert-task-control` 线程的活跃槽和原请求键防重。查询和取消共用比较前驱，各取自己的授权、凭据和执行时限。专用取消键由动作、私有绑定版本和前驱生成。

[审批核验](src/factories/expert-task-evidence.ts)在答复事务内复查原任务，审批只可作用于同一管理版本及实际调用。原审批关闭后可凭关闭身份核对。批准后的派发仍需当前目录、路由、网络与凭据许可，执行中断或响应不可信时不自动重发。只在确认未派发且任务尚未终结时允许用户重新确认并申请新审批。若查不到原主体的调用记录，还须核对原执行确实在创建调用前结算，防止索引损坏被误判为未派发。取消结果与查询结果分别取证，以最近成功观察确定远端状态。没有模型、委派或工作区权限，静态和 Cordis 共用同一工厂。 [启动许可](../../../apps/server/README.md#native-expert-task-cancel)

## A2A 专家目录与接纳

Host 以 `createExpertCatalog()` 注入 Profile 发布许可、发现网络与认证、逐项读取授权。将与 Core 共用的 Registry、ScopeRegistry 和时钟传给 `bindExpertCatalog()`，把结果交给 `bootstrap.experts`，并用同一绑定包装 Native Loop 的 `resolveTurnSetup`。Tool Policy 按 `harness-a2a-expert` 原资源发放逐项授予。Host 启动后可显式刷新，关闭时由 Boot 中止并排空原发现操作。 [装配](src/factories/expert-catalog.ts) · [目录](../experts/README.md)

[bindExpertCatalog](src/factories/expert-catalog.ts) 向 [Native Host](../../../apps/server/src/harness/native-agent-list.ts) 提供本代目录的 `readDirectory`。静态与 Cordis 共用该实现、原注册表与关闭流程。签名查询不创建第二份目录，没有装配专家时仍可列出已就绪的内置根入口。

同一工厂的 `readSkills` 先核对原引用仍在可见目录中，再用 [ExpertCatalog.describe](../experts/src/registry/catalog.ts) 读取已校验的技能。只复制名称、说明和标签，附上原引用与目录修订号。排队交付时再次核对关闭状态、原引用可读性和目录快照。此路径不解析任务路由，不触发发现，也不修改模型的工具注册。

[正式产品](../../../apps/server/src/harness/native-product-bootstrap.ts)按配置传入同一 `bootstrap.experts`。[Core 装配](src/core-bootstrap.ts)取得 SQLite 写入权后，将原持久化端口交给可选的 `restoreSettings`，在签名握手能启动发现前恢复本 Profile 的原配置行。目录读取、启停和重新发现分别核权。Browser Preset 的接纳范围不能捕获专家引用。仅独立授权的专家根任务可使用产品的 `expertTasks`。私有管道断开后撤销发现的存活信号，沿用 `stop` 和 `drain` 在释放 SQLite 前等待原发现请求实际退出。

## Core 启停装配

DeepSeek 冒烟通过现有 Driver 工厂注入显式配置的 `ModelService`。静态和 Cordis 共用可信 Profile、单路 Adapter、真实 Native Loop 和只读计数工具。原 Boot 负责关闭，模型监督等本次 HTTP 流退出后归还准备句柄。 [Models 装配](../models/README.md) · [双装配验证](../storage/tests/integration/deepseek-provider-sqlite.test.ts)

从 `@browseros/harness-boot/core-bootstrap` 导入 `createCoreBootstrap()`。工厂取得 SQLite 写入资格并使用 Core 的公共投影版本。Core、PolicyService 和工具账本借用同一个持久化实例，准备、派发和事件时间共用 Host 时钟。

基础装配直接提供实际 Driver 列表。Core 注册表校验并捕获描述，Boot 将描述随就绪服务提供给 WebSocket。启用工具时，Host 提供 Registry、`readCurrent`、工具资源及动作解析、`notifyApproval`、账本访问范围和占用事务内的 owner 与预算校验。Boot 向 Driver 工厂提供统一 ToolExecutor、同一 SQLite 持久化端口、本 Host 的观察面和可选的步骤 Hook。NativeLoopDriver 将观察面传给模型账本，Host 注入 Model、Context、可选的 Compaction 及每轮固定设置。Driver 在 `DriverRun.finished` 确认本轮模型和工具活动退出。SQLite 的关闭权由 Boot 持有。Host 可使用既有的 `waitForApproval` 注入服务。 [NativeLoopDriver](../core/README.md#nativeloopdriver)

静态和 Cordis 装配共用 `CoreBootstrapOptions.observability`。Boot 的 `readStats()` 可读取独立丢弃计数。Core、插件与 SQLite 正常关闭后，Boot 在 `stopped.diagnostics` 报告诊断排空结果，支持到期后再次等待同一后端关闭。[本地诊断选项与生命周期](../observability/README.md)

工厂返回后，由 Host 调用 `start()`。可信启动检查借用同一 SQLite 端口，验证资格和恢复工作完成后开放 Core 门面。构造失败时工厂关闭已取得的 SQLite。启动检查失败时，Core 停止其入口，Host 通过原句柄调用 `shutdown()` 完成收尾。关闭期限约束 Core 的本次排空等待。未确认排空时保留原 SQLite 实例与写入资格，可再次调用关闭。确认排空后由 Storage 等待自身事务退出并释放写入资格。

产品 Host 提供资源 owner 的规则与授予读面、可信接纳预算、经过鉴权的审批通知路由，以及可信恢复工作集。

Host 可按本次 hostEpoch 创建 ScopeRegistry，将它传给 `core.scopeRegistry`。TurnController 负责登记和撤销，Host 的 `readCurrent` 可在准备与派发阶段共享该表核对 Turn 的资源作用域。 [Core 作用域生命周期](../core/README.md#运行时作用域注册表)

[原执行定位工厂](src/factories/thread-turn-read.ts) 由两种装配共用，在同一授权读视图内检查根 Thread、主体和上界。仅在 Host 就绪时可借用。

## 产品 Host 启停与就绪

从 `@browseros/harness-boot/lifecycle/host-lifecycle` 导入 `createHostLifecycle({ bootstrap, controlPlane, startupRollbackTimeoutMs, composition, plugins })`。`composition` 默认 `static`，设为 `cordis` 时调用插件装配，`plugins` 提供上述可选扩展。选择在构造时固定，每次 Host 只取得一套 Core 与 SQLite 句柄。`start()` 先等待 Core 启动检查和恢复，再调用 `controlPlane.start({ signal, getServices })`。传输完成绑定后，`phase()` 才返回 `ready`。这个状态可用于控制面就绪探测，进程存活与浏览器连接各有独立探测。

只需要静态装配的编译入口从 `@browseros/harness-boot/lifecycle/static-host-lifecycle` 导入 `createStaticHostLifecycle()`。静态入口和组合入口通过同一个 `createHostRuntime()` 接管 Boot 的启停、回滚及传输排空。现有 WebSocket 对控制面类型的引用是类型导入。 [静态入口](src/lifecycle/static-host-lifecycle.ts) · [共享生命周期](src/lifecycle/host-runtime.ts)

传输负责鉴权、挂载与跟踪在途请求。每次接纳 RPC、订阅或审批答复时调用 `getServices()`。返回 `null` 时拒绝接纳，返回句柄时可向当前 Core 门面或审批服务转发。挂载完成即可返回，接纳随后由就绪状态开放。

`shutdown({ signal, deadlineAt })` 同步撤销就绪并请求 Core 停止，然后通知挂载取消。它等待原挂载退出，再关闭传输并等在途请求退出。传输的 `close()` 支持回收部分挂载和重试失败的关闭。Host 调用原 Boot 的 `shutdown()` 核对 Core 排空，Cordis 装配随后释放插件，再由 Storage 排空事务并释放 SQLite 写入资格。传输、Core 和插件等待接受每次调用的独立取消与期限。等待未完成时保留原资源，再次调用 `shutdown()` 可以继续核对。

启动失败使用从失败时开始计算的 `startupRollbackTimeoutMs` 执行同一关闭顺序。回滚成功时 `start()` 抛出原错误，回滚未确认时同时保留启动与回滚问题。已停止的 Host 重新启动需要创建新实例。独立 Bun WebSocket 绑定已通过该入口接线。 [App Server](../app-server/README.md)

## 可信本地委派

静态和 Cordis 的 `CoreBootstrap` 提供 `admitLocalDelegation` 和 `reconcileLocalDelegation` 给可信 Host 装配。前者要求来自实际已进入工具体的 intent，后者按当前父子权限读取原关联。两种装配共用 Core 和同一个 SQLite owner。 [内部命令](../core/README.md#本地委派接纳与提交核对)

产品装配在拥有 Preset 和完整 ToolRegistry 的 Host 显式配置 `bootstrap.delegateAgent`，提供子预算 `budget` 和可选 `timeoutMs`。工具按原当前策略申请 `write` 授权。静态工厂直接登记，Cordis 在 Core Fiber 上复用同一工具注册绑定。Native Loop 只在当前主体具备根委派条件时考虑该工具，最终描述与派发引用仍经过 Preset 交集。停机先排空 Core，再撤销工具注册并释放 SQLite。 [装配工厂](src/factories/delegate-agent.ts) · [联调](../storage/tests/integration/delegate-agent-sqlite.test.ts)

## 启动恢复

Host 从 `@browseros/harness-boot/lifecycle/startup-recovery` 导入 `createBootStartupRecovery()`，将返回句柄的 `checkStartup` 传给 `core.checkStartup`，并保留该句柄供核对。Boot 取得 SQLite 写入资格后，通过 `scanStartupTurns` 按页发现数据库内的非终态 Turn。定位包含 Profile、Thread、Turn 和原 clientRequestId。Host 用 `resolveScope(target, context)` 解析每项的当前写权限。Boot 通过授权仓储读取原接纳并校对 Turn，Host 在 `verifyRecovery` 确认旧执行与外部资源已经退出，以及工具等领域的原证据已保存。Host 交接仍由 Storage 的 `verifyPreviousHost` 核验。

启动检查先分页捕获最多 `maxTargets` 个定位，超限时停止启动并保留原事实。Boot 使用 Core 的单目标恢复顺序核对。自定义检查返回后，Bootstrap 也检查库内是否仍有非终态 Turn，有遗漏即拒绝开放门面。Core 恢复核对支持根及本地委派 Turn。通过原父调用核对两条流，再优先恢复遗留子 Turn，以便父结束前确认子资源退出。成功恢复或已终态的目标允许继续。受阻时启动失败。恢复提交未确认时，门面保持关闭，启动任务持有 Core 的 `wait()` 屏障。Host 用 `pending()` 找到原批次，携带新授权范围及独立信号调用 `reconcile()`。确认原批次后，原启动尝试以失败结束，Host 在新实例中重新核对启动资格。停止会结束后续目标处理，原写入和核对继续由当前 owner 等待完成。原工具占用、私有调用和观察记录继续供授权查询，恢复只写入原 Turn 的中断事实。

## 派发占用核验

Host 将 `createVerifyDispatchClaim(scopes)` 返回的方法传给 `tools.ledger.verifyDispatchClaim`。同一 `scopes` 也传给 `core.scopeRegistry`。核验先查原 Turn 的现行执行实例，再借用写事务读取原接纳记录，核对主体、授权范围、预算账户和限额。异步读操作完成后再次确认同一份 ScopeRegistry 登记。

SQLite 按 Profile 与原预算账户统计持久占用，统计包含本次暂存占用。额度耗尽或归属失配时，原事务回滚。已提交的占用继续计入预算，供重启及未知结果核对。子工具占用还检查原父活跃槽位、持久关联及同一父作用域，根账户和子额度分别核对。最终派发策略仍由 PolicyService 复核。 [SQLite 工具调用仓储](../storage/README.md#私有工具调用仓储)

## 审批通知与等待

配置 `tools.notifyApproval(pending)` 时，Boot 使用同一 SQLite 账本装配等待和答复。通知回调按 Profile 和 Thread 路由脱敏的 `PendingApproval`，同步完成入队并返回 `undefined`。App Server 通过持久事件接收待审请求。Host 就绪后发布类型化的 `respondApproval`，先经 CallerAccess 逐次授权，再调用原审批等待器及账本。账本在确认回滚后提供审批过期、目标已失效或与首个决定冲突的原因。同答案重发返回原凭据。提交不确定按现有业务错误报告。

Executor 确认审批请求提交后，把原意图绑定的内部主体和取消信号交给等待服务。等待服务先登记唤醒句柄，再读 SQLite。若账本已有决定，直接核对并返回。若仍待审，通知一次。答复提交、幂等读到原答复或提交确认丢失时，只唤醒原等待者重新读账本。等待服务在取消或到期时清理登记，等待已经开始的账本读取退出。Executor 继续在事务内消费一次性批准，并在派发前复核策略。

## 权威工具策略读取

普通根 Turn 可使用 `createThreadToolPolicyOwner()` 作为 `readOwnerPolicy` 的实际来源。Host 保留授予与撤销权，在 Turn 登记后，根据可信执行上下文为本 Thread 显式签发 `harness.thread.read`。查询核对同一登记、主体、授权范围、最终效果和资源 ID，并返回授予版本及 Host 配置的脱敏审批规则。每次签发生成独立版本。撤权后后续读取立即拒绝，重新授予也会使先前提交的派发版本失效。授予随本次 Host 和本次登记存活，重启或重注册需要重新签发。

```ts
import { createThreadToolPolicyOwner } from '@browseros/harness-boot/factories/thread-tool-policy-owner'

const owner = createThreadToolPolicyOwner({ hostEpoch, scopes, now })
const readCurrent = createReadCurrentToolPolicy({
  hostEpoch,
  scopes,
  now,
  readOwnerPolicy: owner.readOwnerPolicy,
})
```

Host 将 `scopes` 传给 `core.scopeRegistry`，将 `readCurrent` 传给 `tools.readCurrent`。可信执行入口在作用域登记后用 `owner.grant(target, options)` 签发，并持有返回的撤销句柄。`options.scopeId` 取自该执行的授权范围。工具通过统一 Executor 请求读取本 Thread，使用 `harness.thread` 与实际 Thread ID 描述目标。

普通根 Turn 使用 `createReadCurrentToolPolicy()`。Host 把同一 ScopeRegistry 同时传给 Core 和查询工厂。准备和派发各调用一次 `readOwnerPolicy(live, request)`，由资源 owner 按当前登记及最终动作核验授权范围，一次返回匹配调用的绑定、当前策略版本、能力与效果限制、具体资源授予和脱敏审批要求。相关规则变化由资源 owner 更新版本。查询捕获回执，然后按对象身份复核原始登记。读操作在途发生撤销、同名重注册、取消或超期时返回 `null`。委派和独立 MCP 由各自的权威来源核对。

### 无 Thread 的外部 MCP

Host 配置 `tools.externalMcp` 后，在 `boot.start()` 成功后向可信连接适配器提供 `boot.externalMcp`。两种装配使用同一工厂。Host 的 `authorize(caller, operation)` 从已认证连接解析 Profile、主体、客户端、独立预算、期限、资源范围和容量。执行和审计分别授权。Host 的 `readCurrent` 为准备与最终派发提供当前策略，`verifyDispatchClaim` 在写事务中确认账户及授权。Storage 的 `resolveAccess` 从同一权威范围返回匹配客户端的 `mcp-audit` 授予。 [入口及契约](src/factories/external-mcp-tool-access.ts) · [装配](src/core-bootstrap.ts)

`execute(caller, { tool, arguments, signal })` 分配 `auditId` 和 `invocationId`，并返回既有 ToolExecutor 的 `run`。句柄在持久接纳前即可取得，接纳结果由运行事件报告。重连后用 `read(caller, auditId, signal, revision?)` 核对原调用。需要人工审批时在派发前拒绝。Host 停止接纳时中断独立调用，等待原 `run.finished` 后再释放插件及 SQLite。限时等待可返回 `incomplete`，后续关闭继续等待同一任务。生产 HTTP/stdio 适配器属于传输接入阶段。 [双装配与硬退出测试](../storage/tests/integration/external-mcp-audit-sqlite.test.ts)

```ts
import { createReadCurrentToolPolicy } from '@browseros/harness-boot/factories/read-current-tool-policy'

const readCurrent = createReadCurrentToolPolicy({
  hostEpoch,
  scopes,
  now: clock.now.bind(clock),
  readOwnerPolicy: resourceOwner.readToolPolicy.bind(resourceOwner),
})
// 将 scopes 传入 core.scopeRegistry，将 readCurrent 传入 tools.readCurrent。
```

`createResolveToolPolicy()` 借用当前 Host 的时钟和 `readCurrent`。该查询按同一次读面返回实际调用、当前规则版本、作用域及祖先、资源拥有者给出的授予和针对最终动作的脱敏审批规则。Host 权威负责验证主体和执行仍有效，以及委派来自真实父工具调用。相关规则、归属或授予改变时由权威更新版本。

准备和派发各自调用权威查询。适配器重新捕获 Core 的最终 intent，并核对请求中的 Host、主体、执行、授权范围和资源范围。它按权威父指针遍历到根，任一父记录缺失、循环、跨 Profile 或失效都会阻断。祖先可以属于同 Profile 内另一主体，权限仍参与 Core 的逐层取交。异步读取完成后重新检查取消和时间，只返回同一资源作用域内仍有效的明确资源授予。

返回值复用 `CurrentToolPolicy`。它保留每层限制，按最早期限汇总针对同一动作的审批要求。Core 继续负责工具能力、效果和资源权限的最终策略判定，并在实际派发前核对已提交授权和审批消费。拒绝或无法验证时返回 `null`。

## 源码复用

- 插件装配直接复用本仓库 `createCoreBootstrap()`、Cordis 的静态预检及 `startPluginRuntime()`；`shutdown-task.ts` 从原 Host 关闭观察器提取，服务于控制面与插件两个真实消费者。新增内容为 Core 薄插件、装配选择和排空后的释放接线。查阅 DeepSeek `packages/boot/app-boot/src/index.ts` 的根 Fiber 回滚，以及 Codex `codex-rs/core-plugins/src/loader.rs` 的插件加载边界；其 Profile/环境 Loader、热更新或 Rust 市场安装逻辑不符合这里的可信静态目录，未移植。实际 Context/Fiber 运行代码沿用已固定的 DeepSeek Cordis。[来源记录](../cordis/README.md#复用依据)

- Host 启停直接复用 `createCoreBootstrap()`、Core 的 `stop()` / `shutdown()` 和已有启动检查。Codex `67f0994b53` 的 `ShutdownState::on_signal()` 先封闭 Turn 接纳，再等待进入中的工作，连接清理结束后才关闭线程。该路径使用 Rust 锁、Tokio 和连接任务队列，Boot 采用同一停止次序，通过就绪读面关闭传输接纳。DeepSeek Harness `47f943859b` 的 `boot()` 在挂载失败时释放根 Fiber，写入协调器借助 Cordis 逆序撤销接纳、排空并释放后端。Boot 通过显式传输句柄回收部分挂载，复用现有 Bun SQLite owner 保存未确认的关闭。 [Codex 停止接纳](../../../../../../codex/codex-rs/app-server/src/lib.rs#L266) · [Codex 连接清理](../../../../../../codex/codex-rs/app-server/src/lib.rs#L1365) · [DeepSeek Boot 回滚](../../../../../../deepseek-harness/packages/boot/app-boot/src/index.ts#L757) · [DeepSeek 写入关闭](../../../../../../deepseek-harness/packages/session/session-persistence/src/coordinator.ts#L1086)
- 启动恢复直接复用 Core 的 `recoverTurn()`、`wait()` 和 `reconcile()`，使用既有 Boot 门禁及 SQLite Host 交接。Codex 的 `start_recovery()` 消费旧 daemon 交接名单，再通过内部线程恢复路径逐项处理。它使用 Rust/Tokio 在后台恢复运行时。DeepSeek 的 `prepareCore()` 与 `commitPrepared()` 校验已保存会话和原版本，保留已确认前缀并耐久提交收尾。该实现依赖 Cordis Session 与合成消息契约。Harness 采用同一批次核对和保留原证据的职责，按持久 Turn 中断来决定 Boot 是否可以开放。 [Codex daemon 恢复](../../../../../../codex/codex-rs/app-server/src/daemon_thread_recovery.rs#L32) · [DeepSeek 持久恢复](../../../../../../deepseek-harness/packages/session/session-persistence/src/coordinator.ts#L891) · [Core 恢复](../core/src/recovery/startup-recovery.ts)

- 派发核验直接复用 ScopeRegistry、原接纳点查与工具账本的排他占用。Codex 的 `InvocationReservation.reserve()` 保留原 Turn/调用身份，`with_live_invocation()` 核对原执行仍活跃。DeepSeek 的 `runGroup()` 在补充并发槽位前核对并行上限和取消。两者分别依赖进程内 Session/弱引用和 Cordis/AgentLoop，其预留与并发计数用于对照职责。这里使用持久占用约束同一预算账户的累计次数。 [Codex 活跃调用](../../../../../../codex/codex-rs/core/src/agent/host/invocation.rs#L107) · [DeepSeek 工具调度](../../../../../../deepseek-harness/packages/core/agent-loop/src/tool-calls.ts#L112)

- 审批等待直接复用 SQLite 请求与答复事务、Core 的决定回执校验和 Executor 的绝对期限信号。Codex 在发出请求前登记单次答复句柄，并按活跃 Turn 和审批 ID 取出答复。这里的内存句柄只触发重读，决定由 SQLite 持有。DeepSeek `ApprovalService.decide()` 在取消或收到答复后解除监听，并隔离晚到结果。这里采用相同的监听清理顺序，等待在途账本读取收尾，产品通知通过同步入队回调发布。Codex 对应实现依赖 Rust Tokio，DeepSeek 答复器依赖 Cordis waterfall 和 Session 事件日志。 [Codex 请求登记](../../../../../../codex/codex-rs/core/src/session/mod.rs#L3157) · [Codex 答复路由](../../../../../../codex/codex-rs/core/src/session/mod.rs#L3683) · [DeepSeek 审批服务](../../../../../../deepseek-harness/packages/interaction/user-approval/src/index.ts#L304)

- Thread 授予直接复用 ScopeRegistry 的单次登记对象、Core 的动作绑定与审批捕获。撤销沿用本仓库 `BrowserMcpModule.createLease()` 的精确记录比较。该模块的租约作用于 conversation 和 MCP 传输，Thread 授予使用 Host、Profile、主体、执行及资源作用域。Codex 的 `RequestPermissionsHandler` 将授权请求送往已选定的执行环境，DeepSeek 的 `AclWriteGrant` 将授予和释放交给实际 Windows DACL owner。当前实现采用相同的 owner 职责，使用 Harness 的 Thread 读权限。 [BrowserOS 租约](../../../apps/server/src/api/services/mcp/browser-mcp-module.ts#L106) · [Codex 请求权限](../../../../../../codex/codex-rs/core/src/tools/handlers/request_permissions.rs#L103) · [DeepSeek ACL 授予](../../../../../../deepseek-harness/packages/sandbox/sandbox-windows-acl/src/grant.ts)

- 根 Turn 查询直接复用 ScopeRegistry 的执行身份与登记对象、Core 的 intent、绑定、限制与审批捕获，并与既有装配适配器共享请求校验。对照 Codex `67f0994b53` 的 `with_live_invocation()` 和 `ExecPolicyManager.current()`，保留等待时复核存活、每次读取当前规则的职责。DeepSeek Harness `47f943859b` 的 `ScopedLayers.peek()` 按精确作用域读取而且查询不创建登记。这里用既有 ScopeRegistry 返回的冻结对象标识单次登记，并核对资源 owner 的动作绑定。 [Core ScopeRegistry](../core/src/scopes/scope-registry.ts) · [Codex 活跃调用](../../../../../../codex/codex-rs/core/src/agent/host/invocation.rs#L253) · [Codex 当前规则](../../../../../../codex/codex-rs/core/src/exec_policy.rs#L328) · [DeepSeek 精确作用域读取](../../../../../../deepseek-harness/packages/core/scope/src/store.ts#L180)

- 直接复用本项目 `createSqliteStorage()`、Core 公共投影、`createHarnessCore()`、Core 关闭协调、`createToolExecutionLedger()`、`createPolicyService()` 和 `createToolExecutor()`。Boot 新增的是依赖组合与 SQLite 关闭顺序，权限判定、审批事务和 Driver 监督沿用原实现。集成测试复用 Storage 的 SQLite/Core 夹具。 [Storage 工厂](../storage/src/create-sqlite-storage.ts) · [Core 工厂](../core/src/create-harness-core.ts) · [Core 关闭协调](../core/src/core-owner.ts) · [工具账本](../core/src/persistence/tool-execution-ledger.ts) · [统一 Executor](../core/src/tools/tool-executor.ts)
- Codex `67f0994b53` 的 `StateRuntime::init_inner()` 在后续初始化失败时回收已打开的 SQL 池，`close()` 先收尾自有 worker。 `shutdown_all_threads_bounded()` 在等待到期后保留待确认线程。Boot 采用其初始化回滚和保留原 owner 的顺序，由 Bun SQLite 与现有 Core 关闭协调器完成，Codex 对应实现依赖 Rust、Tokio 和 sqlx。 [状态运行时](../../../../../../codex/codex-rs/state/src/runtime.rs#L135) · [线程关闭](../../../../../../codex/codex-rs/core/src/thread_manager.rs#L1580)
- DeepSeek Harness `47f943859b` 的 `boot()` 在挂载失败后释放根 Fiber，Session 写入协调器在撤下接纳监听后排空写入并关闭后端。Boot 对应处理构造回滚、停止 Core 与关闭 SQLite。上游生命周期绑定 Cordis Fiber 和 Session 写入链，当前组合使用 Core 的 `start()`、`shutdown()` 和独立的 Storage owner。 [DeepSeek Boot](../../../../../../deepseek-harness/packages/boot/app-boot/src/index.ts#L757) · [持久化协调器](../../../../../../deepseek-harness/packages/session/session-persistence/src/coordinator.ts#L1086)
- 直接复用 Core 的 intent、策略绑定、限额和审批规则捕获，以及 protocol 的 JSON 校验。通过新增的窄入口 `@browseros/harness-core/policy/policy-service` 共用这些函数。 [Core 策略](../core/src/policy/policy-service.ts) · [协议 JSON 校验](../protocol/src/rpc/schema.ts)
- DeepSeek Harness `47f943859b` 的 `scopeChainOf()` 沿权威父链读取祖先，`ScopedLayers.chainLayers()` 从各层组合约束。这里适配逐层查找，由已读出的稳定 Scope ID 定位，并在读取时拒绝缺失、循环及错误归属。DeepSeek 的 WeakMap 对象身份、Cordis Context 和注册覆盖语义属于其进程内作用域。 [祖先链](../../../../../../deepseek-harness/packages/core/scope/src/index.ts) · [Scope 层](../../../../../../deepseek-harness/packages/core/scope/src/store.ts)
- Codex `67f0994b53` 的 `tool_invocation()` 用当前 Turn 和调用关联检查 live owner，`ExecPolicyManager.current()` 每次取当前规则；文件与网络权限的交集以已物化的执行资源为前提。这里采用当前拥有者、版本和具体资源查验。上游依赖 Rust Session、CancellationToken、ArcSwap 及平台沙箱。 [调用定位](../../../../../../codex/codex-rs/core/src/agent/host/invocation.rs) · [当前策略](../../../../../../codex/codex-rs/core/src/exec_policy.rs) · [权限交集](../../../../../../codex/codex-rs/protocol/src/permission_profile_intersection.rs)
- 旧 Server 的 `BrowserMcpModule` 按 conversation token 管理传输租约，浏览器只读守卫读工具注解。新装配需要 Harness 的 Profile、实际执行、委派及策略版本。这两个旧入口用于核对行为。 [浏览器租约](../../../apps/server/src/api/services/mcp/browser-mcp-module.ts) · [只读守卫](../../../apps/server/src/api/services/mcp/guards/read-only.ts)

启用 Jobs 后，静态和 Cordis 使用同一个 Boot 工厂接入 Workflow 和 Goal。`HostLifecycle.goals` 只在就绪期向可信 Host 开放，关闭时与 Jobs 一同收齐在途操作。`HostLifecycle.plans` 在同一屏障内发布，确认时借用 Workflow 的事务入口和原 Jobs 编排端口。两种装配借用原 Core owner 核对本 Host 的编排接纳与结算。启动先核对上一 Host 的遗留 Turn，关闭等待当前 Core 收尾后再释放 SQLite。模型目录、有目录的 Preset 装配和默认接纳解析继续走原工厂。 [Jobs 装配](src/factories/jobs.ts) · [Core 装配](src/core-bootstrap.ts)

启用 `bootstrap.interaction` 时，Host 提供与 Core 共用的执行作用域注册表、根 Native Loop 提问授权和读答访问解析器。Boot 复用实际工具注册、派发核销和原 Turn 装配。`HostLifecycle.interaction` 只在就绪期接受可信调用，关闭时中止等待并排空在途调用。 [工厂](src/factories/interaction.ts) · [Interaction](../interaction/README.md)

## 验证

运行 `bun run --filter @browseros/harness-boot typecheck` 和 `bun run --filter @browseros/harness-boot test`。权威读面由测试控制。真实 SQLite 装配用例验证启动门禁、失败回收、关闭排空、换 Host 重开、越界资源与撤权和策略换版时工具零调用，以及审批决定的持久读取和一次性消费。

Host 生命周期用例使用测试传输与真实 Core、SQLite，覆盖启动就绪、停止时撤销接纳、挂载失败回滚、挂载期间取消与超时、重试、在途 Driver 工具退出及 SQLite 写入资格释放。

上述 Core Bootstrap 用例全部在 `static`、`cordis` 下运行。同样参数化 [Native Loop SQLite/WS 联调](../storage/tests/integration/native-loop-sqlite.test.ts) 和新进程启动恢复。`composition-equivalence.test.ts` 对比同 fixtures 的 RPC、事件顺序和 seq、历史投影、审批与取消、模型次数及工具结果；只按一致映射规范化时间、随机 UUID 及由模型请求 UUID 派生的 invocationId，保留引用关系、参数摘要和业务内容。Cordis 路径的 Fake Tool 通过真实插件登记并交给同一 Executor，关闭后核对注册撤销。

Windows 使用 `bun run test:harness:c6` 验收独立静态产物。`bun run test:harness:composition:windows` 分别编译并核对静态和 Cordis 两个 exe。验证器检查依赖图并在各自临时目录启动产物。两个正式 Client 执行相同的审批及工具调用脚本，比较持久事件、投影、模型/工具次数与观察回执。Cordis 路径由 Fiber 注册并在关闭时撤销工具及 Turn 观察者，两种路径均核对端口重绑和 SQLite 写入资格交接。 [编译验收命令](../../../apps/server/README.md#c6-windows-编译验收)

Codex `67f0994b53` 的进程入口与运行时分离，WebSocket 夹具直接启动独立产物并等待就绪地址。DeepSeek Harness `47f943859b` 的客户端打包门禁区分运行时依赖，其进程关闭器在期限到达时强制退出。这里分别采用独立产物和依赖图证据，继续由原 Host 保留尚未确认退出的资源。运行代码提取自本仓库，Bun 元数据检查沿用仓库已有构建脚本的做法。 [Codex 进程夹具](../../../../../../codex/codex-rs/app-server/tests/common/local_websocket_exec_server.rs#L27) · [DeepSeek 依赖门禁](../../../../../../deepseek-harness/packages/client/tsdown.client.ts#L215) · [DeepSeek 进程关闭](../../../../../../deepseek-harness/apps/cli/src/process-shutdown.ts#L22) · [Bun 构建实践](../../../scripts/a2a/build-client.ts#L16)

2026-11-28，`bun run test:harness` 通过 10 个包的类型检查与 3,372 项测试。新增/扩展证据包括 52 项双装配 Core Bootstrap 测试、14 项双装配 Native Loop 联调、两种新进程恢复，以及 5 项插件生命周期与行为对比测试。

同日工具 Hook 接线后，根 Harness 增至 3,391 项通过，10 个包类型检查通过。新增 19 项覆盖固定集合、作用域、顺序、取消/超时、变换后授权及审批、只读观察失败隔离、观察容量、历史读取和卸载/启动回滚；Windows 双装配独立 Host 验收再次通过。

### 工作区结果预览

产品装配传入固定工具引用、专用 Thread 判定和当前授予校验。就绪的可信 Host 借用 Boot 的读取函数。结果查询及关闭共用本次 SQLite owner。 [查询工厂](src/factories/workspace-read-result.ts)

## 普通原生对话的模型与预设

[preset-directory](src/factories/preset-directory.ts) 先按零工具对话根定义限制可见性，再与 ModelCatalog 取交集。显式选择按当前版本解析，仍由原模型目录执行精确授权。两种装配共用接纳与重放。

## 原生技能查看与原文件授权

`createSkillDirectory` 创建仅供查看的目录，按真实文件身份核验。`bindServiceCatalog` 统一装配启停、读取与无数据观察。失效先提醒清除，重建完成后再核对。目录和正文分别核验只读范围、原主体、策略版本与 Host。交付前对名称、摘要和正文处理常见授权字段、绝对位置和私钥块，正文按转义后 JSON 字节计量。失败保留仍有效的原版，退出等待任务释放。

## 出站 MCP 目录和显式发现

`createMcpDirectory` 在独立的发现作用域注册受信 Server，调用 `createOutboundMcpTools().addServer`。通过返回句柄 `inspect` 核对当前连接、凭据、已发布注册及公开名称。接受的发现由 Host 结算，收起页面只撤下观察。撤权停止连接和候选，退出等待 HTTP 释放。

## Jobs 任务中心

[后台绑定](src/factories/background-control.ts) 对连接、主体、Host 代和异步交付分别核权。[Job 目录](src/factories/job-directory.ts) 关联真实接纳、Turn 及独立事件序号。先建立提交监听再检查基线。配置后台产品时不自动启用 Goal 和 Plan。

## 工作流执行与节点详情

[模板](src/factories/workflow-template.ts) 分开绑定授权模板摘要和含原输入的规范实例版本，拒绝同键异参及失效模板。[目录](src/factories/workflow-directory.ts) 与 [证据](src/factories/workflow-evidence.ts) 在一致读视图核对原运行、父任务、节点执行、检查点和工具派发。共用后台提交观察。

## 执行诊断、上下文与签名下载

[签名检查](src/factories/inspection.ts)在每条认证连接持有一组独立的[下载引用](src/factories/inspection-artifact.ts)。[原执行核验](src/factories/inspection-target.ts)限定根 Thread，后台执行经原 Job 或 Workflow 检查点复核。授权前后以及写出前都检查。原始执行的诊断窗口独立于固定历史快照。签名模式不暴露通用 Runtime 或 HTTP 产物读取。静态和 Cordis 复用同一工厂。

## 原执行驱动、配置和子委派

`bindAgentExecutionRead` 复用原根授权、原 Turn 与活动槽一致性检查，并核对 Agent、驱动和持久水位。ACP 能力必须匹配原单轮驱动，读取无需重新装配该进程。

## 变更记录

- 2026-12-22 PR-16 阶段 E 联合 静态与 Cordis 共用清单失败时的拒绝路径。 [验收记录](../../../GensideAI_Native_Harness_PR16_Stage_E_Acceptance.md)

- 2026-12-22 PR-16 第五十五片 复用委派归属核对，新增受控提纲结果和撤权通知。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-browser-page-outline)

- 2026-12-22 PR-16 第五十四片 共用启停和原命令核对，接入专家撤权与发布。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-client-plugins)

- 2026-12-22 PR-16 第五十三片 两种装配复用目录、事务、依赖检查和排空顺序。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-host-plugins)

- 2026-12-21 PR-16 第五十二片 复用现有诊断窗口和两类导出存储，增加原连接的用途与偏移核验。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-diagnostics)

- 2026-12-21 PR-16 第五十一片 接入受信定义、原请求定位和父子持久证据。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-workflow)

- 2026-12-21 PR-16 第五十片 静态和 Cordis 共用授权、队列和提示恢复逻辑。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-jobs)

- 2026-12-21 [阶段 C 联合验收](../../../GensideAI_Native_Harness_PR16_Stage_C_Acceptance.md) 验证目录、正文各自的撤权和交付门禁，以及两种服务共用观察时的独立生命周期。

- 2026-12-21 PR-16 第四十九片 两种装配均只从原接纳交付配置。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-agent-execution)

- 2026-12-21 PR-16 第四十八片 补齐出站目录发布、批次竞争和生命周期核对。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-mcp-inventory)

- 2026-12-21 PR-16 第四十七片 静态和 Cordis 共用技能查看来源。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-skill-directory)

- 2026-12-21 PR-16 第四十六片 分离配置可见与显式执行。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-chat-presets)

- 2026-12-21 PR-16 第四十二片 接入普通文本专用工厂、生命周期与双装配验收。 [阶段 B 验收](../../../GensideAI_Native_Harness_PR16_Stage_B_Acceptance.md)

- 2026-12-21 PR-16 第四十一片 按原接纳定位历史专家任务，分别核验首次回执、最近的有效查询和取消结算，复用受信任的本地结果视图。验证静态与 Cordis、签名双面板、两个 Renderer、撤权与断线重挂。历史操作没有新增外发。
- 2026-12-20 PR-16 第三十九片 从原生会话显式定位已离槽执行并核对网页摘要，已加载的助手正文只展示一次。定位、执行状态和原摘要独立授权。验证了 SQLite 连续任务、固定窗口、两页签名读取和重挂。
- 2026-12-20 PR-16 第三十四片接入原根执行的独立读取，复用[双装配签名入口](../storage/tests/integration/native-workspace-tool-task-sqlite.test.ts)并验证[读取中撤权与断线](../storage/tests/integration/native-thread-turn-read-sqlite.test.ts)。
- 2026-12-20 PR-16 第三十三片装配根会话目录观察。[并发与释放](../storage/tests/integration/native-thread-list-watch-sqlite.test.ts) · [两种装配的授权和撤权](../storage/tests/integration/native-workspace-tool-task-sqlite.test.ts)

- 2026-12-20 PR-16 第三十二片装配原根历史观察并与委派共用提交复查。[真实提交与轮转](../storage/tests/integration/native-thread-history-watch-sqlite.test.ts) · [双装配](../storage/tests/integration/native-workspace-tool-task-sqlite.test.ts) · [委派回归](tests/browser-turn-delegation-watch.test.ts)

- 2026-12-20 PR-16 第二十八片让签名查询和原请求取消共享管理执行，独立核验审批、调用结算与远端观察。[双装配与断线测试](../storage/tests/integration/native-expert-cancel-sqlite.test.ts)
- 2026-12-20 PR-16 第二十七片为静态和 Cordis 共用的任务工厂增加独立只读执行，隔离原调用与后续观察。[签名端到端](../storage/tests/acceptance/sidebar-expert-turn.ts)
- 2026-12-20 PR-16 第二十六片为单次专家任务装配受限工具和原调用核对，复用网页审批与证据校验。通过[双装配与模型工具隔离测试](../storage/tests/integration/native-browser-turn-control-sqlite.test.ts)。

- 2026-12-20 PR-16 第二十五片两种装配共用原版本技能投影与交付检查。通过[静态与 Cordis 双签名连接测试](../storage/tests/integration/native-expert-skills-sqlite.test.ts)。

- 2026-12-19 明确 Browser 授予与原审批查询未命中的返回值。静态和 Cordis 装配沿用同一归属检查，见[签名控制与 SQLite 回读](../storage/tests/integration/native-browser-turn-control-sqlite.test.ts)。

- 2026-12-19 PR-16 第二十一片为专家装配增加可选的启动恢复，沿用同一个 SQLite owner。通过[静态和 Cordis 重启、退出及重新发现测试](../storage/tests/integration/native-product-experts-sqlite.test.ts)。
- 2026-12-19 PR-16 第十八片复用现有工厂装配正式产品的只读专家目录。静态与 Cordis 分别核对[获准发现、连接和退出](../storage/tests/integration/native-product-experts-sqlite.test.ts)及[原工具与接纳](../storage/tests/integration/native-workspace-browser-coexistence-sqlite.test.ts)。
- 2026-12-19 PR-16 第十七片复用本代专家目录提供只读摘要。原工具、接纳和关闭顺序保持不变。通过[静态与 Cordis 签名连接验证](../storage/tests/integration/native-control-plane-sqlite.test.ts)。
- 2026-12-18 PR-16 第十五片接入父子线程提交监听，验证[安装间隔、并发唤醒、换权及关闭](tests/browser-turn-delegation-watch.test.ts)和[双装配原生 AX 进度](../storage/tests/integration/native-browser-turn-control-sqlite.test.ts)。
- 2026-12-18 PR-16 第十四片在双装配中接入委派详情与根正文的共用证据核对。未增加写入口、私有 IPC 或迁移。已验证[真实签名链路](../storage/tests/integration/native-browser-turn-control-sqlite.test.ts)和[证据冲突](../storage/tests/fixtures/browser-turn-evidence.ts)。

- 2026-12-17 PR-16 第十三片为静态和 Cordis 装配接入网页摘要原根取消。 [授权与控制名额](tests/browser-turn-interrupt.test.ts) · [原审批、撤权和子 AX 退出](../storage/tests/integration/native-browser-turn-control-sqlite.test.ts)

- 2026-12-17 向可信 Browser 入口提供 `readBrowserTurnAdmission`。双装配验证原授予撤销后的回读、查空、冲突及子线程拒绝。 [SQLite 联调](../storage/tests/integration/native-browser-turn-control-sqlite.test.ts)

- 2026-12-08 装配原 Browser 根 Turn 的只读网页摘要。双装配核对原 AX 成功后的根助手 Item、撤权后重查及拒绝、失败后的空摘要。 [双装配联调](../storage/tests/integration/native-browser-turn-control-sqlite.test.ts)
- 2026-12-08 扩展签名 Browser 审批答复装配以接收显式拒绝。静态和 Cordis 验证同决定返回原回执、不同决定冲突和拒绝零派发。 [双装配联调](../storage/tests/integration/native-browser-turn-control-sqlite.test.ts)
- 2026-12-08 增加原 Browser 审批的只读回执装配。双装配 SQLite 验证批准、拒绝、查无决定及撤权后读取。 [双装配联调](../storage/tests/integration/native-browser-turn-control-sqlite.test.ts)

- 2026-12-08 增加固定 Browser 审批答复装配。静态和 Cordis 联调核对原决定、并发同回执和撤权拒绝。 [双装配联调](../storage/tests/integration/native-browser-turn-control-sqlite.test.ts)

- 2026-12-08 静态和 Cordis 共用固定 Browser 审批读取工厂。双装配验证了换签名票读取同一审批、原授予撤回及零派发。 [双装配联调](../storage/tests/integration/native-browser-turn-control-sqlite.test.ts)

- 2026-12-07 原 Tab 资源引用随可信 Browser Turn 的根接纳传入 Browser 工厂，静态和 Cordis 使用相同校验。 [Browser 工厂](src/factories/browser.ts)

- 2026-12-05 就绪 Host 借出工作区原接纳查询。工厂在同一 SQLite 读视图内核对专用 Thread 和原接纳，再复核当前 Caller 授权。 [查询工厂](src/factories/workspace-read-admission.ts)

- 2026-12-05 显式 `workspaceReadResult` 装配从就绪 Host 借出可信查询。按当前 Caller 和同一 SQLite 读视图核对专用 Thread、原 Turn、已核销的固定工具和原工作区授予，并将同一授予的同步校验交给传输。 [查询工厂](src/factories/workspace-read-result.ts) · [Windows 双装配](../storage/tests/integration/native-workspace-tool-task-sqlite.test.ts)

- 2026-12-04 导出 `./lifecycle/host-runtime` 供独立 stdio 控制面复用生命周期类型。私有通道就绪后，EOF 或管道失败由 Host 原 shutdown 释放 Core 与 SQLite。 [Server 接线](../../../apps/server/src/harness/native-host.ts)

- 2026-12-03 可信 Host 发布 Plan 草稿、版本确认与取消。确认复用原 Workflow/Agent Job，关闭等待 Plan 请求排空。 [Plan](../plan/README.md)

- 2026-12-03 可信 Host 就绪后发布 Goal。Windows 静态与 Cordis exe 从该入口驱动原 Agent Job 并由独立连接核对判定与 SQLite owner 释放。 [Goal](../goal/README.md)

- 2026-12-03 将模型目录配置移至独立装配函数。Jobs/Workflow 的确认丢失恢复复用 Core 的关闭与 SQLite ownership 约定。 [Core](../core/README.md#编排-turn-的接纳收尾)

- 2026-12-02 接入显式启用的产品 `delegate_agent`。静态和 Cordis 共享前台执行、审批、子终态回传与恢复接线。

- 2026-12-02 共用 Preset 的根创建、内部委派和 Native Loop 装配。正式 Client 与真实 SQLite、SSE 验证精确版本、模型授权、撤销和工具交集。 [验证](../storage/tests/integration/preset-sqlite.test.ts)

- 2026-11-30 新增可选的 Skill 接纳与 Native Loop 接线。静态注册和 Cordis Fiber 使用同一工具适配及 SQLite 核销链路。

- 2026-11-30 接通可选模型目录、原 Caller 读权与可信接纳解析。静态和 Cordis 通过同一 WebSocket 查询和 Provider 换版验收。

- 2026-11-29 接入可选的受管子进程 owner。关闭先封闭进程接纳并请求取消，等待原任务排空后释放插件和 SQLite。[受管子进程](../subprocess/README.md)
- 2026-11-29 通过静态注册和 Cordis Fiber 注册验收工作区只读工具。两种装配共用 ScopeRegistry、资源策略和 ToolExecutor，Host 显式登记测试根。文件句柄随原工具生命周期关闭。 [文件契约](../fs/README.md) · [SQLite 双装配](../storage/tests/integration/workspace-read-sqlite.test.ts)
- 2026-11-29 支持 Host 注入共享 Sandbox。关闭先停止新租约并发出取消信号，Core 停止后继续排空原租约，再释放插件和 SQLite。限时等待可重试同一关闭任务。 [Sandbox](../sandbox/README.md)
- 2026-11-29 新增 Provider 凭据接线工厂，固定模型用途并复用 Turn 作用域登记判定当前执行。静态和 Cordis Provider 装配共用同一工厂。[凭据契约](../credentials/README.md) · [作用域回归](tests/resolve-model-credential.test.ts)
- 2026-11-29 接入可信 Base 声明与 Windows Cordis 实际贡献验收。沿用原 Core 工厂、工具注册、Hook 排空和 SQLite 关闭顺序。 [装配与复用记录](../bundle/README.md)
- 2026-11-29 分离 C6 静态与 Cordis 编译入口，共用原 Host 启停与回滚逻辑。新增实际产物依赖图核对和从临时目录独立运行的验证。 [C6 验证](../storage/tests/acceptance/verify-host.ts)
- 2026-11-29 复用现有 Boot 边界验证 DeepSeek 真实 HTTP/SSE 适配器。静态与 Cordis 各四项本地 SQLite 回归通过。 [验收](../storage/tests/integration/deepseek-provider-sqlite.test.ts)
- 2026-11-29 用两种装配验证 Turn 提交后通知和限时 shutdown，复用 Boot 的 `hooks.drain()`、插件和 SQLite 释放顺序。Windows x64 的两种独立 Host 均以退出码 0 结束，端口可重新绑定，SQLite 写入资格已释放。 [Hook 验收](../storage/tests/integration/turn-hooks-sqlite.test.ts) · [独立 Host 验收](../storage/tests/acceptance/verify-host.ts)
- 2026-11-29 向 Native Loop 工厂传递原 Registry 的模型准备能力，复用上下文 Hook 的双装配夹具并核对超时取消期间的资源持有。 [验收](../storage/tests/integration/model-prepare-hooks-sqlite.test.ts)
- 2026-11-29 向 Native Loop 工厂传递原 Registry 的上下文调用能力，复用双装配注册与释放。 [验收](../storage/tests/integration/context-hooks-sqlite.test.ts)


- 2026-11-29 发布可信委派命令并接入子工具占用核验及遗留父子恢复。 [本地委派](#可信本地委派)

- 2026-11-28 接入 `core.hooks`，共用一个 Registry 完成接纳、Executor 与 Cordis 接线。真实 SQLite 双装配对比参数变换、拒绝、Schema 失败、策略拒绝、观察失败及审批；接纳后的注册变更不影响本轮。变换及观察原任务未退出时保留插件资源和 SQLite，历史读取不触发 Hook。[测试](tests/hooks-composition.test.ts)

- 2026-11-28 实现 Core 薄插件和 Plugin Bootstrap，Host 增加启动时装配选择。共享原服务实例与关闭观察器，插件释放位于 Core 排空和 SQLite 关闭之间；新增单实例与失败回滚测试，复用原契约进行双装配验收。生产认证、真实 Provider 及实施方案 §16.2 尚未关闭的专项核对继续单独登记。

- 2026-11-25 向 WebSocket Host 发布类型化审批答复，复用现有 SQLite 提交收据、CallerAccess 和等待器唤醒。真实联调覆盖授权拒绝、批准、幂等和冲突。 [C5 验证](../app-server/README.md#变更记录)

- 2026-11-21 建立 Boot 包、静态装配入口、权威策略来源和对应测试的文件骨架。
- 2026-11-21 实现权威策略读取适配器，复用 Core 策略捕获，补齐执行与祖先绑定、撤权、过期和资源授予核验。新增 12 项 Boot 测试。
- 2026-11-21 实现 Core 静态装配与启停，复用同一 SQLite 工厂、投影和工具账本。新增 9 项真实 SQLite 装配测试。
- 2026-11-22 在真实 SQLite 的工具停机测试中接入共享 ScopeRegistry，验证工具仍在收尾时作用域已经撤销。
- 2026-11-22 实现普通根 Turn 的 Host 策略查询。新增 6 项查询测试，SQLite 组合用例在占用阶段改变资源授予或版本，按原调用 ID 重开查询派发前失败的记录。
- 2026-11-22 实现产品 Host 的 Thread 资源授权服务。真实 SQLite 组合测试使用实际授予、撤销和重新签发，验证撤权及版本变化后的零派发和重开查询。
- 2026-11-22 装配 SQLite 审批等待与通知。验证批准一次消费，拒绝、取消、超时和批准后撤权均零派发。另核对早到答复、确认丢失与并发重读，以及取消期间原读取的清理。
- 2026-11-22 先建立派发核验、启动恢复、Host 启停和 Cordis 装配的 5 个空 TS 文件，记录各自计划职责。
- 2026-11-22 实现根 Turn 的派发占用核验。真实 SQLite 测试覆盖额度耗尽、并发争用、原版本重放、预算账户失配和作用域撤销。
- 2026-11-22 将可信恢复工作集接到 Boot 启动门禁。复用独立进程崩溃夹具，验证旧工具占用保留、旧 Turn 中断、资源核验拒绝和原恢复提交丢失确认后的排空。
- 2026-11-22 实现产品 Host 启停与就绪管理。恢复及控制面挂载完成后开放入口，停止时撤销接纳并排空传输与 Core，SQLite 最后释放。验证部分挂载失败回滚及未确认关闭后的重试。
- 2026-11-25 将同一 SQLite 持久化端口和统一 ToolExecutor 借给静态 Driver 构造。通过 Boot 和 Core 门面验证 NativeLoopDriver 的三步模型、两次工具，以及取消后的原活动排空。 [真实 SQLite 装配测试](../storage/tests/integration/native-loop-sqlite.test.ts)

- 2026-11-25 启动恢复从 SQLite 分页发现定位，由 Host 提供当前授权和隔离证明。复用 Core 单目标核对和已有 Boot 门禁，并在开门前检查遗漏。Codex 从交接文件读取候选，DeepSeek 校验原 Session revision 后提交收尾。本实现从数据库部分索引发现候选，继续对同一原接纳和事务水位核对。新进程集成测试覆盖三个遗留 Turn，Boot 测试覆盖拒绝和遗漏。 [候选发现](src/lifecycle/startup-recovery.ts) · [硬退出回归](../storage/tests/integration/crash-recovery.test.ts)

- 2026-11-26 Host 控制面读取 Boot 装配的 Driver 描述，WebSocket 配置从实际注册派生能力。 [Host 服务](src/lifecycle/host-lifecycle.ts)

- 2026-11-28 向两种装配接入同一观察控制器，每个 Host 独立拥有队列和关闭任务。`stopped` 增加 `diagnostics`，已有 Driver 工厂可以继续忽略第三个参数。验收覆盖后端关闭逾期、迟到拒绝和重复关闭。[双装配验收](../storage/tests/integration/observability-composition.test.ts)

- 2026-11-29 静态与 Cordis Boot 接入独立 MCP 的连接授权、工具执行、审计读取和限时关闭。两个真实硬退出窗口验证恢复以原审计为准。 [验收及上游依据](../storage/README.md#无-thread-的外部-mcp-私有审计)

- 2026-11-30 接入出站 MCP 的可信接纳、精确注册路由、发包前凭据及策略复核和关闭屏障。独立 Windows Host 实际派发并关闭 MCP 会话。

- 2026-11-30 接入按 Profile 授权的专家目录和只读固定工具。原刷新与 DNS 无法立刻退出时，Host 保留 SQLite 写入资格。

### 远端专家任务

在同一个 `bootstrap.experts` 绑定上配置 `bootstrap.expertTasks`。Host 提供目标网络许可、固定 DNS 的 fetch、各操作的当前路由授权，以及必要的 Bearer 解析器。原 Native Loop Driver 通过 `createDrivers` 收到的第 5 个参数包装原 `resolveTurnSetup`。开启工具前配置相应的 `harness-a2a-expert` 和 `harness-a2a-task` 资源 Policy。任务管理的资源 ID 由原 Thread 和 Agent 定义派生。静态和 Cordis 使用同一个工厂，Boot 在关闭 SQLite 之前停止并排空实际工具操作。 [Boot](src/core-bootstrap.ts) · [任务绑定](src/factories/expert-tasks.ts)

### 随包插件与工具贡献目录

为当前 Host 建立 `createPluginCatalog({ hostEpoch, registry, canReadPlugin, canReadTool })`，通过 `bootstrap.pluginCatalog` 装配。传入与 ToolExecutor 共用的 Registry。可信 Host 在工具已注册后按 Profile 调用 `publish(profileId, revision, plugins)`，清单填写批准公开的显示元数据、插件 owner 和原工具注册引用。首批清单收录实际提供至少一个已注册 Host 工具的随包插件。单次最多 64 个插件、128 项工具贡献、单插件 32 项工具。校验失败保留上一版。 [目录实现](src/catalog/plugin-catalog.ts)

`plugins/snapshot` 复用 `model/list` 的 Caller 结果核对，每次按当前 Profile、主体及授权版本调用插件和工具读取策略。公开 DTO 只含插件 ID、版本、API 版本、显示名与工具名和版本。目录版本在当前 Host 的单个 Profile 内随发布和原注册撤销前进，权限变化可以在同一目录版本下产生不同视图。正式 Client 重连后重新读取完整快照。 [协议](../protocol/src/app/plugins.ts) · [正式 Client 联调](../storage/tests/integration/plugin-catalog-sqlite.test.ts)

为静态和 Cordis 统一撤销语义，原 ToolRegistry 在注册释放时同步结束私有 `lifetime`，目录观测该句柄并核对同一精确引用。部分工具释放时保留原插件的其余工具，最后一项释放时撤下该插件。Cordis 继续通过原 Fiber effect 释放同一个工具注册。只读快照沿独立 RPC 返回，SQLite 和 Thread 事件保持原契约。 [精确注册](../core/src/tools/tool-registry.ts) · [Fiber 接线](../cordis/src/bindings/tool-registration.ts)

#### 源码复用与变更记录

- 2026-12-01 实现按 Profile 授权的 `plugins/snapshot`。直接使用本仓库已有的 DeepSeek `catalogDescription()`、原注册释放逻辑和 Caller 授权链。DeepSeek `47f943859b` 的 `PluginInventoryGateway.list()` 依赖 Cordis Loader 和 Typert。沿用其每次读取实际注册状态、禁用及删除立即可见的行为和用例。Codex `67f0994b53` 的 `plugin_list_response()` 和 `remote_plugin_summary_to_info()` 用于核对当前策略过滤。其 Rust 配置和市场 DTO 依赖本地根路径、市场及远端发现，查询由本地 TS 只读装配承担。 [DeepSeek 库存](../../../../../../deepseek-harness/packages/host/plugin-inventory/src/index.ts#L43) · [Codex 查询](../../../../../../codex/codex-rs/app-server/src/request_processors/plugins.rs#L549) · [实际源码记录](../../../vendor/deepseek-harness/UPSTREAM.json)

### Thread 诊断快照

在 `bootstrap.observability.recentDiagnostics` 配置本地保留窗口。静态和 Cordis 进入同一 Boot 工厂。宿主的 Caller 授权器针对 `diagnostics/read`、`read` 和具体 `threadId` 做当次判定。Boot 在持久化读取中沿用 SQLite 的授权范围和 Thread 归属校验，交付前再次授权并核对同一 scope 和策略版本。无权请求返回 `PERMISSION_DENIED`，SQLite 可读范围内找不到 Thread 时返回 `STALE_RESOURCE`。WebSocket 断开时使用原读取消信号，已接纳的 Turn 继续由 Core 管理。 [Boot 工厂](src/factories/diagnostics-read.ts) · [保留与脱敏](../observability/README.md#thread-诊断读取)

- 2026-12-02 正式 Client 和独立 Windows Host 接通 `diagnostics/read`，校验真实持久事件、模型 attempt、工具调用、撤权和断线。协议、事件及投影版本为 1，SQLite 迁移为 12。 [双装配](../storage/tests/integration/diagnostics-read-sqlite.test.ts) · [独立 Host](../storage/tests/acceptance/verify-host.ts)

### Thread 诊断导出与下载

配置 `bootstrap.observability.recentDiagnostics` 和 `bootstrap.diagnosticsExport` 启用。导出和下载共用 `diagnostics/export` 对目标 Thread 的独立判定。Host 从 HTTP 凭据得到可信主体后，以该主体进入当前权限链。Boot 每次核对 SQLite Thread 归属、当前 scope 和策略版本，下载仍须匹配发布时的授权绑定。关闭时立即作废本 Host 的引用，控制面等待在途授权退出后才移交 SQLite。 [导出工厂](src/factories/diagnostics-export.ts) · [Host 配置](src/core-bootstrap.ts)

- 2026-12-02 静态与 Cordis 接入同一限时诊断导出 owner。 [双装配联调](../storage/tests/integration/diagnostics-export-sqlite.test.ts)

### Thread 公开会话日志导出

`bootstrap.rolloutExport: {}` 启用独立的导出权限和限额。在一次 `persistence.read()` 内核对 Thread 归属、固定公开事件 `throughSeq` 并读取原接纳版本。读取完成后再次核对当前授权，再发布完整产物。HTTP 下载使用当次认证主体和原产物类型进入对应权限链。两种 Host 装配共用相同工厂与关闭边界。 [导出工厂](src/factories/rollout-export.ts) · [共享 Thread 授权](src/factories/authorized-thread-read.ts)

- 2026-12-02 接入公开日志导出及同端口限时下载。 [正式 Client 联调](../storage/tests/integration/rollout-export-sqlite.test.ts)

### Browser 子实例与 Tab 授予

`bootstrap.browser` 借用当前 Host 的 ScopeRegistry、前台委派工具和 Tab 后端。可信 `selectTab` 在根接纳选择范围，原委派写效果和审批继续由基础策略决定。子策略以原父派发及当前授予构造父子层，交给通用工具策略求交集。静态和 Cordis 使用同一 Boot 工厂，关闭时先撤授权，再等待租约释放。 [Browser 模块](../browser/README.md) · [Boot 绑定](src/factories/browser.ts)

2026-12-04 Windows Native Host 装配可显式注入私有 Gateway 后端。只有 Chromium 在当前连接授予且 Profile、主体与根接纳匹配时，原 `selectTab` 才提供资源。Browser 子执行继续使用同一个 ScopeRegistry、审批和 ToolExecutor。 [Native Host](../../../apps/server/src/harness/native-host.ts) · [双装配](../storage/tests/integration/native-browser-gateway-sqlite.test.ts)

2026-12-04 Native Host 先按启动主体限制传给 Boot 的 SQLite 范围，再调用原 Storage 授权解析器。附带错误主体的 Gateway 授予在进入 BrowserService 前拒绝。 [启动绑定测试](../storage/tests/integration/native-profile-binding-sqlite.test.ts)

2026-12-05 Windows 单 Profile 产品装配借用 `tools.toolTaskLimits`、原 ToolExecutor 及 `HostLifecycle.toolTasks`。文件授予和工具共用一个 Sandbox 实例，派发前复核原工作区，撤权或取消时等待原文件操作退出后完成结算。 [产品装配](../../../apps/server/src/harness/native-product-bootstrap.ts) · [双装配联调](../storage/tests/integration/native-workspace-tool-task-sqlite.test.ts)

2026-12-05 Windows 单 Profile 独立产物使用静态 Host 生命周期。产品仅授权已取票连接读取该 Profile 的 Thread。Boot 核对投影和全库非终态 Turn，沿用 SQLite owner 的获取及 EOF 后释放。 [独立入口](../../../apps/server/src/harness/native-product-entry.ts) · [产品验收](../storage/tests/acceptance/verify-native-host-product.ts)

- 2026-12-02 接入单 Tab 只读 `snapshot`，工具描述及固定注册仅提供给已取得租约的 Browser 子 Turn。 [双装配联调](../storage/tests/integration/browser-delegation-sqlite.test.ts)

### ACP 单 Turn 驱动

可信 `bootstrap.acp` 从当前 Profile 的精确 ACP Preset 解析私有进程授予，静态和 Cordis 通过同一工厂发布实际 Driver 能力。Core 先停止原 Turn，Boot 在 SQLite 关库前排空 Driver 与进程 owner。 [工厂](src/factories/acp.ts) · [ACP 模块](../acp/README.md)

- 2026-12-03 正式 Client 接通 ACP 真实 stdio 子进程，Windows 两个独立产物均运行该路径。 [源码联调](../storage/tests/integration/acp-driver-sqlite.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)

- 2026-12-07 固定工作区 ToolTask 和 Browser Preset 可共享静态或 Cordis Boot。真实 SQLite 核对独立授权资源、原快照派发、固定读取的零模型请求和 EOF 释放 writer。 [双装配联调](../storage/tests/integration/native-workspace-browser-coexistence-sqlite.test.ts)
