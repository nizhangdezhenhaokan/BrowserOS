# @browseros/harness-core

GensideAI Native Harness 的执行内核。当前已实现 [src/state/turn-state.ts](src/state/turn-state.ts) 的纯状态规则与 [Turn 事件投影器](src/events/projectors/turn-projector.ts)，均有针对性测试；其余 19 个源码文件和 3 个测试夹具仍为空白。Controller、Facade、Driver、持久化和运行闭环尚未实现。

## 职责与依赖

Core 的目标职责是唯一的 Thread/Turn 接纳、互斥、取消、执行监督、终态提交、公共投影与恢复；后续实现统一 ToolExecutor 和 NativeLoopDriver。具体领域能力经窄端口协作，boot 创建具体服务并持有生命周期 owner，App Server 取得 facade。上述运行时尚未实现。

依赖方向为 `core → core-api → protocol`，Core 也直接复用 protocol 的公共 DTO、状态、事件及 Schema。当前源码消费 protocol 的状态、快照、生命周期事实及 JSON/事件校验，因此 package.json 仍只声明该依赖；实际消费执行、持久化等端口时再加入 core-api。前轮已将 Core 接入 workspace 与锁文件，本轮仅增加窄导出，不修改依赖或 bun.lock。

Core 不依赖 Cordis、WebSocket、SQLite 驱动、模型 SDK、Chromium 实现或旧 Server 编排。不创建通用服务容器、动态插件 Loader 或未被消费的领域服务。连接订阅表、subscriptionId 和成功响应先于通知的发送顺序归 App Server；Client 仍只依赖 protocol。

## 当前文件与拟议职责

| 文件 | 职责与状态 |
| --- | --- |
| [package.json](package.json) | 已建立 private ESM workspace 包、窄子入口与 test/typecheck 脚本 |
| [tsconfig.json](tsconfig.json) | 已建立 strict、exactOptionalPropertyTypes 和无输出检查；Bun 类型供测试使用 |
| [src/state/turn-state.ts](src/state/turn-state.ts) | 已实现两个纯规则函数，其他真实运行条件由 Controller 核对 |
| [src/events/projectors/turn-projector.ts](src/events/projectors/turn-projector.ts) | 已实现四类 Turn 事实的纯投影、范围标签及跨记录一致性检查 |
| `src/` 下其余 19 个 TS 文件 | 仍为空白，拟议职责见下方目录 |
| [tests/state/turn-state.test.ts](tests/state/turn-state.test.ts) | 新增状态路径、取消、异常中断与不可逆边界的针对性测试 |
| [tests/events/projectors/turn-projector.test.ts](tests/events/projectors/turn-projector.test.ts) | 已编写生命周期、身份、开始标记、序号、严格输入与独立副本测试 |
| `tests/fixtures/` 下的 3 个 TS 文件 | 仅创建空白夹具文件，尚无 FakeDriver、测试时钟或 ID 实现 |
| `tests/runtime/`、`recovery/`、`integration/` | 仍为空目录，尚无对应测试或验证记录 |

```text
src/
├── create-harness-core.ts              # 拟议：装配 Core 内部对象
├── core-dependencies.ts                # 拟议：当前所需依赖、Clock 和 IdFactory
├── core-owner.ts                       # 拟议：就绪、停止接纳和退出监督
├── access/
│   ├── caller-access.ts                # 拟议：可信方法访问范围
│   └── admission-resolver.ts           # 拟议：固定配置、上下文、预算和资源 scope
├── runtime/
│   ├── runtime-facade.ts               # 拟议：逐步实现 core-api 门面
│   ├── thread-service.ts               # 拟议：Thread 创建、绑定和查询
│   ├── turn-controller.ts              # 拟议：Turn 唯一控制者
│   ├── turn-admission.ts               # 拟议：幂等、互斥和接纳事务
│   ├── control-mailbox.ts              # 拟议：有界短控制操作
│   ├── driver-run-supervisor.ts        # 拟议：并行消费进展与监督单轮退出
│   └── turn-settlement.ts              # 拟议：Controller 内部结算规则
├── state/
│   └── turn-state.ts                   # 已实现：纯状态迁移与槽位分类
├── events/
│   ├── project-event.ts                # 拟议：公共事件投影入口
│   └── projectors/
│       ├── thread-projector.ts         # 拟议：Thread 投影
│       ├── turn-projector.ts           # 已实现：Turn 事实与跨记录一致性投影
│       └── item-projector.ts           # 拟议：Item 与文本增量投影
├── persistence/
│   └── commit-reconciliation.ts        # 拟议：提交未知的核对协调
├── recovery/
│   └── startup-recovery.ts             # 拟议：遗留执行核对与中断
├── drivers/
│   └── driver-registry.ts              # 拟议：静态注册与实例 ownership
└── history/
    └── history-service.ts              # 拟议：固定边界的公共历史查询

tests/
├── fixtures/
│   ├── fake-driver.ts                  # 拟议：可控进展、取消、失败和退出
│   ├── test-clock.ts                   # 拟议：可控时钟
│   └── test-ids.ts                     # 拟议：可控 ID
├── state/
│   └── turn-state.test.ts              # 已编写：状态路径与不可逆边界测试
├── events/
│   └── projectors/
│       └── turn-projector.test.ts      # 已编写：Turn 投影及拒绝路径测试
├── runtime/
├── recovery/
└── integration/
```

