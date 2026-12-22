# @browseros/harness-core

## 可信 Browser 只读提纲

[接纳检查](src/access/admission-resolver.ts)限定可选的只读选择仅随受信 Browser 授予进入。[原请求核对](src/runtime/turn-admission.ts)比较原输入、授予指纹与选择，保留既有幂等冲突语义。[授权目标](src/access/caller-access.ts)分离读取原提纲与服务目录，不能通过提示词、模型或可见工具推导权限。Core 不加载插件代码。

## Client 插件与原专家展示绑定

[调用者访问](src/access/caller-access.ts)分别映射展示目录只读和绑定写入目标，精确命令交由授权工厂复核。沿用原生会话与专家工具授权。

## 可信插件目录与 Host 启停

[CallerAccess](src/access/caller-access.ts)将可信目录与原命令核对归入读，将设置变更归入写。权限目标来自严格请求。插件启用不授予 Turn 或资源访问。可选工具借用现有工具注册，每次新实例使用新引用。资源作用域仍由获得执行身份的 Turn 登记和释放。

GensideAI Native Harness 的执行内核。当前已实现 [公共历史查询](src/history/history-service.ts)、[给定可信目标的启动恢复](src/recovery/startup-recovery.ts)、[Core 静态装配与启动门禁](src/create-harness-core.ts)、[Thread 创建与查询服务](src/runtime/thread-service.ts)、[root Turn 接纳协调](src/runtime/turn-admission.ts)、[接纳提交的只读核对](src/persistence/commit-reconciliation.ts)、[单轮 Driver 监督](src/runtime/driver-run-supervisor.ts)、[Turn 运行控制](src/runtime/turn-controller.ts)、[Core 执行面关闭协调](src/core-owner.ts)、[纯结算规划](src/runtime/turn-settlement.ts)、[Caller 方法访问入口](src/access/caller-access.ts)、[接纳元数据解析](src/access/admission-resolver.ts)、[静态 Driver 注册器](src/drivers/driver-registry.ts)、[Turn 纯状态规则](src/state/turn-state.ts)、[Turn](src/events/projectors/turn-projector.ts)、[Thread](src/events/projectors/thread-projector.ts)、[Item](src/events/projectors/item-projector.ts) 三个事件投影器及[统一事件入口](src/events/project-event.ts)，均有针对性测试；另已声明[首期基础依赖类型](src/core-dependencies.ts)，仅做编译期验证。另有内部共用投影事务、Driver 数据捕获、依赖成员捕获、服务边界捕获及同步完成检查模块。工厂已接入含公共历史读取的七方法门面，并统一门禁、容量与关闭排空。可信启动检查必须显式注入，认证、配置、资源后端和全局恢复目标扫描待后续接入。真实 SQLite 与 Core 的重开和独立进程崩溃恢复验证见 [Storage README](../storage/README.md)。

PR-04 已实现内部统一 ToolExecutor，串起静态工具注册、参数变换与校验、Policy、Approval、intent、最终派发及结果结算。组合测试使用真实 Core 工具模块和可控账本、策略、审批及工具替身。 [统一 ToolExecutor](src/tools/tool-executor.ts) · [静态工具注册表](src/tools/tool-registry.ts) · [工具 Schema 校验](src/tools/tool-schema.ts) · [调用 intent](src/tools/tool-intent.ts) · [派发](src/tools/tool-dispatch.ts) · [工具结果](src/tools/tool-result.ts)

PR-05 已实现单次模型调用监督及 SQLite 模型账本。FakeModel 验证冻结请求、attempt 与 usage、取消和清理，真实 SQLite 组合验证派发前记录、结果结算和内部历史重建。 [模型监督](src/loop/model-run-supervisor.ts) · [模型账本](src/persistence/model-execution-ledger.ts)

## 职责与依赖

Core 负责 Thread/Turn 接纳、互斥、取消、执行监督、终态提交、公共投影、恢复和统一工具执行。NativeLoopDriver 通过窄端口运行已接纳的普通 Turn。Boot 创建具体服务并持有生命周期 owner，App Server 取得 facade。

依赖方向为 `core → core-api → protocol`，Core 也直接复用 protocol 的公共 DTO、状态、事件及 Schema。统一入口消费 core-api 的 ThreadProjectionCheckpoint，基础依赖复用 HarnessPersistence、Observability、ExecutionDriver 与可信身份类型。Core 模型监督通过 `ports/model-data` 与 SQLite 共用运行时数据校验。Thread 投影器复用既有 Turn 投影器与槽位判断，统一入口协调三个投影器。

Core 不依赖 Cordis、WebSocket、SQLite 驱动、模型 SDK、Chromium 实现或旧 Server 编排。不创建通用服务容器、动态插件 Loader 或未被消费的领域服务。连接订阅表、subscriptionId 和成功响应先于通知的发送顺序归 App Server；Client 仍只依赖 protocol。

## 当前文件与拟议职责

| 文件 | 职责与状态 |
| --- | --- |
| [package.json](package.json) | 已建立 private ESM workspace 包、窄子入口与 test/typecheck 脚本 |
| [tsconfig.json](tsconfig.json) | 已建立 strict、exactOptionalPropertyTypes 和无输出检查；Bun 类型供测试使用 |
| [src/create-harness-core.ts](src/create-harness-core.ts) | 已实现窄依赖装配、一次可信启动检查、七方法门禁、在途调用排空和未知创建保留；boot 显式组合恢复，不默认扫描或放行 |
| [src/recovery/startup-recovery.ts](src/recovery/startup-recovery.ts) | 已实现可信 root 目标的接纳核对、强制恢复检查、原子中断、原批次未决保留/只读确认及共享排空 |
| [src/core-owner.ts](src/core-owner.ts) | 已实现同 Host 绑定、幂等停止、共享等待/独立期限和未决保留；不拥有借用后端的关闭权 |
| [src/synchronous-completion.ts](src/synchronous-completion.ts) | Controller 与 Core owner 共用的同步完成/违约观察；不增加包入口 |
| [src/dependency-member.ts](src/dependency-member.ts) | 从原 owner 的数据属性捕获成员，统一执行和派发共用保留 this 的方法绑定 |
| [src/core-dependencies.ts](src/core-dependencies.ts) | 已声明四个基础类型，限定显式注入与借用 ownership；没有运行时实现 |
| [src/access/caller-access.ts](src/access/caller-access.ts) | 已实现严格 Caller/请求捕获、强制授权委托与本次持久化范围解析；不实现认证后端 |
| [src/access/admission-resolver.ts](src/access/admission-resolver.ts) | 已实现配置引用捕获、执行上下文准备、预算/期限收紧及父工具关联核对；不提交接纳或取得资源 |
| [src/access/execution-data.ts](src/access/execution-data.ts) | 从接纳解析器提取，供接纳与工具 intent 共享主体、执行身份、授权引用、预算及资源的捕获与校验 |
| [src/drivers/driver-registry.ts](src/drivers/driver-registry.ts) | 已实现静态注册、重复拒绝、能力快照精确匹配及运行时剥离 dispose 的借用面 |
| [src/tools/tool-registry.ts](src/tools/tool-registry.ts) | 已实现静态工具注册、描述查询、固定引用解析及单条撤销 |
| [tests/tools/tool-registry.test.ts](tests/tools/tool-registry.test.ts) | 8 项 Fake Tool 测试覆盖注册冲突、精确 scope、版本与身份、撤销和实例借用 |
| [src/tools/tool-schema.ts](src/tools/tool-schema.ts) | 已实现输入和输出 Schema 准备、严格值匹配及冻结副本 |
| [tests/tools/tool-schema.test.ts](tests/tools/tool-schema.test.ts) | 24 项测试覆盖关键字及位置、无损 JSON、嵌套路径、精确 `oneOf` 和快照 |
| [src/tools/tool-intent.ts](src/tools/tool-intent.ts) | 已实现最终参数快照、字节检查和摘要、动作效果与目标绑定，以及有效期限和取消检查 |
| [tests/tools/tool-intent.test.ts](tests/tools/tool-intent.test.ts) | 19 项测试覆盖固定版本、最终参数、共享子树字节上限、摘要、来源、撤销、取消和期限 |
| [src/tools/tool-result.ts](src/tools/tool-result.ts) | 已实现输出封装与容量校验、已观察 effects 的保留、事务写入前快照捕获及提交确认 |
| [src/tools/tool-json.ts](src/tools/tool-json.ts) | 工具与模型共用 JSON 冻结捕获、早停字节计量和快照比较，工具另用规范摘要遍历 |
| [tests/tools/tool-result.test.ts](tests/tools/tool-result.test.ts) | 27 项测试覆盖输出与 effects、容量边界、实际操作未知、提交未确认和原审批消费 |
| [src/tools/tool-dispatch.ts](src/tools/tool-dispatch.ts) | 已实现原授权及占用回执核对、强制最终 Policy、固定注册复核、单次执行及边界观察 |
| [src/tools/tool-context.ts](src/tools/tool-context.ts) | intent 与派发共用上下文、Turn 来源、模型 step 和容量的数据捕获 |
| [src/tools/tool-signals.ts](src/tools/tool-signals.ts) | 复用原生取消读取，派发时合成三路信号并解除监听 |
| [tests/tools/tool-dispatch.test.ts](tests/tools/tool-dispatch.test.ts) | 32 项测试覆盖并发占用、拒绝零调用、撤权、取消和发送窗口未知 |
| [src/tools/tool-executor.ts](src/tools/tool-executor.ts) | 已实现统一 execute/read、提交驱动的进展流、审批等待及单次本地退出监督 |
| [tests/tools/tool-executor.test.ts](tests/tools/tool-executor.test.ts) | 43 项组合测试覆盖参数上限、审批前校验、重复拒绝、账本核对、取消与超时、晚到结果和证据移交 |
| [src/runtime/thread-service.ts](src/runtime/thread-service.ts) | 已实现可信绑定下的 root Thread 创建、单事务写入协调与授权读取/分页；真实事务保证归 Storage |
| [src/runtime/turn-controller.ts](src/runtime/turn-controller.ts) | 已实现 root Turn 的派发门禁、精确取消、进展/终态事务及未决保留；可信后端与跨进程恢复待接 |
| [src/persistence/projection-transaction.ts](src/persistence/projection-transaction.ts) | 接纳、Controller 与恢复共用回放/追加；Controller 与恢复另共用投影保存和固定批次读取，均为内部函数 |
| [src/runtime/expert-turn.ts](src/runtime/expert-turn.ts) | `./runtime/expert-turn` 为专用根任务固定原专家引用、原文输入和正文指纹 |
| [src/runtime/turn-admission.ts](src/runtime/turn-admission.ts) | 已实现公共 root 文本 Turn 的双次幂等核对、空槽/准备绑定复核、同事务接纳及明确移交结果；不执行 Driver |
| [src/runtime/turn-settlement.ts](src/runtime/turn-settlement.ts) | 已从 Controller 提取纯候选选择、开放助手收敛与有序事实工厂；不持有执行、授权、事务或槽位释放权 |
| [src/runtime/driver-event.ts](src/runtime/driver-event.ts) | 原监督器的事件/结果捕获逻辑，监督与规划实际共用；内部入口，不增加包出口 |
| [src/runtime/driver-run-supervisor.ts](src/runtime/driver-run-supervisor.ts) | 已实现进展/退出并行监督、及时异常通知、闭合事件校验和异常后排空；不取消、关闭实例或结算 Turn |
| [src/runtime/run-exit.ts](src/runtime/run-exit.ts) | Driver 与模型共用的原生 Promise 退出观察 |
| [src/loop/model-run-supervisor.ts](src/loop/model-run-supervisor.ts) | 冻结单次请求、等待记录确认、派发并监督原请求的退出和准备句柄释放 |
| [src/loop/model-run-events.ts](src/loop/model-run-events.ts) | 有界消费、重建块、核对唯一结算与累计用量 |
| [src/persistence/model-execution-ledger.ts](src/persistence/model-execution-ledger.ts) | 持久化单次模型请求与结果，并从原输入、模型记录和工具反馈重建 Context 历史 |
| [src/drivers/native-loop-driver.ts](src/drivers/native-loop-driver.ts) | 逐步运行普通 Turn，输出助手进展，精确取消并等待原模型和工具清理 |
| [tests/loop/model-run-supervisor.test.ts](tests/loop/model-run-supervisor.test.ts) | FakeModel 覆盖请求冻结、流背压、失败、取消、晚到事实和清理竞态 |
| [src/persistence/commit-reconciliation.ts](src/persistence/commit-reconciliation.ts) | 已实现 root 接纳记录、当前投影和接纳事实的同快照只读核对；不把缺失当回滚，也不恢复执行 |
| [src/state/turn-state.ts](src/state/turn-state.ts) | 已实现两个纯规则函数，其他真实运行条件由 Controller 核对 |
| [src/events/projectors/turn-projector.ts](src/events/projectors/turn-projector.ts) | 已实现四类 Turn 事实的纯投影、范围标签及跨记录一致性检查 |
| [src/events/projectors/thread-projector.ts](src/events/projectors/thread-projector.ts) | 已实现 Thread 创建、完整流水位、活动时间与活跃槽位投影 |
| [src/events/projectors/item-projector.ts](src/events/projectors/item-projector.ts) | 已实现七类 Item 的创建、完整更新、UTF-16 文本接续与来源绑定校验 |
| [src/events/project-event.ts](src/events/project-event.ts) | 已实现公共检查点校验、完整事件分派、全流水位、记录引用及跨 Item 领域身份唯一性 |
| [src/history/history-service.ts](src/history/history-service.ts) | 已实现逐次授权、固定边界公共 Item 分页、显式页大小限制及查询取消；存储负责游标绑定和历史版本 |
| [src/access/service-boundary.ts](src/access/service-boundary.ts) | Thread 与历史两处实际共用原 Caller/结果/范围/读取选项捕获，不增加公开入口或认证实现 |
| [src/runtime/runtime-facade.ts](src/runtime/runtime-facade.ts) | 已实现七方法门禁、容量、调用排空与未知创建保留 |
| [tests/runtime/runtime-facade.test.ts](tests/runtime/runtime-facade.test.ts) | 14 项门面边界测试，另有 2 项工厂历史组合测试 |
| [tests/runtime/runtime-facade.types.ts](tests/runtime/runtime-facade.types.ts) | 只编译的 4 项关系断言及 7 处静态拒绝 |
| [src/runtime/control-mailbox.ts](src/runtime/control-mailbox.ts) | 已实现每轮有界 FIFO、明确拒绝、关闭和原批次屏障，Controller 已消费 |
| [tests/runtime/control-mailbox.test.ts](tests/runtime/control-mailbox.test.ts) | 15 项调度边界测试；另有 2 项真实 Controller 容量/取消组合测试 |
| [tests/runtime/control-mailbox.types.ts](tests/runtime/control-mailbox.types.ts) | 仅编译的 4 项关系断言与 6 处静态拒绝 |
| [tests/history/history-service.test.ts](tests/history/history-service.test.ts) | 68 项范围/边界/续页/取消/坏后端/只读 ownership 测试；存储为显式读取替身 |
| [tests/history/history-service.types.ts](tests/history/history-service.types.ts) | 仅编译的 6 项门面/窄依赖关系断言及 11 处静态拒绝，不执行此文件 |
| [tests/recovery/startup-recovery.test.ts](tests/recovery/startup-recovery.test.ts) | 已编写 51 项九态恢复、授权/隔离、原批次核对、取消/容量/故障及真实 Core 启动组合测试 |
| [tests/recovery/startup-recovery.types.ts](tests/recovery/startup-recovery.types.ts) | 仅编译的 10 项类型关系、12 处错误目标/权限/执行能力静态拒绝与启动检查消费者 |
| [tests/fixtures/fake-persistence.ts](tests/fixtures/fake-persistence.ts) | 从装配测试提取，两处实际消费的串行事务替身及恢复故障注入；不证明真实数据库保证 |
| [tests/create-harness-core.test.ts](tests/create-harness-core.test.ts) | 已编写 49 项实际组件装配、启动/停止竞态、在途调用、授权和未知结果测试；Storage/Driver 为本地替身 |
| [tests/create-harness-core.types.ts](tests/create-harness-core.types.ts) | 仅编译的 10 项契约关系、16 处必需接线/窄门面/关闭权静态拒绝 |
| [tests/core-owner.test.ts](tests/core-owner.test.ts) | 已编写 58 项停止/等待、期限/容量、失败保留、资源移交和报告边界测试 |
| [tests/core-owner.types.ts](tests/core-owner.types.ts) | 仅编译的 8 项契约关系及 12 处职责/关闭权静态拒绝 |
| [tests/core-dependencies.types.ts](tests/core-dependencies.types.ts) | 仅编译的依赖消费者与静态拒绝样例，不作为运行时测试执行 |
| [tests/access/caller-access.test.ts](tests/access/caller-access.test.ts) | 已编写十一类方法、身份来源、强制授权、严格边界、稳定副本及取消测试 |
| [tests/access/admission-resolver.test.ts](tests/access/admission-resolver.test.ts) | 已编写固定版本、预算/期限、父子关联、独立权限、严格数据与取消测试 |
| [tests/drivers/driver-registry.test.ts](tests/drivers/driver-registry.test.ts) | 已编写三类静态注册、能力差异、独立副本、方法绑定与失败/生命周期边界测试 |
| [tests/drivers/driver-registry.types.ts](tests/drivers/driver-registry.types.ts) | 仅编译的三类/联合选择、输入配对与只读/关闭权静态拒绝，不作为运行时测试执行 |
| [tests/runtime/thread-service.test.ts](tests/runtime/thread-service.test.ts) | 已编写同事务调用顺序、提交确认/未知、失败注入、绑定/身份/分页及查询取消测试；使用本地事务替身 |
| [tests/runtime/thread-service.types.ts](tests/runtime/thread-service.types.ts) | 仅编译的门面签名复用、窄依赖与不应开放的输入/方法静态拒绝 |
| [tests/runtime/turn-admission.test.ts](tests/runtime/turn-admission.test.ts) | 已编写接纳/重放、并发重查、固定后缀回放、提交未知及失败/取消边界测试；使用本地事务替身 |
| [tests/runtime/turn-controller.test.ts](tests/runtime/turn-controller.test.ts) | 已编写 65 项运行控制、竞态、提交核对、期限及收尾失败测试（含 3 项 Core owner 组合验证）；Storage/Driver 为替身 |
| [tests/runtime/turn-controller.types.ts](tests/runtime/turn-controller.types.ts) | 仅编译的门面/owner 分离、必需接线及精确目标拒绝样例 |
| [tests/runtime/turn-admission.types.ts](tests/runtime/turn-admission.types.ts) | 仅编译的四分支提取、窄依赖与禁止恢复历史执行/关闭实例的静态拒绝 |
| [tests/runtime/turn-settlement.test.ts](tests/runtime/turn-settlement.test.ts) | 新增 73 项候选/事实顺序、projector 组合、稳定副本、opaque cause 和严格边界测试 |
| [tests/runtime/turn-settlement.types.ts](tests/runtime/turn-settlement.types.ts) | 仅编译的 8 项契约关系与 10 处禁止提交/执行/实例关闭等静态拒绝 |
| [tests/runtime/driver-run-supervisor.test.ts](tests/runtime/driver-run-supervisor.test.ts) | 已编写背压握手、双通道顺序/异常、非法结果、进展交付失败、DTO/句柄边界及稳定副本测试 |
| [tests/runtime/driver-run-supervisor.types.ts](tests/runtime/driver-run-supervisor.types.ts) | 仅编译的原契约复用、独立报告与禁止取消/执行/实例关闭的静态拒绝 |
| [tests/persistence/commit-reconciliation.test.ts](tests/persistence/commit-reconciliation.test.ts) | 已编写九态证据、原尝试/并发身份、空观察/冲突、错误投影/事实、当前范围及查询取消测试 |
| [tests/persistence/commit-reconciliation.types.ts](tests/persistence/commit-reconciliation.types.ts) | 仅编译的只读接线、三分支提取及禁止写入/复活执行的静态拒绝 |
| [tests/state/turn-state.test.ts](tests/state/turn-state.test.ts) | 新增状态路径、取消、异常中断与不可逆边界的针对性测试 |
| [tests/events/projectors/turn-projector.test.ts](tests/events/projectors/turn-projector.test.ts) | 已编写生命周期、身份、开始标记、序号、严格输入与独立副本测试 |
| [tests/events/projectors/thread-projector.test.ts](tests/events/projectors/thread-projector.test.ts) | 已编写初始化、槽位、跨投影边界、全流水位及时间/输入安全测试 |
| [tests/events/projectors/item-projector.test.ts](tests/events/projectors/item-projector.test.ts) | 已编写七类载荷、完整收敛、增量接续、固定来源及严格输入测试 |
| [tests/events/project-event.test.ts](tests/events/project-event.test.ts) | 已编写组合流程、检查点后缀重放、跨记录边界/领域身份冲突与失败不改前态测试 |
| `tests/fixtures/` 下原 3 个 TS 文件 | 保留空白，尚无独立 FakeDriver、测试时钟或 ID 实现 |
| `tests/integration/` | 仍为空目录；本轮真实组件组合放在 recovery 测试中，底层仍为替身 |

```text
src/
├── create-harness-core.ts              # 已实现：静态装配、可信启动检查和七方法门禁/排空
├── core-dependencies.ts                # 已声明：基础依赖、Clock、IdFactory 与 Driver 借用面
├── core-owner.ts                       # 已实现：执行面停止、共享等待/独立期限及未决保留
├── synchronous-completion.ts         # 已实现：Controller/Core owner 共用同步完成检查
├── dependency-member.ts                # 已实现：内部共用原实例数据成员捕获
├── access/
│   ├── caller-access.ts                # 已实现：Caller 捕获、方法授权委托与存储访问范围
│   ├── admission-resolver.ts           # 已实现：固定元数据、收紧预算/期限及核对父子关联
│   ├── execution-data.ts               # 已实现：接纳与工具 intent 共用执行数据捕获
│   └── service-boundary.ts             # 已实现：Thread/历史共用原 Caller、授权范围与选项捕获
├── runtime/
│   ├── runtime-facade.ts               # 已实现：七方法门禁、容量、排空及未知创建保留
│   ├── thread-service.ts               # 已实现：root Thread 创建、绑定及受控读取/分页
│   ├── turn-controller.ts              # 已实现：root Turn 运行、取消、进展/终态与未决保留
│   ├── turn-admission.ts               # 已实现：root 幂等/空槽复核、同事务接纳及结果分类
│   ├── control-mailbox.ts              # 已实现：每轮短控制 FIFO、容量、关闭及原批次排空
│   ├── driver-run-supervisor.ts        # 已实现：并行读流/退出、及时异常与独立观察报告
│   ├── driver-event.ts                 # 已实现：内部共用 Driver 事件/结果捕获
│   ├── run-exit.ts                     # 已实现：Driver 与模型共用原生退出观察
│   └── turn-settlement.ts              # 已实现：纯候选选择与有序事实工厂
├── loop/
│   ├── model-run-supervisor.ts         # 已实现：单次请求准备、派发和收尾监督
│   └── model-run-events.ts             # 已实现：模型流重建与有界结算校验
├── state/
│   └── turn-state.ts                   # 已实现：纯状态迁移与槽位分类
├── events/
│   ├── project-event.ts                # 已实现：全流公共检查点与分派入口
│   └── projectors/
│       ├── thread-projector.ts         # 已实现：Thread 元数据、水位与活跃槽位投影
│       ├── turn-projector.ts           # 已实现：Turn 事实与跨记录一致性投影
│       └── item-projector.ts           # 已实现：Item 完整内容、稳定绑定与文本增量投影
├── persistence/
│   ├── commit-reconciliation.ts        # 已实现：root 接纳提交的单次只读证据核对
│   └── projection-transaction.ts       # 已实现：内部共用回放/追加、投影保存及批次读取
├── recovery/
│   └── startup-recovery.ts             # 已实现：可信旧接纳核对、原子中断及原批次未决保留
├── drivers/
│   ├── driver-registry.ts              # 已实现：静态注册、能力核对与窄执行面借用
│   └── native-loop-driver.ts           # 已实现：模型与工具步进、精确取消及退出确认
├── tools/
│   ├── tool-registry.ts                # 已实现：静态注册、固定引用与撤销
│   ├── tool-dispatch.ts                # 已实现：占用确认、最终复核及单次调用
│   ├── tool-executor.ts                # 统一 execute/read、提交事件流和本地退出
│   ├── tool-context.ts                 # 已实现：intent 与派发共用上下文捕获
│   ├── tool-intent.ts                  # 已实现：最终参数、摘要与固定调用 intent
│   ├── tool-json.ts                    # 已实现：参数和结果共用的紧凑 JSON 遍历
│   ├── tool-result.ts                  # 已实现：操作观察、effects 与写入确认
│   ├── tool-schema.ts                  # 已实现：输入与输出 Schema 准备及校验
│   └── tool-signals.ts                 # 已实现：取消观察和派发信号合成
└── history/
    └── history-service.ts              # 已实现：逐次授权、固定边界、有限公共历史页与查询取消

tests/
├── create-harness-core.test.ts         # 已编写：实际装配、启停竞态和在途/未决保留
├── create-harness-core.types.ts        # 仅编译：窄门面、必需接线和 ownership 拒绝
├── core-owner.test.ts                  # 已编写：幂等停止、期限/容量、共享等待和收尾失败
├── core-owner.types.ts                 # 仅编译：直接复用与职责/关闭权拒绝
├── core-dependencies.types.ts          # 仅编译：依赖消费、窄面及错误组合拒绝
├── access/
│   ├── caller-access.test.ts           # 已编写：访问解析、强制授权与取消边界
│   └── admission-resolver.test.ts      # 已编写：接纳元数据、预算/期限及父子边界
├── drivers/
│   ├── driver-registry.test.ts         # 已编写：静态注册、选择及方法/生命周期边界
│   └── driver-registry.types.ts        # 仅编译：种类/输入配对及只读窄面
├── loop/
│   └── model-run-supervisor.test.ts    # 已编写：FakeModel 单次调用与生命周期竞态
├── tools/
│   ├── tool-registry.test.ts           # 已编写：注册、固定引用、scope 与撤销
│   ├── tool-intent.test.ts             # 已编写：参数、摘要、动作和调用绑定
│   ├── tool-dispatch.test.ts           # 已编写：占用、Policy、取消及边界结果
│   ├── tool-executor.test.ts           # 统一执行、审批、授权查询与退出组合测试
│   ├── tool-result.test.ts             # 已编写：输出、effects、操作观察和写入确认
│   └── tool-schema.test.ts             # 已编写：严格子集、值匹配及冻结副本
├── fixtures/
│   ├── fake-persistence.ts             # 已实现：装配与恢复共用的事务替身/故障注入
│   ├── fake-driver.ts                  # 拟议：可控进展、取消、失败和退出
│   ├── test-clock.ts                   # 拟议：可控时钟
│   └── test-ids.ts                     # 拟议：可控 ID
├── state/
│   └── turn-state.test.ts              # 已编写：状态路径与不可逆边界测试
├── events/
│   ├── project-event.test.ts           # 已编写：统一入口与检查点组合测试
│   └── projectors/
│       ├── item-projector.test.ts      # 已编写：Item 投影及拒绝路径测试
│       ├── thread-projector.test.ts    # 已编写：Thread 投影及拒绝路径测试
│       └── turn-projector.test.ts      # 已编写：Turn 投影及拒绝路径测试
├── runtime/
│   ├── control-mailbox.test.ts         # 已编写：容量、FIFO、失败、关闭及原批次屏障
│   ├── control-mailbox.types.ts        # 仅编译：调度类型与权限/取消拒绝
│   ├── runtime-facade.test.ts          # 已编写：七方法门禁、容量、排空与未知定位
│   ├── runtime-facade.types.ts         # 仅编译：门面窄面与生命周期权限拒绝
│   ├── thread-service.test.ts          # 已编写：创建事务协调、查询与失败/取消边界
│   ├── thread-service.types.ts         # 仅编译：门面配对、窄面与错误输入拒绝
│   ├── turn-controller.test.ts         # 已编写：运行控制、竞态、提交核对与收尾失败
│   ├── turn-controller.types.ts        # 仅编译：门面复用、owner 分离及必需接线
│   ├── turn-admission.test.ts          # 已实现：接纳/并发、投影后缀和失败/取消边界
│   ├── turn-admission.types.ts         # 仅编译：明确分支、窄依赖和执行权限拒绝
│   ├── turn-settlement.test.ts         # 已编写：候选、工厂、组合投影及严格边界
│   ├── turn-settlement.types.ts        # 仅编译：原契约复用与禁止执行/提交
│   ├── driver-run-supervisor.test.ts   # 已编写：背压/双通道、协议和交付失败边界
│   └── driver-run-supervisor.types.ts  # 仅编译：原契约复用和监督能力限制
├── persistence/
│   ├── commit-reconciliation.test.ts   # 已编写：同快照证据、未决/冲突和查询取消
│   └── commit-reconciliation.types.ts  # 仅编译：只读依赖及禁止恢复执行
├── recovery/
│   ├── startup-recovery.test.ts        # 已编写：九态/故障/未决与 Core 启动组合
│   └── startup-recovery.types.ts       # 仅编译：原契约复用与权限/执行拒绝
├── history/
│   ├── history-service.test.ts         # 已编写：授权、固定历史页、取消与坏后端
│   └── history-service.types.ts        # 仅编译：单方法/只读依赖与静态拒绝
└── integration/
```

当前 Core 有三十五个运行时源码文件，`core-dependencies.ts` 提供类型与编译消费者。

Core 使用 package.json 中的窄子入口。Driver 注册使用 `./drivers/driver-registry`，普通模型循环使用 `./drivers/native-loop-driver`，`./core-dependencies` 只导出类型。实施方案第 15 节与第 16.1 节记录设计示意，实际装配以工厂源码为准。 [全部导出入口](package.json)

首期范围包括公共历史读取、静态工具注册与统一工具执行。工具策略与审批服务、私有账本、预算、Loop、共享 scope 和实时事件交接随对应调用链建设。`runtime-facade.ts` 组合已实现的七方法。

## 首期基础依赖契约

源码：[core-dependencies.ts](src/core-dependencies.ts)。窄入口为 `@browseros/harness-core/core-dependencies`，消费时使用 `import type`。

| 类型 | 已声明职责 |
| --- | --- |
| `CoreClock` | 同步 now() 返回 Unix 毫秒非负安全整数；允许墙钟倒退，不提供计时器或事件排序 |
| `CoreIdFactory` | 同步分配 Thread、Turn、Item 与 AgentInstance 四类非空、不复用身份，返回类型直接引用既有 DTO/执行身份字段 |
| `CoreDriver<TKind>` | 从 ExecutionDriver 按种类派生 kind/capabilities/execute/interrupt 借用面，保留判别联合，不暴露实例级 dispose |
| `CoreDependencies` | 当前明确的八项基础接线：hostEpoch、callerAccess、admissionResolver、persistence、clock、ids、drivers、observability |

这是已声明的八项基础集合，不等同实际构造参数，字段形状保持不变。服务级 callerAccess 与 admissionResolver 直接引用现有窄解析面；实际 createHarnessCore 捕获同一 CallerAccess、核对 Host，并在内部建立 AdmissionResolver，避免混接第二个访问入口。配置/预算/资源的可信后端仍待实现，当前解析器只固定并校验它们提供的引用。构造直接消费 drivers 列表，不提供默认放行回调，也不因基础对象类型成立就宣称恢复完成或绕过授权。

persistence 直接复用统一 HarnessPersistence，不拿 SQL、旧 Server DB handle 或通用 KV。hostEpoch 由 boot 提供，复用 CallerContext 的字段类型；它只是当前启动身份，不授予持久化写入资格。持久化访问范围与资源派发资格仍需独立解析；执行取消后，可信 owner 仍应能在获准范围保存取消、失败与未知事实，不把已取消的 Turn signal 自动用于必要结算写入。

Clock 和 IdFactory 只声明同步函数，没有默认 Date.now、随机数实现或运行时校验。消费处仍须检查时间/ID 格式，Storage 落实唯一约束；字符串类型不能证明全局唯一或区分不同身份，时钟读数不能替代 seq。事件 seq、eventId、occurredAt 继续由持久化 append 的位置分配设施提供，未另加一套 Core 事件 ID 工厂；工具/审批身份和可控计时器在实际消费时再扩展，不提前声明。

drivers 是启动时提供的静态只读列表，可只包含一个 FakeDriver；类型也允许空列表用于只读测试，这不代表启动已就绪或任意 Driver 可用。已实现的 Registry 核对重复 kind、捕获能力并与固定快照逐项比较，不静默选择/回退。Core 借用执行面，单轮并行消费 DriverRun.events 并监督 finished；boot/注册 owner 保留完整 Driver 及 dispose 责任，不能用实例 dispose 等待某一轮而关闭其他 Thread。CoreDriver 类型本身不会剥除原对象额外成员，readonly 也不复制/冻结列表；只有经过 createDriverRegistry 才实际得到独立冻结且仅含四成员的借用对象。原实例和其内部活动不被冻结。

`createHarnessCore()` 可接收 `observability`。Turn 在接纳、开始、取消及终态提交确认后投递事实引用。模型账本在请求记录及结算确认后投递 attempt 状态和已知用量，工具执行器在进入实际派发及确认结算时使用真实调用身份。每次观察单独隔离，持久化原有的失败和未确认语义继续生效。Boot 持有关闭权。[本地运行时及双装配验收](../observability/README.md)

Model、Context、ToolExecutor、工具 Policy、Cordis、服务查找器及具体平台后端未纳入当前集合；FakeDriver 不需要为了装配而创建这些服务。

本类型文件不取得资源、不执行注册、不创建 owner，也不改变外部服务生命周期；静态构造和局部执行面关闭已有实现，完整 Host 退出仍归 boot 接线。编译消费者核对最小单 Driver/空列表组合、只读窄面与按 kind 配对，不能证明授权、唯一性、取消、时间校验或真实释放已实现。

## Core 静态装配、启动与入口排空

源码：[create-harness-core.ts](src/create-harness-core.ts)，窄入口 `@browseros/harness-core/create-harness-core`，运行时仅导出 createHarnessCore。返回冻结的 `{ facade, owner, start, driverDescriptors }`。Boot 使用实际注册表捕获的只读描述公告能力，业务调用层取得 facade。构造同步完成，不执行数据库操作、配置查询、Clock/IDs、Driver 或启动检查，不取得借用后端的关闭权。

| 类型/入口 | 当前已实现职责 |
| --- | --- |
| `HarnessCoreDependencies` | 基础集合中的 hostEpoch/callerAccess/persistence/clock/ids/drivers，可信 Thread 绑定和接纳方案，以及 Controller 实际消费的收尾范围、派发/结算核对、可选等待证明、期限和 limits；另要求 checkStartup、historyLimits、maxFacadeCalls、maxShutdownWaiters |
| `HarnessCoreStartupContext` / `HarnessCoreStartupCheck` | 当前 Host 与独立启动 signal；必需的有限可信检查，Promise<void> 完成前须清理本次准备资源，不移交长寿资源 |
| `HarnessCoreFacade` | 复用 RuntimeFacade 的 Thread 创建、读取与列表、Turn 接纳、读取与中断、历史读取、事件页与事件流。审批由 Boot 提供 |
| `HarnessCoreOwner` | 复用 CoreOwner 的 stop/inspect/shutdown，另提供只读 pendingThreadCreations() 定位及 startupUnconfirmed()；没有 Storage/Driver dispose 或重试副作用入口 |
| `HarnessCore` / `createHarnessCore` | 捕获稳定窄端口、装配已有组件、一次启动门禁及在途调用排空；不读取服务容器或动态构造领域服务 |

**直接复用。** 构造按实际依赖顺序调用 createDriverRegistry、createAdmissionResolver、createThreadService、createTurnAdmission、createCommitReconciliation、createTurnController、createHistoryService、createRuntimeFacade、createCoreOwner。原接纳、幂等、事务、投影、精确中断、并行读流/退出和结算算法继续留在原模块，没有第二套状态机。AdmissionResolver 使用同一已捕获 CallerAccess 和 Clock；必须显式提供派发/结算及独立收尾写范围，工具 Policy 不能替代这些方法访问和 owner 权限。多个真实消费者需要稳定方法快照，因此将原 CoreOwner 的数据成员读取提取为内部 [dependency-member.ts](src/dependency-member.ts)，两处实际复用，保留原 this，不执行 getter、遍历资源图或读取额外 disposer。

**启动由证据开放。** start() 返回同一个缓存 Promise，可信 checkStartup 至多调用一次，成功后才开放七个方法。缓存描述首次启动尝试；成功后再停止，重复 start() 仍返回原 Promise，但不会重新开放入口。boot 的检查必须确认 Storage/迁移/Host 写资格和遗留执行核对已完成；这里没有默认通过。startup-recovery.ts 已实现给定可信 root 目标的局部算法，boot 仍须提供完整获准工作集、当前范围和真实隔离/退出/领域记录检查。检查必须返回原生 Promise<void>，完成或拒绝前收尾本次资源；恢复提交未知时应持有 recovery.wait() 屏障，不能直接抛错而遗留本次恢复。不得等待本 Core 的 start/shutdown 形成自我排空环。停止会取消独立启动 signal，但 Core 保留并等待原任务；失败、停止或晚到成功均不能重开同一实例。非 Promise/非 void 返回被保留，startupUnconfirmed() 为 true，shutdown 返回 incomplete/wait-failed。正常检查拒绝且已确认收尾时，失败的 Core 可以关闭，但不能重启。

**门禁和有限排空。** 启动前、检查中、停止后或达到 maxFacadeCalls 时直接返回脱敏 HOST_UNAVAILABLE/retryable=false，不进入业务服务。容量按正在执行的 facade 调用计数，与 Controller 的 maxOwnedTurns 分开。允许的调用立即进入原服务，使 Caller/DTO/查询选项仍在首个 await 前捕获；finally 在成功、拒绝和异常后归还名额。stop 先关闭入口、取消启动检查，再复用 Controller.stop；shutdown 的共享原等待依次等原启动任务、已进入的七方法调用、Controller.wait。已进入的 Thread 写入仍接收真实提交结果；查询取消/关闭观察只结束自己的等待，不取消已接纳 Turn，也不能跳过原查询清理。取消后仍须等待 DriverRun.finished，某轮退出不 dispose 共用 Driver。

**未知单独保留。** Turn 接纳、进展/终态批次和操作未知继续使用 Controller 的独立登记/报告。ThreadService 返回未知创建时保留原 threadId，构造层立即停止新接纳并保留 pendingThreadCreations；最多包含停止前已进入的 maxFacadeCalls 个尝试。它是待核对定位，不授予任何 Profile/持久化权限；核对仍须重新解析可信范围，不能重跑创建。当前没有创建提交的负面证明或在线清除登记入口，shutdown 会在等实际工作退出后返回 incomplete/wait-failed，phase 保持 stopping，Host 须保存定位并接入后续可信恢复。该情况不塞入 Turn 接纳表或 indeterminateInvocationIds，也不伪造成数据库失败。此只读列表是本进程监督资料，跨进程接续仍待实现。

**ownership 和实现范围。** 构造只建立本地控制对象与一个启动 AbortController，失败只停止已建立的 Controller 并取消本地启动；没有已取得的外部租约/服务可回收，不调用输入对象的 close/dispose。正常关闭也不关闭借用 Storage、Driver 或观察后端；boot 仍负责确认完整退出证据后按既定顺序收尾。当前 owner 公开生命周期和未决观察，未公开 Controller 的在线修复方法，不能用它重新派发或恢复旧 owner。完整 RuntimeFacade、真实恢复/迁移、未决持久交接、Model/Context/Executor、网络和薄 boot 尚待逐文件实现。

**本地源码依据。** 重读 Codex ThreadManager::new/with_thread_id_generator 和 SessionServices：采纳显式依赖、发布前固定身份工厂、单 owner 的职责，不复制 Rust Arc/Tokio 或完整模型/MCP/插件集合。重读 DeepSeek AgentRegistry.closeInitiators/disposeInitiators/runWithInitiator：采纳同步封锁入口、追踪返回 Promise 并排空；其 Cordis/AsyncLocalStorage 与本项目显式 Caller 不兼容，未直接引入。重读 AgentLoop.prepare/setupAndPublish：采纳准备完成后发布、本次资源逆序收尾；原 raceAbort/raceAbortCall 的提前结束等待不能证明本项目原启动任务已退出，因此没有直接复用。运行代码直接复用的是上述已有组件及原成员捕获，只新增实际需要的接线、门禁和启动任务保留。

验证见 [装配运行时测试](tests/create-harness-core.test.ts) 和[编译消费者](tests/create-harness-core.types.ts)：空库到 Thread/Turn 的实际组件组合、多 Thread 共用 Driver、幂等/撤权、启动迟到/失败、查询/写入排空、期限/取消/容量、违约接线和两类提交未知。Storage、授权/恢复检查与 Driver 均为显式替身，不代表真实数据库或启动恢复已实现。


## 首期运行时门面与调用排空

源码：[runtime-facade.ts](src/runtime/runtime-facade.ts)。窄入口 `@browseros/harness-core/runtime/runtime-facade`，运行时仅导出 createRuntimeFacade。直接提取原工厂 enter/waitCalls、方法分发和未知创建保留，不引入第二套授权、状态机或通用容器。

CoreRuntimeFacade 从 core-api RuntimeFacade 派生九个已实现方法。RuntimeFacadeDependencies 借用 Thread、Turn、History 和事件服务的窄入口，使用正安全整数 maxCalls 和同步 onUnconfirmedThread。构造只捕获原数据方法并保留 this。App Server 取得 facade。原服务在首次 await 前捕获 Caller 和 DTO 并执行当前授权。

RuntimeFacadeOwner 的 open 仅允许初始封门态开放一次，由工厂可信启动检查完成后调用；stop 幂等封门，不能重新打开。未开放、已停止和容量满时返回 HOST_UNAVAILABLE/retryable=false，不进入原服务。所有七方法共用容量，finally 在成功、业务拒绝、同步抛错及异步 reject 后归还。wait 必须先 stop，多个等待者共用同一个屏障，只等待原调用真正退出，不取消查询、Turn 或借用后端。挂起调用不被超时观察或连接释放遗弃；完整 Core owner 继续先等启动，再等门面，最后监督 Controller 和未决事实。

未知 Thread 创建先封门、保留原定位，再通知完整 Core owner 停止；通知失败也不重开或删除记录。定位缺失的违约结果同样保持封门和未确认标记，排空 reject，不能报告安全关闭。pendingThreadCreations 只返回冻结定位副本，不是授权、负面提交证明或重试凭据。正常 wait 只证明调用排空，不证明未知创建提交已核对；工厂另检查定位并拒绝 stopped。该分支与 Turn/工具未知继续分开。

工厂直接组合 createHistoryService 与 createRuntimeFacade，新增必填 historyLimits，类型复用 HistoryServiceDependencies.limits，无隐式默认值。现有两处实际测试装配已同步；其他工厂消费者须显式提供此字段，CoreDependencies 原八项及 protocol/core-api 保持原形。其余服务构造和启动/关闭 ownership 沿用原实现。

实际阅读 [Codex thread_read/thread_turns_list](../../../../../../codex/codex-rs/app-server/src/request_processors/thread_processor.rs) 和 [SessionServices](../../../../../../codex/codex-rs/core/src/state/service.rs)：采纳薄方法分发、明确服务依赖和实例 ownership。实际阅读 [DeepSeek closeInitiators/disposeInitiators/runWithInitiator](../../../../../../deepseek-harness/packages/core/agent/src/index.ts)：采纳先封闭入口、追踪返回 Promise、退出后归还活动计数与共享排空。其 Rust/Tokio、Cordis/AsyncLocalStorage 归因与重入排空豁免不适合本项目显式 Caller 和完整关闭屏障，因此直接复用的是本项目工厂已有代码，未搬入上游运行模块。

专项测试覆盖调用透传、启动与关闭门禁、容量、失败、共享等待和未知创建定位。已授权事件页和事件流另用真实 WebSocket 与 SQLite 验证。 [门面测试](tests/runtime/runtime-facade.test.ts) · [工厂测试](tests/create-harness-core.test.ts) · [C5 闭环](../storage/tests/integration/native-loop-sqlite.test.ts)


## Core 执行面的关闭协调

本节的执行面关闭与下文恢复共享屏障配合；恢复接线须继续持有未知批次，不能只因原业务入口已停止就关闭其 Storage。

源码：[core-owner.ts](src/core-owner.ts)，窄入口 `@browseros/harness-core/core-owner`，运行时只导出 createCoreOwner。此模块借用已经建立的 Controller owner，当前不负责恢复、就绪认证、业务 facade 的全局门禁或整个 Host 后端关闭。

| 类型/入口 | 已实现职责 |
| --- | --- |
| `CoreOwnerDependencies` | 只借用 hostEpoch、Clock、Controller 的 hostEpoch/stop/wait、现有期限调度及显式观察容量；不扩展 CoreDependencies 原八字段 |
| `CoreOwnerPhase` | open/stopping/stopped 是本 owner 的本地阶段，open 不表示恢复完成或 CoreReady |
| `CoreShutdownOptions` | 可信 Host 的独立原生 signal 与绝对毫秒 deadlineAt，没有默认系统时钟或隐式期限 |
| `CoreShutdownReason` | 有限未完成原因；不把原始 cause 或 signal.reason 写进关闭结果 |
| `CoreOwnerSnapshot` | 原等待是否挂起、最近报告、观察者/待释放计时器数、停止失败与清理未知；report=null 不是零活动 |
| `CoreShutdownResult` | stopped/incomplete 独立分支；stopped 的 snapshot.phase 固定为 stopped |
| `CoreOwner` / `createCoreOwner` | stop、inspect、shutdown；唯一执行控制/事实 owner 仍为 Controller，App Server 只取得 facade |

**直接复用与可信绑定。** Core owner 不重新追踪 Turn、猜测 Driver 结果、写事实或重做副作用，只消费已有 TurnControllerWaitReport 的 accepting、preparing、executions、admissions。Controller owner 新增只读 hostEpoch，由其实际构造上下文固定，Core owner 在任何 stop 前核对同 Host。原 owner 未公开 Host 标签，单凭 stop/wait 无法在操作前验证此关联，这是真实消费者引出的 Core 内部元数据补充；手写该内部 owner 的替身须补入 Host 标签，protocol/core-api 和公共 wire 未改变。方法从原实例捕获并保留 this，不执行 getter，也不遍历其额外 disposer/循环资源图。

**停止与观察分开。** stop 同步委托一次，重复调用不重新取消/派发；停止抛错会保留原内部 cause 并再次抛出，shutdown 则仅返回 stop-failed，不把失败当作已建立停止屏障。合法 shutdown 总会先请求停止，即使该次观察信号已取消或期限已到；畸形选项在任何动作前拒绝。停止不撤销已经提交的接纳，相关取消/终态和收尾写权限仍由原 Controller 处理。

整个 owner 同时至多持有一个正在进行的 Controller.wait，不将任一观察者的 signal 传入原等待；原 Promise 持续监督并只接受真实 Promise。并发 shutdown 各有独立期限/取消和有界观察条目，超时/取消只删除本次条目与监听，不在永不结束的原 Promise 上累积独立 then 闭包。即使观察者全部离开，原等待句柄仍持有，晚到成功/失败继续更新本 owner。一次等待返回未决或失败后，后续显式 shutdown 才重新读取；不自动轮询、核对数据库、执行 Driver 或重跑事务回调。

**必须有完整排空证据。** 只有报告明确 accepting=false、preparing=0、executions/admissions 均空，且停止未失败、原等待已返回、本协调器观察者/计时器全部释放并无未知清理，才能成为 stopped。进程内报告只记录已观察状态，不是另一份权威账本；非法/跨 Host 报告不得裁剪为空或补造零值。单轮退出、控制调用、提交未知和原接纳定位全部复用 Controller 的报告，未知 invocation 不混入提交未决。本次观察返回 deadline/cancelled 与其后实际已停止的阶段可以不同，迟到事实不改写已返回的观察结果。

**只释放自己取得的资源。** 本模块仅取得每次观察的 abort 监听与计时器，按逆序释放。计时器提前通知或墙钟倒退时重排；释放抛错保留原函数，后续显式 shutdown 才重试该幂等释放。停止或释放回调意外返回异步工作时保留并观察该返回值，标记清理未知，不把 TypeScript 的 void 当作退出证明，也不重复调用该异步副作用。缺失释放句柄同样保留未知状态。调度器抛错前尚未移交的准备资源归调度器回收；本构造函数不取得服务资源，构造失败不 dispose 输入。

Boot 必须停止外部接纳，并在执行面确认停止后按实际 ownership 关闭 Driver/其他服务、独立限时关闭观察后端，最后关闭 Storage/释放 Host 写入资格。Core owner 不持有这些关闭权，也不提供任意 disposer 数组或服务容器。createHarnessCore 已在它的窄桥接上补七方法门禁、启动及非 Turn 调用排空；恢复/迁移、跨进程未决接续与真实 Host 关闭组合仍待实现，stopped 不表示这些步骤已完成，也不允许复活旧 owner。

**源码依据。** Codex shutdown_all_threads_bounded 保留未完成 Thread，AgentTreeShutdown 的 request/wait 把封锁新启动、持续等待与外层持久化交接分开；采纳未决保留和观察取消不抛弃原关闭。DeepSeek Scope.dispose 复用同一关闭 Promise 并等待 Fiber inertia，AgentRegistry 先 closeInitiators 再等待活动边界；采纳共享等待和先关闭接纳。其 Rust/Tokio 或 Cordis/AsyncLocalStorage 生命周期不能直接引入本 Core；本轮实际复用本项目的 Controller owner、报告、Clock 和期限调度契约，没有迁入上游服务容器或资源图。

本轮新增 58 项 owner 测试和 3 项现有 Controller 组合测试，验证真实接纳/取消/结算协调在事务/Driver 替身下经过新 owner 关闭；不证明真实 SQLite、权限后端、外部资源退出或完整 Host 启停已经实现。仅编译消费者另检查 8 项类型关系与 12 处职责/关闭权拒绝。

## Caller 方法访问解析

历史专家观察的授权目标只保留原 `threadId`、`turnId`、`acceptedSeq`。[原接纳解析](src/runtime/turn-admission.ts) 从规范请求的唯一文本项及已固定的专家版本生成候选指纹，仍必须调用 `findRootExpertTurnAdmission` 做完整请求比对。政策回调看不到原文或凭据。

[authorizeAgentList](src/access/caller-access.ts) 沿用目录只读授权与[返回范围核对](src/access/service-boundary.ts)。`agent/list` 只接受空对象，授权目标为空。Profile 和主体取自本代认证连接，目录逐项可见性由专家注册表核对。读取不会取得 Thread、模型调用、委派或审批权限。

[authorizeAgentExpertSkills](src/access/caller-access.ts) 单独授权 `agent/expert/skills/read`，只把 `expertId` 和 `expertRevision` 作为读取目标。[服务边界](src/access/service-boundary.ts)核对原方法、主体、目标和返回范围。签名入口还要取得同一范围和策略版本的目录读取许可。此操作不产生模型工具作用域。

[authorizeAgentDiscoveryRefresh](src/access/caller-access.ts) 为 `agent/discovery/refresh` 申请独立写权限。授权结果必须匹配原 Caller、Host、操作、`afterDiscoveryId` 与访问种类。Host 同时核对目录读取与重新发现两个范围，按当前 Profile 启动下一批网络发现。此操作不写入 Thread、Turn 或 SQLite 事件，目录观察仍沿用只读授权。

[authorizeAgentExpertCandidates 和 authorizeAgentExpertRegistration](src/access/caller-access.ts) 分别解析候选读取、原请求核对和注册写入。候选读取的授权目标为空，后两者的策略目标仅为专家 ID 和配置版本。[返回范围核对](src/access/service-boundary.ts)逐项匹配原请求 ID、前驱、配置、方法与访问种类。Host 另核目录、候选、回执和发现权限，不能凭目录读权限发起网络操作。

[运行时注册列表和移除授权](src/access/caller-access.ts)分别解析 `agent/expert/registration/list`、`agent/expert/unregistration/read` 的读范围和 `agent/expert/unregister` 的写范围。[服务边界](src/access/service-boundary.ts)核对完整原请求、Host 代次、Profile、主体和读写方向。目录读取、专家启停与移除互不代授权。原注册、配置摘要和启停版本由正式 Host 与 SQLite 在提交前再核对。

[专家配置换版授权](src/access/caller-access.ts)将可信后继读取、换版回执核对、显式换版分开授权。[服务边界](src/access/service-boundary.ts)按原请求核对 Host 代次、Profile、主体、访问方向与授权范围。写入还需 [Native Host](../../../apps/server/src/harness/native-expert-config-change.ts)逐项核验目录、启停、原注册、后继、回执、换版写入和重新发现授权。配置确认不授予模型工具或任务派发权。

[authorizeAgentExpertSettings 和 authorizeAgentExpertEnabled](src/access/caller-access.ts) 为配置读取与启停申请独立范围。读取的授权目标为空，启停只暴露专家 ID、可信配置版本和目标状态。[返回范围核对](src/access/service-boundary.ts)还要匹配原行版本、发现前驱、身份与访问种类。正式 Host 另核对目录读取，启用时再核对重新发现许可。已有模型、委派、审批和取消授权不变。

工作区结果预览有独立的 `workspace/read/result` 读取授权操作，通过原 Thread 和 Turn 核对目标。产品 Host 将此授权授予固定的内部调用方，并由签名扩展票绑定的连接借用查询。 [访问解析](src/access/caller-access.ts)

`workspace/read/admission` 授权针对原 Thread。查询复用根 ToolTask 的规范化请求、主体及工具指纹比较，返回已提交的原接纳回执或空值。同键变更输入按原规则返回请求冲突。 [接纳核对](src/runtime/turn-admission.ts)

源码：[caller-access.ts](src/access/caller-access.ts)。窄入口为 `@browseros/harness-core/access/caller-access`，`createCallerAccess()` 构造访问解析器。`authorizeModelList()` 先捕获原 Caller，再复用共享边界校验已解析的主体、方法、Host、参数及读权限。

| 类型/函数 | 职责 |
| --- | --- |
| `CallerAccessMethod`、`CallerAccessRequest` | 当前支持的访问方法与其 protocol 参数配对，参数采用嵌套只读视图 |
| `CallerAccessTarget`、`CallerAuthorizationRequest` | 向可信授权器提供 Caller、方法、最小目标和预期持久化访问种类，不传输入正文、游标、预算或审批决定内容 |
| `CallerAccessDecision`、`CallerAccessAuthorizer` | 必须显式注入的可信判断；拒绝只返回 allowed=false，允许只返回 scopeId/policyRevision 引用 |
| `ResolvedCallerAccess` | 捕获的 Caller、完整已校验请求和 PersistenceScope，本次使用，不是长期授权凭据 |
| `CallerAccessResolver` | 冻结的 hostEpoch 与 resolve(caller, request, options?) 入口 |
| `createCallerAccess(hostEpoch, authorize)` | 构造绑定本 Host 的解析器，没有默认放行或 internal 豁免 |

方法访问与存储种类对应如下。read/write 区分读取与有副作用的控制操作。工具资源 readOnly、原生 grant 和实际派发分别管理。

| 访问种类 | 方法 |
| --- | --- |
| read | agent/execution/read、agent/list、agent/expert/skills/read、agent/expert/settings/read、model/list、preset/list、plugins/snapshot、diagnostics/read、diagnostics/export、rollout/export、thread/read、thread/list、thread/list/watch、thread/turn/locate、thread/turn/read、turn/read、events/read、history/read、history/watch、thread/subscribe（Core 的 openThreadEvents 准备入口） |
| read | browser/turn/admission、browser/turn/approval/read、browser/turn/approval/receipt/read、browser/turn/delegation/read、browser/turn/delegation/watch、browser/turn/result/read、workspace/read/admission、workspace/read/result |
| read | chat/turn/admission、skill/list、skill/read、mcp/list、service/catalog/watch |
| write | chat/turn/thread/create、chat/turn/start、mcp/discover |
| read | expert/turn/capability、expert/turn/admission、expert/turn/read、expert/turn/watch、expert/task/read |
| write | expert/turn/thread/create、expert/turn/start、expert/turn/approval/respond、expert/turn/interrupt、expert/task/refresh、expert/task/cancel、expert/task/cancel/approval/respond |
| write | agent/discovery/refresh、agent/expert/enabled/set、thread/create、thread/resume、turn/start、turn/interrupt、approval/respond |
| read | jobs/list、jobs/read、jobs/events/read、jobs/admission/read、jobs/watch、workflow/list、workflow/read、workflow/admission/read |
| write | jobs/submit、jobs/cancel、workflow/submit、workflow/cancel |
| read | diagnostics/access、context/read、artifact/read、artifact/release |
| read | plugins/settings/read、plugins/mutation/read |
| write | plugins/enabled/set |
| read | ui/contributions/read |
| write | ui/presentation/set |

[调用方核权](src/access/caller-access.ts)将显式 GetTask 接纳与只读快照分开处理。两者都必须携带原专家引用、原 Thread、Turn、请求键、原文摘要、接纳序号及本地任务句柄。刷新和取消另带同一任务上次管理接纳版本，取消还须显式确认风险。签名控制器复核原发送权限，查询只接纳固定的只读 ToolTask。重连只读取原证据。

[接纳解析](src/access/admission-resolver.ts)对工具任务强制只读，唯一例外是内部根执行在专用取消范围内绑定原任务、专家、发送线程和私有版本，且满足[固定请求约束](../core-api/src/ports/expert-task.ts)。[ToolTask Driver](src/drivers/tool-task-driver.ts)再核验唯一工具 `cancel_expert_task` 和唯一参数 `taskId`。外部写入仍需 ToolExecutor 的原调用审批、核销和派发占用。签名审批答复只能操作原任务上的本次管理执行，不能借用首次发送决定。原 `expert/turn/interrupt` 只停止本地 Turn。

thread/resume 虽不复活旧执行，仍是资源恢复命令，按写命令授权。初始化、健康、能力读取及精确取消订阅不属于此入口；特别是 thread/unsubscribe 的连接绑定和句柄身份仍归 App Server。thread/create/list 的授权目标为空对象，实际 Profile/主体取自 Caller，列表的范围过滤必须由对应存储范围落实；指定 Thread/Turn/审批的方法只传其真实目标 ID。

Caller 来自可信认证/初始化或内部 owner。connection 使用 protocol 的 InitializeSessionSchema，internal 严格捕获 profileId/subjectId；两者均校验 hostEpoch 并调用同一授权器。旧 Host 返回 HOST_UNAVAILABLE，不进入授权器；明确拒绝返回统一 PERMISSION_DENIED，不回显目标是否存在、主体或后端诊断。业务参数无法选择 Profile、subject、connection 或 Host，输入 getter、隐藏/额外字段、非法原型、未知入口/方法、方法与参数错配均拒绝。结构校验不能认证连接或证明 Caller 没有被可信代码伪造，真实认证仍由 Host 提供。

授权器必须在每次调用核对当前连接/内部主体有效性、方法权限、目标归属及策略，并在异步查询收尾时使用当前状态作出决定；本模块不缓存成功结果。授权器不能返回另一份主体、访问种类或目标来覆盖输入。成功范围的 Host、principal 与 read/write 由已捕获数据产生，授权器只提供权威 scopeId/policyRevision。该范围引用须由实际持久化点验证与主体/目标绑定，不能将一次允许当作可访问整个 Profile 的通行证。即使解析成功，后续读写仍须核对资源归属、当前权限和 Host fencing；订阅逐次投递也须重查权限。

请求、Caller、授权结果通过严格校验后捕获为独立副本；传给授权器的最小输入与返回的访问快照均深冻结。外部对象在等待期间改写不会更换此次主体或目标，调用者原对象不被冻结。拒绝结果只表示业务拒绝，非法可信适配器数据和后端异常继续 reject，由后续 Facade/App Server 隔离并脱敏；这里不吞掉基础设施错误或把异常变成空历史。

options 复用 RuntimeReadOptions，只捕获原生 AbortSignal，不把句柄交给 JSON Schema 或冻结它；已取消时不开始授权，异步授权完成后再次检查取消，取消时不移交访问快照。授权器必须配合 signal 收尾其自有查询资源；本模块等待授权器，不提供强制中止、不创建计时器或替其证明资源已退出。成功后 signal 不进入结果、不撤销已接纳 Turn；此准备取消与执行取消、存储结算写入的生命周期分别处理。

当前已实现的是严格访问入口及授权委托，不是认证后端、目标仓储、ACL 数据库、工具 Policy、预算/配置/资源 scope 解析或取消/结算监督。停止/撤权后不再派发仍须后续资源执行点落实；可信执行 owner 保存取消/失败/未知事实的持久化权限不能从已撤销工具权限推导，也不能通过伪造 internal Caller 获得，本文件不向业务 Caller 开放此类收尾权限捷径。

## 接纳前元数据解析

源码：[admission-resolver.ts](src/access/admission-resolver.ts)。窄入口为 `@browseros/harness-core/access/admission-resolver`，唯一运行时导出是 createAdmissionResolver。

| 类型/函数 | 已实现职责与接线要求 |
| --- | --- |
| `AdmissionRequest` | 可信 Caller、已读取的 ThreadSnapshot、原始 TurnStartParams 与 Controller 预分配的执行身份 |
| `AdmissionParent` | 真实父执行的元数据和父工具 Item；不携带旧 signal、完整模型历史或清理句柄 |
| `AdmissionPlan` | 配置、最大执行授权、预算账户/服务端上限、资源引用、绝对期限及可空父关联 |
| `AdmissionPlanRequest` | 只向可信委托传递 Host、principal、Thread、执行身份和请求预算，不传输入正文、连接身份或秘密 |
| `AdmissionPlanResolver` | 必需的可信元数据委托；无默认值，不取得租约、预留/扣减额度、提交记录或派发动作 |
| `ResolvedAdmission` | 原 Thread/请求、拟接纳时间、固定配置、待提交的上下文和独立 PersistenceScope；没有 acceptedSeq |
| `AdmissionResolver` | hostEpoch 与 resolve(request, executionSignal)；signal 必须由执行 owner 控制 |
| `createAdmissionResolver(callerAccess, now, resolvePlan)` | 捕获访问入口，强制方法授权后解析计划，再形成独立冻结快照；构造不开始查询或注册资源 |

入口先以 protocol 严格 JSON 规则捕获整份请求，再复用现有 CallerAccessResolver 授权 turn/start。Thread 的 Profile、请求 Thread 和执行 Thread 必须匹配，且 Thread 已有创建事实；旧 Host、明确拒绝、跨 Profile 分别由已有业务结果返回。未知字段、身份错配和可信后端坏数据继续 reject，由后续 Facade/App Server 脱敏隔离。这里不抢先判断 activeTurnId 或归档策略；幂等查询必须先于新接纳的互斥检查，相关事务尚未实现。

计划通过严格捕获固定配置 revision、AgentDefinition/revision、Driver/capabilities，以及 native-loop 的 Provider/revision/model 或 ACP 的独立 Agent/revision。Profile、AgentDefinition 与 Driver 必须和可信主体/Thread 绑定一致；没有运行中读取最新默认值、模型回退、凭据或服务实例。公共文本 turn/start 不能合成 tool-task 的确定性任务输入，遇到该 Driver 明确返回 CAPABILITY_UNSUPPORTED；未来工具任务使用独立输入入口。真实版本可用性、Driver 注册和能力匹配须由对应 owner/Registry 在接纳/执行点核对，结构校验并不能证明后端已存在。

有效预算的八项字段全部显式存在，null 表示本层无上限。非 null 数值复用 protocol 的预算 Schema。服务端/Agent、请求和父执行的上限逐项求最小，0 保持有效。子执行必须沿用父 accountId。接纳负责固定静态上限，模型账本在原写事务核对共享账户的累计模型额度。 [模型调用账本](#sqlite-模型调用账本与内部历史)

根 Thread 不能附带父关联；委派 Thread 必须提供同 Host/Profile 的真实父上下文，父子 Thread/Turn/AgentInstance 独立，并核对父 Item 的 Profile/Thread/Turn、工具类型、delegationId、childThreadId/childTurnId。lineage 的 parentTurnId、parentItemId、parentInvocationId 从实际关联推导，不用 RPC ID 或模型 call ID 替代；父子 seq 不比较，主体不强制相同。子执行的 readOnly 不能解除父只读约束。范围 ID 是不透明引用，无法从字符串计算授权交集，可信计划 owner 必须保证子范围受父最大授权约束，并在实际接纳/派发点核对私有委派记录、父执行存活、层级/串行限制及撤权；公共导航摘要不能证明这些权限。

Native Loop 接纳可附带宿主固定的 Skill 目录版本及技能引用。其读取授权由工具策略和当前技能 owner 复核。 [Skill 接线](../boot/README.md#技能目录与接纳)

存储写授权来自 CallerAccess，执行授权来自计划，两者的 scopeId/policyRevision 独立，执行 readOnly=true 仍可保存 Harness 事实。资源只有 scopeId、workspace 和 references 的非秘密定位引用，资源 owner 必须预先绑定实际作用域并负责租约/清理；字段本身不授予权限，解析器不取得句柄或创建 owner。停止/撤权后禁止新派发，以及可信 owner 在授权范围保存取消/失败/未知事实，仍须各消费点落实；不能把执行取消信号套用于必要结算写入。

元数据委托完成后读取注入时钟，检查非负安全整数和 timeout 加法安全性；期限取 owner 绝对期限、父期限和拟接纳时间加有效 timeout 的最小值，已过期返回 STALE_RESOURCE。没有默认时钟或计时器。Controller 必须将此拟接纳时间与快照原样提交，实际提交/移交前重查期限和权限，不能延长旧解析结果；Controller 已消费显式计时器处理本轮取消；真实调度后端与资源退出仍待验证。

请求和计划均形成独立副本并深冻结，异步等待期间外部改写不替换此次主体、目标或输入；原对象不冻结。原生 executionSignal 单独传递并保留在上下文，不进入 JSON，也不被冻结。已取消不开始授权；授权/计划 await 和最终移交前复核取消，取消以 reject 结束。委托必须配合 signal 收尾自有查询；本模块等待查询退出，不伪造已释放或强制打断不配合的后端。成功后的 signal 继续属于执行 owner，不得绑定 Client 断连、查询取消或订阅释放。

当前已实现的是接纳元数据准备，没有持久接纳承诺。现有 turn-admission/Controller 先查既有幂等接纳，避免为重试重新解析已固定配置，再对新请求核对 Thread 绑定/检查点、唯一身份、活跃槽位、权限/Host fencing、父 owner/预算及实际 Driver 可用性，同事务保存事件、公共接纳/投影及所需私有记录后才能执行。失败、提交未知或恢复不能凭这份快照启动 Driver、重做副作用或复活旧 owner。未补入 Model、Context、Executor、默认放行 Policy 或 Storage。

Native Loop 可捕获按 Profile 授权的 A2A 专家目录。只读列表通过原 `ToolExecutor` 及资源授权，过滤已失效的精确条目。 [接纳](src/access/admission-resolver.ts) · [专家目录及工具](../experts/README.md)

## 静态 Driver 注册与选择

源码：[driver-registry.ts](src/drivers/driver-registry.ts)。窄入口为 `@browseros/harness-core/drivers/driver-registry`，唯一运行时导出为 createDriverRegistry；DriverRegistry 为类型。

| 类型/函数/成员 | 职责与边界 |
| --- | --- |
| `createDriverRegistry(drivers)` | 消费现有 CoreDependencies.drivers；完整校验成功才返回注册器，不构造 Driver、不取得实例所有权 |
| `DriverRegistry.descriptors` | 按输入顺序捕获的 DriverDescriptor 嵌套只读副本，不含函数、实例、连接信息或授权 |
| `DriverRegistry.resolve(kind, capabilities)` | 从固定 configuration.driver 取两个字段，严格核对后返回对应 CoreDriver；具体种类与联合选择均保留输入配对 |

注册只允许 protocol 的三类 kind，同一类即使重复传入同一实例也明确拒绝，不能覆盖、择一或静默跳过。列表必须是普通、稠密的数据数组，不允许访问器、自定义迭代器、附加属性或数组子类。Driver 实例可以是 class，沿其自有/类原型读取四个必需数据成员；这些成员的 getter/setter 不执行而直接拒绝，原型方法仍被支持。实例其余字段、资源图、循环引用和 dispose 不读取、不作 JSON 校验。capabilities 单独复用 protocol 的严格 DriverDescriptorSchema 捕获，拒绝未知/隐藏字段、非法原型和 getter；不新增能力集合或放宽 Schema。

注册器、描述列表、描述、能力与借用对象均冻结，输入列表、原实例和原能力对象不被冻结。原列表改写、能力对象改写或替换实例方法不改变已捕获的描述与调用入口；方法通过原实例调用，保留 class 私有字段和 this。实际借用对象只有 kind、capabilities、execute、interrupt，运行时也没有 dispose 或其他实例字段；这不是沙箱隔离，可信 Driver 仍能通过其内部引用访问服务，owner 必须遵守实例 kind/能力不随执行切换的契约。

选择严格比较 interrupt、resume、steer、approvalBridge、contextInspection 的完整快照。false 同样要匹配，不把快照理解为需求子集；即使实际能力更强，也不静默替换本轮描述。缺少所选 kind 返回 CAPABILITY_UNSUPPORTED；能力不一致返回 STALE_RESOURCE，调用方须按所属命令语义明确失败或重新解析新接纳，不修改已接纳记录。非法输入抛错，由后续 Facade/App Server 隔离诊断。空列表合法但不代表有 Driver 可执行，失败查找不启动、关闭或回退任何实例。

```ts
// 后续 Core 构造从已注入列表建立静态注册器；这里只展示能力核对，不启动 Turn。
const registry = createDriverRegistry(dependencies.drivers)
const fixedDriver = admission.configuration.driver
const selection = registry.resolve(fixedDriver.kind, fixedDriver.capabilities)
```

这里刻意只消费 Driver 描述，不再次解析整份配置。模型/Provider/ACP 的版本存在性与权限归可信配置 owner/对应服务；Thread/主体、幂等、预算、Host fencing、持久接纳与当前派发授权仍须由各实际消费点核对。能力声明为 true 不开放新 RPC 或授予权限，静态查找成功也不证明实例进程、模型或资源实时可用。

构造和 resolve 都不调用 execute/interrupt/dispose。调用借用面时，只将原始请求/精确控制目标交给已捕获方法，并直接返回同一 DriverRun 或 Promise；不复制输入、不读取事件、不等待 finished、不缓存/重试单轮，也不把同步异常或异步拒绝转换为假成功。Controller/监督器仍须核对请求与 Driver kind、固定配置及真实执行身份，确认接纳提交后才执行，并同时消费 events、监督 finished 和提交唯一终态。注册器不提供接纳凭证、停止接纳或撤权门禁，不能用它绕过后续监督。

构造失败只丢弃本地 Map/副本，不回收输入实例，因为它没有取得这些资源；boot 只逆序回收自己实际创建的实例。正常关闭须先停止新接纳/派发并监督各轮，再由 boot/实例 owner 调用完整 Driver.dispose；Registry 无动态 register、replace、unregister 或 dispose，也不持有单轮/实例关闭权。后续 owner 关闭后仍需由 Driver/资源点阻止新执行，已借出的函数不能当作永久有效的派发许可。当前已实现局部执行面关闭协调；构造/启动恢复、具体 Driver 与真实清理验证仍待完成。

## 静态工具注册与撤销

`createToolRegistry()` 提供三项 Core 内部操作。静态装配方注册可信实现并保存撤销句柄。调用方先解析工具可见范围，再查找描述或核对固定引用。[tool-registry.ts](src/tools/tool-registry.ts)

| 操作 | 行为 |
| --- | --- |
| `register(definition, implementation)` | 校验并冻结 `ToolDescriptor` 的独立副本。装配方给出 `revision` 和 `schemaVersion`，注册表为每次成功注册生成 UUID 作为 `registrationId`。同一 scope 的 `toolName` 须唯一，owner、namespace 或版本不同也会冲突。 |
| `find(scopeId, toolName)` | 返回该 scope 下当前可见的纯数据描述。查无此项返回 `undefined`。 |
| `resolve(scopeId, reference)` | 按精确 scope 和工具名定位，核对 `registrationId` 和 `revision`，匹配时借出固定的执行方法。缺失、版本不匹配或撤销均返回 `undefined`。 |

注册可见范围由可信调用方显式提供。授权 scope、资源 scope 和当前策略要在执行链路各自核验。不同注册 scope 可以各自注册同名工具，首期仅支持显式 scope 和名称的精确匹配。

注册 owner 持有的 `dispose()` 同步撤销该条注册。已借出的执行方法此后会在进入工具前拒绝新调用。同名工具重新注册会获得新 ID，即使 revision 相同，旧引用也失效。释放前已开始的调用仍由实际运行 owner 排空或中断。底层实例及资源由实际 owner 清理。注册器用 `JsonValueSchema` 检查描述的输入输出 Schema 为纯 JSON 对象。执行链路的关键字与值校验由下文的 `prepareToolSchema` 提供。

### 上游源码复用

- DeepSeek Harness `47f943859bef60e4160492346772ded9b24f765a`。提取 `NamedEntries.insert` 的 `Map` 重复拒绝和幂等撤销逻辑，沿用其撤销旧条目后重注册的测试场景。此处以显式 scope 建索引，用同一个有效标记保护借出的执行面，并移除空 scope 表。源文件内保留 MIT 声明。`ToolRuntime.register` 的 `ScopedLayers.effect` 绑定 Cordis Context、继承覆盖和 Code Mode，当前注册契约使用独立固定引用。 [NamedEntries](../../../../../../deepseek-harness/packages/core/scope/src/store.ts) · [上游测试](../../../../../../deepseek-harness/packages/core/scope/tests/store.spec.ts) · [ToolRuntime](../../../../../../deepseek-harness/packages/core/tools/src/index.ts)
- 注册直接复用本仓库的 `ToolDescriptor`、`ToolRegistrationReference`、`JsonValueSchema` 和依赖成员捕获。 [注册契约](../core-api/src/ports/tool-executor.ts) · [协议 JSON 校验](../protocol/src/rpc/schema.ts) · [Core 依赖成员捕获](src/dependency-member.ts)
- Codex `67f0994b532b8740f14b5b738af7b7b2a915b1d6`。参考 `register_trusted_with_native_review` 的重复检查，以及 `ToolRouter` 交由 `dispatch_any_with_state` 查找已登记 handler 的边界。Rust 注册器按 `ToolName` 规范化命名空间，派发依赖 `Session`、`TurnContext` 与 `CoreToolRuntime`，因此作为设计对照。 [registry.rs](../../../../../../codex/codex-rs/core/src/tools/registry.rs) · [router.rs](../../../../../../codex/codex-rs/core/src/tools/router.rs)

## 工具输入和输出 Schema 校验

`prepareToolSchema(schema, target)` 接受 `ToolDescriptor` 的 Schema 和 `arguments` 或 `output` 位置。准备先校验关键字并固定 Schema，成功返回 `validate(value)`。每次校验先按自有数据属性捕获副本，再验证纯 JSON 和固定 Schema，成功交付冻结的完整 JSON 值。准备失败与值不匹配都通过 `ok: false` 返回带路径的诊断。 [tool-schema.ts](src/tools/tool-schema.ts)

首期支持单一 `type`、对象的 `properties`、`required` 和布尔 `additionalProperties`、数组的单项 `items`、标量 `enum` 和 `const`，以及恰好命中一个分支的 `oneOf`。对象属性默认开放。空对象和仅含 `title`、`description`、`default`、`examples` 标注的 Schema 接受任意合法 JSON。标注只描述约定，值保持原样。未知或错位的关键字在准备阶段失败，包含 `$ref`、类型数组等超出首期子集的写法。

协议检查拒绝访问器、隐藏属性、非法原型、稀疏数组、循环和非有限数值。工具层也保留上游对负零的拒绝，避免紧凑 JSON 往返时丢失符号。深层 Schema 和候选值使用迭代遍历。intent 准备已接入输入 Schema。派发前准备输出 Schema，工具返回后由结果模块校验实际输出。

### 校验器源码复用

- DeepSeek Harness `47f943859bef60e4160492346772ded9b24f765a`。提取 `checkSchemaNode` 和 `checkValue` 的关键字、迭代遍历、容器及精确 `oneOf` 匹配逻辑。用 protocol `JsonValueSchema` 和现有 core-api 类型替代上游 `dsh-session` JSON 类型、`dsh-llm` 错误依赖及 realm 检查。借鉴 `snapshotJsonValue` 和 `createSuccessResult` 先捕获再校验的顺序，以自有数据描述符复制并冻结，交付结构化诊断。`schema.ts` 的定义 DSL 与 `ToolRuntime` 执行回调属于上游装配。源文件保留 MIT 声明。 [json-schema.ts](../../../../../../deepseek-harness/packages/core/tools/src/json-schema.ts) · [校验用例](../../../../../../deepseek-harness/packages/core/tools/tests/json-schema.spec.ts) · [schema.ts](../../../../../../deepseek-harness/packages/core/tools/src/schema.ts) · [JSON 快照](../../../../../../deepseek-harness/packages/core/session/src/json.ts) · [ToolRuntime](../../../../../../deepseek-harness/packages/core/tools/src/index.ts)
- Codex `67f0994b532b8740f14b5b738af7b7b2a915b1d6`。`tools/src/json_schema.rs` 调整模型提交的 Schema 结构，`parse_arguments` 使用 Serde 反序列化成各 handler 所需的参数类型。这些 Rust 入口作为设计对照，当前校验器直接检查既定 Schema 与候选 JSON。 [JSON Schema 处理](../../../../../../codex/codex-rs/tools/src/json_schema.rs) · [参数反序列化](../../../../../../codex/codex-rs/core/src/tools/handlers/mod.rs) · [动态工具参数](../../../../../../codex/codex-rs/core/src/tools/handlers/dynamic.rs)

## 固定工具调用 intent

`prepareToolIntent` 是同步的 Core 内部边界。可信 Executor 提供原调用、注册可见 scope、已完成变换的参数、接纳时间、时钟和实际动作解析函数。模块按固定引用解析注册，核对模型 step、确定性工具任务或独立 MCP 的来源，捕获持久化所需的非秘密上下文。模型与工具任务的 Turn/父委派须与执行上下文一致，独立 MCP 使用自己的 client 和 audit 关联。两个 `AbortSignal` 均留在运行时。 [tool-intent.ts](src/tools/tool-intent.ts) · [ToolInvocationIntent 契约](../core-api/src/ports/tool-executor.ts)

最终参数通过固定输入 Schema 后，以紧凑 JSON 的 UTF-8 字节数强制 `maxArgumentsBytes`。规范序列化按 UTF-16 码元顺序排序对象键，数组按原顺序编码，标量采用 `JSON.stringify`。摘要为 `sha256:v1:` 加小写十六进制 SHA-256，哈希输入是 `browseros-tool-arguments:v1:<schemaVersion>`、换行和规范 JSON 的 UTF-8 字节。计量只包含规范 JSON。排序用于摘要和字节计量，冻结的参数值直接交给动作解析与最终 intent。每次成功准备单独分配 UUID 作为 intent revision，后续重查和提交核对沿用原 intent。

动作解析函数收到固定描述、同一份冻结参数和刚捕获的上下文。返回的非空实际效果须落在注册声明范围内，资源必须是合法定位引用。未知动作、非法或异步返回及解析异常均拒绝准备。有效期限取请求、上下文和从原调用接纳时间起算的注册超时三者的最早时间。准备前后检查取消与时限，并在返回前核对注册仍有效。Policy、Approval、权威落盘和派发由后续执行链路消费整份 intent。

### intent 源码复用

- DeepSeek Harness `47f943859bef60e4160492346772ded9b24f765a`。提取 `acp-snapshot` 的 `canonicalJson` 对象键排序、数组顺序和标量编码规则，改成迭代分块以支持深层参数、早停字节检查和同步 SHA-256。参数和结果共同使用包含 MIT 声明的 `tool-json.ts`。参考 `createExecution` 的参数快照与冻结，直接调用本仓库已经适配的 `prepareToolSchema` 和 `snapshotToolJson`。共享现有接纳的执行数据校验，保留对应预算规则。 [canonicalJson](../../../../../../deepseek-harness/packages/test-support/acp-snapshot/src/suite.ts) · [ToolRuntime](../../../../../../deepseek-harness/packages/core/tools/src/index.ts) · [执行数据捕获](src/access/execution-data.ts) · [紧凑 JSON 遍历](src/tools/tool-json.ts)
- Codex `67f0994b532b8740f14b5b738af7b7b2a915b1d6`。参考 `apply_pre_tool_use` 在输入重写时丢弃原评估、以及 `with_updated_function_input` 保留既有选择器关联的做法。Rust 的 `ApprovalStore` 绑定序列化会话缓存 key，本项目对应的是每次新 intent 版本及其后续一次性固定绑定。 [工具参数重写](../../../../../../codex/codex-rs/core/src/tools/registry.rs) · [审批 key](../../../../../../codex/codex-rs/core/src/tools/sandboxing.rs)

## 工具结果与提交确认

`captureToolOutcome` 物化执行边界明确提供的操作观察。派发前拒绝和取消使用空输出，操作结果未知使用 `indeterminate` 并保留派发位置。存在输出时用预先准备的输出 Schema 校验原值，复用委派引用与错误摘要的协议 Schema，并严格检查模型文本、artifact 引用及资源效果的形状。完整输出和模型反馈数组分别按紧凑 JSON 的 UTF-8 字节计量，artifact 和资源变化按数量限制。校验成功交付冻结的独立副本，保留 JSON null、空文本与适配器原始 coverage。 [tool-result.ts](src/tools/tool-result.ts) · [结果契约](../core-api/src/ports/tool-executor.ts)

输出无法规范化时仍返回原观察状态与派发位置。有效且单独满足容量上限的 effects 随本地核对证据保留。效果本身超限或格式无效时，原适配器负责保留其原始证据。较大的结果不会被截断后提交。调用方可用 `unconfirmedToolResult` 保留本次身份、固定引用、原 intent 与授权，此时 `outcome` 可以为 null。

`prepareToolResultCommit` 在事务前冻结本次实际要写入的终态，核对原 invocation、工具、来源、intent、授权以及存在的一次审批消费。事务完成后由 `confirm` 核对回执，只有确认为 `committed` 且完整终态匹配才返回 `recorded`。写入失败、回滚、丢失或矛盾的回执返回 `unconfirmed` 并保留规范操作观察。统一 Executor 使用此确认结果，结算后隔离观察通知。具体事务及已提交事实批次的投递属于账本适配接线。

### 结果源码复用

- DeepSeek Harness `47f943859bef60e4160492346772ded9b24f765a`。采纳 `createSuccessResult` 与 `materializeFinalResult` 的快照、Schema 校验和冻结顺序，直接复用仓库已适配的 `snapshotToolJson` 和 `prepareToolSchema`。`jsonValueBytesUpTo` 为完整紧凑 JSON 计量的对照。实际抽取本仓库 intent 已用的迭代分块代码供两处共享，保留摘要版本和字节边界。上游 `post-execute`/Cordis 投影与观察发布依赖其执行所有权，本模块将执行观察和账本回执分别处理。 [ToolRuntime](../../../../../../deepseek-harness/packages/core/tools/src/index.ts) · [字节计量](../../../../../../deepseek-harness/packages/code-runtime/code-runtime-worker-thread/src/output-json.ts) · [共用遍历](src/tools/tool-json.ts)
- Codex `67f0994b532b8740f14b5b738af7b7b2a915b1d6`。`ToolOutput` 将日志、模型响应和原始元数据分别提供，`dispatch_any_with_state` 保留实际 handler 结局并处理 PostToolUse 对模型反馈的调整。Rust trait、Session 扩展和模型截断用于设计对照。当前对写入回执直接复用 Core 的 `captureWriteConfirmation`，以同一份冻结终态做规范 JSON 完整比较。 [ToolOutput](../../../../../../codex/codex-rs/tools/src/tool_output.rs) · [ToolOutputSchema](../../../../../../codex/codex-rs/tools/src/output_schema.rs) · [实际派发与反馈](../../../../../../codex/codex-rs/core/src/tools/registry.rs) · [生命周期通知](../../../../../../codex/codex-rs/core/src/tools/lifecycle.rs) · [Core 写入确认](src/persistence/projection-transaction.ts)

## 工具最终派发

`dispatchTool` 消费原 `authorized` 快照、`ToolPolicyDispatchRequest` 与运行 owner 的期限信号。它捕获固定 intent、授权、活上下文和真实来源，对照注册、输入、Turn、审批消费与评估绑定，在占用前准备输出 Schema。最终 Policy 和实际工具使用同一份冻结 intent。 [tool-dispatch.ts](src/tools/tool-dispatch.ts) · [策略契约](../core-api/src/ports/policy.ts)

注入的 `claimDispatch` 负责在权威短事务中核对原账本版本、当前状态和预算，排他占用一次实际派发资格。只有返回原授权快照且回执为 `committed` 才继续。占用期间公开状态保留 `authorized`，便于 Policy 校验可派发性。已有占用、占用未确认或占用前阻断都返回 `blocked`，由原调用 owner 核对账本。占用记录与实际发送证据分别维护，恢复时按原调用核对发送窗口。

正面占用回执之后必须取得 `revalidateDispatch` 的明确 `allow`。回执须具有新的复核身份，并匹配原调用、intent、授权 scope 与策略版本。最后同步重新解析固定注册，检查调用、上下文、工具期限与批准有效期。占用后遇到已确认的派发前拒绝或取消，返回 `not-dispatched` 操作观察。工具适配器在实际资源点继续负责授权。

调用、上下文和期限信号经原生 `AbortSignal.any` 合成私有依赖信号，由调用内的转接器传递停止并解除监听。源上的其他监听器停止事件传播时，真实取消仍能传到派发检查。进入适配器后发布本地边界通知，继续等待原适配器退出。可信适配器可用 `toolBoundaryRejection` 报告原 intent 的明确失败、取消或未知。裸异常或无效的边界报告记录 `indeterminate` 和 `unknown` 派发位置，确认成功则进入结果模块校验并保留已观察 effects。

原占用核销后，发送期间丢失进入回执允许原账本提交 `indeterminate/unknown`。确认进入后丢失退出回执可记录 `indeterminate/dispatched`。派发状态由原连接的进入证据决定，结果由最终观察决定。 [实现](src/tools/tool-dispatch.ts) · [Native Gateway 联调](../storage/tests/integration/native-browser-gateway-sqlite.test.ts)

### 派发源码复用

- DeepSeek Harness `47f943859bef60e4160492346772ded9b24f765a`。提取 `fuseToolSignals` 的中止转接与解除监听，适配三路独立信号和原生读口，并保留 MIT 声明。借鉴 `dispatchToolBody` 的临界前检查与等待已进入的工具体，此处按实际边界证据保留迟到成功与未知。 [ToolRuntime](../../../../../../deepseek-harness/packages/core/tools/src/index.ts) · [上游取消测试](../../../../../../deepseek-harness/packages/core/tools/tests/tools.spec.ts) · [信号合成](src/tools/tool-signals.ts)
- 本仓库 SQLite 租约队列已用原生依赖信号观察实际取消。工具模块复用这一做法，保留 DeepSeek 转接器的提前解除与本次调用独立所有权。 [SQLite 租约](../storage/src/sqlite/connection-lease.ts) · [工具信号](src/tools/tool-signals.ts)
- Codex `67f0994b532b8740f14b5b738af7b7b2a915b1d6`。参考 `dispatch_any_with_state` 的调用预留、最新版审查与实际 handler 边界，以及 `ToolOrchestrator` 的审批和执行分工。Rust 的 Session 预留、Tokio 和沙箱/升级重试契约用于设计对照。实际运行代码复用本仓库注册、intent 数据捕获、事务回执检查、紧凑 JSON 比较和结果校验。 [派发与调用预留](../../../../../../codex/codex-rs/core/src/tools/registry.rs) · [ToolOrchestrator](../../../../../../codex/codex-rs/core/src/tools/orchestrator.rs) · [共用上下文](src/tools/tool-context.ts) · [写入回执](src/persistence/projection-transaction.ts)

## 最小工具 HookRegistry

`@browseros/harness-core/hooks/hook-registry` 导出 `createHookRegistry()`，类型位于 `hooks/hook-types`。六个扩展点覆盖上下文与模型准备、工具执行前后，以及 Turn 开始与终态提交后的通知。静态装配和 Cordis 注册桥接使用同一个 TypeScript Registry。

工厂配置包含 `hostEpoch`、`maxRegistrations`、`maxPendingObservers` 与可选 `onDiagnostic`。每项注册显式提供 `hookName`、`handlerId`、`ownerId`、`profileId`、`scopeId`、`capabilities`、`priority` 和 `timeoutMs`。`scopeId` 由消费点解释。工具按描述目录和适用能力匹配，实际能力授权仍由 Policy 决定。步骤与 Turn 通知使用已接纳的 Agent 定义 ID，`capabilities` 填空列表。所有消费点都精确匹配 Profile。执行顺序为 priority 升序、handlerId 字符顺序，同 Hook/Profile/scope 内 handlerId 唯一。

TurnController 在异步接纳开始前 `captureTurn(signal)` 固定 Registry revision 和注册集合。接纳成功后 `bind(context, agentDefinitionId)` 固定原 Host、主体、执行身份和 Agent 范围。上下文和工具调用都核对原执行绑定。新增注册和撤销仅影响新快照；旧 Turn 使用原处理器直到原执行、结算和短操作退出。快照属于进程内扩展状态，重启恢复不重新执行 Hook，也不增加持久事件或数据库版本。

变换 Hook 按顺序等待，输入参数与 ToolDescriptor 保持冻结；只返回候选参数，抛错可拒绝本次执行。每个返回值复用 `captureToolJson()` 校验 JSON 与原参数字节上限，最终仍经过 Executor 的 Schema、资源动作、Policy、审批和派发前撤权检查。既有 `transformArguments` 回调先执行，其结果再进入 Registry 管线。

结果 Hook 只读取 `recorded` 且有 intent 的已提交工具快照。结果被深度冻结，观察失败仅产生诊断，不修改原结果、不重试工具；历史查询不会重新触发。观察任务按一次结果占用一个容量槽，同一结果的处理器顺序启动。超时后可以继续后续观察者，但槽位保持到全部原 Promise 退出；容量已满则拒绝新的观察任务并报告 `capacity`。`onDiagnostic` 只得到 Hook/handler/owner 标识及错误类别，不带原参数、结果或异常正文。

`timeoutMs` 使用本地计时器并向处理器发送取消信号。超时/取消不表示原函数退出：变换原 Promise 纳入 `ToolRun.finished`，观察原 Promise 纳入 Registry 的 `drain()`。注册的 `dispose()` 同步撤销新快照可见性，随后等待旧快照和原任务退出。`retireOwner()` 在插件卸载期间暂停新快照；考虑 Cordis 会连带释放依赖消费者，销毁 Fiber 前保守等待全部当前 Hook 集合排空。处理器不退出时，Host 可结束本次关闭等待，但继续持有原资源与 SQLite 资格。

复用本仓库的工具 JSON 捕获、身份校验、Executor 的最终 intent/策略/审批链，以及 TurnController 原 owner 和退出屏障。查阅 DeepSeek `packages/core/scope/src/store.ts` 的 NamedEntries 精确撤销、`vendor/cordis/src/events.ts` 的 serial/waterfall 与 `packages/core/tools/src/index.ts` 的工具扩展；其 Context、scope 对象及可替代执行的 continuation 与本项目的冻结接纳和强制策略不同。Codex `codex-rs/hooks/src/registry.rs` 的 Rust/Tokio、命令/MCP Hook 与配置运行时也不能直接接入。新增部分是有界 Registry、快照租约、超时报告与原任务排空；没有移植第二套 Hook 总线。

工具扩展验证见 [Registry 回归](tests/hooks/hook-registry.test.ts)、[真实 SQLite 双装配](../boot/tests/hooks-composition.test.ts) 和 [Cordis 卸载](../cordis/tests/hook-registration.test.ts)。

### 上下文组装 Hook

`context/assemble` 处理器接收普通模型步骤编号和本次取消信号，按已接纳集合的顺序返回文本贡献。每个贡献含 `content`、`revision` 与原内容的 `digest`。Core 为贡献写入注册的 `handlerId`，以 `runtime-fact` 进入既有 `ContextAssemblyRequest.data`。原 ContextService 校验摘要和请求容量，按数据来源标注入模。 [Hook 类型](src/hooks/hook-types.ts) · [上下文组装](../context/README.md#组装入口)

普通步骤读到有效历史和剩余额度后，模型准备前固定一次贡献。当前步骤的压缩试算、检查点提交后重组及主请求重新准备使用同一批数据。模型监督先持久化已校验的请求，再将同一快照交给实际模型执行。处理器抛错、超时、非法结构或超限会阻断本步骤，摘要不符由 ContextService 拒绝。取消或超时会停止后续处理器，当前步骤和插件仍等原异步任务退出。 [普通模型步骤](src/loop/run-model-step.ts) · [SQLite 双装配](../storage/tests/integration/context-hooks-sqlite.test.ts) · [压缩重组](../storage/tests/integration/context-compaction-sqlite.test.ts)

上游源码核对了 Codex `67f0994b53` 的 `UserPromptSubmit` 附加上下文和原用户 Item 回归，以及 DeepSeek Harness `47f943859b` 的作用域组装 waterfall 和请求冻结、重建回归。采用其来源分离、顺序和请求相等的验收思路。Codex 使用 Rust 命令 Hook、Session 与 developer 角色。DeepSeek 使用 Cordis、dsh-scope 和 PromptAssembly。实际运行直接复用本仓库 Registry、已适配的 `captureToolJson`、ContextService 和模型账本。新增逻辑只负责 Agent 绑定、顺序收集文本贡献及接线。[Codex 来源聚合](../../../../../../codex/codex-rs/hooks/src/events/user_prompt_submit.rs#L115) · [Codex 用户 Item 回归](../../../../../../codex/codex-rs/core/tests/suite/additional_context.rs#L35) · [DeepSeek 组装](../../../../../../deepseek-harness/packages/core/system-prompt/src/index.ts#L467) · [DeepSeek 请求重建](../../../../../../deepseek-harness/packages/core/agent-loop/tests/request-reconstruction.spec.ts#L566)

### 模型准备 Hook

Native Loop 读取活跃执行和预算后，先等待 `context/assemble`，再在 `ModelService.prepare` 前运行 `model/prepare-request`。处理器接收冻结的 `step`、`model`、`settings` 和本次 `signal`，按接纳时固定的 Profile、Agent 定义和注册顺序逐个返回完整的生成设置。Core 使用有界 JSON 捕获和 `parseModelSettings` 检查返回值，每个处理器只能维持或降低上一个设置的 `maxOutputTokens`。其余生成参数继续接受适配器校验。异常、超时、注入额外字段或超限会阻断准备。取消和超时沿用原异步任务的退出屏障。 [Hook 类型](src/hooks/hook-types.ts) · [步骤接线](src/loop/run-model-step.ts)

普通步骤固定一次变换结果。压缩摘要使用自己的生成设置，摘要结算后的主请求按最新余额再次限制输出。模型监督复用模型选择与设置的相等校验，先把最终组装的请求写入 SQLite，再交给适配器实际执行。历史读取或回放没有 Hook 消费点。 [模型监督](src/loop/model-run-supervisor.ts) · [SQLite 双装配](../storage/tests/integration/model-prepare-hooks-sqlite.test.ts) · [真实压缩回归](../storage/tests/integration/context-compaction-sqlite.test.ts)

- DeepSeek Harness `47f943859b` 的 `buildRequest` 在 `llm.prepareCall` 前等待 `agent/request` waterfall，固定解析后的配置和实际适配器，再用请求头重建输入。上游 waterfall 支持重选模型和重试。本项目保留接纳固定的模型选择，每个逻辑步骤只运行一次生成设置变换。直接复用本仓库已从 DeepSeek 适配的 `captureToolJson`、`sameToolData` 及既有 `parseModelSettings`，新增代码负责消费点、顺序校验与预算收紧。 [请求构造](../../../../../../deepseek-harness/packages/core/agent-loop/src/agent.ts#L404) · [适配器准备](../../../../../../deepseek-harness/packages/llm/llm/src/index.ts#L734) · [冻结与重建测试](../../../../../../deepseek-harness/packages/core/agent-loop/tests/request-reconstruction.spec.ts#L537)
- Codex `67f0994b53` 固定 `StepContext` 和实际推理设置。其 Rust/Tokio `model_request` 命令 Hook 是观察通知，stdout 用于诊断。这里沿用按步固定设置的边界，通过本仓库同一个 TypeScript Registry 执行可阻断的请求变换，并借用原 owner 和账本。 [步骤配置](../../../../../../codex/codex-rs/core/src/session/step_context.rs#L24) · [推理设置](../../../../../../codex/codex-rs/core/src/session/reasoning_effort.rs#L94) · [通知实现](../../../../../../codex/codex-rs/hooks/src/events/model_request.rs#L133) · [通知回归](../../../../../../codex/codex-rs/core/tests/suite/hooks.rs#L6110)

### Turn 提交后通知

`turn/started` 和 `turn/settled` 的回调接收 `{ event, signal }`。Registry 深冻结原协议事件的副本，并为每个处理器创建独立观察信号。Controller 在写事务确认后投递。若提交确认丢失，当前 owner 必须先在读事务中逐条匹配完整原批次，读事务返回后清除未决并投递一次。终态收尾释放 Turn 租约时，已入队的观察者继续持有自己的租约。 [协议事件](../protocol/src/events/lifecycle.ts) · [Controller](src/runtime/turn-controller.ts) · [Registry](src/hooks/hook-registry.ts)

首次 `created → running` 已提交时，即使派发前的复核随后拒绝，仍有开始通知。等待恢复只记录 `turn/status_changed`。启动前取消只通知已提交的取消终态。工具结果和 Turn 通知共享 `maxPendingObservers`，每笔通知占一个槽，直到本组原处理器全部退出。同步抛错、异步拒绝、超时和满槽只报告注册标识与错误类别。历史读取、投影回放和跨 Host 恢复沿各自路径读取持久事实。 [原批次与派发回归](tests/runtime/turn-controller.test.ts) · [SQLite 双装配](../storage/tests/integration/turn-hooks-sqlite.test.ts)

上游核对了 Codex `67f0994b53` 的开始、停止及中断 contributor。它依赖 Rust/Tokio 和分层 ExtensionData，任务收尾等待 contributor 后再发布完成事件。DeepSeek Harness `47f943859b` 固定监听集合并隔离逐个回调的异常，持久层另行缓冲写入。本实现借鉴两者的生命周期与故障用例，运行代码直接复用本仓库工具观察队列、冻结捕获和 Controller 的提交确认。 [Codex 生命周期](../../../../../../codex/codex-rs/core/src/tasks/lifecycle.rs#L17) · [收尾顺序](../../../../../../codex/codex-rs/core/src/tasks/mod.rs#L873) · [DeepSeek 监听快照](../../../../../../deepseek-harness/packages/core/session/src/index.ts#L377) · [写入缓冲](../../../../../../deepseek-harness/packages/session/session-persistence/src/coordinator.ts#L1123)

## 统一工具执行

`createToolExecutor` 实现 core-api 的 `execute/read`。装配方提供固定 Registry、当前 Policy、工具可见 scope 与可信 action 解析、审批决定等待、私有账本、时钟和期限调度。初始参数和 Hook 返回值都在捕获时校验紧凑 JSON 字节上限，超限即停止遍历。共享子树在每个出现位置计入字节，已捕获节点复用冻结副本和大小。最终参数再经过输入 Schema 与动作资源核对，形成策略、审批和派发共用的 intent。固定输出 Schema 在策略和审批前已检查，派发点继续核对当前固定注册。 [tool-executor.ts](src/tools/tool-executor.ts) · [参数捕获](src/tools/tool-json.ts) · [ToolExecutor 契约](../core-api/src/ports/tool-executor.ts)

账本按 `invocationId` 首次接纳。本地已有活跃 owner 时同步拒绝重复请求。账本回滚确认重复时，事件流交付接纳错误，`finished` 继续确认本次本地收尾。原调用的派发状态通过独立 `read` 查询。需要人审时，同事务提交最终 intent 和待决审批，审批绑定原 Profile、Thread、Turn、参数摘要和策略版本。原批准决定与账本中的实际审批匹配后，授权事务同时提交 intent、授权及一次性消费。独立 MCP 仅可使用明确免审批的路径。派发占用继续比较原授权版本，实际调用紧邻最终 Policy、固定注册、取消与期限复核。 [最终派发](src/tools/tool-dispatch.ts) · [协议审批](../protocol/src/app/approval.ts)

出站 MCP 注册使用原工具引用选择私有代次作用域。异步准备期间保留原已核销授权快照。适配器使用原活跃派发证明在网络入口复核当前策略，真实发包才通知 Executor 记录派发。发包前确认失败保留未派发结算。 [派发边界](src/tools/tool-dispatch.ts) · [MCP 调用](../mcp/README.md#发现接纳与派发)

适配器已进入本地派发边界时，Executor 调用 `recordDispatch` 按原授权版本及占用提交 `dispatched`。写入发生在实际适配器开始之后，最终 Policy 复核紧邻实际调用。独立 `read` 按阶段校验账本快照、intent、授权及派发位置，含输出时按原调用固定的输出 Schema 和容量校验。注册随后撤销也可读出合规的历史快照。远端接收由执行边界提供证据。 [快照校验](src/tools/tool-result.ts)

每次接纳的调用拥有单消费者有界事件流。只有匹配的提交回执会产生进展快照，流尾给出一个 `settled`。派发后等到有效期限且结果仍未知时，Executor 可在适配器尚未退出时先写入 `indeterminate`，写入无法确认则随 `unconfirmed` 交付原未知观察。晚到的明确结果按原调用和原账本版本核对，已确认的结果可由 `read` 取得。提前结束事件迭代仅取消原调用，`finished` 持续等待原适配器、账本写入和本地收尾。调用与审批计时器唤醒时以注入时钟复核绝对期限，提前唤醒会释放旧句柄并重排同一到期点。读入口使用独立查询信号并重新核对原调用的访问权。

输出无法规范化时，`retainObservation` 的回执须核对原快照和有界证据。未确认结果携带冻结的 `partialObservation`，保留原观察状态、已通过校验的效果与输出错误。证据写入未确认时由 `finished` 拒绝携带 `ToolObservationHandoffError.result`，调用 owner 即使提前退出事件流也能取得证据。超时事件关闭后，晚到结果的核对写入若未确认也通过这条退出路径交付。结果观察回调只收到一次冻结的流尾结果，失败与工具写入和派发分离。 [结果捕获](src/tools/tool-result.ts)

`createToolExecutionLedger()` 将 Executor 账本口接到统一持久化。审批请求、决定及结束与公共事实和投影一同提交，实际批准在授权事务内消费。占用事务核对原 Turn 和版本，并调用注入的 owner 与预算核验。参数校验前的失败和派发后的结算使用原主体，允许独立于调用信号保存证据。账本适配对审批服务提供授权点查和答复入口。Boot 从窄子路径装配 Registry、Policy、账本与统一 Executor，产品 Host 提供权威查询和审批等待。 [账本适配](src/persistence/tool-execution-ledger.ts) · [Storage](../storage/README.md) · [Boot 装配](../boot/README.md#core-启停装配)

### Executor 源码复用

- DeepSeek Harness `47f943859bef60e4160492346772ded9b24f765a`。直接适配 `notifyResult` 对同步抛错和 Promise 拒绝的隔离，以及计时器异步迭代器用 `Promise.withResolvers` 管理待读取与提前 `return` 的代码，保留 MIT 声明。单次流积压至多五项，独立等待原 `dispatchToolBody` 的职责用于监督晚到结果。上游的 Cordis、Agent Session 与内存审批答复依赖本项目外的运行时。 [Tools](../../../../../../deepseek-harness/packages/core/tools/src/index.ts) · [异步迭代器](../../../../../../deepseek-harness/packages/extensions/cordis-client-runner/src/client/timer.ts) · [ApprovalService](../../../../../../deepseek-harness/packages/interaction/user-approval/src/index.ts)
- Codex `67f0994b532b8740f14b5b738af7b7b2a915b1d6`。核对 `dispatch_any_with_state` 中的 PreToolUse、Native Review 和实际 handler，`InvocationReservation` 的活跃身份冲突，以及 `handle_task_abort` 的取消与任务结束处理。采用这些职责顺序作设计对照。上游 Rust/Tokio、Session 与沙箱权限升级依赖和本仓库 TypeScript 端口不同。 [派发](../../../../../../codex/codex-rs/core/src/tools/registry.rs) · [调用预留](../../../../../../codex/codex-rs/core/src/agent/host/invocation.rs) · [审批编排](../../../../../../codex/codex-rs/core/src/tools/orchestrator.rs) · [任务取消](../../../../../../codex/codex-rs/core/src/tasks/mod.rs)
- 直接调用 Core 的 intent、派发、结果确认、原生信号合成与 Caller 捕获。抽取已实现的调用身份和有效期限、事务回执完整匹配、可信依赖绑定，供统一 Executor 与原模块共用。 [intent](src/tools/tool-intent.ts) · [回执](src/tools/tool-result.ts) · [信号](src/tools/tool-signals.ts) · [依赖绑定](src/dependency-member.ts)

## 工具策略服务

`createPolicyService()` 实现 core-api 的 `evaluate()` 和 `revalidateDispatch()`。它复用 Executor 已规范化的最终 intent 并核对活上下文、执行实例、委派、固定注册及期限。Host 的 `resolvePolicy` 对每次调用提供绑定真实主体、原授权和资源范围、实际 intent 及有效版本的权威规则。当前 scope 和已核实的祖先逐层约束效果、能力及精确资源。任一只读约束只允许 `read` 效果。硬性拒绝优先于审批，缺失或无效规则返回脱敏拒绝。 [实现](src/policy/policy-service.ts) · [契约](../core-api/src/ports/policy.ts)

需要人工批准时，准备评估返回权威提供的脱敏文案和收紧后的期限。派发复核在同一只读事务内核对原 `authorized` 快照、已确认占用、无既有操作观察及必要的原消费，再重新读取当前策略。策略换版、撤权、能力或资源约束收紧及新的审批要求均可阻止实际调用。Executor 紧邻调用复核注册和取消，域适配器在实际资源点继续授权。产品 Host 仍需接入权威策略来源和审批等待。独立 MCP 复用同一复核流程，Host 在独立授权范围内核对客户端、资源和预算。 [策略单测](tests/policy/policy-service.test.ts) · [真实 SQLite 组合](../storage/tests/integration/tool-ledger-sqlite.test.ts)

本轮直接复用固定注册查找、工具上下文和 JSON 快照校验、原生信号合成及 `HarnessPersistence.read`。从 `tool-result.ts` 开放原 intent 校验供 Policy 使用，并让 `tool-dispatch.ts` 的准备评估与审批绑定校验兼供两处调用。 [intent 及快照校验](src/tools/tool-result.ts) · [原准备绑定校验](src/tools/tool-dispatch.ts) · [信号合成](src/tools/tool-signals.ts)

Boot 通过 `@browseros/harness-core/policy/policy-service` 复用 intent、策略绑定、限额和审批规则的捕获函数。Boot 适配器把权威读面组装为 `CurrentToolPolicy`，产品 Host 负责提供该只读查询。 [Boot 策略来源](../boot/src/factories/resolve-tool-policy.ts)

Codex `67f0994b53` 的 `intersect_effective_permission_profiles()` 对已物化的文件和网络权限求交集，`core/src/exec_policy.rs` 在审批编排前区分禁止、人工评审和放行。这里采纳逐层求交和禁止优先，规则以 Harness 的效果、能力及资源身份表达。Codex 的 Rust 沙箱与命令规则依赖具体执行平台。 [权限交集](../../../../../../codex/codex-rs/protocol/src/permission_profile_intersection.rs) · [执行策略](../../../../../../codex/codex-rs/core/src/exec_policy.rs) · [审批编排](../../../../../../codex/codex-rs/core/src/tools/orchestrator.rs)

DeepSeek Harness `47f943859b` 的 `guardReason()` 依序检查全局和 scope 链，`ApprovalService.decide()` 在等待答复前落实固定拒绝条件。本实现采用不可被后续允许覆盖的拒绝规则，并直接使用本仓库已适配的 DeepSeek 信号合成。上游策略绑定 Cordis 的 Session、Agent 与默认允许的 waterfall，本项目查验权威范围和 SQLite 的实际消费。 [执行守卫](../../../../../../deepseek-harness/packages/core/tools/src/index.ts) · [scope 容器](../../../../../../deepseek-harness/packages/core/scope/src/store.ts) · [审批服务](../../../../../../deepseek-harness/packages/interaction/user-approval/src/index.ts)

## Thread 创建与受控查询

源码：[thread-service.ts](src/runtime/thread-service.ts)。窄入口为 `@browseros/harness-core/runtime/thread-service`，唯一运行时导出为 createThreadService，另有五个类型。当前方法只有 createThread、readThread、listThreads，精确复用 RuntimeFacade 的对应签名；不把资源恢复或其他未实现方法塞入服务。

| 类型/函数 | 职责与真实消费 |
| --- | --- |
| `ThreadService` | RuntimeFacade 三个已实现 Thread 方法的 Pick，不另定义公共请求/结果 |
| `ThreadBinding` | 创建时选择的 AgentDefinition 身份与 DriverDescriptor，不含本轮模型、授权、预算或服务实例 |
| `ThreadBindingRequest` | Host、可信 principal 与可选的请求 agentDefinitionId；不传标题、连接信息或自选 Profile |
| `ThreadBindingResolver` | 必需的可信选择委托，负责默认选择、定义/Driver 可用性及定义访问权限；无默认放行，不取得资源或执行动作 |
| `ThreadServiceDependencies` | 复用基础依赖的 Host、访问入口、统一持久化、Clock 与 nextThreadId，另需已有 DriverRegistry 和 resolveBinding；不强制实例化其他服务 |
| `createThreadService(dependencies)` | 只捕获窄接线并核对 Host，构造时没有查询、写入、注册或资源取得 |

ThreadBindingResolver 是本服务的实际消费需求。CoreDependencies 仍为基础八字段；服务及 createHarnessCore 的窄参数均显式要求 resolveBinding，boot 须接入可信后端。它只选择 Thread 持久绑定，Turn 接纳时仍由 AdmissionResolver 固定当轮定义/Provider/模型或 ACP 版本；不在创建 Thread 时补造未消费的完整执行上下文、预算账户或 Model/Context/Executor。

所有入口先独立捕获 Caller/协议参数，再经过 CallerAccess 方法授权，核对委托返回的 Host、主体、完整方法/参数和存储读写种类。internal 同样授权；业务参数不提供 Profile、Driver、父子来源或权限。默认绑定必须显式注入；请求明确指定 Agent 时不能悄悄改成另一个。DriverRegistry 必须确认所选种类和能力快照匹配，之后才分配 Thread ID、读取时钟。ID 非空、时间非负安全整数，归属取可信主体；公共创建固定 origin=root、archived=false、activeTurnId=null，标题省略时为空字符串，保留原文。

创建仅调用一次 HarnessPersistence.write。回调先核对当前公共投影版本，再按顺序 threads.insert 暂存零水位 Thread、events.append(threadId, 0) 分配创建事实、复用 projectEvent(null, event) 得到公共检查点、threads.save(snapshot, 0) 和 checkpoints.insert。事实工厂核对分配位置的固定字段、Profile/Thread 与协议 schemaVersion/seq=1，不能改写身份或序号；append 返回值必须与本次工厂产出的完整事实一致。事务回调与事件工厂重复调用会被拒绝。本文件不自己分配 eventId/seq/occurredAt，也不比较事件时钟与 Core 墙钟来确定事实顺序。

只有 write 明确 committed 且本次回调完成后，才返回回调内已经校验并冻结的快照。临时 Thread、事实、公共投影及检查点不经其他写入口提交，也不提前广播；后续 Dispatcher 从权威日志投递。Storage 必须在实际写入点执行范围、当前权限、Host fencing、唯一约束、CAS 和原子性，并保证回调内可见自己的暂存写入。当前协调代码和替身测试没有证明真实数据库已满足这些条件。

确认 failed 时继续抛出内部 cause，交由 Facade/App Server 隔离脱敏；本回调始终请求 commit，存储若伪造主动 rolled-back 结果属于契约异常。indeterminate 或 write 意外 reject 都返回 RESULT_INDETERMINATE，保留原 threadId 且 retryable=false，不提供成功快照、不假定回滚、不重跑回调或重新分配身份。公共 thread/create 没有幂等键，不能自动再发一次来“修复”未知结果；创建可能已经提交。后续 owner/commit-reconciliation 仍须接入长期未决登记与只读核对，普通查询返回 null 不能据此证明旧提交永不会生效。本文件没有创建 Turn、占用执行槽位或取得需回收的运行资源。

readThread/listThreads 每次授权后各进入一个 persistence.read 快照。读取只物化 Thread 投影，不修复日志、载入模型历史或恢复/中断 Driver；可读取已授权的 root/内部 Thread 和活跃槽位。已授权范围内没有记录返回 STALE_RESOURCE。返回 DTO 严格捕获并冻结，同时核对真实 Profile、精确 Thread 目标和持久水位大于零；零水位只允许存在于创建事务内部，不能作为公开读取成功结果。

[`authorizeThreadTurnLocate`](src/access/caller-access.ts) 按原根和水位独立授予 `thread/turn/locate`，不授予 `thread/turn/read`、历史或控制能力。

[`authorizeThreadTurnRead`](src/access/caller-access.ts) 只为 `thread/turn/read` 申请原 Thread、Turn 与引用水位的只读范围。[Controller 的 readBoundTurn](src/runtime/turn-controller.ts)供普通执行查询和签名状态工厂共用。用同一事务的投影版本、Profile、原执行身份及线程水位复核 `TurnSnapshot`。非终态必须占原槽，终态必须已离槽。新 Turn 可以占用该槽，查询目标始终是原 ID。

[`authorizeThreadDirectory`](src/access/caller-access.ts) 使用当前连接的 Host 代、Profile 和主体，分别为 `thread/list/watch` 和 `thread/list` 解析只读授权。观察方法的授权目标固定为 `{}`。它不接收 Thread ID、游标或检索条件，也不调用通用事件订阅。Boot 在提示交付前复核两项授权，列表和选中快照仍交由 ThreadService 独立读取。

[调用方授权](src/access/caller-access.ts)从原请求提取 `searchHistory` 与 `includeInternal` 两个按需出现的标志。前者表示提供了 `query`，后者表示请求列出内部线程。默认列表授权目标仍为空，策略不接收查询文本或游标。正式 Native Host 拒绝这两类扩展读取，列表和点查只取得 [SQLite 根会话范围](../storage/README.md#thread-仓储)。保留内部执行所需的独立授权。

列表将 query、archived、includeInternal、limit 和不透明 cursor 原样交给 Storage；默认页大小和搜索执行属于存储实现，不将 cursor 当作 seq 或本地解析。授权须先于筛选和分页，省略 archived/includeInternal 继续采用协议的未归档/排除内部语义。Core 另行拒绝跨 Profile、重复 Thread、错误归档/内部过滤及超 limit 的坏页，不在内存静默过滤或补齐数据，以免破坏游标。允许带 nextCursor 的空扫描页，也不自动递归读取下一页；历史全文搜索不能从 Thread 标题摘要补造。

查询单独捕获 RuntimeReadOptions 的原生 signal，已取消时不开始授权或读取，等待授权/读取完成后仍检查取消，取消以 reject 结束并等待本次端口调用收尾。选项、Caller、目标和筛选在 await 前捕获，外部改写不替换此次读取；原对象和 signal 不被冻结。后端仍须配合 signal 释放查询资源，本服务不提供强制打断。创建命令不接受查询/连接取消选项，查询取消不会关闭 Thread、取消既有 Turn 或覆盖已经确认的提交。

当前没有 resumeThread 实现或“只读即可恢复”的占位：资源 owner、恢复授权、关闭、遗留状态核对及完整 Core Facade 仍待对应文件。没有新增数据库、Cordis、连接表、领域账本、内存权威 Thread Map 或后台执行循环；测试中的暂存副本仅用于协调断言，不能替代 SQLite 验收。

## 公共 Item 的固定边界历史查询

源码：[history-service.ts](src/history/history-service.ts)。公开窄入口为 `@browseros/harness-core/history/history-service`，运行时只导出 `createHistoryService`；已加入工厂的七方法 facade，共享门禁与排空。

| 类型/入口 | 职责 |
| --- | --- |
| `HistoryService` | 精确复用 RuntimeFacade.readHistory，只返回公共 Item 展示页 |
| `HistoryServiceDependencies` | 当前 Host、CallerAccess、仅有 read 的持久化面，以及显式 defaultPageSize/maxPageSize |
| `createHistoryService()` | 同步捕获借用方法，返回冻结的单方法服务；不取得外部资源 |

**实际复用。** 请求/结果直接使用 [HistoryReadParamsSchema/HistoryReadResultSchema](../protocol/src/app/history.ts)，Thread 使用 [ThreadSnapshotSchema](../protocol/src/app/thread.ts)，签名与读取设施复用 [RuntimeFacade](../core-api/src/runtime-facade.ts) 和 [HarnessPersistence/PersistenceReadView.items.history](../core-api/src/ports/persistence.ts)。两处真实消费后，将 ThreadService 原有 Caller、JSON/结果、持久范围和 signal 选项捕获提取到内部 [service-boundary.ts](src/access/service-boundary.ts)，原服务继续调用同一实现；成员捕获直接复用 [readDependencyMember](src/dependency-member.ts)。没有第二份历史 DTO、游标账本或完整模型历史。

`history/watch` 与 `history/read` 分别经 [CallerAccess](src/access/caller-access.ts) 解析授权。`authorizeHistoryWatch` 只申请原 Thread 的观察范围，`authorizeHistoryWindow` 按同一目标核对正文许可。两者均只向策略传递 `threadId` 和显式 `throughSeq`。观察不会读取 Item、打开生命周期事件流或推进 Client 游标。提交只唤醒 [Boot 的复核](../boot/src/factories/thread-history-watch.ts)，不改变 Turn 的执行归属。

在 [CallerAccess](src/access/caller-access.ts) 中，`history/read` 的授权目标只含原 `threadId` 和请求显式给出的 `throughSeq`，不含分页游标、正文或预算。正式签名产品按原根会话签发独立范围，复用 [HistoryService](src/history/history-service.ts) 的同事务核对与投影读取。目录、原始事件和实时订阅分别核权。未指定窗口的通用请求仍由原策略决定是否接受。

**逐次授权与有限页面。** Caller、原始请求和选项在首次 await 前捕获，随后每次解析 history/read 的当前访问权限；核对返回 Caller、原参数、Host、Profile、subject、授权关联和只读 access，拒绝替换目标或附加写权限。可信装配必须显式提供两个正安全整数，默认值不得超过上限；实际 limit 为 min(请求值或默认值, maxPageSize)。授权器仍核对原请求，存储只取得已授权 scope 与捕获的有限分页参数；不提供默认放行。

**一次快照、固定边界。** 单次 persistence.read 内先检查当前投影版本，再读取授权 ThreadSnapshot；不存在时返回 STALE_RESOURCE。普通持久快照必须有正水位；显式 throughSeq 超过当前可读边界同样返回 STALE_RESOURCE，不将请求静默改成较小边界。无 cursor 且省略 throughSeq 时，固定使用此快照的 Thread 水位；显式 0 允许返回事件前的空历史。带 cursor 且未显式给水位时保持省略，由 Storage 恢复原绑定，不能把新事件的当前水位套到续页。

返回页先经严格 Schema 校验，再核对授权归属、请求目标、固定水位、当前可读上界、有效页大小和 nextCursor 不重复原 cursor。Schema 继续保证 Item 创建序号严格升序、身份不重复、lastSeq 不越界，以及空历史页不能声称还有续页。坏页直接 reject，不裁剪、重排、递归补页或修复；空的末页可以成功，throughSeq 不从末 Item 序号推断。物化后的 JSON 独立冻结，读取视图不带出回调。

**存储与错误边界。** 本服务不解析、签发或缓存不透明 cursor。Storage 实现必须在 scope 下验证其 Profile/主体授权范围、Thread、投影版本、固定 throughSeq 和排序位置，并返回旧边界上的真实 Item 版本；不能筛掉已被更新的当前 Item 冒充历史完整页。Core 无法从一个不透明字符串和一页数据独立证明游标签名、跨页进展及完整性。当前 persistence.read/items.history 的失败契约是 reject，没有已声明的游标异常类型；后端失败原样保持进程内 reject，不凭任意 cause.message/data 猜 CURSOR_EXPIRED，不伪造空页或自动重试。真实 Storage 接线时仍须落实可信失败分类与 CURSOR_EXPIRED 的 snapshotThroughSeq，再由入口脱敏；本轮不改稳定 core-api/protocol 以假定具体后端错误。

**取消与 ownership。** signal 仅控制本次查询；已取消时不启动授权/读取，在授权、快照读取、历史读取及原 read 收尾后再次检查。取消不 race 丢弃原操作，仍等待后端 finally 释放本次快照；一个查询取消不停止其他查询或 Turn。构造只捕获借用的 resolve/read，保留原 this；没有 write、Driver、Clock/IDs、资源 owner、close/dispose 或模型请求能力。端口不返回完整模型历史，也不执行投影恢复或自动重做事实。

**本地源码依据。** 实际阅读 [Codex thread_read_response_inner/read_thread_view/thread_turns_list_response_inner/paginated_thread_turns_list_response](../../../../../../codex/codex-rs/app-server/src/request_processors/thread_processor.rs)：采纳查询与执行分开、分页交给存储、边界页和结果转换的职责。其 Rust ThreadStore、Turn 倒序分页及 live 状态合并不符合本项目固定 throughSeq 的公共 Item 页，不直接搬入。实际阅读 [DeepSeek SessionQueryEngine.readSession](../../../../../../deepseek-harness/packages/session-query/session-query/src/index.ts) 和 [SessionSearchCursor](../../../../../../deepseek-harness/packages/session-query/session-query/src/cursor.ts)：采纳不激活 Session 的独立只读查询、复制快照及提供方拥有不透明续页身份；其 Cordis、Session 事件模型、搜索 generation 和品牌类型不能直接充当本项目 cursor 校验器。因此运行代码复用本项目既有设施，上游用于职责和设计判断。

验证见 [68 项运行时测试](tests/history/history-service.test.ts) 和[仅编译消费者](tests/history/history-service.types.ts)，覆盖两种 Caller、撤权、固定/旧/零/未来水位、续页省略、页大小、坏后端/替换授权、取消后原读取收尾、独立物化、严格输入和只读构造。跨页示例使用显式版本页替身验证委托参数，未实现真实 SQLite 历史仓储、游标签名/保留期或完整模型历史；原 ThreadService 的既有测试一并回归。

## 普通文本的原请求接纳

[调用方授权](src/access/caller-access.ts)仅把方法、访问类别和目标 Thread 交给策略，新建目标为空。正文、摘要、预期水位及请求 ID 留在业务边界。[专用命令](src/runtime/chat-turn.ts)通过 Owner 接收一项文本。斜杠、感叹号、路径和 @ 引用全部按原文处理。

[接纳事务](src/runtime/turn-admission.ts)先核验同键旧记录，允许已离开活动槽的原请求返回原回执。新键要求未归档的 `native-chat` 原生根会话、整段历史同主体、预期水位仍一致且无活动 Turn。准备结束后在写事务再次校验，竞争同一水位的两个新键最多接纳一次。通用提交不能借用此专用 Thread。

`findRootChatTurnAdmission` 读取原接纳中的单项正文并复算指纹，按原 Profile、主体、Host 代、Thread、请求键、原输入和接纳前水位核对。它不调用模型。Host 换代后，旧键不能在新代重放。相同主体对既有会话继续输入新请求仍须重新授权、读取最新水位及核验历史。

## root Turn 的持久接纳协调

源码：[turn-admission.ts](src/runtime/turn-admission.ts)。窄入口为 `@browseros/harness-core/runtime/turn-admission`，运行时只导出 createTurnAdmission。

| 类型/入口 | 已实现或声明的职责 |
| --- | --- |
| `TurnAdmission` | 内部 admit(caller, params, signal)，接受 protocol 的完整 TurnStartParams；signal 必须来自 Controller 执行 owner |
| `TurnAdmissionDependencies` | 借用当前 Host、CallerAccess、AdmissionResolver、HarnessPersistence、Clock、三类所需 ID 及 DriverRegistry；CoreDependencies 原八字段不变 |
| `TurnAdmissionOutcome` | accepted、replayed、rejected、unconfirmed 四个独立联合成员，不能把重放/未知分支当作执行许可 |
| `TurnAdmissionPending` | 当前 Host/主体、完整原请求及拟分配执行身份，仅作未来提交核对的定位，不含 signal、资源或配置执行权 |
| `createTurnAdmission` | 捕获输入、准备元数据并协调一次写事务；不执行/取消 Driver，不发布通知或取得资源 |

**先查原幂等记录，再准备新执行。** 每次都先通过当前 turn/start 方法访问授权，再在一个读取快照按 Profile + Thread + clientRequestId 查原记录。完整比较已解析请求，保留文本空格、输入顺序、预算值以及预算省略/空对象的区别；不同输入返回 REQUEST_ID_CONFLICT。同请求始终返回原 created 凭据，即使 Turn 已终结、当前配置不可用或 Driver 已不在注册表中，也不重新准备配置、分配身份、写接纳或恢复历史 owner。subject/connection/Host 不属于幂等键，另一获准主体重放仍须通过当前授权；历史记录的 Profile、请求键及执行/凭据关联必须一致。

无原记录时核对已提交 Thread、空槽及首期支持范围，随后在事务外分配 Turn/AgentInstance/Item 身份，并调用已有 AdmissionResolver 固定配置与执行上下文，再用 DriverRegistry 精确核对所选能力。首期只接纳 root Thread 的公共文本请求，支持 native-loop 或 ACP 固定配置；委派和 tool-task 返回 CAPABILITY_UNSUPPORTED，待其同事务私有记录实际消费后再扩展。解析器仍负责配置、预算、资源引用的完整语义校验，本文件捕获有限副本并核对实际消费的主体、Thread、原请求、执行身份、根来源、配置绑定、写范围及同一个原生 signal，不另建配置 Schema 或授权来源。

**写事务必须重新判定。** 回调先再查原幂等键，命中则显式 rollback 返回原凭据或冲突；然后重新读取 Thread 和 activeTurnId，任何非空槽都拒绝，包括 cancelling，不替换/取消已有执行。准备期间 Thread 快照有变化，即使当前又为空槽也返回 STALE_RESOURCE，不自动重新解析或重跑事务；这是首期保守的准备失效策略。实际写入权限/撤权、Host fencing、唯一键、非终态唯一活跃槽位、日志 CAS 和投影 CAS 仍须由同一 Storage 事务最终落实。

读取不晚于当前水位的同版本检查点，并在同一写事务回放固定 `(afterSeq, throughSeq]` 后缀；没有检查点则从 thread/created 回放。逐页核对 Profile/Thread、固定上界、连续序号、跨页 eventId 及推进游标，拒绝缺尾/漏序/坏页；重建 Thread 快照必须与事务读取值完全一致。完整 Turn/Item 关联继续交给 projectEvent 校验，不要求 Storage 每次提交都有恰好位于当前头的检查点，也不以公共摘要补造完整模型历史。

在原日志头追加 turn/created，再追加包含原始输入的 user_message Item；复用 projectEvent 连续生成投影。同事务插入 created Turn、公共 Item、完整 PersistedTurnAdmission，按旧投影水位保存 Thread。SQLite 在提交时依事件间隔生成完整检查点。receipt.acceptedSeq 指向 turn/created，最终 Thread.throughSeq 还包含之后的 Item；两者不能混用。写工厂/事务回调都禁止重跑，分配位置及 append 回传事实须原样一致；提交前复核执行取消和固定期限，不能延长准备时算出的 deadline。

确认新接纳已提交后，`accepted` 返回不可变接纳记录和当前上下文。`replayed` 返回原凭据，`rejected` 携带业务错误。明确未提交的事务保留原异常。提交未知返回 `RESULT_INDETERMINATE` 和原核对定位。Controller 按完整原幂等键查验持久事实，一次空读取仍保留未决记录。 [编排 Turn 的接纳收尾](#编排-turn-的接纳收尾) · [启动恢复](#给定可信-root-目标的启动恢复)

可信 Native Browser Turn 沿用同一协调器和幂等键。重查核对原主体、完整请求和授予摘要，命中则返回原凭据。新接纳固定原 Tab 引用，分别在准备时、事务开始和提交决定前核对。撤权或重授造成引用失效时回滚本次接纳。持久记录只保存授予摘要。若提交确认丢失，Controller 核对原提交并仅作未派发终态收尾。 [接纳协调](src/runtime/turn-admission.ts) · [运行控制](src/runtime/turn-controller.ts)

`browser/turn/admission` 单独申请原 Thread 的读权限，策略目标不包含输入、授予指纹或请求键。授权读视图中，[findRootBrowserTurnAdmission](src/runtime/turn-admission.ts) 按原 Thread 与请求键点查。先排除旧 Host，再复用根接纳 `replay` 校验主体、完整输入和原授予指纹。未命中返回空值，命中由 Boot 继续核对原根及 Turn 投影。查询不解析活 Tab、不创建执行或调用接纳事务。

Browser 委派待决审批查询由 `CallerAccess` 单独核对读授权，按原 Thread 与 Turn 约束共享存储读范围。Boot 使用该范围读取原接纳和审批事实。 [CallerAccess](src/access/caller-access.ts)

产品可向原审批账本附加目标校验。校验在现有写事务中证明审批归属，首次决定还保留原产品授权的同步提交检查。检查通过时返回 `undefined` 允许事务继续。审批已过期时返回 `APPROVAL_EXPIRED`，原绑定失效时返回 `STALE_RESOURCE`。相同决定在通过归属核对后返回已提交凭据。 [审批账本](src/persistence/tool-execution-ledger.ts)

Browser 持久审批回执核对在 `CallerAccess` 中申请专用读范围。授权器取得原 Thread、Turn、调用及审批四个目标字段。Boot 在同一授权视图中读取决定。 [授权入口](src/access/caller-access.ts)

网页摘要委派通过 `authorizeBrowserTurnDelegationRead` 独立申请原 Thread 与 Turn 的读权限。`acceptedSeq` 随严格解析后的请求保留，供 Boot 在同一读视图核对原接纳。策略目标不接收子任务、工具参数或审批决定。[CallerAccess](src/access/caller-access.ts) 与[共享读范围](src/access/service-boundary.ts)沿用原身份核验。通过 [ToolExecutor](src/tools/tool-executor.ts) 暴露已有的 [captureToolInvocationSnapshot](src/tools/tool-result.ts)，允许事务内复核原 intent、授权和历史输出 Schema。[原委派输出封装](src/tools/delegate-agent.ts)按原容量复算子任务摘要、裁剪标记和模型反馈。校验不申请派发权，也不触发工具执行。

`authorizeBrowserTurnDelegationWatch` 为原根委派观察单独申请读权限。[服务边界](src/access/service-boundary.ts)只把原 Thread、Turn 交给策略，接纳序号留在已校验的请求中。每次补查仍由 [Boot](../boot/src/factories/browser-turn-delegation.ts) 在读前、读后核对同一授权。已有 `watchThreadCommits` 只唤醒受控读取，子线程标识由 Host 核实，客户端没有直接订阅该线程或执行工具的权限。

Browser 根 Turn 的网页摘要用 `browser/turn/result/read` 申请独立的正文授权。授权目标来自严格解析的原 Thread 和 Turn。Boot 在同一个受控读视图核对根接纳、审批消费及原 Browser 调用的已提交证据。 [授权入口](src/access/caller-access.ts)

signal 只作用于本次尚未接纳的准备/事务，调用方必须持有独立执行 owner；本文件不接受连接/查询选项，也不能单靠 AbortSignal 类型证明来源。提交后才到达的取消不能抹去已确认接纳，仍返回 accepted，由 Controller 阻止新派发、监督退出并保存终态或未知事实。后续必要结算须另用可信收尾写范围及期限，不沿用已取消的本轮信号。Controller 已实现移交后的资格/期限复核、退出监督与终态事务，具体后端仍待验证；持久接纳记录剥离 signal/resources，不复活历史授权或资源所有权。

## 已授权专家的单次根任务

[authorizeExpertTurn](src/access/caller-access.ts) 将专家与原版本作为授权目标，并按方法带入真实 Thread、Turn、审批与调用标识。正文仅进入接纳输入。[原文绑定](src/runtime/expert-turn.ts)固定序列化专家 ID、版本与未裁剪的文本，用 UTF-8 摘要绑定任务资源。专用入口由 Host 持有，普通 `turn/start` 不能占用 `native-expert-text` 线程。

[接纳事务](src/runtime/turn-admission.ts)优先核实同代、同主体、同线程的原请求。复用原请求键必须匹配历史输入和单个已捕获专家。查无记录时仅接受未使用的专用根线程，接纳前复核原执行权。`findRootExpertTurnAdmission` 从原接纳还原输入，核对摘要后走相同比较逻辑，不调用模型或工具。原任务停用后仍可核对接纳和请求停止本地执行。

[审批事务](src/persistence/tool-execution-ledger.ts)和[专家视图](../boot/src/factories/expert-turn-evidence.ts)共用 [canRecordApproval](../protocol/src/app/approval.ts)。仅 `running` 和 `waiting_approval` 可接受新决定，已提交的原决定仍可核对。

[Native Loop](src/drivers/native-loop-driver.ts) 只在 Host 提供 `requiredSingleTool` 时要求单一工具引用和一次对应提议。模型自报成功、错误工具或多条提议均不能完成任务。实际工具结算成功才完成本轮，不再把专家输出送回模型。不确定的派发按中断处理，具体终态沿用原控制器。其他 Native Loop 配置不改变。

## 接纳提交的只读核对

源码：[commit-reconciliation.ts](src/persistence/commit-reconciliation.ts)。窄入口为 `@browseros/harness-core/persistence/commit-reconciliation`，运行时导出 createCommitReconciliation 和同快照内的 readLocalDelegationCommit。

| 类型/入口 | 已实现或声明的职责 |
| --- | --- |
| `CommitReconciliationDependencies` | 当前 hostEpoch 与 HarnessPersistence 的 read 借用面；不要求写库、Driver、Clock、IDs、模型/工具或观察服务 |
| `CommitReconciliation` | 内部 reconcileTurnAdmission(scope, pending, options?)，消费现有 TurnAdmissionPending 和当前可信 owner 另行解析的 PersistenceScope |
| `TurnAdmissionCommitEvidence` | 同快照核对过的原 created receipt、当前 Thread/Turn 快照和实际执行身份；不返回配置、历史授权、预算、signal 或资源 |
| `TurnAdmissionReconciliation` | confirmed、conflict、pending 三个独立联合成员；每个分支保留稳定 pending 定位，不提供 rolled-back、retry 或启动许可 |
| `createCommitReconciliation` | 绑定当前 Host 与 read；每次调用只进行一次有限的一致快照查询，没有轮询、缓存、写回或事务重跑 |

**当前权限与历史定位分开。** 此服务是可信 owner 的内部协作面，不属于公共 RuntimeFacade，也不执行认证或方法授权。调用前必须由 owner 解析当前存储范围，Storage 在读取点继续核对实际权限和范围；不能因为 pending 有 Profile/subject 或历史 context 有 scopeId 就默认放行。scope 必须属于当前 Host、与 pending 同 Profile，允许显式 read 或 write 范围用于读取。pending 可来自旧 Host，当前获准的收尾主体也可以不同于原主体；跨 Host 查询只观察历史事实，不恢复旧 Host 的写入资格、执行 signal 或资源。

在一个 persistence.read 回调内先按 Profile + Thread + clientRequestId 找原接纳记录。未观察到记录时返回 pending/not-observed，不以 Thread 不存在、重复 null、超时、取消或原 Turn signal 已终止推断回滚。本文件没有“确认未提交”分支，因为现有端口不提供原事务最终退出/未提交的负面证明；后续 Storage/owner 若有真实消费需求，须单独设计并验证该证明，不能凭轮询次数或默认期限补造。

命中原键后，完整请求继续按 TurnStartParamsSchema 比较，保留文本空格、输入顺序、预算值及省略语义。历史根与本地委派接纳均须满足 Profile/请求键、receipt、context.execution 和 configuration 归属一致，委派另核对原关联与双流；历史配置/预算仅作有限数据捕获与关联复核，不重新加载最新 Agent、Driver 或模型，也不将历史权限交给执行入口。

随后从同一读取快照取得当前 Thread 和凭据指向的 Turn。核对 Profile/Thread、Agent/Driver 绑定、相同 throughSeq、接纳序号、请求身份及活跃槽位：非终态仍须占自己的槽位，终态不能继续占该槽位，另一新 Turn 已活跃不影响历史核对。读取固定窗口 `(acceptedSeq - 1, acceptedSeq]`，必须恰好一条对应的 turn/created，不能漂移上界、缺失、换类型或携带续页。复用已有 Turn projector 核对创建事实，并比较当前 Turn 的全部固定接纳字段；当前状态及时间仍按当前快照返回，原 receipt 永远为 created，不用最终 Thread 水位替换 acceptedSeq。

这是接纳提交的正面证据核对，不是全库审计或完整流水回放。事实、输入 Item、幂等记录和各投影的原子保存仍由 Storage 契约保证；本文件不读取公共历史/检查点，不假定输入 Item 必然紧邻接纳，也不从公共摘要补造模型历史。关联缺失/矛盾、未知投影版本、读取失败或接纳事实因保留策略不可读时直接抛错，交给 owner 隔离诊断并保留未决定位，不能返回假确认或假回滚。

**结果只表达观察。** 完整原请求一致且关联证据有效时返回 confirmed。attempt=matched 要求历史 Host、subject、Thread/Turn/AgentInstance 都等于拟分配尝试；否则为 other，表示原键已有匹配请求的另一尝试。即使 matched 也不返回 live context、资源或 DriverRun，不恢复 owner、不自动启动 Driver。原键已有不同完整请求时返回 conflict、REQUEST_ID_CONFLICT、retryable=false，并保留已核对的实际凭据/当前投影；该结果不证明原查询方的本地事务已经退出，也不允许覆盖现有键或自动重新接纳。

调用者输入、scope、后端有限 DTO 和返回证据独立捕获并冻结；getter、隐藏字段、非法原型及非 JSON 数据不会被克隆清洗后放行。查询选项只允许独立原生 signal，按描述符捕获，不冻结句柄；查询取消需等待当前读取收尾后 reject，不写 Turn、不释放活跃槽位、不改变提交事实或取消执行。原读取异常继续抛出供上层隔离，不装成“接纳失败”；重试一次只读核对必须由 owner 显式发起。

本轮没有建立未决 Map、另一份权威账本、自动恢复循环或全局清理服务；所有结果都保留定位，读取抛错/取消时 owner 也必须保留原定位。Controller 已接入本进程未决登记、显式核对和独立等待期限；持久未决接续、Core 关闭监督与启动恢复仍待实现。当前只处理 TurnAdmissionPending；Thread 创建无幂等键的未知结果、终态提交，以及工具实际结果未知/结果落库未知不是本服务已覆盖的情况，须随真实消费者分别扩展。

## 单轮 Driver 的读流与退出监督

源码：[driver-run-supervisor.ts](src/runtime/driver-run-supervisor.ts)。窄入口为 `@browseros/harness-core/runtime/driver-run-supervisor`，运行时只导出 superviseDriverRun，不引入新的基础依赖。

| 类型/入口 | 已实现或声明的职责 |
| --- | --- |
| `DriverProgressEvent` / `DriverProgressHandler` | 直接从 DriverEvent 排除 settled，Controller 按顺序异步处理普通进展 |
| `DriverRunViolation` | 首项 invalid-event、missing-result、duplicate-result 或 event-after-result，闭合协议异常不改作业务结果 |
| `DriverStreamReport` | EOF 或流读取失败；分别保留首个合法 DriverResult、首项协议异常及进展交付是否成功 |
| `DriverExitReport` | 原 DriverRun.finished 的 fulfilled/rejected，异常 cause 保持内部不透明引用 |
| `DriverRunFault` | 首项协议、进展交付、读流或退出异常的及时通知，后续各通道结果仍保存 |
| `DriverRunReport` | stream 与 exit 的独立观察集合，不是 Turn 快照或槽位释放凭证 |
| `DriverRunSupervision` | stream、exit、fault、finished 四个只读 Promise；owner 必须继续持有并监督原句柄 |
| `superviseDriverRun(run, onProgress)` | 从调用开始并行读流/监督退出；不执行 Driver、取消 Turn、关闭实例或持久化 |

**直接复用现有边界。** 原 [DriverRun/DriverEvent/DriverResult](../core-api/src/execution-driver.ts) 均为类型导入，没有增加重复 DTO；进程内窄事件由内部共用 driver-event 模块捕获。公共数据图规则直接复用 [JsonValueSchema](../protocol/src/rpc/schema.ts)，助手收敛直接复用 [AssistantMessageItemPayloadSchema](../protocol/src/app/item.ts)，状态、四终态和错误摘要直接复用 [TurnStatusSchema/TurnTerminalStatusSchema/TurnErrorSchema](../protocol/src/app/turn.ts)。没有将公共 lifecycle Schema 套在 Driver 输出上或补造 envelope/seq/时间戳。Promise、AsyncIterable 和顺序 await 直接使用平台能力，没有新增并发库、缓冲队列或服务容器。

**两个通道从开始同时观察。** 先为原 finished 安装原生 Promise 观察，再启动唯一事件消费。真实的跨 realm Promise 同样可观察，普通返回值/thenable 不被当作退出屏障；迭代入口只捕获一次并保留原 this。每条普通进展先校验并捕获冻结的 JSON 副本，再 await onProgress 后读取下一条，不预取无界队列；Controller 回调必须是有限处理，不能反向等待本轮 finished、流 EOF 或监督器总报告，否则会自行形成背压死锁。

stream 和 exit 分别在各自结束时提供报告；fault 在首项异常出现时立即 fulfill，供 owner 及时撤销派发、发出精确中断并监督后续收尾。健康路径的 fault 直到两通道均结束才返回 null。总 finished 等待两个已经归一化的 Promise，原始错误进入各自报告，不因一条通道失败就放弃另一条，也不提前将仍在等待的通道记作完成。该 Promise fulfill 只说明两项观察已收齐，报告仍可能包含清理 reject、协议异常或交付失败。

**明确结果必须是流末唯一 settled。** EOF、异常、助手 Item 收敛、退出屏障或迭代器最终 return.value 都不能替代结果；完成/取消要求 error=null，失败要求错误摘要，中断可为 null 或摘要。首个合法结果独立冻结，后续重复结果不能覆盖；settled 后进展为协议异常。invalid-event、缺失/重复结果和结果后进展分别识别，只保留首项协议异常，不积累无界事件/诊断。DriverEvent 的助手 ID/非空增量/公共载荷均严格捕获，但真实 Item 唯一性、开始/增量/收敛顺序、UTF-16 offset、安全整数及完整文本一致性仍由 Controller/公共投影与持久写入核对。

协议异常或 onProgress 同步抛错/异步 reject 后，停止向 Controller 交付新进展，仍继续校验并排空事件，保留后续首个合法结果，让正常遵守契约的 Driver 能解除背压并收尾。交付失败单独记录 cause，不解释其事务是否提交、不重跑回调、不把提交未知加入 DriverResult.indeterminateInvocationIds；实际调用/审批/预算与提交未决仍由权威仓储/owner 核对。已记录结果不因外部取消改写为 cancelled；首个结果中的调用引用也不是完整调用账本或隐藏 ACP 动作覆盖证明。

报告和通知外壳只读冻结，事件/结果有限数据深冻结；原 DriverRun、Promise、AsyncIterable、调用方对象和不透明 cause 不深冻结。服务句柄读取/迭代异常被归入对应通道，不对服务资源图做 JSON 序列化。cause 可能含 Error、循环或敏感后端信息，只供内部隔离诊断，不能原样发送给 Client。该函数不读取附加 dispose、不调用 iterator.return 提前结束流，也不持有 Driver 实例关闭权；boot/注册 owner 仍负责最终实例释放。

**监督结果与结算继续分开。** 正常路径须同时具备 EOF、合法唯一结果、无协议异常、进展交付成功及 finished fulfilled，然后 Controller 还要核对权威状态、取消竞争、全部在途活动/Item 和未决事实，完成持久终态提交，才能释放活跃槽位。异常路径的 stream/exit 报告不能替代实际资源核对；监督器观察到 Promise fulfill 也不独立证明真实 Chromium/SDK 已完成清理。

本文件没有 signal、Clock、定时器、重试、取消控制器或全局注册表，不启动/恢复执行，不为已有 DriverRun 重建第二个 owner。可信 Controller 须保证每次 execute 只建立一个消费监督，始终保留句柄；执行取消、停止派发、精确 interrupt、独立收尾期限和超时后的未决保留由它及 Core owner 负责。若流、回调或 finished 永不结束，总报告就保持 pending；owner 的限时等待不能把它改成退出确认或丢弃原句柄。ModelRun 有独立监督，统一 ToolExecutor 持有其工具活动的退出屏障。真实资源 owner、完整恢复接线和真实运行闭环仍随各自入口建设。

## 单次模型调用监督

`superviseModelRun()` 接收 Core 分配的 `ModelPrepareRequest`，将其中的调用身份、模型引用和设置复制冻结，借用已接纳的执行上下文。它通过 `ModelService.prepare()` 取得单次句柄，核对固定的模型版本和设置，再把冻结的 `call` 和已准备配置交给组装函数。组装返回的 `ModelRequestSnapshot` 必须与这两者一致。监督器以同一份冻结对象调用 `recordRequest()` 和 `execute()`。记录未确认、失败或取消时停止派发。输入的历史配对、来源和模型容量由后续 Context 接线校验。 [实现](src/loop/model-run-supervisor.ts) · [模型端口](../core-api/src/ports/model.ts)

调用方显式提供请求字节、事件累计字节和内容块数上限。事件字节按每个紧凑 JSON 事件累计，包含末尾完整结果。监督器并行消费 `events` 和观察原 `ModelRun.finished`，校验连续块和交错增量、唯一的 `settled`、重建结果、用量及 EOF。任何一侧发生故障时请求取消这一 attempt，仍等待另一侧结束。两者收尾后调用原 `PreparedModelCall.dispose()`，释放结果独立保留。准备在取消后才交付句柄时也等待原句柄释放。 [事件校验](src/loop/model-run-events.ts) · [退出观察](src/runtime/run-exit.ts)

报告用 `call` 关联合法的原 `result` 及 usage。调用方取消后到达的合法结果仍供记账和核对，`status` 为 `cancelled`。协议、读流或清理故障使 `status` 为 `faulted`，同时保留故障之前已经核实的结果。仅在 EOF、退出和释放均得到确认、结果允许继续且循环仍持有当前资格时，Loop 才可使用模型提议。工具提议还要求 `finishReason` 为 `tool-calls`，并经统一 ToolExecutor。未知用量继续保留为 `null`，从未收到可信结果的 attempt 也保留未知。 [FakeModel 测试](tests/loop/model-run-supervisor.test.ts)

直接复用本仓库的 JSON 冻结、字节计量、快照比较和 `TurnErrorSchema`，并从 Driver 抽取两处实际共用的原生退出观察。Codex `67f0994b53` 的 `try_run_sampling_request` 用 Rust 流和取消令牌处理显式完成、EOF、取消及已收到的用量。DeepSeek Harness `47f943859b` 的 `Agent.step()` 和 `BlockAssembler` 按块累计原文，调用层固定配置。其组装器接受缺少块开始的增量，并将缺少结束的情况默认成 stop，且没有独立 `finished`。这里沿用按块拼接的做法，使用 Harness 的连续序号和显式终态协议。DeepSeek `raceAbortCall()` 在取消后异步释放晚到结果，当前监督把释放纳入原 attempt 的等待。其 `executeToolCalls()` 的工具组调度属于后续 Loop 接线。 [Codex 流处理](../../../../../../codex/codex-rs/core/src/session/turn.rs#L2917) · [DeepSeek step](../../../../../../deepseek-harness/packages/core/agent-loop/src/agent.ts#L332) · [块组装](../../../../../../deepseek-harness/packages/llm/llm/src/assembler.ts#L36) · [取消后释放](../../../../../../deepseek-harness/packages/core/agent-loop/src/index.ts#L108) · [工具调度](../../../../../../deepseek-harness/packages/core/agent-loop/src/tool-calls.ts#L112)

## SQLite 模型调用账本与内部历史

`createModelExecutionLedger(persistence, clock).run()` 在真实 Turn 的写范围内借用单次监督。先提交同一份冻结请求，再派发。结算使用独立于原取消信号的短写事务保存监督状态、完整规范结果和用量。报告分别给出首次记录和结算的提交状态。只有正常停止或完整工具提议、结算已确认且当前信号未取消时才返回 `canContinue: true`。记录或结算确认丢失时，使用原执行、请求 ID、用途及 attempt 点查；同一请求不会因核对再次派发。 [模型账本](src/persistence/model-execution-ledger.ts) · [SQLite 仓储](../storage/README.md#私有模型调用仓储)

`createModelAttemptBudget()` 捕获已接纳执行的有效预算。普通 step 和辅助摘要共用该入口。账本在完整组装后取得输入 token 上界，再在原写事务中核对预算归属和累计模型次数、输入与输出额度，原请求与预留一起登记。辅助压缩继续在同一事务复核历史及调用方授权。拒绝时回滚，模型零派发。 [预算入口](src/loop/model-attempt-budget.ts) · [辅助请求](src/loop/run-compaction.ts)

`readHistory(scope, threadId, maxRecords)` 从同一授权快照取得仍生效的摘要、未覆盖的接纳输入、普通模型步骤、工具反馈和事件水位。工具反馈与原提议成组，保留实际 invocationId、完整 `modelContent` 和 `indeterminate` 状态。缺少真实终态反馈时整组等待配对。当前 Turn 和未知工具反馈单元为 required。每个摘要占用其首个来源的位置。每条有效摘要和未覆盖的输入、模型尝试、工具记录各占一个读取名额。普通模型和工具记录可以在水位相同时推进 revision，辅助压缩尝试保留在原账本点查中，检查点在提交后才推进有效历史 revision。超出读取上限时明确失败。 [Context 历史契约](../core-api/src/ports/context.ts) · [SQLite 组合测试](../storage/tests/integration/model-attempt-sqlite.test.ts)

监督器、SQLite 和 Context 直接复用同一套模型数据校验。Core 重建完整配对和保留标记，Context 核对历史边界再组装。真实组合测试通过 FakeModel、Core、SQLite、Context 和统一 ToolExecutor 验证。 [共用校验](../core-api/src/ports/model-data.ts) · [Context 模块](../context/README.md)

## Core 上下文压缩

[`runCompaction()`](src/loop/run-compaction.ts) 消费当前 step 的固定组装输入，以及 Context 返回的原计划和完整计量。Compaction 通过单次 Core 回调提交无工具的摘要输入。Core 按准备后的模型配置核对输入 token 上界、输出预留和模型容量。可信预算决策与模型尝试接纳共享写事务，拒绝时回滚。辅助请求使用独立逻辑 ID 和 `purpose: compaction`，复用原授权范围、单次模型监督和账本。原请求提交后才派发。结算确认且正常停止才可使用摘要，取消后已观察的用量仍入原账本。

写入前按持久重放规则替换原区间，用 Context 试算完整请求。新旧 token 上界须出自同一估算器版本，替换后上界不得增加。若仍需压缩，至少一项超限量须缩小，且其他容量限制不得出现或加重超限。试算无法证明容量进展时返回 `ineffective`，保留原有效历史和已结算的辅助用量。

检查点写事务在同一快照复核原接纳、当前运行状态、完整历史边界与覆盖单元。历史过期返回 `stale`。提交确认丢失时按原 ID、revision 和来源边界独立点查，未观察到同一记录就保留 `indeterminate`。确认提交后读取最新有效历史，用新逻辑请求 ID 和原 step 序号重新组装及计量。取消或后续组装失败仍保留 `committed`，此时 `assembly` 为 `null`。Context 返回的容量结果原样交回调用者，一次调用只尝试一次压缩。

直接复用 Core 的模型监督、账本、SQLite 范围与事务、已有 Context 组装。候选构造与提交前试算校验覆盖区间。试算与持久读取共用摘要单元和 revision 的生成规则。DeepSeek `47f943859b` 在写入前比较带包装摘要与原区间的 token，然后在替换后重新计量。这里沿用检查时机，以 Context 的完整主请求计量替换 Session token meter。Codex `67f0994b53` 在安装替换历史后重新计量，替换前核对历史代次与授权 owner。本项目用已接纳 Turn、SQLite 同事务复核和独立 attempt 适配。 [DeepSeek 写入前检查](../../../../../../deepseek-harness/packages/compaction/compaction-basic/src/region.ts#L373) · [DeepSeek 复测](../../../../../../deepseek-harness/packages/compaction/compaction-basic/src/index.ts#L318) · [Codex 替换与复测](../../../../../../codex/codex-rs/core/src/compact.rs#L425) · [Codex 替换检查](../../../../../../codex/codex-rs/core/src/session/mod.rs#L4540)

真实 SQLite 与 FakeModel 验证 Core 压缩入口、原请求与用量、事务竞争及重新组装，以及辅助摘要和普通步骤共用累计模型预算。NativeLoopDriver 通过 `runModelStep()` 消费压缩结果。 [真实 SQLite 集成](../storage/tests/integration/context-compaction-sqlite.test.ts)

## 普通模型步骤

`runModelStep()` 在同一读事务取得已接纳 Turn 的有效历史和模型预算余额。它用余额收紧 Context 输入上限与模型准备时的输出上限，并用同一个已准备配置组装请求。对于 `ready`，写事务再次核对原执行、完整历史边界和累计额度，使用 Context 计量的上界预留，再依照模型账本规则派发与结算。返回的原报告保留接纳、结算与 `canContinue`，供 Driver 判断可否使用模型输出。 [单步实现](src/loop/run-model-step.ts) · [模型账本](#sqlite-模型调用账本与内部历史)

组装得到 `compaction-required` 时，监督器等原准备句柄释放后报告 `skipped`，该次预检无持久模型尝试。配置开启压缩时，Core 将原计划和计量交给 `runCompaction()`。确认检查点并完成重放后，为同一个 step 分配新请求身份，通过新准备句柄及压缩后余额重新组装。每个 step 的压缩次数由 `maxCompactions` 限制。无进展、历史已变或检查点提交未确认时结束本次步骤。 [模型监督](src/loop/model-run-supervisor.ts) · [压缩执行](src/loop/run-compaction.ts)

参考 Codex `67f0994b53` 的 `run_turn()` 固定 step 上下文、采样前压缩和压缩后重读历史，以及 DeepSeek Harness `47f943859b` 的 `buildRequest()` 绑定准备配置、`step()` 消费当前会话历史和有界压缩后的复测。Codex 使用 Rust Session 与 Provider 客户端，DeepSeek 依赖 Cordis、Session surface 和 `PreparedLlmCall`。GensideAI 的现有 Context、模型监督、持久压缩入口和 SQLite 账本已提供这些职责的兼容执行面。本次直接调用这些模块，并让 SQLite 写入复用原账户的扣减逻辑。 [Codex 固定步骤](../../../../../../codex/codex-rs/core/src/session/turn.rs#L525) · [Codex 采样前压缩](../../../../../../codex/codex-rs/core/src/session/turn.rs#L1457) · [DeepSeek 请求准备](../../../../../../deepseek-harness/packages/core/agent-loop/src/agent.ts#L407) · [DeepSeek 有界压缩](../../../../../../deepseek-harness/packages/compaction/compaction-basic/src/index.ts#L319)

## 普通步骤的工具执行

`runStepTools()` 从 SQLite 核对当前 Turn、原普通模型请求和完整结算，再解析 `tool-calls` 中的提议。批次开始前核对模型请求中确实公开的工具、Context 的工具来源版本、组装时固定的注册引用以及提议 ID 的唯一性。空参数使用空对象。非法 JSON、重复提议或超出原工具可见范围的提议使整批停止。通过 JSON 解析的参数继续由统一 ToolExecutor 负责容量、Schema、Policy、Approval 和派发权威核验。 [工具步骤实现](src/loop/run-step-tools.ts) · [统一 ToolExecutor](#统一工具执行)

按模型原顺序串行借用 ToolExecutor。每次调用使用原模型身份和来源，采用由原提议派生的稳定 invocationId，并另行分配展示 Item ID。重复进入沿用原 invocationId，由 Executor 和账本拒绝重复派发。每次同时读取事件直至 EOF，并观察原 `finished`。只有结果确认提交且本地收尾成功才启动下一条。取消保留已启动调用的原观察，停止新调用。结算未确认或任一通道异常时，保留结果和原收尾错误供 Turn owner 核对。 [调用与收尾契约](../core-api/src/ports/tool-executor.ts) · [模型历史](#sqlite-模型调用账本与内部历史)

已提交的 `indeterminate` 也是原工具事实，可进入下一步历史。若初次确认结果先于本地收尾，收尾后只读原 invocationId 以取得已提交的迟到结算。组装继续从 SQLite 取得真实反馈。 [步骤工具集成测试](../storage/tests/integration/model-attempt-sqlite.test.ts)

DeepSeek Harness `47f943859b` 的 `tool-calls.ts` 提供可直接复用的 JSON 解码与空参数分支。这里以 protocol 校验有限 JSON，拒绝把非法原文作为字符串参数派发。其并行调度依赖 Cordis、分阶段 ToolRuntime 与 Session 日志。Codex `67f0994b53` 的 `handle_output_item_done()` 先记录提议，再将已启动调用交由 `drain_in_flight()` 按顺序收尾，依赖 Rust Session 和 FuturesOrdered。本仓库复用统一 ToolExecutor 的事务回执、退出观察和持久历史投影，按已定的串行执行策略衔接这些边界。 [DeepSeek 调度和解析](../../../../../../deepseek-harness/packages/core/agent-loop/src/tool-calls.ts#L59) · [DeepSeek Runtime](../../../../../../deepseek-harness/packages/core/tools/src/index.ts#L1532) · [Codex 提议接纳](../../../../../../codex/codex-rs/core/src/stream_events_utils.rs#L316) · [Codex 收尾](../../../../../../codex/codex-rs/core/src/session/turn.rs#L2676)

## NativeLoopDriver

可信产品装配可复用 `NATIVE_LOOP_CAPABILITIES` 填写接纳计划的 Driver 描述。Native Loop Driver 借用同一常量发布实际能力。 [Driver](src/drivers/native-loop-driver.ts)

从 `@browseros/harness-core/drivers/native-loop-driver` 导入 `createNativeLoopDriver()`。每轮使用已接纳的执行上下文和固定配置，装配方通过 `resolveTurnSetup` 提供模型设置、Context 贡献、限制及工具注册引用。Driver 从第一步开始，直接调用 `runModelStep()` 组装 Context、按需压缩并受监督地派发普通模型请求，普通请求和辅助摘要共用累计模型预算。模型提出工具调用时直接调用 `runStepTools()`，等工具结果确认落盘与活动退出后才开始下一步。下一步从 SQLite 重建真实工具反馈。普通步骤受 `maxSteps` 限制，每次模型派发的接纳仍由持久账本决定。 [Driver](src/drivers/native-loop-driver.ts) · [普通模型步骤](#普通模型步骤) · [工具执行](#普通步骤的工具执行)

已接纳 Preset 的 Turn 通过可信 `resolvePreset` 借用原版本，随后成对收紧 `resolveTurnSetup` 的模型工具描述和派发引用。精确引用缺失或撤回时结束该轮，撤销信号传入原模型准备、HTTP 和工具活动并沿用原退出监督。公开 Thread 创建固定根来源，内部委派由 Controller 从活跃父 owner 借用原配置，继续经现有父子接纳、共享预算、审批和工具派发链路。 [Preset 工厂](../boot/src/factories/preset.ts) · [SQLite 验收](../storage/tests/integration/preset-sqlite.test.ts)

Driver 将普通模型步骤首个文本块的稳定前缀送入 Controller，等待每笔提交后继续拉取。交错的后续文本块在模型 settled 核对后按块顺序补齐。单条持久正文增量最多 2048 个 UTF-16 代码单元，最终助手状态及工具执行仍等待模型退出和账本确认。取消保留已提交的部分正文。模型推理保留在内部执行记录。中断按 Host、Profile、主体及实际 Thread/Turn/AgentInstance 精确定位，发出取消后继续等待原活动。模型退出、准备句柄释放或工具清理失败的原证据经 `DriverRun.finished` 交给 Core。Core 持久化公共进展与 Turn 终态，并按原工具调用核对未知事实。 [Driver 契约](../core-api/src/execution-driver.ts) · [Core 运行控制](#root-turn-的运行控制)

Codex `67f0994b53` 的 `run_turn()`、`drain_in_flight()` 和任务取消/退出路径依赖 Rust Session、FuturesOrdered 与 CancellationToken。DeepSeek Harness `47f943859b` 的 Agent、`executeToolCalls()` 和 AgentLoop 生命周期依赖 Cordis、Session 日志与其模型和工具运行时。本实现采纳两套源码中的采样、工具收尾、继续采样顺序，以及独立的取消与退出确认。逐步编排和结果映射适配本仓库的 Driver 契约，实际模型与工具执行直接复用 Core 已有步骤。 `runStepTools()` 沿用已提取的 DeepSeek JSON 参数解析及空参数分支。 [Codex Turn 循环](../../../../../../codex/codex-rs/core/src/session/turn.rs#L490) · [Codex 工具收尾](../../../../../../codex/codex-rs/core/src/session/turn.rs#L2676) · [Codex 执行任务](../../../../../../codex/codex-rs/core/src/tasks/mod.rs#L325) · [DeepSeek Agent](../../../../../../deepseek-harness/packages/core/agent-loop/src/agent.ts#L246) · [DeepSeek 工具调度](../../../../../../deepseek-harness/packages/core/agent-loop/src/tool-calls.ts#L59) · [DeepSeek 活动退出](../../../../../../deepseek-harness/packages/core/agent-loop/src/index.ts#L405)

集成测试通过 Boot、Core 门面、真实 SQLite 和统一 ToolExecutor 运行 FakeModel 与测试工具。确认三次派发前已落盘的完整请求与实际派发一致，两次工具反馈各自进入下一步，另覆盖步骤上限、精确取消和迟到退出。 [Native Loop 集成测试](../storage/tests/integration/native-loop-sqlite.test.ts) · [辅助摘要释放失败测试](../storage/tests/integration/context-compaction-sqlite.test.ts)

## root Turn 的运行控制

源码：[turn-controller.ts](src/runtime/turn-controller.ts)。窄入口为 `@browseros/harness-core/runtime/turn-controller`，运行时只导出 createTurnController；原基础八字段及 protocol/core-api 不变。

| 类型/入口 | 职责 |
| --- | --- |
| `TurnControllerDependencies` | 已有接纳、注册器、持久化、只读核对、Clock/CallerAccess；另需派发授权、owner 写范围、领域收尾核对、期限调度和容量 |
| `TurnDispatchCheck` | 当前上下文与固定配置的派发检查，不能沿用历史授权直接执行 |
| `TurnSettlementCheck` | 完整目标、是否尝试 execute 与双通道报告；由可信 owner 核对全部活动、资源及私有事实 |
| `TurnController` | facade 只复用 startTurn/readTurn/interruptTurn 原签名，owner 单独交可信装配层 |
| `TurnControllerObservation` | 分开保留提交未决、退出未确认、控制调用未退出、收尾受阻及未知调用引用 |
| `TurnControllerWaitReport` | 同时返回是否接纳、准备数量、执行观察和接纳定位；等待 resolve 不等于排空 |
| `TurnControllerOwner` | 固定只读 hostEpoch，幂等 stop、inspect、pendingAdmissions、独立可取消 wait、精确 reconcileCommit/reconcileAdmission/retrySettlement |

**实际复用。** Controller 直接消费 TurnAdmission、DriverRegistry、CommitReconciliation、superviseDriverRun、纯规则与 projectEvent。接纳、运行写入与恢复直接调用 [projection-transaction.ts](src/persistence/projection-transaction.ts) 的后缀回放和追加。恢复还实际需要原 Controller 的投影保存和固定批次读取，因此将这两段提取到同一内部模块，Controller 与恢复共同调用；原目标/接纳核对仍留在各自 owner。比较前态和候选均使用已解析的 DTO。工厂不得改写 Storage 分配的版本、时间或身份；没有新增包入口、SQL、第二套投影或副作用执行。

**接纳与派发。** 新 owner 数达到 maxOwnedTurns 时，仍允许最多 maxOwnedTurns 个独立的 replay-only 查询；先按当前权限查原键，相同请求返回原凭据，变参返回冲突，不存在的键返回容量拒绝，不分配 ID、不准备配置、不进入写事务。报告 preparing 包含普通准备及这类查询，stop 同时取消两类准备，preparations 监督原查询退出。停止接纳后仍统一拒绝新调用。首期只处理公共 root 文本 Turn，支持 native-loop/ACP。只有新 accepted 取得独立 owner；replayed 返回原凭据，unconfirmed 保存原键与拟分配身份，均不执行 Driver。开始事实先经统一事务确认；当前派发授权在开始前和实际 execute 前分别检查，每次 await 后重查停止/取消与期限。固定 Driver 只执行一次，ACP 不嵌套本地模型 Loop，不隐式替换活动 Turn。命令不接受连接/查询取消信号。

**控制竞争。** 读取和中断仍经当前 CallerAccess，核对原主体/请求及同快照 Thread/Turn 水位、槽位。只取消完整 Host/主体/Thread/Turn/AgentInstance，旧目标不能控制后继执行；无本地 owner 的活跃 Turn 留给恢复处理。取消同步 abort 派发资格，再合并短事务保存 cancelling，精确 interrupt 独立监督。requested、unsupported、not-active 都不是退出证明。终态以事务前态及 CAS 为准；cancelling 占槽位，已提交终态不重开，停止期间晚到的接纳仍须收尾。

**进展和投影。** 一个 execute 只有一个监督器，并行消费 events/finished。进展回调只等有限核对和短事务，不等 EOF/退出。助手新身份、数量、开放状态、完整文本及累计 UTF-16 容量逐次检查，offset/previousSeq 从事务前态计算；等待及恢复 running 必须有 verifyWait 的真实依据，缺少接线明确拒绝。事实与 Turn/Item/Thread 差量同事务保存。SQLite 从当前事务读取目标 Turn 的 Item 和所需 Turn 行。保存时按本批 Item 事件的身份写入最终投影，复用已有 Schema 和 projector。completed 若仍有开放助手就保留部分文本并中断；取消/异常把未收敛助手标为 interrupted。公共摘要不充当内部历史或工具账本。

**可信收尾。** 同轮并发 retrySettlement、原 launch 结算及确认后收尾共用完整任务，失败后仅显式新核对；核对回调不得反向等待其所属结算或 Core 关闭。resolveOwnerScope 每次解析当前 Host/同 Profile 的写范围，可由获准清理主体记账；不用已取消的 Turn signal、Client 中断权限或工具 Policy 代替。verifySettlement 为必需接线，须确认全部活动/资源收尾及私有事实保存；未知操作按真实 invocation 记账，空引用列表不是完整证明，未知也不自动推导失败。Fake 测试显式声明无额外资源/活动，没有默认放行 Policy、Model/Context/Executor 或通用容器；真实领域核对后端尚未接入。

**退出和期限。** Controller 与 Core owner 直接复用内部 synchronous-completion 检查；异步或其他非 void 释放返回被原 owner 保留，真实 Promise 的拒绝被观察，晚到成功也不消除同步移交违约，不重新调用原释放函数或宣布正常完成。同步释放抛错仍按原接口允许显式重试。收齐流报告、fulfilled 退出，等本次 interrupt 调用结束，释放计时器且通过领域核对后，才可提交终态。协议/进展/流错误可在确认退出后 interrupted；execute 返回前抛错也须另行核对收尾。退出 reject、活动不退出、计时器释放失败或收尾拒绝都保留 owner/槽位。计时器显式注入，异步通知并返回同步幂等释放函数；提前唤醒或墙钟倒退重新安排，事实字段使用必要前态最大值，排序只依赖 seq。wait 的 signal 只结束本次观察，不丢弃句柄；同轮结算核对/提交共用一个 settlement Promise，owner.wait 在原 launch 工作之外也等待该任务，不能只等待 mailbox 内的事务。Host 应在 stop 后同时检查报告的 preparing、executions 和 admissions，实例 dispose/Storage 关闭仍归外层 owner。

**提交核对。** failed 确认未提交，可用新的取消/终态事务保存后续事实，不重跑旧回调。indeterminate、意外 reject 或矛盾确认保留原批次和 owner，停止继续派发；提交未决不混入 Driver 的未知 invocation 列表。reconcileCommit 在新授权快照中读取原数字窗口，只接受完整原批次相同的正面证据，再尝试收尾；缺失、内容不同、读取失败或不完整批次均不能证明回滚。不重做进展或 Driver。retrySettlement 只发起新的核对/收尾；reconcileAdmission 直接复用既有服务，确认后保留定位交恢复处理，不能据此重新派发。

当前登记是本进程监督资料，权威事实始终在同一 Persistence。Core owner 与 createHarnessCore 已实现局部关闭协调和静态装配；已确认旧 root 尝试可交给新的恢复器，前提是可信隔离/退出/领域证据齐备。跨进程未决接续、清理拒绝后的真实退出证明、原批次不完整时的负面证明及真实 SQLite 尚待完成。容量约束准备/执行/未决条目、每轮已运行及排队的短操作、助手数及每轮助手 UTF-16 总量；完整公共检查点仍随 Thread 增长，生产规模性能未验证。



## 组合审查缺陷修复

本次修复四处已复现问题，回归位于 [Controller 测试](tests/runtime/turn-controller.test.ts) 与 [接纳测试](tests/runtime/turn-admission.test.ts)。新增 18 项运行时测试，原“矛盾确认应抛错”断言同步改为应保留 unconfirmed。

| 原问题 | 已实现修复 |
| --- | --- |
| 并行结算核对未退出，另一个结算已删除 owner，关闭返回 stopped | OwnedTurn 共享完整 settlement Promise，合并 verifier/终态提交；owner.wait 监督原 launch、独立 settlement、邮箱和 interrupt，失败保留 owner 并允许显式新核对 |
| 接纳提交确认畸形或与回调矛盾时直接抛错，原定位丢失 | 统一 captureWriteConfirmation 先读自有数据描述符；无法信任的确认返回 unconfirmed，保留原请求和拟分配身份，不执行 getter、不猜回滚或重跑 |
| maxOwnedTurns 已满时原请求重试被当新接纳拒绝 | TurnAdmission.admit 新增可选字面量模式 replay-only；Controller 用独立有界集合监督只读重放，当前授权、原凭据和冲突语义不变，新键不分配资源或写入 |
| 将异步释放函数接到 void 接口后，释放未完成就提交 completed/删除 owner | 提取原 Core owner 的同步完成检查供两处使用，Controller 保留异步/非 void 返回及未确认事实，阻止终态结算，期限唤醒也不重排新计时器 |

**实际复用与兼容性。** [synchronous-completion.ts](src/synchronous-completion.ts) 从原 [Core owner](src/core-owner.ts) 提取真实 Promise 观察及非 void 拒绝规则，不执行任意 thenable、不取得新的取消权。调用方继续持有自己的未确认返回，异步清理句柄即使晚到 fulfill，也不自动解除违约事实；可信资源核对/恢复仍需另行处理。同步抛错的已取得释放函数沿用原显式重试规则。

写确认捕获沿用 [startup-recovery](src/recovery/startup-recovery.ts) 原实现，移到既有内部 [projection-transaction.ts](src/persistence/projection-transaction.ts)，接纳、Controller、恢复三处实际消费，恢复算法不变。cause 保持不透明，failed 明确未提交仍抛出原 cause，indeterminate/意外 reject/畸形确认继续保留原尝试；只信任描述符捕获后的明确状态，不读取坏 getter、附加字段或用结果内容重建执行权。Controller 运行事实的确认异常也保留原批次，必须只读正面核对后才能保存后续终态。

replay-only 是 Core 内部接纳方法的可选第四参数，原三参数消费者保持兼容；没有新增 wire 参数或 stable core-api 字段。查询仍按 turn/start 当前权限授权，重放结果只有原凭据，不返回可执行上下文；原执行、未决定位和普通准备共享的新 owner 容量约束保持不变，重放查询另有相同数值的上限。stop 和关闭等待同时监督这两类准备，查询取消不能清除原 Turn。真实新接纳的幂等与互斥仍由同事务实现。

本轮重新阅读 [Codex handle_task_abort](../../../../../../codex/codex-rs/core/src/tasks/mod.rs) 的 abort 后 join/flush，以及 [DeepSeek whenIdle/kick](../../../../../../deepseek-harness/packages/core/agent-loop/src/agent.ts) 的活动任务等待与 finally 收尾，采纳完整任务屏障而非仅取消信号。上游 Rust/Cordis 及隐式活动结构不直接接入，实际运行复用的是本项目原 Core owner 检查、恢复确认捕获和 mailbox。没有引入第二套事务、领域账本或服务容器。

这些回归证明替身下的监督、幂等路径与异常隔离；真实数据库、计时器/资源 owner 和跨进程恢复仍须集成验证。未改变 protocol/core-api、CoreDependencies 基础八项、包入口或依赖，不自动提交 Git。


## 每轮短控制邮箱

源码：[control-mailbox.ts](src/runtime/control-mailbox.ts)。窄入口 `@browseros/harness-core/runtime/control-mailbox`，运行时导出 createControlMailbox 和 ControlMailboxRejectedError；Controller 已实际调用，没有保留第二套串行尾链。

| 类型/入口 | 职责 |
| --- | --- |
| ControlMailbox | submit、idle、close、inspect 四个只读方法，可信每轮 owner 持有 |
| ControlMailboxSnapshot | 冻结的 closed/capacity/pending 调度状态；pending 包含运行和等待的操作 |
| ControlMailboxRejectedError | 本地 reason 为 capacity 或 closed；不是事务失败、提交未知或 wire 错误 |
| createControlMailbox(capacity) | 显式正安全整数容量，构造不启动任务，不创建计时器或外部资源 |

**实际复用与接线。** 提取 [Controller 原 serial/entry.queue](src/runtime/turn-controller.ts) 的 Promise 尾链：微任务 FIFO、每回调至多执行一次、原值/cause 不变，失败不阻塞后续取消/核对/结算。新增同步名额预留、明确过载拒绝、封闭入口和有限状态观察。每个 OwnedTurn 独立持有邮箱；maxOwnedTurns 仍限制 owner 数，新增必填 limits.maxControlTasks 限制每轮运行加等待总数，三处实际测试装配及编译消费者已同步，无默认容量或未接纳提交者等待队列。入队前稳定捕获 DTO 仍归 Controller 原有边界，mailbox 不持有第二份公共数据或权威账本。

**入队与失败。** submit 同步检查类型/关闭/容量并预留名额，随后才从微任务运行回调；未接纳时 Promise 明确 reject，回调不执行，没有隐式重试或自动等待空位。同步抛错和异步 reject 都释放名额并保留原 cause，后继继续运行。该拒绝不证明持久化提交/回滚；已开始的 Controller 写入仍沿用原批次核对。容量满导致进展交付失败时，现有监督器停止交付并继续排空、撤销派发资格、保留 owner；不会通过邮箱重跑旧进展。取消仍先同步 abort，再合并取消事实和单独监督精确 interrupt；短队列满时取消资格立即失效，但取消事实可能要等新的收尾操作保存，不承诺优先队列或丢弃已接纳事实。

**有限屏障与生命周期。** idle 返回调用时已接纳批次的非拒绝尾链；只证明这些回调已退出，后续提交不会延长原边界，回调错误仍由各自 submit Promise 观察。close 幂等且只封闭新提交，原操作继续 FIFO，不清空、不取消。Controller.stop 不关闭邮箱，停止期间仍须保存取消/未知/终态；确认终态后 close，再 await idle 收齐已接纳短操作，最后删除 OwnedTurn。Controller.owner.wait 在原执行任务后继续等待各邮箱屏障和 interrupt，不能以取消信号、队列为空或单个屏障代替真实资源退出/终态提交。未决 owner 的邮箱继续保留，允许后续显式核对。

**回调约束。** 只允许有限状态核对和短存储操作。Driver/Model/Tool 的执行、流消费、退出屏障、整个 Turn 或 Job 不入队；进展回调继续背压等待短事务，长运行由原监督器持有。不能在回调内等待同邮箱的后继、idle 或依赖本回调的工作，否则会形成自等待；本模块不引入 AsyncLocalStorage 或重入豁免来绕过串行顺序，也不提供 signal/超时来丢弃已开始事务。可在回调内提交后继后返回，由外层 owner 监督。回调不退出时原屏障保持 pending，独立关闭观察超时不构成回滚或退出证明。

**本地源码依据。** 实际阅读 [Codex forward_session_io](../../../../../../codex/codex-rs/core/src/codex_delegate.rs) 的有界 async_channel 和 [suspend_turn_and_shutdown](../../../../../../codex/codex-rs/core/src/codex_thread.rs) 的接纳后由 Session 持有请求：采纳有限接纳、接纳与实际完成分离，调用方消失不放弃取消/持久写入。其 Rust/Tokio 通道等待策略及 Op/Submission 不直接适配 TypeScript 回调和本项目精确 owner，未搬入运行模块。实际阅读 [DeepSeek wakeDriver/whenIdle/kick](../../../../../../deepseek-harness/packages/core/agent-loop/src/agent.ts)：采纳单活动 owner 和 finally 收尾，长 Loop 活动与短控制通道分开；其 Cordis、inbox、自动唤醒循环和追随新活动的 whenIdle 语义不作为本邮箱固定批次屏障。直接运行复用的是本项目原尾链，补充当前实际需要的容量/关闭边界。

验证见 [15 项 mailbox 测试](tests/runtime/control-mailbox.test.ts)、[仅编译消费者](tests/runtime/control-mailbox.types.ts) 和 [Controller 的两项新增组合测试](tests/runtime/turn-controller.test.ts)。覆盖容量即时预留、FIFO、一次执行、原结果/异常、失败后继续、关闭不丢任务、固定屏障、实例隔离、同步重入防护、坏容量，以及过载后的取消/收尾和 Driver 长执行不占短通道。未实现真实数据库、资源点授权、私有领域账本或整个 Host 退出。


## Turn 的纯结算规划

源码：[turn-settlement.ts](src/runtime/turn-settlement.ts)，窄入口为 `@browseros/harness-core/runtime/turn-settlement`，运行时仅导出 planTurnSettlement。Controller 已实际调用该入口，原候选选择和事实构造逻辑不再保留第二份。

| 类型/入口 | 已实现的职责与边界 |
| --- | --- |
| `TurnSettlementInput` | 复用 TurnProjectionScope、TurnSnapshot、公共 Item 和 DriverRunReport，并捕获取消/故障标志；没有 Caller、授权、signal、事务或执行句柄 |
| `TurnSettlementPlan` | 固定事务前态上的 DriverResult 候选与只读有序 facts，不是提交凭据或退出证明 |
| `TurnSettlementFactFactory` | 同步消费实际 PersistenceEventPosition 和显式 Clock 读数，返回既有三类 lifecycle 事实；不分配身份、提交或修改本地 owner |
| `planTurnSettlement` | 捕获稳定前态，选择结果，规划必要 cancelling、开放助手 interrupted 和唯一 turn/settled，并拒绝不合法迁移或容量溢出 |

**提取与共享。** 候选规则直接来自原 Controller：只有 EOF、明确结果、无协议/进展异常且没有控制故障时才保留原结果；显式取消可在未确认终态前选择 cancelled，故障仍为 interrupted；cancelling 不接受迟到 completed/failed，开放助手使 completed 收紧为 interrupted。Driver 的合法 failed/interrupted 错误摘要照实保留，未知 invocation 引用不因 Turn 结果改变而消失，也不会单凭未知引用判失败。未启动 Turn 不补造 startedAt；已有终态由 Controller 的事务幂等读取处理，本函数拒绝再次规划终态。

监督器与规划器现在都需要严格捕获 Driver 结果，因此把监督器原有的事件/结果捕获一起提取为内部 [driver-event.ts](src/runtime/driver-event.ts)，两处实际复用。原 JSON、助手、状态和错误 Schema 继续来自 protocol，事件/结果捕获行为不变，不公开新 Schema 或第十六个包入口。没有直接运行上游 Rust/Cordis 模块，也没有重复实现公共 DTO、事件或事务端口。

**计划锚定原读取边界。** scope 与 Turn 的 Thread、接纳序号、当前水位及各 Item 的范围/水位/唯一身份均核对。计划构造时捕获自己的 DTO 副本；只有本轮开放助手会收敛，其他 Turn、已完成助手、用户输入及其他类型 Item 不被改写，部分文本原样保留。取消事实在前、助手收敛居中、Turn 终态最后；已有 cancelling 不重复生成取消。必要事实总量先检查安全整数上限。

每个事实工厂固定原 throughSeq 加计划内偏移，只用来核对 Storage 实际分配的位置，没有自行分配 seq、eventId 或 occurredAt。版本、Profile/Thread、精确序号和六项分配元数据严格检查，元数据原样保留。updatedAt/completedAt 只取必要前态与当前安全整数时钟的最大值，事件顺序继续由 seq 决定。工厂纯粹且不持有递增游标；同位置/时钟可得到相同独立事实，但这不允许重新追加原批次。实际追加的单次工厂执行、CAS、统一 projector、同事务原子性和提交核对仍由 Controller/Storage 保证。

**监督报告不是资源图。** 只按数据描述符读取报告的必要字段，严格检查流/进展结构和 fulfilled 退出状态。报告中的 cause 保持不透明，不深复制、冻结、读取其 getter 或写入事实；实际结果则经共享捕获器验证并复制。没有报告时只能保守选择中断或显式取消候选，不能据此证明未派发、已退出或可释放槽位；即使存在 fulfilled 报告，真实活动/资源及私有账本仍须 Controller 的 verifySettlement 核对。提交未知、未退出句柄和计时器释放失败由原 owner 保留，本模块没有等待、取消、重试或关闭行为。

**上游源码结合。** Codex on_task_finished 的 finishing/精确 turn_state 清除、handle_task_abort 的退出等待与中断记录，支持“收尾与终态确认分开”的职责。DeepSeek turn() 的 step/end → turn/end 顺序、session invariant 的开放 Step 检查，以及 interruptedTurnClosers 的固定前缀/关闭顺序，支持先处理内部未收敛部分再结束 Turn；appendCore 支持持久确认后再推进。它们的 Session/数值 Turn、消息模型、直接 seq 递增、合成工具 transcript 或运行时 owner 均不能直接成为本项目结算实现。本轮复用已有 Controller/监督捕获实现，不复制上游工具错误结果作为本项目实际结果；私有调用/审批和启动恢复仍待各自真实消费点接入。

本轮用 73 项测试检查候选矩阵、取消优先路径、整批事实经 projectEvent 的组合、时间/序号边界、稳定副本与拒绝规则；现有 Controller（含新增 owner 组合）与 64 项监督器测试继续通过。它们不证明真实 SQLite、当前授权、外部资源退出、领域账本或启动恢复已经实现。

## 给定可信 root 目标的启动恢复

源码：[startup-recovery.ts](src/recovery/startup-recovery.ts)，窄入口 `@browseros/harness-core/recovery/startup-recovery`，运行时只导出 createStartupRecovery。当前是“已有持久 root 接纳定位”的局部恢复器，不是全局扫描器、Thread/resume 或旧 Driver 的恢复入口。

| 类型/入口 | 已实现职责 |
| --- | --- |
| `StartupRecoveryOptions` | 必需的独立原生启动 signal；取消不代表原操作退出或提交回滚 |
| `StartupRecoveryCheck` / `StartupRecoveryVerifier` | 当前 Host、写范围、原接纳定位和已核对公共证据；必需可信委托核对隔离、退出及领域权威记录，显式返回 RuntimeResult<null> |
| `StartupRecoveryDependencies` | 只借用 hostEpoch/persistence/clock，另要求 verifyRecovery、maxOwnedRecoveries、maxRecoveryFacts，无默认放行或未消费领域服务 |
| `StartupRecoveryPending` | 原接纳、afterSeq、原实际批次、complete 和候选 snapshot 的嵌套冻结副本；只是监督资料，不授予权限 |
| `StartupRecoveryBlockedReason` | 未观察接纳、输入冲突、原尝试不符、核对拒绝、前态推进、容量、忙碌或事实数超限 |
| `StartupRecoveryResult` | recovered/unchanged/blocked/unconfirmed 各自可提取；明确未提交的 failed 则抛出原内部 cause |
| `StartupRecoveryReconciliation` | confirmed/pending；没有从空观察推导“已回滚”的分支 |
| `StartupRecovery` / `createStartupRecovery` | recoverTurn、pending、共享 wait、显式只读 reconcile；构造不读取后端，不取得实例关闭权 |

**目标与权限来源。** recoverTurn 直接消费既有 TurnAdmissionPending，它可描述已持久接纳的历史尝试，也可能仍待确认。调用者须是 boot/可信 owner，提供原完整请求、Host、Profile/subject、Thread/Turn/AgentInstance 和新解析的当前写范围。启动恢复拒绝当前 Host 的目标，支持现有 CommitReconciliation 可核对的根文本接纳与本地委派接纳。范围必须绑定当前 Host/相同 Profile；获准的收尾主体可与原 subject 不同，旧 context 不恢复授权。Storage 仍须最终核对范围、当前写资格和 Host fencing。

**直接复用和真实前置证据。** 先调用 createCommitReconciliation 的 reconcileTurnAdmission，核对同快照的原记录、凭据、固定接纳事实、当前投影及精确旧实例。未观察到记录、原输入冲突或实际胜出尝试不同都阻塞，不写替代接纳。然后必须调用 verifyRecovery：它须确认当前 Host 已有有效独占写资格、旧 writers/派发资格已隔离、原活动资源确已退出，以及未知工具/审批/模型/预算等事实已由同一权威持久设施保留。公共投影无法证明这些条件，本模块不补造私有账本，也不接受把取消 signal 当退出证明。端口当前尚无这些领域仓储，真实后端接线仍是工具/模型接入前置；测试使用显式有限替身。

**只恢复中断边界。** 原 Turn 已是四终态时仍须通过可信检查，然后返回 unchanged，保留原完成/失败/取消事实。五种非终态均选择 interrupted；cancelling 不凭空推定取消已完成。写事务重新核对完整 Thread 前态水位、当前 Turn 仓储行和固定后缀重放结果，前态推进主动回滚为 stale-snapshot。直接调用 planTurnSettlement，report=null 表示没有本轮监督报告，隔离/真实退出许可来自外部可信检查；只消费它的事实工厂，不把候选结果中的空未知列表当作领域证据。开放助手先以原文本/身份收敛为 interrupted，再追加唯一 turn/settled；原用户输入及工具/审批等卡片不被编造结果。Clock 倒退按既有字段下界收紧，事件位置/时间由 Storage 分配。

恢复通过 appendLifecycleFact、projectEvent 和共用 saveTurnProjection，在同一事务保存事实和 Turn/Item/Thread 投影，检查点按后端策略生成；只有 confirmed committed 返回 recovered。事实数超限时不追加，主动回滚。回调与同步工厂不能重跑，任何写失败由 Storage 完整回滚。此处复用现有状态规则和投影，没有第二个 Loop、执行 owner、SQL/KV 接口或默认工具 Policy。

**原批次未决与有限 ownership。** 提交 indeterminate、意外 reject、确认标签矛盾或畸形确认对象均保留原定位、已生成事实及完整性；getter 不执行，明确 failed 的 cause 保持不透明。未决占用 maxOwnedRecoveries，与正在准备的恢复共用名额；同目标并发返回 busy，未决后重复 recoverTurn 直接交回原未决，不重查或重写。pending() 是冻结观察，不能删除登记当作提交已确认；进程内资料不能充当独立权威账本。

reconcile 只核对本实例持有且已结束写尝试的完整原批次，需重新提供当前获准范围，可以只读。它使用共用 readLifecycleBatch 固定原窗口，逐条比较原实际事实，并在同一快照核对持久 Turn、活跃槽位及检查点/后缀投影；全部正面匹配才清除未决、返回 confirmed。空观察、不同事实、批次不完整保持 pending；读取失败或取消仍保留原定位。它不再次调用 verifier、不重写、不派发，也不将查询取消转成 Turn 取消。核对只说明原公共恢复批次已提交，不重新授予新接纳许可。

**与启动/关闭衔接。** wait() 共享一个实际排空 Promise，直到所有正在恢复与原未决都退出；没有取消或内部重试，也不在每次观察上分配后台任务。boot 的 checkStartup 必须处理每个结果，并在 unconfirmed 时持续持有该屏障，保存原定位、等待可信 owner 显式核对；Core owner 的独立期限/取消只结束关闭观察，原启动任务仍保留。原批次核对后须重新检查启动资格，不能因迟到确认重开已停止的 Core。仅调用 recoverTurn 后忽略 unconfirmed 并结束 checkStartup，不满足接线要求。实际消费者见 [startupCheck 类型消费](tests/recovery/startup-recovery.types.ts) 和 [Core 启动组合测试](tests/recovery/startup-recovery.test.ts)。

**源码依据与差异。** 实际阅读 Codex handle_task_abort 的取消后等待/join、保存 marker 并 flush 后才发 TurnAborted，及 append_interrupted_boundary 的中断边界；采纳“退出证据、持久事实与发布分别处理”，不复制 Rust/Tokio 强制 abort、fork/rollout marker 或自动后继执行。另读 rollout_reconstruction：读取/上下文重建不是旧执行重启。实际阅读 DeepSeek interruptedTurnClosers、repair.spec.ts 和 PersistenceCoordinator.prepareCore/commitPrepared/isPreparedSourceCurrent：采纳保留完整终态、先关开放内部部分再结束 Turn、提交前复核原持久 revision，以及 live owner 不走冷恢复。其 Session 数值 Turn/Step、dsh-llm 合成 tool-result、seq=0、Cordis Session 和独立 commitRepair 与本项目不同，不能直接接入，也不能用合成工具错误证明操作失败或未派发。本轮实际复用本项目接纳核对、结算规划、统一投影、原事务算法和依赖成员捕获；上游仅作职责及测试意图依据。

**范围与后续。** 51 项运行时测试覆盖九态、原尝试/范围、强制隔离/退出/领域检查、前态竞争、原子失败、未知批次、取消/容量、稳定副本及两项真实 Core 启动组合；Storage/领域检查仍为替身。Boot 已接入全局扫描与本地委派双流恢复。确定性任务、Thread 创建未知的专用确认、产品旧资源清理及完整私有领域恢复留在后续阶段。现有 Persistence 没有全局目标/原事务负面证明接口，不能按 null 擅自重做；这些后端与接线仍须随真实消费实现。

## Turn 纯状态规则

窄入口 `@browseros/harness-core/state/turn-state` 已实现两个同步函数：

| 导出 | 行为与边界 |
| --- | --- |
| `canTransitionTurnStatus(from, to): boolean` | 判断两个已校验 TurnStatus 之间的迁移路径；同态返回 false，不改写状态或提交事实 |
| `occupiesActiveTurnSlot(status): boolean` | 复用 protocol 的 isTerminalTurnStatus 分类已提交状态；created、running、两种等待和 cancelling 均占位 |

两个函数的参数直接复用 protocol 的 TurnStatus；没有新增状态枚举、DTO、Schema、事件、RPC 错误或迁移框架。函数是 Core 内部纯规则，调用前须完成边界校验；TypeScript 类型不代表未经解析的外部输入已经合法。

本轮落实的迁移图如下。表中允许表示结构准入，不能证明实际等待、授权、退出或持久结算条件已经满足。

| 当前状态 | 允许的下一状态 |
| --- | --- |
| created | running、cancelling、failed、interrupted |
| running | waiting_approval、waiting_remote、cancelling、completed、failed、interrupted |
| waiting_approval / waiting_remote | running、cancelling、completed、failed、interrupted |
| cancelling | cancelled、interrupted |
| completed / failed / cancelled / interrupted | 无 |

私有迁移表通过 Record 完整覆盖 TurnStatus，协议新增状态时类型检查要求显式处理；终态分类只复用 protocol。终态无出边，同态也不产生新迁移；重复进展、重复中断和接纳幂等须由后续命令层识别无操作，不能把 false 自动转换成公共业务错误。进入等待须核对真实条件，两种等待之间转换先恢复 running。

created → failed 支持尚未开始的驱动启动失败，依据 TurnSchema 对 failed 且 startedAt=null 的支持。completed 则不能从 created 直接进入；真正完成要求已经开始执行。

等待态可直接结算 completed/failed，是本轮 Core 对实施方案简图的细化。实际 DriverResult 不要求结算前再报告 running；当等待已解除或撤回、无需额外执行且满足结果与收尾条件时，可直接提交终态。仍有未决审批或未退出活动时不能据此结算，也不能把 DriverResult.completed 本身当作等待已解除的证明。这里只允许这条路径，Controller 已强制消费可信等待/收尾核对，真实依据后端尚待接入。

取消先进入 cancelling，再进入 cancelled；已持久接受取消后只允许 cancelled/interrupted，迟到的 running、等待或 completed/failed 不能覆盖该控制决定。真实操作的成功、失败与未知事实仍须按原调用保存，不能被 Turn 取消规则改写为回滚。正常完成与取消谁先提交，由 Controller 事务与 Storage 的 CAS 决定，本文件没有实现竞态仲裁。

所有非终态都保留 interrupted 路径；已终态禁止重开。occupiesActiveTurnSlot 只根据已提交状态分类，既不创建槽位，也不释放槽位。进入终态前须先满足退出监督、必要结算或恢复隔离条件，并原子提交事实与投影；清理不明不能仅因图上允许就提前释放槽位。操作未知与提交未知仍须分别核对，恢复不自动重做执行。

## Turn 生命周期投影

源码：[turn-projector.ts](src/events/projectors/turn-projector.ts)。窄入口为 `@browseros/harness-core/events/projectors/turn-projector`。

| 导出 | 职责 |
| --- | --- |
| `TurnProjectionScope` | 从 protocol envelope 派生的只读 Profile/Thread 标签，供可信 owner 绑定投影范围 |
| `TurnProjectionEvent` | protocol 四类 Turn 事件的类型联合，未重新定义 wire DTO 或 Schema |
| `projectTurnEvent(scope, current, event): TurnSnapshot` | 同步应用一条事实，返回该事实边界的独立公共快照 |

输入及返回值继续复用 protocol 的 TurnSnapshot。current 为 null 时只接受 turn/created；已有前态时拒绝再次创建。Turn 的 threadId、turnId、clientRequestId、driver、acceptedSeq 和 createdAt 固定，后续完整载荷不能改写接纳身份或绑定。

turn/started 只用于 created → running。等待恢复为 running 使用 turn/status_changed；即使单条 Schema 接受，也不能用 status_changed 代替首次开始，或将 started 重复用于等待恢复。startedAt 只在首次开始时从 null 建立，其他迁移必须保持原值；未启动的取消、失败和中断不能借完整载荷补造开始时间。实际迁移复用 canTransitionTurnStatus，四终态不可重开，同态事实拒绝。

scope 的字段、当前快照与输入事件均先校验，再访问业务数据；范围只接受 profileId/threadId，事件及快照直接使用 protocol 既有 Schema。getter、隐藏属性、非法原型、未知字段/事件版本等不会因 TypeScript 类型而绕过校验。输入范围被捕获为独立标签，事件和快照经 Schema 解析为副本，返回对象及嵌套错误摘要不与输入共享可变引用；函数不冻结调用者对象。

事件 Profile/Thread 必须匹配 scope，前后 Turn 身份必须相同。TurnSnapshot 本身没有 Profile 字段，所以 current 必须由可信 owner 从同一范围取得；本函数不能独立证明原读取的 Profile 归属，也不验证当前访问权限、Host 写入资格或资源授权。

event.seq 必须严格晚于 current.throughSeq，拒绝重复和倒序。throughSeq 是整个 Thread 的快照边界，允许两个 Turn 事实之间穿插 Item 等事件，因此不要求两次调用的 seq 连续。返回 throughSeq=event.seq 表示本次事实边界；统一 projectEvent 入口现已检查完整 Thread 流连续性、创建前缀和逻辑活跃槽位，并在调用时由全流边界构造 TurnSnapshot。事件 ID 唯一性、检查点完整来源与保留边界仍待 Storage/owner 核对。本函数不维护另一份 lastTurnSeq 或去重表。

occurredAt 不作为全局时钟，既不要求递增，也不要求等于 createdAt/startedAt/completedAt。单条 DTO 的时间、错误与状态关系继续由 TurnSchema 校验，不从事件时间推算缺失值。其他已知事实或未知格式直接抛错，不能在 Turn 投影器内静默丢弃；外层聚合入口负责按类型分派。

输入非法和跨记录冲突均为同步异常，不能当作无操作、自动修复或重试指令；上层须隔离协议校验细节和内部错误，不直接转换为公共 RPC 成功。投影器不执行授权、审批消费、模型或工具，也不判断等待解除、真实退出和耐久提交；同一纯函数可用于后续在线事务和只读回放。

## Thread 元数据、活跃槽位与全流水位

源码：[thread-projector.ts](src/events/projectors/thread-projector.ts)。窄入口为 `@browseros/harness-core/events/projectors/thread-projector`。

| 导出 | 职责 |
| --- | --- |
| `ThreadProjectionEvent` | 从 protocol 的完整已知生命周期联合派生的嵌套只读视图，可消费仓储中的只读数组；不新增 wire 事件 |
| `projectThreadEvent(current, event, previousTurn = null): ThreadSnapshot` | 应用下一条完整 Thread 事实，返回独立公共快照；处理 Turn 事实时复用 Turn 前态校验 |

首次只接受 seq=1 的 thread/created，支持 current=null 或同事务内 throughSeq=0、无活跃执行的暂存 Thread。零水位行的全部元数据及 origin 必须与创建事实一致；已有持久前缀不能再次创建。投影器支持 root 与内部 delegation，公共 thread/create 只创建 root 的访问规则继续归 ThreadService。

创建后逐条消费同一 Profile/Thread 的全部 15 类已知事实，严格要求 event.seq=current.throughSeq+1；重复、倒序、缺口及安全整数上界均拒绝。与只接收 Turn 事实的投影器不同，本函数必须看见中间的 Item、审批和委派事件。未知事件与未来格式通过 protocol 或明确分派拒绝，不作为无关活动跳过。统一 project-event.ts 已复用此检查并协调 Turn/Item 记录；事件 ID 唯一性、检查点完整来源与保留边界仍由 Storage/owner 负责。

turn/created 只在逻辑活跃槽位为空时接纳；其他 Turn 事实必须匹配 activeTurnId，Driver 必须与 Thread 绑定一致。previousTurn 是本条事实目标的准确既有记录，应来自同一可信范围且 throughSeq 与 Thread 前态相同；创建新身份时不存在才传 null，不能为覆盖旧终态身份故意漏传记录。开始、状态变化和结算缺少前态会被 Turn 投影器拒绝。

Thread 投影器调用 projectTurnEvent 核对原接纳身份、首次开始、开始时间保持和合法迁移，再复用 occupiesActiveTurnSlot 决定新槽位。created、运行、两种等待及 cancelling 都占位；只有通过这套历史校验的四终态才能清空逻辑槽位。因此迟到的正常完成、错误目标结算或伪造开始不会误释放当前槽位。本函数只返回 ThreadSnapshot，不替代 Turn 仓储写入；聚合入口仍要保存对应的 Turn 投影，并为无关事件之后的 Turn 读取提供正确全流边界。

其他十类事实只推进水位与活动时间，保持 activeTurnId；即使 delegation/settled 表示子执行终态，也不能释放父 Turn。它们不得携带 previousTurn。Item、审批和委派自己的历史、真实身份及一次消费仍由各自领域实现核对；仅通过 Thread 投影不代表这些领域事实已完整验证。

创建时完整保留 payload.thread。后续活动只更新 thread.updatedAt，取已有值与 Date.parse(event.occurredAt) 的最大值，其余元数据保持不变。这是 Core 的展示时间规则，允许墙钟倒退或事实时间早于 Thread 创建，不据此拒绝顺序正确的事实；序号才决定事件先后。该规则不添加标题、归档或 Agent/Driver 绑定修改能力，后续真实需求须有明确契约和事实。

当前快照、事实及实际使用的 Turn 前态均先经既有 protocol Schema 校验并解析为副本，再读取业务数据；返回元数据和 origin 也不共享输入的可变引用。输入非法及跨记录冲突同步抛错，由调用 owner 隔离内部错误。类型与字段匹配不授予访问权限；纯投影的逻辑互斥不证明数据库并发安全，四终态的结构校验不证明真实活动已退出或结算已耐久提交。

## Item 完整内容与文本接续

源码：[item-projector.ts](src/events/projectors/item-projector.ts)。窄入口为 `@browseros/harness-core/events/projectors/item-projector`。

| 导出 | 职责 |
| --- | --- |
| `ItemProjectionEvent` | protocol 四类 Item 事实的嵌套只读视图，可直接消费仓储返回的只读输入/附件数组 |
| `projectItemEvent(current, event): ThreadItem` | 同步应用目标 Item 的一条已提交事实，返回独立公共记录 |

current=null 时只接受 item/created，可创建七类载荷，也可直接携带已完成的原子内容。非空前态拒绝重复创建；后续事实须匹配 Profile、Thread、Item 与可空 Turn 关联，createdAt、createdSeq 和载荷 type 固定。ThreadItem 自带 Profile，因此本函数未额外声明范围参数；初次创建的范围、旧记录来源与方法授权仍由可信 owner 核对，不能把输入标签当作授权。

Item 的 lastSeq 表示本条记录最近应用的事实，与 TurnSnapshot.throughSeq 的全流读取边界不同。新事实只要求 seq>lastSeq，允许穿插其他 Item、Turn、审批或委派事实；文本增量还必须满足 previousSeq=lastSeq。完整 Thread 前缀与连续性现由统一入口协调；事件 ID 唯一性和检查点完整来源/保留边界仍归 Storage/owner。重复和倒序在此抛错，不返回“已处理”或自动重试指令。

item/text_delta 只接受仍为 in_progress 的 assistant_message，textOffset 必须精确等于当前 JavaScript text.length，追加后的长度继续检查安全整数。UTF-16 代理项可跨增量接续，不能按字节数、码点数或视觉字符数计算位置。成功后更新 lastSeq，并将 updatedAt 取旧值与事实 occurredAt 毫秒值的最大值；不修改输入。

item/updated 和 item/completed 使用完整 Item 替换展示内容，最终文本不会再拼接到旧增量之后。完整事实的 updatedAt 原样保留，允许墙钟倒退；DTO 自身 updatedAt>=createdAt 继续由 protocol 核对，时间不参与事实排序。item/completed 的收敛状态由既有事件 Schema 校验，不表示整个 Turn 已结束。已收敛助手不允许重开或更换结束状态，同状态仍可接收完整正文校准。

本轮 Core 对各载荷落实以下历史限制：

| 载荷 | 固定来源与允许变化范围 |
| --- | --- |
| user_message | 原有有序文本输入不可改写，包括输入项数量和顺序 |
| assistant_message | 生成中可追加或由完整内容收敛；收敛后不能恢复生成或更换 completed/interrupted 状态 |
| tool_call | invocationId、toolName、argumentsDigest、argumentsSummary 固定；委派引用可首次建立，之后不可移除或替换。状态、结果摘要、错误与附件按领域提交的完整事实更新 |
| approval | 原请求所有字段固定；离开 pending 后不能重开或换结束状态，首次决定凭据保留且不可更换 |
| context_compaction | 覆盖区间和 projectorVersion 固定，公开 summary 可通过完整事实校准 |
| expert_task_reference | remoteTaskBindingId、expertId、expertRevision 固定，展示 label 可更新 |
| artifact_reference | artifactId 固定，展示 label 可更新 |

工具 indeterminate 是未知结果，可以在核对后更新为明确结果，本函数没有将它锁成不可更新的展示终态；它不发起核对、重新派发或回滚。工具阶段迁移、实际审批有效性/决定来源/一次消费、委派生命周期及压缩内部历史仍由对应领域 owner 核对。approval/*、delegation/* 事实不能直接作为本函数的输入；若需更新卡片，后续 owner 须生成并在同一事务提交对应 Item 事实与投影。

所有业务字段在 protocol Schema 校验后读取；未知事件、未来版本、getter、隐藏属性、非法原型及额外字段均拒绝。返回记录、数组及嵌套载荷是独立副本，支持冻结及嵌套只读输入。非法输入和历史冲突同步抛错，调用 owner 负责隔离内部错误；这里没有公共 RPC、真实历史查询、事务、CAS 或模型历史组装。

## 统一事件入口与公共检查点

源码：[project-event.ts](src/events/project-event.ts)。窄入口为 `@browseros/harness-core/events/project-event`。

| 导出 | 职责 |
| --- | --- |
| `CORE_PROJECTOR_VERSION = 1` | 当前公共投影算法版本，独立于事件 schemaVersion、应用协议版本及数据库迁移 |
| `projectEvent(current, event): ThreadProjectionCheckpoint` | 应用完整 Thread 流中的下一条事实，返回独立公共检查点；current=null 仅接受 Thread 创建 |

输入与返回直接复用 core-api 的 ThreadProjectionCheckpoint，不新增第二套检查点 DTO 或任意仓储接口。检查点包含 projectorVersion、snapshot、完整 turns 和按 createdSeq 排序的完整 items；不能传分页、单条目标记录或未来边界数据。不支持的版本直接拒绝，不迁移、不自动补默认字段。支持同事务内尚无事件的零水位暂存 Thread，但前态数组必须为空、元数据须与首条创建事实相同。

读取任何外层/嵌套业务字段前先经 protocol 的 JSON 校验，再分别校验 ThreadSnapshot、同一 throughSeq 下的 TurnSnapshot 及 ThreadItem。核对 Thread/Driver 绑定、Turn/request/创建序号唯一性、唯一活跃执行与槽位一致性、Item 归属/创建排序/水位及此前接纳的 Turn 引用。Turn 无 Profile 字段，检查点来源及完整性仍必须由可信 owner 保证；这些结构检查无法证明没有删掉已终态记录或伪造历史，加载检查点前仍须核对可信来源、版本及日志保留边界。

同一 Thread 的完整 Item 集合中，每个工具 invocationId 只能对应一个 tool_call Item，每个 approvalId 只能对应一个 approval Item；即使载荷相同，也不能更换 itemId 重复建立卡片。检查点加载与本次 Item 投影返回前均核对此规则，已完成工具及旧 Turn 的卡片继续参与校验；失败不推进调用者水位。两个身份空间分别维护：审批卡可引用已有工具 invocationId，同一调用也可关联多个不同 approvalId，审批 ID 与调用 ID 恰为同一字符串不会被混为冲突。后续结果及决定通过更新原 Item 展示，不另建同身份卡片。

这项唯一性校验由检查点内容临时计算，不建立另一份领域账本，也不证明跨 Thread/Profile 的全局身份唯一性。公共投影版本仍为 1，本轮收紧错误记录准入，合法事实的投影格式和结果不变；包含重复领域身份的旧检查点会被拒绝，不能通过保留其中一张卡片自动修复，仍须由可信 owner 核对原始记录。

每条事实均由 Thread 投影器检查范围和连续序号：

- 四类 Turn 事实从完整 turns 中取得准确旧记录，以当前 Thread 水位构造 TurnSnapshot，复用 Turn/Thread 校验后共同更新。Item 等事实经过时不修改 Turn DTO，也不会把 Item.lastSeq 改成全流水位；旧 Turn/request 身份不可用于新接纳。
- 四类 Item 事实核对已接纳 Turn 引用后交给 Item 投影器，再新增或替换目标记录，其他记录保留。首次创建、完整收敛与增量接续均沿用既有纯规则。
- 六类审批/委派事实先核对已存在且执行匹配的 Item、卡片种类及可见绑定，再只推进 Thread 水位与活动时间。审批决定同时核对原请求有效区间；卡片已有决定或委派绑定时不得替换。委派卡片尚未带出首次公开引用时只核对原 invocationId，完整关联须由私有仓储验证。子 throughSeq 不与父流比较。

因此本轮 Core 要求 Turn/Item 的创建事实先于引用它们的领域事实；例如先 item/created(待决卡片)，再 approval/requested/decided，最后用对应完整 Item 事实展示决定。审批事实本身不会自动生成卡片、消费 grant 或更新工具状态；领域 owner 必须同事务提交相关事实及公共/私有记录。此入口不包含完整审批/委派状态机，也不能凭一张公共卡片证明一次消费、授权提交或实际派发。

全部协调在本次调用的副本上进行，任一子投影或引用失败均抛错，调用者的水位、数组及嵌套记录不变；冻结/嵌套只读输入可消费，输出也不共享未变化记录的可变引用。只有所有检查通过才返回完整新检查点；这属于纯函数行为，不等同数据库原子提交。新事件类型由穷尽分派要求显式处理，运行时未知格式仍由 protocol 拒绝。

当前每次调用完整校验并复制公共检查点，成本随 Turn/Item 数量及载荷大小增长；适用于首期正确性验证与检查点后缀重放，尚未进行生产规模性能验证，也未提供流式回放器。后续 Storage/Controller 须在同一事务提交事实和对应投影、分配唯一 seq/eventId、执行 CAS，并落实日志保留/恢复核对。输出检查点不是内部模型上下文、执行恢复快照或自动重做指令；此函数不做 I/O、订阅、真实取消或执行恢复。

## 源码依据与差异

本轮实际核对 [ExecutionDriver/DriverRun](../core-api/src/execution-driver.ts)、[Item](../protocol/src/app/item.ts)、[Turn 请求/状态/错误](../protocol/src/app/turn.ts)和 [core-api 组合审查](../core-api/AUDIT_2026-11-06.md)，落实原契约的并行读流/退出及 Controller 结算边界。前轮已核对 [固定事件读取窗口](../protocol/src/app/event-stream.ts)、[统一持久化端口](../core-api/src/ports/persistence.ts)、[执行上下文](../core-api/src/execution-context.ts)、[配置引用](../core-api/src/configuration.ts)、[已知事实](../protocol/src/events/lifecycle.ts)、[Thread 请求/结果](../protocol/src/app/thread.ts)、[RuntimeFacade](../core-api/src/runtime-facade.ts)、[Driver 能力 Schema](../protocol/src/app/capabilities.ts)、[审批](../protocol/src/app/approval.ts)及[事件 envelope](../protocol/src/events/envelope.ts)。真实认证/配置/预算/资源后端、Storage 实现及 Host 启停监督仍待接线。

本地 Codex HEAD 为 `67f0994b53`，DeepSeek Harness HEAD 为 `47f943859b`。以下参考用于职责判断，没有复制源码或上游目录：

本轮再次阅读 Codex tasks/mod.rs 的启动、精确取消及 handle_task_abort：取消后仍等待 done/join，再保存中断标记；采纳精确 owner 与退出/持久结算分离。再次阅读 DeepSeek agent-loop 的 cancel/whenIdle/kick 和 coordinator 的 append/appendCore：采纳本轮活动句柄、finally 收尾、排队前捕获及 appendBatch 确认后推进。上游分别依赖 Rust/Tokio 或 Cordis，当前可直接复用的是本项目已有接纳、监督、投影和事务函数，未引入上游运行模块。

| 实际参考源码 | 采纳职责与差异 |
| --- | --- |
| [Codex handle_task_abort](../../../../../../codex/codex-rs/core/src/tasks/mod.rs)、[append_interrupted_boundary](../../../../../../codex/codex-rs/core/src/thread_manager.rs)及[rollout_reconstruction](../../../../../../codex/codex-rs/core/src/session/rollout_reconstruction.rs) | 本轮恢复重读取消后真实退出、持久 marker/flush 后发布及读取重建边界；本项目显式证明旧 owner/资源已停止并同事务保存 interrupted，不迁入 Rust、fork marker、自动继续或强制 abort/join |
| [DeepSeek interruptedTurnClosers](../../../../../../deepseek-harness/packages/core/session/src/repair.ts)、[repair.spec.ts](../../../../../../deepseek-harness/packages/core/session/tests/repair.spec.ts)及[prepareCore/commitPrepared](../../../../../../deepseek-harness/packages/session/session-persistence/src/coordinator.ts) | 本轮恢复阅读保留平衡日志、只关闭开放尾部、工具未知提示、原 revision 复核和 live owner 拒绝冷恢复；采纳职责/测试意图，不直接运行 dsh-llm 合成 transcript、seq=0、Cordis Session 或另一套持久修复写入 |
| [Codex ThreadManager::new/with_thread_id_generator](../../../../../../codex/codex-rs/core/src/thread_manager.rs)与[SessionServices](../../../../../../codex/codex-rs/core/src/state/service.rs) | 本轮装配再次阅读显式字段、发布前固定 IDs、可替换 TimeProvider 和 MCP 单 owner。采纳固定借用接线与 lifecycle 分离；本项目不复制 Rust/Arc/Tokio、默认平台实现或未消费的完整模型/MCP/插件集合 |
| [DeepSeek AgentRegistry.closeInitiators/disposeInitiators/runWithInitiator](../../../../../../deepseek-harness/packages/core/agent/src/index.ts) | 本轮装配阅读封闭入口、返回 Promise 的活动计数、失败/完成后释放和共享排空。采纳七方法有限门禁与原调用退出后归还名额；不引入 Cordis/AsyncLocalStorage、隐式 initiator 归因或重入豁免 |
| [DeepSeek AgentLoop.prepare/setupAndPublish/raceAbortCall](../../../../../../deepseek-harness/packages/core/agent-loop/src/index.ts) | 本轮装配阅读准备前建立 owner、setup 后才发布、memoized 逆序回收及取消后迟到值释放。采纳发布与准备分开、只清理实际取得资源；其 raceAbort 不能证明原操作退出，本项目保留原启动 Promise，不复制提前结束等待、Session/Cordis 工厂或长寿资源移交 |
| [Codex shutdown_all_threads_bounded](../../../../../../codex/codex-rs/core/src/thread_manager.rs)与[AgentTreeShutdown/request_agent_tree_shutdown](../../../../../../codex/codex-rs/core/src/thread_manager/shutdown.rs) | 本轮阅读有界关闭、未完成 Thread 保留，以及先封锁启动、等待原树完成、交接仍归调用方。采纳取消观察不取消关闭、有限安全错误分类和正面退出证据；不复制 Rust/Tokio、Thread 删除、MCP 资格回收或 AgentTree 层级结构 |
| [DeepSeek Scope.dispose/quiesceFiber](../../../../../../deepseek-harness/packages/core/scope/src/index.ts)与[AgentRegistry closeInitiators/disposeInitiators](../../../../../../deepseek-harness/packages/core/agent/src/index.ts) | 本轮阅读共享关闭 Promise、等待 Fiber inertia、关闭接纳后等待真实活动边界。采纳共享等待、停止与静止分离；本项目复用 Controller.wait 报告，不引入 Cordis Fiber/Context、AsyncLocalStorage 或重入资源图 |
| [Codex on_task_finished / handle_task_abort](../../../../../../codex/codex-rs/core/src/tasks/mod.rs) | 本轮阅读 finishing、精确 turn_state 清除、取消后等待/join 与持久中断标记。采纳结束候选、退出/收尾和事实发布分别处理，不复制上游任务替换、错误到 idle 的推导或 Rust/Tokio 生命周期 |
| [DeepSeek interruptedTurnClosers](../../../../../../deepseek-harness/packages/core/session/src/repair.ts)与[session invariant](../../../../../../deepseek-harness/packages/core/session/src/invariant.ts) | 本轮实际阅读关闭内部未决部分再结束 Turn、平衡日志不生成修复及延迟应用状态的职责。上游使用 Session 数值 Turn/Step、模型消息及合成工具 transcript，本模块仅对真实公开助手 Item 收尾，不借工具错误消息证明实际操作失败/可重试，也不接管启动恢复 |
| [Codex start_task / handle_task_abort / abort_turn_if_active](../../../../../../codex/codex-rs/core/src/tasks/mod.rs) | 本轮阅读 task.done 通知、取消后等待完成/超时再 join、精确目标及收尾记录。采纳取消、退出屏障与终态分别监督；本项目 Controller 持有完整目标并等待单轮退出与控制调用，不复制 Rust/Tokio、强制 abort/join、替换活动任务、inbox 或上游时间阈值 |
| [DeepSeek ReactLoopAgent cancel / whenIdle / kick](../../../../../../deepseek-harness/packages/core/agent-loop/src/agent.ts) | 本轮阅读 signal 取消、activityDone 及 finally 收敛，whenIdle 还可能跟随替换/后继活动。采纳取消不能代替退出、异常后仍须收尾；本项目严格跟踪一个 DriverRun，不用整个 Agent 的 whenIdle 替代单轮 finished，不复制 Loop、inbox、唤醒或后继任务行为 |
| [DeepSeek Agent.whenIdle 契约](../../../../../../deepseek-harness/packages/core/agent/src/runtime-types.ts) | 本轮核对 whole-agent quiescence 明确不等于特定消息结算。采纳身份/屏障精确归属；本文件分别保留业务结果、流结束和退出，不将平台空闲或助手收敛当作 Turn 持久终态 |
| [DeepSeek quiesceFiber / createScope](../../../../../../deepseek-harness/packages/core/scope/src/index.ts) | 本轮阅读异步 dispose/inertia 退出、竞态共用完成及资源 owner。采纳清理需显式确认和实例/单轮 ownership 分开；代码依赖 Cordis Fiber，不能直接复用到当前 Core，本项目沿用原生 DriverRun.finished，不新增 Scope/Loader 或通用生命周期容器 |
| [DeepSeek prepareExecution / dispatchToolBody](../../../../../../deepseek-harness/packages/core/tools/src/index.ts) | 本轮阅读派发前取消复核、等待已开始 body 收尾和 finally 解除信号关联。采纳不抛弃在途工作与收尾观察；本项目不执行工具、不复制默认 gate/包装器，也不把迟到取消统一覆盖已观察成功，操作未知与提交未知仍由权威账本分别核对 |
| [Codex SQLite busy_retry / begin_immediate / fetch_one_write](../../../../../../codex/codex-rs/state/src/sqlite/busy_retry.rs) | 前轮阅读 writer 资格、提交后才暴露结果以及取消可能丢失已成功提交响应的边界。采纳“未收到提交结果不等于失败”、只确认持久正面证据；本文件只查询，不引入 SQLx、SQLite 写入、BUSY 重试或重跑已开始回调 |
| [Codex RolloutRecorder flush / write_pending_with_recovery](../../../../../../codex/codex-rs/rollout/src/recorder.rs) | 前轮阅读 Flush 消息与 ack、writer 处理完成后确认，以及原文件写入的恢复路径。采纳排队、确认和业务结束分别表达；本项目核对同事务持久记录，不将 flush/EOF 当作 Turn 完成，不复制文件重开重试或 JSONL writer 作为权威账本 |
| [Codex read_thread_view](../../../../../../codex/codex-rs/app-server/src/request_processors/thread_processor.rs) | 前轮阅读持久元数据/历史与可选 live 视图的组合、未物化回退及 stale Turn 展示处理。采纳历史凭据和当前视图分开核对；本项目全部证据来自一个 PersistenceReadView，不覆盖 live 状态、不回退内存视图，也不在查询时修复/中断执行 |
| [DeepSeek PersistenceCoordinator inspect / commitPrepared / isPreparedSourceCurrent](../../../../../../deepseek-harness/packages/session/session-persistence/src/coordinator.ts) | 前轮阅读检查视图、持久 revision 核对、原 source 变更后重新加载，以及 repair 与持久 owner 建立的独立路径。采纳稳定读取边界、观察不等于取得执行 owner；本项目用单快照核对接纳/事实/当前投影，不复制恢复修复、反复重载、序列队列或附着 Session |
| [DeepSeek SessionPreparations inspect / reserve](../../../../../../deepseek-harness/packages/session/session-persistence/src/preparations.ts) | 前轮阅读 inspect 只观察准备 source，而 reserve 单独等待并精确持有 entry、提交后再确认当前预留。采纳查询与排他 ownership 分开、取消不能代替持久结果；本文件没有预留、消费、Cordis 缓存或自动重试，confirmed 也不移交 live 执行能力 |
| [Codex start_task / spawn_pending_work](../../../../../../codex/codex-rs/core/src/tasks/mod.rs) | 前轮阅读活动 Turn 归属、待处理工作预留及异步配置后精确核对预留仍有效的路径。采纳等待后重新核对 owner/准备绑定；本项目重新读取幂等键、槽位和 Thread 快照，并在同事务持久接纳，不复制 Arc/Tokio 结构、隐式任务替换、inbox 或将内存锁当作持久互斥 |
| [Codex ThreadQueueProcessor start](../../../../../../codex/codex-rs/app-server/src/request_processors/thread_queue_processor.rs) | 前轮阅读 StartIfIdleSubmission 对非空闲、待触发和 draining 的明确拒绝。采纳入队/准备不等于接纳、已有活动明确拒绝；本项目不复制网络队列/响应分派，也不以 RPC ID 替代 clientRequestId 或实际 Turn 身份 |
| [DeepSeek ReactLoopAgent kick / turn](../../../../../../deepseek-harness/packages/core/agent-loop/src/agent.ts)与[session invariant](../../../../../../deepseek-harness/packages/core/session/src/invariant.ts) | 前轮阅读运行预留、取消检查、turn/start 与输入记录，以及已有 openTurn 时拒绝再次开始。采纳显式 Turn 边界和不可重开活动执行；本项目复用 protocol 九态及持久身份，不采用连续数字 turn 计数或将内存 append 视作耐久接纳，不在本文件启动 Loop |
| [DeepSeek SessionPreparations commit / consume](../../../../../../deepseek-harness/packages/session/session-persistence/src/preparations.ts) | 前轮阅读等待加载后核对原 entry、reserved/committing 状态及精确消费准备项。采纳异步后重查和准备结果不能复活失效 owner；本项目以持久事务和固定身份绑定确认，不复制 Cordis Session 缓存、内存预留或准备句柄替代幂等记录 |
| [DeepSeek PersistenceCoordinator append / appendCore](../../../../../../deepseek-harness/packages/session/session-persistence/src/coordinator.ts) | 前轮阅读排队前捕获批次、连续性检查，以及 appendBatch 成功后才推进物化状态。采纳稳定快照与确认提交后移交；本项目同事务保存事实、投影和完整接纳记录，不复制 write-behind、seq=0 延迟物化或上游重试行为 |
| [Codex ThreadManager reserve_thread_id / start_thread / spawn_internal_session](../../../../../../codex/codex-rs/core/src/thread_manager.rs)与[thread_start_inner](../../../../../../codex/codex-rs/app-server/src/request_processors/thread_processor.rs) | 前轮阅读 Host 分配身份、公开与内部父关联分开及已选配置构建。采纳可信入口固定身份/绑定、公共创建与内部委派分开的职责；本项目 root 创建只提交持久元数据，不复制上游运行时 spawn、配置覆盖、完整历史 fork、MCP 初始化或自动创建活动 Agent |
| [Codex thread_list_response_inner / read_thread_view](../../../../../../codex/codex-rs/app-server/src/request_processors/thread_processor.rs) | 前轮阅读筛选/分页参数交给 ThreadStore、持久元数据与可选 live 视图的读取路径。采纳命令创建和只读视图分离；本项目只返回一个 PersistenceReadView 中的已提交投影，不采用内存 Thread 回退、rollout 延迟物化、加载完整 Turn 历史或上游分页/身份模型 |
| [DeepSeek SessionStore prepare / enter / create](../../../../../../deepseek-harness/packages/core/session/src/index.ts) | 前轮阅读不可变 header 准备、发布前重复身份检查、enter 后 announce 及异常撤销附着。采纳稳定快照、唯一身份和准备/对外发布分开；本项目以同一持久事务确认 root Thread，不采用 Session/Agent 同一身份、内存 session-n 计数器、Cordis effect 发布或内存注册成功等于持久成功 |
| [DeepSeek PersistenceCoordinator create / inspect](../../../../../../deepseek-harness/packages/session/session-persistence/src/coordinator.ts) | 前轮阅读排队前捕获元数据、重复持久身份拒绝、首次 append 才物化，以及 inspect 不发布/不提交恢复。采纳等待前稳定捕获和查询不触发恢复；本项目创建立即请求同事务耐久提交，不复制每 Session 写队列、延迟创建、恢复重试循环或 prepared-session 缓存 |
| [DeepSeek session-query workspace-access](../../../../../../deepseek-harness/packages/session-query/tool-session-query/src/workspace-access.ts)与[operations](../../../../../../deepseek-harness/packages/session-query/tool-session-query/src/operations.ts) | 前轮阅读目标授权、观察到的身份/归属复核，以及搜索范围过滤与分页的消费。采纳先授权再查询并核对返回范围；本项目依据可信 Profile/subject 与 PersistenceScope，在 Storage 过滤后再分页，不采用同 cwd 即授权、当前 Session 直接豁免或取回跨范围页后本地裁剪 |
| [Codex ToolRegistry / register_trusted_with_native_review](../../../../../../codex/codex-rs/core/src/tools/registry.rs) | 前轮阅读本地运行项、元数据准备及可信项重复注册的明确冲突。采纳唯一注册身份、能力描述与执行实现分开；本项目只按 protocol DriverKind 静态注册，不复制工具名称空间、ToolPolicy、hooks、外部工具重复时跳过的策略或具体派发逻辑 |
| [Codex SessionTask / start_task](../../../../../../codex/codex-rs/core/src/tasks/mod.rs) | 前轮阅读按种类提供 run/abort 的窄任务面，以及 Session 持有单轮取消、done 和执行归属。采纳选择/借用与单轮监督分别负责；本项目只返回已有 DriverRun，不在 Registry 发起任务、替换活动 Turn、创建 Tokio 结构或代替接纳事务/退出监督 |
| [DeepSeek LlmRuntime prepareRoutes / commitRoutes / prepareCall](../../../../../../deepseek-harness/packages/llm/llm/src/index.ts) | 前轮阅读全量候选校验后发布、重复路由拒绝、描述副本和准备句柄固定注册/配置。采纳完整校验才发布与同一已捕获入口，按实际能力快照精确匹配；本项目不接模型、默认重试或 one-shot 模型调用，不实现 Cordis effect、热替换、卸载、middleware 或动态 Provider 路由 |
| [DeepSeek AgentHandle / setFactory / enter](../../../../../../deepseek-harness/packages/core/agent/src/index.ts) | 前轮阅读查询返回裸 Agent、只有 owner 持有 dispose、工厂/实例发布的唯一冲突边界。采纳普通借用面与销毁能力分离；本项目运行时只发布 Driver 四成员 wrapper，boot 保留实例，不复制 Agent/Session 共用身份、创建发布事务或 Cordis 注册收尾 |
| [Codex SessionConfiguration](../../../../../../codex/codex-rs/core/src/session/session.rs)与[new_turn_with_sub_id_if / new_turn_from_configuration](../../../../../../codex/codex-rs/core/src/session/turn_context.rs) | 前轮阅读本轮配置副本、从已选择配置/环境构造上下文而未启动工作的路径；采纳执行前固定配置职责。本项目只捕获 core-api 的非秘密版本引用，真实配置加载与能力/版本可用性委托可信 owner，不复制 SessionServices、环境激活、插件/模型服务或配置变更写入方式 |
| [Codex prepare_agent_spawn_config / build_agent_shared_config](../../../../../../codex/codex-rs/core/src/agent/child_config.rs) | 前轮阅读从实际 Step/Turn 的有效模型、Provider、审批策略、沙箱及 cwd 构造子配置，再应用角色/请求覆盖。采纳真实父关联和父约束继承；本项目以 Thread/Turn/Item/invocation 明确定位，保持共享预算账户、只读及期限，不复制 Config 克隆、角色覆盖和 sandbox/cwd 字段，也不允许客户端变更固定配置 |
| [DeepSeek ReactLoopAgent 请求构造](../../../../../../deepseek-harness/packages/core/agent-loop/src/agent.ts) | 前轮阅读 structuredClone/deepFreeze seedConfig、agent/request waterfall、Provider/模型完整检查、prepareCall 与 canonicalHeader 记录。采纳独立快照、显式选择及 await 后取消检查；此处不运行模型、不接中间件、不采用 NO_ADAPTER 回退，也不把它的按 step 头部变更或内存 append 当成本项目的同事务接纳 |
| [DeepSeek createScope](../../../../../../deepseek-harness/packages/core/scope/src/index.ts)与[Tools prepareExecution / dispatchToolBody](../../../../../../deepseek-harness/packages/core/tools/src/index.ts) | 前轮阅读 scope 的父绑定、fiber 注册 ownership、共享 dispose，以及取消检查、执行前 gate、派发后等待 body 收尾与 finally 清理。采纳资源必须由 owner 持有、取消与退出分离；本文件只解析资源引用，不取得资源或派发，不复制 Cordis 事件路由 scope、默认 allow、工具 Registry 或 fiber 生命周期 |
| [Codex ConnectionSessionState](../../../../../../codex/codex-rs/app-server/src/message_processor.rs)、[ConnectionAuth](../../../../../../codex/codex-rs/app-server-transport/src/connection_auth.rs)及 [ConnectionRpcGate](../../../../../../codex/codex-rs/app-server/src/connection_rpc_gate.rs) | 前轮实际阅读 OnceLock 固定初始化状态、owner_generation 失效检测，以及关闭新处理后等待已开始处理收尾。采纳固定身份、当前授权与接纳/收尾分离；本项目使用显式 Host/Profile/subject/connection 和强制授权器，不复制账户代际、Tokio 任务门或连接表，也不声称已实现动态撤权监听 |
| [Codex Exec SessionRegistry](../../../../../../codex/codex-rs/exec-server/src/server/session_registry.rs) | 前轮阅读 attach 的服务端新 connection_id、精确 SessionHandle 绑定和已附着拒绝；采纳连接身份与持久执行身份分离。此处不将 sessionId/连接重附着当作 Profile 授权，也不引入会随连接清理的执行所有权 |
| [DeepSeek AgentRegistry initiator](../../../../../../deepseek-harness/packages/core/agent/src/index.ts)及 [session-query workspace-access](../../../../../../deepseek-harness/packages/session-query/tool-session-query/src/workspace-access.ts) | 前轮阅读 AsyncLocalStorage 仅作归因、callerOf 的显式 Agent 来源、authorizeTarget 的受控查询及 assertObservedTargetAuthorized 的结果复核。采纳显式主体和目标归属须由权威读取验证，不采用 ambient Agent 自动授权、Session/Agent 单一身份或以 cwd 相同作为 Profile 授权规则 |
| [DeepSeek jobs-local assertAccess](../../../../../../deepseek-harness/packages/jobs/jobs-local/src/index.ts)及 [API request trust](../../../../../../deepseek-harness/packages/client/connection/src/api-request-trust.ts) | 前轮阅读 owner Session 精确匹配，以及 Host/Origin/Fetch-Metadata 的 transport fence。采纳不同层分别核对的职责，不采用无 owner 任务默认开放或将网络同源/内部调用视为主体权限；认证、方法访问与工具 Policy 继续分开 |
| [Codex SessionServices](../../../../../../codex/codex-rs/core/src/state/service.rs) | 前轮实际阅读明确服务字段、MCP 单 owner 注释及 time_provider 注入；采纳显式依赖和可替换时钟职责，不复制完整模型/MCP/沙箱服务列表、Arc/锁或具体实现。本项目按实际消费增加窄依赖 |
| [DeepSeek AgentOptions/Agent.ctx](../../../../../../deepseek-harness/packages/core/agent/src/runtime-types.ts)与[ReactLoopAgent 构造](../../../../../../deepseek-harness/packages/core/agent-loop/src/agent.ts) | 前轮实际阅读可扩展 AgentOptions、Cordis Context、scope ownership 和构造依赖；采纳由 owner 提供运行资源的职责，不采用开放选项合并、ctx 服务查找或按调用时默认模型解析，继续复用固定 Driver 配置与窄执行面 |
| [Codex SessionTask / abort_turn_if_active / on_task_finished](../../../../../../codex/codex-rs/core/src/tasks/mod.rs) | 前轮实际阅读精确目标匹配、取消后等待 task.done、join 及清理职责；采纳取消与退出分开的原则。本项目保留 Thread/Turn、cancelling 占位与事务终态，不复制 Rust Session、任务替换或后续 inbox 行为，也不从上游提取本项目状态枚举 |
| [DeepSeek Agent.cancel / whenIdle 契约](../../../../../../deepseek-harness/packages/core/agent/src/runtime-types.ts)与[AgentLoop 实现](../../../../../../deepseek-harness/packages/core/agent-loop/src/agent.ts) | 前轮实际阅读 cancel 发信号、whenIdle 等待活动，以及 kick 的 finally 收尾；采纳取消请求不等于静止。本项目使用九态与单轮 DriverRun.finished，不采用其 idle/running 两态、单一 Agent/Session 身份、inbox/steer 或 Cordis Context；当前已有单轮监督与 Controller，真实适配器退出仍待验证 |
| [DeepSeek PersistenceCoordinator.load / inspect](../../../../../../deepseek-harness/packages/session/session-persistence/src/coordinator.ts) | 核对读取观察与持久恢复的区别；Core 已有给定可信 root 目标的中断恢复，普通读取不修复、不恢复旧 owner，也不自动重做执行。全局扫描与真实后端仍待实现 |
| [DeepSeek ProjectionDefinition / restore / drive](../../../../../../deepseek-harness/packages/session/session-projection/src/index.ts)与[SessionStats 具体 fold](../../../../../../deepseek-harness/packages/session/session-stats/src/projection.ts) | 前轮实际阅读 drive 的逐事实 apply 与 observedSeq 始终推进、restore 和具体 fold。采纳纯投影和统一观察水位职责；本项目直接协调三个静态投影器，复用持久检查点，不复制 Cordis 注册表、从 0 开始且等于数组下标的 seq、开放事件或统计投影的静默忽略 |
| [Codex project_rollout_line](../../../../../../codex/codex-rs/app-server-protocol/src/protocol/thread_history_projection.rs) | 前轮实际阅读 canonical ItemCompleted 转换为 changed_items、调用方按事实顺序处理，以及 TurnStarted/Complete/Aborted。采纳持久事实更新公共投影、完整 Item 收敛内容；不复制无前态覆盖、静默忽略或由 error 推导失败，本项目另核对 Item 固定来源与 UTF-16 增量接续 |

## 维护约定

每次任务先执行 [Harness 协作规则](../AGENTS.md) 中的复用检查。优先直接使用本项目已有实现，充分阅读 Codex 和 DeepSeek Harness 的相关实际源码。兼容的独立功能优先复用，需要适配时只补必要差异，多处真实消费再提取共享。交付时说明源码依据、实际复用内容、适配差异，以及授权、事务、取消和资源归属的验证结果。仅借鉴设计时说明具体原因。

每次新增或修改本模块，同步更新本 README 对应正文与文末记录，写明日期、兼容性影响及实际验证。源码类型、函数和关键规则使用简短中文注释；新增参考须记录实际文件、采纳职责和差异。区分已声明的 protocol/core-api 契约、Core 已实现的行为与仍待运行时验证的内容。修改 protocol 时必须另行同步其 README 正文和记录。

## 验证

在 browseros-agent 根目录执行：

```powershell
bun install --offline --ignore-scripts --frozen-lockfile --filter @browseros/harness-core
bun run --filter @browseros/harness-core typecheck
bun run --filter @browseros/harness-core-api typecheck
bun run --filter @browseros/harness-core test
bun run --filter @browseros/harness-storage test
bun run --filter @browseros/harness-boot test
node node_modules/@biomejs/biome/bin/biome check packages/harness/core
git -c core.whitespace=cr-at-eol diff --check
```

Core 共通过 1368 项测试，Context 通过 19 项，Compaction 通过 36 项，Storage 通过 157 项，Boot 通过 49 项。Harness TypeScript 与改动范围 Biome 检查通过。`*.types.ts` 只参与 TypeScript 编译。

统一执行组合测试覆盖变换后重判和审批绑定、权限拒绝和撤销零调用、重复接纳、取消收尾、提交未确认与观察者失败隔离。真实 Executor 和 SQLite 组合另验证审批事务、占用、结算、效果留存及两个跨进程退出窗口。资源点授权和资源退出随产品领域服务验证。

## 运行时作用域注册表

TurnController 在最终授权通过后、调用 Driver 前同步登记作用域。Host 可将同一个注册表通过 `core.scopeRegistry` 交给 Boot，并在自己的 `readCurrent` 中调用 `resolve()`。省略时 Controller 使用本实例的注册表。登记冲突会阻止派发。取消或停止时先撤销作用域再触发 `AbortSignal`，Driver 启动抛错或退出时也撤销。事件流、退出证据、资源释放或终态提交仍待核对时，原 owner 继续监督收尾。 [TurnController](src/runtime/turn-controller.ts) · [Core 装配](src/create-harness-core.ts)

可信 Host 为每次启动创建一个 `createScopeRegistry(hostEpoch)`。Turn owner 以 `DriverExecutionTarget` 和 `context.resources.scopeId` 登记资源作用域，并持有该次登记的 `dispose()`。同一 Profile 的活跃 scope 拒绝重复登记，另一 Profile 可独立使用同名 scope。`resolve()` 核对 Host、Profile、主体、Thread、Turn 和 Agent 实例，返回查询时的冻结绑定。owner 撤销后重新查询即失效。资源授予、授权版本和派发决定分别由资源 owner 和策略服务提供。 [实现](src/scopes/scope-registry.ts) · [测试](tests/scopes/scope-registry.test.ts)

身份字段直接复用 core-api 和 Core 的 `capturePrincipal()`、`captureExecution()` 及严格数据校验。插入和撤销适配 DeepSeek Harness `47f943859b` 的 `NamedEntries.insert()`，保留冲突拒绝和精确幂等撤销，索引改为 Profile 与资源作用域的二元组。其 `ScopedLayers` 的作用域继承和释放依赖 Cordis Context。Codex `67f0994b53` 的 `tool_invocation()`、`InvocationReservation::reserve()` 和 `with_live_invocation()` 用于核对活跃查找、冲突与所属运行时，原实现依赖 Rust Session、弱引用与取消令牌。 [Core 身份捕获](src/access/execution-data.ts) · [DeepSeek 注册表](../../../../../../deepseek-harness/packages/core/scope/src/store.ts) · [Codex 调用归属](../../../../../../codex/codex-rs/core/src/agent/host/invocation.rs)

## 后续顺序与边界

PR-04 已将统一 Executor 接到 SQLite 私有调用和审批账本，并通过 Boot 接入由 Host 注入的准备与派发权威读面。Boot 提供 SQLite 审批等待、根 Turn 派发预算核验和启动恢复编排。产品 Host 提供经过鉴权的通知路由及完整可信恢复工作集。独立 MCP 的执行和审计使用 Host 连接的独立授权范围。Thread 创建结果未知时的可信交接仍待接线。 [Boot 审批等待](../boot/README.md#审批通知与等待) · [Boot 启动恢复](../boot/README.md#启动恢复)

Boot 已接入普通根 Turn 的 SQLite 派发归属和 `maxToolCalls` 核验。NativeLoopDriver 已串接普通模型步骤和工具批次。DeepSeek 适配器经同一 `ModelService` 接入，静态和 Cordis 均通过本地 HTTP/SQLite 回归及官方 `deepseek-flash` 冒烟。产品工具和生产传输随产品装配接线。 [NativeLoopDriver](#nativeloopdriver) · [DeepSeek 接入与验收](../models/README.md)

Clock/IDs 的基础类型和窄构造接线已有实现，具体唯一 ID/时钟/调度后端、完整 Host 关闭接口和后续注册句柄继续随消费者落实；不为早期 FakeDriver 强制构造 Model/Context/Executor 或默认放行 Policy。取消信号、DriverResult 与提交确认各有独立含义，恢复只核对/中断，不复活旧 owner 或重做副作用。详见 [core-api 组合审查](../core-api/AUDIT_2026-11-06.md)。

## 持久事件查询与实时接续

`thread-events.ts` 接入门面的 `readEvents` 和 `openThreadEvents`，与既有七个方法共用 Core 接纳门禁。每次读取用当前 CallerAccess 取得授权，在一个一致读事务内核对 Thread 水位和固定事件窗口。流打开时捕获回补水位。SQLite 保留已提交的连续日志，迭代每次最多读取 32 条并受 Storage 页上限约束，逐条投递并推进游标。每页重新授权，页间让出事件循环。追平后 SQLite 按 Thread 的提交提示唤醒读取。采用其他适配器且缺少提示能力时沿用定时读取。句柄释放取消原读取和等待，Core 关闭会等原在途读取真正退出。

审批答复由 Boot 复用工具账本和既有等待器。连接订阅身份及响应与通知的顺序由 App Server 管理。 [事件服务](src/events/thread-events.ts) · [App Server](../app-server/README.md)

## 本地委派接纳与提交核对

可信工具体调用 `HarnessCore.owner.admitLocalDelegation(intent, task)`。Core 以 ToolExecutor 实际传入的 intent 找到原授权版本、排他占用和有效期限。任务参数使用有序文本与可选预算，父身份来自实际派发。配置 owner 按请求目标解析固定 Agent 和 Driver。当前支持由根模型工具发起的一层串行文本委派，子资源受父范围和本次工具授权约束。接纳解析器沿用父子 lineage、只读继承及更早期限。 [内部命令](src/runtime/local-delegation.ts) · [派发边界](src/tools/tool-dispatch.ts) · [接纳解析](src/access/admission-resolver.ts)

同一 SQLite 写事务创建独立子 Thread、Turn 及输入 Item，记录共享账户预留，并追加父 `delegation/created` 和原工具卡引用。根接纳和子接纳共用同事务事实写入与投影。同一父 invocation 的重复请求如实返回原接纳凭据，目标、任务、业务输入或请求额度不同则冲突。只有明确提交的 `accepted` 移交现有 TurnController。提交确认丢失时保留原父调用和拟分配定位，`reconcileLocalDelegation` 在当前父子查询授权下只读核对，返回原关联及子执行投影。空查询继续保留未确认语义。 [共享接纳事实](src/persistence/admission-facts.ts) · [双流核对](src/persistence/commit-reconciliation.ts)

父取消通过同一持久活跃槽限制新接纳。已提交子执行通过父索引定位，通过现有 Driver owner 中断并监督退出。实际子派发前重查父 owner、持久关联及撤销状态。Boot 恢复逐项核对父子关联和旧资源退出证据，再在子、父 Turn 各自的流保存中断。产品委派工具、Browser Agent 配置、结构化结果及 Chromium 资源接入由后续阶段消费。 [运行 owner](src/runtime/turn-controller.ts) · [Boot 恢复](../boot/src/lifecycle/startup-recovery.ts)

| 已核对的上游源码 | 采用情况及对应测试 |
| --- | --- |
| Codex `67f0994b53` [spawn_agent_internal](../../../../../../codex/codex-rs/core/src/agent/control/spawn.rs#L769) 与 [spawn_publication_tests](../../../../../../codex/codex-rs/core/src/agent/control/spawn_publication_tests.rs#L195) | 参考父向索引、移交前所有权及提交前与确认前的故障窗口。Rust/Tokio 的边写入与子接纳分步。这里复用原 TurnController 和 SQLite 同事务接纳，验证回滚、硬退出重开及零重派。 |
| DeepSeek Harness `47f943859b` [startInProcessRun](../../../../../../deepseek-harness/packages/subagent/subagent-in-process-driver/src/index.ts#L102) 与 [appendBatch](../../../../../../deepseek-harness/packages/session/session-persistence-sqlite/src/index.ts#L284) | 参考固定父策略、发布后移交取消和退出监督。上游依赖 Cordis Agent/Session 和 node:sqlite 单 Session 批次。这里沿用 Harness 接纳解析与作用域监督，双流、私有关联和额度由 Bun SQLite 一起提交。双装配覆盖取消先后、实际派发前复核与子退出等待。 |

复现命令为 `bun test packages/harness/storage/tests/integration/local-delegation-sqlite.test.ts`。 [真实 SQLite 双装配测试](../storage/tests/integration/local-delegation-sqlite.test.ts)

### 产品前台委派

`delegate_agent` 经过同一 ToolExecutor、Policy 和审批。工具参数只描述 Browser 任务、业务输入和期望字段提示，Host 配置子预算，执行身份来自原排他占用。工具在明确接纳后等待该子执行的 owner 退出，等待期间不持有 SQLite 事务。子状态取自真实已提交终态，有限文本取自子模型已结算步骤并作为父工具反馈。父取消和工具期限通过原 owner 传递，提交确认丢失只核对原结算事实。启动恢复先恢复子 Turn，再按原父调用补记结算。

文本块选择提取自 DeepSeek Harness `outputValueText()`。前台取消交接及 Codex 指定子执行等待和提交丢失用例用于行为参考。 [工具实现](src/tools/delegate-agent.ts) · [结算](src/runtime/local-delegation-result.ts) · [复用记录](../../../vendor/deepseek-harness/UPSTREAM.json)

## 编排 Turn 的接纳收尾

Agent Job、独立 ToolTask 和 Workflow 工具节点复用 [Turn 接纳](src/runtime/turn-admission.ts)。接纳明确未提交的异常由内部入口返回 `HOST_UNAVAILABLE`，供原调度器重试。接纳结果未知时，只有原回调已经形成接纳候选，Controller 才能按原定位使用 [提交核对](src/persistence/commit-reconciliation.ts) 查验凭据。匹配已提交且仍为 `created` 的 Turn 交给本 Controller 的结算路径，以 `interrupted` 持久化。Driver 派发和资源登记次数均为零。

结算确认丢失时继续核对原事件批次。读取不到接纳记录时保留原未决，停机等待仍检查该记录。ToolTask 摘要由关闭报告和提交核对共同校验。 [Controller](src/runtime/turn-controller.ts) · [Core owner](src/core-owner.ts)

可信 ToolTask 可以为本次请求固定一份工作区引用。Core 将引用与原工具注册及规范参数一并纳入幂等摘要，在接纳前确认计划返回同一引用，并把它写入原执行上下文。重复请求先查询原接纳凭据，当前授予只参与新接纳和原派发。旧任务沿用原摘要格式。 [ToolTask 输入](src/runtime/tool-task.ts) · [接纳](src/runtime/turn-admission.ts)

- 2026-12-05 Windows 产品工作区只读 ToolTask 联调验证替换或重启后仍可核对原凭据，改变路径或授予会冲突，旧授予无法触发新派发。 [双装配联调](../storage/tests/integration/native-workspace-tool-task-sqlite.test.ts)

结算复用现有 `reconcileAdmission`、`reconcileCommit`、控制邮箱及 Turn 终态事务。DeepSeek Session 修复的上游逻辑补齐其自身 transcript，Codex 记忆队列可按租期重领。本项目使用自身的执行身份、事件水位和显式提交证据完成原 Turn 收尾。 [DeepSeek Session 修复](../../../../../../deepseek-harness/packages/core/session/src/repair.ts) · [Codex 作业认领](../../../../../../codex/codex-rs/state/src/runtime/memories.rs)

Agent Job 的绝对期限从原认领读取，和 Core 解析出的预算期限取最小值。创建事实时复核期限，接纳成功后沿用 Controller 的期限与实际退出监督。请求预算继续和当前授权预算求交。 [Turn 接纳](src/runtime/turn-admission.ts)

## 普通原生对话的模型与预设

`preset/list` 核对只读权限。普通对话在 `captureAdmissionRequest` 固定可选组合。仅内部根执行可传入该目标，接纳前和事务中复核当前发布状态。重放与原回执核对先查原配置，忽略实时目录是否仍列出历史版本。

## 原生技能查看与原文件授权

`skill/list`、`skill/read` 和 `service/catalog/watch` 均为只读。鉴权目标仅携带必要的技能 ID，正文引用由 owner 再核验。

## 出站 MCP 目录和显式发现

`mcp/list` 只读。`mcp/discover` 走独立写授权，授权目标包含原服务 ID、配置版本和批次。该方法不持有 Turn 入口或模型调用权。

## Jobs 任务中心

[调用者鉴权](src/access/caller-access.ts) 和 [服务边界](src/access/service-boundary.ts) 区分后台读写。后台专用根只允许携带匹配认领的队列执行进入 [Turn 接纳](src/runtime/turn-admission.ts)，签名目录不能作为接纳依据。

## 工作流执行与节点详情

签名工作流方法分别分类为读与写，调用目标不含业务输入。节点专用根需原后台 Job 或被授权的 ToolTask。通用 Turn 提交与历史查询不能借用受管工作流角色。

## 执行诊断、上下文与签名下载

[执行模型步骤](src/loop/run-model-step.ts)仅在真实组装就绪后采集来源统计。在[模型账本](src/persistence/model-execution-ledger.ts)随原尝试预算一同提交，不采集提示、工具内容和文件名。[调用者授权](src/access/caller-access.ts)逐方法解析检查、上下文、产物读取和释放，保留原会话及执行的独立范围。

## 原执行驱动、配置和子委派

`authorizeAgentExecutionRead` 独立核对原接纳与水位。仅有 `thread/turn/read`、历史正文或目录读取权不能扩大为配置查询。执行和停止仍按原路由授权。

## 变更记录

- 2026-12-22 PR-16 第五十五片 检查原输入、授予和用途，保持模型执行边界。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-browser-page-outline)

- 2026-12-22 PR-16 第五十四片 加入展示目录和显式绑定授权目标。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-client-plugins)

- 2026-12-22 PR-16 第五十三片 补充管理目录目标的只读和写入授权测试。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-host-plugins)

- 2026-12-21 PR-16 第五十二片 记录有据可查的来源计数，读取不触发新模型调用。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-diagnostics)

- 2026-12-21 PR-16 第五十一片 隔离工作流专用工具根，扩充后台授权目标。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-workflow)

- 2026-12-21 PR-16 第五十片 收紧后台执行来源，保留前台执行原授权。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-jobs)

- 2026-12-21 PR-16 第四十九片 新增精确根配置的独立只读授权。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-agent-execution)

- 2026-12-21 PR-16 第四十八片 完善访问目标和发现写分类。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-mcp-inventory)

- 2026-12-21 PR-16 第四十七片 注册三项只读授权边界。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-skill-directory)

- 2026-12-21 PR-16 第四十六片 防止同一键在不同模型之间重放。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-chat-presets)

- 2026-12-21 PR-16 第四十二片 复用原生接纳、重放和事务冲突检查，普通对话与专家任务共用原文指纹。补充[方法权限测试](tests/access/caller-access.test.ts)。 [阶段 B 验收](../../../GensideAI_Native_Harness_PR16_Stage_B_Acceptance.md)

- 2026-12-21 PR-16 第四十一片 按原接纳定位历史专家任务，分别核验首次回执、最近的有效查询和取消结算，复用受信任的本地结果视图。验证静态与 Cordis、签名双面板、两个 Renderer、撤权与断线重挂。历史操作没有新增外发。
- 2026-12-20 PR-16 第三十九片 从原生会话显式定位已离槽执行并核对网页摘要，已加载的助手正文只展示一次。定位、执行状态和原摘要独立授权。验证了 SQLite 连续任务、固定窗口、两页签名读取和重挂。
- 2026-12-20 PR-16 第三十四片复用原执行查询校验，不改变派发或结算。[调用方范围](tests/access/caller-access.test.ts)及[真实 SQLite 九态](../storage/tests/integration/native-thread-turn-read-sqlite.test.ts)已覆盖。
- 2026-12-20 PR-16 第三十三片将根会话目录观察列入只读方法，复用授权解析并隔离目录和正文权限。[调用方与只读边界](tests/access/caller-access.test.ts)

- 2026-12-20 PR-16 第三十二片区分根会话历史观察与正文授权，复用调用方和只读范围核对。[目标最小化与拒绝](tests/access/caller-access.test.ts)

- 2026-12-20 PR-16 第三十一片向历史授权目标提供显式快照上界。[最小授权目标](tests/access/caller-access.test.ts) · [历史页核验](tests/history/history-service.test.ts)
- 2026-12-20 PR-16 第三十片在列表 I/O 前区分正文检索和内部线程授权，复用原 ThreadService。[授权目标测试](tests/access/caller-access.test.ts)
- 2026-12-20 PR-16 第二十八片增加原任务取消及答复核权，限制内部 ToolTask 的写入例外。[专用接纳测试](tests/access/admission-resolver.test.ts) · [SQLite 双装配](../storage/tests/integration/native-expert-cancel-sqlite.test.ts)
- 2026-12-20 PR-16 第二十七片增加原专家任务的读取和显式查询授权边界。[签名连接与双装配验证](../storage/tests/integration/native-expert-task-sqlite.test.ts)
- 2026-12-20 PR-16 第二十六片增加专用根接纳、原请求核对及单工具收尾。通过[真实 SQLite 与签名连接](../storage/tests/integration/native-expert-turn-sqlite.test.ts)和[混合 Browser Preset 回归](../storage/tests/integration/native-browser-turn-control-sqlite.test.ts)。

- 2026-12-20 PR-16 第二十五片增加技能明细按原专家版本授权。通过[目标不匹配和授权隔离测试](tests/access/caller-access.test.ts)。

- 2026-12-19 显式返回审批提交检查的通过结果，保留原拒绝码与持久回执语义。通过[签名审批、撤权与回执回读测试](../storage/tests/integration/native-browser-turn-control-sqlite.test.ts)。

- 2026-12-20 PR-16 第二十四片增加可信后继和换版读写的独立范围。通过[越权及原目标校验](tests/access/caller-access.test.ts)。

- 2026-12-19 PR-16 第二十三片补齐运行时注册列表、移除与原键查证的独立授权。通过[策略与返回范围校验](tests/access/caller-access.test.ts)。

- 2026-12-19 PR-16 第二十二片增加候选专家与注册的独立授权。通过[目标最小化、原请求与批次不符拒绝测试](tests/access/caller-access.test.ts)。

- 2026-12-19 PR-16 第二十一片增加专家设置独立读写授权。通过[目标最小化和原请求匹配测试](tests/access/caller-access.test.ts)。

- 2026-12-19 PR-16 第二十片接入专家重新发现的独立写授权。已验证[只读拒绝、前驱替换与访问降级](tests/access/caller-access.test.ts)。持久化格式保持不变。

- 2026-12-19 PR-16 第十七片接入 `agent/list` 的最小只读授权，其他方法与持久化格式不变。通过[身份、目标和调用取消测试](tests/access/caller-access.test.ts)与[两种装配的连接验收](../storage/tests/integration/native-control-plane-sqlite.test.ts)。
- 2026-12-18 PR-16 第十五片增加原根委派观察的[最小授权与目标测试](tests/access/caller-access.test.ts)。复用线程提交监听、共享读范围和原执行账本，审批、派发及取消保持独立。
- 2026-12-18 PR-16 第十四片为 Browser 委派增加独立只读授权，复用工具快照校验及原额度下的结果封装。原审批、取消、派发及结算规则不变。已验证[最小授权目标](tests/access/caller-access.test.ts)和[静态、Cordis 的 SQLite 投影与异常证据](../storage/tests/fixtures/browser-turn-evidence.ts)。

- 2026-12-17 增加网页摘要原接纳的只读授权与幂等点查。覆盖最小授权目标、旧 Host、其他主体和同键冲突。 [访问测试](tests/access/caller-access.test.ts) · [接纳测试](tests/runtime/turn-admission.test.ts)

- 2026-12-08 增加原 Browser 根 Turn 摘要的独立读授权，签名查询绑定原 Thread 和 Turn。 [双装配联调](../storage/tests/integration/native-browser-turn-control-sqlite.test.ts)
- 2026-12-08 增加 Browser 持久审批回执的专用读授权。双装配联调验证错目标和普通连接拒绝。 [双装配联调](../storage/tests/integration/native-browser-turn-control-sqlite.test.ts)

- 2026-12-08 原审批事务支持签名 Browser 委派的目标和提交授权复核。双装配验证回执重读、撤权和唯一消费。 [双装配联调](../storage/tests/integration/native-browser-turn-control-sqlite.test.ts)

- 2026-12-08 接入 Browser 待决审批的专用读取授权。双装配 SQLite 验证了签名连接查询及对错误 Thread、Turn 和普通连接的拒绝。 [双装配联调](../storage/tests/integration/native-browser-turn-control-sqlite.test.ts)

- 2026-12-07 可信 Browser Turn 的首次接纳与提交决定共用原 Tab 校验，SQLite 原回执按同一主体和授予摘要核对。 [接纳协调](src/runtime/turn-admission.ts)

- 2026-12-05 增加根 ToolTask 已提交接纳的只读核对，复用原请求指纹和冲突规则。 [Core 测试](tests/runtime/turn-admission.test.ts)

- 2026-12-05 把工作区结果预览接入 Caller 的精确目标和共享持久化读范围捕获。 [授权入口](src/access/caller-access.ts)

- 2026-12-04 保留远端发送后进入未知以及进入后退出未知的原调用结算。 [SQLite 验证](../storage/tests/integration/native-browser-gateway-sqlite.test.ts)

- 2026-12-03 Interaction 复用原工具取消信号与工具结果。正常结算和启动恢复使用同一投影事务关闭原 Turn 的遗留待答记录，已提交答复保留原凭据。 [投影事务](src/persistence/projection-transaction.ts) · [Interaction](../interaction/README.md)

- 2026-12-03 Agent Job 接纳继承绝对期限。Goal 的状态仍由持久 Job 与原 Turn 证据推进。 [Goal SQLite 联调](../storage/tests/integration/goal-sqlite.test.ts)

- 2026-12-03 补齐编排接纳的明确失败和提交未知收尾。真实 SQLite 双装配验证原 Agent Job 结算后派发下一项、ToolTask 接纳和结算回执均丢失时工具零派发，以及带工具任务摘要的关闭报告。 [Jobs 联调](../storage/tests/integration/jobs-sqlite.test.ts) · [ToolTask 联调](../storage/tests/integration/tool-workflow-sqlite.test.ts)

- 2026-12-02 接入产品 Browser 前台委派。真实双装配验证工具白名单、审批、提交确认、预算、父取消、工具期限和硬退出恢复。 [联调](../storage/tests/integration/delegate-agent-sqlite.test.ts)

- 2026-12-02 Core 将可信创建来源交给 Thread 绑定器，原接纳固定 Preset 引用并沿用预算求交。Native Loop 消费固定指令和工具交集，真实 SQLite 与双装配验证根和子接纳以及撤销前零派发。 [Preset](../preset/README.md)

### 2026-11-30 出站 A2A 目录读取

在原接纳事务保存专家引用，使用活跃 ToolExecutor 派发证明及逐项资源授权读取列表。 [双装配](../storage/tests/integration/expert-catalog-sqlite.test.ts)


### 2026-11-30 出站 MCP 工具派发

动态工具按固定注册引用解析作用域。出站适配器在原派发证明上标记物理 I/O，复用现有授权、占用和未知结算。 [双装配](../storage/tests/integration/mcp-client-sqlite.test.ts)

- 2026-11-30 接纳解析捕获 Native Loop 的可选技能目录版本和引用。Core 复用原事务、工具预算、作用域和 Executor 将固定版本交给领域服务。 [接纳校验](src/access/admission-resolver.ts) · [双装配验收](../storage/tests/integration/skill-catalog-sqlite.test.ts)

- 2026-11-30 `model/list` 复用 CallerAccess 的当次只读授权，目标为空，范围来自认证 Caller。 [双装配验证](../storage/tests/integration/model-catalog-sqlite.test.ts)

### 2026-11-29 DeepSeek 单次模型调用

- 新适配器使用原模型监督、固定配置和 attempt 账本。双装配覆盖先提交再请求、工具参数分片、反馈回传以及撤权和取消。 [双装配回归](../storage/tests/integration/deepseek-provider-sqlite.test.ts)

### 2026-11-29 Turn 提交后通知

- 接入开始与终态事实，复用工具结果观察者的容量和排空逻辑。Registry 10 项、TurnController 82 项回归通过，覆盖回滚零通知、原批次精确匹配、重复核对和派发次数。 [接线与验收](#turn-提交后通知)

### 2026-11-29 模型准备 Hook

- 普通模型步骤等待固定的生成设置变换，逐个校验输出上限，并在压缩结算后按新余额再次收紧。静态和 Cordis 的真实 SQLite 用例核对准备、账本和派发，验证失败阻断与实际退出。 [接线与源码复用](#模型准备-hook)

### 2026-11-29 上下文组装 Hook

- 将已冻结的上下文 Hook 接入普通模型步骤，复用原容量、压缩重组、模型账本和取消排空。静态与 Cordis 使用同一组 SQLite 事务用例。 [组装实现与验收](#上下文组装-hook)


### 2026-11-29 本地委派原子接纳

- 提取根接纳事实与 Thread 创建投影，接入内部接纳、按原父调用核对和父子 owner 取消。启动恢复使用同一双流证据与旧资源退出检查。 [实现与溯源](#本地委派接纳与提交核对)

### 2026-11-28 工具 HookRegistry 与冻结接纳

- 新增两个实际工具扩展点的 Registry、Profile/scope/能力匹配、稳定顺序与精确撤销。Turn 接纳固定集合并绑定原执行；变换超时后保留原活动，观察异步且有界。复用原 JSON、Policy、Approval、账本和 owner 收尾，不改变协议或持久化格式。
- 新增 8 项 Registry 回归、8 项 Boot 双装配/排空回归和 3 项 Cordis 注册/依赖连带卸载回归。工具输入变换后的重新授权与审批、拒绝零派发、只读观察失败隔离、原任务退出前保留 SQLite 均有真实装配证据。
- `bun run test:harness`：10 个包类型检查通过，3,391 项测试通过。Windows 独立 Host 两种装配编译验收通过；最终控制器内部整理后另通过 92 项针对性回归。

### 2026-11-25 持久事件门面和 WebSocket 接线

- 新增两项已授权事件读取，复用 SQLite 事件窗口和公共 Schema。App Server 的真实 WebSocket 测试验证回补到实时的接续、断线完成和再次回补。
- 工具账本对已确认回滚的审批答复区分过期、冲突与失效，供 Boot 映射现有业务错误。

### 2026-11-07：建立 Core 最小包配置

- 已检查工作区 Git 状态及适用 AGENTS.md；BrowserOS 工作树内未发现 AGENTS.md，保留现有修改与 protocol/core-api 成果。
- 创建 package.json、tsconfig.json 和本文；声明拟使用的 protocol workspace 依赖，规则源码与测试尚待逐文件实现。
- 兼容性：新增内部包配置，不修改 protocol/core-api 契约、公共 RPC 或事件格式。验证待源码与锁文件接线完成后执行；尚无 Core 运行闭环。

### 2026-11-07：记录首个业务文件设计草案（尚未实现）

- 记录九态迁移与两个纯函数的拟议设计及实际源码依据；等待态直接结算、取消后迟到结果处理仍须确认。
- 中断后的实际 turn-state.ts 为 0 字节；此前正文对“已实现”的描述不准确，本次修正为设计草案。没有可用函数或规则测试。
- 兼容性：未修改 protocol/core-api、事件格式或公共状态；尚未实现状态规则、授权、等待/收尾核对、CAS、持久化或运行监督。

### 2026-11-07：创建首期目录与空白 TS 文件

- 按用户明确要求，建立 FakeDriver 首期所需控制、可信解析、投影、恢复、Driver 注册、提交核对与历史查询目录，以及测试夹具和测试目录。
- 新建 23 个空白 TS 文件，保留原有 turn-state.ts；24 个 TS 文件均为 0 字节。未创建空白测试用例或后续工具、模型及实时事件流文件。
- 同步当前目录、未实现状态及 package.json 中文描述；既有配置和源码文件未被清空。protocol/core-api、实施方案、根 package.json 和 bun.lock 不在修改范围。
- 兼容性：仅增加内部目录骨架，没有新增运行时导出或公共契约。已核对 24 个 TS 文件全部为 0 字节、6 个测试/夹具目录存在、12 处本地链接有效及 README 无行尾空白；84 个非目标既有文件 SHA-256 保持不变，Git 差异空白检查通过。只修改 Core README 和包描述，不执行空文件编译或空测试命令，运行行为仍未验证。

### 2026-11-07：实现首个业务文件与状态规则测试

- 填写 turn-state.ts，直接复用 protocol 状态和终态分类，实现两个同步纯函数；为文件、函数和关键规则添加中文注释。
- 落实本轮 Core 迁移图：同态不迁移、终态不可重开、created/cancelling 占位、启动失败、等待解除后的直接结算及取消进入收尾后的优先路径。真实等待、退出、授权和提交条件继续交给 Controller/Storage，不能凭规则判定伪造成功或回滚。
- 新增 tests/state/turn-state.test.ts，更新当前文件状态、实际源码依据、包描述与验证说明；其余 23 个源码/夹具占位文件保留为空。
- 补充 bun.lock 的 Core workspace 与包名解析记录，保留原有内容；未修改根 package.json、protocol、core-api 或实施方案。
- 兼容性：新增 Core 内部纯函数导出，包版本保持 0.1.0；公共 DTO、状态集合、事件格式和既有契约不变。
- 验证：离线 frozen-lockfile 安装、TypeScript、17 项测试/115 次断言、全模块 Biome（27 个文件）、包名窄入口及两个运行时导出均通过；15 处文档链接、105 个非目标文件哈希、23 个空白占位文件与差异空白核对通过。锁文件仅新增两处 Core 配置共 9 行；未验证 Controller、事务、取消传播或真实退出监督，尚无运行闭环。

### 2026-11-07：实现 Turn 生命周期纯投影

- 填写 events/projectors/turn-projector.ts，新增范围/事件类型别名及 projectTurnEvent；复用 protocol 校验和 state/turn-state，不重复定义公共 DTO 或迁移矩阵。
- 核对四类事实、范围标签、固定身份字段、首次开始标记、开始时间保持、快照边界与合法迁移；返回独立快照，拒绝不一致权威事实。全 Thread 连续性、事件去重、Profile 读取归属和授权仍由外层 owner 落实。
- 新增 tests/events/projectors/turn-projector.test.ts，补充简单中文注释、第二个窄导出、README 当前状态和实际源码参考；其他 19 个源码与 3 个夹具占位文件保持空白。
- 兼容性：新增 Core 内部子入口与纯投影函数，版本保持 0.1.0；protocol/core-api、既有状态规则、根 workspace 配置、bun.lock 和实施方案未修改。未引入 Zod 直接依赖、数据库、Cordis 或其他实现服务。
- 源码与测试已完成，最终验证结果补记于 2026-11-12；完整日志接续、同事务提交、互斥、授权或运行退出仍待集成验证。

### 2026-11-12：完成 Turn 投影器收尾验证

- 复核中断后的实际源码、测试、适用说明与 Git 状态；保留已完成的私有历史约束检查拆分，复杂度警告已消除。
- Core TypeScript、63 项测试/228 次断言与全模块 Biome（28 个文件、无警告）通过；两个包名窄入口的运行时导出、23 处本地链接及差异空白检查通过。
- 复核其余 19 个源码与 3 个夹具为空白，110 个非目标既有文件哈希保持不变；本次只更新 README，未改动已实现代码、契约、配置或锁文件。
- 兼容性：没有新增或改变接口。上述证据只覆盖纯规则与单 Turn 投影，完整 Thread 事件连续性、持久事务及运行退出仍待对应模块验证。下一个业务文件为 events/projectors/thread-projector.ts。

### 2026-11-12：实现 Thread 生命周期纯投影

- 填写 events/projectors/thread-projector.ts，新增嵌套只读事件视图及 projectThreadEvent；复用 protocol Schema、现有 Turn 投影器和槽位分类，不复制公共 DTO 或迁移矩阵。
- 支持创建及同事务零水位暂存，核对范围、连续序号、Driver 绑定与同边界 Turn 前态；只有合法结算才清空逻辑槽位。其他领域事实只推进活动时间与水位，父子执行的槽位分别处理。
- 明确 updatedAt 使用已有值与事实时间的最大值作为展示规则；增加针对性测试、第三个窄入口、中文注释和正文说明。其余 18 个源码与 3 个夹具保持空白。
- 兼容性：新增 Core 内部子入口，版本保持 0.1.0；protocol/core-api、既有实现、根 package.json、bun.lock 和实施方案未修改，保留前轮 README 尚未提交的收尾记录。纯投影不替代实际授权、数据库互斥、事务或退出监督。
- 验证：Core TypeScript、119 项测试/386 次断言（新增 56 项 Thread 测试）、全模块 Biome（29 个文件、无警告）及三个包名窄入口通过；28 处本地链接、差异空白、其余空白占位与 108 个非目标既有文件哈希核对通过。证据仅覆盖纯规则与 Thread/Turn 投影，真实事务、并发与运行退出仍待集成验证。

### 2026-11-12：实现 Item 生命周期纯投影

- 修改前重新检查 Git 状态与适用说明，未发现 AGENTS.md；保留前轮 Thread 投影器、测试、窄导出及 README 的未提交成果。
- 填写 events/projectors/item-projector.ts，复用四类 Item 事实及 ThreadItem Schema，支持七类载荷、可空历史 Turn、严格身份/来源核对、完整内容收敛与 UTF-16 文本增量精确接续。
- 固定原用户输入、工具调用/委派、审批请求/首次决定及其他领域引用来源；工具 indeterminate 仍可在核对后更新结果。完整事实保留其时间，增量使用已知最大展示时间，均不以时间排序或自动补齐缺失事实。
- 按载荷拆分内部校验函数，增加简短中文注释、66 项针对性测试、第四个窄入口及完整正文；其余 17 个源码与 3 个夹具保持空白。
- 兼容性：新增 Core 内部子入口，版本仍为 0.1.0；protocol/core-api、前三个实现及其测试、根 package.json、bun.lock 和实施方案未修改。没有引入领域服务、模型/工具执行或新的依赖。
- 验证：TypeScript、185 项测试/511 次断言、全模块 Biome（30 个文件、无警告）、四个包名窄入口、34 处本地链接、空白占位、差异空白及 109 个非目标既有文件哈希通过。纯投影验证不证明事务、并发、授权、审批消费或运行退出已经实现；下一个业务文件为 events/project-event.ts。

### 2026-11-12：实现统一公共事件投影入口

- 修改前重新检查 Git 状态与适用说明，未发现 AGENTS.md；保留既有 Thread/Item 投影、测试、包配置及 README 的未提交成果。
- 填写 events/project-event.ts，直接消费 ThreadProjectionCheckpoint，以独立版本 1 管理公共投影；严格校验完整前态、全流连续序号、唯一活跃 Turn、记录范围/创建身份及 Item/领域引用，复用三个投影器。
- 为穿插事件后的 Turn 自动构造同边界快照；Item.lastSeq 保留自身事实边界。审批/委派事实不生成卡片或执行动作，需由领域 owner 另行同事务提交对应 Item/私有事实；首次卡片/执行创建先于其领域引用。
- 新增 51 项组合测试、第五个窄入口、中文注释和完整正文。新增 core-api workspace 类型依赖，bun.lock 仅增加该依赖一行；未修改 protocol/core-api 契约、前三个投影器及状态规则、根 package.json 或实施方案，其余 16 个源码与 3 个夹具保持空白。
- 兼容性：新增 Core 内部纯入口，包版本保持 0.1.0；投影算法版本独立于 wire 版本。当前完整复制检查点，不实现数据库事务、事件 ID 唯一性、完整日志来源证明、领域私有账本或真实执行恢复。
- 验证：Core TypeScript、236 项测试/625 次断言、全模块 Biome（31 个文件、无警告）、离线 frozen-lockfile 安装、五个包名窄入口、38 处本地链接、空白占位、差异空白与 109 个非目标既有文件哈希均通过。下一阶段为最小 SQLite Storage，具体首个文件待结合实际源码确定。

### 2026-11-12：修复跨 Item 的领域身份冲突

- 根据 events 审查的实际复现修复：更换 itemId 不再允许复用工具 invocationId 或审批 approvalId，包括重复相同内容；检查点加载和本次 Item 投影返回前使用同一纯校验，已完成/旧 Turn 的卡片也参与核对。
- 两个身份空间独立：工具卡和审批卡可引用同一调用，多张不同审批可关联同一 invocationId，不将正常引用误判为重复工具调用。仅从当前完整公共记录计算临时集合，不引入权威账本、依赖或执行行为。
- 新增 15 项回归，覆盖创建、坏检查点恢复、改工具/参数/调用/策略、相同内容重复、跨 Turn 复用、正常更新和失败不推进水位；为新增规则及测试添加中文注释，同步正文。
- 兼容性：公共 DTO、导出与合法事实的投影结果不变，Core 投影算法版本仍为 1；旧错误检查点会被明确拒绝，不自动删卡或更换身份修复。protocol/core-api、其他源码/测试、包配置、锁文件与用户已有改动均保留。
- 验证：Core TypeScript、251 项测试/670 次断言、全模块 Biome（31 个文件、无警告）、38 处本地链接、差异空白和 111 个非目标既有文件哈希通过；本次只修改 project-event.ts、对应测试及 README，未提交 Git。真实授权、数据库唯一约束、私有领域账本及事务仍待后续实现。

### 2026-11-14：完成首期基础依赖声明与收尾验证

- 重新检查 Git 状态及适用说明，未发现 AGENTS.md；保留前期未提交成果，继续按用户要求逐文件完善 Core，暂不建立 Storage。
- 补充 core-dependencies.ts 的 CoreClock、CoreIdFactory、CoreDriver 和 CoreDependencies 四个纯类型。六项基础依赖显式注入，复用已有身份、Driver、持久化和观察端口；事件身份仍由持久化 append 分配。
- 按 Driver kind 保留请求/配置配对，借用面不提供实例 dispose；boot/注册 owner 负责实例生命周期，Host 保留观察控制器。访问/接纳解析及 Registry 尚未声明，后续按实际消费接入，不添加空接口、默认放行回调或未消费的模型/工具服务。
- 新增 tests/core-dependencies.types.ts、六号窄子入口、简短中文注释和完整正文。类型声明不等于就绪、认证、唯一性、取消、资源释放或 createHarnessCore 已实现；其余 15 个源码和 3 个夹具保持空白。
- 兼容性：新增 Core 内部类型入口，包版本保持 0.1.0；没有新增依赖或改动 protocol/core-api、既有状态/投影及其测试、根 workspace 配置、锁文件或实施方案。
- 验证：Core TypeScript、13 项类型关系断言、16 处静态拒绝、251 项既有运行时测试/670 次断言、全模块 Biome（32 个文件、无警告）通过；类型子入口运行时导出为空、浏览器构建 0 字节，45 处本地链接、空白占位及差异空白核对通过。未执行类型消费者，未提交 Git；下一文件为 access/caller-access.ts。

### 2026-11-14：实现 Caller 方法访问入口

- 修改前检查 Git 状态及适用说明，未发现 AGENTS.md，保留既有未提交成果。实际阅读 Codex ConnectionAuth/ConnectionRpcGate/ConnectionSessionState/Exec SessionRegistry，以及 DeepSeek AgentRegistry、session-query workspace-access、jobs-local assertAccess 和 API request trust；正文记录采纳职责与本项目差异，不复制上游组织或身份模型。
- 填写 access/caller-access.ts，声明八个边界类型并实现 createCallerAccess：严格捕获 Caller/方法参数、拒绝旧 Host、强制可信授权委托、只向授权器传递最小目标，再从已捕获身份和固定方法表生成本次 PersistenceScope。internal 不豁免，不提供默认授权器或授权缓存。
- 校验授权器返回值，拒绝替换身份/目标/访问种类；捕获并冻结输入副本与返回结果，准备取消时不开始授权或不移交结果。授权器须核对当前有效性并配合 signal 收尾，后续实际存储/资源点仍须最终复核，不声称真实认证、归属后端、撤权监听或完整运行监督已实现。
- CoreDependencies 新增必需 callerAccess，后续构造须核对 Host 绑定；新增第七个窄入口、中文注释、49 项运行时测试，并扩展类型消费者。其余 14 个源码与 3 个夹具保持空白，未创建 Storage。
- 兼容性：Core 内部依赖对象须显式提供 CallerAccessResolver，不再满足先前六字段形状；包版本仍为 0.1.0，protocol/core-api、其他业务实现/测试、根 package.json、锁文件及实施方案未修改，无新增依赖或公共 wire 契约。
- 验证：TypeScript、300 项测试/849 次断言、14 项依赖类型断言及 17 处静态拒绝、全模块 Biome（33 个文件、无警告）、Caller/基础依赖窄入口、57 处本地链接、空白占位、差异空白及 110 个非目标既有文件哈希通过。未执行类型消费者，未提交 Git；下一文件为 access/admission-resolver.ts。

### 2026-11-14：实现接纳前元数据解析

- 修改前检查 Git 状态及适用说明，未发现 AGENTS.md，保留既有未提交成果。实际阅读 Codex SessionConfiguration、TurnContext 配置构造及子 Agent 配置继承，以及 DeepSeek 请求快照、createScope 和工具准备/派发收尾；正文记录采纳职责与差异，没有复制上游目录或引入 Cordis。
- 填写 access/admission-resolver.ts，声明七个边界类型并实现 createAdmissionResolver。强制 turn/start 访问授权，固定非秘密配置引用、最大执行授权、预算/资源关联和原始请求；八项有效预算及期限求交，拒绝安全整数溢出、过期和错误配置绑定，tool-task 不从公共文本入口合成任务。
- 委派从真实父上下文和工具 Item 核对 Thread/Turn/AgentInstance、delegation 与 child 定位，再推导完整 lineage；同 Profile、共享账户、父只读与期限保持约束。公开摘要不充当私有委派/预算权威记录，父存活、范围交集、剩余额度及资源最终授权仍由 owner/实际消费点验证。
- 请求、委托输入和返回快照独立冻结；原生执行 signal 不进入 JSON、不被冻结，准备取消时等待查询收尾并 reject，不移交成功。存储写范围与执行/资源权限独立，不在这里创建资源 owner、取得租约、提交记录、消费预算或启动 Driver，也不实现请求断连取消 Turn。
- CoreDependencies 新增必需 admissionResolver，扩展仅编译消费者并增加第八个窄入口、中文注释和对应运行时测试；其余 13 个源码及 3 个夹具保持空白，未创建 Storage。后续 Controller 须先处理幂等，再将准备快照用于新接纳事务，不能把解析成功当作 acceptedSeq 或执行许可。
- 兼容性：Core 内部依赖对象须显式提供 AdmissionResolver，先前七字段形状不再完整；版本保持 0.1.0。未增加依赖、修改 protocol/core-api 或改变公共 RPC/事件，既有用户修改保留，未提交 Git。
- 验证：TypeScript、387 项测试/1016 次断言（新增 87 项/167 次）、15 项依赖类型断言、18 处静态拒绝及全模块 Biome（34 个文件、无警告）通过；八个窄入口、纯类型入口空导出/0 字节构建、69 处本地链接、空白占位、差异空白及 111 个非目标既有文件哈希核对通过。证据仅覆盖元数据协调和替身，不证明真实事务、后端授权、资源回收或运行闭环；下一文件为 drivers/driver-registry.ts。

### 2026-11-14：实现静态 Driver 注册器

- 修改前检查 Git 状态与适用说明，未发现 AGENTS.md；保留用户已有修改和前期成果。实际阅读 Codex ToolRegistry 的可信注册冲突与 SessionTask/start_task，以及 DeepSeek LlmRuntime 的候选校验/发布/固定注册调用、AgentHandle/setFactory/enter，正文记录采纳职责和差异。
- 填写 drivers/driver-registry.ts，声明 DriverRegistry 并实现 createDriverRegistry：三类 kind 直接复用 protocol，完整校验后发布本地注册器，重复一律拒绝；输入列表、描述及所需服务成员分别校验，不执行 getter，也不遍历实例资源图或读取 dispose。
- 捕获并冻结能力、描述和四成员借用面，方法固定到原实例，保留 this、原请求/精确目标、DriverRun/Promise 与异常身份。静态查找按固定 kind/capabilities 精确匹配；未注册返回 CAPABILITY_UNSUPPORTED，任一能力差异返回 STALE_RESOURCE，不回退、不改写本轮能力或模型选择。
- 注册器不持有实例/单轮关闭权，也不启动执行、消费事件、等待退出、自动重试或接管事务/授权；构造失败不 dispose 输入，由 boot 回收其实际取得的实例。正常关闭仍需 Core/Host owner 先停止接纳与派发并监督各轮，再关闭实例，相关运行时尚未实现。
- 新增 tests/drivers 下运行时测试与仅编译消费者，增加第九个窄入口、简短中文注释及准确 README。CoreDependencies 仅更新说明注释，保持现有八项依赖；其余 12 个源码和 3 个夹具为空白，未创建 Storage、具体 Driver 或新领域服务。
- 兼容性：新增 Core 内部注册/选择入口，版本保持 0.1.0；无新增依赖或 protocol/core-api/公共 wire 变更。固定列表要求数据数组，所需服务成员要求数据属性/类原型方法；静态声明与实际输入不符时明确拒绝，先前类型本身不能证明这些行为已实现。未提交 Git。
- 验证：TypeScript、436 项运行时测试/1169 次断言（新增 49 项/153 次）、注册器 8 项类型断言/12 处静态拒绝、既有基础依赖 15 项/18 处及全模块 Biome（36 个文件、无警告）通过；九个窄入口、纯类型入口空导出/0 字节构建、79 处本地链接、空白占位、差异空白及 113 个非目标既有文件哈希核对通过。未执行 `.types.ts`，上述替身证据不证明真实 Driver、接纳事务、当前权限或退出监督已实现；下一文件为 runtime/thread-service.ts。

### 2026-11-14：实现 Thread 创建与受控查询服务

- 修改前检查 Git 状态与适用说明，未发现 AGENTS.md；保留用户已有修改与前期成果。实际阅读 Codex ThreadManager 身份分配/公开与内部创建、thread_start_inner、列表和只读视图，以及 DeepSeek SessionStore 准备/发布、PersistenceCoordinator 创建/inspect 和 session-query 授权/结果复核，正文记录职责采纳与差异。
- 填写 runtime/thread-service.ts，五个服务级类型直接复用门面/DTO/窄端口，并实现 createThreadService 的 createThread、readThread、listThreads。可信绑定解析是当前真实消费需求，服务级显式注入，不提供默认 Agent/Driver 或默认授权；CoreDependencies 基础八字段保持不变，完整构造/boot 接线仍待实现。
- root 创建先核对方法授权、可信绑定与静态 Driver 能力，再分配 ID/时间；同一次写回调暂存 Thread，追加 seq=1 创建事实，复用 projectEvent 形成公共快照/检查点并保存。核对事件分配位置及返回事实，拒绝回调/工厂重跑；明确 committed 后才返回稳定快照，不提前广播、启动 Driver 或创建执行资源。
- confirmed failed 继续抛出供上层隔离的 cause；提交未知或写端口意外 reject 返回携带原 threadId 的 RESULT_INDETERMINATE、retryable=false，不假定回滚或重做。长期未决登记、提交核对和恢复 owner 仍须后续接入；本文件不新建权威账本或用查询 null 证明旧提交最终失败。
- 读取/列表各使用单个只读范围与快照，严格复核 Profile、目标、水位、归档/内部过滤、唯一身份及请求 limit；不裁剪越界数据、不补页、不解码不透明 cursor。查询取消等待本次调用收尾后 reject，Caller/参数/选项在 await 前捕获，原对象/signal 不冻结；创建没有查询/连接取消选项，读取不修复或恢复执行。
- 新增测试与仅编译消费者、十号窄入口、简短中文注释及本文；没有伪造 resumeThread，占位资源恢复、TurnController、完整 Facade 和 Storage 尚待实现。其余 11 个源码及 3 个夹具保持空白，未创建 Storage、模型/工具服务或 Cordis 结构。
- 兼容性：新增 Core 内部服务与服务级必需绑定委托，版本保持 0.1.0；无新增依赖或 protocol/core-api/公共 wire 变更，已有基础依赖及实现保持原内容。未提交 Git。
- 验证：TypeScript、503 项运行时测试/1384 次断言（新增 67 项/215 次）、本服务 7 项类型断言/10 处静态拒绝及既有消费者、全模块 Biome（38 个文件、无警告）、十个窄入口、纯类型入口空导出/0 字节构建、91 处本地链接、空白占位、差异空白及 116 个非目标既有文件哈希核对通过。未执行 `.types.ts`；事务替身不证明真实 SQLite 原子性/隔离、Host fencing、授权后端或运行闭环。下一拟补文件为 runtime/turn-admission.ts。

### 2026-11-14：实现 root Turn 的持久接纳协调

- 修改前检查 Git 状态与适用说明，未发现 AGENTS.md，保留既有未提交成果。阅读 Codex start_task、异步准备后预留核对及 StartIfIdle 路径，以及 DeepSeek Turn 边界/日志不变量、准备项精确消费和持久批次确认后推进；正文记录实际源码、采纳职责和差异。
- 填写 runtime/turn-admission.ts，声明四个服务边界类型并实现 createTurnAdmission。先授权查询原幂等键，再准备新配置/上下文，写事务重新核对原记录、活跃槽位和准备快照；完整输入/预算冲突拒绝，原 created 凭据不随终态更新，不重新准备或复活历史执行。
- 首期仅 root 公共文本 Turn，支持 native-loop/ACP；委派与确定性工具任务等待同事务私有记录，不借公共接纳记录拼装。使用当前已有窄端口和服务级依赖，CoreDependencies 八字段、protocol/core-api 均不变。
- 同一事务按固定上界从检查点/创建事实回放完整后缀，再追加 turn/created 与用户输入 Item，保存 Turn、Item、完整接纳记录、Thread 槽位/水位和检查点。复用 projectEvent 校验关联，事件 acceptedSeq 与最终水位分开，核对两个 CAS 输入、位置与回传事实，禁止回调/工厂重跑，不提前广播或执行 Driver。
- 四分支独立返回：accepted 仅在明确提交后携带当前上下文；replayed 只给原凭据；rejected 是业务拒绝；unconfirmed 保留当前主体、完整原请求及拟分配执行定位，retryable=false，不携带执行权。confirmed failed 抛出供未来入口隔离的 cause；未知或意外 reject 不自动重做。长期未决登记与提交核对仍待后续 owner 实现。
- 准备/回放页边界/写入前后检查执行取消及固定期限；提交后取消仍保留已接纳事实，Controller 须负责阻止派发、退出和结算。持久记录不保存 signal/resources，必要结算不能复用已取消信号；本文件不取得资源或持有实例 dispose。
- 新增 82 项运行时测试和仅编译消费者，增加第十一个窄入口、中文注释及准确 README。其余 10 个源码与 3 个夹具保持空白，未创建 Storage 或其他领域模块，未修改既有实现/测试、根配置、锁文件和实施方案；未提交 Git。兼容性仅新增 Core 内部入口，版本仍为 0.1.0，无新依赖、RPC 或事件变更。
- 验证：TypeScript、585 项测试/1622 次断言（新增 82 项/238 次）、本服务 10 项类型断言/14 处静态拒绝及既有消费者、全模块 Biome（40 个文件、无警告）、十一个入口、纯类型入口空导出/0 字节构建、104 处本地链接、空白占位、差异空白与 118 个非目标既有文件哈希核对通过。未执行 `.types.ts`；事务替身不证明真实数据库隔离/原子性、Host fencing 或运行闭环。下一拟补文件为 persistence/commit-reconciliation.ts。

### 2026-11-14：实现 root 接纳提交的只读核对

- 修改前检查 Git 状态与适用说明，未发现 AGENTS.md，保留用户已有修改。实际阅读 Codex SQLite writer/提交确认、RolloutRecorder Flush ack 和持久/live 查询，以及 DeepSeek inspect、持久 revision、commitPrepared 和 inspect/reserve ownership 边界；正文记录采纳职责和不复制内容。
- 填写 persistence/commit-reconciliation.ts，声明四个服务边界类型并实现 createCommitReconciliation，仅借用当前 Host 与 HarnessPersistence.read。显式消费已有 TurnAdmissionPending，当前存储 scope 由可信 owner 另行解析；跨 Host/另一获准收尾主体可核对历史，但不能借用旧权限或恢复旧 owner。
- 同一读取快照核对原幂等键、完整请求、历史身份/配置归属、当前 Thread/Turn 相同水位与槽位，再读取精确接纳位置的 turn/created 并复用 projector 校验固定字段。原 receipt 保持 created，当前快照照实保留九态；不依赖最新配置、Driver 可用性、头部检查点或输入 Item 紧邻布局。
- confirmed 区分 matched/other 原尝试归属，conflict 保留实际证据并给出 REQUEST_ID_CONFLICT，pending/not-observed 始终保留原定位。没有已回滚、自动重试或恢复执行分支；读取错误、关联损坏及查询取消继续抛出，owner 仍须保留未决定位。现有 read 没有原事务最终未提交的负面证明，反复 null 也不能补造该证明。
- 查询 signal 独立于旧 Turn，等待当前读取收尾再 reject，不变更提交事实、Turn 或活跃槽位。只返回稳定、冻结的历史凭据/当前投影/执行身份，不返回配置、授权、预算、live signal、资源或 DriverRun；无写入、通知、轮询、缓存、额外权威账本或实例关闭行为。
- 新增 98 项运行时测试及仅编译消费者、十二号窄入口、中文注释与准确 README。现有基础八字段及 protocol/core-api 不变，未创建 Storage，剩余 9 个源码和 3 个夹具仍为空白。长期未决登记、启动恢复及 Thread 创建/终态/工具提交的专用核对仍待真实消费点实现。兼容性仅新增 Core 内部入口，版本仍为 0.1.0，无新增依赖或公共 wire 变更，未提交 Git。
- 验证：TypeScript、683 项运行时测试/2071 次断言（新增 98 项/449 次）、本模块 10 项类型断言/14 处静态拒绝及既有消费者、全模块 Biome（42 个文件、无警告）、十二个入口、纯类型入口空导出/0 字节构建、114 处本地链接、空白占位、差异空白与 120 个非目标既有文件哈希核对通过。未执行 `.types.ts`；只读替身不证明真实数据库一致性、权限后端或恢复闭环。下一拟补文件为 runtime/driver-run-supervisor.ts。

### 2026-11-14：实现单轮 Driver 的并行读流与退出监督

- 修改前检查 Git 状态及适用说明，未发现 AGENTS.md；保留用户已有成果。实际阅读 Codex start_task/handle_task_abort/精确取消，以及 DeepSeek cancel/whenIdle/kick、quiesceFiber 与工具 body 收尾；正文记录复用依据和职责差异。
- 填写 runtime/driver-run-supervisor.ts，声明八个边界类型并实现 superviseDriverRun。直接复用 DriverRun/DriverEvent/DriverResult 类型、protocol JSON/助手 payload/状态/错误 Schema，以及平台 Promise/AsyncIterable；上游相关运行时分别依赖 Rust/Tokio 或 Cordis，未直接引入其模块或复制组织结构，无新增依赖。
- 退出观察先安装，事件流同时持续消费；按序等待 Controller 进展交付保持背压，分别返回 stream/exit 报告。fault 首次异常立即通知，健康时等两通道结束返回 null；总 finished 等两个归一化通道，不 fail-fast、不把清理 reject 或流失败伪报成功，也不代替持久结算。
- 严格捕获闭合 Driver 事件及四种明确结果，EOF/助手收敛/迭代器返回值不能替代末尾唯一 settled。首个合法结果不被重复结算覆盖，协议错误或交付失败后停止新交付、继续排空并保留首项协议诊断及各通道实际异常；提交未知与操作未知引用不混合，不重跑原执行/回调。
- 有限事件/结果副本深冻结，报告外壳冻结；原句柄、Promise、调用方及不透明 cause 保持原有 ownership。只观察真实 Promise（含跨 realm），不接纳普通 thenable 作为退出证明；不调用 dispose、提前 iterator.return、取消控制器或持久写入。Controller 须唯一持有单轮、及时停止派发并监督限时收尾，超时不释放槽位或丢弃句柄。
- 新增 64 项运行时测试和仅编译消费者、十三号窄入口、中文注释及准确 README。CoreDependencies 原八字段、protocol/core-api、既有源码/测试、根配置、锁文件与实施方案保持原有内容；剩余 8 个源码及 3 个夹具仍为空白，未创建 Storage/Model/Tool/Cordis 模块。兼容性仅新增 Core 内部监督入口，版本仍为 0.1.0，无 wire 变更，未提交 Git。
- 验证：TypeScript、747 项运行时测试/2251 次断言（新增 64 项/180 次）、本模块 10 项类型断言/14 处静态拒绝及既有消费者、全模块 Biome（44 个文件、无警告）、十三个入口、纯类型入口空导出/0 字节构建、128 处本地链接、空白占位、差异空白及 122 个非目标既有文件哈希核对通过。未执行 `.types.ts`；异步替身证明并行与异常保留，不证明真实 Driver/SDK 资源清理、Controller 取消/结算或运行闭环。下一拟补文件为 runtime/turn-controller.ts。


### 2026-11-14：实现 root Turn 运行控制与原批次核对

- 修改前重新检查 Git 状态和适用说明，未发现 AGENTS.md；保留已有成果，未提交 Git。重读 Codex start_task、精确 abort_turn_if_active、取消后等待/收尾记录，以及 DeepSeek cancel/whenIdle/kick 和 appendCore，采纳精确 owner、取消/退出分离及持久确认后推进，不复制任务替换、inbox、Rust/Tokio 或 Cordis 结构。
- 填写 runtime/turn-controller.ts，提供分离的三方法 facade 与可信 owner。新接纳确认后捕获本轮身份/信号，开始事务与最终授权分别确认，只派发一次固定 native-loop/ACP；重放、接纳未知、停止和撤权不派发。
- 直接消费既有接纳、注册、监督、只读核对、纯规则与统一投影；将接纳中真实共用的回放/追加函数提取为内部 persistence/projection-transaction.ts，补充分配元数据不可改写检查。没有第二套持久化端口或公共 DTO。
- 进展和公共差量/检查点同事务保存，精确取消合并短操作，持续排空流并监督退出及 interrupt。助手文本以 UTF-16 接续，等待/解除需可信依据；收尾要求独立写范围、计时器释放和领域核对，未确认退出/提交时保留 owner 与槽位。
- 分开保存接纳定位、原写批次与 Driver 未知 invocation 引用。原批次只核对正面证据，缺失不当回滚；新收尾不重跑旧回调或执行。wait 使用独立观察信号并同时返回准备、执行和接纳未决，停止/观察超时不丢句柄；跨进程接续与启动恢复尚未实现。
- 新增服务级可信接线和容量/期限消费，不改变 CoreDependencies 八字段；没有默认放行 Policy 或额外模型/工具服务。新增第十四个窄入口、62 项运行时测试及仅编译消费者；其余 7 个源码和 3 个夹具保持空白。版本仍为 0.1.0，无新增依赖或 protocol/core-api/公共 wire 变更。
- 验证：TypeScript、809 项运行时测试/2459 次断言（本轮新增 62 项/208 次）、6 项新增类型关系断言/12 处静态拒绝及既有消费者、全模块 Biome（47 文件、无警告）、十四个入口与纯类型入口空导出/0 字节构建、文档链接、空白占位、差异空白及 123 个非目标既有文件哈希核对通过。未运行 .types.ts；事务/Driver 替身不证明真实 SQLite、权限/领域后端、资源清理、Core 启停或启动恢复已经实现。下一拟议工作为结算规则提取与监督边界复核。

### 2026-11-15：将优先复用固化为持续协作规则

- 按用户要求新增 Harness 级 AGENTS.md，固定每次执行先检索实际源码、优先直接复用兼容实现、只补必要适配、多处实际消费再提取共享，并要求说明来源、差异及边界验证。
- 本模块维护约定链接并采用该规则。适用范围为 Harness 及其子目录；既有 .gitignore 排除 AGENTS.md，本轮保留忽略配置，同时在本 README 保存版本化规则。实施方案仍是设计资料，本轮未改动实施方案、TypeScript、契约、依赖或测试。
- 验证：文档本地链接、Git 差异空白与非目标既有文件哈希核对；本轮只有协作规则和文档变更，未重跑运行时/类型测试，前轮验证结果保留为历史证据。未提交 Git。


### 2026-11-15：提取并接入纯 Turn 结算规划

- 修改前检查 Git 状态、适用 Harness AGENTS.md、模块 README、组合审查和实际源码，保留已有成果。重读 Codex on_task_finished/handle_task_abort，以及 DeepSeek turn()/session invariant、interruptedTurnClosers 和 appendCore，正文记录职责采纳及不能直接运行的契约/依赖差异。
- 填写 runtime/turn-settlement.ts，提供 TurnSettlementInput、TurnSettlementPlan、TurnSettlementFactFactory 与 planTurnSettlement；复用既有 DTO/Schema/纯迁移规则，从 Controller 原逻辑提取候选选择、取消/助手/终态顺序及字段收紧。Controller 已实际调用工厂，旧结算算法与终态构造不再保留第二份。
- 两处真实消费 Driver 结果捕获，因此将监督器原事件/结果捕获提取为内部 runtime/driver-event.ts；监督器与规划器直接复用，不增加公开捕获 API。原监督事件/错误行为保持不变，私有 helper 不构成新通用服务或容器。
- 计划固定原范围、水位及数据副本；实际分配位置由 Storage 提供，工厂核对精确顺序、元数据与安全整数，不分配事件身份、不提交、不等待、不取消/派发或关闭实例。cause 保持不透明，未知 invocation 与提交未决继续分开；退出/领域收尾、CAS、原子保存、提交未知与槽位释放仍归 Controller/Storage。
- 新增 73 项运行时测试、8 项类型关系断言/10 处静态拒绝和第十五个窄入口，更新对应正文、目录和当前验证。其余 6 个源码与 3 个夹具为空白；原八项 CoreDependencies、protocol/core-api、依赖和公共 wire 不变，版本保持 0.1.0，未提交 Git。
- 验证：TypeScript、882 项运行时测试/2591 次断言（新增 73 项/132 次）、全模块 Biome（50 文件、无警告）、十五个窄入口、纯类型入口空导出/0 字节构建、文档链接、差异空白、空白占位与 126 个非目标既有文件哈希核对通过。未运行 .types.ts；没有把投影/事务替身当作真实 SQLite、授权后端、领域账本、资源退出或启动恢复的实现证明。


### 2026-11-15：实现 Core 执行面关闭协调

- 修改前检查 Git 状态、Harness AGENTS.md、README、组合审查及实际源码；重读 Codex 有界 Thread 关闭/AgentTreeShutdown 和 DeepSeek Scope/AgentRegistry 收尾，正文记录复用职责与不兼容点，未迁入 Rust、Cordis 或通用资源容器。
- 填写 core-owner.ts，声明七个服务级类型并实现 createCoreOwner，直接借用已有 Controller 的 stop/wait、Clock 和期限调度。构造不创建服务或声称就绪，不持有借用 Driver、Storage 或观察后端的关闭权；CoreDependencies 原八字段不变。
- 真实消费者需要在任何停止前核对实际 Host，因此为 TurnControllerOwner 增加只读 hostEpoch，由其构造值固定。Core owner 先核对再借用方法，保留 this 和原方法快照；无 protocol/core-api/公共 wire 变更，手写内部替身须补该标签。
- 同步停止一次，原等待并发共享且持续持有，各观察有独立 signal/deadline 和显式容量。超时/取消只释放本观察，晚到完成仍接收；准备、执行、接纳未决任一未排空或资源清理不明均不报告 stopped。停止/清理的异常异步返回持续观察、不重调原副作用；后续显式关闭只重读报告或重试本协调器已取得的幂等释放函数。
- 新增 58 项 owner 测试与既有 Controller 下 3 项真实接纳/取消/未决组合验证、8 项类型关系断言/12 处静态拒绝、第十六个窄入口和准确正文/目录/验证记录。其余 5 个源码及 3 个夹具仍为空白；版本保持 0.1.0，无新增依赖，未提交 Git。
- 验证：TypeScript、943 项运行时测试/2771 次断言（本轮新增 61 项/180 次）、全模块 Biome（52 文件、无警告）、十六个窄入口、纯类型入口空导出/0 字节构建、本地链接、差异空白、空白占位及 129 个非目标既有文件哈希核对通过。未执行 .types.ts；替身验证不证明真实数据库、资源后端、完整 facade 门禁、Core 启动恢复或 Host 关闭组合已经实现。

### 2026-11-16：实现 Core 静态装配与可信启动门禁

- 修改前检查 Git 状态、Harness AGENTS.md、README、组合审查和实际源码，保留既有修改；重读本地 Codex ThreadManager::new/with_thread_id_generator、SessionServices，以及 DeepSeek AgentRegistry 的 initiator 关闭/排空和 AgentLoop.prepare/setupAndPublish/raceAbortCall。正文说明职责采纳与 Rust/Cordis/提前结束等待的不兼容点；没有直接搬入上游运行模块或完整目录。
- 填写 create-harness-core.ts，声明六个构造/启动/门面/owner 类型并实现 createHarnessCore，直接组合本项目七个已有组件。同步构造不做 I/O，不取得借用服务；实际窄参数从原基础类型派生，内部以同一 CallerAccess 建立 AdmissionResolver。CoreDependencies 保持八字段和纯类型入口，仅同步实施状态注释，不强制未消费的观察、模型、上下文或工具服务，也无默认放行。
- 一次可信启动检查成功后才开放六方法；停止先封门、取消独立启动 signal，再停 Controller。共享关闭等待原启动任务、已进入的方法调用和原 Turn 退出，超时/查询取消不丢弃在途句柄。Promise/void 移交违约保留原返回并标记启动收尾未知；Thread 创建提交未知单独保留原 ID、停止新接纳且禁止报告 stopped，不混入 Turn 或工具未知，也不重做创建。
- 两处实际需要从原实例捕获数据成员，因此将原 CoreOwner helper 提取为内部 dependency-member.ts；保留 this 和拒绝 getter/额外资源遍历的行为，不增加公开 helper 入口。构造失败只关闭本次已建立的本地控制，不调用输入 Storage/Driver/观察后端 disposer。
- 新增 49 项运行时组合/故障测试（214 次断言）、10 项类型关系断言/16 处静态拒绝、第十七个窄子入口；同步职责、目录、接线、源码依据、当前验证与后续边界。其余 4 个源码及 3 个夹具仍为空白，未新增 Storage/Cordis/网络或变更 protocol/core-api，版本保持 0.1.0，未提交 Git。
- 验证：Core TypeScript、992 项运行时测试/2985 次断言、全模块 Biome（55 文件、无警告）、十七个窄入口、基础依赖空导出/浏览器 0 字节构建、类型/运行依赖无环、168 处本地链接、差异空白、空白占位和 131 个非目标既有文件哈希核对通过。未执行 .types.ts；替身验证不证明真实启动恢复、迁移/Host 写资格、数据库约束、资源/领域后端或完整 Host 关闭已经实现。

### 2026-11-16：实现给定可信 root 目标的启动恢复

- 修改前重新检查 Git 状态、全部适用 AGENTS、README、protocol/core-api 契约与组合审查、实施方案及实际代码，保留已有修改。实际阅读 Codex handle_task_abort、append_interrupted_boundary、rollout_reconstruction；DeepSeek repair.ts、repair.spec.ts、session invariant 和 PersistenceCoordinator.prepareCore/commitPrepared/isPreparedSourceCurrent。正文记录职责与测试意图采纳、Rust/Cordis/数值 Turn/合成 transcript 不兼容点，没有把上游工具补偿错误当作实际结果。
- 填写 recovery/startup-recovery.ts，声明九个服务级类型并实现 createStartupRecovery。目标直接复用 TurnAdmissionPending，接纳证据直接复用 CommitReconciliation；必需 verifyRecovery 核对当前写资格、旧 owner fencing、资源退出与同库领域未知事实，不能默认放行。仅处理另一 Host 的 root 文本旧尝试，不提供全局扫描或恢复执行入口。
- 事务前固定证据并强制验证；事务内重新核对 Thread/Turn 前态，直接消费原投影回放、结算工厂、append 和 projectEvent，使开放助手收敛及 interrupted 与全部投影/检查点同事务保存。四终态只读保留；字段顺序规范化、原身份/范围、墙钟倒退、事实容量及当前授权边界保持既有语义。
- 两处真实消费，因此将 Controller 原投影保存与原批次读取移入已有 projection-transaction.ts；原调用处继续复用，未引入第二套逻辑或新生产 helper 包。turn-settlement.ts 仅同步 report=null 的外部退出证明注释，算法不变；从装配测试提取真实共用 fake-persistence.ts 并增加恢复故障注入，原装配断言不变。
- 明确 failed 继续抛出原 cause；indeterminate、意外 reject、矛盾/畸形确认保留完整性标记和原批次，取消不抛弃原调用。活动/未决目标有界，同目标 busy 或原未决复用；显式 reconcile 只接受原完整批次和当前投影的正面证据，空观察不猜回滚，不重写或派发。共享 wait 一直保留到真正排空，启动组合在未知时持有该屏障，关闭观察取消不能提前丢弃恢复任务。
- 新增 51 项运行时恢复/故障/两项 Core 组合测试（384 次断言）、10 项编译关系断言/12 处静态拒绝和第十八个窄入口，同步正文、目录、来源和当前验证。原 3 个夹具与其余 3 个源码仍为空白；无新增依赖，无 protocol/core-api/公共 wire 变化，版本仍为 0.1.0，未提交 Git。
- 验证：Core TypeScript、1043 项运行时测试/3369 次断言、全模块 Biome（58 文件、无警告）、十八个公开入口、基础依赖空导出/浏览器 0 字节构建、源码依赖无环、182 处本地链接、差异空白、空白占位及 132 个非目标既有文件哈希核对通过。未运行 .types.ts；替身验证不证明真实 SQLite、全局恢复工作集、Host fencing、外部资源退出、私有领域恢复或跨进程未决持久交接已实现。

### 2026-11-17：实现固定边界的公共历史服务

- 修改前检查 Git 状态、适用 Harness AGENTS.md、模块 README、实施方案、protocol/core-api 实际契约与组合审查，保留已有改动。实际阅读 Codex thread_processor.rs 的只读视图与存储分页，以及 DeepSeek SessionQueryEngine.readSession、SessionSearchCursor；正文记录职责采纳和 Rust/Cordis、事件/分页格式不兼容点，没有将设计借鉴描述成直接运行上游模块。
- 填写 history/history-service.ts，公开 HistoryService、HistoryServiceDependencies 和 createHistoryService；精确复用门面签名、协议 Schema、现有 items.history 及成员捕获。窄接线只有 Host、CallerAccess、只读 persistence 和显式页大小限制，不要求 Clock/IDs、Driver、模型、工具、观察或写入权。
- 逐次授权，单次一致读内核对 Thread/投影版本并固定历史页；无 cursor 首次读取捕获当前 throughSeq，cursor 续页省略边界时保留原状。核对范围、水位、排序/唯一性、页大小、页进展及严格 JSON，坏数据不裁剪或修复。取消等待原 read 释放后 reject，不取消 Turn、不关闭借用后端、不自动重试。
- 两处真实消费后将 ThreadService 原 Caller/明确结果/范围/读取选项捕获提取为内部 access/service-boundary.ts，原 ThreadService 继续复用；共享入口限定为原 Thread 三方法及历史读取，不推广到其他写命令。没有另建游标账本、公共 DTO、私有模型历史或通用容器。
- 新增 68 项运行时测试（195 次断言）、6 项类型关系断言/11 处静态拒绝及第十九个窄入口，同步正文、目录、后续顺序和验证。工厂仍为原六方法，历史接入门禁/排空随 runtime-facade 实现；真实 Storage 的游标签名/范围/版本绑定、历史版本完整性与可信游标错误分类仍待接线。其余 2 个源码与原 3 个夹具保留空白，版本 0.1.0，无新增依赖或 protocol/core-api 变更，未提交 Git。
- 验证：Core TypeScript、1111 项运行时测试/3564 次断言、全模块 Biome（61 文件、无警告）、十九个窄入口、基础依赖空导出/浏览器 0 字节构建、源码依赖无环、文档链接、差异空白、空白占位和非目标既有文件哈希核对通过。未执行 .types.ts；历史页替身不证明真实 SQLite、完整游标安全/历史版本、模型历史或网络链路已实现。

### 2026-11-17：提取并接入七方法运行时门面

- 修改前检查 Git 状态、Harness AGENTS.md、README、门面/历史/持久契约及实际工厂和 owner 源码；阅读本地 Codex thread_processor.rs、SessionServices 和 DeepSeek AgentRegistry 的封门/排空实现，正文说明职责借鉴及不能直接迁入的依赖/归因差异。
- 填写 runtime/runtime-facade.ts，直接提取原工厂的门禁、公共容量、调用排空与未知创建保留，提供七方法 CoreRuntimeFacade、窄构造依赖及独立 owner。方法先捕获原 this，再同步进入业务服务，原服务继续负责 DTO 与授权。
- 工厂实际装配 HistoryService 和运行时门面，必填 historyLimits，启动检查成功后才开放七方法；关闭先封门，等待原查询/命令收尾。两处测试装配同步配置；缺失未知定位或停止通知抛错均保持封门，不重试副作用。
- 新增 14 项门面测试及 2 项工厂历史组合测试，共新增 16 项/56 次断言；新增 4 项类型关系断言、7 处静态拒绝，原装配消费者另增加 1 处必填历史接线拒绝。类型消费者只编译。同步第二十个窄入口、正文、目录和验证。
- 验证：Core TypeScript、1127 项运行时测试/3620 次断言及全模块 Biome（63 文件）通过，差异空白通过。protocol/core-api、基础八项依赖及锁文件保留原内容；未新增网络、数据库、模型/工具或 Cordis。剩余 control-mailbox.ts 与原三个测试夹具仍为空白；是否独立提取邮箱继续取决于真实消费，无自动提交 Git。

### 2026-11-17：提取并接入每轮有界控制邮箱

- 修改前检查 Git 状态、Harness AGENTS.md、README、实施方案及 Controller 实际源码；阅读 Codex bounded Session IO/接纳后 Session ownership 和 DeepSeek wakeDriver/whenIdle/kick。正文记录职责采纳与 Rust/Cordis、长 Loop 和等待语义不兼容点，未直接引入上游运行模块。
- 填写 runtime/control-mailbox.ts，从 Controller 原 serial Promise 尾链提取 FIFO 和失败后继续的行为，增加显式容量、封闭入口、固定已接纳批次屏障及有限调度观察。拒绝以本地错误表达，不重试或隐藏等待提交者；原结果/cause 不复制或冻结。
- Controller 每个 OwnedTurn 实际持有 mailbox，新增必填 limits.maxControlTasks，三处测试接线同步，CoreDependencies 原八项和 protocol/core-api 不变。停止期间保留收尾能力，确认终态后封闭并排空已有短操作，再删除 owner；Driver 长执行/流/interrupt 监督仍在原路径。
- 新增 15 项 mailbox 测试和 2 项真实 Controller 组合测试，共新增 17 项/53 次断言；新增 4 项类型关系断言、6 处静态拒绝，原 Controller 消费者另增加 1 处必填容量拒绝。同步第二十一个窄入口、中文注释、正文及目录；25 个源码均已填写，原三个测试夹具保留空白，未为填目录增加其他模块。
- 验证：Core TypeScript、1144 项运行时测试/3673 次断言、全模块 Biome（65 文件）、包入口与本地链接、差异空白检查通过。未执行 .types.ts，未新增外部依赖、Storage/Cordis/模型/工具、修改 protocol/core-api 或提交 Git。替身测试不证明真实 SQLite、当前授权、资源退出或整个 Host 生命周期已实现。

### 2026-11-17：修复 Core 组合审查的四处缺陷

- 修改前重新核对 Git、Harness AGENTS.md、README 与实际接纳/Controller/Core owner/恢复代码；结合本地 Codex abort 后 join 和 DeepSeek 活动任务等待，按完整任务监督处理收尾竞争，保留用户已有改动。
- 同轮结算共享完整 Promise，owner.wait 包含独立收尾；并发 retrySettlement 不再启动多个 verifier 或使尚有核对工作时提前 stopped。失败保留原 owner，后续仅显式新核对。
- 将恢复模块的确认捕获移入既有内部事务模块，接纳、Controller 和恢复共同消费。畸形确认、访问器、未知状态/字段和回调决定矛盾均保留原请求/批次为未决，不重跑副作用；明确 failed 继续抛原 cause。原恢复算法不变。
- 新增兼容的内部可选 replay-only 模式，满 owner 容量时有界授权并查既有幂等记录；相同请求返回原凭据，变参返回冲突，新键拒绝且不分配 ID/准备配置/写入。stop 和原关闭屏障同时监督正常准备及重放查询。
- 将原 Core owner 同步完成检查提取为内部 synchronous-completion，Controller 与 Core owner 两处实际复用；异步或非 void 计时器释放保留未确认事实并观察原 Promise，晚到完成不伪造同步清理，也不重复调用原释放。同步抛错的释放沿用显式重试。
- 新增 18 项持久运行时回归及 1 处模式静态拒绝，修改原矛盾确认断言为 unconfirmed；同步正文、目录和验证。Core TypeScript、1162 项测试/3771 次断言、Biome（66 文件，无警告）、二十一个窄入口和本地链接/差异空白检查通过。类型消费者仅编译。
- 26 个源码文件均非空，25 个运行时实现/内部模块与 1 个纯类型入口；原三个夹具不变。无新外部依赖，无 protocol/core-api、公共协议、锁文件或其他模块改动，未提交 Git。替身检查不证明真实 SQLite、资源实际退出或跨进程未决恢复已实现。

### 2026-11-20 静态 ToolRegistry

- 填写 `tools/tool-registry.ts`，复用 core-api 注册、intent 与输出类型、protocol JSON 校验及 Core 依赖成员捕获。保留 DeepSeek `NamedEntries.insert` 的重复拒绝和单条幂等撤销逻辑，适配精确 scope、注册 UUID 和借用执行面的同步失效。Codex 的注册和派发实现用于设计对照。
- 新增 8 项 Fake Tool 运行时测试。Core 1170 项、Storage 113 项运行时测试、Core 与 core-api TypeScript、Core Biome 检查通过。工具注册器作为 Core 内部模块，后续由统一 Executor 消费。

### 2026-11-20 工具 Schema 校验

- 填写 `tools/tool-schema.ts`，提取 DeepSeek 的 Schema 子集检查和迭代值匹配，使用本仓库的协议 JSON 校验及 core-api 类型。准备后的输入或输出 Schema 可重用，校验成功交付冻结的完整值。Codex 的工具描述规范化及参数反序列化用于设计对照。
- 新增 24 项运行时测试，Core 1194 项、Storage 113 项测试及 Core 与 core-api TypeScript、Core Biome 检查通过。执行链路后续消费此内部校验模块。

### 2026-11-20 工具调用 intent

- 填写 `tools/tool-intent.ts`，接入真实静态注册表及 Schema 校验。从接纳解析器提取内部执行数据捕获并由两处共用。适配 DeepSeek 的规范 JSON 序列化并加入 UTF-8 字节计量、版本化 SHA-256 摘要和每次准备独立的 UUID revision。具体来源、适配和未接入的执行边界见正文。
- 新增 18 项运行时测试，覆盖三种来源、不可变快照、摘要、容量、动作重分类、撤销、期限及取消。Core 1212 项、Storage 113 项测试及 Core 与 core-api TypeScript、Core Biome 检查通过。

### 2026-11-20 工具结果与提交确认

- 填写 `tools/tool-result.ts`，校验完整输出、模型反馈、artifact 与 effects，保留操作观察和有界证据。复用工具 Schema、协议引用、Core 回执捕获和从 intent 抽出的共用紧凑 JSON 遍历。术语、复用来源及上游差异见正文。
- 新增 27 项运行时测试，覆盖 UTF-8 和计数边界、不可变快照、原审批关联、真实操作未知及提交未确认。Core 1239 项、Storage 113 项测试及 Core 与 core-api TypeScript、Core Biome 检查通过。

### 2026-11-20 工具最终派发

- 填写 `tools/tool-dispatch.ts`，核对原授权和排他占用回执、复核 Policy、同步重查固定注册和有效时间后执行一次。复用 Core 的上下文、回执和结果捕获，适配 DeepSeek 信号转接与移除，Codex 的调用预留和实际 handler 用于设计对照。派发后保留明确证据和发送未知。
- 新增 32 项运行时测试。Core 1271 项、Storage 113 项测试及 Core 与 core-api TypeScript、Core Biome 检查通过。权威占用和资源点授权由替身验证调用边界，真实工具账本、接线和收尾监督仍待统一 Executor。

### 2026-11-20 统一 ToolExecutor

- 填写 `tools/tool-executor.ts`。用现有 Registry、intent、派发、结果确认和信号模块串起参数变换、Policy、待决审批、授权与一次消费、排他占用和结算。适配 DeepSeek 的事件等待与观察通知隔离，Codex 用于核对派发、占用和取消职责。
- 新增 26 项 Fake Tool 组合测试。Core 1297 项、Storage 113 项、Core 与 core-api TypeScript 以及 Core Biome 检查通过。SQLite 工具账本及真实 Policy/Approval 接线待 PR-04 后续接入。

### 2026-11-20 修复工具取消、效果证据和派发超时

- 复用 SQLite 租约的原生依赖信号，保留 DeepSeek `fuseToolSignals` 的转接与释放。核对 DeepSeek 等待原工具体退出及 Codex 派发、handler 与完成通知的职责，派发账本采用本项目同一调用的事务回执。 [SQLite 租约](../storage/src/sqlite/connection-lease.ts) · [DeepSeek 工具执行](../../../../../../deepseek-harness/packages/core/tools/src/index.ts) · [Codex 派发](../../../../../../codex/codex-rs/core/src/tools/registry.rs)
- 私有账本增加 `recordDispatch`，部分观察的写入确认绑定原账本快照。超时可先交付未知结果，原适配器退出前继续持有调用。晚到结果在原版本上核对，未确认的证据由退出句柄交付。
- 新增 11 项 Fake Tool 回归。Core 共 1308 项、Storage 113 项、Core 与 core-api TypeScript 和 Biome 检查通过。真实工具账本接线仍在 PR-04 的后续范围内。

### 2026-11-21 修复账本核对、审批前校验、期限和参数计量

- `read` 和派发入口共用阶段快照校验，历史输出使用固定描述。确认重复接纳时交付独立错误，原派发由原身份只读核对。查阅 Codex 的调用预留冲突、持久历史读取及固定输出 Schema，沿用 Core 的身份捕获、Schema 校验和权限委托。 [调用预留](../../../../../../codex/codex-rs/core/src/agent/host/invocation.rs) · [历史读取](../../../../../../codex/codex-rs/rollout/src/recorder.rs) · [固定输出 Schema](../../../../../../codex/codex-rs/tools/src/output_schema.rs)
- 在策略和审批之前检查固定输出 Schema。工具调用与审批计时器借用 TurnController 的绝对期限复核和旧句柄释放顺序。查阅 DeepSeek 的参数快照、限额遍历及计时器重排，沿用迭代遍历和同一定时 owner，把 UTF-8 上限移入工具 JSON 捕获并按原共享节点记账。 [DeepSeek JSON 快照](../../../../../../deepseek-harness/packages/core/session/src/json.ts) · [DeepSeek 字节计量](../../../../../../deepseek-harness/packages/code-runtime/code-runtime-worker-thread/src/output-json.ts) · [DeepSeek 定时](../../../../../../deepseek-harness/packages/util/timeout/src/index.ts) · [TurnController](src/runtime/turn-controller.ts)
- 新增 7 项回归并更新重复请求的断言。Core 共 1315 项、Storage 113 项，Core 与 core-api TypeScript 和 Biome 检查通过。

### 2026-11-21 SQLite 工具账本首批接纳和点查

- Core 测试替身适配统一事务的工具仓储视图。Storage 通过真实 SQLite 验证首次接纳和授权点查，Executor 接线随账本后续状态迁移推进。 [Storage 仓储](../storage/README.md#私有工具调用仓储)

### 2026-11-21 Core 工具执行账本与审批事务

- 新增 `createToolExecutionLedger()`，复用事件追加、公共投影和固定快照校验。真实 SQLite 集成覆盖原决定、一次消费、授权回滚、占用边界和结算证据。两处独立进程退出用例核对原调用占用后，由现有启动恢复中断原 Turn。 [组合测试](../storage/tests/integration/tool-ledger-sqlite.test.ts)

### 2026-11-21 实现两阶段工具策略服务

- `evaluate()` 对最终 intent 求权限交集并判定是否要求审批。`revalidateDispatch()` 复用原准备绑定校验，读取权威授权、占用与审批消费后再查询当前策略。新增 17 项策略单测。SQLite 组合使用实际 PolicyService 和受控权威规则，新增 Hook 变换、撤权和策略换版的零调用检查。

### 2026-11-21 开放 Boot 的策略装配入口

- 导出 `policy/policy-service` 窄入口。Boot 权威读面适配复用现有策略绑定、intent、限额和审批规则捕获。 [Boot 复用与验证](../boot/README.md)
- 导出 Registry、统一 Executor 与工具账本的窄子路径。Boot 使用 Core 的启动门禁和排空结果管理共享 SQLite。 [Boot 启停](../boot/README.md#core-启停装配)

### 2026-11-22 运行时作用域登记与撤销

- 新增 ScopeRegistry 及包子入口。覆盖重复与抢占、完整执行身份、冻结快照、跨 Profile 隔离和旧句柄重放。生产 Turn 生命周期与 Host 权威查询的接线留待下一批。 [作用域注册表](src/scopes/scope-registry.ts)

### 2026-11-22 TurnController 接入作用域生命周期

- 直接复用 ScopeRegistry 的精确注册句柄、Driver 退出监督和现有结算核对。Codex 的 InvocationGuard 在执行结束时撤回运行资格，DeepSeek 的 createScope 把销毁与 Fiber 退出关联。此处使用显式句柄同步撤销，Driver 退出与 SQLite 提交继续分别核对。 [Codex InvocationGuard](../../../../../../codex/codex-rs/core/src/agent/host/invocation.rs#L169) · [DeepSeek createScope](../../../../../../deepseek-harness/packages/core/scope/src/index.ts#L135)
- 新增或加强 Native/ACP 正常退出、登记冲突、登记期间到期、取消、启动抛错与释放未确认的回归。Boot 的真实 SQLite 测试验证 Host 在两阶段策略读取中可见同一绑定，停机等待在途工具时该绑定已撤销。 [Controller 测试](tests/runtime/turn-controller.test.ts) · [Boot 测试](../boot/tests/core-bootstrap.test.ts)

### 2026-11-22 接入 Host 审批等待

- Executor 从已捕获的最终意图提供内部审批查询主体，并向 Boot 开放既有决定校验。Boot 的真实 SQLite 测试覆盖批准、拒绝、取消、超时和批准后撤权。 [等待与通知](../boot/README.md#审批通知与等待)

### 2026-11-22 Boot 接入启动恢复

- Boot 借用同一 SQLite 端口调用既有单目标恢复，处理受阻和原批次未确认。未确认时启动任务持有 Core 恢复屏障，等待可信 Host 用独立信号核对。 [Boot 启动恢复](../boot/README.md#启动恢复)

### 2026-11-22 实现单次模型调用监督

- 复用 `ModelService.prepare()`、`PreparedModelCall`、JSON 捕获及与 Driver 共享的退出观察。冻结请求并在记录确认后单次派发。按块校验模型事件，保留附带 attempt 的合法结果及用量，等待原流、退出和准备释放。 [实现与源码复用](#单次模型调用监督)
- FakeModel 验证请求别名、记录失败、背压、流异常、取消和晚到事实。真实请求记录、预算账本、Context 与 NativeLoopDriver 仍待接线。 [测试](tests/loop/model-run-supervisor.test.ts)

### 2026-11-22 接入 SQLite 模型调用与内部历史

- 复用现有单次监督、模型端口、接纳和工具账本。在派发前确认原请求落盘，收尾后保存结算和累计用量。按原身份点查未确认提交，按原提议和真实反馈重建历史。 [模型账本](#sqlite-模型调用账本与内部历史)
- 真实 SQLite 组合验证跨连接可见性、重复和并发保护、取消晚到证据、授权范围、未知提交、工具反馈配对及重开。 [集成测试](../storage/tests/integration/model-attempt-sqlite.test.ts)

### 2026-11-23 接入 Context 上下文组装

- 内部历史标记当前 Turn 的接纳输入，并通过共享版本约束历史生产与消费。真实 SQLite 组合测试经过 Context 组装、单次监督、模型账本和 FakeModel 派发，核对实际保存和派发的请求。 [Context 服务](../context/README.md)

### 2026-11-23 实现 Compaction 计划校验

- Compaction 复用 Context 的历史捕获和工具配对校验。当前校验为同步数据操作，后续由 Core 接入受监督摘要调用及检查点提交时的历史版本复核。 [计划校验与验证](../compaction/README.md)

### 2026-11-23 压缩检查点仓储就绪

- SQLite 私有检查点接入统一读写视图，真实文件库验证候选落盘和原身份核对。Core 测试夹具补齐事务视图签名，1368 项 Core 测试通过。压缩执行编排随后接入既有模型账本。 [仓储与验证](../storage/README.md#私有上下文压缩检查点)

### 2026-11-24 接入 Core 压缩执行与重放

- `runCompaction()` 复用模型监督、原 attempt 账本和 Context 组装。提交前核对当前授权执行与原历史，提交未知只按原身份核对。确认提交后读取重放后的有效历史，重新计量普通 step。
- 新增 8 项真实文件库组合测试，使用 FakeModel 覆盖请求与用量、容量和预算拒绝、同水位 revision 竞争、未知提交及提交前后取消。回归覆盖多检查点顺序与文件重开。Storage 157 项、Core 1368 项、Boot 49 项、Context 19 项和 Compaction 36 项通过。 [压缩集成测试](../storage/tests/integration/context-compaction-sqlite.test.ts)

### 2026-11-24 修复压缩容量判定

- 复用 Context 组装和持久重放规则，在写入前试算摘要的真实替换。真实 SQLite 回归覆盖摘要扩大输入时保留原有效历史及辅助用量，以及部分释放容量时提交后复测并返回后续计划。 [压缩集成测试](../storage/tests/integration/context-compaction-sqlite.test.ts)

### 2026-11-24 接入累计模型预算

- 复用原接纳预算捕获、模型账本和 SQLite 工具派发同事务核验方式。Codex 采样收尾和 DeepSeek 普通步骤、摘要策略各自记录 Provider 用量，通过各自的 Session 协议交接。这里沿用可验证用量的计量口径，在现有 SQLite 模型账本按原预算账户统计占用。 [Codex 采样收尾](../../../../../../codex/codex-rs/core/src/session/turn.rs#L3335) · [DeepSeek 普通步骤](../../../../../../deepseek-harness/packages/core/agent-loop/src/agent.ts#L379) · [DeepSeek 摘要](../../../../../../deepseek-harness/packages/compaction/compaction-basic/src/summarizer.ts#L180)
- 真实 SQLite 验证原输入预留、已知用量替换、在途及未知用量、辅助摘要耗尽普通步骤额度和拒绝零派发。 [模型预算集成测试](../storage/tests/integration/model-attempt-sqlite.test.ts) · [辅助摘要集成测试](../storage/tests/integration/context-compaction-sqlite.test.ts)
- Harness 全部 3241 项测试通过。包级 TypeScript、改动范围 Biome 和 Git 差异检查通过。

### 2026-11-24 接入普通模型步骤

- 复用 Context、持久模型账本和 Core 压缩执行。模型监督支持无派发的组装预检。普通步骤和辅助摘要共用历史资格检查、已持久预算与写事务核验。
- 真实 SQLite 验证工具反馈进入普通请求、派发与落盘快照一致、原准备句柄释放后才开始摘要、压缩后刷新额度、有界压缩和同水位历史变更时的零派发。 [普通步骤集成](../storage/tests/integration/model-attempt-sqlite.test.ts) · [压缩步骤集成](../storage/tests/integration/context-compaction-sqlite.test.ts)
- Harness 全部 3244 项测试通过。包级 TypeScript、改动范围 Biome 和 Git 差异检查通过。

### 2026-11-24 接入普通步骤的工具执行

- 复用 DeepSeek 的 JSON 参数解析分支和本仓库的工具上下文捕获、ToolExecutor、退出观察及持久历史。以原模型结算、已公开工具版本和固定注册引用约束实际调用。
- 真实 SQLite 验证工具反馈进入下一步、重复进入零重派发、串行等待收尾、取消与退出失败停止启动、结果提交未确认，以及已提交的未知结果进入历史。 [步骤工具集成测试](../storage/tests/integration/model-attempt-sqlite.test.ts)
- Harness 全部 3250 项测试通过。包级 TypeScript、改动范围 Biome 和 Git 差异检查通过。

### 2026-11-25 接入 NativeLoopDriver

- 按本地 Codex 和 DeepSeek Harness 的实际执行与收尾路径核对行为。复用已有模型步骤、工具步骤和执行上下文捕获，新增固定设置、循环控制、助手进展和精确取消接线。普通模型与辅助摘要都向原 Turn 监督保留退出和准备句柄释放失败。 [复用来源与适配](#nativeloopdriver)
- Boot 将同一 SQLite 持久化端口与统一 ToolExecutor 借给 Driver。真实 SQLite、FakeModel 和测试工具验证三步模型与两次工具、原请求快照、真实反馈递进、步骤上限及取消期间的原活动退出。另验证取消摘要时保留准备句柄释放失败。 [Native Loop 集成测试](../storage/tests/integration/native-loop-sqlite.test.ts) · [压缩集成测试](../storage/tests/integration/context-compaction-sqlite.test.ts)
- Harness 全部 3255 项测试通过。包级 TypeScript、改动范围 Biome 和 Git 差异检查通过。

- 2026-11-25 普通模型步骤按有效历史读取上限派发。真实 SQLite 用例覆盖 4 条原始输入压缩到 2 条有效记录及未覆盖工具反馈的顺序。 [压缩回归](../storage/tests/integration/context-compaction-sqlite.test.ts) · [工具回归](../storage/tests/integration/native-loop-sqlite.test.ts)

- 2026-11-25 接纳、Controller、工具与恢复的 SQLite 写路径按目标 Turn 演算，按本批事实保存变更 Item。继续复用现有 `projectEvent`、事务及固定水位回放。旧适配器继续使用完整前态。 [投影读写](src/persistence/projection-transaction.ts) · [16 轮文件库验证](../storage/tests/integration/core-sqlite.test.ts)

- 2026-11-25 Native Loop 复用事件监督器的块校验和 Controller 提交背压，首段可在模型退出前到达客户端。参考 DeepSeek 的按块增量映射及 Codex 的按序合并正文，本地继续使用现有 DriverEvent 与持久 Item。 [DeepSeek 增量映射](../../../../../../deepseek-harness/packages/llm/llm-deepseek/src/translate.ts) · [Codex 正文合并](../../../../../../codex/codex-rs/core/src/stream_events_utils.rs) · [集成回归](../storage/tests/integration/native-loop-sqlite.test.ts)

- 2026-11-25 Core 门面为取消预留一笔调用，取消目标读取及收尾提交和审批账本使用控制调度。订阅复用授权事件页和固定水位，在回补与实时接续交界主动补查一次。Codex 的 Thread watcher 提供变更等待参考，DeepSeek 的持久快照刷新边界提供提交后观察的参考。本实现沿用本地 SQLite 事务确认和现有事件页。 [订阅读取](src/events/thread-events.ts) · [Codex Thread watcher](../../../../../../codex/codex-rs/app-server/src/thread_state.rs#L475) · [DeepSeek 持久快照](../../../../../../deepseek-harness/packages/session/session-persistence/src/coordinator.ts#L973)

- 2026-11-26 Core 从实际 Driver 注册表暴露冻结描述，Boot 与 WebSocket 握手消费同一来源。真实 Native Loop 集成核对 `approvalBridge=false` 及独立平台审批答复。 [Core 工厂](src/create-harness-core.ts) · [WebSocket 验证](../storage/tests/integration/native-loop-sqlite.test.ts)

- 2026-11-28 `createHarnessCore`、NativeLoop 模型账本和统一工具执行器接入既有观察面。已有直接构造可省略该参数。观察端口抛错与 EventStore 注入失败分别验证。[工厂测试](tests/create-harness-core.test.ts) · [双装配联调](../storage/tests/integration/observability-composition.test.ts)

- 2026-11-29 无 Thread 的外部调用复用工具接纳、排他占用、派发和结算路径，只写私有工具账本。在同一事务核对授权及独立工具预算，回读时验证快照来源和原关联。 [账本](src/persistence/tool-execution-ledger.ts) · [双装配验收与来源](../storage/README.md#无-thread-的外部-mcp-私有审计)

- 2026-11-29 从 Executor 现有入口公开 `toolBoundaryRejection`，供可信文件工具提交与原 intent 绑定的已确认失败或取消。工作区双装配用真实 SQLite 核对原调用的结算状态和空输出。 [Executor](src/tools/tool-executor.ts) · [验证](../storage/tests/integration/workspace-read-sqlite.test.ts)

- 2026-12-01 `ToolRegistry.resolve()` 返回的原注册带私有只读生命周期。静态和 Cordis 都沿原 `dispose()` 在删除精确注册后同步结束该生命周期，供插件快照撤下失效的工具。运行 owner 继续管理已开始调用的结算和排空。 [ToolRegistry](src/tools/tool-registry.ts) · [目录集成](../storage/tests/integration/plugin-catalog-sqlite.test.ts)

- 2026-12-02 将 `diagnostics/export` 登记为按 Thread 单独授权的操作，所需持久化访问范围为读。查询、下载和导出所借用的业务数据均来自 Boot 的授权结果与 SQLite Thread 归属核对。 [Caller 授权](src/access/caller-access.ts)

- 2026-12-02 增加按 Thread 独立授权的 `rollout/export` 访问入口。公开事件边界与必要接纳版本通过已授权 SQLite 读取视图取得。 [Caller 授权](src/access/caller-access.ts)

- 2026-12-02 将原父工具派发的资源引用传给内部子接纳计划，并由 Core 核对计划是否同时落在父执行及该 intent 授权范围内。Native Loop 等待可选资源的原打开及释放，将失败的释放保留为未确认退出。 [子接纳](src/runtime/local-delegation.ts) · [Native Loop](src/drivers/native-loop-driver.ts) · [Browser 实际消费](../browser/README.md)

- 2026-12-03 Native Loop 和 ACP 共用助手增量、单消费者进展流及实际执行取消键。ACP 按既有 Driver 退出屏障进入 Turn 结算。 [进展流](src/drivers/text-progress.ts) · [ACP 实际消费](../acp/README.md)

- 2026-12-07 Native Loop 的 Driver 描述与产品 Browser 接纳共用能力声明。子 Turn 沿用原父执行的预算账户，Tab 租约和退出证据仍由原 Browser 与 Driver 监督。 [产品装配](../../../apps/server/src/harness/native-product-browser.ts) · [双装配联调](../storage/tests/integration/native-workspace-browser-coexistence-sqlite.test.ts)
