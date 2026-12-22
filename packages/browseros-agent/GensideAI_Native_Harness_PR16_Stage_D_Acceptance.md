# GensideAI Native Harness · PR-16 阶段 D 验收

Windows x64 · Bun 1.4.2 · 2026-12-22（北京时间）

[操作入口](#stage-d-paths) · [启用与授权](#stage-d-permissions) · [方法和数据](#stage-d-contract) · [复用](#stage-d-reuse) · [业务矩阵](#stage-d-matrix) · [工程验证](#stage-d-verification) · [限制和工作树](#stage-d-boundaries) · [文件清单](#stage-d-files)

**验收结论**　阶段 D 第五十、五十一、五十二片分别验收通过，联合矩阵 D01～D16 全部通过。默认未授权时不开放任务执行、导出或下载。启用前请按用途核对[受信配置与依赖](#stage-d-permissions)。签名产品、受控夹具、解压扩展及补充测试的覆盖范围分别列明。

本轮从[阶段 C](GensideAI_Native_Harness_PR16_Stage_C_Acceptance.md)的实际工作树继续，交付第五十至五十二片。普通原生对话以第四十二片为回归基线。第四十三至四十五片不计入已完成范围。阶段 E、PR-17、旧版调度改造及跨领域编排均不在本次交付内。

<a id="stage-d-paths"></a>
## 三条操作路径

| 功能 | 用户操作 | 可核对的结果 |
| --- | --- | --- |
| [50 · 后台任务](GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-jobs) | 主页导航选择「原生任务」，或从旧「定时任务」选择「查看原生任务」。在「后台任务」输入文本并显式提交。选择列表中的任一获准任务，展开进度，必要时确认取消。 | 每次新提交创建独立后台根。任务按原始入队次序倒排。切到较早任务可核对其八态、时间、优先级、可用期限、原执行和独立事件序号。关闭页面不取消执行。 |
| [51 · 工作流](GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-workflow) | 在同一页面切到「工作流」，选择 Host 已发布的定义，输入文本并显式启动。直接运行可按原运行查看。排队运行先核对父任务，出队后可在父任务与运行之间跳转。 | 展开节点看定义版本、原会话、关联 Job、Turn、输入检查点、条件与工具结算。可以单独看到等待、未命中、跳过、失败和执行中取消。检查父任务与运行各自终态。 |
| [52 · 诊断与下载](GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-diagnostics) | 选择原生历史中的会话或执行，展开「会话诊断与导出」或「执行诊断与上下文」。后台任务及有原执行的工作流节点也可查看执行诊断。确认范围后生成文件，再点「下载文件」。 | 可见有界诊断、可证实的上下文来源、计量、压缩记录和可用操作。普通原生文本会话可按固定水位导出 JSONL。执行行只提供获准的诊断 JSON。传输中可停止，已保存文件由用户管理。 |

[独立路由](apps/app/screens/scheduled-tasks/NativeTasksPage.tsx)为 `#/scheduled/native`。进入、展开、刷新和重新挂载只读。原生任务中心无需旧服务在线，旧 `#/scheduled` 的创建、预填、运行结果及旧对话的操作继续走原数据源。保留 6 个 Sidebar Slots，输入、确认、审批和停止权仍在 Shell。

### 操作丢失时

- 接纳回执丢失后，在原目录点「核对原接纳」。持久原键、版本、用途和文本摘要必须相符。未查到时明确保留不确定性，只有核对过该请求才能确认移除本地登记。移除不会停止 Host。
- 取消需要勾选确认。丢回执后点「核对原取消」，只查原任务或运行。正在取消和实际终态可查，但无法据此确认是哪一次请求生效。不会自动补发提交、取消、导出或下载。
- 同一 Profile 和主体的标签页通过 Web Locks 与扩展会话登记协调。按业务保留一条待核对记录，跨入口拦截同一父任务的重复取消。登记只包含原定位、请求标识、用途、版本或摘要，未保存输入正文或票据。个人选择按页面和握手身份隔离。重启后先核对新授权，再按原请求查证。完整退出浏览器后以 Host 的持久目录为准。
- 只读列表保留已选择的原身份。切换主体、失去授权或断线使旧读取与导出失效。换票后重取基线。旧 Host 缺少接口、额度用尽或观察不可用时提供不可用、重连或手动刷新的明确状态。

<a id="stage-d-permissions"></a>
## 启用条件与权限

由部署方在正式 Native Host 的可信启动环境设置下列**绝对路径**。两个文件均为最多 32 KiB 的本地 UTF-8 JSON，字段 `profileId` 与 `subjectId` 必须匹配签名连接。`revision` 为 1～64 个字母、数字、点、连字符或下划线，`grants` 非空且不重复。权限默认关闭。替换或撤回清单会使原授权失效，发布新配置需要重新启动 Host。路径、模型凭据和端点不会下发给页面。参见[清单读取](apps/server/src/harness/native-product-manifest.ts)。

| 配置 | 允许项与前置条件 |
| --- | --- |
| [`HARNESS_NATIVE_JOBS_CONFIG`](apps/server/src/harness/native-product-jobs-config.ts) | `grants` 可列下表中的 Jobs 和 Workflow 请求。可用 `workflows` 发布受信模板子集，省略时没有可执行模板。允许查阅已有记录不要求模型在线。 |
| 独立后台模型 | Agent 任务与含 Agent 的模板要求 `HARNESS_NATIVE_JOBS_PRESET=1`、对应 [DeepSeek-V4.1-Flash-1017 固定模板](packages/harness/models/src/adapters/deepseek/input-token-estimate.ts)的 `HARNESS_NATIVE_JOBS_PROMPT_REVISION=08c8657f02291e11b6f6b63e0e16014f8e748518`、受控部署地址 `HARNESS_NATIVE_JOBS_BASE_URL` 和 Host 专用的 `HARNESS_NATIVE_JOBS_API_KEY`。四者缺一均不启用该模型。只使用该用途的 Native Loop、固定预算及零工具权限。没有借用普通对话、网页、文件、专家、MCP 或 ACP 的执行授权。 |
| [`HARNESS_NATIVE_DIAGNOSTICS_CONFIG`](apps/server/src/harness/native-product-diagnostics.ts) | `grants` 从 `diagnostics/read`、`context/read`、`diagnostics/export`、`rollout/export`、`artifact/read` 分别选择。可选 `retentionMs` 为 100～900000 毫秒，`artifactRetentionMs` 为 100～300000 毫秒，省略时分别采用上限。 |

以下是两个**独立文件**的最小示例。示例中的身份须由部署方填入与启动握手一致的值。它们只说明启用条件，本轮未改写用户的实际配置。

任务清单示例只允许读取、观察和本地统计，不需要模型。要允许取消该运行，须另授 `workflow/cancel`。

```json
{
  "profileId": "example-profile",
  "subjectId": "example-subject",
  "revision": "d1",
  "grants": [
    "workflow/list",
    "workflow/read",
    "workflow/admission/read",
    "workflow/submit",
    "jobs/watch"
  ],
  "workflows": ["measure"]
}
```

诊断清单示例只打开读取。需要文件时按用途另加 `diagnostics/export` 或 `rollout/export`，并独立授予 `artifact/read` 才能下载。

```json
{
  "profileId": "example-profile",
  "subjectId": "example-subject",
  "revision": "d1",
  "grants": ["diagnostics/read", "context/read"]
}
```

要启用完整路径，按用途增配。独立文本提交需要 `jobs/list`、`jobs/read`、`jobs/submit` 和 `jobs/admission/read` 及上表的独立模型。查看进度和取消分别追加 `jobs/events/read`、`jobs/cancel`。工作流的直接启动需要 `workflow/list`、`workflow/read`、`workflow/submit`、`workflow/admission/read` 和至少一个获准模板。排队型还需要前述四项 Jobs 权限。两类目录以 `jobs/watch` 接收实时变化。启用保存时，在诊断清单中选择 `diagnostics/export` 或 `rollout/export`，并同时授予 `artifact/read`。配置换版后用新 Host 重新握手。

### 受信工作流

| 模板 | 实际节点 | 附加限制 |
| --- | --- | --- |
| `summary` | Agent 提炼摘要 | 直接运行 |
| `review` | Agent → Agent | 第二个节点读取已保存的首节点结果 |
| `measure` | 单 ToolTask | 只统计 Unicode 字符，允许无模型授权运行 |
| `summary-measure` | Agent → ToolTask | 工具处理原摘要 |
| `measure-report` | ToolTask → Agent | 按工具调用及版本核对统计结果 |
| `conditional` | Agent → 条件 ToolTask | 仅符合「处理」条件时统计，未命中时保留跳过证据 |
| `queued-summary`、`queued-review` | 父 Job → 单 Agent 或顺序双 Agent | 分别核对父 Job 和运行的读写权，未增加排队工具形态 |

[定义工厂](packages/harness/boot/src/factories/workflow-template.ts)只接受受信选择和有界文本。签名原文限 4096 个 UTF-8 字节，含 JSON 转义后限 6144 字节。页面不能输入内部图、任意执行目标、脚本、工具参数、环境变量、权限或预算。`measure_text` 只接收 Host 为原 ToolTask 构造的输入，不具备文件、网络或凭据权限。

<a id="stage-d-contract"></a>
## 请求、授权与数据变化

协议从 80 请求、10 通知变为 **96 请求、11 通知**。第五十片增加 7 请求、1 通知，第五十一片增加 5 请求，第五十二片增加 4 请求。应用协议、私有 IPC、事件和投影版本均保持 1。完整映射见[协议 README](packages/harness/protocol/README.md)。

| 方法 | 请求的用途和边界 |
| --- | --- |
| `jobs/list`、`workflow/list` | 分别核权。先按 Profile、主体、来源、根类型及授权 Thread 过滤，再按持久排序键降序取至多 6 行。目录不复用 worker 候选选择器，系统派生节点不作为独立 Job 发布。 |
| `jobs/read`、`jobs/events/read` | 按 `threadId + jobId` 核对。进度另需详情权，使用原 Job 的 `afterSeq`，每批最多 8 条。检查序号、归属和水位，保留最近 64 条。无请求原文、认领令牌或私有错误。 |
| `jobs/submit`、`jobs/admission/read` | 提交还要求列表、详情、接纳核对权及独立模型。只允许 `new-root`。原 `jobRequestId`、用途、精确版本、文本摘要绑定。同一事务准备专用根与入队。核对无需重传正文。 |
| `jobs/cancel` | 另需详情权。确认后只取消原身份。排队工作流父任务还须通过工作流取消授权。没有发布 `maintain`。 |
| `jobs/watch` → `jobs/changed` | 至少具备一项目录权限才可观察。只发变化或不可用提示。两张目录共用同一观察，切页交接原连接。仅队列、派生结算、检查点改变也能触发。回滚、空变化、越权或其他主体无提示。 |
| `workflow/read` | 精确核对 `threadId + workflowRunId`，父任务、原定义、节点根、原 Job / Turn 与原派发链独立重验。读不到的节点不能借父任务越权取回。 |
| `workflow/submit`、`workflow/admission/read` | 提交还需要列表、详情、接纳核对权和可运行定义。按 `requestId + choice + revision` 及规范文本摘要核对。版本、选择或输入冲突拒绝。排队型还要求父任务列表、详情、提交及接纳核对。 |
| `workflow/cancel` | 另需读取原运行。经原取消决策传递到实际节点，排队形态同时核对父任务权。终态来自原推进器。 |
| `diagnostics/access` | 从诊断清单派生当前范围内可用操作。必须有原主体、根与已接纳执行证据。执行级查询另核对 `turnId + acceptedSeq`。不授予通用历史、模型、文件或执行权。 |
| `diagnostics/read`、`context/read` | 诊断与上下文分权。后台原执行须另外具备 `jobs/read` 或 `workflow/read`。公开压缩正文还需独立历史授权前后相同。目录、历史、上下文均不能代替导出授权。 |
| `diagnostics/export`、`rollout/export` | 前者按获准会话或执行导出本代保留窗口。后者只允许普通原生文本根会话完整且合法的指定前缀，要求明确的 `throughSeq`。执行行、工具、子委派和管理线程不提供会话导出。 |
| `artifact/read`、`artifact/release` | 使用原连接和已发布引用。读取须保有原导出授权及下载授权。释放沿用下载权，只能收回原连接的对应引用。没有 HTTP 下载旁路。 |

### 事实、水位与恢复

1. [任务根和接纳](packages/harness/boot/src/factories/background-control.ts)调用已有 Jobs、Core 和登记器。八种 Job 状态为 `queued`、`claimed`、`running`、`cancelling`、`completed`、`failed`、`cancelled`、`interrupted`。认领、运行、请求停止、物理退出和持久结算分别核对。重启先恢复 Core，再由原 worker 对账。客户端不发维护调用。
2. [目录游标](packages/harness/storage/src/sqlite/pagination-cursor.ts)绑定授权范围、Host、目录类型、来源与截止位置，15 分钟有效。续页只取更早记录。刷新从首页重建当前页数，不拼接旧代。Job 事件序号与各根 `throughSeq` 独立。原生会话页和后台根相互隔离。
3. [运行证据](packages/harness/boot/src/factories/workflow-evidence.ts)分别核验部署版本和包含输入的规范实例图。使用真实节点序列，兼容首节点不重复计数。Agent 输入检查点核对 `jobSeq / turnId / itemId / itemSeq`，工具输出检查点核对 `turnId / invocationId / invocationRevision`。工具没有虚构的 Job。运行没有伪造的事件水位，依赖事务一致快照及新提示触发的原目标重读。
4. [上下文证据](packages/harness/storage/src/sqlite/repositories/context-evidence.ts)由[迁移 0028](packages/harness/storage/src/migrations/0028-context-evidence.sql)为 `harness_model_attempts` 增加可空 `context_evidence_json`。原记录能证明模型尝试和独立计量，无法证明组装时的来源分布。新尝试同事务保存版本、组装水位、投影版本、十种来源的统计和输入字节，估算、上界、实际用量分开显示。旧库升级不反推、不回填。只展示范围内最近可核验的尝试、最多四条公开压缩和四个会话级检查点，存在更早记录时提示。内部摘要、文件路径和原模型请求不进入投影。
5. [诊断窗口](packages/harness/boot/src/factories/inspection.ts)默认 32 条、上限 64 条。按响应编码预算 6400 字节从尾部省略整条，计入 `omittedInWindow`。本代观察与固定历史分开，未保留、过期、旧 Host、空窗口与无权限分别处理。失败仅给出受限类别。诊断不能裁定执行成功或失败。

### 已认证下载

- 生产 HTTP `authenticate` 继续拒绝匿名读取。扩展仅通过原签名 WebSocket 读取，[Host 连接绑定](packages/harness/boot/src/factories/inspection-artifact.ts)与[客户端校验](apps/app/lib/browseros/harness-artifact.ts)共同核验用途、主体、原根、有效期、媒体类型、总字节、顺序和最终 SHA-256。每次最多 4096 字节，禁止并行读取同一偏移、跳块、重放或跨连接取回。升级票不再用于任何下载。没有将令牌写入 URL。
- 诊断为 `gensideai-diagnostics.json`，单包最多 64 KiB，存储总量 512 KiB。会话日志为 `gensideai-rollout.jsonl`，单包 512 KiB，总量 2 MiB。每类最多 16 个活动引用。容量、授权或完整性失败均不生成部分成功文件。
- [公开前缀规则](packages/harness/protocol/src/app/rollout.ts)逐类限制 Thread、Turn、公开消息、公开压缩、附件引用及文本增量。保留 manifest、配置版本、事件次序和固定末尾水位。遇到越权或不支持的条目整包拒绝。`artifact_reference` 或 `artifactIds` 只是标签，不会拼接文件路径或下载地址。无通用 `events/read` 权限。
- 读取前后、异步交付前及下载过程都复核原权。最后一块、明确放弃、超时失效或连接关闭后原引用不可复用。通过完整 UTF-8、Schema、来源和长度核对后才创建本地 Blob，触发浏览器下载后释放对象 URL。浏览器的保存结果由实际下载管理器与文件回读验收，页面本身只显示交给浏览器的状态。
- 每个 Host 最多 2 条连接，每连接最多 2 个订阅、4 个在途请求，单帧 8192 字节，缓冲上限 65536 字节。诊断、下载、进度与节点详情只借用对应面板已认证的通道，不为每个节点增加观察。

<a id="stage-d-reuse"></a>
## 共享模块与上游复用

| 本地模块 | 复用与新增约束 |
| --- | --- |
| [后台控制](packages/harness/boot/src/factories/background-control.ts)、[Jobs 目录](packages/harness/boot/src/factories/job-directory.ts)、[工作流目录](packages/harness/boot/src/factories/workflow-directory.ts) | 按已核验的连接构造相同主体的调用上下文。复用 JobsService、AgentJobComposition、WorkflowService、现有条件、推进、Core 接纳及取消。静态和 Cordis 共享工厂。 |
| [任务操作](apps/app/lib/browseros/harness-task-actions.ts)、[连接交接](apps/app/lib/browseros/harness-workflow.ts)、[任务目录](packages/harness/client-ui/src/store/task-directory.ts) | 复用签名连接、已登记的会话回执、目录请求合并和过期响应隔离。一个可见面板一个观察通道，页签交接不重新派发。跨页信息不含输入或导出正文。 |
| [受管产物](packages/harness/boot/src/factories/inspection-artifact.ts)、[诊断状态](packages/harness/client-ui/src/store/diagnostics.ts)、[确认操作](packages/harness/client-ui/src/views/TaskControls.tsx) | 复用现有诊断和日志导出工厂、对象存储、原接纳证据与本地风险确认。执行控件外保持局部异常降级。 |
| [通知与交付](packages/harness/app-server/src/subscriptions/change-delivery.ts)、[事务](packages/harness/storage/src/sqlite/unit-of-work.ts) | 复用 `createCommitWake`、`createRootSubscription`、`createChangeDelivery`。新增后台事务提交后失效提示，原连接写出前重验。断线只回收观察及未下载引用。 |

来源为 DeepSeek Harness `47f943859bef60e4160492346772ded9b24f765a` 和 Codex `67f0994b532b8740f14b5b738af7b7b2a915b1d6`。完整源路径、原文件和测试 SHA-256、符号、目标文件、依赖与测试映射见[上游登记](vendor/deepseek-harness/UPSTREAM.json)中以下三条。原 179 条登记保留。[许可和复用说明](vendor/deepseek-harness/README.md)与 [MIT 许可](vendor/deepseek-harness/LICENSE)随项目保存。

| 登记 | 采用的交互和边界 | 对照文件哈希与上游验证 |
| --- | --- | --- |
| `client-ui-native-jobs` | 提取 `JobListAction` 分段时长、焦点和 Esc 交互。队列排序、执行权限、取消和物理退出使用本地持久事实。Codex 参照 ResumePicker、PageLoading 和 AgentsOverview。 | 43 份 DeepSeek、5 份 Codex。15 个测试文件，原树与映射各 435 项。 |
| `client-ui-native-workflow` | 从 `WorkflowRunPanel` 复用 `ManualDisclosure`、`StatusDisclosure` 和强制展开交互。以已授权的原节点与检查点取代会话成员分组。Codex 参照线程归属和分页的迟到响应处理。 | 41 份 DeepSeek、6 份 Codex。13 个测试文件，原树与映射各 372 项。 |
| `client-ui-native-diagnostics` | 从 `SessionLogDownloadController` 原样提取 `downloadUrl`，核对函数源文本。适配单次传输、清理、压缩展开及未知来源降级。未迁入上游 ZIP、HTTP 授权、轨迹或私有请求。Codex 参照历史与压缩展示。 | 44 份 DeepSeek、4 份 Codex。15 个测试文件，原树与映射各 393 项。 |

每片均核对已迁入的 24 份文件，包括许可、声明、SlotCore、Notifier、Button、Input、Pill、StateDot、DisclosureRow、MessageText、Modal、RiskConfirmation 和相应样式。原样文件未二次复制或修改。按原路径去重共核对 58 份 DeepSeek 和 15 份 Codex 文件。按测试文件及用例名去重，DeepSeek 原树及迁入映射各 21 个文件、522 个不同用例，逐项结果相同，所选套件没有跳过、待办和失败。只有已迁入依赖的解析切换到本地副本。产品使用 WXT 及已有包入口，不依赖本机上游目录。Codex Rust 仅作行为对照。

<a id="stage-d-matrix"></a>
## 业务验收矩阵

下面区分直接通过 SQLite、编译 Host、双签名文档、受控夹具及 WXT 入口得到的结果。底层硬退出和故障注入用例独立运行，不计成新增浏览器场景。

| 编号 | 结果和观察到的边界 | 复查入口 |
| --- | --- | --- |
| D01 | 原主体可读，伪造身份、同 Profile 其他主体、跨 Profile、内部子线程、过期代、缺少控制器或权限均拒绝相应操作。读、提交、观察、导出及下载分别核验。旧 Host 缺少新方法时保留明确降级。 | [授权测试](packages/harness/core/tests/access/caller-access.test.ts) · [App Server](packages/harness/app-server/tests/server.test.ts) · [签名数据库](packages/harness/storage/tests/integration/native-diagnostics-sqlite.test.ts) |
| D02 | 同时间戳由持久次序决胜，来源和主体在分页前过滤。续页时插入新 Job 未混入旧窗口。过期、改动、错主体和跨代游标拒绝。双面板选中较早任务后仍能追踪其终态。 | [原生 Jobs](packages/harness/storage/tests/integration/native-jobs-sqlite.test.ts) · [目录状态](packages/harness/client-ui/tests/jobs.test.tsx) |
| D03 | 两条连接并发提交同一原键，只产生一条接纳。异文及错摘要拒绝。队列容量 1 时验证满额拒绝、维护让位、认领、优先级与同级先入先出。原期限经既有队列和 Core 预算测试，过期零派发。签名业务 3 次接纳、2 次模型调用。 | [队列](packages/harness/storage/tests/integration/jobs-sqlite.test.ts) · [期限回归](packages/harness/storage/tests/integration/goal-sqlite.test.ts) · [双页](packages/harness/storage/tests/acceptance/sidebar-jobs.ts) |
| D04 | React 核对八态和时长。按原序号补读，缺口、错身份、倒退及重定向拒绝。仅队列变化可唤醒，回滚、重复提交、其他主体和释放后的变化不交付。 | [进度与回执](apps/app/lib/browseros/harness-jobs.test.ts) · [真实事务](packages/harness/storage/tests/integration/native-jobs-sqlite.test.ts) |
| D05 | 排队取消未派发，运行中取消在原 Turn 退出前保留唯一执行槽。取消与迟到完成分别核对。签名两页丢失一次取消回执后只查原任务，最后两条已取消、一条已完成，收到的取消共两次。 | [执行退出](packages/harness/storage/tests/integration/jobs-sqlite.test.ts) · [原任务状态](packages/harness/storage/tests/acceptance/sidebar-jobs.ts) |
| D06 | 静态与 Cordis 硬退出覆盖 `claimed`、`confirmation-lost`、`tool-dispatched`、`turn-settled`。恢复区分未接纳、已接纳未派发、效果未知及已结算，未重复执行。换版重开仅按原请求证据查验。 | [硬退出](packages/harness/storage/tests/integration/jobs-sqlite.test.ts) · [重开](packages/harness/storage/tests/integration/native-jobs-sqlite.test.ts) |
| D07 | 五种直接形态与两种父任务形态通过。版本换代后按原图定位。首节点只出现一次，工具节点无伪造 Job。仅授权单项统计、无模型时可执行，本地统计不调用模型。 | [五种形态](packages/harness/storage/tests/integration/native-workflow-sqlite.test.ts) · [节点交互](packages/harness/client-ui/tests/workflow-run.test.tsx) |
| D08 | 双根独立复权，条件命中及跳过、输入缺失、前序失败、检查点和真实工具派发分别验证。工具结果不确定时无后继误派发。 | [条件](packages/harness/storage/tests/integration/workflow-conditions-sqlite.test.ts) · [混合节点](packages/harness/storage/tests/integration/mixed-workflow-sqlite.test.ts) · [工具后继](packages/harness/storage/tests/integration/tool-agent-workflow-sqlite.test.ts) |
| D09 | 首节点接纳前、两节点之间和执行中取消均核验。第二节点已接纳时中断原目标，未接纳则不能越过取消。硬退出覆盖推进前、推进后回执丢失与未知效果。父任务和运行独立收尾。签名 3 次接纳、1 次取消、1 次 ToolTask、4 次受控模型调用。 | [顺序执行](packages/harness/storage/tests/integration/sequential-workflow-sqlite.test.ts) · [父任务](packages/harness/storage/tests/integration/sequential-workflow-job-sqlite.test.ts) · [双页](packages/harness/storage/tests/acceptance/sidebar-workflow.ts) |
| D10 | 按真实编码裁整条，核对窗口省略数、淘汰、过期、无记录、前一 Host 与无权限。重启无模型时可以读取获准原证据。错误脱敏，读取及排队交付前撤权均阻止旧数据。 | [诊断窗口](packages/harness/observability/tests/diagnostics-read.test.ts) · [SQLite](packages/harness/storage/tests/integration/diagnostics-read-sqlite.test.ts) · [写前复权](packages/harness/app-server/tests/server.test.ts) |
| D11 | v27 原地升级、失败回滚、重开、旧数据缺证据、上下文变换、压缩前后范围和计量均有实测。两次真实模型尝试各有一条来源投影，固定窗口不串入后继对话，查询不发起新尝试。 | [迁移](packages/harness/storage/tests/migrations.test.ts) · [来源](packages/harness/storage/tests/integration/context-hooks-sqlite.test.ts) · [压缩](packages/harness/storage/tests/integration/context-compaction-sqlite.test.ts) |
| D12 | Chromium 下载管理器完成状态与隔离目录文件长度一致。回读两份 UTF-8 文件，核验诊断结构、JSONL manifest、固定前缀逐条对照 SQLite、配置版本、字节数、摘要、文件名及目录内恰好两份文件。附件仅引用。 | [浏览器下载](packages/harness/storage/tests/acceptance/sidebar-diagnostics.ts) · [受控日志](packages/harness/storage/tests/integration/rollout-export-sqlite.test.ts) · [客户端完整性](apps/app/lib/browseros/harness-artifact.test.ts) |
| D13 | 猜 ID、错连接、过期、跨代、不同主体、票据重放、偏移错误、错误 MIME、超限和读取中撤权均拒绝。拦截首块后停止传输，精确释放原引用。迟到块不触发下载，无部分成功或遗留对象 URL。 | [下载边界](packages/harness/storage/tests/integration/native-diagnostics-sqlite.test.ts) · [保留与释放](packages/harness/observability/tests/diagnostic-export-store.test.ts) · [中止和重挂](packages/harness/client-ui/tests/artifact.test.tsx) |
| D14 | 每页一条连接，双页并存。目录变化单飞合并，切换视图撤销旧交付。断线换票、迟到消息、重复重挂和关闭均有核对。诊断路径基线 1 Turn、1 模型、0 工具，观察和导出前后账本不变。 | [页签与连接](apps/app/lib/browseros/harness-workflow.test.ts) · [签名双页](packages/harness/storage/tests/acceptance/sidebar-diagnostics.ts) · [订阅释放](packages/harness/app-server/tests/server.test.ts) |
| D15 | 真实打包入口、窄屏、键盘、焦点、组件失效与恢复，旧版定时任务及旧对话、6 个 Slots、阶段 A 原执行、阶段 B 第四十二片和阶段 C 四项服务分层核验。签名及 WXT 的结果分别列在下文。 | [WXT 入口](apps/app/tests/acceptance/verify-harness-sidebar.ts) · [任务交互](packages/harness/client-ui/tests/jobs.test.tsx) · [签名控制](packages/harness/storage/tests/acceptance/sidebar-progress.ts) |
| D16 | C6 检查编译进程真实退出、原端口再次独占绑定、SQLite 所有权及夹具服务释放。每次 Chromium IPC 单独核对 Host 代、stderr、stdout、EOF 退出和数据库交接。下载停止、重挂和退出后同步检查连接、监听、定时器与对象 URL。 | [编译验收](packages/harness/storage/tests/acceptance/verify-host.ts) · [环回释放](packages/harness/storage/tests/acceptance/verify-loopback-release.ts) · [签名 IPC](packages/harness/storage/tests/acceptance/verify-chromium-native-ipc.ts) |

### 取消竞争与读回

- 另用本轮临时联调脚本调用 [Native Host 夹具](packages/harness/storage/tests/fixtures/native-expert-host.ts)与[受控后台模型](packages/harness/storage/tests/fixtures/native-jobs.ts)。静态和 Cordis 各做 6 组双连接同键并发，含取消优先、完成优先和 4 组放开模型响应同时取消。每种装配本次均为 1 完成、5 取消，竞态判据是同一原执行只留一个真实结局，未约定某一方必须胜出。
- 两组各核实 6 条 Job、6 个对应 Turn、6 次模型尝试、0 次工具。事件从 1 连续至原 Job 序号，只有一个终态，已终态的旧取消被拒，认领释放。重开后逐一核对接纳和详情，未增加派发。两项附加试验不并入 Harness 总数。
- 两份配置示例分别以隔离文件输入正式解析器，确认无模型只发布 `measure`、观察仅获准目录、有权只读诊断和上下文，两份均未启用取消或下载。

<a id="stage-d-verification"></a>
## 工程验证

### 独立验收

| 分片 | 类型和定向测试 | Biome、构建及真实入口 |
| --- | --- | --- |
| 50 | 10 个包和应用，11 文件 901 项 | 68 文件。WXT、解压导航、Windows 编译正式 Host、`--jobs` 两个在线签名文档通过。 |
| 51 | 11 个包和应用，18 文件 833 项。扩充后的签名 Workflow SQLite 6 项中有 4 项重复，合计去重 835 项。 | 91 文件。WXT 与产物检查、解压入口、Windows 编译、`--jobs` 和 `--workflow` 通过。 |
| 52 | 15 个包和应用，31 文件 447 项。分组 276、142、14、15 项。 | 152 文件。WXT、解压入口、正式 Host 编译和四个新增专项通过。 |
| 联调修复 | 4 个 Client UI 文件 15 项，补测焦点恢复、输入法与 Esc。另复核 Storage、Client UI 类型和签名交互。 | 153 文件。修复后再次单验 `--jobs`、`--workflow`、`--artifact-download`，覆盖打开、键盘关闭、重新确认和最后的次数核对。 |

定向和联合用例有交集，分别记数。临时脚本用于补核行为，未加入产品、上游仓库或默认测试集合。

### 本轮定位和修复

- 真实双页出现一个运行停在取消中。SQLite 的提交校验调用丢失了观察标记，派生结算未唤醒原工作流。修复后测试依靠新提交提示到达再检查两页终态，未改轮询、配额或实际执行期限。
- 首次受控模型请求有冷启动成本。探针先等夹具真实收到原请求，再核对两页记录与模型调用次数。产品的请求期限未变。
- 真实下载探针最初过早关闭 CDP 会话，导致 **1 份 1329 字节的合成诊断 JSON** 写入系统默认下载目录。核实文件生成时间、类型和合成请求后，仅将该新增文件移至本轮的临时证据目录，命名为 `signed52download1-diagnostics.json`。未移动或改写用户原文件。修复将下载策略保持到测试结束，同时检查浏览器完成事件、文件实际存在与内容。后续测试使用隔离下载目录。
- 确认框经 React Portal 冒泡的 Esc 曾同时收起底层详情。应用主题依赖旧弹窗标题，新弹窗遮罩缺失。改用 [本地标记](apps/app/styles/harness-expert-dialog.css) 装配配色，目录键盘处理排除 Portal 和输入法组合。保留上游原控件，验证 Esc 不发送写请求、焦点返回原按钮，重新打开后仍须重新勾选。

### 最终联合结果

以下使用键盘与主题修复后的最后一轮结果。按命令正常退出、完整日志和实际读回复核。定向复验不合并到全量数字。

| 检查 | 结果 |
| --- | --- |
| 逐项 TypeScript | 协议、Core API、Core、Jobs、Workflow、Context、Compaction、Observability、Storage、Boot、App Server、Client、Client UI、应用和服务端共 15 项，均退出 0。 |
| 服务端 Harness | 8 文件 49 项通过。阶段 C 的 49 项按文件和用例名比对，无缺失。 |
| `bun run test:harness` | **29 包类型检查、240 文件 5309 项通过**，退出 0。阶段 C 为 230 文件 5166 项。按每个文件及用例名含重复次数比对，原用例零缺失，净增 143 项，未发现失败、跳过或待办。初轮的 5308 项不重复计数。 |
| Windows 静态和 Cordis | **51 项通过**。两种编译产物分别为 627 模块（0 个 Cordis 模块）和 651 模块（8 个 Cordis 模块）。44 项 LPAC、4 项私有 IPC、2 项 C6、1 项 CordisReady 与阶段 C 逐项比对。两边均验证端口重绑、SQLite 交接、受控 HTTPS MCP 及专家监听释放。 |
| 扩展全量 | **130 文件 1254 项通过**。阶段 C 的 126 文件 1239 项按文件和用例名逐项核对，原用例零缺失，净增 15 项。无失败、跳过或待办。 |
| WXT 生产构建 | WXT 0.21.4，Chrome MV3，**92 个产物、10.28 MB**。核验 15 个文本产物、六个业务槽、A～D 入口与方法、两页样式、四个字体文件哈希及测试标记隔离。构建提示见下方限制。 |
| 正式 Native Host | `bun run build:harness:native:windows` 退出 0，Bun 打包 785 模块。`dist/harness-native/harness-native-host.exe` 共 97524224 字节，本轮 SHA-256 为 `dfef1c222867442e66d5780c1eabef29ce8c84960c397615827f68c4141988c1`。 |
| 签名扩展默认集合 | 50 个场景全部通过。49 个为正式 Host，1 个为网页授权竞争夹具。正式 Host 启动图 593 模块，0 个 Cordis 模块。保留阶段 C 的 46 个场景和 237 个原业务、启动或释放标记的出现次数下限，新增阶段 D 四个场景。 |
| 17 组签名专项 | 46 次启动全部通过。补齐 15 个默认集合外的场景，复验 31 个。合并默认集合后 **65 个不同场景，96 次独立 Host 启动**。逐片验证及联调的重复执行未并入本表。 |
| WXT 解压入口 | 当前 Chromium、`--native-unavailable`、旧版无签名 API 三项全部通过。主页导航与旧定时任务往返、独立原生任务路由、键盘切换、无权降级、旧版对话和原草稿保留均已核对。三个入口均保留阶段 C 对应的完整行为结果行。 |
| 生产样式和附加交互 | 3 个宽度 × 8 个视图共 24 项，浅深色确认、Esc、焦点归还、局部异常和卸载释放通过。设置页与侧栏各加载 4 种字体并核对风险弹窗样式作用域。测试前后正式 Host、构建元数据和 92 个 WXT 文件的 SHA-256 一致。 |
| Biome 与 Git | `bun x biome check` 在本轮 153 个源码、测试、样式和包清单文件上通过，无修复、无警告。`git diff --check` 退出 0，另对全部 172 个增量文件与开工备份逐一核对，含新文件的编码、行尾、空白、冲突标记及路径范围。 |

其中 Storage 集成测试 75 文件 925 项。Jobs 和 Workflow 相关 11 文件 182 项，包含静态与 Cordis 各 90 项同名业务用例和两项独立仓储检查。按名称含“硬退出”统计有 52 项，另有以“恢复”命名的检查点用例。上述均包含在全量内。

另以开工备份逐文件比对 49 个测试、夹具和探针文件的语法树。原有 24 个文件中，识别的直接 `assert` 与 `expect(...).to…` 调用从 2251 处增至 2299 处。8 处原断言更新了请求与通知数量、通知名称、后台提交监听、签名场景参数或 SQLite 版本，其余同形断言按出现次数完整保留。未新增 `skip`、`todo` 或 `only`。此项静态检查与实际通过用例数分别统计。

### 签名验收统计与证据

| 分组 | 本轮启动 | 计入不同场景 | 覆盖 |
| --- | ---: | ---: | --- |
| 默认签名 | 50 | 50 | 保留阶段 C 的 46 个场景，新增 Jobs、Workflow、诊断、下载 |
| 专项补充 | 15 | 15 | 1 个正式 Host 的原专家历史，14 个工作区夹具 |
| 专项复验 | 31 | 0 | 阶段 D 四项、原生文本与历史各 1、审批 6、Browser 进度 14、阶段 C 五项 |
| 合计 | 96 | 65 | 去重后 50 个正式 Host、15 个受控夹具。实际启动 81 次正式 Host、1 次网页授权竞争夹具、14 次工作区夹具 |

本轮 96 个 `hostEpoch` 全部不同。逐行核验私有通道的 stderr 排空、stdout 无混入、EOF 结束时退出码 0 和 SQLite 所有权交接。阶段 C 的 Preset、ACP 早期单跑日志还沿用普通对话与只读标签。比对时同时核验旧命令、业务完成行和该阶段最终默认集合里的精确场景名。

- 阶段 C 五项专项覆盖双面板主备模型与丢失回执、原技能目录、受控 HTTPS MCP、混合目录独立撤权、ACP 原接纳。两个 ACP 进程均已退出，历史读取未产生新派发。
- 在输出帧统计的签名探针中，请求上界实测 3045 字节，响应 5655 字节，每页并发连接最多 1 条、在途请求最多 3 个。诊断及下载两项每页在途峰值为 2。该数值来自有统计输出的样本，其他入口执行各自的容量断言。

- `--thread-history` 覆盖七种公开 Item、固定水位和断线重挂。`--thread-chat` 在两页验证输入法、3 次接纳与回复、请求和回执丢失、显式核对、零工具。`--thread-approval` 六个原审批分支与 `--browser-sidebar-progress` 的 14 个网页操作分支全部执行。`--thread-expert` 使用较早的原请求核对两个 Renderer 和查询、取消结果，撤权后清除。
- 工作区用受控夹具执行 6 个历史场景、3 个预览及进度场景、5 个停止场景。覆盖空文件、8194 字节原结果中省略 3 字节、授权替换、读取中和展示后撤权，以及已结算、授权失效、请求丢失、回执丢失时的原目标核对。客户端未自动补发停止。
- 两个在线签名文档分别使用各自的已认证连接。[容量与隐私检查](packages/harness/storage/tests/acceptance/sidebar-service-catalog.ts)逐页核对并发连接峰值 1、每页在途请求不超过 4、单帧不超过 8192 字节，在收发帧、DOM 和扩展存储中检查合成私有标记。Jobs 与 Workflow 在本面板共用一条目录观察，观察和切页不派发新任务。
- 默认集合与 `--artifact-download` 单独复验各完成一次两文件保存。每轮浏览器的完成事件和最终文件均给出诊断 JSON **1329 字节**、会话 JSONL **7973 字节**。JSON 包含模型调用记录，未带入合成消息正文。JSONL 的 manifest 有一个原配置版本，消息包含指定公开文本，每一条事件与隔离 SQLite 的原前缀逐条相同。
- 同轮另在首块后显式停止一次、传输中撤权一次。仅见明确放弃时的一次 `artifact/release`，无 `events/read`，两页的未释放对象 URL 均为 0，隔离目录仍仅含预期两个文件，任务、模型与工具计数不变。签名工作流及后台任务两组受控模型监听均已释放。

### 解压入口与补充检查

- 使用最终 WXT 的生产样式，在真实 Chromium 中另外挂载生产 React 组件，使用只读的内存示例检查 280、336、820 像素宽度下的任务目录、任务详情、取消确认、诊断、导出确认、工作流列表、运行详情及检查点。两类确认均验证浅深色、关闭与焦点恢复。模拟子视图异常后原控制可用，卸载后没有遗留监听器、计时器或业务写入。这组附加布局试验与真实签名读写分开统计。
- 通过真实解压包分别访问设置与侧栏，加载 Geist、Geist Mono 的常规、斜体共 8 次。两页均验证风险弹窗主题标记的添加和移除。构建产物检查未发现验收探针、受控私有标记、上游本地路径或 Host 私有配置名称。
- 逐片、联调及最终验收共选取 80 份成功运行的完整日志，逐项核对退出码、测试汇总与失败标记。每份日志可能包含多条命令，重复运行不计入业务场景数。故障定位和修复前的试验单列在上文。

### 复验命令

从 BrowserOS Agent 根目录执行。仅使用受控服务和一次性 Profile。下面将每次退出码作为后续步骤的前置检查。最后从本报告文件清单提取本轮的 TS、TSX、样式与包清单，包含未跟踪文件。

```powershell
Set-Location -LiteralPath 'D:\codehub\gensideai\BrowserOS\packages\browseros-agent'
$browser = 'D:\codehub\gensideai\chromium\src\out\Default_browseros_x64\pr16-03-browser\chrome.exe'
$legacy = 'D:\codehub\gensideai\chromium\src\out\Default_browseros_x64\chrome.exe'
$extensionId = 'bflpfmnmnokmjhmgnolecpppdbdophmk'

function Invoke-StageDCheck {
    param([string[]]$BunArgs)
    & bun @BunArgs
    if ($LASTEXITCODE -ne 0) { throw "阶段 D 复验失败 $($BunArgs -join ' ')" }
}
$packages = @(
    'protocol', 'core-api', 'core', 'jobs', 'workflow', 'context', 'compaction',
    'observability', 'storage', 'boot', 'app-server', 'client', 'client-ui'
) | ForEach-Object { "packages/harness/$_" }
foreach ($package in ($packages + @('apps/app', 'apps/server'))) {
    Invoke-StageDCheck -BunArgs @('run', '--cwd', $package, 'typecheck')
}
Invoke-StageDCheck -BunArgs @('run', './scripts/run-bun-test.ts', 'apps/server/tests/harness')
Invoke-StageDCheck -BunArgs @('run', 'test:harness')
Invoke-StageDCheck -BunArgs @('run', 'test:harness:composition:windows')
Invoke-StageDCheck -BunArgs @('run', '--cwd', 'apps/app', 'test')
Invoke-StageDCheck -BunArgs @('run', '--cwd', 'apps/app', 'build')
Invoke-StageDCheck -BunArgs @('run', 'build:harness:native:windows')
$verify = @('run', 'verify:harness:native:windows', $browser, $extensionId)
Invoke-StageDCheck -BunArgs $verify
foreach ($scenario in @(
    '--jobs', '--workflow', '--diagnostics', '--artifact-download',
    '--thread-chat', '--thread-history', '--thread-approval', '--browser-sidebar-progress',
    '--thread-expert', '--thread-workspace', '--workspace-sidebar-progress', '--workspace-sidebar-cancel',
    '--chat-presets', '--skills', '--mcp', '--service-catalog', '--agent-execution'
)) {
    Invoke-StageDCheck -BunArgs ($verify + @($scenario))
}
$entry = 'apps/app/tests/acceptance/verify-harness-sidebar.ts'
Invoke-StageDCheck -BunArgs @($entry, $browser)
Invoke-StageDCheck -BunArgs @($entry, $browser, '--native-unavailable')
Invoke-StageDCheck -BunArgs @($entry, $legacy)
$report = Get-Content -LiteralPath './GensideAI_Native_Harness_PR16_Stage_D_Acceptance.md' -Encoding UTF8
$files = @($report | ForEach-Object {
    if ($_ -match '^\| \[[^\]]+\]\(((?:apps|packages)/[^)]+\.(?:tsx?|css|json))\) \| (?:修改|新增) \|') {
        $Matches[1]
    }
})
if ($files.Count -ne 153) { throw '本轮源码清单需要重新核对' }
Invoke-StageDCheck -BunArgs (@('x', 'biome', 'check') + $files)
git diff --check
if ($LASTEXITCODE -ne 0) { throw 'Git 差异检查失败' }
```

另按开工时的逐文件备份检查增量，避免 Git 忽略未跟踪文件。业务测试和类型检查都已等实际进程退出，未将仍在运行的命令计为通过。

<a id="stage-d-boundaries"></a>
## 适用范围与剩余限制

- 本机 Windows x64、受控模型与 HTTPS 服务、受控子进程、临时 Profile。没有调用生产付费服务或使用用户真实凭据。正式 Host 配置默认关闭，测试配置未写入实际 Profile。
- 真实签名验证使用当前 Chromium 与既有签名扩展的两个文档加载本轮生产组件和验收探针，经过真实签名握手及 WS。WXT 使用独立构建的解压入口验证导航、旧版和缺少 Host 时的体验。未重签 CRX、重建 Chromium 或验证发行安装与升级。没有将普通 HTTP、单独的制品 ID 或扩展来源视作下载资格。
- 后台仅支持配置的独立文本任务与受信定义。工作流工具仅限本地统计。未知外部效果不会由 UI 重试。旧尝试无上下文证据时明确提示。诊断有保留期，不能替代 Job、运行或 Turn 的持久终态。历史引用不能用于打开任意文件。撤权阻止后续交付，无法删除用户已保存的副本。
- WXT 提示 `@wxt-dev/storage` 同时被动态和静态导入，4 个 Geist 字体留待运行时解析。压缩后的多个块超过 500 kB（含 826.22 kB 的 background、1.04 MB 的 app、3.26 MB 的 mermaid）。未调整分块阈值，未在本阶段更改既有依赖加载策略。
- 未执行完整上游仓库的所有测试或 Codex Rust 套件，未验证非 Windows 平台。未增加 Slot、未更改旧版调度或扩大通用请求权限。

### 工作树

按第五十片开工前的 Git 清单和逐文件备份比对。此次未提交、暂存、推送、重置或清理工作树。

| 仓库 | 分支与 HEAD | 开工及本轮结束状态 |
| --- | --- | --- |
| BrowserOS | `feat/agent-extension-zh-cn` · `426a1d828a528ac6b28049dafb99addd7d0027fc` | 领先远端 6。短状态从 173 个修改、282 个未跟踪条目变为 211 个修改、325 个未跟踪条目。展开由 614 项变为 716 项，原条目均在。 |
| Chromium | `browseros` · `8f5d36bc16f57115aeeff34baf4ad6aa964d509c` | 短状态 310 个修改、46 个未跟踪条目，展开 567 项，清单未变。 |
| DeepSeek Harness | `master` · `47f943859bef60e4160492346772ded9b24f765a` | 干净，只读。 |
| Codex | `main` · `67f0994b532b8740f14b5b738af7b7b2a915b1d6` | 干净，只读。 |

四个暂存区为空。BrowserOS 展开清单新增的 102 项包括 38 个此前干净的受跟踪文件与 64 个新文件。本轮还有 70 个修改落在已有工作区变动上。文件数量以相对开工时的增量为准。

<a id="stage-d-files"></a>
## 文件清单

按开工前逐文件备份与各片结束时的 SHA-256 快照归类，新增 64 个、修改 108 个，共 172 个。包含开工时 Git 尚未跟踪、但已存在的文件。“联合”表示在最后的联调、验证或记录中再次调整。文件名相对于对应小节目录。

### 项目根目录（2）

| 文件 | 变动 | 片次 |
| --- | --- | --- |
| [GensideAI_Native_Harness_Implementation_V1.md](GensideAI_Native_Harness_Implementation_V1.md) | 修改 | 50、51、52、联合 |
| [GensideAI_Native_Harness_PR16_Stage_D_Acceptance.md](GensideAI_Native_Harness_PR16_Stage_D_Acceptance.md) | 新增 | 联合 |

### apps/app（25）

| 文件 | 变动 | 片次 |
| --- | --- | --- |
| [README.md](apps/app/README.md) | 修改 | 50、51、52、联合 |
| [components/sidebar/SidebarNavigation.tsx](apps/app/components/sidebar/SidebarNavigation.tsx) | 修改 | 50 |
| [entrypoints/app/App.tsx](apps/app/entrypoints/app/App.tsx) | 修改 | 50 |
| [lib/browseros/harness-artifact.test.ts](apps/app/lib/browseros/harness-artifact.test.ts) | 新增 | 52 |
| [lib/browseros/harness-artifact.ts](apps/app/lib/browseros/harness-artifact.ts) | 新增 | 52 |
| [lib/browseros/harness-diagnostics.test.ts](apps/app/lib/browseros/harness-diagnostics.test.ts) | 新增 | 52 |
| [lib/browseros/harness-diagnostics.ts](apps/app/lib/browseros/harness-diagnostics.ts) | 新增 | 52 |
| [lib/browseros/harness-jobs.test.ts](apps/app/lib/browseros/harness-jobs.test.ts) | 新增 | 50 |
| [lib/browseros/harness-jobs.ts](apps/app/lib/browseros/harness-jobs.ts) | 新增 | 50、52 |
| [lib/browseros/harness-task-actions.ts](apps/app/lib/browseros/harness-task-actions.ts) | 新增 | 50、51 |
| [lib/browseros/harness-thread-history.ts](apps/app/lib/browseros/harness-thread-history.ts) | 修改 | 52 |
| [lib/browseros/harness-thread-list-watch.ts](apps/app/lib/browseros/harness-thread-list-watch.ts) | 修改 | 52 |
| [lib/browseros/harness-thread-watch-connection.ts](apps/app/lib/browseros/harness-thread-watch-connection.ts) | 修改 | 50 |
| [lib/browseros/harness-workflow.test.ts](apps/app/lib/browseros/harness-workflow.test.ts) | 新增 | 51 |
| [lib/browseros/harness-workflow.ts](apps/app/lib/browseros/harness-workflow.ts) | 新增 | 51、52 |
| [screens/scheduled-tasks/NativeTasksPage.tsx](apps/app/screens/scheduled-tasks/NativeTasksPage.tsx) | 新增 | 50、51、52 |
| [screens/scheduled-tasks/ScheduledTasksPage.tsx](apps/app/screens/scheduled-tasks/ScheduledTasksPage.tsx) | 修改 | 50 |
| [screens/sidepanel/index/HarnessThreadHistory.tsx](apps/app/screens/sidepanel/index/HarnessThreadHistory.tsx) | 修改 | 52 |
| [styles/global.css](apps/app/styles/global.css) | 修改 | 50、51 |
| [styles/harness-expert-dialog.css](apps/app/styles/harness-expert-dialog.css) | 修改 | 联合 |
| [styles/harness-inspection.css](apps/app/styles/harness-inspection.css) | 新增 | 52 |
| [tests/acceptance/task-center.probe.tsx](apps/app/tests/acceptance/task-center.probe.tsx) | 新增 | 50、51 |
| [tests/acceptance/thread-history.probe.tsx](apps/app/tests/acceptance/thread-history.probe.tsx) | 修改 | 52 |
| [tests/acceptance/verify-harness-sidebar.ts](apps/app/tests/acceptance/verify-harness-sidebar.ts) | 修改 | 50、51 |
| [tests/acceptance/workspace-socket.probe.ts](apps/app/tests/acceptance/workspace-socket.probe.ts) | 修改 | 50、51 |

### apps/server（10）

| 文件 | 变动 | 片次 |
| --- | --- | --- |
| [README.md](apps/server/README.md) | 修改 | 50、51、52、联合 |
| [src/harness/native-host.ts](apps/server/src/harness/native-host.ts) | 修改 | 50、52 |
| [src/harness/native-product-bootstrap.ts](apps/server/src/harness/native-product-bootstrap.ts) | 修改 | 50、51、52 |
| [src/harness/native-product-browser-config.ts](apps/server/src/harness/native-product-browser-config.ts) | 修改 | 50 |
| [src/harness/native-product-browser.ts](apps/server/src/harness/native-product-browser.ts) | 修改 | 50 |
| [src/harness/native-product-diagnostics.ts](apps/server/src/harness/native-product-diagnostics.ts) | 新增 | 52 |
| [src/harness/native-product-entry.ts](apps/server/src/harness/native-product-entry.ts) | 修改 | 50、52 |
| [src/harness/native-product-jobs-config.ts](apps/server/src/harness/native-product-jobs-config.ts) | 新增 | 50、51 |
| [src/harness/native-product-workflow.ts](apps/server/src/harness/native-product-workflow.ts) | 新增 | 51 |
| [src/harness/websocket.ts](apps/server/src/harness/websocket.ts) | 修改 | 50、52 |

### packages/harness/app-server（5）

| 文件 | 变动 | 片次 |
| --- | --- | --- |
| [README.md](packages/harness/app-server/README.md) | 修改 | 50、51、52 |
| [src/rpc/dispatch-request.ts](packages/harness/app-server/src/rpc/dispatch-request.ts) | 修改 | 50、51、52 |
| [src/server.ts](packages/harness/app-server/src/server.ts) | 修改 | 50、52 |
| [src/subscriptions/thread-list-subscription.ts](packages/harness/app-server/src/subscriptions/thread-list-subscription.ts) | 修改 | 50 |
| [tests/server.test.ts](packages/harness/app-server/tests/server.test.ts) | 修改 | 52 |

### packages/harness/boot（16）

| 文件 | 变动 | 片次 |
| --- | --- | --- |
| [README.md](packages/harness/boot/README.md) | 修改 | 50、51、52 |
| [src/core-bootstrap.ts](packages/harness/boot/src/core-bootstrap.ts) | 修改 | 50、51、52 |
| [src/factories/artifact-export.ts](packages/harness/boot/src/factories/artifact-export.ts) | 修改 | 52 |
| [src/factories/background-control.ts](packages/harness/boot/src/factories/background-control.ts) | 新增 | 50、51 |
| [src/factories/diagnostics-export.ts](packages/harness/boot/src/factories/diagnostics-export.ts) | 修改 | 52 |
| [src/factories/diagnostics-read.ts](packages/harness/boot/src/factories/diagnostics-read.ts) | 修改 | 52 |
| [src/factories/inspection-artifact.ts](packages/harness/boot/src/factories/inspection-artifact.ts) | 新增 | 52 |
| [src/factories/inspection-target.ts](packages/harness/boot/src/factories/inspection-target.ts) | 新增 | 52 |
| [src/factories/inspection.ts](packages/harness/boot/src/factories/inspection.ts) | 新增 | 52 |
| [src/factories/job-directory.ts](packages/harness/boot/src/factories/job-directory.ts) | 新增 | 50、51、52 |
| [src/factories/jobs.ts](packages/harness/boot/src/factories/jobs.ts) | 修改 | 50 |
| [src/factories/rollout-export.ts](packages/harness/boot/src/factories/rollout-export.ts) | 修改 | 52 |
| [src/factories/workflow-directory.ts](packages/harness/boot/src/factories/workflow-directory.ts) | 新增 | 51 |
| [src/factories/workflow-evidence.ts](packages/harness/boot/src/factories/workflow-evidence.ts) | 新增 | 51 |
| [src/factories/workflow-template.ts](packages/harness/boot/src/factories/workflow-template.ts) | 新增 | 51 |
| [src/lifecycle/host-runtime.ts](packages/harness/boot/src/lifecycle/host-runtime.ts) | 修改 | 50、52 |

### packages/harness/client-ui（29）

| 文件 | 变动 | 片次 |
| --- | --- | --- |
| [README.md](packages/harness/client-ui/README.md) | 修改 | 50、51、52、联合 |
| [package.json](packages/harness/client-ui/package.json) | 修改 | 50、52 |
| [src/background.ts](packages/harness/client-ui/src/background.ts) | 新增 | 50、51 |
| [src/diagnostics.ts](packages/harness/client-ui/src/diagnostics.ts) | 新增 | 52 |
| [src/store/diagnostics.ts](packages/harness/client-ui/src/store/diagnostics.ts) | 新增 | 52 |
| [src/store/jobs.ts](packages/harness/client-ui/src/store/jobs.ts) | 新增 | 50 |
| [src/store/task-directory.ts](packages/harness/client-ui/src/store/task-directory.ts) | 新增 | 50、51、52 |
| [src/store/thread-turn.ts](packages/harness/client-ui/src/store/thread-turn.ts) | 修改 | 52 |
| [src/store/workflow-run.ts](packages/harness/client-ui/src/store/workflow-run.ts) | 新增 | 51 |
| [src/views/ArtifactPanel.tsx](packages/harness/client-ui/src/views/ArtifactPanel.tsx) | 新增 | 52 |
| [src/views/DiagnosticsPanel.tsx](packages/harness/client-ui/src/views/DiagnosticsPanel.tsx) | 新增 | 52 |
| [src/views/ExpertRiskButton.tsx](packages/harness/client-ui/src/views/ExpertRiskButton.tsx) | 修改 | 50 |
| [src/views/FailureCategory.ts](packages/harness/client-ui/src/views/FailureCategory.ts) | 新增 | 52 |
| [src/views/JobDetailPanel.tsx](packages/harness/client-ui/src/views/JobDetailPanel.tsx) | 新增 | 50、51、52 |
| [src/views/JobListPanel.tsx](packages/harness/client-ui/src/views/JobListPanel.tsx) | 新增 | 50、51、52、联合 |
| [src/views/TaskCenter.tsx](packages/harness/client-ui/src/views/TaskCenter.tsx) | 新增 | 51 |
| [src/views/TaskControls.tsx](packages/harness/client-ui/src/views/TaskControls.tsx) | 新增 | 50、51、联合 |
| [src/views/ThreadHistoryItem.tsx](packages/harness/client-ui/src/views/ThreadHistoryItem.tsx) | 修改 | 52 |
| [src/views/ThreadHistoryPanel.tsx](packages/harness/client-ui/src/views/ThreadHistoryPanel.tsx) | 修改 | 52 |
| [src/views/ThreadListPanel.tsx](packages/harness/client-ui/src/views/ThreadListPanel.tsx) | 修改 | 52 |
| [src/views/ThreadTurnPanel.tsx](packages/harness/client-ui/src/views/ThreadTurnPanel.tsx) | 修改 | 52 |
| [src/views/WorkflowNodeRow.tsx](packages/harness/client-ui/src/views/WorkflowNodeRow.tsx) | 新增 | 51、52 |
| [src/views/WorkflowRunPanel.tsx](packages/harness/client-ui/src/views/WorkflowRunPanel.tsx) | 新增 | 51、52、联合 |
| [src/views/useExpertDialogFocus.ts](packages/harness/client-ui/src/views/useExpertDialogFocus.ts) | 修改 | 50、52、联合 |
| [tests/artifact.test.tsx](packages/harness/client-ui/tests/artifact.test.tsx) | 新增 | 52 |
| [tests/diagnostic-reader.ts](packages/harness/client-ui/tests/diagnostic-reader.ts) | 新增 | 52 |
| [tests/diagnostics.test.tsx](packages/harness/client-ui/tests/diagnostics.test.tsx) | 新增 | 52 |
| [tests/jobs.test.tsx](packages/harness/client-ui/tests/jobs.test.tsx) | 新增 | 50、联合 |
| [tests/workflow-run.test.tsx](packages/harness/client-ui/tests/workflow-run.test.tsx) | 新增 | 51 |

### packages/harness/compaction（1）

| 文件 | 变动 | 片次 |
| --- | --- | --- |
| [README.md](packages/harness/compaction/README.md) | 修改 | 52 |

### packages/harness/context（1）

| 文件 | 变动 | 片次 |
| --- | --- | --- |
| [README.md](packages/harness/context/README.md) | 修改 | 52 |

### packages/harness/core-api（4）

| 文件 | 变动 | 片次 |
| --- | --- | --- |
| [README.md](packages/harness/core-api/README.md) | 修改 | 50、51、52 |
| [src/ports/job-execution.ts](packages/harness/core-api/src/ports/job-execution.ts) | 修改 | 50 |
| [src/ports/persistence.ts](packages/harness/core-api/src/ports/persistence.ts) | 修改 | 50、52 |
| [src/ports/workflow.ts](packages/harness/core-api/src/ports/workflow.ts) | 修改 | 51 |

### packages/harness/core（9）

| 文件 | 变动 | 片次 |
| --- | --- | --- |
| [README.md](packages/harness/core/README.md) | 修改 | 50、51、52 |
| [package.json](packages/harness/core/package.json) | 修改 | 50 |
| [src/access/caller-access.ts](packages/harness/core/src/access/caller-access.ts) | 修改 | 50、51、52 |
| [src/access/service-boundary.ts](packages/harness/core/src/access/service-boundary.ts) | 修改 | 50、51、52 |
| [src/loop/model-attempt-budget.ts](packages/harness/core/src/loop/model-attempt-budget.ts) | 修改 | 52 |
| [src/loop/run-model-step.ts](packages/harness/core/src/loop/run-model-step.ts) | 修改 | 52 |
| [src/persistence/model-execution-ledger.ts](packages/harness/core/src/persistence/model-execution-ledger.ts) | 修改 | 52 |
| [src/runtime/turn-admission.ts](packages/harness/core/src/runtime/turn-admission.ts) | 修改 | 50、51 |
| [tests/access/caller-access.test.ts](packages/harness/core/tests/access/caller-access.test.ts) | 修改 | 50、51、52 |

### packages/harness/jobs（3）

| 文件 | 变动 | 片次 |
| --- | --- | --- |
| [README.md](packages/harness/jobs/README.md) | 修改 | 50、51 |
| [src/api.ts](packages/harness/jobs/src/api.ts) | 修改 | 50 |
| [src/service.ts](packages/harness/jobs/src/service.ts) | 修改 | 50 |

### packages/harness/observability（7）

| 文件 | 变动 | 片次 |
| --- | --- | --- |
| [README.md](packages/harness/observability/README.md) | 修改 | 52 |
| [src/artifacts/export-store.ts](packages/harness/observability/src/artifacts/export-store.ts) | 修改 | 52 |
| [src/controller.ts](packages/harness/observability/src/controller.ts) | 修改 | 52 |
| [src/diagnostics/export-store.ts](packages/harness/observability/src/diagnostics/export-store.ts) | 修改 | 52 |
| [src/diagnostics/recent-records.ts](packages/harness/observability/src/diagnostics/recent-records.ts) | 修改 | 52 |
| [tests/diagnostic-export-store.test.ts](packages/harness/observability/tests/diagnostic-export-store.test.ts) | 修改 | 52 |
| [tests/diagnostics-read.test.ts](packages/harness/observability/tests/diagnostics-read.test.ts) | 修改 | 52 |

### packages/harness/protocol（18）

| 文件 | 变动 | 片次 |
| --- | --- | --- |
| [README.md](packages/harness/protocol/README.md) | 修改 | 50、51、52 |
| [package.json](packages/harness/protocol/package.json) | 修改 | 50、51、52 |
| [src/app/diagnostics.ts](packages/harness/protocol/src/app/diagnostics.ts) | 修改 | 52 |
| [src/app/inspection.ts](packages/harness/protocol/src/app/inspection.ts) | 新增 | 52 |
| [src/app/jobs.ts](packages/harness/protocol/src/app/jobs.ts) | 新增 | 50、52 |
| [src/app/methods.ts](packages/harness/protocol/src/app/methods.ts) | 修改 | 50、51、52 |
| [src/app/rollout.ts](packages/harness/protocol/src/app/rollout.ts) | 修改 | 52 |
| [src/app/schema.ts](packages/harness/protocol/src/app/schema.ts) | 修改 | 50、51、52 |
| [src/app/thread.ts](packages/harness/protocol/src/app/thread.ts) | 修改 | 50、51 |
| [src/app/workflow.ts](packages/harness/protocol/src/app/workflow.ts) | 新增 | 51 |
| [tests/app/fixtures/inspection.ts](packages/harness/protocol/tests/app/fixtures/inspection.ts) | 新增 | 52 |
| [tests/app/fixtures/jobs.ts](packages/harness/protocol/tests/app/fixtures/jobs.ts) | 新增 | 50 |
| [tests/app/fixtures/workflow.ts](packages/harness/protocol/tests/app/fixtures/workflow.ts) | 新增 | 51 |
| [tests/app/inspection.test.ts](packages/harness/protocol/tests/app/inspection.test.ts) | 新增 | 52 |
| [tests/app/jobs.test.ts](packages/harness/protocol/tests/app/jobs.test.ts) | 新增 | 50 |
| [tests/app/methods.test.ts](packages/harness/protocol/tests/app/methods.test.ts) | 修改 | 50、51、52 |
| [tests/app/schema.test.ts](packages/harness/protocol/tests/app/schema.test.ts) | 修改 | 50、51、52 |
| [tests/app/workflow.test.ts](packages/harness/protocol/tests/app/workflow.test.ts) | 新增 | 51 |

### packages/harness/storage（36）

| 文件 | 变动 | 片次 |
| --- | --- | --- |
| [README.md](packages/harness/storage/README.md) | 修改 | 50、51、52 |
| [src/migrations/0028-context-evidence.sql](packages/harness/storage/src/migrations/0028-context-evidence.sql) | 新增 | 52 |
| [src/migrations/manifest.ts](packages/harness/storage/src/migrations/manifest.ts) | 修改 | 52 |
| [src/sqlite/pagination-cursor.ts](packages/harness/storage/src/sqlite/pagination-cursor.ts) | 修改 | 50 |
| [src/sqlite/repositories/context-evidence.ts](packages/harness/storage/src/sqlite/repositories/context-evidence.ts) | 新增 | 52 |
| [src/sqlite/repositories/job-repository.ts](packages/harness/storage/src/sqlite/repositories/job-repository.ts) | 修改 | 50 |
| [src/sqlite/repositories/model-attempt-repository.ts](packages/harness/storage/src/sqlite/repositories/model-attempt-repository.ts) | 修改 | 52 |
| [src/sqlite/repositories/thread-repository.ts](packages/harness/storage/src/sqlite/repositories/thread-repository.ts) | 修改 | 50、51 |
| [src/sqlite/repositories/tool-invocation-repository.ts](packages/harness/storage/src/sqlite/repositories/tool-invocation-repository.ts) | 修改 | 51 |
| [src/sqlite/repositories/workflow-repository.ts](packages/harness/storage/src/sqlite/repositories/workflow-repository.ts) | 修改 | 51 |
| [src/sqlite/repository-views.ts](packages/harness/storage/src/sqlite/repository-views.ts) | 修改 | 50、51、52 |
| [src/sqlite/unit-of-work.ts](packages/harness/storage/src/sqlite/unit-of-work.ts) | 修改 | 50、51 |
| [tests/acceptance/sidebar-chat-submit.ts](packages/harness/storage/tests/acceptance/sidebar-chat-submit.ts) | 修改 | 52 |
| [tests/acceptance/sidebar-diagnostics.ts](packages/harness/storage/tests/acceptance/sidebar-diagnostics.ts) | 新增 | 52、联合 |
| [tests/acceptance/sidebar-jobs.ts](packages/harness/storage/tests/acceptance/sidebar-jobs.ts) | 新增 | 50、52、联合 |
| [tests/acceptance/sidebar-progress.ts](packages/harness/storage/tests/acceptance/sidebar-progress.ts) | 修改 | 50、联合 |
| [tests/acceptance/sidebar-thread-history.ts](packages/harness/storage/tests/acceptance/sidebar-thread-history.ts) | 修改 | 52 |
| [tests/acceptance/sidebar-workflow.ts](packages/harness/storage/tests/acceptance/sidebar-workflow.ts) | 新增 | 51、52 |
| [tests/acceptance/verify-chromium-native-ipc.ts](packages/harness/storage/tests/acceptance/verify-chromium-native-ipc.ts) | 修改 | 50、51、52 |
| [tests/acceptance/verify-native-host-product.ts](packages/harness/storage/tests/acceptance/verify-native-host-product.ts) | 修改 | 50、51、52 |
| [tests/fixtures/native-chat-provider.ts](packages/harness/storage/tests/fixtures/native-chat-provider.ts) | 修改 | 50、51 |
| [tests/fixtures/native-diagnostics.ts](packages/harness/storage/tests/fixtures/native-diagnostics.ts) | 新增 | 52 |
| [tests/fixtures/native-jobs.ts](packages/harness/storage/tests/fixtures/native-jobs.ts) | 新增 | 50、51 |
| [tests/fixtures/native-workflow.ts](packages/harness/storage/tests/fixtures/native-workflow.ts) | 新增 | 51 |
| [tests/integration/context-compaction-sqlite.test.ts](packages/harness/storage/tests/integration/context-compaction-sqlite.test.ts) | 修改 | 52 |
| [tests/integration/context-hooks-sqlite.test.ts](packages/harness/storage/tests/integration/context-hooks-sqlite.test.ts) | 修改 | 52 |
| [tests/integration/diagnostics-export-sqlite.test.ts](packages/harness/storage/tests/integration/diagnostics-export-sqlite.test.ts) | 修改 | 52 |
| [tests/integration/diagnostics-read-sqlite.test.ts](packages/harness/storage/tests/integration/diagnostics-read-sqlite.test.ts) | 修改 | 52 |
| [tests/integration/native-diagnostics-sqlite.test.ts](packages/harness/storage/tests/integration/native-diagnostics-sqlite.test.ts) | 新增 | 52 |
| [tests/integration/native-jobs-sqlite.test.ts](packages/harness/storage/tests/integration/native-jobs-sqlite.test.ts) | 新增 | 50、52 |
| [tests/integration/native-workflow-sqlite.test.ts](packages/harness/storage/tests/integration/native-workflow-sqlite.test.ts) | 新增 | 51、52 |
| [tests/integration/plugin-catalog-sqlite.test.ts](packages/harness/storage/tests/integration/plugin-catalog-sqlite.test.ts) | 修改 | 52 |
| [tests/integration/rollout-export-sqlite.test.ts](packages/harness/storage/tests/integration/rollout-export-sqlite.test.ts) | 修改 | 52 |
| [tests/lifecycle.test.ts](packages/harness/storage/tests/lifecycle.test.ts) | 修改 | 50 |
| [tests/migrations.test.ts](packages/harness/storage/tests/migrations.test.ts) | 修改 | 52 |
| [tests/repositories.test.ts](packages/harness/storage/tests/repositories.test.ts) | 修改 | 52 |

### packages/harness/workflow（4）

| 文件 | 变动 | 片次 |
| --- | --- | --- |
| [README.md](packages/harness/workflow/README.md) | 修改 | 51 |
| [package.json](packages/harness/workflow/package.json) | 修改 | 51 |
| [src/api.ts](packages/harness/workflow/src/api.ts) | 修改 | 51 |
| [src/service.ts](packages/harness/workflow/src/service.ts) | 修改 | 51 |

### vendor/deepseek-harness（2）

| 文件 | 变动 | 片次 |
| --- | --- | --- |
| [README.md](vendor/deepseek-harness/README.md) | 修改 | 50、51、52、联合 |
| [UPSTREAM.json](vendor/deepseek-harness/UPSTREAM.json) | 修改 | 50、51、52、联合 |