除两个已实现源码及对应测试外，上述职责仍仅记录后续实现落点。其余源码与夹具按前轮要求保留完全空白；已实现代码与关键测试逻辑使用简短中文注释，后续继续逐文件推进。

package.json 公开 `./state/turn-state` 和 `./events/projectors/turn-projector` 两个窄子入口。`create-harness-core.ts` 虽已存在，createHarnessCore 函数仍未声明，也未新增根 barrel。实施方案第 15 节的完整目录和第 16.1 节的构造接口仍属于设计资料。

首期范围包括公共历史读取；检查点专用文件和独立 rollout 入口待实际消费时再拆分。暂不创建工具、策略、审批、预算、Loop、ScopeRegistry 或实时事件交接文件。空白 runtime-facade.ts 不表示审批或原子事件流已实现。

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

等待态可直接结算 completed/failed，是本轮 Core 对实施方案简图的细化。实际 DriverResult 不要求结算前再报告 running；当等待已解除或撤回、无需额外执行且满足结果与收尾条件时，可直接提交终态。仍有未决审批或未退出活动时不能据此结算，也不能把 DriverResult.completed 本身当作等待已解除的证明。这里只允许这条路径，真实条件核对仍待 Controller 实现。

取消先进入 cancelling，再进入 cancelled；已持久接受取消后只允许 cancelled/interrupted，迟到的 running、等待或 completed/failed 不能覆盖该控制决定。真实操作的成功、失败与未知事实仍须按原调用保存，不能被 Turn 取消规则改写为回滚。正常完成与取消谁先提交，由后续 Controller/Storage 的 CAS 决定，本文件没有实现竞态仲裁。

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

event.seq 必须严格晚于 current.throughSeq，拒绝重复和倒序。throughSeq 是整个 Thread 的快照边界，允许两个 Turn 事实之间穿插 Item 等事件，因此不要求两次调用的 seq 连续。返回 throughSeq=event.seq 表示本次事实边界；后续聚合入口须检查完整 Thread 流连续性，在无关事实经过时统一推进观察水位，并核对 thread/created 前缀、事件 ID 唯一性、活跃槽位和保留边界。本函数不维护另一份 lastTurnSeq 或去重表，也不提供一键重放入口。

occurredAt 不作为全局时钟，既不要求递增，也不要求等于 createdAt/startedAt/completedAt。单条 DTO 的时间、错误与状态关系继续由 TurnSchema 校验，不从事件时间推算缺失值。其他已知事实或未知格式直接抛错，不能在 Turn 投影器内静默丢弃；外层聚合入口负责按类型分派。

输入非法和跨记录冲突均为同步异常，不能当作无操作、自动修复或重试指令；上层须隔离协议校验细节和内部错误，不直接转换为公共 RPC 成功。投影器不执行授权、审批消费、模型或工具，也不判断等待解除、真实退出和耐久提交；同一纯函数可用于后续在线事务和只读回放。

## 源码依据与差异

本轮核对本项目 [Turn DTO/Schema](../protocol/src/app/turn.ts)、[生命周期事件](../protocol/src/events/lifecycle.ts)、[事件 envelope](../protocol/src/events/envelope.ts)与[统一持久化端口](../core-api/src/ports/persistence.ts)：单条 Schema 不替代历史检查，快照水位属于 Thread，事实与投影需同事务保存。前轮已核对 [DriverRun/DriverResult](../core-api/src/execution-driver.ts)及 [RuntimeFacade](../core-api/src/runtime-facade.ts)的职责边界；目前只实现纯规则和单 Turn 投影，事务与运行监督仍待后续文件。

本地 Codex HEAD 为 `67f0994b53`，DeepSeek Harness HEAD 为 `47f943859b`。以下参考用于职责判断，没有复制源码或上游目录：

