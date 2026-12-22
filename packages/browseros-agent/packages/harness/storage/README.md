# Harness Storage

## 联合验收中的持久证据

[提纲原操作](tests/acceptance/sidebar-browser-plugin.ts)按签名请求定位原调用、审批决定和中断目标。[真实下载](tests/acceptance/sidebar-diagnostics.ts)用原连接每个分块的偏移、末片摘要和磁盘回读核对下载。测试仅观察并交还原始响应，不追加读取、导出或重复保存。

[运行时专家目录验证](tests/integration/native-orchestrator-directory-sqlite.test.ts)由两个已认证客户端注册、刷新、禁用及重新启用同一目录。静态和 Cordis 分别读取模型可见工具、原执行绑定和真实工具结算。旧引用在换版后失效，已提交的执行快照保留。该授权只供测试内部的 Orchestrator 使用。

[签名产品验证](tests/acceptance/verify-native-host-product.ts)与 [Chromium 交接验证](tests/acceptance/verify-chromium-native-ipc.ts)区分直接 stdio、Profile 重启、真实产品及专用夹具。读取每个进程的场景和 Host 代，按资源释放记录核对，不能只数相同的 PASS 文案。[双向旧端验证](tests/acceptance/verify-client-compatibility.ts)需提供已经离线核对来源的阶段 D 项目根及对应 exe SHA‑256。它用旧 Core 创建原版本数据库并验证现版接管。命令与边界见[工程复验](../../../GensideAI_Native_Harness_PR16_Stage_F_Acceptance.md#engineering)。

## 可信 Browser 只读提纲

[接纳仓储](src/sqlite/repositories/admission-repository.ts)从原配置快照恢复 Browser 用途，旧记录无可选字段。沿用迁移 29、原工具账本和原子线程关系。[真实 SQLite 双装配](tests/integration/native-browser-plugin-sqlite.test.ts)验证手势授予对应的接纳、启停排空、重启、读写分权及未知退出。[签名双面板](tests/acceptance/sidebar-browser-plugin.ts)用 `--browser-plugin` 单独运行两场，亦入默认集合。

## Client 插件与原专家展示绑定

[原设置表](src/sqlite/repositories/plugin-settings-repository.ts)以作用面和插件标识保存开关，以原专家 ID 和位置区分展示选择。命令正文严格绑定注册摘要、专家和插件版本。重启后可查原命令，重新签发的专家版本须显式重新绑定。

[插件集成用例](tests/integration/native-plugin-lifecycle-sqlite.test.ts)分别以无配置、无效清单和仅 Host 配置启动。正式编译 Host 的 `--plugins` 同时核对已指定的清单缺失时，两面板均不能修改插件，已授权技能仍可读取且原账本不变。既有[诊断升级夹具](tests/integration/native-diagnostics-sqlite.test.ts)在临时库还原迁移 27 的表结构，再走真实升级至 29，同时验证产物来源列、插件表及索引。

## 可信插件目录与 Host 启停

[迁移 29](src/migrations/0029-plugin-settings.sql)追加插件设置与命令回执。配置修订按 Profile、主体和受信配置摘要分开递增。请求键在同一 Profile 和主体下跨配置唯一。[仓储](src/sqlite/repositories/plugin-settings-repository.ts)检查规范命令摘要和原修订。恢复只加载各设置的最新已提交行。独立范围不接触 Thread 事实。

GensideAI Native Harness 的持久化模块，包名为 `@browseros/harness-storage`。首期目标是围绕现有 [HarnessPersistence 契约](../core-api/src/ports/persistence.ts) 实现 SQLite 后端，为 Core 提供统一事务、类型化仓储、事件存储和一致历史读取。

## 当前状态

已按用户确认的源码架构创建文件骨架。包配置沿用现有 Harness 模块的 private ESM 和严格 TypeScript 设置，声明 core-api、protocol workspace 依赖。SQLite 驱动选用仓库已有的 Bun 内置 `bun:sqlite`，无需新增包依赖。

`src/api.ts` 已声明构造与生命周期契约。SQLite 层已实现连接管理、迁移、有界租用、访问范围绑定、Host 写入资格、事务上下文、统一读写协调、事件存储、Thread/Turn/Item 等仓储、提交一致性检查和固定边界历史查询。工厂已装配私有工具调用和审批仓储，覆盖首次接纳、审批决定和一次消费、排他占用、派发、结算和授权点查。上述边界已连接真实 SQLite 验证。生产 boot 的授权和外部资源隔离仍待接线。

迁移清单已登记版本 1 至 11。版本 10 在同一私有工具账本保存独立 MCP 调用，版本 11 增加本地委派关联与预算预留。版本 6 保存私有模型请求、结算和 usage，并提供一致的内部历史事实。版本 7 接入私有上下文压缩检查点的保存、顺序读取和原身份核对。版本 8 增加模型输入 token 预留和预算账户查询索引。公共工厂从 `@browseros/harness-storage/create-sqlite-storage` 导入，配置和句柄类型从 `@browseros/harness-storage/api` 导入。

集成测试已将真实 Core 工厂、SQLite 工厂和启动恢复接入同一个文件库，覆盖正常关闭重开及旧 Host 在独立进程中异常退出后的恢复。

SQLite owner 的 `scanStartupTurns` 在取得并复核本次 Host 授予后，分页扫描非终态 Turn 的部分索引。游标按 `(profileId, threadId)` 前进，单页由 `maxPageSize` 限制。跨 Profile 返回 Profile、Thread、Turn 及原 clientRequestId 定位。Boot 逐项取得该 Profile 的当前写范围，通过原接纳仓储访问请求和执行身份。 [Storage owner](src/create-sqlite-storage.ts) · [索引扫描](src/sqlite/repositories/turn-repository.ts)

## 职责与依赖

Core 决定 Thread/Turn 的接纳、状态迁移、取消、结算和公共投影。Storage 保证事实与相应记录原子提交，负责隔离、约束、耐久性和受控查询。

```text
core    -> core-api、protocol
storage -> core-api、protocol、SQLite 驱动
boot    -> core、storage，并显式注入所需的投影函数及版本
```

Storage 和 Core 通过持久化契约与 boot 注入的纯函数协作。提交检查和历史重建复用 Core 的 Thread 投影器，Item 写入复用同版本的 Item 投影器。Core 只取得 HarnessPersistence。 [projectEvent](../core/src/events/project-event.ts) · [projectItemEvent](../core/src/events/projectors/item-projector.ts)

本模块不创建第二套 TurnController，不执行模型或工具，不管理连接订阅和广播顺序。领域服务的业务状态仍由各自服务解释，Storage 不提供任意插件可写核心表的 SQL/KV 入口。

## 当前目录与职责

以下列出主要文件及其职责。

```text
storage/
├── package.json
├── tsconfig.json
├── README.md
├── src/
│   ├── api.ts                         # 工厂配置、Storage 句柄及 owner 契约
│   ├── create-sqlite-storage.ts        # 打开、迁移和装配，返回借用面及 owner
│   ├── sqlite/
│   │   ├── connection.ts              # 驱动、连接配置和底层关闭
│   │   ├── migrate.ts                 # 迁移执行、版本核对及失败收尾
│   │   ├── connection-lease.ts        # 有界连接租用、排队取消和在途排空
│   │   ├── host-ownership.ts          # 当前 Host 写入资格及旧 Host 隔离
│   │   ├── access-scope.ts            # 可信访问范围绑定和记录归属核对
│   │   ├── unit-of-work.ts            # HarnessPersistence.read/write 实现
│   │   ├── repository-views.ts        # 工厂和仓储测试共用读写视图装配
│   │   ├── transaction-context.ts     # 句柄有效期、失败标记和操作追踪
│   │   ├── validate-commit.ts         # 提交前事实、投影、接纳和槽位一致性
│   │   ├── event-store.ts             # 事件追加、位置分配和固定窗口读取
│   │   ├── repositories/
│   │   │   ├── thread-repository.ts   # Thread 创建、快照、列表和比较更新
│   │   │   ├── turn-repository.ts     # Turn 创建、读取和状态比较更新
│   │   │   ├── item-repository.ts     # 当前 Item 投影及 lastSeq 比较更新
│   │   │   ├── admission-repository.ts
│   │   │   │                          # 不可覆盖的幂等接纳记录
│   │   │   ├── model-attempt-repository.ts
│   │   │   │                          # 模型请求、结算与内部历史事实
│   │   │   ├── context-compaction-repository.ts
│   │   │   │                          # 私有压缩检查点和原身份点查
│   │   │   ├── tool-invocation-repository.ts
│   │   │   │                          # 首次接纳、授权读写、占用和效果证据
│   │   │   ├── approval-repository.ts # 原审批请求、决定、撤回及一次性消费
│   │   │   └── checkpoint-repository.ts
│   │   │                              # 按版本和边界保存、读取检查点
│   │   ├── queries/
│   │   │   └── history-query.ts        # 固定 throughSeq 的历史投影分页
│   │   └── pagination-cursor.ts        # Thread 列表和历史签名游标
│   └── migrations/
│       ├── manifest.ts                # 随构建产物打包的显式迁移清单
│       ├── sql-assets.d.ts             # Bun 文本导入的类型声明
│       ├── 0001-harness.sql            # 首期表、索引、外键和唯一约束
│       ├── 0002-host-ownership.sql     # 持久 Host 资格和授予代次
│       ├── 0003-tool-invocations.sql   # 私有工具调用与全库唯一调用 ID
│       ├── 0004-tool-approvals.sql     # 派发占用、审批及版本化效果证据
│       ├── 0005-tool-dispatch-budget-index.sql # 已占用调用的预算账户索引
│       ├── 0006-model-attempts.sql     # 私有模型尝试和历史索引
│       ├── 0007-context-compactions.sql # 私有压缩检查点和写入顺序索引
│       ├── 0008-model-attempt-budget.sql # 私有模型输入预留和账户索引
│       ├── 0009-projection-indexes.sql   # 单轮 Item 读取、领域身份唯一索引和旧检查点轮转
│       ├── 0010-external-mcp-audit.sql  # 无 Thread 调用、审计唯一键和原版本证据
│       └── 0011-local-delegations.sql  # 委派父子外键、预算关联及占用版本
└── tests/
    ├── unit-of-work.test.ts           # 上下文有效期、SQLite 快照和提交结果
    ├── scope-and-host.test.ts         # 访问范围与双连接 Host 写入隔离
    ├── event-store.test.ts            # 真实事务内追加、固定事件页及失败路径
    ├── repositories.test.ts           # 五类仓储的读写与约束
    ├── tool-ledger.test.ts            # 私有调用去重、授权、回滚和重开
    ├── history-query.test.ts           # 固定边界旧内容、续页和故障验证
    ├── migrations.test.ts
    ├── connection.test.ts             # 真实 SQLite 配置、重开、失败与关闭
    ├── lifecycle.test.ts              # 公共工厂、连接排空、重开与关闭失败
    ├── storage.types.ts               # 仅编译的端口及 ownership 检查
    ├── integration/
    │   ├── core-sqlite.test.ts         # 真实 Core + SQLite 组合
    │   ├── crash-recovery.test.ts      # 独立进程退出、重开及恢复
    │   ├── model-attempt-sqlite.test.ts # 派发门槛、模型结算、工具配对和重开
    │   └── tool-ledger-sqlite.test.ts   # 真实 Policy、Executor、审批事务及崩溃窗口
    └── fixtures/
        ├── core-sqlite-harness.ts        # 集成测试共享的 Core 和 Storage 接线
        ├── sqlite-crash-child.ts         # 在提交前或确认返回前等待强制终止
        ├── sqlite-crash-process.ts       # 两类崩溃用例共用的终止握手
        ├── sqlite-tool-crash-child.ts    # 在占用和结果结算边界等待终止
        ├── sqlite-tool-ledger-harness.ts # 真实 Core、Executor 和 SQLite 组合
        └── sqlite-thread-event-storage.ts  # 事件及仓储共用测试装配
```

实施方案中的 domain、json、领域 Schema 注册等能力，在对应服务出现真实消费后增加。首期事务协调集中在 sqlite 内；数据库迁移以唯一迁移链维护，不另建并行的建表或升级入口。

## 工厂与生命周期

api.ts 仅声明 Storage 自己的构造配置和生命周期契约，事务、仓储、接纳记录、检查点和结果类型直接复用 core-api，公共 DTO 和 Schema 直接复用 protocol。

`SqliteStorageOptions` 要求 boot 显式提供 `path`、`journalMode`、`busyTimeoutMs`、`hostEpoch`、`resolveAccess`、`projector`、`limits`、`now` 和 `nextEventId`。工厂在创建文件前校验配置，捕获投影版本、容量和注入的方法。文件已有 owner 时，boot 可注入 `verifyPreviousHost`，核验实际观察到的旧 Host 及授予代次。省略或拒绝核验时无法接管。

`StorageAccessResolver` 接收现有 `PersistenceScope` 和操作选项。boot 注入的实现负责从可信权威核对主体、Profile、授权引用、策略版本及当前权限，拒绝时抛错。`StorageThreadAccess` 区分当前 Profile、显式 Thread 列表、`root-metadata` 只读根会话目录、`root-history` 单个根会话的公开历史、`root-history-watch` 历史观察、`root-turn` 原根执行状态、专用专家管理与 `mcp-audit` 审计范围。审计范围只授权该主体和客户端的独立调用。每笔操作都向 Host 提供的解析器重新取权。

`StorageProjector` 要求 boot 注入同一 `version` 的 `projectEvent` 与 `projectItemEvent`。二者的事件入参源自现有 append 返回类型，保留嵌套只读约束，分别返回 `ThreadProjectionCheckpoint` 与 `ThreadItem`。两者须纯同步并保留输入。Item 仓储使用单 Item 投影函数核对写入，提交检查和历史查询共用完整 Thread 投影函数。仅编译的测试使用两个真实 Core 导出检查签名兼容。

`SqliteStorageLimits` 声明排队数、单次事务追加事件数及单页条数上限。租用器已检查 `maxPendingOperations` 是非负安全整数，该值不包含当前租用者，允许 0 表示忙时拒绝。事件仓储已校验 `maxEventsPerWrite` 是正安全整数，并核对注入的事件身份与时间文本。事件页、Thread 列表和历史页都以正安全整数 `maxPageSize` 作为 Storage 的默认页大小及上限。

`await createSqliteStorage(options)` 完成打开、迁移和 Host 授予后返回两个句柄。

- `persistence` 向 Core 提供 `HarnessPersistence.read/write`。
- `owner` 由 boot 持有，负责关闭和内部工作定位。`selectJob` 优先返回原认领，随后按优先级和入队顺序返回可派发任务。维护授权被拒时，Jobs 提供原任务定位作为下一次排队选择的游标。该游标只影响排队候选，读取内容及修改状态仍走授权范围。 [Job 仓储](src/sqlite/repositories/job-repository.ts)

`owner.close()` 立即停止接纳并拒绝排队请求，等待在途读写及其事务收尾后释放本代 Host 资格并关闭连接。并发和重复调用共用同一个 Promise，包括失败结果。释放失败仍尝试关闭连接。boot 须先协调 Core 退出，既有提交未知结果仍由原调用方核对。

启动失败时只收尾本次取得的资源。如果清理也失败，工厂通过 `AggregateError` 同时保留启动和清理错误。

## 已实现的连接层

`openSqliteConnection` 打开一条 `bun:sqlite` 连接。非空文件路径先转为绝对路径，缺失父目录和文件在支持 POSIX 权限的系统上分别以 `0700` 和 `0600` 模式创建。文件独占创建，已有文件权限保留。SQLite 按路径重新打开数据库，因此父目录须由可信 boot 控制。

连接先设置并核对 `busy_timeout`，取值为 0 到 2,147,483,647 的整数毫秒。文件库允许 WAL、DELETE、TRUNCATE、PERSIST，并核对 SQLite 实际应用的日志模式。WAL 使用 FULL 同步，回滚日志使用 EXTRA 同步。显式 `:memory:` 测试库使用 SQLite 的 MEMORY 日志和 FULL 设置，生命周期限于当前连接。所有连接都启用并核对外键约束。驱动采用严格参数绑定，SQL 整数以 `bigint` 保留精度，后续记录编解码须在确认范围后转为协议数值。

打开成功后，底层句柄只在 Storage 内部使用。关闭要求调用方先排空连接，发现事务仍打开时会拒绝，事务收尾后可再次调用。成功关闭同时终结预编译语句，重复关闭直接返回。配置失败立即关闭本次取得的 SQLite 句柄，保留原文件。若关闭也失败，则同时报告配置和关闭异常。数据库表及迁移版本由后续迁移层管理，连接层只配置 SQLite。

公共工厂启动时沿用文件现有的耐久日志模式，并按该模式设置同步级别。数据库迁移和 Host 授予成功后，工厂才切换到配置要求的日志模式。外部数据库和未获准交接的 Host 因此保留原日志模式。若切换时遇到文件锁，工厂按启动失败路径释放已取得的资格并关闭连接。

## 事务与连接租用

`createSqliteUnitOfWork()` 实现内部 `HarnessPersistence` 的 read/write 入口。它接收共用租用器、可信范围解析器、Host 写入资格，以及内部读视图和写事务装配函数。所有仓储共享本次事务的连接、访问范围和上下文。写装配同时提供同步提交检查，检查通过后返回已验证的新增事实批次。工厂和测试夹具共用仓储视图装配，公共工厂始终接入 `createSqliteCommitValidator`。

首期采用单连接、有界串行租用。读写入口共用同一个 `createConnectionLease` 实例。租约覆盖授权、回调、在途操作排空和数据库收尾，再由队列选择下一请求。同类请求维持 FIFO。普通等待容量由 `maxPendingOperations` 设置，控制请求另有两个等待位。普通任务在排队时，最多让四笔控制操作连续先行。正在执行的事务自然收尾后归还连接。持有租约的异步调用链再次请求同一连接时立即失败。独立调用仍可排队，原租约归还后，其派生任务可以发起新的读写。若连接仍有未结束的事务，下一回调会在开始前被拒绝。

排队期间触发取消会立即移除对应等待者并释放排队容量。接手连接后在启动回调前再次核对取消和停机状态，覆盖交接的微任务窗口。队列满和停机分别以内部 `capacity`、`closed` 拒绝。读入口传播失败，写入口将未启动的请求映射为 `failed` 并保留原因。

`stopAndDrain()` 调用时立即停止接纳并拒绝排队操作，多次调用共用同一个等待。排空表示已有租用回调结束。工厂 owner 在排空后释放 Host 资格并调用底层关闭，底层仍会拒绝关闭尚有事务的连接。

读入口开启 `BEGIN DEFERRED`，从首次数据库读取起固定快照。在租约内通过 `query_only` 阻止 DML，收尾时结束读事务并恢复连接设置。写入口在业务回调前调用 Host 门禁开启写事务，回调最多执行一次。仓储 SQL 在 `context.run()` 的同步部分完成，每次开始时检查取消和事务是否仍活动，以免 SQLite 自动回滚后落入自动提交模式。

回调显式选择 `rollback` 时，协调层确认回滚并返回 `rolled-back`、原业务值及空事件批次。请求 `commit` 时，先排空操作并执行注入的提交检查，再复查取消并提交。SQLite 确认提交后返回 `committed`，后续取消不改变结果。提交报错时，活动事务确认回滚后返回 `failed`。提交报错且连接已退出该事务，或者无法确认回滚时，返回 `indeterminate`。失败和未知结果仅携带内部异常。Core 对未知结果另行只读核对，回调和副作用保持至多一次。

### 事务上下文

事件 ID、时钟、事件工厂和两种投影器都要求同步返回。若 JavaScript 接线误返原生 Promise，Storage 会立即使操作失败并观察该 Promise 的拒绝。写事务按既有失败路径回滚。

`withSqliteTransactionContext()` 在一次租用内调用工作回调一次。读写入口从上下文装配仓储，直接返回 Core 工作回调的原始 Promise。仓储方法用 `context.run()` 包住从参数检查到 SQL 执行和结果物化的完整操作，并原样返回其 Promise。同步部分立即运行，便于在第一次异步等待前固定输入。

回调抛错或其 Promise 落定时，已取得的仓储方法随即失效。上下文使用仓库内置 Bun 的 `peek.status()` 核对原始 Promise 的状态，覆盖回调已经返回结果、外层 `finally` 尚未执行的微任务间隙。已经接纳的操作会继续收尾，包括调用方漏掉 `await` 的操作。全部收尾后，协调层才取得结果或异常。

上下文记住最先观察到的仓储失败，新操作直接收到该原因。即使回调捕获异常并返回提交决定，协调层仍收到失败。若业务回调自身抛错，排空后保留该回调异常。

### 访问范围绑定

`resolveSqliteAccessScope()` 在调用可信解析器前校验并冻结 `PersistenceScope` 副本，包含主体、授权引用、Host 定位与读写种类。每次操作重新调用解析器，包括后续分页。调用前后检查操作取消信号，取消后到达的允许决定会被丢弃。解析结果仅能限定当前 Profile 内的 Thread 范围，显式列表按身份去重、排序和冻结。

已绑定范围向仓储提供 `whereThreads()` 和 `whereThread()`。两者始终按 Profile 过滤，点查还核对目标 Thread 权限并同时绑定其 ID。列表的显式范围通过一个 JSON 参数交给 SQLite 的 `json_each()`，空列表在数据库中得到零行。Profile 和 Thread ID 保留有效 Unicode 原文并按二进制比较，NUL 和孤立代理字符会被拒绝，以避免文本绑定或比较改变记录身份。列和可选表别名由内部仓储决定。

`assertThreadWrite()` 核对写入种类、记录归属与目标 Thread，适用于已有和新建记录。更新已有记录仍须使用带范围的 SQL。事务入口在排队前捕获 scope，取得租约后向可信解析器逐次核验，再开始访问数据。主体验证和权威撤权由生产解析器执行，现有测试验证 Storage 会逐次调用解析器并接受其拒绝。

### Host 写入资格

Windows 私有 stdio Host 使用握手返回的 `hostEpoch` 持有 SQLite 写入资格。双装配测试在 EOF、半帧、超限和写入期限后从独立连接检查 owner 释放。编译验收进一步核对退出前后的 owner 与后继接管。 [SQLite 联调](tests/integration/native-ipc-sqlite.test.ts) · [编译验收](tests/acceptance/compiled-native-ipc.ts)

单 Profile Native Host 可在同一 `hostEpoch` 上接纳已认证的 WebSocket Client。两个入口共用 Profile SQLite 和 writer owner。Client 断线后可重连并继续原审批。私有管道 EOF 或 WebSocket 监听失败都由原 Boot 释放 SQLite 写入资格。 [双入口 SQLite 联调](tests/integration/native-control-plane-sqlite.test.ts)

`acquireSqliteHostOwnership()` 由工厂在迁移后调用。版本 2 为每个数据库建立一行持久资格，记录当前 `hostEpoch` 和递增的授予代次。空位经条件更新并确认提交后才返回绑定当前连接的句柄。`hostEpoch` 用于核对归属，实际资格由这次数据库授予决定。boot 每次启动仍应提供新的 `hostEpoch`。

已有 owner 时，交接需要可信的旧 Host 隔离核验。核验收到冻结的旧 `hostEpoch` 与代次，在 SQLite 写事务之外运行，并须明确返回 `true`。更新在获得写锁后对比先前观察到的 owner 和代次。期间若发生其他交接，旧核验结果失效。旧 Host 仍有写事务时，交接受 SQLite 锁及配置的锁等待约束。进程重启后，未释放的资格仍可见，boot 须确认旧进程及执行资源的隔离。

写入口在调用业务回调前使用同一条租用连接调用 `beginWrite()`。它检查连接和已验证的 scope，再通过 `BEGIN IMMEDIATE` 取得写锁，并核对持久 owner 与本次代次。成功时保留该事务给调用方，失败时收尾本次打开的事务。owner 在租用排空后调用 `release()`，只清除本次仍持有的资格并保留代次，旧句柄的重复释放返回 `false`。这个门禁保护 SQLite 写入，外部资源隔离与 Core 启动恢复由后续 boot 接线。

## 事实、仓储与提交检查

`createSqliteEventStore()` 在每个写事务内装配一次。追加先核对写范围、事务批次容量及 `expectedThroughSeq`，用事件表最后一条序号计算下一位置。位置由 Storage 分配并冻结。事件身份须能原样绑定到 SQLite，时间使用协议规定的 UTC ISO 8601 三位毫秒文本，排序以 `seq` 为准。

同步工厂每次追加最多调用一次，返回值先经过协议 JSON 检查，再物化为脱离输入的副本，复用 lifecycle Schema 核对事件，包括创建序号、载荷内身份关联与 UTF-16 文本结束位置。再核对调用方未改写位置，冻结并写入同一份已校验数据。复合主键、全库 `event_id` 唯一约束和 Thread 外键由现有迁移提供。仓储仅暂存追加事实，通过 `appendedEvents()` 把该事务批次提供给提交检查。确认提交后，统一写入口才发布批次。

`createSqliteEventReader()` 在同一快照内读取已授权 Profile/Thread 的 `(afterSeq, throughSeq]`，省略上界时取当前事件日志头，续页可显式传回该上界。事件页默认使用 `maxPageSize`，较大的请求也限制在该值内。越界、窗口内缺序、未知事件格式以及 JSON 与 SQL 索引位置不一致均使当前页失败。已授权范围内没有事实且边界均为 0 时，返回空页。写视图复用读实现，因而可读自己的暂存事实。

### Thread 仓储

`createSqliteThreadReader()` 按授权范围读取同一 SQL 行的元数据、投影水位和活跃 Turn，核对 JSON 与 Profile、Thread、归档、来源和更新时间列一致。点查对授权范围内不存在的记录返回 `null`。写视图通过 `createSqliteThreadRepository()` 复用读取，`insert()` 暂存水位为 0 且槽位为空的 Thread，`save()` 按复合键及旧 `through_seq` 比较更新，拒绝水位倒退。活跃槽位引用由现有延迟外键约束。创建事实、投影内容和活跃状态的最终一致性由提交检查处理。

正式签名目录的 [`root-metadata` 范围](src/sqlite/access-scope.ts)只允许读事务。[Thread 仓储](src/sqlite/repositories/thread-repository.ts)在 SQL 点查和列表排序、取页之前绑定 Profile、根来源并排除两类专家管理 Agent。解码后再核对 [isDirectoryThread](../protocol/src/app/thread.ts)。此范围拒绝 `query` 和 `includeInternal: true`，其他仓储没有借此读取正文、事件或执行记录的 Thread 权限。可信内部读取仍用原授权。既有复合索引与游标签名包含的实际范围足够区分两个入口，无需迁移。

签名执行状态使用独立的 [`root-turn` 只读范围](src/sqlite/access-scope.ts)。[Thread 仓储](src/sqlite/repositories/thread-repository.ts)和 [Turn 仓储](src/sqlite/repositories/turn-repository.ts)共用原根过滤，按 Profile、原 Thread、Turn 与请求键连接真实接纳。请求、回执、原执行上下文、根归属和主体必须一致，接纳序号不能晚于引用水位，引用不能超出当前投影。管理线程、Browser 子委派、缺失接纳或错主体均无匹配行。该范围不授予列表、历史、事件、写入或其他 Turn 的访问权。

先运行 `bun run build:harness:native:windows`，再用 `bun run verify:harness:native:windows <chrome.exe> <签名扩展ID> --thread-turn` 运行[签名双面板验收](tests/acceptance/sidebar-thread-turn.ts)。同一根任务一侧停留在目录，一侧打开固定历史。由独立受控页显式取消，核对断线换票、跨结算迟到响应、重新挂载后原轮次状态和 SQLite 终态。

同一命令改用 `--thread-approval` 运行六个[原执行审批场景](tests/acceptance/sidebar-thread-approval.ts)。两个签名窗口分别在目录与固定历史视图展开同一根执行。分别让批准和拒绝先登记，再核对真实答复丢失、答复未到 Host、停止抢先和原文档撤权。检查每次传输的原审批四个标识、请求次数和各页的连接。断线只恢复观察，核对不重发答复。

[双装配集成测试](tests/integration/native-browser-turn-control-sqlite.test.ts)复用[原执行观察](tests/fixtures/browser-turn-observation.ts)，在同一签名连接上发出决定、接收提交提示并回读原决定和实际终态。另一连接保持原委派观察。按原 `throughSeq` 回读的历史页逐项不变。审批决定的 `decidedSeq`、消费、工具派发、Browser 子执行和根执行结算各自查证。相反决定返回冲突。存储结构、事务边界和原接纳授权沿用现有实现。

同一命令改用 `--thread-interrupt` 测试两个 [Shell 停止场景](tests/acceptance/sidebar-thread-turn.ts)。两个独立签名窗口各持一条连接。并发场景在原任务锁内延迟目录核对，让历史页同时点击，确认仅发送一次 `browser/turn/interrupt` 且没有新握手。恢复场景先阻断请求，再由用户核对后显式重试，截留真实回执并断线，验证重挂与核对没有额外写入。复用[SQLite 退出核对](tests/acceptance/sidebar-browser-interrupt.ts)检查同一原根恰好一次 `cancelling`、一次 `cancelled`，没有审批决定、审批消费、工具派发或 Browser 子委派。连接释放后由测试进程重新取得 SQLite 所有权。

[SQLite 事务](src/sqlite/unit-of-work.ts)按 Profile 唤醒目录观察者，同一批每个 Thread 只交接最后一条事件的序号。回滚不会发提示。提交确认丢失时仍交接待核对候选，回调异常不改变事务结果。观察权不能单独租用存储视图。[Boot 观察者](../boot/src/factories/thread-list-watch.ts)用独立的 `root-metadata` 范围点查候选，只有已持久化的可见根会话才触发目录重查。首次进入和每轮重查都沿用 [ThreadRepository](src/sqlite/repositories/thread-repository.ts) 的授权过滤、排序和不透明游标。没有跨 Thread 的全局序号或新增表。

`root-history-watch` 限同一 Profile 和接纳主体的原根会话，只允许在只读事务中点查该 Thread 的快照。[范围检查](src/sqlite/access-scope.ts)和[原会话过滤](src/sqlite/repositories/thread-repository.ts)拒绝跨 Thread、内部 Browser 委派和专家管理线程。此范围无列表、历史、检查点、事件或写权限。`watchThreadCommits` 以 Profile 和 Thread 定向唤醒，消费方必须重新核对持久快照和授权。没有新增迁移。

`root-history` 只允许原 Thread 的只读快照核对和[公开历史查询](src/sqlite/queries/history-query.ts)。同一事务先核验 Profile、原 Thread、根来源和 Agent。只要有任一接纳的主体与当前主体不符，整条历史不可读。目录范围不能读取正文，历史范围不能列举其他 Thread、直接读取事件、检查点或单独的 Item，也不能写入。只有通过前置核验后，内部投影回放才取得单个原 Thread 的读取谓词。

续页沿用[签名游标](src/sqlite/pagination-cursor.ts)，绑定原访问范围、Thread、投影版本、`throughSeq` 和上一页末项创建序号。同一窗口用检查点和后续事件重建已核验投影。晚到的助手补文、工具状态和新 Item 不混入旧窗口。使用现有迁移 27。

[签名双页验收](tests/acceptance/sidebar-thread-history.ts)可用 `bun run verify:harness:native:windows <Chromium> <扩展ID> --thread-list` 单独运行，先通过 `bun run build:harness:native:windows` 构建正式产物。验收库含两个 Profile、同毫秒跨页的根线程、归档、委派和两类管理线程。两个不同窗口的真实签名扩展侧栏各自保留一条已核验选择。检查消息帧、重连和重挂前后的数据库行数及 Host 退出后的资源释放。

[静态与 Cordis 双连接测试](tests/integration/native-workspace-tool-task-sqlite.test.ts)使用真实签名票和 WebSocket，在测试授权器处分别撤回观察或正文权限。观察撤权后的真实工作区提交只交付一次失效通知，正文权限仍可独立使用。正文被拒时也无法观察。恢复授权后同一连接可以重新绑定，原 Turn 和文件调用均只有一次。

`--thread-list-watch` 运行[签名目录双面板验收](tests/acceptance/sidebar-thread-list-watch.ts)。一侧观察两页和原选择，另一侧显式新建四个空根会话。核对并发提交、在途响应失效、断线恢复、排序、两条连接和零 Turn。目录观察本身不产生写入。

`--thread-history-watch` 运行[运行中根会话的签名双面板验收](tests/acceptance/sidebar-thread-history.ts)。显式接纳网页摘要后，先等两个面板建立观察，再允许受控模型提交委派提议。一个面板自动更新，另一面板暂缓快照响应并断线，重新签名后核对同一条审批记录。每面板一条连接，观察只使用握手、订阅和只读查询，审批仍待处理。

同一命令改用 `--thread-history` 可运行[历史正文双窗口验收](tests/acceptance/sidebar-thread-transcript.ts)。[夹具](tests/fixtures/thread-transcript.ts)通过持久化接纳事实和 Core 投影生成已结束的两条对话。两窗口各读独立会话的首批 8 条，其中一个窗口再取续页 1 条，覆盖七类公开 Item、断线、重挂和旧响应隔离。验收前后核对 23 个 Thread、47 条事件和 2 个已结束 Turn，不增加模型尝试或工具执行。

列表在 SQL 内绑定 Profile 和显式 Thread 范围，默认只列出未归档的顶层 Thread。可选 `query` 按区分大小写的字面子串匹配标题、用户消息的各文本块及助手消息正文。搜索关联同一 Profile 和 Thread 的当前 Item 投影，并限制在该 Thread 的投影水位内。筛选后按 `updated_at DESC, thread_id ASC` 取页，多取一行判断是否还有下一页。每页读取各自事务里的当前列表，Thread 活动可改变后续分页顺序。 [SQLite JSON 函数](https://www.sqlite.org/json1.html#the_json_extract_function) · [SQLite instr](https://www.sqlite.org/lang_corefunc.html#instr)

`createSqliteThreadListCursor()` 由 Storage 实例持有，并由读写视图共用。游标使用 HMAC-SHA256 签名，正文只保存版本、有效期及排序位置，签名同时绑定 Host、主体、授权引用与策略版本、实际解析范围和筛选条件。每次续读重新核验当前授权，页大小可以调整。有效期为第一页起 15 分钟，使用实例内单调时钟。重开 Storage 会生成新签名密钥，列表需要从第一页重新读取。 [Node.js Crypto](https://nodejs.org/api/crypto.html)

### Turn 仓储

`createSqliteTurnReader()` 用授权 Profile、Thread 和 Turn 复合键读取记录，通过同一条 SQL 关联所属 Thread 的投影水位。复用 `TurnSnapshotSchema` 校验边界，并核对 JSON 与 Thread、Turn、接纳请求键、接纳序号及状态列一致。写事务在保存相应 Thread 投影后可读取本次暂存的 Turn 快照。

`createSqliteTurnRepository()` 复用读实现。`insert()` 接受 created Turn，并在同事务核对该 Profile/Thread 的 `turn/created` 事实、索引和完整接纳数据。`save()` 按预期旧状态更新状态列及 JSON，保留接纳请求键、接纳序号、Driver 和创建时间，终态记录保持只读。现有部分唯一索引在 `cancelling` 时仍占用活跃槽位。状态迁移由 Core 投影器决定，接纳记录、后续事件和 Thread 槽位的最终一致性由提交检查处理。

### Item 仓储

`createSqliteItemReader()` 按授权 Profile、Thread 和 Item 复合键读取当前快照，核对 JSON 与归属、可空 Turn 及两个序号列。写视图复用点查。插入时，有 Turn 的 Item 须关联同一范围内先接纳的 Turn，已有外键负责保护记录引用。更新时比较旧 `lastSeq`，只推进 `last_seq` 和投影 JSON，保留创建序号、时间及原 Turn。

插入和更新从同一个事件仓储的 `appendedEvents()` 取得本事务事实。插入从匹配的 `item/created` 开始，更新从已保存的 `lastSeq` 开始。仓储用注入的 `projectItemEvent` 将目标 Item 的事实依次投影到待写边界，核对结果与待写快照一致。一个写回调可合并多个 Item 事实，期间允许穿插同 Thread 的其他事实。UTF-16 偏移与累积文本、完整快照替换和载荷绑定都沿用 Core 的规则。独立的历史查询提供 `items.history`，跨仓储完整性由提交检查处理。

### 普通文本对话的原接纳与历史归属

[SQLite 接纳仓储](src/sqlite/repositories/admission-repository.ts)在事务范围内核对根 Thread、Profile、固定 Agent 及现有 Turn。除初始空会话外，须有持久 Turn，且每一轮能按原请求键关联同一主体的根接纳。缺失记录、错误执行或异主体均不允许将这段历史交给模型。复用 `harness_threads`、`harness_turns` 和 `harness_admissions`，未另建正文副本，迁移仍为 27。

[真实 SQLite 双装配](tests/integration/native-chat-turn-sqlite.test.ts)核对同键并发、异键同水位竞争、断线补查、混合路由及重启。两轮原文各 4096 字节，其中一轮 JSON 编码正好 6144 字节，原历史跨帧重组后逐字核对。[签名双面板](tests/acceptance/sidebar-chat-submit.ts)通过 `--thread-chat` 或 Windows 默认产品验收运行，直接比对三次接纳、三次模型回复及零工具执行。

### 接纳仓储

`createSqliteAdmissionReader()` 以当前授权的 Profile、Thread 和 `clientRequestId` 点查 `PersistedTurnAdmission`，核对记录、复合键和原 Turn 的接纳序号。授权范围内没有记录时返回 `null`。原始完整请求、`created` 凭据、配置、预算及历史主体和 Host 随记录返回。Core 根据完整请求决定重放或冲突，当前 Turn 可以继续推进。

`createSqliteAdmissionRepository()` 复用点查。公共根 Turn 目前支持 `native-loop` 和 `acp`。插入会核对本次持久写范围的主体和 Host、Thread 来源与 Agent/Driver 绑定、请求预算与有效额度，以及截止时间与接纳时间的关系。持久上下文只接受契约字段，执行授权保存为历史关联。读写均使用协议 JSON 校验及固定字段检查，活动句柄和额外配置字段会被拒绝。

仓储从同一事务的追加批次核对指定序号的 `turn/created` 及携带完整有序输入的 `item/created`。Core 先保存对应 Turn 和 Item，再在更新 Thread 水位前插入接纳记录。SQL 一次性核对这两个投影行，并用现有复合主键插入记录。重复插入或关联失败会使事务回滚。全部受影响 Thread 的最终投影与槽位检查由提交校验负责。

Native Loop 的接纳 JSON 可保存出站 MCP 的 Server、连接、目录版本与精确注册引用。沿用迁移 11。联调使用独立只读 SQLite 连接在实际 HTTP 请求中核对原接纳与已核销的工具占用，以及实际远端参数与原 intent。 [双装配](tests/integration/mcp-client-sqlite.test.ts)

可选的专家目录绑定保存于原接纳 JSON。只读工具的账本资源引用与接纳中的专家版本一致，双装配使用独立 SQLite 连接查验。 [专家联调](tests/integration/expert-catalog-sqlite.test.ts)

可选 `configuration.preset` 与 Agent、模型精确引用共用原接纳 JSON 和事务。读写解析严格检查引用字段与 Native Loop 驱动，旧记录省略字段继续可读。 [双装配联调](tests/integration/preset-sqlite.test.ts)

### 私有模型调用仓储

`modelAttempts.admit()` 核对真实活跃 Turn、原 Host、主体、授权和执行实例。普通 step 还核对接纳时固定的模型。请求以 Profile、Thread、Turn、逻辑请求 ID 和 attempt 为键。重试须沿用同一配置、输入及用途，按前次已结算记录顺序递增。重复请求或已有在途、可进入历史的同一步请求返回 false。Core 只在首次写入确认提交后派发。 [模型账本](../core/README.md#sqlite-模型调用账本与内部历史)

同一写事务按 Profile 与原接纳的 `accountId` 核对 `maxModelAttempts`、`maxInputTokens` 和 `maxOutputTokens`。普通步骤、重试和辅助摘要各占一次，输入按完整计量上界预留，输出按已准备配置的 `maxOutputTokens` 预留。每个维度用已结算的已知用量替换预留，缺失用量沿用该维度的预留。旧记录缺少输入预留且实际输入未知时，账户内的有限输入预算拒绝新接纳。 [仓储](src/sqlite/repositories/model-attempt-repository.ts)

`remainingBudget(execution)` 用同一扣减规则读取活跃执行的余额，供 Context 组装收紧输入和输出上限。查询先核对原 Host、主体、执行实例及授权，且可与有效历史共用一次读事务。模型接纳继续在写事务读取当前余额并检查新预留。 [普通模型步骤](../core/README.md#普通模型步骤)

`settle()` 只更新原 Host 所拥有且尚未结算的记录，保存监督状态和规范结果，包括部分输出、Provider 关联与累计 usage。取消后已观察结果仍可入账。原请求因硬退出或提交不明留下时，`settlement: null` 保留待核对事实。新 Host 在当前授权下可读取旧记录，通过原身份核对提交。

`history(threadId, maxRecords)` 在同一事务中读取已授权主体的原接纳输入、普通模型步骤与原执行工具反馈，并返回公共事件水位。辅助压缩 attempt 及已知 usage 保存在同一模型账本，按原身份点查。Core 使用第三个参数 `'effective'`。仓储按提交顺序解析检查点的覆盖关系，通过原始位置放置仍生效的摘要，并在输入、模型尝试和工具查询中排除已覆盖的记录。每个有效摘要计一条，未覆盖的原始记录逐条计数，总数超限时失败。 [仓储](src/sqlite/repositories/model-attempt-repository.ts) · [持久化端口](../core-api/src/ports/persistence.ts) · [Core 压缩](../core/README.md#core-上下文压缩)

上下文 Hook 的双装配测试在 FakeModel 实际进入时用独立 SQLite 连接读取 `harness_model_attempts.request_json`，逐字节对照请求。失败和取消用例核对模型与工具账本均为空。压缩测试核对普通步骤在检查点提交前后沿用同一批贡献。 [双装配](tests/integration/context-hooks-sqlite.test.ts) · [压缩重组](tests/integration/context-compaction-sqlite.test.ts)

模型准备 Hook 复用双装配夹具，通过独立连接核对进入模型执行时已提交的最终请求。失败、取消和适配器改写用例核对派发和账本写入为零。真实压缩回归验证摘要沿用自己的设置，普通步骤在摘要扣减后按新余额重新限制输出。 [模型准备双装配](tests/integration/model-prepare-hooks-sqlite.test.ts) · [真实压缩回归](tests/integration/context-compaction-sqlite.test.ts)

Skill 目录的版本与精确引用随原 `admission_json` 在接纳事务写入。独立连接读回原引用和工具核销状态，并核对工具结算与模型反馈。历史记录允许省略技能绑定。 [双装配 Skill 验收](tests/integration/skill-catalog-sqlite.test.ts)

目录换版联调在本地 HTTP 对端用独立连接关联 `harness_admissions`、`harness_turns` 和未结算的 `harness_model_attempts`。测试逐笔比对接纳模型、attempt 模型、HTTP 端点路径和请求体模型。 [换版与撤权测试](tests/integration/model-catalog-sqlite.test.ts)

DeepSeek 联调的本地 HTTP/SSE 对端收到请求时，用独立连接读取 `harness_model_attempts`，确认该步请求已提交且结算仍为空。回归验证分片工具参数进入原 Executor，原调用 ID 对应的反馈进入下一请求，已知用量与 Provider 请求 ID 随结算保存。SQLite 回滚零 HTTP，截断或派发前撤权零工具，取消后等待原连接退出。 [双装配验收](tests/integration/deepseek-provider-sqlite.test.ts)

### Turn 提交后通知的 SQLite 验收

静态和 Cordis 各运行四个场景。回调从独立只读连接按 Profile、Thread、Turn 和 seq 联查 `harness_events`、`harness_turns`，核对 eventId、完整事件和 Turn 投影。故障用例在更新 running 投影时用 SQLite 触发器中止事务，开始事件和通知均为零，随后提交的中断终态可见。另覆盖等待恢复、历史读取、观察满槽、取消，以及限时关闭前后的 `harness_host_ownership.host_epoch`。本批沿用迁移 11。 [双装配用例](tests/integration/turn-hooks-sqlite.test.ts) · [提交确认故障注入](../core/tests/runtime/turn-controller.test.ts)

Windows 两种 exe 共用上述独立连接断言。父进程另核对批准前派发占用为零、完成后为两条，子进程在关闭时报告一次观察回执。验证器将回执和正式 Client 读回的终态 eventId、seq、状态逐项匹配，再核对 SQLite 写入资格经过释放并由后继 owner 取得。 [提交可见性夹具](tests/fixtures/committed-turn.ts) · [独立进程验收](tests/acceptance/verify-host.ts)

### 私有上下文压缩检查点

统一读写视图的 `contextCompactions` 复用 `ContextCompactionCheckpoint`，权限由当前 Profile、主体和 Thread 范围约束。`insert(checkpoint)` 在写事务中核对当前历史投影版本和实际事件水位，并以外键关联原边界事实。身份重复、来源版本已使用或事件水位过期时返回 `false`，成功时返回 `true` 表示已暂存。原历史 revision 及覆盖单元仍须由 Core 在同一写事务中复核。 [仓储](src/sqlite/repositories/context-compaction-repository.ts) · [持久化端口](../core-api/src/ports/persistence.ts)

收到未确认提交结果时，用 `read({ compactionId, revision, source })` 在独立读事务中核对原 ID、检查点 revision 和完整来源边界。授权范围内无同一记录时返回 `null`。`list(threadId, maxRecords)` 按持久写入顺序提供完整检查点，同水位的多条记录保持这个顺序，超限拒绝返回截断历史。读面会校验原事件事实、完整摘要 digest、检查点 revision 和索引列的一致性。旧 Host 的已提交记录可由当前授权的同一主体读取。仓储只写私有检查点，原公共事件及模型账本继续保留。

### 私有工具调用仓储

`toolInvocations.readTask` 与 Workflow 工具交接共用按 Profile、主体、Thread 和 Turn 定位的读取器。返回同一读视图内最多两条原记录及核销标记，供工作区预览核对唯一性。 [既有查询](src/sqlite/repositories/tool-invocation-repository.ts)

`toolInvocations.admit(initial)` 由当前 Host 写事务执行。已授权的写范围提供 Profile 和主体。Turn 来源由复合外键锁定真实 Thread/Turn。仓储保存原 Host、调用来源、执行实例、Item 引用、固定工具注册、快照版本及时间。三种来源都接纳 `prepared` 快照，`intent` 与 `authorization` 均为 `null`。首次插入返回 `true`，写入以外层事务确认提交为准。重复 `invocationId` 返回 `false` 并保留原记录，由调用方选择回滚接纳事务。

`toolInvocations.read(invocationId)` 在 SQL 内限定当前 Profile、主体和授权 Thread。范围内无匹配行时返回 `null`，命中的记录会核对 JSON 与调用及 Turn 索引。当前授权可读取旧 Host 保留的记录。`advance` 比较原快照与版本，核对固定 intent 和实际授权，再推进派发或终态。`claim` 对运行中的原 Turn 一次性记录排他占用，随后才进入执行边界。输出无法规范化时，按原 `invocationId` 和快照版本另存效果证据，后续阶段推进保留该证据。

`withinDispatchBudget(snapshot)` 在同一写事务内核对本次暂存占用与完整快照，再按 Profile 和原预算账户检查 `maxToolCalls`。查询只返回是否超额，计入已提交的历史占用和本次暂存占用。失败随原事务回滚。Turn 预算账户由 Boot 按原持久接纳记录核对。独立 MCP 的预算账户与限额由自己的授权来源核对。 [Boot 派发占用](../boot/README.md#派发占用核验)

### 私有审批仓储

`toolApprovals` 通过调用行绑定真实 Profile、主体、Thread、Turn 和原 Host。每次调用最多一条审批，保存完整原请求、公开事实的位置、固定 intent 版本和第一份决定。答复、撤回与对应事实同事务保存。授权推进时查询原决定、策略版本、intent 及有效期，消费记录与授权快照在同一事务提交。公共 Item 用于展示和历史读取。

启动恢复可在当前授权下核对旧 Host 的快照和占用。`authorized` 且已占用，或者已处于 `dispatched`，都保留原派发窗口的证据；已退出旧 Host 的记录可供核对，接管后的新 Host 无法取得原调用的派发占用。独立 MCP 的接管见下节。

### 无 Thread 的外部 MCP 私有审计

迁移 10 在原库重建工具调用及其两个引用表。来源、客户端、审计 ID 都从原快照生成，约束校验每一行。独立来源要求空 Thread/Turn、非空客户端和 Profile 内唯一的审计 ID。原 `invocationId`、占用、审批消费和按原版本保存的效果证据随事务迁移。v9 升级回归实际产生这些记录，注入非法来源后验证整笔回滚，修复后重开并核对原数据及外键。 [迁移 SQL](src/migrations/0010-external-mcp-audit.sql) · [迁移回归](tests/migrations.test.ts)

`readAudit({ clientId, auditId }, revision?)` 在已授权的 SQLite 读事务中核对 Profile、主体、客户端和审计引用。结果含原 Host、当前快照、证据版本及占用和效果。Host 取得下一代写入资格时，同事务将遗留的未占用调用标记为取消，已占用且结果未明的调用标记为 `indeterminate`。已记录进入工具的调用保留 `dispatched`，只有占用证据的调用标为 `unknown`。恢复后的默认查询沿用原效果版本，也可显式指定版本。 [授权点查](src/sqlite/repositories/tool-invocation-repository.ts) · [Host 接管](src/sqlite/host-ownership.ts)

本地上游核对与采用情况如下。

| 上游版本及源码 | 实际采用与差异 | 验证 |
| --- | --- | --- |
| Codex `67f0994b53` [apply_projection](../../../../../../codex/codex-rs/thread-store/src/local/thread_history.rs#L104)、[read_thread_state_audit_rows](../../../../../../codex/codex-rs/state/src/audit.rs#L22) | 直接沿用 Harness 账本已适配的定向冲突 SQL，重复 invocation 保留原行。上游只读审计枚举 Thread 元数据，本仓库在授权 SQL 内按原主体、客户端及审计 ID 点查。 | 重复 ID、跨客户端和普通 Thread 授权隔离 |
| Codex `67f0994b53` [streamable_http_401_challenge_is_a_tool_error_without_replay](../../../../../../codex/codex-rs/rmcp-client/tests/streamable_http_recovery.rs#L312) | 采用直接计数来验证工具没有重派的断言。这里的故障是本地 Host 硬退出，副作用计数保存在独立进程可见的文件中。 | 已占用和已进入工具两个中断窗口 |
| DeepSeek Harness `47f943859b` [SqliteKvUnit](../../../../../../deepseek-harness/packages/storage/storage-sqlite/src/unit.ts)、[appendBatch](../../../../../../deepseek-harness/packages/session/session-persistence-sqlite/src/index.ts#L284) | 参考整批失败回滚。上游依赖 node:sqlite KV 或 Session 事件，本仓库直接复用已有 Bun SQLite 迁移事务、Host 代次和外键检查。 | v9 正常升级与损坏来源回滚 |
| DeepSeek Harness `47f943859b` [callToolUncached / syncTools](../../../../../../deepseek-harness/packages/mcp/mcp-client/src/tools.ts#L65) | 上游负责通过 SDK 向远端派发并把工具登记到 Cordis。本次入站调用直接复用统一 ToolExecutor、Policy、注册表及排他占用，新增 Host 连接授权和私有审计查询。 | 同一用例跑静态与 Cordis，实际检查派发次数 |

在 browseros-agent 目录运行 `bun test packages/harness/storage/tests/integration/external-mcp-audit-sqlite.test.ts packages/harness/storage/tests/migrations.test.ts` 可复现双装配及迁移验收。 [双装配测试](tests/integration/external-mcp-audit-sqlite.test.ts)

### 本地委派事务与预算

产品 `delegate_agent` 的父流 `delegation/settled` 使用现有事件表与父子边。提交端按父 invocation 验证唯一性，以子流水位找到原 `turn/settled`，复核子身份、真实终态与错误。正常结果和恢复补记共用精确点查，提交确认丢失可定位同一原事件。 [仓储](src/sqlite/repositories/delegation-repository.ts) · [提交核验](src/sqlite/validate-commit.ts)

SQLite 迁移 11 建立 `harness_delegations`。Profile 与父 invocationId 唯一，子 Thread/Turn 有唯一反向定位。外键绑定父实际工具调用、原卡片、父创建委派事实，以及子 Turn 和子接纳。取得排他占用时同时保存原 authorized 版本。升级前的占用继续保留可核对的历史，只有迁移后带明确版本证据的占用可建立新委派。 [迁移 SQL](src/migrations/0011-local-delegations.sql) · [委派仓储](src/sqlite/repositories/delegation-repository.ts)

子接纳的有效额度作为同事务预留。账户计入全部已占用工具、持久模型尝试、模型步骤及 token 用量。活跃子任务仅额外占用未消费份额，子任务自身再按该子执行的实际用量核对本地额度。子进入终态时自动释放未用额度，已用量继续留在账户。模型等待结算时沿用原 token 预留。这一账本覆盖模型和工具相关消耗。时限和单层串行由接纳及 owner 限制，产品 artifact 计量随资源服务接入。 [预算核对](src/sqlite/repositories/delegation-budget.ts)

提交校验对照同一批父事件、卡片更新、子创建和接纳输入。父子使用各自日志水位。注入父工具卡事件故障后，已暂存的子接纳、额度、关联和两条流一起回滚。确认丢失用例在实际执行 SQLite COMMIT 后抛出确认异常，终止旧进程并重开数据库，按原父调用核对关联和两条流。 [提交校验](src/sqlite/validate-commit.ts) · [双装配验收](tests/integration/local-delegation-sqlite.test.ts)

| 已核对的上游源码 | 采用情况及对应测试 |
| --- | --- |
| Codex `67f0994b53` [spawn.rs](../../../../../../codex/codex-rs/core/src/agent/control/spawn.rs#L769) 与 [spawn_publication_tests.rs](../../../../../../codex/codex-rs/core/src/agent/control/spawn_publication_tests.rs#L195) | 参考父向查找和确认前后故障位置。Rust/Tokio 图写入独立于子接纳。本仓库沿用同一个 SQLite 写锁与原提交确认，测试在两个窗口分别检查整笔回滚及同一关联重放。 |
| DeepSeek Harness `47f943859b` [startInProcessRun](../../../../../../deepseek-harness/packages/subagent/subagent-in-process-driver/src/index.ts#L102) 与 [appendBatch](../../../../../../deepseek-harness/packages/session/session-persistence-sqlite/src/index.ts#L284) | 参考发布前取消与原子批次回滚。上游的事务保存单 Session 事件及 revision，本仓库直接复用 Bun SQLite 事务、事件分配、投影器和提交校验，扩展到两条 Thread 日志和同一预算账户。 |

### 检查点仓储

`createSqliteCheckpointReader()` 在授权的 Profile 和 Thread 内，通过复合主键寻找指定投影版本、`through_seq` 不超过查询边界的最近检查点。边界可为 0，授权范围内没有匹配记录时返回 `null`。仓储对选中的单行核对 JSON、归属、索引版本和边界事实，记录失配或事实缺失时直接报错。

`createSqliteCheckpointRepository()` 通过同一事务保存当前配置的投影版本，外键要求目标事件边界真实存在。读写共用协议校验，核对公共快照的字段、Turn 接纳位置、活跃槽位、Item 创建顺序及其所属 Turn。相同复合键且内容一致的写入按幂等成功处理，内容冲突使事务回滚。历史边界仍可保存和读取该时点的 Item 内容。提交检查用 Core 投影器核对每个本次写入的检查点。

| 数据 | 首期约束目标 |
| --- | --- |
| Thread 事件 | 同 Thread 序号唯一、事件身份唯一、事实只追加 |
| Thread 投影 | 公共水位、归属及活跃槽位与事实一致 |
| Turn 投影 | 归属正确、状态比较更新、同 Thread 至多一个非终态 Turn |
| Item 投影 | 创建序号、lastSeq、来源绑定及对应事实一致 |
| 接纳记录 | Profile + Thread + clientRequestId 唯一且不可覆盖 |
| 私有工具调用 | invocationId 全库唯一，按当前 Profile、主体和 Thread 范围授权点查 |
| 私有审批 | 每调用一个原审批，决定不可覆盖，批准和授权同事务消费 |
| 公共检查点 | 按 Profile、Thread、投影版本及边界定位，冲突内容不能覆盖 |
| 私有压缩检查点 | 按 Profile、Thread 和主体隔离，固定 ID 与来源版本各自唯一 |
| Host 写入资格 | 当前 owner 可写，旧 Host 不能继续写入 |

### 提交一致性检查

`createSqliteCommitValidator()` 在每个目标 Thread 首次写入前核对 Thread 水位与日志头。仓储在修改行或追加相关事件前登记首次观察到的 Turn/Item 原值。提交时以同一连接核对实际事件批次，用既有 `projectEvent` 演算这些行，逐项比较新状态。SQL 复合键及唯一索引约束整个 Thread 的 Turn、Item 和领域身份。每个新增 `turn/created` 都须有对应的持久接纳记录和同批用户输入，并通过接纳仓储已有的身份、配置及期限关联校验。

同批写入的检查点逐一与对应事件水位的公共投影比较。早于写入前水位的检查点共用一次按页读取的前缀回放，普通写入只回放新增事实。任一核对失败由事务协调器回滚。提交成功才向 Core 返回通过校验的事件，保留多个 Thread 交错追加的原顺序。

提交校验以同一权限范围读取已推进的私有工具和审批记录，核对工具卡片的调用、状态和摘要绑定，以及审批事实、序号、凭据和卡片状态。

### 完整公共检查点的间隔与保留

Core 创建 Thread 时保存第一份完整检查点。此后同一 Profile、Thread 和投影版本每累计 32 条事件保存一份，仅保留最近 3 份。跨间隔的事务使用准确的中间事件水位，每个检查点的写入、校验与轮转随原事务一起提交或回滚。普通写入按行核验，抵达间隔或显式写入完整检查点的事务才读取整线程。手动写入的同版本检查点也参与轮转。 [生成与核验](src/sqlite/validate-commit.ts) · [检查点仓储](src/sqlite/repositories/checkpoint-repository.ts)

在自动检查点覆盖的保留区间内，从最近检查点到目标最多回放 31 条事件。早于最老保留点的历史查询继续从事件开头重建，原始事件全部保留。迁移 9 对已有公共检查点按相同范围和版本保留最近 3 份，私有模型压缩摘要使用独立的表和读取规则。 [迁移 9](src/migrations/0009-projection-indexes.sql) · [升级回归](tests/migrations.test.ts)

这里复用本项目的事件投影器、授权事务和检查点表。Codex 的 Rollout 策略负责选择持久记录，DeepSeek 的 Session 策略负责在模型或工具派发前刷新日志，两者的持久化单位均与本项目的 SQLite 公共投影不同。本次沿用原事件的耐久边界，在本地仓储实现按序号保存完整快照。 [Codex 持久策略](../../../../../../codex/codex-rs/rollout/src/policy.rs) · [DeepSeek Session 策略](../../../../../../deepseek-harness/packages/session/session-checkpoint-policy/src/index.ts)

Native Loop 通过 Controller 将正文分段提交。真实文件库与 WebSocket 组合验证首段事件在模型结算前可见，分片重连后的事件和历史 Item 正文一致。 [组合测试](tests/integration/native-loop-sqlite.test.ts)

事件写事务确认提交后按 Profile 和 Thread 唤醒对应订阅，同一事务的同 Thread 事实共用一次提示。提交确认丢失且事务已退出时也可发出提示，订阅重新授权并回读原事件表。 [事务协调](src/sqlite/unit-of-work.ts)

## 固定边界历史查询

`createSqliteHistoryQuery()` 实现 `items.history()`。它在同一授权事务快照内读取 Thread，首屏使用显式 `throughSeq` 或当前投影水位。续页从游标恢复原水位，显式边界须与其一致。已有 Thread 的零水位返回空历史，目标缺失或边界超过当前水位时明确失败。

历史读面选取不晚于目标水位的同版本最近检查点，读取并验证其锚点事实，再用 Core 的 `projectEvent` 回放到固定上界。缺少匹配检查点时从保留的事实前缀重建。读面与提交检查共用同一事件窗口和投影输出校验，明确拒绝锚点或后缀缺失、事件格式不支持、投影边界或归属失配。查询全程只读，分页基于该时点重建的 Item 内容。

回复按 `createdSeq` 升序分段，后续页从上一页末项之后开始。续页位置已不可读时明确失败。每页以 `maxPageSize` 为上限，允许在续页时调整。读写视图共享实例内的 `createSqliteHistoryCursor()`，HMAC-SHA256 绑定查询类型、Thread、当前 Host/主体、授权引用和策略版本、实际解析范围及投影版本，正文保存游标版本、有效期、固定 `throughSeq` 和末项创建序号。续读重新解析当前授权并沿用首屏起 15 分钟有效期。重开实例后由首屏签发新游标。

## Goal 仓储

同一写事务接纳 Goal、首条 Goal 事件和唯一 Agent Job。原 Job 事件推进时按 Goal ID、预期 revision 与相邻 Job 水位更新快照和 Goal 事件。已完成的原 Turn 复用 Workflow 的助手 Item 查询与工具效果核对。版本化记录同时保存原 Job 事件、Turn 与 Item 水位。 [Goal 仓储](src/sqlite/repositories/goal-repository.ts)

## Plan 仓储

Plan 保存原创建请求、当前草稿和独立领域事件。确认时核对同一授权范围内的预期 revision、新接纳的单节点 Workflow 和原节点输入。确认键与原 WorkflowRun 外键固定执行关联。运行中进度从原 Job 与 Turn 读取。 [Plan 仓储](src/sqlite/repositories/plan-repository.ts)

## 版本与迁移

数据库迁移版本、事件 schemaVersion、Core projectorVersion 和分页游标版本分别管理。`manifest.ts` 将版本 1 至 28 的 SQL 作为文本内联到 Bun 构建产物。清单从 1 起按顺序对应 `user_version`，新版本追加在末尾。SQL 用 `--> statement-breakpoint` 分隔语句，每段包含一条 SQL。事务控制和文件标记由迁移器统一执行。

`migrateSqliteStorage` 要求连接已启用外键且没有活动事务。它先以 `BEGIN IMMEDIATE` 取得写锁，再检查文件头。版本 0 只接受应用标记为 0 且没有 Schema 对象的数据库。已建库要求 `application_id` 等于 `0x47485354`，当前版本直接通过，超出支持范围的版本明确失败。待应用的 SQL、首次应用标记和目标版本在同一事务提交。执行或提交失败时回滚仍活动的迁移事务，若回滚也失败，则一并抛出两种异常。连接由调用方持有，迁移失败的连接不能发布到 Core。

版本 1 建立 Thread、事件、Turn、Item、接纳记录和检查点六张 STRICT 表。联合键将归属限定为 Profile 与 Thread，部分唯一索引限制单个活跃 Turn，创建中和取消中的 Turn 都占用槽位。数据库保存查询和比较更新所需的列，以及各契约对应的 JSON 对象。后续仓储负责校验完整 DTO、确认 JSON 与索引列一致、维持事件只追加与接纳不可覆盖。版本 2 保留这些表并追加 Host 资格表。

版本 3 追加 `harness_tool_invocations` STRICT 表，以 `invocation_id` 为主键，并引用所属 Turn 的复合键。升级保留原有表和 Host 资格。

版本 4 给工具调用追加派发占用，并创建 `harness_tool_approvals` 和 `harness_tool_observations`。已有版本 3 调用的占用初始值为 0。

版本 5 用部分表达式索引覆盖已占用调用的 Profile 和预算账户，升级后既有占用按原 intent 纳入查询。

版本 6 追加 `harness_model_attempts` STRICT 表，按复合键引用原 Turn，并为私有 attempt 和模型来源工具调用建立历史读取索引。升级保留原数据，已有公共摘要继续作为公共投影，私有模型表从新写入开始记录。

版本 7 追加 `harness_context_compactions` STRICT 表。复合外键绑定原事件水位，两个唯一键保护原检查点身份及已使用的来源版本。按提交事务内的写入序号读取，支持同一公开水位下的连续压缩。升级保留原模型账本和历史事实。 [迁移 7](src/migrations/0007-context-compactions.sql)

版本 8 在原模型尝试表增加可空的输入上界，并按 Profile 和预算账户索引原接纳记录。已有模型请求和结算继续用于预算查询。 [迁移 8](src/migrations/0008-model-attempt-budget.sql)

版本 21 增加 `harness_goals` 和 `harness_goal_events`。复合外键固定归属、原 Job、事件水位和 Turn。原 v20 Job 与 Workflow 记录保留。 [迁移 21](src/migrations/0021-goals.sql)

版本 22 增加 `harness_plans` 和 `harness_plan_events`，以复合外键固定确认使用的原 Workflow。 [迁移 22](src/migrations/0022-plans.sql)

版本 23 增加 `harness_questions` 和 `harness_question_events`，以复合外键固定原工具调用。待答与终态事实各自和对应的事件同事务提交。冷启动结算通过原 Turn 关闭待答项，已答复的记录保留原凭据。 [迁移 23](src/migrations/0023-questions.sql) · [问答仓储](src/sqlite/repositories/question-repository.ts)

[版本 24](src/migrations/0024-expert-settings.sql) 新增 `harness_expert_settings`。主键为 Profile、主体、专家 ID 和原配置版本，值仅为启用位和正安全整数版本。未设置时默认启用、版本为 0。[设置仓储](src/sqlite/repositories/expert-settings-repository.ts) 只在专用 `expert-settings` 范围可用。首次禁用以唯一键插入，后续按原状态和版本条件更新，冲突时不写入。网络请求和目录发布均在写事务之外。表内没有路由、Card、凭据、发现批次或 Turn 事实。

[版本 25](src/migrations/0025-expert-registrations.sql) 新增 `harness_expert_registrations`。[注册仓储](src/sqlite/repositories/expert-registration-repository.ts) 仅在 `expert-registration` 范围提供。每个 Profile 和主体内，专家 ID 与可信配置版本组成主键，原请求和前驱批次各自唯一。只插入配置摘要、原始标识与后继批次，冲突不覆盖。摘要绑定可信路由、认证方式和凭据引用，不含凭据材料。表内没有原始 URL、Card、任务或模型权限。启停仍从版本 24 的独立行恢复。

[版本 26](src/migrations/0026-expert-unregistrations.sql) 增加 `harness_expert_unregistrations`。升级不改动原活动行。专有的 `expert-unregistration` 范围只允许按原移除请求核对，或在同一写事务中归档和移除。[仓储](src/sqlite/repositories/expert-registration-repository.ts)按 Profile、主体、配置版本与摘要、原注册 ID 和实际启停版本执行 `INSERT … SELECT`。归档成功后删除同代活动行及其启停行，任一条件不符均不提交。归档保留注册和移除各自的请求、前驱与后继，原注册请求键不能复用。

启动恢复只查活动注册。按原请求查注册回执时还可读取归档。重新注册需要新请求和批次，启停版本从 0 开始。回执和配置摘要不提供专家执行权，移除不改写 Turn、审批、凭据或工具历史。

[版本 27](src/migrations/0027-expert-config-changes.sql) 追加 `harness_expert_config_changes`。升级保留原注册、归档和已禁用的设置。每条回执绑定 Profile、主体、原注册、原版本与目标版本及两端私有摘要、启停修订、请求和前后批次。请求、前驱和后继批次分别去重，同代注册同一版本只能作为一次来源或一次目标。表中没有地址、凭据材料或 Card。

[版本 28](src/migrations/0028-context-evidence.sql) 在 `harness_model_attempts` 增加可空的 `context_evidence_json`。原行保留为空。只有新尝试随预算事务写入组装时脱敏统计，不从现行配置推测历史。升级失败时版本与 DDL 一同回滚。

[换版仓储](src/sqlite/repositories/expert-config-change-repository.ts)在 `expert-config-change` 范围按请求读取，写事务从原注册沿提交顺序核对有效配置，拒绝回环、越界、旧版本、禁用状态和覆盖目标设置。提交时原子追加证明、迁移已有启用行并保留启停修订。默认启用不创建设置行。[注册与移除](src/sqlite/repositories/expert-registration-repository.ts)分别保留初始版本和移除时的有效版本语义。移除只清除有效设置，重新注册以新身份从初始配置开始。历史链独立保留。

事件存储和各仓储复用已有 DTO、Schema 和持久记录契约，分别校验 SQL 行、持久格式及索引一致性。不得序列化 AbortSignal、事务句柄、服务对象、活动资源或原生 grants，也不借通用 JSON 字段绕过类型化仓储。

## 复用依据

- 私有压缩仓储直接复用 `contextCompactions` 所在的 SQLite 读写视图、范围绑定、事务上下文和事件日志头查询。通过 `@browseros/harness-context/data` 复用检查点解析、JSON 捕获、摘要 digest 及原 revision 编码。DeepSeek Harness `47f943859b` 的 `appendBatch()` 和 `readPrefix()` 在 `node:sqlite` 事务中批量保存并按序读取 Session 事实，检查点来源与同一压缩身份匹配。Codex `67f0994b53` 保存带完整替换历史的 Rust rollout 检查点，并按顺序重放后缀。本仓储沿用有序持久记录及原身份关联，使用现有 Bun 事务和私有覆盖记录。 [DeepSeek 事务](../../../../../../deepseek-harness/packages/session/session-persistence-sqlite/src/index.ts#L284) · [DeepSeek 检查点核对](../../../../../../deepseek-harness/packages/compaction/compaction/src/invariant.ts#L57) · [Codex 写入](../../../../../../codex/codex-rs/core/src/session/mod.rs#L4631) · [Codex 重放](../../../../../../codex/codex-rs/core/src/session/rollout_reconstruction.rs#L508)

- 私有模型仓储直接复用统一事务、授权绑定、原接纳和工具账本解码，以及与 Core 共用的模型请求/结果结构校验。Codex 在 `turn.rs` 采样收尾同时保留模型请求状态、Provider 响应和已观察用量，依赖 Rust Session 和采样 Hook。DeepSeek Harness 的 `appendBatch` / `readPrefix` 使用 `node:sqlite`、SessionEvent 与 Cordis 协调器，`agent.ts` 将完整助手消息和用量追加到会话日志。这里采用原尝试关联和同一事务读边界，写入沿用既有 Bun SQLite 统一事务与类型化仓储。 [Codex 采样收尾](../../../../../../codex/codex-rs/core/src/session/turn.rs#L3537) · [DeepSeek SQLite 读写](../../../../../../deepseek-harness/packages/session/session-persistence-sqlite/src/index.ts#L245) · [DeepSeek 模型用量](../../../../../../deepseek-harness/packages/core/agent-loop/src/agent.ts#L379)

- Codex 的 `InvocationReservation::reserve()` 在原 Turn 的调用 ID 上先排他预留，退出后释放进程内登记。本项目采用先占用后执行的顺序，改为 SQLite 的全库原调用条件更新，并保留占用供重启核对。DeepSeek 的 `ApprovalService.request()` 在打开的 Turn 中分别追加请求和决定；本项目直接复用自己的事务、投影器和协议 Schema，并增设权威消费记录，审批等待位于事务之外。 [Codex 占用](../../../../../../codex/codex-rs/core/src/agent/host/invocation.rs) · [DeepSeek 审批](../../../../../../deepseek-harness/packages/interaction/user-approval/src/index.ts)
- 工具接纳直接复用现有事务、Host 写入资格和范围绑定，以及 core-api 的工具快照、protocol 的 JSON 和 Thread 来源 Schema。Codex（`67f0994b53`）的 `apply_projection()` 对实时 Item 使用定向 `ON CONFLICT ... DO NOTHING`，这里将 SQL 冲突目标改为全库唯一的 `invocation_id`，并将零行写入报告为接纳冲突。Codex 的 `ExecutedToolCalls` 是进程内观测收集。DeepSeek（`47f943859b`）的 `SqliteKvUnit` 会更新已存在的值，`appendBatch()` 使用 `node:sqlite` 和 Session 事件事务，`ApprovalService.request()` 将请求和决定分别记录为 Session 事件。当前仓储沿用本项目的 Bun 单一事务和不可覆盖接纳语义。 [Codex SQL 投影](../../../../../../codex/codex-rs/thread-store/src/local/thread_history.rs) · [Codex 调用观测](../../../../../../codex/codex-rs/core/src/tools/executed_tool_calls.rs) · [DeepSeek KV](../../../../../../deepseek-harness/packages/storage/storage-sqlite/src/unit.ts) · [DeepSeek 批次提交](../../../../../../deepseek-harness/packages/session/session-persistence-sqlite/src/index.ts) · [DeepSeek 审批](../../../../../../deepseek-harness/packages/interaction/user-approval/src/index.ts)
- 集成测试调用现有 Core 门面、`createStartupRecovery()` 和 Storage 工厂，沿用 Core 装配测试的可控 Driver 流与退出屏障。Codex（`67f0994b`）的 `resume_thread_reopens_live_writer_and_appends_with_stale_sqlite_path` 核对重开前后的 rollout 内容，`apply_projection` 同事务更新投影行和位点。这里采用重开前后对照及事件前缀校验，将 Rust/sqlx 与 JSONL rollout 的断言适配为 Harness 的 SQLite 事实与投影。DeepSeek（`47f94385`）的 `crashAt()` 和 `crash-child.ts` 在就绪标记处强制终止子进程并读回持久记录。这里用 Bun stdout 和退出状态接替文件轮询及 execa，在 Windows 上执行相同的终止握手，边界改为 SQLite 提交前和 Core 收到确认前。 [Core 装配用例](../core/tests/create-harness-core.test.ts) · [Codex 重开用例](../../../../../../codex/codex-rs/thread-store/src/local/mod.rs) · [Codex 投影事务](../../../../../../codex/codex-rs/thread-store/src/local/thread_history.rs) · [DeepSeek 崩溃用例](../../../../../../deepseek-harness/packages/session/session-checkpoint-policy/tests/crash-recovery.e2e.ts) · [DeepSeek 子进程夹具](../../../../../../deepseek-harness/packages/session/session-checkpoint-policy/tests/fixtures/crash-child.ts)

- 工厂直接调用现有 Bun 连接、迁移、租用、Host 资格和事务协调器，从测试夹具提取仓储视图供两处共用。连接打开和配置沿用此前从 DeepSeek（`47f94385`）适配的代码。本次沿用 `SqliteStorageBackend.close()` 缓存关闭 Promise 的做法，将 KV unit 收尾适配为排空租约和按代次释放 Host。`PersistenceCoordinator` 的 Cordis 退出钩子提供先排空后关闭的顺序参考。Codex（`67f0994b`）的 `StateRuntime::init_inner` 在初始化失败时关闭已取得的 sqlx 池，`StateRuntime::close` 关闭各池及其工作线程。这里将按归属清理的原则用于单条 Bun 连接，新增工厂配置捕获和双重失败报告。 [共用视图](src/sqlite/repository-views.ts) · [DeepSeek SQLite 后端](../../../../../../deepseek-harness/packages/storage/storage-sqlite/src/index.ts) · [DeepSeek Session 协调器](../../../../../../deepseek-harness/packages/session/session-persistence/src/coordinator.ts) · [Codex StateRuntime](../../../../../../codex/codex-rs/state/src/runtime.rs)

连接层已提取 DeepSeek 的文件创建和打开流程。以下记录各实现的用途和接入状态。

- [持久化端口](../core-api/src/ports/persistence.ts)：现有类型和行为契约，后续实现直接满足该端口。
- [Core 统一投影器](../core/src/events/project-event.ts)：已有业务投影及关联校验，由工厂接受注入，用于提交检查和历史查询。
- [Core 投影事务辅助](../core/src/persistence/projection-transaction.ts)：已有检查点/后缀读取和投影保存的消费方式；Storage 保持兼容，不跨包深层导入该内部文件。
- [Core 历史服务](../core/src/history/history-service.ts)与[启动恢复](../core/src/recovery/startup-recovery.ts)：固定读取边界、取消和恢复的实际消费需求。
- 从 DeepSeek SQLite schema 的 `createDatabaseFile`、`openDatabase` 和 `configureDatabase` 提取文件准备、外键与日志配置及失败收尾，适配 `bun:sqlite` 并保留 MIT 声明。来源提交为 `47f943859bef60e4160492346772ded9b24f765a`。原模块的 KV 表、版本写入与单语句原子性服务于 KV unit，Harness 后续由专用迁移和跨记录事务承担。 [DeepSeek SQLite schema](../../../../../../deepseek-harness/packages/storage/storage-sqlite/src/schema.ts) · [KV unit](../../../../../../deepseek-harness/packages/storage/storage-sqlite/src/unit.ts)
- BrowserOS 服务端已使用同一个 Bun 驱动。它的数据库入口装配服务端专用 Drizzle 模型和迁移，Harness 仅复用运行时驱动。 [BrowserOS 数据库入口](../../../apps/server/src/lib/db/client.ts)
- 迁移层沿用 BrowserOS 的 Bun 文本导入和 Drizzle 的语句分隔标记，采用 DeepSeek Session SQLite 先取得写锁再核对文件身份的做法。DeepSeek 固定 Schema 和 Codex 的 Rust/sqlx 迁移器各自服务于原有数据库，本次实现专用迁移与六张 Harness 表。Codex 的编译嵌入方式可作参考，其允许未来版本的策略与本模块的版本约束不同。 [BrowserOS 文本导入](../../../apps/server/src/lib/agent-execution-log-html.ts) · [DeepSeek 迁移检查](../../../../../../deepseek-harness/packages/session/session-persistence-sqlite/src/schema.ts) · [Codex 迁移](../../../../../../codex/codex-rs/state/src/migrations.rs)
- 租用器复用现有 `SqliteConnection`、操作选项和容量契约。Core 控制邮箱用 Promise 尾链保留全部已接纳操作，DeepSeek 会话协调器按 Session 串行并在退出时排空尾链，Codex 将连接归还与关闭交给 Rust/sqlx 池。这里新增可立即删除单个等待者的 FIFO 和停机排空，借鉴这些模块的调度边界。 [Core 控制邮箱](../core/src/runtime/control-mailbox.ts) · [DeepSeek 排队取消](../../../../../../deepseek-harness/packages/session/session-persistence/src/preparations.ts) · [DeepSeek 会话协调器](../../../../../../deepseek-harness/packages/session/session-persistence/src/coordinator.ts) · [Codex 连接池](../../../../../../codex/codex-rs/state/src/sqlite/connection.rs)
- 访问范围复用 `PersistenceScope`、`StorageAccessResolver` 与协议 `JsonValueSchema`，沿用 Core 的跨 await 快照边界。DeepSeek Session 搜索和 Codex 队列按 Session 或 Thread 绑定查询值，各自的查询接口没有本项目的 Profile 授权契约。Storage 结合 BrowserOS 已有的 `json_each()` 用法，新增以 Profile 为首要约束的范围条件。 [Core 范围捕获](../core/src/access/service-boundary.ts) · [BrowserOS SQLite JSON 查询](../../../apps/server/src/lib/conversations/conversation-store.ts) · [DeepSeek Session 查询](../../../../../../deepseek-harness/packages/session-query/session-query-sqlite/src/query.ts) · [Codex 队列查询](../../../../../../codex/codex-rs/state/src/runtime/queued_items.rs)
- Host 资格复用现有迁移、连接与 `PersistenceScope`，沿用 Store 预编译语句控制事务的做法。DeepSeek 的文件占有工具和 Codex SQLite 维护 worker 都依赖独占文件锁，各自锁的生命周期与 Harness 写事务分离。本模块根据 Core 的隔离核验边界新增持久代次和事务内核对。 [Core 启动核验](../core/src/recovery/startup-recovery.ts) · [DeepSeek 文件锁](../../../../../../deepseek-harness/packages/util/atomic-write/src/index.ts) · [Codex SQLite 维护锁](../../../../../../codex/codex-rs/state/src/runtime/reclamation.rs)
- 事务上下文沿用 DeepSeek JSON unit 跟踪在途 Promise 和关闭时等待全部完成的做法。该 unit 按单次文件发布处理失败，Codex 的队列重排则在 Rust 内部借用 sqlx 事务。Harness 的仓储句柄会交给异步回调，因此单独实现句柄失效和跨仓储保留首个失败的逻辑。 [DeepSeek JSON unit](../../../../../../deepseek-harness/packages/storage/storage-json/src/unit.ts) · [Codex 队列重排](../../../../../../codex/codex-rs/state/src/runtime/queued_items.rs) · [Core 投影保存](../core/src/persistence/projection-transaction.ts)
- 事务协调直接实现 core-api 端口并组合已有 SQLite 模块。DeepSeek Session SQLite 的固定同步读写方法和 Codex 的 Rust/sqlx 事务用于参考开启与收尾顺序。Harness 用 Bun 跨异步回调持有租约，并按 Core 提交核对契约返回四种结果。 [DeepSeek Session SQLite](../../../../../../deepseek-harness/packages/session/session-persistence-sqlite/src/index.ts) · [Codex 队列重排](../../../../../../codex/codex-rs/state/src/runtime/queued_items.rs) · [Core 提交核对](../core/src/persistence/commit-reconciliation.ts)
- 事件仓储直接复用 core-api 的泛型追加端口、协议事件及事件页 Schema、SQLite 范围与事务上下文。DeepSeek Session SQLite 的按序号查找和批量追加用于参考 SQL 访问方式，其 JSON 快照实现允许执行 getter。Codex rollout 按 JSONL 字节偏移读取。Harness 采用 Profile/Thread 复合键、拒绝 getter 的协议校验及固定数字窗口，在现有迁移表上实现追加和分页。 [Core 投影事务](../core/src/persistence/projection-transaction.ts) · [DeepSeek Session SQLite](../../../../../../deepseek-harness/packages/session/session-persistence-sqlite/src/index.ts) · [DeepSeek JSON 快照](../../../../../../deepseek-harness/packages/core/session/src/json.ts) · [Codex rollout 读取](../../../../../../codex/codex-rs/rollout/src/seekable_reader.rs)
- Thread 仓储直接复用 core-api 的读写端口、Thread 和分页 Schema、SQLite 复合索引、范围绑定和事务上下文。Codex 在 Rust/sqlx 里按更新时间和 ID 续页并使用 `instr` 搜索，DeepSeek Session 查询将筛选条件绑定到 FTS5 游标。这里沿用它们的查询做法，以 Bun SQLite、Harness 的 Profile/Thread 授权及公开 Item 文本适配现有表。 [Core ThreadService](../core/src/runtime/thread-service.ts) · [Codex Thread 列表](../../../../../../codex/codex-rs/state/src/runtime/threads.rs) · [DeepSeek Session 查询](../../../../../../deepseek-harness/packages/session-query/session-query-sqlite/src/query.ts)
- Turn 仓储直接复用 core-api 端口、协议 `TurnSchema`、快照与接纳事实校验、终态判断及现有 SQLite 范围和事务上下文。Codex（`67f0994b`）的 `apply_change_set` 在 Rust/sqlx 中保护首次写入序号，并用旧状态条件更新历史投影。这里适配该 SQL 做法，改用 Profile/Thread/Turn 三元键及明确的 `expectedStatus`，将插入与更新交给不同端口。DeepSeek Harness（`47f94385`）的 `appendBatch` 持久化 Session 事件批次，`validateEvent` 检查数字 Turn 的开闭关系。其 Node SQLite 后端和 Cordis 事件校验依赖 Session 日志语义，作为同事务与生命周期边界的参考。 [Core Turn 投影器](../core/src/events/projectors/turn-projector.ts) · [Codex 历史写入](../../../../../../codex/codex-rs/thread-store/src/local/thread_history.rs) · [Codex Turn 定位](../../../../../../codex/codex-rs/thread-store/src/local/thread_history/turn_lookup.rs) · [DeepSeek SQLite 持久化](../../../../../../deepseek-harness/packages/session/session-persistence-sqlite/src/index.ts) · [DeepSeek Session 不变量](../../../../../../deepseek-harness/packages/core/session/src/invariant.ts)
- Item 仓储直接复用 Core 的 `projectItemEvent`、core-api 的 Item 端口、协议 Schema、事件仓储暂存批次及范围与事务封装。Codex（`67f0994b`）在 Rust/sqlx 中更新 Item 内容时保留首次 rollout 位置，本模块适配为 Profile/Thread/Item 复合键下按旧 `lastSeq` 更新。DeepSeek（`47f94385`）的 `packChunkRuns` 无损编码模型分块，`foldSurface` 按 Session 事件处理展示追加与替换。两者依赖 Session 的模型块、来源和替换标记，作为区分事实和投影的参考。 [Core Item 投影](../core/src/events/projectors/item-projector.ts) · [Codex Item 写入](../../../../../../codex/codex-rs/thread-store/src/local/thread_history.rs) · [DeepSeek chunk 编码](../../../../../../deepseek-harness/packages/core/session/src/chunk-rows.ts) · [DeepSeek surface 折叠](../../../../../../deepseek-harness/packages/core/session/src/surface.ts)
- 接纳仓储直接复用 `PersistedTurnAdmission`、协议 Schema、事务范围和已校验追加批次。有效预算沿用 Core 接纳解析的处理方式，从协议预算 Schema 取完整字段，校验非 `null` 值后保留显式空上限。Codex（`67f0994b`）的 Rust/sqlx 队列按 Thread 和队列位置管理可编辑、可删除的提交。这里适配其 `INSERT ... SELECT` 条件写入方式，用 Profile/Thread/请求复合键和已有 Turn、Item 行约束首次插入。DeepSeek（`47f94385`）的 `appendBatch` 依赖 `node:sqlite`、Cordis 与 Session 事件类型，负责追加日志并推进 Session revision。这里沿用其同事务持久化原则，由现有事务协调器提交接纳及投影，上游运行模块未移植。 [Core 接纳解析](../core/src/access/admission-resolver.ts) · [Core 接纳入口](../core/src/runtime/turn-admission.ts) · [Codex 持久队列](../../../../../../codex/codex-rs/state/src/runtime/queued_items.rs) · [Codex 队列表](../../../../../../codex/codex-rs/state/queue_migrations/0001_queued_items.sql) · [DeepSeek SQLite 批量追加](../../../../../../deepseek-harness/packages/session/session-persistence-sqlite/src/index.ts) · [DeepSeek 持久协调器](../../../../../../deepseek-harness/packages/session/session-persistence/src/coordinator.ts)
- 检查点直接复用 `ThreadProjectionCheckpoint`、公共 DTO 的严格 Schema、Turn 终态判定、范围与事务上下文。Codex（`67f0994b`）的 `apply_projection` 用 Rust/sqlx 在一个事务里保存投影和 rollout 字节位置、ordinal，并对已存在的实时 Item 用 `ON CONFLICT ... DO NOTHING`。这里适配该 SQL 写法，以 Profile、Thread、投影版本和事件边界组成键，冲突时比较两份已校验的公共快照。DeepSeek（`47f94385`）的 `readPrefix` 在 `node:sqlite` 事务内读 Session 元数据和事件行，`session-checkpoint-policy` 用 Cordis 钩子在执行副作用前刷盘，`compaction/checkpoint.ts` 标记替换模型消息的来源。这些模块依赖 Session 日志和模型上下文契约，采用其一致读取与持久化边界作为参考。 [Core 检查点消费](../core/src/persistence/projection-transaction.ts) · [Codex 投影事务](../../../../../../codex/codex-rs/thread-store/src/local/thread_history.rs) · [DeepSeek 前缀读取](../../../../../../deepseek-harness/packages/session/session-persistence-sqlite/src/index.ts) · [DeepSeek checkpoint 策略](../../../../../../deepseek-harness/packages/session/session-checkpoint-policy/src/index.ts) · [DeepSeek compaction 来源](../../../../../../deepseek-harness/packages/compaction/compaction/src/checkpoint.ts)
- 提交检查直接复用注入的 Core `projectEvent` 和现有 SQLite 事件窗口、仓储解码及接纳事实核对。把原读视图里的同步查询提取为共用函数，新增写入登记和事务末尾的跨仓储比对。Codex（`67f0994b`）的 `apply_projection` 在同一 Rust/sqlx 事务内核对旧 rollout 字节位置和 ordinal，再写入索引和新水位。本实现沿用其事务内比对前态的做法，使用同库的 Thread 事件序号与公共投影。DeepSeek（`47f94385`）的 `appendCore` 和 `appendBatch` 分别核对 Session 连续序号和提交批次，`validateEvent` 在 Cordis 的 `session/event` 发布前检查 Turn/Step 关联。这些运行模块依赖 JSONL rollout 或 Session 专用类型和生命周期，分别用于参考事务前态、连续性与发布时机。 [Core 投影](../core/src/events/project-event.ts) · [Codex 投影提交](../../../../../../codex/codex-rs/thread-store/src/local/thread_history.rs) · [DeepSeek 连续性校验](../../../../../../deepseek-harness/packages/session/session-persistence/src/coordinator.ts) · [DeepSeek 批量写入](../../../../../../deepseek-harness/packages/session/session-persistence-sqlite/src/index.ts) · [DeepSeek Session 不变量](../../../../../../deepseek-harness/packages/core/session/src/invariant.ts)
- 历史查询直接复用协议 Schema、Core `projectEvent`、现有检查点和事件读法，以及从 Thread 列表提取的签名编码。Codex（`67f0994b`）的 `page_item_rows` 和 `finish_page` 由 Rust/sqlx 按 rollout 分段和 ordinal 读取，以页末位置推进。这里适配其按创建位置续读的做法，以重建后 Item 的 `createdSeq` 绑定固定事件边界。DeepSeek（`47f94385`）的 `searchEvents` 使用绑定 Session 查询指纹及索引代次的 FTS5 OFFSET 游标，`loadStoredFrom` 按 Session 序号读取后缀并处理未收录的尾部。这些实现依赖可变搜索索引、Session 类型或 rollout 分段，作为范围绑定和顺序回放的参考。 [Core 历史入口](../core/src/history/history-service.ts) · [Codex Item 分页](../../../../../../codex/codex-rs/thread-store/src/local/thread_history/segment_paging.rs) · [Codex 游标](../../../../../../codex/codex-rs/thread-store/src/local/thread_history/read.rs) · [DeepSeek Session 搜索](../../../../../../deepseek-harness/packages/session-query/session-query-sqlite/src/index.ts) · [DeepSeek SQLite 后缀读取](../../../../../../deepseek-harness/packages/session/session-persistence-sqlite/src/index.ts)
- [DeepSeek Session SQLite](../../../../../../deepseek-harness/packages/session/session-persistence-sqlite/src/index.ts)：其 Cordis、Session 服务和 PersistenceCoordinator 依赖不适合直接作为本项目执行事实后端。
- Codex 的 Rust/sqlx 连接模块提供日志模式核对和 DELETE 日志使用 EXTRA 同步的参考。Harness 单连接采用显式日志配置及 WAL/FULL。 [Codex SQLite 连接](../../../../../../codex/codex-rs/state/src/sqlite/connection.rs)
- [实施方案](../../../GensideAI_Native_Harness_Implementation_V1.md)第 15、16 节：目标职责、复用约束和建设顺序参考，实际施工以当前源码及真实消费为准。

实施时逐项记录直接复用、提取适配和新增部分，以及无法直接接入的具体原因，不把设计借鉴记作运行代码复用。

## 实施顺序与验证

`bun run test:all` 纳入 Storage 测试。CI 的 `harness-storage` 套件由 Storage 或 Core 变更触发，与默认测试入口共用仓库的 Bun 测试执行器。CI 将运行结果写入该套件独立的 JUnit 报告。 [默认测试入口](../../../scripts/run-test-suite.ts) · [CI 套件选择](../../../ci/affected-suites.ts) · [Bun 测试执行器](../../../scripts/run-bun-test.ts)

1. 建立包配置、工厂窄契约和真实数据库打开/迁移/失败收尾。
2. 实现连接租用、可信范围、Host 写入隔离、事务上下文及 read/write 结果分类。
3. 实现事件存储、五类仓储和提交检查，验证同事务可见性及约束。
4. 实现固定边界历史分页和游标校验。
5. 连接真实 Core 与 SQLite，验证重开、独立进程退出及恢复。
6. 接入私有工具调用首次接纳和点查，验证版本 2 升级、全库唯一约束、权限隔离及重开。
7. 组合真实 PolicyService、Executor 和 SQLite，验证审批原凭据、授权事务回滚、派发占用、效果留存和跨进程核对。使用受控权威规则验证 Hook 变换、撤权和策略换版时工具零调用。
8. Boot 复用 SQLite 工厂并在 Core 排空后关闭数据库。真实装配用例验证等待启动检查或 Driver 工具退出时保留原写入资格。 [Boot 启停](../boot/README.md#core-启停装配)
9. 接入模型尝试账本。使用 FakeModel、真实 Core、SQLite 和统一 ToolExecutor 验证两次提交、并发保护、工具配对和历史重开。 [模型账本集成测试](tests/integration/model-attempt-sqlite.test.ts)

验证重点为真实数据库事务中的幂等/并发互斥、回调捕获错误后的完整回滚、句柄失效、跨 Profile/旧 Host 拒绝、固定历史边界、提交确认丢失后不重跑，以及关闭期间的在途排空。硬退出用例采用独立进程，不能只重建内存对象。

真实 Chromium 的工作区验收在不同签名扩展文档之间恢复待核对请求。验收进程使用独立 SQLite 连接检查未发出的请求为零 Turn，已经接纳的请求仍只有原工具派发，并核对 Host 退出后的写入资格交接。 [签名扩展验收](tests/acceptance/verify-chromium-native-ipc.ts)

跨页结果预览验收先完成一次原生读取，再改写测试文件。两个恢复入口都读取原结算，独立 SQLite 连接验证原工具只派发一次。 [跨页预览](tests/acceptance/verify-chromium-native-ipc.ts)

同时打开签名设置页的验收用一个发起页执行替换和撤销，接收页重新读取 Host 授予。SQLite 验证同一原 Turn 和派发，页面验收核对显示过的正文及迟到响应的清理。 [跨页授予验收](tests/acceptance/verify-chromium-native-ipc.ts)

同一设置页的断线验收关闭实际签名 WebSocket，检查已显示正文消失且旧授予和预览响应无法重新显示。显式换票后只读当前授予，预览仍需点击原结果。撤权后换票仍能看到原 Turn，SQLite 检查原工具派发只有一条。 [断线恢复验收](tests/acceptance/verify-chromium-native-ipc.ts)

Windows 编译验收支持 `--workspace-seeded`。测试在临时目录编译 Native Host 夹具，预置真实 NTFS 测试授予后，通过无界面 Chromium 和正式签名扩展验收断线、晚到正文、丢弃发起页撤销回执及原 SQLite 派发。 `--workspace` 使用实际系统文件夹选择器。 [验收入口](tests/acceptance/verify-native-host-product.ts)

正式产物验收在默认和显式启用固定模型两种启动方式下检查私有握手、SQLite writer 交接和零生成记录。启动配置错误在数据库创建前返回。真实 Chromium 启用场景还检查同一次启动的 Tab 授予与签名连接。 [产品验收](tests/acceptance/verify-native-host-product.ts)

单 Tab 的授予回执联调在静态与 Cordis 装配中核对请求 ID、主体、期限和重复请求。回执先于 Turn 接纳，从独立 SQLite 连接观察零 Turn，随后可信测试调用只在原授予上派发快照。正式 exe 的裸管道验收覆盖默认模式拒绝和开启后原回执。 [联调](tests/integration/native-browser-gateway-sqlite.test.ts) · [正式产物](tests/acceptance/verify-native-host-product.ts)

真实 Chromium 另用同装配的验收 exe 暂缓第一条授予回执。先导航选中的 Tab，检查原 API 调用报告授予不可用，再发起新授予并释放旧回执。新回执仍对应新授予，两个流程在授予阶段保持零 Turn 和零模型 attempt。 [迟到回执夹具](tests/acceptance/native-browser-grant-host.ts)

原 Tab 授予接纳使用同一 SQLite 接纳记录及迁移 23。静态与 Cordis 覆盖接纳准备期间重授、暂存写入后授予失效、同键并发、不同授予冲突，以及提交确认丢失后的原 Turn 收尾。Provider 走本地 SSE，快照沿用原审批及 Chromium Gateway。相同请求重查返回原回执，原始 `grantId` 不落盘。 [双装配联调](tests/integration/native-browser-turn-admission-sqlite.test.ts)

签名 Browser Turn 联调使用真实 loopback WebSocket。SQLite 提交后暂缓首条回执，另一条连接取得同一份接纳凭据。发起连接断开后零自动重派，撤回原授予后显式重送返回原回执。验收还核对跨 Profile 或失效授予零接纳、审批前零派发和 EOF 后写入资格接管。 [签名提交联调](tests/integration/native-browser-turn-control-sqlite.test.ts)

SQLite 读视图按 Profile、主体、Host 代和原 Turn 查询未派发、未决定、未关闭、未消费且未过期的工具审批。查询沿用已有调用索引和审批解码，最多返回两条候选。原接纳、Turn 及审批投影从同一快照读取。 [审批仓储](src/sqlite/repositories/approval-repository.ts)

Browser 回执核对复用按原调用点查的读视图。点查在当前授权范围内交付已持久决定或空值。双装配测试从公开签名连接核对原批准、已记录拒绝和空决定。 [签名联调](tests/integration/native-browser-turn-control-sqlite.test.ts)

签名拒绝通过原审批写事务持久化。静态与 Cordis 联调核对一次决定及其事件序号，同决定重送返回原凭据，不同决定冲突。独立 SQLite 读连接验证根 Turn 完成、原工具结算为 `approval-rejected`，审批消费、委派和派发均为零。 [签名联调](tests/integration/native-browser-turn-control-sqlite.test.ts)

原 Browser 根 Turn 的状态查询沿用签名审批读视图。双装配联调在批准后的原 AX 请求待回复时读取运行状态，撤权后换票读取终态，并与 SQLite 中原 Turn 及 Thread 水位核对。 [签名联调](tests/integration/native-browser-turn-control-sqlite.test.ts)

签名网页摘要在同一只读事务复用原审批记录、委派结算和工具账本。已完成助手文本点查沿用编排所用的查询，返回原 Item 身份、序号和正文。签名验收从独立 SQLite 连接核对这些字段，并验证拒绝与 AX 失败时父说明文本不会被当作网页摘要。 [Item 仓储](src/sqlite/repositories/item-repository.ts) · [签名联调](tests/integration/native-browser-turn-control-sqlite.test.ts)

写事务排空仓储操作并校验投影后，在执行 `COMMIT` 前同步检查调用方提供的授权。检查要求回滚时，撤销暂存写入并返回已物化的业务拒绝。只有原事务确认提交才返回持久决定和发布事实。 [事务协调](src/sqlite/unit-of-work.ts)

真实签名扩展页可挂载正式「网页摘要」卡片。验收切换前台 Tab 后提交原选中项，核对原 Tab 授予摘要、页面 Turn ID 与独立 SQLite 读取。另在 SQLite 接纳后丢弃回执并关闭套接字，检查原卡片和侧栏均有待核对入口。设置卡片卸载重挂后连续点击核对，只发送一次原接纳读取及一次快照查询。页面恢复原审批，侧栏同步清除原候选，批准前无快照派发。 [卡片验收](tests/acceptance/verify-chromium-native-ipc.ts)

`--workspace-subscription-budget` 使用同一签名连接按两种顺序启用授予提示和专用 Thread 事件。编译产品核对历史回补与精确退订，真实 Chromium 验证实时 Turn 结算、普通及跨 Profile 线程拒绝、第二条专用线程超额拒绝、撤权提示与预览失效。退订后复用原 Thread 名额；SQLite 核对原工具唯一派发及 EOF 后的写入资格交接。 [编译产品](tests/acceptance/verify-native-host-product.ts) · [真实签名连接](tests/acceptance/native-extension-page.ts)

`--workspace-turn-events` 在真实签名设置页暂缓接纳回执与 Thread 事件，先从 SQLite 核对原 Turn 已结算。卡片按原接纳水位订阅，事件暂缓期间接收原撤权提示并保持零定时查询。恢复交付后核对一条原 `turn/read`、原结算及一条精确退订。EOF 后检查唯一派发和后继 SQLite 写入资格。 [签名卡片验收](tests/acceptance/verify-chromium-native-ipc.ts)

<a id="browser-sidebar-submit"></a>

`--browser-sidebar-submit` 在 Windows 使用编译产品 Host、独立临时 Profile、签名侧栏和本地模型响应夹具。运行方式见 [Client UI 验证](../client-ui/README.md#验证)。[侧栏探针](../../../apps/app/tests/acceptance/workspace-progress.probe.tsx)直接挂载当前版本的页脚、进度和 Shell。设置页不提交任务。授权仍由 Chromium 检查用户手势和原主文档，产品连接使用原生一次性票据。

每个场景先检查无默认选页，选中标签页后关闭它，核对选择失效。再选中处于后台的网页，连续点击两次。对照原生授予的 Tab、签名连接上的建线程与提交参数、SQLite 中的请求键、回执和授予指纹。已接纳场景在批准前必须只有一条根任务，无委派或快照派发。

| 场景 | 核对内容 |
| --- | --- |
| 原文档导航 | 已显示待审批时导航，原按钮只复查状态。旧委派失效，未派发 AX。 |
| 接纳请求未送达 | 截断唯一请求。重挂并核对后仍为显式空值，用户确认移除前保留登记。移除后切换对话仍需重新选页。SQLite 中无 Turn、委派或工具调用，模型请求为零。 |
| 接纳响应丢失 | 暂扣 Host 已接纳的响应并断开连接。切换对话后丢弃迟到回复，原登记保留。再手动核对原回执及快照，沿原审批批准一次，核验唯一委派、AX 和原根摘要。 |
| 原页移除待核对记录 | 丢失响应后在原页先勾选再取消，重开确认须再次勾选。连续点击「确认移除」只移除本项。选页恢复为空，重挂不恢复该项。授权和业务请求均无新增。原接纳、指纹和待审批记录仍在 SQLite 中。 |
| 批准一次 | 按原回执打开进度，切换对话后重新查看。Shell 只记录一次决定，沿唯一委派核对 AX 与原根摘要。 |
| 拒绝 | 核对原拒绝决定，无子委派和快照派发。根任务结束后无可交付摘要。 |

两类丢失都对照最小会话记录与原授予 SHA-256。重挂只握手发现候选，暂扣查询响应再换对话，确认旧连接释放、旧回复不能结清记录。重新核对时不新增授权或重复提交。

[验收入口](tests/acceptance/verify-native-host-product.ts) · [授予与 SQLite 对照](tests/acceptance/verify-chromium-native-ipc.ts) · [手势、短连接与审批](tests/acceptance/sidebar-progress.ts)。每个场景检查侧栏连接释放、Host 收到 EOF 后正常退出和 SQLite 写入权交接。继续使用已有签名扩展，WXT 生产入口另测。

<a id="browser-sidebar-delegation"></a>

### 历史执行中的 Browser 证据

[双窗口探针](tests/acceptance/sidebar-thread-delegation.ts)在原生目录与固定正文中分别核对待审批、批准后子任务和 AX、拒绝与取消。以真实原接纳查证，重挂和刷新均不新增派发，复用原委派账本和 SQLite 迁移 27。

### 委派观察归还

[静态及 Cordis 签名场景](tests/integration/native-browser-turn-control-sqlite.test.ts) 在真实待审批任务上[重开观察](tests/fixtures/thread-delegation-watch.ts)，核对错目标、旧实例、重复退订和未签名访问。退订只释放监听与交付资源，不修改任务或 SQLite。

### 原执行定位

`root-locator` 只读作用域按 Thread 和 `throughSeq` 匹配，复用 `root-turn` 的 [原接纳及主体谓词](src/sqlite/repositories/thread-repository.ts)，[按接纳位置倒序取一条](src/sqlite/repositories/turn-repository.ts)。不读状态、历史正文或事件，不枚举线程。定位后执行状态和摘要重新取权。历史视图使用已安装快照的上界。即使同一原根已有后继执行，向前查找也不会越过该上界。

### 工作区历史验收

[静态和 Cordis](tests/integration/native-workspace-tool-task-sqlite.test.ts) 在历史持续观察中借出第二个名额，查原任务、精确释放再换绑，撤权中断在途预览。Windows `--thread-workspace` 在真实 NTFS、两签名页和临时编译装配下改写磁盘文件后读原结算，核对实际派发次数、取消后原执行终态、数据库所有权交回。无新增迁移。

### 原专家历史回执

复用原接纳、执行、工具和远端任务绑定表。原接纳的固定版本和请求摘要来自可信账本，历史文本不参与定位。内部管理线程不进入目录或通知。[双装配事务验证](tests/integration/native-thread-expert-sqlite.test.ts) 核对非最近任务、原目标和管理线程首次绑定。[签名扩展验收](tests/acceptance/sidebar-thread-expert.ts) 对比查看前后的会话、Turn、事件、模型和工具计数。`--thread-expert` 单独使用受控 HTTPS 准备任务，临时页面不写最近回执。迁移仍为 27。

### 网页摘要委派详情

沿用 [Windows 验收命令](../client-ui/README.md#验证)的 `--browser-sidebar-progress`、`--browser-sidebar-submit` 和 `--browser-sidebar-cancel`。在临时 Profile 的已有签名扩展中挂载当前组件，通过编译 Host 和本地模型响应完成原根任务。无需新参数或 SQLite 迁移。

[详情验收](tests/acceptance/sidebar-browser-delegation.ts)用原 `threadId`、`turnId`、`acceptedSeq` 对照实际签名帧和显示值。覆盖尚无决定、批准后快照成功、批准后快照失败、拒绝、审批阶段取消。分别检查正常刷新、连点防重、键盘收起、撤销贡献后迟到回复、断开后显式重试和连接释放。子任务完成同时 AX 失败时，根任务仍不能交付网页摘要。

[签名进度验收](tests/acceptance/sidebar-progress.ts)逐次检查握手、订阅、原根读取和显式控制请求。查看根进度时即观察原 Thread。展开委派只增加详情查询。单独刷新或卸载详情不会中止根进度。暂扣详情响应后撤销贡献、重挂、强制断开，检查换票后只重建一条订阅并补读两个视图。另一页持有工作区授予连接时仍能在本页签名取消。

[真实 SQLite 双装配](tests/integration/native-browser-turn-control-sqlite.test.ts)另用[受控私有管道](tests/fixtures/browser-turn-delegation.ts)暂扣 AX 结果，核对原根水位保持不变时，子流从已授权进入已派发仍能触发提示，并核对取消退出前后的状态。[异常读取夹具](tests/fixtures/browser-turn-evidence.ts)只替换测试读视图中的返回值，逐项核对原审批与消费、父子关系、工具授权、Tab 资源、输出身份、终态和水位。冲突时禁止交付详情与正文。原库保留原执行事实。

本片 23 个网页摘要场景中，18 次核对同时检查签名响应和详情 UI，其中 4 次额外检查重挂与断线重试。取消场景核对审批期间的真实 Chromium 行为，派发后退出由双装配管道单独检查。

[SQLite 私有读取](src/sqlite/repositories/tool-invocation-repository.ts)从同一行返回现有的 `dispatch_claimed` 与 `claimed_revision`，用于核对原委派接纳时保存的授权版本。核对不会改写调用、消费审批或重新派发工具。

<a id="browser-sidebar-cancel"></a>

`--browser-sidebar-cancel` 在 Windows 使用编译产品 Host、本地模型响应及已有签名扩展。每次在独立临时 Profile 的原生侧栏挂载当前 Shell 和页脚。按 [Client UI 验收命令](../client-ui/README.md#验证)运行。[三种场景](tests/acceptance/sidebar-browser-interrupt.ts)均以真实手势授权选中的 Tab，提交一次，等根任务进入原委派审批。

| 场景 | 观察结果 |
| --- | --- |
| 原文档已撤权 | 导航后仍可停止原根任务。卸载进度贡献保留 Shell 控制。连点只发送一次取消。 |
| 取消请求未送达 | 截住第一条发送帧，另一签名文档可只读核对。原页仍在等待时不允许排队重发。原页断线并重挂后，另一页重新核对运行中的原任务，显式再次取消。 |
| 取消回包丢失 | 暂扣真实回执，等原页和详情保持折叠的另一签名页都自动显示已取消。确认待核对记录仍在。切换对话并重挂后，按原接纳核对终态，精确结清该尝试。 |

每组从独立 SQLite 连接回读同一根任务的 `turn/status_changed` 和 `turn/settled`，确认一次 `cancelling`、一次 `cancelled`、一个待批请求、零决定、零子委派及零工具派发。另查原模型请求次数、连接关闭、EOF 退出与数据库交接。

[静态与 Cordis 签名联调](tests/integration/native-browser-turn-control-sqlite.test.ts)另用[受控 AX 退出帧](tests/fixtures/browser-turn-interrupt.ts)核验已批准的委派。尝试直接取消子任务会被拒绝。根取消传到原 `grantId` 和 `invocationId` 后，子调用在退出前仍处于派发状态。收到原退出帧后才验证子任务和根任务终态，批准回执仍匹配。

<a id="sidebar-agent-list"></a>

### 签名目录与侧栏选择

[Native 控制面集成测试](tests/integration/native-control-plane-sqlite.test.ts) 使用真实 SQLite、一次性票据、WebSocket 和本机 HTTPS Card，分别运行静态与 Cordis 装配。普通连接即使绑定相同主体也不能读目录。签名查询核对初始空表、发布、同版本撤权、换版和撤回，检查零额外发现、零派发及退出后 SQLite 写入权释放。没有新增表或迁移。

按 [Client UI 验收](../client-ui/README.md#验证) 运行 `--browser-sidebar-submit` 和 `--workspace-sidebar-submit`。[签名探针](tests/acceptance/sidebar-progress.ts) 延迟首个响应并切换对话，重新展开后显式选择和刷新，逐次核对握手、空参数与连接释放，再通过原表单实际提交。工作区临时 Host 以[固定 Card](tests/acceptance/sidebar-expert-fixture.ts) 发布一个同名同 ID 专家，撤销其读取权限后刷新，确认原文显示、选择清除和内置入口可用。测试目录与可见性文件只存在于独立验收目录。

<a id="native-product-experts"></a>

### 正式 Native Host 的专家发布

[可信配置](../../../apps/server/README.md#native-product-experts)绑定一个启动 Profile 和主体。[双装配测试](tests/integration/native-product-experts-sqlite.test.ts)用真实 SQLite 和本机 HTTPS 核对错误身份、仅健康握手、握手回执写入失败、原子发布和重连。发现期间两条签名连接可用，第三次升级在消费票据前被限流。释放一条连接后用原票重连，两端读到同一批专家。关闭输入时先中止发现，等待实际请求退出再交接写入权。[共存测试](tests/integration/native-workspace-browser-coexistence-sqlite.test.ts)检查原工作区和网页摘要的工具、审批和任务绑定，读取目录不会让模型获得专家。

第十九片在同一测试中让两个签名 Client 在发布前观察，其中一个断开后使用未兑换的票重连。两个在线端各收一次 `agent/list/changed`，已关闭端没有提示，工作区授予观察可共存。发现失败时版本仍为 0，重挂可读失败状态和内置入口。原始错误不进入响应，退出后检查 SQLite 写入权和零新增专家任务。

第二十片在静态与 Cordis 装配中都验证启动失败、双连接同时重试、断线换票、同版成功、内容变更及后续失败。按原前驱确认只接纳一批，校验实际 HTTPS 请求与认证次数、批次提示、目录版本和专家引用。另在第二批收到有效 HTTPS 响应后延迟返回，关闭订阅连接不中止请求，私有管道 EOF 才触发中止。原请求退出前 Host 仍持有 SQLite 写入权，退出后交还。无需新迁移。

第二十一片在同一双装配测试中覆盖按配置版本恢复、签名并发启停、旧批拒绝、中止在途发现、保留其他条目及重新验证。用独立 SQLite 连接核对原行和零新增任务。[事务故障测试](tests/integration/native-expert-settings-sqlite.test.ts) 暂缓 SQLite 写入，验证另一面板在提交前发出的观察等到状态确定。提交应答丢失时只查原行，不能确认时立即停止旧目录交付。未提交的明确失败不改变可用目录。

第二十二片的[签名注册](tests/integration/native-expert-registration-sqlite.test.ts)在两套装配中读取候选，暂缓本机 HTTPS，检查原目录和独立 SQLite 连接都看不到未提交条目。并发原请求共享一次发现与写入，断线只读核对。抢占同一批次的其他候选不发包。追加注册时，任一已启用专家的 Card 校验失败都保留整份原目录和既有回执。新配置需重新确认，重启后只恢复同一主体、配置版本与摘要。[提交异常](tests/integration/expert-registration-commit-sqlite.test.ts)覆盖写入失败、返回值丢失、结果不明、回读不可用、后继不符及关闭。无法核实时隔离该候选直至重启。

第二十三片的[签名移除](tests/acceptance/sidebar-expert-unregistration.ts)在两个独立文档中同时确认，暂扣写响应并断开套接字，核对一次写入、两次原键读取、零新增 HTTPS 请求及重新注册的新身份。[整进程重启](tests/acceptance/verify-chromium-native-ipc.ts)覆盖禁用项恢复、移除最后一项、再次重启和另一 Profile。浏览器会话存储随整进程退出清空，验收仅回填原请求，持久证明由新 Host 读取。

第二十四片的[签名换版](tests/acceptance/sidebar-expert-config-change.ts)在 `--expert-directory` 中让两个面板同时确认，检查一次写入、两次原键查证、重新挂载和连接释放。`--startup-profile` 使用两个独立 HTTPS 端点及认证材料。首次注册访问原端点，切换及重启各验证一次新端点。重启探针只向空会话填回原请求，签名回读持久证明。禁用、移除和异 Profile 不再发出发现请求，三类回执仍归原主体。

第二十六片的[单次专家任务](tests/integration/native-expert-turn-sqlite.test.ts)复用原接纳、审批核销、工具派发占用和私有 A2A 绑定。原始文本随 Host 的接纳和工具记录持久化。扩展会话只保存定位和摘要。[任务仓储](src/sqlite/repositories/expert-task-repository.ts)在原 Profile、主体和 Thread 下按 Turn 与调用查找绑定，兼容无任务句柄的消息。沿用迁移 27，不增加表、索引或回执副本。

静态与 Cordis 两种装配分别验证无授权及无模型、原文与版本、决定后重连、改写与多提议拒绝、禁用、发送后停止和首次消息或任务回执。上限用例的原文达到 4096 字节，转义后的 JSON 字符串达到 6144 字节。测试还在批准后取凭据期间禁用再启用同一专家，验证旧版本无法借用新授权。临时数据库的派发占用、正文摘要、路由或首次状态发生错配时，Host 均拒绝交付。Windows 可在编译产品后用 `bun run verify:harness:native:windows "<chrome.exe>" "<签名扩展 ID>" --expert-turn` 单独运行[双页验收](tests/acceptance/sidebar-expert-turn.ts)。本地 HTTPS 与可控模型流按实际请求计数，同时检查 EOF、端口与数据库写入权交接。第二十六片覆盖首次 SendMessage。

第二十七片为同一签名验收增加两页[显式刷新与断线核对](tests/acceptance/sidebar-expert-turn.ts)。[SQLite 仓储](src/sqlite/repositories/expert-task-repository.ts)用首次绑定及版本比较写入新的 `readerThreadId`，保留 `binding_json.observation` 代表首次响应。旧记录缺少读取线程时仍可按原调用核对。查询版本来自独立线程的 `harness_turns.accepted_seq`，用原有索引点查最近尝试、最近完成和各自的前驱。远端状态和有界文本随 `harness_tool_invocations` 的成功输出持久化，核实原请求、派发和投影后才交付。

第二十八片沿用迁移 27。查询和取消在同一绑定的管理线程中串行接纳。按 `cancel:` 前缀筛选候选，比较前驱始终取该线程前一次接纳。前缀只用来查找记录，交付时仍核对完整原请求键、私有绑定版本和注册指纹。[接纳仓储](src/sqlite/repositories/admission-repository.ts)对非只读 ToolTask 仅接受专用管理 Agent、取消范围和固定请求格式。

[持久取消回执](../boot/src/factories/expert-task-evidence.ts)来自原接纳、审批请求及决定或关闭事实、工具授权与派发占用、Item 和 Turn 终态。核验成功才交付有界外部观察。保留首次绑定、最近有效的 GetTask、每一次取消的原账本。没有另建可重发的队列。断线后只按原目标核对，不恢复旧代的权限。双页验收在首次成功查询和第二次错 Context 后竞争取消，拒绝后显式重新申请，丢弃到达扩展的接纳和审批答复。批准后仅收到一次 CancelTask。返回仍在处理时，第三次显式查询核实实际完成。

核验审批过期时，在一份签名文档内申请取消，等另一份文档显示待审批后关闭原页。等待提示给出的到期时间，再用原管理版本和四项审批身份核对。两种装配的 90 秒工具期限到达后，原审批关闭为 `expired`，调用为 `not-dispatched`，迟到批准被拒绝。此步骤不应产生 CancelTask 或 GetTask。仅当原目标仍可用时，允许用户重新确认风险并另行申请。

[静态及 Cordis 验证](tests/integration/native-expert-task-sqlite.test.ts)覆盖缺失授权、跨页竞争、断连、终态、取凭据或网络等待期间撤权换版、乱序版本、错误远端标识、查询失败和改写账本。临时数据库独立回读确认原始观察不变，正文以外部文本保存且不含私有标识。没有新迁移或独立结果副本。

第二十九片的[结果验收](tests/acceptance/sidebar-expert-turn.ts)沿用 `--expert-turn`。两个签名扩展文档使用同一临时 Profile 和真实 SQLite，分别读取 Host 已授权视图。两个 HTTPS 端点各有独立的发现和发送凭据。`reports` 走 Task、查询和取消，`support` 只获发送许可并返回即时 Message。检查六个 Slot 同时挂载、单项正文、原专家与目录当前选项隔离、历史回执切换、错误 Context、断线恢复以及换版与禁用后的双页清除。暂缓 Card 直到另一页在同一连接进入批次等待，避免把旧版重读误判为最终授权。

探针对照 5 次原文提交、3 次 SendMessage、3 次 GetTask 和 1 次 CancelTask，回读 10 个本地 Turn 与 3 个任务绑定，核对消息 ID。展开、切换回执和调整行距没有额外 RPC。重挂仅核对签名快照，不自动触发 A2A 调用。回执持久化仍由原绑定和工具结算负责，未增加结果表或升级迁移。

第二十五片的[专家技能明细](tests/integration/native-expert-skills-sqlite.test.ts)在静态与 Cordis 两种装配中使用真实 SQLite、HTTPS 和两个签名连接。核对原引用可读、旧版和撤下后的排队响应失效、查询不触发额外 HTTP，回读专家任务、Turn 和工具调用表均为空。关闭后检查 writer 已交接。沿用迁移 27，不保存技能正文或标签选择。

[签名标签验收](tests/acceptance/sidebar-expert-tabs.ts)和[目录换版验收](tests/acceptance/sidebar-expert-refresh.ts)共用 `--expert-directory`。保持一端请求在途，分别模拟断线与切回概览，验证原目标重读和迟到内容丢弃，再由另一端换版、禁用并核对两页均已清除。

[签名侧栏探针](tests/acceptance/sidebar-progress.ts)在 `--expert-directory` 中暂缓已认证的 HTTPS Card 响应，核对发现中选择、断线重取票、隐藏与重挂。放行同一个请求后，仅一次发布提示触发同一连接上的目录补读，内置选择保留，随后连接数回到 0。再走原专家详情和网页摘要的批准、拒绝、取消验收。

[双面板验收](tests/acceptance/sidebar-expert-refresh.ts)在原生侧栏和签名扩展标签页分别挂载正式的 `sidebar.agent-list` 贡献。两份文档各自取票，逐页检查请求和通知。先截住侧栏的重新发现回执并断线，核对同版恢复。再从另一页触发一次无效 Card，确认两页均保留原选择并显示重试入口。两页同时重试必须收到同一回执，只发出一次新 GET，换版后原选择失效。最后一批在途时释放两端视图，只重挂侧栏并核对实际发布结果。

在批准路径中，启动和四次重新发现共五次认证 GET。接着截住禁用回执并断线，在两页核对原设置和旧详情清除。禁用不增加网络访问。另一页重新启用后，待两端均观察到发现中才放行第六次认证 GET。两端各收一个完成提示，旧选择未恢复。

第七次认证 GET 暂缓返回。确认两页各持有一条观察后，侧栏让出本页连接并禁用在途专家。另一页收到原批次中止通知，两页同时撤下旧条目并释放连接。再次启用只增加第八次认证 GET。[注册验收](tests/acceptance/sidebar-expert-registration.ts)随后打开两份设置表单。取消不发包，两个页面确认同一条目后，原专家和所选候选各发一次认证 GET，共十次。丢弃写回执后只能按原请求查询，两个目录均显示两位专家。专家派发始终为零，无效 Card 只允许原有固定诊断。核对原网页摘要模型工具与 Host 退出。拒绝与取消路径只做首批发现。

在 `packages/browseros-agent` 运行。`$browser` 和 `$extensionId` 见 [Client UI 验收](../client-ui/README.md#验证)。前两条命令无需启动 Chromium。

```powershell
bun run build:harness:native:windows
bun run verify:harness:native:windows --stdio-only "$extensionId"
bun run verify:harness:native:windows "$browser" "$extensionId" --expert-directory
bun run verify:harness:native:windows "$browser" "$extensionId" --expert-turn
bun run verify:harness:native:windows "$browser" "$extensionId" --startup-profile
```

- [正式编译产品](tests/acceptance/verify-native-host-product.ts)验证正常发布、其他主体、未授权私网、非法 Card 和错误配置。逐例检查签名目录、原工作区读取、零专家派发、进程退出和写入权回收。`--expert-directory` 还在签名扩展页挂载[当前侧栏](tests/acceptance/sidebar-progress.ts)，显示经过 HTTPS 发现的说明和技能，验证选择、刷新、重挂。在三个独立 Profile 中分别批准、拒绝和取消原网页摘要，核对模型收到的工具、原父子执行和 SQLite 接纳记录。普通 `--browser-sidebar-submit` 和 `--browser-sidebar-cancel` 保留未启用专家的路径。
- [启动身份](tests/acceptance/verify-chromium-native-ipc.ts)用首次启动生成的身份配置一个候选并重启。原 Profile 通过签名设置入口注册后从侧栏禁用，再次重启 Chromium 时核对版本 1、零新增发现和原摘要保留。另一普通 Profile 继承同一环境时不可见且不增加发现请求。原库仅一条注册和一条设置，另一库两表均为空。旧票据和授权仍失效。
- [HTTPS 夹具](tests/fixtures/native-product-experts.ts)使用临时端口、专用测试令牌和[本机测试证书](../../../apps/server/tests/__fixtures__/a2a-tls/README.md)。信任范围限于本次请求或测试子进程。不依赖用户的专家配置，不改系统证书库。

<a id="browser-sidebar-progress"></a>

### 网页摘要根任务自动更新

在 [Windows 验收](../client-ui/README.md#验证)中使用 `--browser-sidebar-progress`、`--browser-sidebar-submit` 和 `--browser-sidebar-cancel`。从 SQLite 独立核对原根接纳、待审批、决定、工具派发及实际终态。侧栏只收到 `watching` 或 `ended` 提示。两者都需回读原任务事实。

- [本地模型夹具](tests/fixtures/deepseek-sse.ts)可以暂缓首个委派提议。侧栏先订阅，暂扣尚无审批的真实根快照。提议放行并确认 SQLite 待审批记录后，再交付旧快照。展开详情前，Shell 须自动显示原审批，且未发出答复。
- [请求核对](tests/acceptance/sidebar-browser-delegation.ts)按每次初始化分组。首读、重连和显式操作按原目标逐项核实。根状态与委派补读可以交错。额外根查询次数受实际通知数限制。正常结算不点击「刷新」，需自动撤下旧审批及停止按钮，并只在完成后提供「查看摘要」。
- [取消核对](tests/acceptance/sidebar-browser-interrupt.ts)在真实回执交付前等候根任务结算。确认侧栏显示终态后仍保留原尝试及回执等待。释放回执时不得回退到「正在取消」。断线、重新挂载及跨页防重仍按原尝试验证。

`--browser-sidebar-progress` 使用 Windows 编译产品 Host、临时 Profile、本地模型响应和现有签名扩展。共 14 个独立场景。其中 8 个由设置页发起审批或查询，分别验证网页导航撤权、接纳回执丢失、批准、批准回执丢失、拒绝、拒绝回执丢失、快照超限及审批请求未送达。设置页用原生手势授权并提交一次。侧栏核对最小会话记录，发现待核对项时只握手筛选来源，点击后才查询原接纳或原根任务。暂扣真实响应后切换对话，确认先释放旧连接，随后交付的旧响应不再改变视图。收起重开仍可查询，原页可独立审批、核对和读取摘要。

跨页移除场景 `dismiss-receipt` 从设置页提交并丢弃接纳回复，侧栏开始核对后暂扣真实响应。在设置页先取消再确认移除，侧栏释放读连接。交付迟到响应后，确认没有后续审批读取、回执发布、再次授权或第二次提交。设置页恢复空选择，再次挂载仍无原入口。独立 SQLite 查询确认同一根 Turn 仍在等待原审批，委派和 AX 派发均为零。

另外 5 个场景从真实侧栏的 Shell 中操作，覆盖批准一次、拒绝、两种决定的回执丢失和请求未送达。每次点击先在已核验的原根连接上复查原审批，再从同一连接提交。原 Tab 已导航时，点击旧审批按钮只能查状态。连续点击、改按相反决定和设置页并发答复不能产生第二次写入。批准后只派发一次原生 AX 快照，拒绝后无子委派或快照派发。

在已提交决定的情况下暂扣真实响应，分别模拟断线后重挂、答复在途时切换对话。恢复时只展示原核对项，手动以四个标识查询持久回执，逐项对照 SQLite 的原决定和记录序号。未送达时撤回原授予，重挂后两次查询仍无决定，保留最小会话记录。检查没有自动重答、重新授权或新增接纳。

验收对照实际 WebSocket 请求及连接计数、独立 SQLite 接纳记录、审批决定、AX 派发与根结果。接纳未确认时无新入口。根任务完成后只在点击「查看摘要」时独立握手，以原 Thread 和 Turn 请求 `browser/turn/result/read`。可交付正文逐字对照 SQLite 的原根助手 Item，检查纯文本节点及换行样式。拒绝委派和快照受限时，即使库中有助手消息，设置页和侧栏都应显示「本次任务暂无网页摘要」。

批准场景暂扣真实正文后切换对话，确认旧连接退出且迟到正文不进入新视图。再次进入后断开结果连接，手动重试只读取原结果。隐藏正文后面板内容为空，最小会话记录不变。逐次核对侧栏全部业务请求、握手数和套接字归零，每个场景均验证 EOF 后的写入所有权交接。使用现有签名扩展加载当前卡片、侧栏 Shell 与进度贡献的构建产物，未重新签发 CRX。 [产品入口](tests/acceptance/verify-native-host-product.ts) · [设置页与账本](tests/acceptance/verify-chromium-native-ipc.ts) · [侧栏实测](tests/acceptance/sidebar-progress.ts) · [本地命令](../client-ui/README.md#验证)

另可用 `--startup-profile` 从正常启动的 Profile 验证网页摘要、签名侧栏查询和重启后的授权隔离。这个入口还核对取数状态项及 6 个退役扩展方法均已移除。若旧浏览器仍提供这些方法，检查会在提交前失败。[本次独立增量构建与验证记录](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-browser-progress)

<a id="workspace-sidebar-submit"></a>

工作区读取在 Windows 使用两个[签名侧栏验收入口](tests/acceptance/verify-native-host-product.ts)，命令见 [Client UI 验证](../client-ui/README.md#验证)。两者都在隔离的临时 Profile 内使用已有签名扩展，给原生侧栏挂载当前源码构建的[页脚和进度贡献](../../../apps/app/tests/acceptance/workspace-progress.probe.tsx)。初始折叠不发起查询。无用户手势的目录选择必须失败且不改变授予。

- `--workspace-sidebar-picker` 使用编译产品 Host，起始无目录授权。按控制台提示在 Chromium 原生对话框选中本次创建的临时 `workspace` 目录，读取其中的测试文件。关闭对话框未授权或选择其他目录都不能通过本项验证。
- `--workspace-sidebar-submit` 使用预置临时目录的编译夹具。[提交验收](tests/acceptance/sidebar-progress.ts)覆盖连续点击、截断已接纳的回复、发送前截断请求、换对话后迟到回复。逐次检查原连接的请求帧和会话登记。重挂不自动核对或重发。用户手动核对命中时再查原 Turn，查空时须显式重试，重试使用完全相同的 Thread、工作区、路径和请求键。
- 同一命令的第五例在原侧栏截断真实接纳回复。先取消一次确认，再勾选并确认移除。核验移除期间零新增帧、目录授权保留、空列表仍有最大登记序号。显式重查授权、切换会话后路径均为空，重新输入才允许新提交。验收止于按钮可用，原请求仍只有一次派发。

[原生进程验收](tests/acceptance/verify-chromium-native-ipc.ts)核对最近回执、原任务预览、从页脚撤权后的正文清除，以及没有发送取消。真实 SQLite 中仅有一个完成的原 Turn 和一次成功读取派发，正文匹配临时文件。各例验证侧栏连接归零、EOF 后退出、端口和 SQLite 写入权释放。沿用迁移 23。预置目录场景不能单独证明系统选择器的用户手势授权。

<a id="workspace-sidebar-progress"></a>

`--workspace-sidebar-progress` 使用临时 Profile、预置目录的 Windows 编译夹具和已有签名扩展。设置页和原生 Tab 侧边栏分别挂载由当前源码构建的[设置卡片](../../../apps/app/screens/mcp-settings/HarnessWorkspaceReadCard.probe.tsx)与[进度贡献](../../../apps/app/tests/acceptance/workspace-progress.probe.tsx)。设置页提交一次读取。侧栏收到回执后等待点击，再读取同一 Turn 并从快照水位订阅。验收核对收起退订、断线手动换票、暂扣通知期间零轮询、终态一次补查及精确退订、再次打开终态只查一次。SQLite 核对原 Turn 的唯一成功派发与文件内容，EOF 后验证所有权交接。该夹具不签发新 CRX。 [验收入口](tests/acceptance/verify-native-host-product.ts) · [签名页面验收](tests/acceptance/verify-chromium-native-ipc.ts)

同一命令的[原结果预览验收](tests/acceptance/sidebar-progress.ts)分别使用跨 UTF-8 边界的长文本、可暂扣回复的短文本和空文件。终态后改写临时文件。侧栏只有在用户点击后才重新握手，先监听授权再核对原授予，按原 Thread、Turn 取回结算结果。逐次核对 RPC 顺序、回执不变、字面文本、字节提示、隐藏释放、断线和手动重试。签名设置页撤权时丢弃原生回执，侧栏自行清除已显示正文并拦截迟到回复。撤权后重试不能发出结果查询。每个临时 Profile 核对原 SQLite 账本唯一派发、原文件完整内容、连接关闭及 EOF 后写入权交接。

<a id="workspace-sidebar-cancel"></a>

`--workspace-sidebar-cancel` 在 Windows 编译夹具中让原 Turn 停在进入 `running` 之后、工具派发之前。使用原签名扩展的设置页和原生侧栏，加载当前构建的卡片、Shell 和进度贡献。五个场景逐项核对请求、订阅、连接释放、SQLite 账本与 EOF 后的写入权交接。

1. 暂扣同源锁，让设置页和侧栏的取消同时排队。侧栏连点只登记一次，两页合计向 Host 提交一次。撤销和重挂进度贡献时，Shell 的控制和观察不重复。
2. 在请求帧送达前截住取消，切换对话后只恢复原核对入口。手动查询确认原任务仍在运行，用户再次点击才有新取消。
3. 暂扣已提交的真实回执与状态事件，重挂后手动核对原任务。回放迟到回执不改变新视图。以上三个场景均分别观察「正在取消」和「已取消」，核实 SQLite 原 Turn 终态及零工作区读取派发。
4. 同样暂扣回执，重新挂载后再从设置页撤回授权。侧栏只查询原执行，仍能观察「正在取消」。派发前授权复核失败，侧栏、设置页和 SQLite 显示同一原任务「已中断」。工具零派发，侧栏没有获取授权或预览正文的请求。
5. 先让原任务实际完成，暂缓侧栏事件再点击取消。返回「已完成」时仍可查看原结果。SQLite 核对唯一成功派发与全文。

[签名侧栏操作](tests/acceptance/sidebar-progress.ts) · [测试入口与账本](tests/acceptance/verify-chromium-native-ipc.ts) · [本地命令](../client-ui/README.md#验证)

`--workspace-restored-turn-events` 使用编译验收夹具在提交运行状态后短暂停在实际派发前。重开页显式读取原 Turn，暂缓交付真实运行快照，释放派发并从 SQLite 核对结算，再交付快照。卡片从原 `throughSeq` 回补终态、精确退订。再次重开并查看已结束任务时，只发送一次 `turn/read`。SQLite 核对唯一派发及 EOF 接管。 [签名卡片验收](tests/acceptance/verify-chromium-native-ipc.ts)

`--workspace-admission-turn-events` 使用同一编译夹具截断原接纳回执。重开签名页后按原输入核对接纳，读取仍在运行的原 Turn，再从这次快照水位接续。验收核对新连接上零重复启动、交接期间结算回补、一次补查及精确退订。SQLite 核对唯一派发与 EOF 后写入资格交接。 [签名卡片验收](tests/acceptance/verify-chromium-native-ipc.ts)

`--workspace-check-admission-turn-events` 截断真实接纳回执并保留原文档。换票后点击「核对原回执」，按原请求只读查接纳和原 Turn，再按运行快照的 `throughSeq` 订阅。验收覆盖零重发、无定时读取、终态只补查一次与精确退订。SQLite 核对唯一派发及 EOF 后写入资格交接。 [签名卡片验收](tests/acceptance/verify-chromium-native-ipc.ts)

`--workspace-cancel-turn-events` 在原 Turn 仍运行时截住取消请求。重开签名页后只读原 Turn，暂缓交付运行快照，待实际 SQLite 结算后从原 `throughSeq` 回补终态。验收核对恢复页零重发、无定时读取、只补查一次、精确退订及原尝试清理。SQLite 核对唯一派发与 EOF 后写入资格交接。 [签名卡片验收](tests/acceptance/verify-chromium-native-ipc.ts)

`--workspace-resume-turn-events` 保留签名扩展文档，只关闭原 WebSocket。换票只查当前授予，点击本页续查才只读原 Turn 并从新快照水位建立专用订阅。普通续查验证交接期间的终态回补，取消核对验证再次手动读取复用活跃订阅。两种场景均核对零重发、精确退订、SQLite 唯一派发及 EOF 写入资格交接。 [签名卡片验收](tests/acceptance/verify-chromium-native-ipc.ts)

`--workspace-cancel` 复用预置 NTFS 授予的签名浏览器夹具。它截住原状态和取消回执，在断线、撤权和重新取票后核对卡片只发出原 `turn/read`，显示实际已完成的原 Turn，并检查 SQLite 中的原派发与退出交接。 [取消回执验收](tests/acceptance/verify-native-host-product.ts)

`--workspace-cancel-reopen` 分别截住原取消帧或其返回的回执，在撤权后关闭并重开签名设置页。验收核对页面开启时零 Turn 请求、点击后只读查询原 Turn、再次重开时已清理取消记录，并沿用原 SQLite 派发和 EOF 写入资格交接检查。 [重开验收](tests/acceptance/verify-native-host-product.ts)

`--workspace-cancel-cross-tab` 使用两个已打开的签名设置页。夹具截住原取消回执与另一页对原 Turn 的读取响应，在持有回执时写入后续取消记录，核对旧响应保留该记录。再显式查询并清理，检查空闲页自动收起入口且零 Turn 请求，SQLite 始终只有原派发。 [跨页验收](tests/acceptance/verify-native-host-product.ts)

`--workspace-cancel-active-tabs` 使用两个已在跟踪同一 Turn 的签名设置页。夹具将两个界面停在原接纳水位，将两次点击排入同一 Web Lock，然后核对真实 Host 只收到一帧取消，另一页只发送原 Turn 查询。后续交付迟到快照，终态继续以原 Host 响应为准。 [活动双页验收](tests/acceptance/verify-native-host-product.ts)

`--workspace-cancel-peer-refresh` 使用两个跟踪同一 Turn 的真实签名设置页。夹具让观察页暂停轮询并保持套接字，再由发起页使用真实取消回执结清尝试。观察页沿用原连接补查一次 `turn/read`，真实线路共收到一帧取消。SQLite 检查原工具唯一派发与 EOF 后的写入资格交接。 [跟踪页补查验收](tests/acceptance/verify-native-host-product.ts)

`--workspace-cancel-parallel-turns` 使用两个独立的已接纳工作区读取。签名设置页交错发出两次取消，保留待核对记录。先核对后登记的 Turn，再从新打开的签名页找到较早的 Turn。迟到取消回执按原目标检查，SQLite 验收逐一核对两个 Turn 的唯一派发及 EOF 写入资格交接。 [不同 Turn 验收](tests/acceptance/verify-native-host-product.ts)

`--workspace-cancel-select` 在重开的签名设置页同时展示两个待核对取消。先选较早登记的记录，核对唯一一条指向原 Turn 的 `turn/read`。迟到的取消回执保留另一条记录，返回列表产生零业务 RPC，随后只读核对剩余 Turn。独立 SQLite 连接验证每个 Turn 各派发一次，以及 EOF 后的写入资格交接。 [选择取消记录验收](tests/acceptance/verify-native-host-product.ts)

`--workspace-cancel-hide` 在两个签名设置页同时展示两条待核对取消，隐藏较早一条并核对两页默认列表及共享记录。关闭并重开一页后仍保持隐藏。展开隐藏记录产生零业务 RPC，选中后只读取原 Turn，剩余记录可依次核对。独立 SQLite 连接检查两个原 Turn 各派发一次和 EOF 后的写入资格交接。 [隐藏取消记录验收](tests/acceptance/verify-native-host-product.ts)

`--workspace-cancel-unhide` 在真实签名 Chromium 中隐藏两条待核对取消，再将较早的一条移回默认列表。验证另一页和重开页的默认列表、仍隐藏的另一条及两个原尝试的登记顺序。可见性操作产生零业务 RPC，随后分别只读核对两个原 Turn。独立 SQLite 连接检查两个原 Turn 各派发一次和 EOF 后的写入资格交接。 [移回取消记录验收](tests/acceptance/verify-native-host-product.ts)

`--workspace-admission-parallel` 在两个签名设置页提交两次工作区读取。夹具截住 A 的真实接纳回执，交付 B 的回执前确认两份输入并存。B 确认后重开设置页，只读查回 A 的原接纳和 Turn。再次重开查看最近确认的 B，独立 SQLite 连接核对两个原派发及 EOF 后的写入资格交接。 [并行接纳验收](tests/acceptance/verify-native-host-product.ts)

`--workspace-admission-retry` 截住原提交帧并重开签名设置页，核对查空时 SQLite 的原 Thread 有零 Turn。显式重试沿用原 Thread 和原参数，核对单次原派发。跨页场景暂缓第一张设置页的授予响应，由另一页确认接纳，第一页随后只读查回同一 Turn。 [原请求重试验收](tests/acceptance/verify-native-host-product.ts)

`--workspace-admission-dismiss` 在同一 Profile 的签名设置页和侧栏各占一条连接。侧栏查空并锁定未送达请求后，设置页确认移除，侧栏恢复空白输入。随后暂扣设置页查到的已接纳回执，在侧栏移除原登记后再交付迟到响应。两种入口都检查未勾选禁用、取消后清除勾选、连续确认只生效一次。移除期间没有新增业务 RPC，最近回执仍为空，目录授权不变，重开后列表为空且最大序号保留。独立 SQLite 连接核对未送达请求零 Turn、已接纳请求仅原 Turn 和一次工具派发。

storage.types.ts 只参与编译，覆盖真实 Core 投影器的签名兼容、现有端口复用、必填可信依赖、同步投影、只读数据和关闭权隔离。SQLite 连接、迁移、租用、范围、Host 写入门禁、事务协调、事件、五类仓储、提交检查和历史查询已通过真实数据库验证。

`core-sqlite.test.ts` 通过真实门面接纳和运行两轮 Turn，核对完成与取消的落盘结果。取消请求发出、Driver 已报告结果但退出尚未确认时仍保留活跃槽位。结算后可读到固定水位的旧历史。正常停止 Core、关闭连接并由新 Host 重开后，仍能读回相同的投影、历史和原接纳凭据。

`crash-recovery.test.ts` 强制终止独立 Bun 写入进程。提交前终止时，重开保留此前已提交的原 Turn 和部分输出，未提交的 Thread 创建不可见。已提交接纳但 Core 未收到确认时，重开可找到完整接纳批次。两种场景均检查旧 Host 授予须经核验才可接管，并通过真实启动恢复将原 Turn 收敛为 `interrupted`。重试原请求返回原凭据，既有事件前缀保持一致，且没有新的 Driver 调用。

Boot 已通过同一 SQLite 端口接入启动恢复。进程终止测试使用本地文件库、可控 Driver 和显式核验接线。产品 Host 负责提供实际授权、外部资源隔离证明和完整可信恢复工作集。 [Boot 启动恢复](../boot/README.md#启动恢复)

维护启动时，可信 Host 可在静态或 Cordis Boot 的 `storage.rebuildItemProjections` 传入当前 Host 的写 scope 数组。Storage 重新调用 `resolveAccess`，取得写锁并核验 Host 资格，然后扫描各授权范围内的 Thread（包括已结束和内部 Thread）。每个 Thread 按事件头选择同版本检查点，核验锚点并回放后缀；没有匹配检查点时从首条事实回放。确认 Thread、Turn 与现存 Item 和回放一致后，只插入缺失的 `harness_items` 行。整批修复成功才提交并发布 Storage。再次维护启动会重新核对，已存在的行无需写入。未配置该选项的普通启动不做全库回放。

此入口用于 **Item 物化行被删除、Thread/Turn 身份行和权威账本仍在** 的文件库。恢复所用检查点、后缀以及 Item 外键所引用的事实必须保留。缺少必要事实或存在冲突时启动失败，已暂存的修复回滚。授权范围较大时，同一写事务会持锁到所有目标检查完毕，可通过可信解析器限定需维护的 Thread。[实现](src/sqlite/projection-rebuild.ts) · [双装配验收](tests/integration/projection-rebuild.test.ts)

恢复和历史读取直接共享原 `history-query.ts` 的固定边界回放，函数现位于 `checkpoint-repository.ts`。写回共用原 Item 行插入语句，正常业务写仍校验本事务追加的事实。Codex `67f0994b532b8740f14b5b738af7b7b2a915b1d6` 的 Rust/sqlx 投影按 rollout 字节偏移和 ordinal 在事务内推进，本项目采用其失败回滚断言，水位沿用 Thread seq。DeepSeek Harness `47f943859bef60e4160492346772ded9b24f765a` 的 `restore` / `coldSnapshot` 依赖 Cordis 注册的 Session 投影单元和各自的缓存版本，这里采用版本不匹配时回读完整日志的场景，持久 Item 写入失败则终止启动。[Codex 投影事务](../../../../../../codex/codex-rs/thread-store/src/local/thread_history.rs) · [DeepSeek 单元回放](../../../../../../deepseek-harness/packages/session/session-projection/src/index.ts) · [DeepSeek 冷读取](../../../../../../deepseek-harness/packages/session/session-projection-cache/src/index.ts)

模型与取消硬退出验收使用真实 NativeLoop、SQLite 和进程内 FakeModel。当模型已进入派发、独立连接可读取完整请求时，旧进程保持事件流和 `finished` 未完成。取消场景还要求模型已收到取消信号、Turn 已提交 `cancelling`。父进程收到完整标记后终止旧进程，等待其退出，再启动继任 Boot。静态与 Cordis 的四种前后组合共用断言，原事件前缀、接纳凭据、预算占用和未结算请求均保留，恢复只追加一次 `turn/settled`，重试与再次启动均无模型或工具派发。另有四项用例分别拒绝写入资格交接和旧执行退出证明。复现命令为 `bun test packages/harness/storage/tests/integration/native-loop-crash-recovery.test.ts`，在 browseros-agent 根目录运行。[验收入口](tests/integration/native-loop-crash-recovery.test.ts)

该验收直接使用现有 Bun 进程终止握手、NativeLoop fixture 和 Boot 恢复扫描。DeepSeek Harness `47f943859bef60e4160492346772ded9b24f765a` 的 JSONL 崩溃测试与子进程夹具提供了完整标记和请求落盘断言，其 execa 用例跳过 Windows。这里将断言用于 Bun stdout 和 SQLite 独立连接。Codex `67f0994b532b8740f14b5b738af7b7b2a915b1d6` 在任务取消后等待退出并 join，验收据此分别观察取消信号和进程死亡。Codex daemon 的 handoff 文件用于后台恢复，本项目的 Boot 在扫描完成后开放入口。这两处上游用于行为对照。[DeepSeek 崩溃测试](../../../../../../deepseek-harness/packages/session/session-checkpoint-policy/tests/crash-recovery.e2e.ts) · [Codex 任务取消](../../../../../../codex/codex-rs/core/src/tasks/mod.rs) · [Codex daemon 恢复](../../../../../../codex/codex-rs/app-server/src/daemon_thread_recovery.rs)

本次目录骨架检查（2026-11-18）：已核对 34 个具名文件及 fixtures 目录，package.json、tsconfig.json 均可解析。直接调用仓库已安装的 TypeScript 编译器，通过 `node node_modules/typescript/bin/tsc --noEmit --project packages/harness/storage/tsconfig.json` 检查，退出码为 0。该结果仅说明当前配置和占位模块可编译，没有验证运行时或编译期业务断言。

api.ts 契约检查（2026-11-18）：上述 TypeScript 命令再次通过，包含新增编译期正反向断言及真实 Core 投影器签名检查；本地 Biome 对 api.ts、storage.types.ts 的格式与 lint 检查通过。首次编译暴露 Storage 尚无 workspace 依赖链接，已在被 Git 忽略的 storage/node_modules/@browseros 下建立到现有 core-api、protocol 的本地目录链接；未下载安装依赖，也未修改 bun.lock。该结果只验证声明与类型兼容，不证明授权、Host 隔离、事务或关闭行为已经实现。

目录骨架阶段的 `bun run typecheck` 因 Windows WinGet Bun 启动项的文件关联错误无法运行，当时使用上述本地 TypeScript 命令。

连接层检查（2026-11-18）使用 BrowserOS 内置 Bun 1.4.2 在 Windows 执行 `vendor/bun/bun.exe test packages/harness/storage/tests/connection.test.ts`，7 个真实 SQLite 测试覆盖四种文件日志模式和重开读回、外键、整数精度、输入拒绝、损坏文件收尾以及活动事务与语句关闭。TypeScript 和 Biome 检查通过。进程异常退出与断电耐久性属于后续验证。

迁移检查（2026-11-18）使用同一 Bun 运行 `vendor/bun/bun.exe test packages/harness/storage/tests`，共 16 项通过，其中 9 项验证迁移。覆盖首次建库和重开、外部库与未来版本拒绝、DDL 页数耗尽和提交遇到读锁时的回滚、跨 Profile 外键及活跃槽位约束。使用 `bun build --target=bun` 构建迁移测试后，单个构建产物在临时目录运行，9 项均通过。TypeScript 和 Biome 检查通过。

租用检查（2026-11-18）使用同一 Bun 运行全套 Storage 测试，22 项通过。新增 6 项使用真实内存数据库，验证 FIFO、跨异步事务收尾的排他性、容量与取消、停机等待提交、未收尾事务拒绝交接。TypeScript 与 Biome 检查通过。

范围检查（2026-11-18）使用同一 Bun 运行全套 Storage 测试，29 项通过。新增 7 项覆盖同名 Thread 跨 Profile 隔离、显式及空列表、带范围的更新、快照隔离、逐次解析、无效数据与取消。涉及 SQL 的用例运行在应用首期迁移的真实内存数据库，授权器由测试注入。TypeScript 与 Biome 检查通过。

Host 资格检查（2026-11-18）使用同一 Bun 运行全套 Storage 测试，33 项通过。三项新增双连接测试验证同 epoch 重领、写事务锁住交接、旧句柄无法写入或释放、迟到核验无法覆盖新授予。一项迁移测试验证版本 1 升级保留数据。迁移测试构建为单文件后在临时目录重新运行，10 项通过。TypeScript 与 Biome 检查通过。测试以注入核验器驱动交接，实际进程和资源的隔离仍由生产 boot 验证。

事务上下文检查（2026-11-19）新增 6 项测试。真实内存 SQLite 用例捕获主键冲突后请求提交，测试中的协调代码收到原始异常、回滚成功，下一事务只能用新句柄写入。其余用例验证回调结束时的微任务顺序、遗漏等待、多个失败、同步抛出 `undefined` 和回调异常下的排空。Storage 全套 39 项通过，包的 TypeScript 检查和本次改动的 TypeScript 文件的 Biome 检查通过。

事务协调检查（2026-11-19）新增 8 项测试，覆盖两条 WAL 连接间的固定读快照、只读写保护、排队授权与旧 Host 拒绝、主动回滚、各类提交前失败及真实延迟外键导致的 COMMIT 失败。提交确认丢失在真实提交后注入，验证结果未知、无自动重跑和后续只读核对。Storage 全套 47 项通过，TypeScript 和 Biome 检查通过。

事件仓储检查（2026-11-19）新增 8 项真实 SQLite 测试，覆盖工厂单次调用与同步物化、缺序及错误版本、写失败回滚、跨 Profile 隔离、身份唯一和固定窗口跨事务分页。测试通过统一事务入口接入事件生产代码，其余仓储和提交一致性校验由测试夹具装配。Storage 全套 55 项通过，TypeScript 和 Biome 检查通过。

Thread 仓储检查（2026-11-19）新增 8 项真实 SQLite 测试，覆盖创建事实和投影同事务保存、旧水位比较更新、活跃槽位外键、JSON 与索引一致性、授权内文本搜索、稳定续页及游标防篡改和过期。测试使用真实 Core 投影器。Turn 和 Item 仅在相关用例中直接向迁移表写入测试投影，完整工厂和提交检查留待集成。Storage 全套 63 项通过，TypeScript 和 Biome 检查通过。

Turn 仓储检查（2026-11-19）新增 5 项真实 SQLite 测试，并把原共享活跃槽位测试改为调用真实 Turn 仓储。覆盖接纳事实与索引匹配、陈旧状态回滚、接纳字段保护、终态与活跃槽位、跨 Profile/Thread 隔离及 JSON 与状态列不一致。使用 Core 投影器计算测试中的状态和 Thread 水位。Storage 全套 68 项通过，TypeScript 和 Biome 检查通过。

Item 仓储检查（2026-11-19）新增 6 项真实 SQLite 测试，并将原 Thread 文本搜索测试切到实际 Item 仓储。覆盖同批创建与增量、跨事务 UTF-16 续接、完整更新和完成快照、旧水位回滚、缺失或错误的事实、归属核对和索引损坏。用例通过共享事务装配调用真实 Core Item 投影函数。Storage 全套 74 项通过，TypeScript 和 Biome 检查通过。

接纳仓储检查（2026-11-19）新增 6 项真实 SQLite 测试，覆盖同事务读取与重复插入回滚、接纳事实和输入归属、配置与预算边界、跨 Profile/Thread 隔离和持久索引损坏。实际 Core 接纳入口通过文件库保存 ACP 请求，正常关闭后由新 Host 和已授权主体重放原凭据，修改请求预算返回冲突。该用例用空检查点读取让 Core 从事件重建，并通过测试夹具装配事务。Storage 全套 80 项、Core 全套 1162 项通过，TypeScript 和 Biome 检查通过。

检查点仓储检查（2026-11-19）新增 6 项真实 SQLite 测试，覆盖版本隔离、历史水位和后缀回放、幂等和冲突回滚、归属与内部关联、非法形状和缺失或损坏的边界记录。既有 Core 接纳重开用例已接入实际检查点读写，验证了原接纳凭据和最新投影的持久化。Storage 全套 86 项、Core 全套 1162 项通过，TypeScript 和 Biome 检查通过。

提交一致性检查（2026-11-19）新增 6 项真实 SQLite 测试，覆盖只写仓储或事件、落盘事实失配、缺失接纳记录、活跃槽位错误、同批和历史检查点内容失配，以及多 Thread 追加顺序。既有 Core 接纳及重开用例启用同一个校验器。Storage 全套 92 项、Core 全套 1162 项通过，TypeScript 和 Biome 检查通过。

历史查询检查（2026-11-19）新增 6 项真实 SQLite 测试，覆盖 Core 跨事务续读旧 Item、检查点和前缀回放、零水位与越界、游标授权绑定、过期和重开，以及锚点和后缀损坏。Storage 全套 98 项、Core 全套 1162 项通过，TypeScript 和 Biome 检查通过。

工厂检查（2026-11-19）通过公共包入口验证无效配置、迁移拒绝外部库、逐次授权、提交校验、排空重开、Host 交接和关闭失败。测试使用真实文件库和 Core 投影器。该轮 Storage 104 项、Core 1162 项测试通过，Storage TypeScript 和该轮改动的 Biome 检查通过。

集成检查（2026-11-19）使用 Windows 上仓库内置的 Bun 1.4.2，新增 1 项 Core 与 SQLite 组合测试和 2 项独立进程终止测试。Storage 107 项、Core 1162 项测试通过，Storage TypeScript 和新增测试及夹具的 Biome 检查通过。

交付检查（2026-11-20）在无预装依赖的临时 workspace 中，使用完整根锁文件离线冻结安装 Storage、Core 及其依赖。确认 Bun 生成的依赖链接均指向临时 workspace，并通过 107 项 Storage 测试。CI 套件选择测试 17 项通过。实际套件命令生成的 JUnit 报告记录 107 项通过，Storage TypeScript 和全模块 Biome 检查通过。 [根锁文件](../../../bun.lock)

缺陷回归检查（2026-11-20）使用 Windows 仓库内置 Bun 1.4.2 和默认 Storage 套件命令，113 项通过，涵盖真实 Core 与 SQLite 组合和两个独立进程终止场景。新增 6 项测试，并加强外部库拒绝用例。Storage TypeScript 和全模块 Biome 检查通过。

工具账本首批检查（2026-11-21）新增 7 项仓储测试和 1 项版本 2 升级测试。Storage 121 项、Core 1315 项和 CI 套件选择 17 项通过，Storage、Core、core-api 的 TypeScript 与 Biome 检查通过。`*.types.ts` 只参与编译。

审批和派发批次（2026-11-21）新增 8 项真实 SQLite 集成测试和 1 项版本 3 升级测试。Storage 130 项、Core 1315 项和 CI 套件选择 17 项通过。两个工具窗口的独立进程测试验证重开保留原占用，并通过现有启动恢复中断原 Turn。

双装配诊断验收使用同一 NativeLoop、可控模型与真实 SQLite。每个场景对照完整事件与历史、Turn 终态、三笔模型用量、两笔工具结算及工具实际执行次数。单独在 `harness_events` 插入时中止事务，核对原错误传播、零接纳与零派发。[验收脚本](tests/integration/observability-composition.test.ts)

## 普通原生对话的模型与预设

[双装配测试](tests/integration/native-chat-turn-sqlite.test.ts) 从 `harness_admissions.admission_json` 比对原请求、实际模型路由及 Preset 版本，撤销后仍可核对已接纳配置。无需新列和迁移。

## 原生技能查看与原文件授权

`native-skill-sqlite.test.ts` 和 `skill-catalog-sqlite.test.ts` 分别验证签名查看零执行、模型工具绑定与原版本拒绝。`--skills` 使用隔离授权文件及两个签名文档。

## 出站 MCP 目录和显式发现

`native-mcp-sqlite.test.ts` 及 `--mcp` 复用回环证书和实际 Streamable HTTP。[环回端口验收](tests/acceptance/verify-loopback-release.ts)在 Host、受控模型、MCP 和专家服务停止后分别验证原监听端口可重新独占绑定。另用 `--service-catalog` 同时配置两类服务，核对双面板各一条连接与一个订阅，先撤销 MCP，技能仍可阅读，再撤销技能并确认连接释放。配置、发现代和网络连接由 Host 持有。SQLite 只读核对无新增执行，原有执行仍在 `TurnMcpBinding` 和账本中绑定注册。

## Jobs 任务中心

[Job 仓储](src/sqlite/repositories/job-repository.ts) 以 Profile、主体、允许 Thread、根角色及非派生来源过滤后按 ordinal 降序分页。游标限定授权、Host、类别和原排序边界，15 分钟失效。[写事务](src/sqlite/unit-of-work.ts) 仅在实际提交后唤醒同主体观察。无新迁移。

## 工作流执行与节点详情

[工作流仓储](src/sqlite/repositories/workflow-repository.ts) 在排序前核对原主体、每个节点根及专用角色，按持久运行行号倒序分页。用原助手 Item 或工具账本复核检查点。只有观察者存在时按原节点反查相关运行。工具认领、提交和结算、检查点及节点任务变化均在提交后提示。

## 执行诊断、上下文与签名下载

[上下文投影](src/sqlite/repositories/context-evidence.ts)只在已授予的 Profile 或指定 Thread 读视图内使用。按原主体、原接纳、模型实例和固定水位核验，不读取模型输入及压缩私文。公开压缩摘要另需历史正文授权。任务中心原节点通过真实持久关联定位。目录、历史、定位和执行窄范围本身不附带检查接口。

## 原执行驱动、配置和子委派

精确 `root-turn` 范围额外绑定 `acceptedSeq` 才可读原配置。`executionProjection` 用根线程可见性、接纳索引和原主体交叉核验，读取时不解析进程启动参数或重启任务。继续使用迁移 27。

## 变更记录

- 2026-12-22 PR-16 阶段 F 新增同目录双装配、真实旧端与当前端交叉验证，按原请求比对提纲操作、下载摘要及 Host 代和 SQLite 交接。

- 2026-12-22 PR-16 阶段 E 联合 补齐无效清单双装配和迁移 27 经 28 至 29 的回归。 [验收记录](../../../GensideAI_Native_Harness_PR16_Stage_E_Acceptance.md)

- 2026-12-22 PR-16 第五十五片 补全原提纲执行、撤权与跨代只读恢复验证。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-browser-page-outline)

- 2026-12-22 PR-16 第五十四片 复用迁移 29，增加静态与 Cordis 的展示重开、换版和回执验收。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-client-plugins)

- 2026-12-22 PR-16 第五十三片 从 v28 保留原数据升级，验证双装配与提交前、提交后、发布后硬退出接管。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-host-plugins)

- 2026-12-21 PR-16 第五十二片 迁移 28 保留旧记录空值。双装配验证真实重启、跨主体拒绝、配额释放及非 HTTP 下载。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-diagnostics)

- 2026-12-21 PR-16 第五十一片 补充运行索引查询、跨根关联及仅检查点变化的唤醒，复用迁移 27。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-workflow)

- 2026-12-21 PR-16 第五十片 验证同一时间入队、续页插入、撤权、其他主体、回滚、重启和接纳归属。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-jobs)

- 2026-12-21 [阶段 C 联合验收](../../../GensideAI_Native_Harness_PR16_Stage_C_Acceptance.md) 核对原配置、读前和交付前授权、服务混合撤权、真实 ACP 进程退出及 SQLite 交接。

- 2026-12-21 PR-16 第四十九片 真实 SQLite、静态与 Cordis 核对连续两轮及断管、取消、子线程拒绝与空闲交接。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-agent-execution)

- 2026-12-21 PR-16 第四十八片 签名双页、双装配、受控 TLS、失效和零调用验证。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-mcp-inventory)

- 2026-12-21 PR-16 第四十七片 增加真实文件、SQLite 和双面板验收，迁移仍为 27。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-skill-directory)

- 2026-12-21 PR-16 第四十六片 覆盖两条真实受控路由与换版。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-chat-presets)

- 2026-12-21 PR-16 第四十二片 增加普通会话整段历史归属校验与真实签名接纳验收。 [阶段 B 验收](../../../GensideAI_Native_Harness_PR16_Stage_B_Acceptance.md)

- 2026-12-21 PR-16 [阶段 A 联合验收](../../../GensideAI_Native_Harness_PR16_Stage_A_Acceptance.md)覆盖工作区原授予与独立结算、固定页直接定位、非最近专家原请求、双装配和编译进程释放。各场以独立临时 Profile 或数据库运行。
- 2026-12-21 PR-16 第四十一片 按原接纳定位历史专家任务，分别核验首次回执、最近的有效查询和取消结算，复用受信任的本地结果视图。验证静态与 Cordis、签名双面板、两个 Renderer、撤权与断线重挂。历史操作没有新增外发。
- 2026-12-21 PR-16 第四十片 在原生目录或历史执行行核对工作区原读取，受控预览和显式停止均借用本页连接。静态和 Cordis 验证历史与授予观察共存、原授予撤销和替换、跨连接退订隔离。Windows 双签名页验证原结算、空文件、取消防重和丢包恢复。
- 2026-12-20 PR-16 第三十九片 从原生会话显式定位已离槽执行并核对网页摘要，已加载的助手正文只展示一次。定位、执行状态和原摘要独立授权。验证了 SQLite 连续任务、固定窗口、两页签名读取和重挂。
- 2026-12-20 PR-16 第三十八片 在目录或历史观察之外，按需使用本面板第二个名额观察原委派，收起后精确归还。应用协议 66 个请求、8 个通知。验证了旧 Host、两种装配、双面板反复换绑和断线补读。
- 2026-12-20 PR-16 第三十七片 在原执行行核验父子执行、AX 调用与委派结算。双装配 SQLite 和签名双面板专项通过。
- 2026-12-20 PR-16 第三十六片增加原根会话目录批准、历史拒绝和双面板审批竞争、恢复与撤权验收，沿用 SQLite 迁移 27。
- 2026-12-20 PR-16 第三十五片增加目录与固定历史共用原签名连接的停止、并发防重和回执丢失验收，沿用原取消事务与 SQLite 迁移 27。
- 2026-12-20 PR-16 第三十四片增加原根执行的精确只读范围，无迁移。[九态、连续换轮、接纳完整性及撤权](tests/integration/native-thread-turn-read-sqlite.test.ts)和[静态与 Cordis 工作区路由](tests/integration/native-workspace-tool-task-sqlite.test.ts)已核对。
- 2026-12-20 PR-16 第三十三片接入 Profile 级目录提交监听，沿用迁移 27。[工厂和监听释放](tests/lifecycle.test.ts) · [SQLite 实际可见范围与提交](tests/integration/native-thread-list-watch-sqlite.test.ts) · [静态与 Cordis 双装配撤权](tests/integration/native-workspace-tool-task-sqlite.test.ts)

- 2026-12-20 PR-16 第三十二片增加定向观察范围与真实提交验收。[范围与快照](tests/history-query.test.ts) · [并发及撤权](tests/integration/native-thread-history-watch-sqlite.test.ts) · [双装配](tests/integration/native-workspace-tool-task-sqlite.test.ts) · [签名双面板](tests/acceptance/sidebar-thread-transcript.ts)

- 2026-12-20 PR-16 第三十一片增加原根会话的独立历史范围。[快照分页与主体隔离](tests/history-query.test.ts) · [工作区撤权](tests/integration/native-workspace-tool-task-sqlite.test.ts) · [专家版本与私有结果隔离](tests/integration/native-expert-task-sqlite.test.ts)
- 2026-12-20 PR-16 第三十片限制签名目录在 SQL 分页之前可见的根线程。[仓储](tests/repositories.test.ts) · [查询管理线程](tests/integration/native-expert-task-sqlite.test.ts) · [取消管理线程](tests/integration/native-expert-cancel-sqlite.test.ts) · [签名验收](tests/acceptance/sidebar-thread-history.ts)
- 2026-12-20 PR-16 第二十九片验证两个受控 HTTPS 专家的[签名双页结果与撤权清除](tests/acceptance/sidebar-expert-turn.ts)，沿用原 SQLite 记录与迁移 27。
- 2026-12-20 PR-16 第二十八片按管理动作定位持久证据，查询和取消共享原任务前驱。[真实 SQLite 与 HTTPS 双装配](tests/integration/native-expert-cancel-sqlite.test.ts) · [签名双页](tests/acceptance/sidebar-expert-turn.ts)
- 2026-12-20 PR-16 第二十七片分开首次观察和后续查询，复用迁移 27 及已有工具结算。[查询与账本验证](tests/integration/native-expert-task-sqlite.test.ts)
- 2026-12-20 PR-16 第二十六片增加原调用查证和[真实签名侧栏验收](tests/acceptance/verify-native-host-product.ts)，验证[独立专家执行](tests/integration/native-expert-turn-sqlite.test.ts)与[网页工具集隔离](tests/integration/native-browser-turn-control-sqlite.test.ts)。

- 2026-12-20 PR-16 第二十五片增加[双装配只读核对](tests/integration/native-expert-skills-sqlite.test.ts)和[正式 Host 的签名标签验收](tests/acceptance/verify-native-host-product.ts)。

- 2026-12-20 PR-16 第二十四片增加[迁移 27](src/migrations/0027-expert-config-changes.sql)。通过[升级](tests/migrations.test.ts)、[换版事务](tests/expert-config-change-repository.test.ts)、[双装配签名联调](tests/integration/native-expert-config-change-sqlite.test.ts)和[提交故障](tests/integration/expert-config-change-commit-sqlite.test.ts)。

- 2026-12-19 PR-16 第二十三片增加[迁移 26](src/migrations/0026-expert-unregistrations.sql)。通过[原键归档与作用域](tests/expert-registration-repository.test.ts)、[提交结果不明与故障恢复](tests/integration/expert-unregistration-commit-sqlite.test.ts)及[静态和 Cordis 双装配](tests/integration/native-expert-unregistration-sqlite.test.ts)。

- 2026-12-19 PR-16 第二十二片增加迁移 25 与注册回执恢复。通过[版本 24 升级](tests/migrations.test.ts)、[事务与主体隔离](tests/expert-registration-repository.test.ts)、[静态和 Cordis 注册](tests/integration/native-expert-registration-sqlite.test.ts)及[签名双面板和重启验收](#native-product-experts)。

- 2026-12-19 PR-16 第二十一片增加迁移 24 和专家启停持久化。通过[版本 23 升级](tests/migrations.test.ts)、[范围与冲突](tests/expert-settings-repository.test.ts)、[双装配和真实 Profile 重启](#native-product-experts)。

- 2026-12-19 PR-16 第二十片增加[双装配及签名侧栏重试验收](#native-product-experts)，核对同前驱合并、跨文档双向同步、断线恢复、目录换版、端口和写入权交接。SQLite 迁移保持 23。

- 2026-12-19 PR-16 第十九片补充[启动发现订阅与窗口恢复验收](#native-product-experts)，核对真实签名连接、静态和 Cordis 以及 Windows 正式 Host，沿用迁移 23。

- 2026-12-19 PR-16 第十八片加入[正式 Host 专家发布验收](#native-product-experts)，覆盖真实启动身份、HTTPS、签名侧栏及退出交接。沿用迁移 23。

- 2026-12-19 PR-16 第十七片补充[目录与侧栏验收](#sidebar-agent-list)。静态、Cordis 和签名 Chromium 均覆盖真实连接，原授权、任务与迁移 23 不变。
- 2026-12-18 PR-16 第十六片增加[原根任务持续观察验收](#browser-sidebar-progress)。覆盖首读期间的新审批、折叠详情、跨页操作、迟到回执、终态自动回读和按连接核对请求。没有存储结构变更，SQLite 迁移仍为 23。
- 2026-12-18 PR-16 第十五片在[原根委派详情验收](#browser-sidebar-delegation)中增加子流独立推进、终态停止提示、跨页操作、重挂和断线恢复。沿用现有事务与线程提交监听，SQLite 迁移仍为 23。
- 2026-12-18 PR-16 第十四片增加[原根委派详情验收](#browser-sidebar-delegation)，覆盖真实签名读取、静态与 Cordis 持久事实核对、AX 派发中状态和异常投影。SQLite 迁移仍为 23。
- 2026-12-17 PR-16 第十三片验证[签名原根取消](#browser-sidebar-cancel)、等待审批及 AX 派发后停止、保留原决定和双装配退出。复用现有取消事实，SQLite 迁移仍为 23。

- 2026-12-17 PR-16 第十二片以真实签名设置页和侧栏交叉移除工作区待核对登记，增加[丢失回执后的侧栏移除与重新输入](#workspace-sidebar-submit)。核对原始接纳、派发次数、迟到回执、连接释放与 SQLite 写入权交接。迁移保持 23。

- 2026-12-17 增加[侧栏确认移除](#browser-sidebar-submit)及[设置页与核对并发](#browser-sidebar-progress)。核对未送达时零接纳、丢失回执时保留原审批，存储结构和 Host 方法保持不变。

- 2026-12-17 用静态及 Cordis 的 SQLite 和签名产品入口核对网页摘要原接纳。分别验证未送达、回执丢失、重挂和跨页结清，存储结构及迁移 23 保持不变。 [签名场景](#browser-sidebar-submit) · [接纳测试](tests/integration/native-browser-turn-admission-sqlite.test.ts)

- 2026-12-16 增加[工作区侧栏提交](#workspace-sidebar-submit)四个签名场景及原生目录选择交互验收，覆盖未知接纳、原键重试、重挂恢复、预览与撤权。沿用 SQLite 迁移 23。

- 2026-12-16 增加[网页摘要侧栏提交](#browser-sidebar-submit)四个签名场景，从选页、授权、签名接纳核对到审批与结果。复用既有 SQLite 账本与迁移 23。

- 2026-12-16 [侧栏工作区取消](#workspace-sidebar-cancel)增加五个签名场景，核对原任务取消、丢帧、撤权后中断与已完成竞态。沿用 SQLite 迁移 23。

- 2026-12-16 [签名网页摘要验收](#browser-sidebar-progress)扩展到 13 个场景，增加侧栏审批、跨页防重、未确认回执与重挂恢复，核对原决定、实际派发和释放。沿用原持久审批查询与 SQLite 迁移 23。

- 2026-12-15 [工作区签名侧栏验收](#workspace-sidebar-progress)覆盖原任务结果、跨页撤权、在途与已交付正文清除。沿用现有存储结构和迁移 23。
- 2026-12-15 [签名网页摘要验收](#browser-sidebar-progress)增加侧栏正文与原根 Item 对照、空结果、断线重试、跨对话迟到响应及隐藏清理。沿用现有 SQLite 查询与迁移 23。
- 2026-12-15 增加[网页摘要签名侧栏验收](#browser-sidebar-progress)，复用原设置页、真实审批与 SQLite 结果核对。存储结构和迁移保持不变。
- 2026-12-15 增加 [工作区进度签名侧栏验收](#workspace-sidebar-progress)，复用已有的派发闸门、WebSocket 观察和 SQLite 唯一派发核对。无存储结构变更。
- 2026-12-14 取数服务和专用临时凭据已退役。启动 Profile 夹具检查签名扩展在 Native 和传统模式中均不提供旧 API，也无法读取旧服务状态偏好。 [产品验收](tests/acceptance/verify-chromium-native-ipc.ts)
- 2026-12-08 Windows `--python-domain` 专项沿用启动 Profile 夹具，在同一含 Python 的产物上覆盖传统 handler 的回执、Native Host 就绪和启动失败时`Python.start`、`Python.getResult` 和 `Python.terminate` 的 `MethodNotFound`，并回归签名网页摘要。 [产品验收](tests/acceptance/verify-chromium-native-ipc.ts)
- 2026-12-08 Windows 启动 Profile 验收用真实签名扩展取得临时 Tab 和窗口 ID，核对 `TargetInfo` 的两个查询与三个目标事件。在 Native Host 就绪和启动失败时省略旧映射，传统模式返回同一目标的实际 ID。 [产品验收](tests/acceptance/verify-chromium-native-ipc.ts)
- 2026-12-08 Windows 启动 Profile 验收使用临时 Profile 的真实书签和访问记录，对照 Native Host 就绪、启动失败及传统模式下的 CDP 域注册。浏览器退出后只读比较 Chromium `History` 库中的样本，传统模式重启后回读原书签并核对两种样本可删除。Harness 会话历史和 SQLite 迁移 23 延续原契约。 [产品验收](tests/acceptance/verify-chromium-native-ipc.ts)
- 2026-12-08 复用 SQLite 原根助手 Item 点查用于签名 Browser 摘要。验收在迁移 23 上核对正文身份、重查和无成功 AX 证据时的空结果。 [双装配联调](tests/integration/native-browser-turn-control-sqlite.test.ts) · [Windows 产品验收](tests/acceptance/verify-chromium-native-ipc.ts)
- 2026-12-08 扩展签名设置页原根 Turn 状态验收。真实 Chromium 核对运行状态、原终态、查询断线后的状态保留及再查。双装配在原快照回复前和撤权后校验原接纳与 SQLite 状态。 [双装配联调](tests/integration/native-browser-turn-control-sqlite.test.ts) · [Windows 产品验收](tests/acceptance/verify-chromium-native-ipc.ts)
- 2026-12-08 增加签名拒绝的双装配账本验收与真实 Chromium 卡片验收。正常收到回执和回执丢失后只读核对均对应同一决定，沿用迁移 23。 [双装配联调](tests/integration/native-browser-turn-control-sqlite.test.ts) · [Windows 产品验收](tests/acceptance/verify-chromium-native-ipc.ts)
- 2026-12-08 扩展原 Browser 审批只读回执验收。沿用迁移 23，覆盖撤权后读取首份决定、查无决定和精确身份拒绝。 [双装配联调](tests/integration/native-browser-turn-control-sqlite.test.ts)

- 2026-12-08 在 SQLite `COMMIT` 前运行可选同步检查。原 Tab 授予撤回时回滚暂存的审批事实、投影和决定。沿用迁移 23，静态与 Cordis 均通过原决定、并发答复和撤权用例。 [事务测试](tests/unit-of-work.test.ts) · [双装配联调](tests/integration/native-browser-turn-control-sqlite.test.ts)

- 2026-12-08 固定 Browser 原 Turn 审批读取沿用迁移 23。静态和 Cordis 核对原待决审批、撤权、无写入、无派发和 EOF 接管。 [双装配联调](tests/integration/native-browser-turn-control-sqlite.test.ts)

- 2026-12-07 增加真实签名「网页摘要」卡片的选中目标、回执显示及回执丢失验收。 [产品验收](tests/acceptance/verify-native-host-product.ts)

- 2026-12-07 签名 Browser Turn 的原回执从 SQLite 经签名连接交付。静态与 Cordis 验证回执丢失、并发重送和 EOF 接管，沿用迁移 23。 [签名提交联调](tests/integration/native-browser-turn-control-sqlite.test.ts)

- 2026-12-07 可信 Browser Turn 接纳事务保存可选原授予摘要，迁移仍为 23。双装配覆盖同键并发、失效回滚与未知提交收尾。 [双装配联调](tests/integration/native-browser-turn-admission-sqlite.test.ts)

- 2026-12-06 增加丢失接纳回执后核对并续流的真实签名 Chromium 验收。检查原输入、原接纳水位对应的快照、唯一派发及 EOF 接管。 [编译产品验收](tests/acceptance/verify-native-host-product.ts)

- 2026-12-06 增加重开签名设置页从原 Turn 快照水位续流的真实验收。核对交接期间结算、只有原任务被派发、精确退订及 EOF 后的 SQLite 写入资格交接。 [编译产品验收](tests/acceptance/verify-native-host-product.ts)

- 2026-12-06 增加本页新接纳 Turn 的签名卡片事件验收。使用原 SQLite 结算、签名 WebSocket 授予提示与持久事件，核对观察查询、精确退订及 EOF 接管。 [编译产品验收](tests/acceptance/verify-native-host-product.ts)

- 2026-12-06 增加签名连接两类订阅的真实产品验收，核对同一连接内的事件游标、撤权通知、正文隔离、唯一工具派发及 EOF 写入资格交接。 [产品验收](tests/acceptance/verify-native-host-product.ts)

- 2026-12-06 增加真实签名设置页的跨页取消结清补查验收，检查暂停轮询页的单次原 Turn 读取、原连接和原派发，以及 EOF 写入资格交接。 [产品验收](tests/acceptance/verify-native-host-product.ts)

- 2026-12-06 增加真实签名设置页将一条已隐藏的取消移回默认列表的验收，覆盖两页同步、文档重开、原尝试与顺序、零业务 RPC 和 SQLite EOF 写入资格交接。 [产品验收](tests/acceptance/verify-native-host-product.ts)

- 2026-12-06 增加真实签名设置页隐藏一条待核对取消的验收。覆盖两页同步、文档重开、隐藏及展开零业务 RPC、原 Turn 只读恢复，沿用原 SQLite 派发与 EOF 交接检查。 [产品验收](tests/acceptance/verify-native-host-product.ts)

- 2026-12-06 增加真实签名设置页选择待核对取消的验收，覆盖较早记录优先、返回列表和逐条只读恢复。沿用两个原 Turn 的 SQLite 派发及 EOF 交接检查。 [产品验收](tests/acceptance/verify-native-host-product.ts)

- 2026-12-06 新增两个签名设置页的待核对接纳移除验收，逐条检查会话记录、零业务 RPC、原 SQLite 派发及 EOF 后的写入资格交接。 [产品验收](tests/acceptance/verify-native-host-product.ts)

- 2026-12-06 签名 Chromium 增加重开页的原请求显式重试验收。独立 SQLite 连接确认重试前零 Turn，提交后原 Thread 有一个 Turn。双页竞争时返回原回执，Host EOF 后交接写入资格。 [产品验收](tests/acceptance/verify-native-host-product.ts)

- 2026-12-06 签名 Chromium 增加并行接纳验收，验证丢失 A 回执时仍可确认 B，重开后按原输入找回 A。旧的未上送场景继续核对零接纳，两个已接纳请求各保留一次原派发。 [产品验收](tests/acceptance/verify-native-host-product.ts)

- 2026-12-06 签名 Chromium 新增不同原 Turn 的并行取消验收。设置页换票后按原 Turn 反序只读核对，迟到回执不影响其他待核对记录。SQLite 逐一验证原派发及 EOF 后的写入资格交接。 [产品验收](tests/acceptance/verify-native-host-product.ts)

- 2026-12-06 双装配 SQLite 用原 Win32 句柄分别验证取消帧未发送与已发送后丢回执。换票读取原任务，区分运行、正在取消与实际退出后的终态，核对原派发与写入资格释放。 [SQLite 联调](tests/integration/native-workspace-tool-task-sqlite.test.ts)

- 2026-12-06 增加双签名连接的授予提示验收。覆盖私有 IPC 回执未消费、监听启用前零通知、同目录重授、重复撤销以及 SQLite 原派发和 EOF 交接。 [编译产物验收](tests/acceptance/verify-native-host-product.ts)

- 2026-12-06 验收在原产品两连接上限下分别观察已显示预览和在途预览。替换时清理旧正文，撤销后丢弃迟到授权快照。独立 SQLite 连接核对原派发。 [跨页授予验收](tests/acceptance/verify-chromium-native-ipc.ts)
- 2026-12-06 签名扩展验收脚本加入同文档断线、丢弃迟到响应、换票后的原授予恢复和撤权后按原 Turn 查询，复用单次 SQLite 派发及 writer 交接检查。 [断线恢复验收](tests/acceptance/verify-chromium-native-ipc.ts)

- 2026-12-05 真实 Chromium 验收增加原授予下两种恢复路径的预览、本页撤权后迟到结果和同目录重授。原终态继续可读，SQLite 只保留一次原派发。 [签名扩展验收](tests/acceptance/verify-chromium-native-ipc.ts)

- 2026-12-05 真实 Chromium 签名扩展验收增加未提交请求和已接纳丢回执两处断点，关闭并重开原标签页后分别按原请求核对，SQLite 确认零重派。 [跨页验证](tests/acceptance/verify-chromium-native-ipc.ts)

- 2026-12-05 Static 和 Cordis 使用真实 SQLite 验证只读接纳查询。提交前查为空、提交回执丢失后找到原 Turn、路径或授予不符时返回冲突。撤权后仍可核对历史回执，整个查询过程没有新增 Turn 或派发。 [双装配联调](tests/integration/native-workspace-tool-task-sqlite.test.ts)

- 2026-12-05 Static 和 Cordis 用已确认的原回执换票查询在途工作区读取，核对原 Thread、Turn 与接纳序号。显式取消及撤权后继续查询原终态，SQLite 账本仅保留原派发。 [双装配联调](tests/integration/native-workspace-tool-task-sqlite.test.ts)

- 2026-12-05 Static 和 Cordis 的固定工作区联调验证重开连接换票读取同代授予、普通凭据和跨 Profile 票拒绝、授予替换和撤销、EOF 后同 Profile 新代为空。真实 SQLite 中没有因授予查询产生工具派发。 [双装配联调](tests/integration/native-workspace-tool-task-sqlite.test.ts)

- 2026-12-05 静态和 Cordis 的工作区 ToolTask 验收覆盖待发送预览撤权、旧授予接纳拒绝、原接纳回执重查和后继授予隔离。读句柄在途时重复撤权，EOF 仍等原读关闭后交接 SQLite writer。 [双装配联调](tests/integration/native-workspace-tool-task-sqlite.test.ts)

- 2026-12-05 定向预览通过 `toolInvocations.readTask` 在同一 SQLite 读视图定位原记录，复用按 Profile、Thread、主体和 Turn 查询的账本及派发占用。双装配验收覆盖文件改写、换票重查、撤权竞态、UTF-8 边界和原派发只出现一次。 [私有仓储](src/sqlite/repositories/tool-invocation-repository.ts) · [双装配](tests/integration/native-workspace-tool-task-sqlite.test.ts)

- 2026-12-05 静态和 Cordis 的产品工作区授予联调使用私有 JSONL、原生 NTFS 根打开与真实 SQLite，核对错主体、错代、同名目录替换、撤权及 EOF 后 writer 接管。 [联调](tests/integration/native-workspace-grant-sqlite.test.ts)

- 2026-12-05 静态和 Cordis 的产品工作区 ToolTask 通过原 SQLite 接纳、工具账本与 NTFS 句柄验证单次读取。重复请求、授予替换及干净重启均按原凭据核对，撤权或中断在原句柄关闭后结算，与 EOF 并发时观察原 writer 在句柄释放后交接。 [联调](tests/integration/native-workspace-tool-task-sqlite.test.ts)
- 2026-12-05 两种装配都通过正式 WebSocket Client 验证连接票失效、原生读取进入后丢失接纳回执、换票查询及精确取消。编译产品验证成功读取、原账本仅一条工具派发、跨 Profile 拒绝和 EOF 后 writer 接管。沿用 SQLite 迁移 23。 [双装配联调](tests/integration/native-workspace-tool-task-sqlite.test.ts) · [编译产品验收](tests/acceptance/verify-native-host-product.ts)

- 2026-12-07 工作区固定 ToolTask 和 Browser Preset 在同一 Profile 和 SQLite owner 下共用接纳及工具账本。双装配从独立连接核对固定读取的派发和零模型请求、Browser 经审批取得的精确子 Turn 和快照派发，以及 EOF 释放。沿用迁移 23。 [混合联调](tests/integration/native-workspace-browser-coexistence-sqlite.test.ts)

- 2026-12-07 静态与 Cordis 通过正式 Native 产品工厂装配 Browser Preset。同一数据库验证模型请求提交先于本地 SSE 收包、父子精确模型引用、拒绝审批和撤回 Tab 时的零快照派发、未知计量上界时的零网络请求，以及原 writer 退出和后继接管。 [混合联调](tests/integration/native-workspace-browser-coexistence-sqlite.test.ts) · [真实 Chromium 验收](tests/acceptance/verify-chromium-native-ipc.ts)

- 2026-12-07 Browser Preset 双装配沿用 `input_upper_bound_tokens` 落盘固定模型计量结果。HTTP 对端读到本次已提交预留后响应，超预算和上界未知两种情况均验证零生成请求和零 attempt。SQLite 迁移为 23。 [Browser 联调](tests/integration/native-workspace-browser-coexistence-sqlite.test.ts)

- 2026-12-07 Browser 联调和 C6 快照探针使用正式启动配置。独立产品验收核对配置失败时零数据库创建，默认及启用模式的原 SQLite owner 在 EOF 后均可接管。 [产品验收](tests/acceptance/verify-native-host-product.ts)

- 2026-12-07 单 Tab 授予登记回应原私有请求，授予阶段保持零 Turn 记录。静态与 Cordis 继续按原快照调用结算。 [授予联调](tests/integration/native-browser-gateway-sqlite.test.ts)
- 2026-12-05 静态和 Cordis 的原生工作区读取联调验证 SQLite 原核销、拒绝时零正文读取、同值重授仍丢弃原内容、限时关闭持有 writer、原句柄退出后按原 `invocationId` 完成接管。 [真实 SQLite 联调](tests/integration/workspace-read-sqlite.test.ts) · [编译验收](tests/acceptance/verify-host.ts)

- 2026-12-05 静态和 Cordis 的 NTFS 写入约束联调覆盖原派发、同请求返回原 Turn、实际 Job 退出和 ACL 收尾、后继 SQLite writer 接管及 `required` 零启动。 [SQLite 双装配](tests/integration/subprocess-sqlite.test.ts) · [编译验收](tests/acceptance/verify-host.ts)

- 2026-12-05 单轮 ACP 通过真实 Windows Job stdio 验证原会话取消、根及成员退出、崩溃零重派及后继 SQLite writer 接管。 [静态和 Cordis 联调](tests/integration/acp-driver-sqlite.test.ts) · [Windows 编译验收](tests/acceptance/verify-host.ts)

- 2026-12-05 静态和 Cordis 用真实 Windows Job 后端验证原 ToolExecutor 派发、运行中撤权与进程树退出。限时 shutdown 保留 SQLite writer，待原 Job 成员、管道与原执行资源退出后释放。 [真实进程 SQLite 联调](tests/integration/subprocess-sqlite.test.ts)

- 2026-12-05 Windows 单 Profile 独立产品验收先通过 Core 向同一迁移 23 数据库写入两个 Profile 的真实 Thread，再由签名扩展核对列表、指定读取及写入拒绝。已有 writer 或遗留非终态 Turn 时拒绝启动。正常 EOF 后验证 loopback 端口重绑和 SQLite owner 交接。 [编译产品验收](tests/acceptance/verify-native-host-product.ts)

- 2026-12-05 Windows Native Host 与 Harness Client 共用单 Profile 迁移 23 数据库。静态和 Cordis 核对连接及附件授权、端口冲突回滚和 EOF 后写入资格交接。真实 Chromium 场景把公开事件的父子 Turn 与 SQLite 中的原快照 `invocationId` 对齐。 [双入口联调](tests/integration/native-control-plane-sqlite.test.ts) · [Chromium 验收](tests/acceptance/verify-chromium-native-ipc.ts)

- 2026-12-04 Windows Native Gateway 由 Chromium 从显式 Profile 路径选择 SQLite 文件，使用原迁移 23 和写入 owner。静态与 Cordis 的绑定用例覆盖握手和授予的主体错配以及 EOF 后释放。 [SQLite 联调](tests/integration/native-profile-binding-sqlite.test.ts) · [Chromium 验收](tests/acceptance/verify-chromium-native-ipc.ts)

- 2026-12-04 Native Gateway 授予与退出证据复用原工具调用账本和 SQLite 迁移 23。双装配联调核对快照、撤权、回执丢失与原调用唯一性，Windows 验收脚本另用 Chromium 获取原生 AX 树并验证 EOF 后 owner 接管。 [SQLite 联调](tests/integration/native-browser-gateway-sqlite.test.ts) · [实进程脚本](tests/acceptance/verify-chromium-native-ipc.ts)

- 2026-12-04 增加 Windows 私有 stdio 的在途 owner、正常 EOF、阻塞写入和资源交接验收，沿用 SQLite 迁移 23。 [Chromium 验收](tests/acceptance/verify-chromium-native-ipc.ts)

- 2026-12-03 迁移 22 接入 Plan 草稿和确认事件，并验证 v21 升级保留原 Goal、Workflow 和 Job 关联。 [Plan 联调](tests/integration/plan-sqlite.test.ts)

- 2026-12-03 迁移 21 接入持久 Goal，基于原 Job 事务推进，跨重启沿用该 Job 结算路径核对原 Turn 与 Item。 [双装配联调](tests/integration/goal-sqlite.test.ts)

- 2026-12-03 Job 选择增加按既有顺序让位的游标。真实 SQLite 双装配验证原队首无维护权限时另一任务完成，权限恢复后原任务继续取得认领。迁移 16 统一行尾格式。 [联调](tests/integration/jobs-sqlite.test.ts)

- 2026-12-02 接入前台委派原结果与幂等恢复，复用 SQLite 迁移 12。真实联调覆盖父模型读取子结果、提交确认丢失及独立进程硬退出。 [联调](tests/integration/delegate-agent-sqlite.test.ts)

- 2026-12-02 SQLite 迁移 12 支持可选 Preset 引用。独立连接核对根和可信子接纳、原模型请求与工具占用，撤销后保留已经提交的原事实。 [联调](tests/integration/preset-sqlite.test.ts)

- 2026-11-30 将可选 Skill 引用接入迁移 11 的既有 SQLite 接纳与原工具账本。

- 2026-11-30 使用迁移 11 的既有接纳及 attempt 记录核对目录换版，双装配撤销版本和主体授权均验证零 HTTP 派发。

- 2026-11-29 受管固定子进程双装配通过真实 Executor。独立 SQLite 读连接验证先核销再启动、拒绝不启动和限时停机期间的写入资格；用原 PID 核对取消后的实际退出。[SQLite 用例](tests/integration/subprocess-sqlite.test.ts)
- 2026-11-29 工作区只读工具在静态与 Cordis 各通过 6 项真实 SQLite 验收。独立连接核对文件打开前的核销和原调用结果，撤权、取消与路径拒绝不向模型、公共事件或账本交付文件正文，SQLite 沿用迁移 11。 [SQLite 用例](tests/integration/workspace-read-sqlite.test.ts)
- 2026-11-29 文件和进程双装配接入共享 Sandbox。要求 OS 隔离时零打开和零启动。原进程实际退出后仍保留在途租约时，独立连接确认 Host 继续持有 SQLite 写入资格，直到同一关闭任务完成。 [文件用例](tests/integration/workspace-read-sqlite.test.ts) · [进程用例](tests/integration/subprocess-sqlite.test.ts)
- 2026-11-29 DeepSeek 双装配在私有 attempt 已提交后注入撤权、同值重授和读取取消，均验证零 HTTP 请求、零工具派发且原 attempt 如实结算；合成密钥只到达测试对端的授权头。[Provider SQLite 验收](tests/integration/deepseek-provider-sqlite.test.ts)
- 2026-11-29 Windows Cordis exe 通过实际 Fiber 注册的工具与观察者跑完同一 Turn。两种 exe 的审批、持久事件、历史投影和关闭证据一致。 [CordisReady 门禁](../../../GensideAI_Native_Harness_Implementation_V1.md#cordis-ready-gate)
- 2026-11-29 C6 验收将两种独立 exe 分别复制到临时目录执行。正式 Client 创建 Thread 后读到同一投影和首条持久事件，SQLite 迁移版本和关闭后的写入资格通过独立连接核对。 [Windows 验收](tests/acceptance/verify-host.ts)
- 2026-11-29 DeepSeek 单次调用的 8 项 SQLite 双装配回归通过，沿用现有模型与工具账本。 [Models 文档](../models/README.md) · [验收](tests/integration/deepseek-provider-sqlite.test.ts)
- 2026-11-29 Turn 通知双装配的 8 项 SQLite 回归通过，独立连接核对事件、投影、回滚和观察者退出前后的写入资格。 [验收](#turn-提交后通知的-sqlite-验收)
- 2026-11-29 增加模型准备 Hook 的真实 SQLite 双装配测试，核对逐步收紧、派发前快照和压缩后预算。 [验收](tests/integration/model-prepare-hooks-sqlite.test.ts)
- 2026-11-29 增加上下文 Hook 双装配验收和真实压缩重组回归，使用现有模型尝试与检查点仓储。


- 2026-11-29 迁移 11 支持本地委派父子外键、固定占用版本、同事务预留和双流核对。Windows 上的静态与 Cordis 复用同一套真实 SQLite 验收。 [事务与测试](#本地委派事务与预算)

- 2026-11-28 Native Loop/真实 WS 集成与新进程分页恢复使用同 fixtures 分别运行静态和 Cordis Boot。共享计数工具允许由 Fiber 注册，派发仍走原 Executor、授权和持久账本。Windows 编译验收增加双装配选择，核对两种 Host 退出后的端口重绑和同库 owner 交接；根 Harness 3,372 项通过。[Boot 对比证据](../boot/README.md#验证) · [编译验收](../../../apps/server/README.md#c6-windows-编译验收)

- 2026-11-25 C5 复用已提交 SQLite 事件窗口提供 WebSocket 事件查询和回补。真实闭环同时验证持久审批、跨 Profile 行过滤、断线继续执行、完整 Item 历史和关闭。接纳与 Item 仓储先收窄事实类型，再读取其关联字段。 [端到端测试](tests/integration/native-loop-sqlite.test.ts)

- 2026-11-17：创建 storage 目录及架构 README，记录首期文件职责、契约复用、事务/ownership/历史边界、实施顺序和待验证内容；未创建运行时实现或修改已有模块。
- 2026-11-18：按用户明确要求补齐全部具名源码、迁移、测试占位文件及 fixtures 目录；复用现有 Core 包的基础配置，暂不公开包入口，不登记占位迁移。34 个文件、目录和 JSON 配置检查通过，本地 TypeScript 编译通过；尚无运行时实现或实际业务断言。
- 2026-11-18：补齐 api.ts 构造与生命周期契约，新增可信范围解析及 Profile/Thread 范围结果、投影注入、容量限制和独立 owner；直接复用 core-api/protocol 类型，日志模式范围参考 DeepSeek。新增 storage.types.ts 编译期正反向检查，本地 TypeScript 与 Biome 检查通过；未迁入上游运行代码，未选择驱动、公开包入口或实现工厂、授权、Host 隔离及数据库关闭。
- 2026-11-18：实现 connection.ts，以 Bun 内置 SQLite 驱动适配 DeepSeek 的打开和收尾流程，补齐配置核对和事务感知的底层关闭。真实 SQLite 的连接测试、TypeScript 和 Biome 检查通过。下一层为迁移。
- 2026-11-18：实现 migrate.ts 和内联迁移清单，建立首期 Schema。页数限制实测发现 Bun 1.4.2 的 `db.exec()` 会漏报部分 DDL 执行错误，迁移改用预编译语句逐条执行并核对事务收尾。
- 2026-11-18：实现 connection-lease.ts 的单连接 FIFO、容量限制、排队与交接取消及停机排空。补充 lifecycle.test.ts，使用真实 SQLite 验证异步事务交接与停止边界。
- 2026-11-18：实现 access-scope.ts。复用持久化端口与协议 JSON 校验，新增逐次授权、冻结快照、Profile/Thread 条件绑定和写入目标校验。补充 scope-and-host.test.ts 的范围测试，生产授权与 Host 写入隔离留待接线。
- 2026-11-18：实现 host-ownership.ts 和版本 2 迁移。新增持久写入资格、核验后的条件交接、同连接写事务核对及按代次释放。补充版本 1 升级和双连接交接测试，生产 Host 核验留待 boot 接线。
- 2026-11-19：实现 transaction-context.ts，在一次回调内统一管理仓储方法的有效期、失败原因与在途操作。补充 unit-of-work.test.ts，统一读写入口和提交结果分类留待接线。
- 2026-11-19：实现 unit-of-work.ts，复用 SQLite 租用、访问范围、Host 门禁及事务上下文。接入读快照、写事务和四种写入结果，用最小仓储夹具及真实 SQLite 验证，生产仓储和提交一致性检查留待装配。
- 2026-11-19：实现 event-store.ts，复用现有事件契约、范围与事务上下文，补齐 SQLite 事件位置分配、只追加写入、事务批次及固定窗口读取。补充真实 SQLite 测试，并将 `now` 的注释与已声明的协议时间文本类型对齐。
- 2026-11-19：实现 thread-repository.ts 的创建、快照、比较更新和授权列表，并接入 pagination-cursor.ts 的实例内 Thread 列表签名游标。事件与 Thread 测试共用真实存储装配，补充投影水位、筛选及续页验证。
- 2026-11-19：实现 turn-repository.ts 的接纳插入、一致快照与状态比较更新。适配 Codex 的旧状态写入门槛，复用既有协议终态判定和迁移约束。扩展共享测试装配，使用真实 SQLite 验证 Turn 写入、隔离和回滚。
- 2026-11-19：实现 item-repository.ts 的当前读取、插入和旧 `lastSeq` 比较更新。为待装配的私有 Storage 配置补充 Core `projectItemEvent` 注入，复用本事务事实核对 UTF-16 增量和完整快照。补齐真实 SQLite 测试，历史读面留待单独装配。
- 2026-11-19 实现 admission-repository.ts 的授权点查和首次插入。复用协议校验、事务范围和事件批次，关联已保存的 Turn 和用户输入，并记录 Codex SQL 适配及 DeepSeek 事务参考。补充真实 SQLite 回滚、重开和 Core 原请求重放验证。
- 2026-11-19 实现 checkpoint-repository.ts 的版本化边界读取、不可覆盖插入及公共数据校验。接入共享 SQLite 测试装配，使用实际 Core 验证从检查点回放后缀和重开读取。
- 2026-11-19 实现 validate-commit.ts。复用事件和仓储的同步读取与 Core 投影器，登记首次写入并在事务收尾核对实际事实、投影、接纳和检查点。通过共享 SQLite 装配验证失败回滚与实际 Core 接纳重开。
- 2026-11-19 实现 history-query.ts 固定水位的历史投影和续页。复用同版本检查点、Core 投影器、事件窗口与签名编码，并用实际 Core 历史入口验证跨事务续读。
- 2026-11-19 实现 `createSqliteStorage()` 并开放工厂与类型子路径。工厂与测试共用读写视图，接入强制提交校验、可信 Host 交接和启动失败收尾。并发关闭共享同一次排空和释放结果。新增六项公共工厂测试。
- 2026-11-19 补齐 Core 与 SQLite 集成测试及独立进程崩溃恢复测试。两套用例共用真实工厂接线，覆盖正常结算、取消后排空、重开历史、未提交写入被丢弃及确认丢失后按原凭据重试。
- 2026-11-20 同步 Storage 的 workspace 锁记录，接入默认测试与 CI 动态矩阵，复用现有 Bun 执行器及 JUnit 汇总。移除未被使用的行编解码占位文件，同步仓储校验说明及 TypeScript 配置格式。
- 2026-11-20 修复工厂在拒绝外部库或旧 Host 时改写日志模式、同一租约嵌套读写自锁，以及时钟、事件 ID 和 Item 投影器异步失败引发未处理拒绝的问题。复用原有迁移、Host 授予和失败收尾。日志配置顺序参考 Codex 的 SQLite 连接初始化，租约使用 DeepSeek Agent 源码中同样的 Node 异步上下文机制，并按本实例当前租约识别重入。同步钩子共用 Storage 原有 Promise 检查，并沿用 Core 通过原生 then 观察拒绝的做法。 [Codex SQLite 连接](../../../../../../codex/codex-rs/state/src/sqlite/connection.rs) · [DeepSeek Agent](../../../../../../deepseek-harness/packages/core/agent/src/index.ts) · [Core 同步完成检查](../core/src/synchronous-completion.ts)
- 2026-11-21 登记版本 3，接入私有工具准备快照的首次接纳和授权点查。新增真实 SQLite 用例验证版本 2 升级、全库去重、范围隔离、回滚及重开，Storage 全部 121 项测试通过。审批与派发结算随后续批次接入。
- 2026-11-21 登记版本 4，实现审批请求、决定、撤回及一次性消费，补齐工具状态比较、占用、派发、结算及效果证据。集成测试通过真实 Executor、Core 适配和 SQLite 核对两处独立进程退出窗口。
- 2026-11-21 工具账本集成测试接入真实 PolicyService，共用现有授权、占用和审批消费读面。新增 Hook 变换、撤权、策略换版的组合验证，权威规则由测试夹具提供。Storage 全部 133 项测试和 CI 套件选择 17 项测试通过。
- 2026-11-22 登记工具占用预算索引，复用原调用行提供同事务次数核验。验证版本 4 升级保留历史占用。
- 2026-11-21 迁移清单显式引用 SQL 文本声明，供 Boot 导入 SQLite 工厂时复用。提取已有集成夹具的 Core 参数，供 Boot 装配测试使用。 [Boot 装配测试](../boot/tests/core-bootstrap.test.ts)
- 2026-11-22 登记迁移 6，保存私有模型请求、结果与 usage，支持从原输入、模型及工具记录进行一致读取。真实 SQLite 验证版本 5 升级、派发前提交可见性、取消、提交确认丢失、权限隔离、工具反馈与重开。 [仓储](#私有模型调用仓储)
- 2026-11-23 通过真实 SQLite 读出原接纳历史，用 Context 组装固定模型请求，并通过 Core 单次监督验证入账与 FakeModel 派发使用的输入一致。 [模型账本集成测试](tests/integration/model-attempt-sqlite.test.ts)
- 2026-11-23 登记迁移 7 并接入私有上下文压缩检查点。新增 6 项文件库集成和 1 项迁移测试，覆盖模拟提交确认丢失后重开点查、隔离、同水位顺序、冲突、回滚及损坏拒绝。149 项 Storage、36 项 Compaction、19 项 Context、1368 项 Core 和 49 项 Boot 测试通过，Harness 类型检查及改动范围 Biome 检查通过。 [压缩检查点集成测试](tests/integration/context-compaction-sqlite.test.ts)
- 2026-11-24 历史查询只消费普通步骤，辅助摘要继续在原模型账本保留完整请求、结果和用量。新增 8 项 Core 压缩组合测试，Storage 157 项通过。 [压缩执行集成测试](tests/integration/context-compaction-sqlite.test.ts)
- 2026-11-24 登记迁移 8，在模型请求的同一写事务核对累计次数与 token，并保存输入上界。真实 SQLite 验证旧库升级、预留重开读取和辅助摘要与普通模型共享额度。 [模型账本集成测试](tests/integration/model-attempt-sqlite.test.ts)
- 2026-11-24 模型余额预读和接纳共用 SQLite 账本扣减规则。真实文件库验证普通步骤消费已配对工具历史，以及压缩后使用更新的模型额度。 [普通步骤集成测试](tests/integration/model-attempt-sqlite.test.ts) · [压缩步骤集成测试](tests/integration/context-compaction-sqlite.test.ts)

- 2026-11-25 有效历史读取复用原检查点格式和授权事务，支持中间区间与嵌套摘要。真实文件库验证原始历史超限后的普通模型派发，以及部分压缩后保留的工具反馈。 [压缩回归](tests/integration/context-compaction-sqlite.test.ts) · [工具回归](tests/integration/native-loop-sqlite.test.ts)

- 2026-11-25 公共投影改为每 32 条事件落一份完整快照，每版本保留 3 份。普通事务只核对受影响的行。临时 SQLite 验证 16 轮写入、固定历史重开回放、跨两个间隔的同批校验失败回滚，以及旧库分组轮转。 [文件库测试](tests/integration/core-sqlite.test.ts) · [批次回滚](tests/repositories.test.ts)

- 2026-11-25 扩展 Native Loop 的真实传输回归，覆盖未结算模型的持久首段、取消保留正文、超限完成事件的回补与历史响应。

- 2026-11-25 SQLite 为取消和审批预留两笔等待操作，按类 FIFO 并限制连续控制操作数。订阅按页回补，追平后由提交提示唤醒。真实测试覆盖连接排队、并发订阅、审批和取消。 [租约测试](tests/lifecycle.test.ts) · [真实传输测试](tests/integration/native-loop-sqlite.test.ts)

- 2026-11-25 增加仅 Storage owner 持有的分页启动扫描，沿用非终态 Turn 部分索引和原 Host 交接。独立进程硬退出验证新进程只凭数据库路径和自身 Host 身份发现三项遗留执行。 [硬退出回归](tests/integration/crash-recovery.test.ts)

- 2026-11-27 源码联调与编译产物共用 Native Loop、FakeModel、只读工具和 SQLite 装配。Windows 验收直接观察同库的运行 owner、退出后的空 owner 和后继 owner。启动、释放与认证沿用本仓库 Boot 和 WebSocket。Codex app-server 的 Rust 启动入口及 DeepSeek SDK Server 的 Cordis Context 仅用作边界对照。[共享装配](tests/fixtures/native-loop.ts) · [进程外验收](tests/acceptance/verify-host.ts) · [构建与运行](../../../apps/server/README.md#c6-windows-编译验收)

- 2026-11-28 Windows x64 / Bun 1.4.2 通过模型请求中与取消中的双装配硬退出验收，覆盖 8 个恢复组合与 4 个拒绝启动场景。`bun run test:harness` 通过 10 个包类型检查、84 个测试文件和 3,403 项测试。[专项回归](tests/integration/native-loop-crash-recovery.test.ts)

- 2026-11-28 增加显式授权的 SQLite Item 投影恢复。静态及 Cordis Boot 覆盖完整日志与检查点后缀，另有跨 Thread 回滚、范围限制和冲突拒绝。Windows x64 / Bun 1.4.2 专项 6 项通过，`bun run test:harness` 通过 10 个包类型检查、85 个测试文件、3,409 项测试。复现命令为 `bun test packages/harness/storage/tests/integration/projection-rebuild.test.ts`。

- 2026-11-28 补齐 CoreReady §16.2 第 10 项。静态及 Cordis 各覆盖健康、无 exporter、sink 抛错、队列满、取消、诊断关闭超时和 EventStore 写入失败。测试同时检查实际导出内容与故障时的累计缺口。全量回归通过 11 个包类型检查、87 个文件和 3,426 项测试。SQLite 协议与迁移版本沿用原版。[本地诊断](../observability/README.md)

- 2026-11-29 迁移 10 接纳独立 MCP 来源，增加按授权查询、预算排他占用和 Host 接管后的原证据核对。两种装配各通过 6 个真实 SQLite 用例，覆盖进程硬退出及工具实际执行计数。 全量通过 11 个包类型检查、88 个文件和 3,439 项测试。 [验收及上游依据](#无-thread-的外部-mcp-私有审计)

- 2026-11-30 接纳仓储保留可选出站 MCP 版本绑定，独立 Windows Host 验证真实调用和 SQLite 写入资格交接。 [独立验收](tests/acceptance/verify-host.ts)

- 2026-11-30 接纳仓储支持 A2A 专家引用，沿用迁移 11。

### SQLite 12 远端专家任务

迁移 12 添加私有 `harness_expert_tasks`。绑定行以 Profile、主体、Thread 和本地任务 ID 精确查询，外键及登记时的仓库检查关联原模型工具和唯一派发占用版本。一笔短事务先保留首次提交。远端应答后，第二笔短事务使用原版本更新观察结果。两次写入都支持原身份和精确版本的只读核对。已有数据库升级后保留原接纳、账本、投影及事件。 [迁移](src/migrations/0012-expert-tasks.sql) · [仓库](src/sqlite/repositories/expert-task-repository.ts)

- 2026-12-02 `rollout/export` 复用读事务中的固定事件分页，缺页或索引不一致时拒绝完整导出。独立 SQLite 连接核对导出事件、原接纳版本与导出前后的写入情况。协议、事件和投影版本保持 1，迁移保持 12。 [双装配联调](tests/integration/rollout-export-sqlite.test.ts)

- 2026-12-02 Browser Tab 的不透明引用进入原父子工具 intent，活租约只归当前 Host。正式 Client 触发双装配的审批、子快照、撤权和取消，独立 SQLite 连接核对派发及结算。另在子接纳提交回执丢失、快照实际进入两个边界硬退出，使用新 Host 恢复原委派并验证零重派。沿用迁移 12。 [SQLite 联调及恢复](tests/integration/browser-delegation-sqlite.test.ts)

- 2026-12-03 双装配使用真实 stdio ACP Agent，独立 SQLite 连接回读精确 ACP/Preset 引用、助手 Item 与原终态。本地模型 attempt 和工具核销均为零。Windows 独立产物运行同一测试 Agent，SQLite 迁移保持 12。 [ACP 联调](tests/integration/acp-driver-sqlite.test.ts) · [编译验收](tests/acceptance/verify-host.ts)
