# Harness Boot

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

固定 Browser 待决审批查询在同一授权视图中核对原接纳、当前快照、原 `delegate_agent` 调用及待决审批投影。Host 交付前复用 BrowserService 再查该调用绑定的原 Tab 授予。授予失效时保留原 Turn 快照，审批为空。 [审批查询工厂](src/factories/browser-turn-approval.ts)

签名 Browser 审批答复在原账本事务内复用同一接纳和调用核验，接受 `approve_once` 和 `reject`。首次决定提交前复核原 Tab 授予和审批期限。同决定按原归属返回持久回执，不同决定返回 `REQUEST_ID_CONFLICT`。等待器按原 invocation 读取提交事实，拒绝交由原工具结算路径处理。 [审批答复工厂](src/factories/browser-turn-approval-response.ts)

Browser 根摘要读取在同一授权 SQLite 视图中核对原接纳、批准消费、父调用和子 AX 的成功结算。正文取自原父 Turn 工具结算之后最后一条完成的助手 Item。原 Tab 授予结束后，仍可在同 Host 代按原主体和当前正文权限查已提交摘要。 [正文读取工厂](src/factories/browser-turn-result.ts)

审批回执只读核对复用原接纳、委派 intent 和 SQLite 审批点查。已提交决定按原主体和 Host 代绑定，原 Tab 撤权及 Turn 结束后仍可读取。授权视图只交付原回执或空值。 [审批回执工厂](src/factories/browser-turn-approval-receipt.ts)

## 技能目录与接纳

Host 先创建并刷新 `createSkillCatalog()`。调用 `bindSkillCatalog(catalog, scopes, now)`，将返回对象用作 `bootstrap.skills`。其中 `scopes` 与 Core 使用同一 `ScopeRegistry`。Boot 在已有模型/配置解析完成后把可读技能引用和 `harness-skill` 资源定位交给原接纳事务。 [装配工厂](src/factories/skill-catalog.ts)

Host 将 `binding.tool` 的 Schema、效果和执行函数交给正常静态注册或 Cordis Fiber 注册。Executor 在已核对的注册引用上调用 `binding.tool.resolveAction(args, context)`，权威策略为实际主体和资源范围提供对应的逐项读授予。Native Loop 在原 `resolveTurnSetup` 上应用 `binding.bindTurnSetup(resolve, descriptor)`，借用同一工具注册，按已接纳目录产生摘要和工具描述。没有可读技能时模型只得到既有准备结果中的其余贡献。 [真实双装配](../storage/tests/integration/skill-catalog-sqlite.test.ts)

## 出站 MCP 工具与接纳

可信 Host 为相同的 Profile、主体、授权范围和策略版本登记 `mcp-request` 凭据与只读 Server 工具。使用同一 ToolRegistry 和 ScopeRegistry 创建 `createOutboundMcpTools()`，作为 `bootstrap.outboundMcp` 传入。通过返回的 Server 句柄显式刷新。Native Loop 用 `outboundMcp.bindTurnSetup(resolveTurnSetup)` 组装已接纳工具。权威工具策略继续逐项检查 `mcp-tool` 资源引用与原调用。 [工厂](src/factories/mcp-tools.ts) · [装配示例](../storage/tests/fixtures/outbound-mcp.ts)

Boot 将精确目录绑定交给原接纳事务，并将原注册引用用于统一 Executor 的作用域和动作解析。停止时先撤下目录并中止出站 HTTP，确认 Core 和出站 owner 排空后释放 SQLite。静态和 Cordis 共享此接线。 [双装配](../storage/tests/integration/mcp-client-sqlite.test.ts) · [出站 MCP](../mcp/README.md)

## A2A 专家目录与接纳

Host 以 `createExpertCatalog()` 注入 Profile 发布许可、发现网络与认证、逐项读取授权。将与 Core 共用的 Registry、ScopeRegistry 和时钟传给 `bindExpertCatalog()`，把结果交给 `bootstrap.experts`，并用同一绑定包装 Native Loop 的 `resolveTurnSetup`。Tool Policy 按 `harness-a2a-expert` 原资源发放逐项授予。Host 启动后可显式刷新，关闭时由 Boot 中止并排空原发现操作。 [装配](src/factories/expert-catalog.ts) · [目录](../experts/README.md)

## Core 启停装配

DeepSeek 冒烟通过现有 Driver 工厂注入显式配置的 `ModelService`。静态和 Cordis 共用可信 Profile、单路 Adapter、真实 Native Loop 和只读计数工具。原 Boot 负责关闭，模型监督等本次 HTTP 流退出后归还准备句柄。 [Models 装配](../models/README.md) · [双装配验证](../storage/tests/integration/deepseek-provider-sqlite.test.ts)

从 `@browseros/harness-boot/core-bootstrap` 导入 `createCoreBootstrap()`。工厂取得 SQLite 写入资格并使用 Core 的公共投影版本。Core、PolicyService 和工具账本借用同一个持久化实例，准备、派发和事件时间共用 Host 时钟。

基础装配直接提供实际 Driver 列表。Core 注册表校验并捕获描述，Boot 将描述随就绪服务提供给 WebSocket。启用工具时，Host 提供 Registry、`readCurrent`、工具资源及动作解析、`notifyApproval`、账本访问范围和占用事务内的 owner 与预算校验。Boot 向 Driver 工厂提供统一 ToolExecutor、同一 SQLite 持久化端口、本 Host 的观察面和可选的步骤 Hook。NativeLoopDriver 将观察面传给模型账本，Host 注入 Model、Context、可选的 Compaction 及每轮固定设置。Driver 在 `DriverRun.finished` 确认本轮模型和工具活动退出。SQLite 的关闭权由 Boot 持有。Host 可使用既有的 `waitForApproval` 注入服务。 [NativeLoopDriver](../core/README.md#nativeloopdriver)

静态和 Cordis 装配共用 `CoreBootstrapOptions.observability`。Boot 的 `readStats()` 可读取独立丢弃计数。Core、插件与 SQLite 正常关闭后，Boot 在 `stopped.diagnostics` 报告诊断排空结果，支持到期后再次等待同一后端关闭。[本地诊断选项与生命周期](../observability/README.md)

工厂返回后，由 Host 调用 `start()`。可信启动检查借用同一 SQLite 端口，验证资格和恢复工作完成后开放 Core 门面。构造失败时工厂关闭已取得的 SQLite。启动检查失败时，Core 停止其入口，Host 通过原句柄调用 `shutdown()` 完成收尾。关闭期限约束 Core 的本次排空等待。未确认排空时保留原 SQLite 实例与写入资格，可再次调用关闭。确认排空后由 Storage 等待自身事务退出并释放写入资格。

产品 Host 提供资源 owner 的规则与授予读面、可信接纳预算、经过鉴权的审批通知路由，以及可信恢复工作集。

Host 可按本次 hostEpoch 创建 ScopeRegistry，将它传给 `core.scopeRegistry`。TurnController 负责登记和撤销，Host 的 `readCurrent` 可在准备与派发阶段共享该表核对 Turn 的资源作用域。 [Core 作用域生命周期](../core/README.md#运行时作用域注册表)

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

## 变更记录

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