| 实际参考源码 | 采纳职责与差异 |
| --- | --- |
| [Codex SessionTask / abort_turn_if_active / on_task_finished](../../../../../../codex/codex-rs/core/src/tasks/mod.rs) | 本轮重读精确目标匹配、取消后等待 task.done、join 及清理职责；采纳取消与退出分开的原则。本项目保留 Thread/Turn、cancelling 占位与事务终态，不复制 Rust Session、任务替换或后续 inbox 行为，也不从上游提取本项目状态枚举 |
| [DeepSeek Agent.cancel / whenIdle 契约](../../../../../../deepseek-harness/packages/core/agent/src/runtime-types.ts)与[AgentLoop 实现](../../../../../../deepseek-harness/packages/core/agent-loop/src/agent.ts) | 本轮重读 cancel 发信号、whenIdle 等待活动，以及 kick 的 finally 收尾；采纳取消请求不等于静止。本项目使用九态与单轮 DriverRun.finished，不采用其 idle/running 两态、单一 Agent/Session 身份、inbox/steer 或 Cordis Context；本轮尚未实现退出监督 |
| [DeepSeek PersistenceCoordinator.load / inspect](../../../../../../deepseek-harness/packages/session/session-persistence/src/coordinator.ts) | 核对读取观察与持久恢复的区别；本项目恢复显式提交 interrupted，普通读取不修复、不恢复旧 owner，也不自动重做执行。本文件尚未实现恢复 |
| [DeepSeek ProjectionDefinition / restore / drive](../../../../../../deepseek-harness/packages/session/session-projection/src/index.ts)与[SessionStats 具体 fold](../../../../../../deepseek-harness/packages/session/session-stats/src/projection.ts) | 本轮实际阅读同步前态+事实→新态、恢复复用 apply、状态变化与 observedSeq 分开推进，以及按 turn/step 关联返回新对象。采纳纯投影和水位职责分离；不复制 Cordis 注册表、从 0 开始且等于数组下标的 seq、开放事件或统计投影的静默忽略 |
| [Codex project_rollout_line](../../../../../../codex/codex-rs/app-server-protocol/src/protocol/thread_history_projection.rs) | 本轮实际阅读 TurnStarted/Complete/Aborted 对持久历史元数据的纯转换。采纳生命周期事实只更新投影；不复制无前态快照覆盖、由 error 推导失败或忽略缺失 ID 的兼容分支，本项目按显式九态和原接纳记录核对 |

## 维护约定

每次新增或修改本模块，同步更新本 README 对应正文与文末记录，写明日期、兼容性影响及实际验证。源码类型、函数和关键规则使用简短中文注释；新增参考须记录实际文件、采纳职责和差异。区分已声明的 protocol/core-api 契约、Core 已实现的行为与仍待运行时验证的内容。修改 protocol 时必须另行同步其 README 正文和记录。

## 验证

在 browseros-agent 根目录执行：

```powershell
bun install --offline --ignore-scripts --frozen-lockfile --filter @browseros/harness-core
bun run --filter @browseros/harness-core typecheck
bun run --filter @browseros/harness-core test
node node_modules/@biomejs/biome/bin/biome check packages/harness/core
git -c core.whitespace=cr-at-eol diff --check
```

前轮状态规则的 17 项测试/115 次断言已通过，具体记录保留于文末。本轮新增投影测试覆盖四类事实、前态要求、不变字段、范围标签、首次开始、时间保持、边界序号、终态拒绝、严格输入及副本隔离；完整 Core 的本轮验证结果待执行后更新。不执行 `.types.ts` 类型消费者作为运行时测试。

这些纯函数测试不证明 Controller、真实等待解除、同 Thread 互斥、CAS、事务、提交未知核对、取消传播或 Driver 退出监督已经实现；SQLite、模型、工具和 Chromium 均未接入。

## 后续顺序与边界

Turn 纯规则和单 Turn 投影已完成，接下来按消费需求补 Thread/Item 投影与统一事件入口，再接最小 SQLite Storage、ThreadService、TurnController 与 FakeDriver。同事务接纳、幂等、CAS、互斥、提交未知、取消和启动恢复随阶段验证；尽早建立薄 boot 的可信测试组合，直接调用 facade 验证启停。

工具接入前扩展同事务私有调用/审批/预算记录；模型接入前补完整内部历史、attempt、完整请求输出及 usage。可信方法访问、固定配置、执行上下文、预算和资源 scope 解析，以及三类 Run 的并行读流/退出监督，仍须落实。公共 Item 摘要不能替代这些记录。

Clock/IDs、Core owner、构造/关闭接口和注册句柄随消费者加入；不为早期 FakeDriver 强制构造 Model/Context/Executor 或默认放行 Policy。取消信号、DriverResult 与提交确认各有独立含义，恢复只核对/中断，不复活旧 owner 或重做副作用。详见 [core-api 组合审查](../core-api/AUDIT_2026-11-06.md)。

## 变更记录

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
- 验证待本轮执行后填写；尚未证明完整日志接续、同事务提交、互斥、授权或运行退出行为。
