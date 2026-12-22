# GensideAI Native Harness · PR‑16 阶段 F 总验收

Windows x64 · 2026‑12‑22 开工 · 范围为当前工作树的完整 Client UI

<a id="stage-f-decision"></a>

**状态　PR‑16 正式结束。** 以下为同一锁定版本的最终结论。

[片次与授权](#coverage) · [F01～F26](#stage-f-matrix) · [三条业务链](#scenarios) · [工程复验](#engineering) · [复现方法](#reproduce) · [来源](#source-verification) · [工作树](#changes)

<a id="coverage"></a>

## F1 · 交付核对与关闭范围

依据[实施方案第 16.4 节](GensideAI_Native_Harness_Implementation_V1.md#chapter-16)，按用户能操作的入口、真实授权和持久事实判定。对照第 14.7～14.11 节与[第 18 节](GensideAI_Native_Harness_Implementation_V1.md#chapter-18)的协议、Core、装配、事件/存储、恢复、模型、领域、前端和 Slots。后端已有 Goal、Plan、Interaction、Hooks、Trace 及旧定时任务只作既有能力回归。PR‑17 的调度、目标/计划新界面和跨领域编排，PR‑18 的导入、整包替换、安装及回退均另验。没有将 CoreReady、CordisReady 或 Windows 上的局部隔离证明等同于 PlatformReady。

**阶段 B 的判定依据。** [第四十二片](GensideAI_Native_Harness_PR16_Stage_B_Acceptance.md#stage-b-matrix)交付独立普通文本入口。[适配器](apps/app/lib/browseros/harness-chat-submit.ts)仅调用 `chat/turn/thread/create`、`chat/turn/start` 与 `chat/turn/admission`。[正式 Host](apps/server/src/harness/native-product-bootstrap.ts)区分创建与提交的写授权和原请求读取。现有实施记录从 42 直接进入 46，未找到 43～45 的单独交付或独立验收，不能声称完成 55 个功能片。

| 用户动作 | 权属和适用范围 | 复核 |
| --- | --- | --- |
| 创建、发送与核对 | 原生历史最新窗口、无活动 Turn、配置获准。Shell 持有发送，旧版草稿独立，原文不进入会话回执 | F13、F14 |
| 停止与审批 | 网页摘要/提纲有原根停止及原审批，工作区有原读取停止，专家有原执行与远端取消的独立授权，Jobs/Workflow 分别控制。普通文本不带工具，未声明通用停止、提问或审批写入 | F03、F06～F12、F17～F18 |
| 读取和恢复 | 目录、正文、执行状态和结果分权。审批、提问与停止不得交给业务 Slot。第 19 节规定普通文本其他执行控制单独评审，未据编号缺口增加权限 | F04～F06、F12、F22 |

### 从实际入口核实范围

- **历史与执行。** 在[侧栏布局](apps/app/components/layout/ChatLayout.tsx)打开[历史入口](apps/app/screens/sidepanel/index/ConversationHistoryOverlay.tsx)。[原生历史](apps/app/screens/sidepanel/index/HarnessThreadHistory.tsx)先取根目录，选择只读元数据，显式打开后才读正文。展开原执行查看已获权的结果，切旧版时释放原生观察。旧版仍有独立的来源、操作和草稿。
- **任务与服务。** [对话区](apps/app/screens/sidepanel/index/Chat.tsx)的普通原生文本与旧版输入隔离。网页和工作区使用底部辅助操作，审批与停止由 Shell 持有。侧栏「更多插件」通向工具与技能，原生模型、技能及 MCP 入口只展示当前获准项。设置中「定时任务」下的 `#/scheduled/native` 独立承载 Jobs 和 Workflow。诊断与产物从原生历史的原会话或执行行进入。
- **有请求权才显示操作。** 阶段 B 的 [Shell 发送适配](apps/app/lib/browseros/harness-chat-submit.ts)严格绑定普通文本目标。当前[客户端输入测试](packages/harness/client-ui/tests/chat-submit.test.tsx)、[正式接纳测试](packages/harness/storage/tests/integration/native-chat-turn-sqlite.test.ts)和[原审批入口](packages/harness/client-ui/src/views/BrowserTurnApprovalPanel.tsx)覆盖不同任务。`Interaction` 保留引擎层既有问答及恢复，普通无工具文本不产生工具审批或用户提问请求。没有查到把额外写权限列为第四十三至四十五片交付的依据。

### 实施方案各项如何判定

| 实施方案条款 | 本轮核实的内容 | 留在原有范围或后续阶段的内容 |
| --- | --- | --- |
| 第 14.7～14.11、15.9、16.4 节 | 原生入口、分层授权、三个优先场景、六个 Slot、复用字节与降级，见 [F01](#f01)～[F20](#f20) | 业务扩展仍使用原工具与审批边界，未扩展委派层级 |
| 第 18.1 协议、Core、Cordis、插件目录、控制面、本地委派 | [F06](#f06)～[F08](#f08)、[F20](#f20)～[F22](#f22) 核对真实执行、目录和双装配 | CoreReady 与 CordisReady 按现有门槛回归，不扩大到平台就绪 |
| 第 18.1 事件与数据库、State/Thread/Rollout、History、恢复、Trace、Hooks | [F04](#f04)～[F06](#f06)、[F12](#f12)、[F19](#f19)、[F21](#f21) 验公开投影、窗口和导出，Harness 回归核对 Hook 释放、诊断故障隔离 | 原始私有事件、外部遥测服务和任意 Trace 浏览无新增签名权限 |
| 第 18.1 模型、上下文、ACP、A2A、MCP、Browser、技能/进程、沙箱/文件/凭据 | [F07](#f07)～[F16](#f16)、[F19](#f19)、[F23](#f23) 验已暴露操作和隔离反例 | 未承诺所有供应商或未受测沙箱操作 |
| 第 18.1 阶段 D 入口、Workflow/Jobs、Goal/Plan/Preset、Context/Compaction/Interaction、调度 | [F13](#f13)～[F19](#f19) 覆盖当前服务视图，C6 和全量用例覆盖已有 Goal、Plan、Interaction | 新调度、目标与计划界面、跨领域编排和时区补跑归 PR‑17 |
| 第 18.1 前端、Slots、发行与 第 18.2 资源链 | [F01](#f01)～[F03](#f03)、[F24](#f24)～[F26](#f26) 验证 WXT、Native Host 和两套 C6 | 正式资源替换、CRX、安装、升级、OTA 选择与回退归 PR‑18 |
| 第 19 Profile、稳定核心、Cordis 打包、Win32 管道与进程树、浏览器内复用、run/evaluate/Python | [F07](#f07)、[F08](#f08)、[F21](#f21)～[F26](#f26) 回归真实启动、浏览器拒绝、持久化与进程释放 | 只覆盖受测 Windows 和既有浏览器接口 |
| 第 19 本地委派、专家目录与 Slots、后台任务、能力服务、文本、持久历史 | [三条业务链](#scenarios)及 [F01～F20](#stage-f-matrix) 逐项检查。普通文本授权见阶段 B | 任何额外执行控制须独立评审 |
| 第 19 旧数据归属、定时 ACP、安装与新旧兼容 | [F16](#f16)、[F24](#f24) 验现有 ACP 和两个真实旧端方向 | 旧数据归属与安装迁移归 PR‑18，定时 ACP 编排归 PR‑17。第 19 节整个平台的八项条件不在本次关闭范围 |

### 片次、主要签名边界和复验映射

片次链接指向各自的实现与测试记录。F 编号定位本轮判据及复验事实。服务端授权位于 [Native Host 装配](apps/server/src/harness/native-product-bootstrap.ts)，[应用请求](packages/harness/protocol/src/app/methods.ts)、[Shell 适配器](apps/app/lib/browseros/)和[领域视图](packages/harness/client-ui/src/views/)有各自的生命周期。

| 片次 | 真实入口和控制边界 | 本轮对应项 |
| --- | --- | --- |
| [1](GensideAI_Native_Harness_Implementation_V1.md#pr-16-sidebar-header) | 头部更多插件、Shell 作用域、注册和撤销 | F01、F02 |
| [2](GensideAI_Native_Harness_Implementation_V1.md#pr-16-workspace-progress) [5](GensideAI_Native_Harness_Implementation_V1.md#pr-16-workspace-preview) [7](GensideAI_Native_Harness_Implementation_V1.md#pr-16-workspace-interrupt) [9](GensideAI_Native_Harness_Implementation_V1.md#pr-16-workspace-submit) [12](GensideAI_Native_Harness_Implementation_V1.md#pr-16-workspace-admission-dismiss) | 工作区进度、持久结果、原读取取消、显式选择与提交、未确认登记移除。授权、预览、停止分别核验 | F09、F12 |
| [3](GensideAI_Native_Harness_Implementation_V1.md#pr-16-browser-progress) [4](GensideAI_Native_Harness_Implementation_V1.md#pr-16-browser-summary) [6](GensideAI_Native_Harness_Implementation_V1.md#pr-16-browser-approval) [8](GensideAI_Native_Harness_Implementation_V1.md#pr-16-browser-submit) [10](GensideAI_Native_Harness_Implementation_V1.md#pr-16-browser-admission) [11](GensideAI_Native_Harness_Implementation_V1.md#pr-16-browser-admission-dismiss) [13](GensideAI_Native_Harness_Implementation_V1.md#pr-16-browser-interrupt) | 网页根状态、摘要、原委派审批、显式选页、接纳核对与移除、原根取消。签名操作绑定原文档 | F07、F12 |
| [14](GensideAI_Native_Harness_Implementation_V1.md#pr-16-browser-delegation) [15](GensideAI_Native_Harness_Implementation_V1.md#pr-16-browser-delegation-watch) [16](GensideAI_Native_Harness_Implementation_V1.md#pr-16-browser-turn-watch) | 委派详情、父子观察、根进度自动更新，订阅提示触发只读核对 | F06、F07、F22 |
| [17](GensideAI_Native_Harness_Implementation_V1.md#pr-16-agent-list) [18](GensideAI_Native_Harness_Implementation_V1.md#pr-16-product-experts) [19](GensideAI_Native_Harness_Implementation_V1.md#pr-16-agent-list-watch) [20](GensideAI_Native_Harness_Implementation_V1.md#pr-16-expert-refresh) [21](GensideAI_Native_Harness_Implementation_V1.md#pr-16-expert-settings) | 专家目录、可信启动、发现订阅、显式刷新、启停及重启。读取和远端发现分权 | F10、F21 |
| [22](GensideAI_Native_Harness_Implementation_V1.md#pr-16-expert-registration) [23](GensideAI_Native_Harness_Implementation_V1.md#pr-16-expert-unregistration) [24](GensideAI_Native_Harness_Implementation_V1.md#pr-16-expert-config-change) [25](GensideAI_Native_Harness_Implementation_V1.md#pr-16-expert-tabs) | 授权候选、注册移除、可信后继配置、技能标签的原版本绑定 | F02、F10 |
| [26](GensideAI_Native_Harness_Implementation_V1.md#pr-16-expert-turn) [27](GensideAI_Native_Harness_Implementation_V1.md#pr-16-expert-task) [28](GensideAI_Native_Harness_Implementation_V1.md#pr-16-expert-task-cancel) [29](GensideAI_Native_Harness_Implementation_V1.md#pr-16-expert-result) | 专家单次执行、远端查询、取消、结果。按原请求、版本、Task/Context 和结果契约核对 | F03、F11、F12 |
| [30](GensideAI_Native_Harness_Implementation_V1.md#pr-16-thread-directory) [31](GensideAI_Native_Harness_Implementation_V1.md#pr-16-thread-history) [32](GensideAI_Native_Harness_Implementation_V1.md#pr-16-thread-history-watch) [33](GensideAI_Native_Harness_Implementation_V1.md#pr-16-thread-list-watch) | 原生历史入口的根目录、固定窗口正文及两类独立观察 | F04、F05、F22 |
| [34](GensideAI_Native_Harness_Implementation_V1.md#pr-16-thread-turn) [35](GensideAI_Native_Harness_Implementation_V1.md#pr-16-thread-interrupt) [36](GensideAI_Native_Harness_Implementation_V1.md#pr-16-thread-approval) | 按原 Turn 读取、停止网页根任务、提交原审批与只读回执 | F06、F07、F12 |
| [37](GensideAI_Native_Harness_Implementation_V1.md#pr-16-thread-delegation) [38](GensideAI_Native_Harness_Implementation_V1.md#pr-16-thread-delegation-watch) [39](GensideAI_Native_Harness_Implementation_V1.md#pr-16-thread-summary) [40](GensideAI_Native_Harness_Implementation_V1.md#pr-16-thread-workspace) [41](GensideAI_Native_Harness_Implementation_V1.md#pr-16-thread-expert) | 原执行委派、精确退订、摘要、工作区预览与停止、非最近专家历史 | F06～F11 |
| [42](GensideAI_Native_Harness_Implementation_V1.md#pr-16-chat-submit) | 原生普通文本输入、接纳、核对与显式移除。后续模型选择只影响下一次提交 | F13 |
| [46](GensideAI_Native_Harness_Implementation_V1.md#pr-16-chat-presets) [47](GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-skill-directory) [48](GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-mcp-inventory) [49](GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-agent-execution) | 主备模型与 Preset、技能原文件、授权 MCP 发现、驱动与父子归属 | F14～F16 |
| [50](GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-jobs) [51](GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-workflow) [52](GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-diagnostics) | 独立原生任务页、模板和检查点、诊断上下文及授权下载 | F17～F19 |
| [53](GensideAI_Native_Harness_Implementation_V1.md#pr-16-host-plugins) [54](GensideAI_Native_Harness_Implementation_V1.md#pr-16-client-plugins) [55](GensideAI_Native_Harness_Implementation_V1.md#pr-16-browser-page-outline) | 可信 Host 插件、独立 Client 实例、展示绑定和 page_outline | F02、F03、F08、F20 |

<details>
<summary>102 个应用请求与 11 个通知的归属</summary>

按[应用 Schema](packages/harness/protocol/src/app/schema.ts)运行时键集核对。102 个请求各有同名成功应答。下表列出协议归属，实际可用性受[正式 Host 配置](apps/server/src/harness/native-product-bootstrap.ts)、[App Server 分发](packages/harness/app-server/src/rpc/dispatch-request.ts)和当前资源授权共同限制。

| 能力 | 请求数 | 方法 | 授权边界及复验项 |
| --- | ---: | --- | --- |
| 连接 | 3 | `initialize`、`health/ping`、`capabilities/read` | 握手、存活和公布的能力，均不能替代资源授权。F01、22～24 |
| 通用控制面 | 4 | `thread/create`、`thread/resume`、`turn/start`、`events/read` | 协议保留，签名普通会话无通用创建、恢复、执行或原始事件读取权限。F04、12、23 |
| 目录与原执行 | 7 | `thread/list`、`thread/list/watch`、`thread/read`、`history/read`、`history/watch`、`thread/turn/locate`、`thread/turn/read` | 元数据、观察、固定正文、原执行分别核权。F04～06 |
| 网页取证 | 12 | `browser/turn/admission`、`browser/turn/approval/read`、`browser/turn/approval/receipt/read`、`browser/turn/delegation/read`、`browser/turn/delegation/unwatch`、`browser/turn/delegation/watch`、`browser/turn/interrupt`、`browser/turn/outline/read`、`browser/turn/result/read`、`browser/turn/start`、`browser/turn/thread/create`、`approval/respond` | 仅原浏览器操作与已核验待审批目标，委派只读，结束观察按原绑定释放。F07、08、12 |
| 工作区 | 11 | `workspace/read/admission`、`workspace/read/grant/current`、`workspace/read/grant/unwatch`、`workspace/read/grant/watch`、`workspace/read/result`、`workspace/read/start`、`workspace/read/thread/create`、`thread/subscribe`、`thread/unsubscribe`、`turn/read`、`turn/interrupt` | 工作区任务专用路由核对授予和原执行，不授予普通文本通用停止权。F09、12、22 |
| 专家目录 | 16 | `agent/list`、`agent/list/watch`、`agent/discovery/refresh`、`agent/discovery/watch`、`agent/expert/candidates/read`、`agent/expert/config/candidates/read`、`agent/expert/config/change`、`agent/expert/config/change/read`、`agent/expert/enabled/set`、`agent/expert/register`、`agent/expert/registration/list`、`agent/expert/registration/read`、`agent/expert/settings/read`、`agent/expert/skills/read`、`agent/expert/unregister`、`agent/expert/unregistration/read` | 读取、发现、注册、启停、移除和换版分权，按原请求核对持久结果。F02、10 |
| 专家任务 | 13 | `expert/turn/admission`、`expert/turn/approval/respond`、`expert/turn/capability`、`expert/turn/interrupt`、`expert/turn/read`、`expert/turn/start`、`expert/turn/thread/create`、`expert/turn/unwatch`、`expert/turn/watch`、`expert/task/cancel`、`expert/task/cancel/approval/respond`、`expert/task/read`、`expert/task/refresh` | 发送、查询、远端取消和审批用途分离。本地结果展示不触发远端调用。F03、11、12 |
| 文本及下一轮配置 | 5 | `chat/turn/admission`、`chat/turn/start`、`chat/turn/thread/create`、`model/list`、`preset/list` | 创建空根、接纳与原回执。模型和预设仅作用于获准新轮次。F13、14 |
| 目录与能力 | 6 | `service/catalog/watch`、`skill/list`、`skill/read`、`mcp/discover`、`mcp/list`、`agent/execution/read` | 只读展示不隐式加载技能、连接服务或启动子进程。F14～16 |
| Jobs 与 Workflow | 12 | `jobs/admission/read`、`jobs/cancel`、`jobs/events/read`、`jobs/list`、`jobs/read`、`jobs/submit`、`jobs/watch`、`workflow/admission/read`、`workflow/cancel`、`workflow/list`、`workflow/read`、`workflow/submit` | 各自接纳、取消和状态证据。工作流复用任务通知，不凭通知推断终态。F17、18 |
| 诊断及下载 | 7 | `diagnostics/access`、`diagnostics/export`、`diagnostics/read`、`context/read`、`rollout/export`、`artifact/read`、`artifact/release` | 按原范围重验，产物限原连接、单次顺序分块及释放。F19 |
| 插件与展示 | 6 | `plugins/enabled/set`、`plugins/mutation/read`、`plugins/settings/read`、`plugins/snapshot`、`ui/contributions/read`、`ui/presentation/set` | 目录快照不授权更改。可信 Host、Client 启停与已注册原版本展示分开处理。F02、03、20、24 |

Client 发出 `initialized`。其余十个通知由服务端发出，分别为 `agent/discovery/changed`、`agent/list/changed`、`browser/turn/delegation/changed`、`expert/turn/changed`、`history/changed`、`jobs/changed`、`service/catalog/changed`、`thread/event`、`thread/list/changed`、`workspace/read/grant/changed`。通用线程事件限原授权订阅。变更提示要求重新核权读取，不能据此追加不同快照的页面。

</details>

### 历史矩阵索引

| 原报告 | 对应本轮核验 |
| --- | --- |
| [A](GensideAI_Native_Harness_PR16_Stage_A_Acceptance.md#stage-a-matrix) | 1～5 → F21、22、26。6～8 → F07～09。9～11 → F03、10、11。12～13 → F05、06。14～16 → F12、22、23。17～20 → F01～03、11、25、26 |
| [B](GensideAI_Native_Harness_PR16_Stage_B_Acceptance.md#stage-b-matrix) | 发送手势、输入、同键/异键、会话归属、后继、字节和风险确认 → F12、13。配置和路线 → F14。两页、旧入口和释放 → F22～26 |
| [C](GensideAI_Native_Harness_PR16_Stage_C_Acceptance.md#stage-c-matrix) | C01～08 → F13、14。C09～13 → F15、22。C14～16 → F06、16。C17～20 → F01～03、07～13、23～25 |
| [D](GensideAI_Native_Harness_PR16_Stage_D_Acceptance.md#stage-d-matrix) | D01～06 → F17、21。D07～09 → F18。D10～13 → F19、23。D14～16 → F22～26 |
| [E](GensideAI_Native_Harness_PR16_Stage_E_Acceptance.md#matrix) | E01～06 → F12、20、21、23。E07～09 → F02、03、10、11。E10～12 → F07、08。E13～15 → F22、24、25。E16～18 → F04～19、26 |

<a id="scenarios"></a>

## F2 · 跨模块实证

### 运行中接入 A2A 专家

[签名双页及结果绑定](packages/harness/storage/tests/acceptance/sidebar-client-plugins.ts)的 `registered-presentation` 使用同一临时 Profile、编译 Host、两份持续打开的扩展文档。右页先看到预置的 support，左页选择 reports 的 v1 候选、确认联网校验。右页不重开就出现 reports。查询原库只存在一个 reports/v1 注册，注册前后 Thread、Turn、事件、模型和工具计数不变。右页先在没有专属绑定时发起任务、批准一次，通用视图显示真实返回，增加一个 Turn 和一次工具调用。随后显式绑定，在原结果上观察报告视图出现。解除绑定时仅保留安全文本，重新绑定后恢复。移除本地定位，再提交 support。两次提交分别对应一次原审批，四次绑定变化与原专家版本、Schema 1、`sidebar.expert-result` 和组件 key 逐项匹配。进入非最近一次任务只读查看，在历史禁用/启用展示、断线重连及换会话均不改变账本。另保留原来两位预置专家的正向回归。两种场景各有两个独立受控 HTTPS A2A 端点，每位专家各一次发送，零查询、零取消。

[同目录双装配](packages/harness/storage/tests/integration/native-orchestrator-directory-sqlite.test.ts)独立核验模型可见性。两个已认证客户端负责同一 Boot 目录的运行时注册、刷新、停用和重新启用。进程内获准的 Orchestrator 复用同一个 ExpertCatalog 和工具注册表，运行完整 Native Loop。未注册及禁用时工具列表为空，注册、刷新及重新启用后分别只有 `list_expert_agents`，核对模型请求、持久版本绑定、真实派发一次和结果。三个版本互异，旧读取引用失效且首次快照不变，每种装配三次认证发现，零远端任务。相同原 Thread、请求发给签名连接时 `turn/start` 被拒。该层使用真实 SQLite、工具和受控模型夹具，不把普通签名聊天当成具备专家工具权限的模型。

[任务控制及回执](packages/harness/storage/tests/acceptance/sidebar-expert-turn.ts)独立覆盖 Task、Message、审批、查询、取消、目录覆盖及失权，按各自的原任务证据计数。详细计数见 F10、F11。

### 可信提纲与原网页摘要

[真实网页与账本](packages/harness/storage/tests/acceptance/sidebar-browser-plugin.ts)在原生主文档放置中英文和表情标题、转义的脚本文本、正文私有标记及伪造的标题标签。提纲只交付真实 AX 标题，脚本只作为文字，正文和伪标题不入工具结算。按原调用 ID 对齐一次 Native AX、一次 `delegate_agent` 和一次 `page_outline`，两条执行、两次工具和四次模型调用。停用后拒绝新调用。导航后两页通过原生目录和历史读取原持久结果，撤销结果权后两页清除，账本无增量。两连接满额时另一个设置页零业务读取，等待主动释放后才显式重连。拒绝、停用和停止的三轮反例共零子委派、零 AX。原摘要、在途停用与重启分别见 F07、F08、F20。

### 六个位置与错误隔离

[真实 Shell](apps/app/components/layout/ChatLayout.tsx)和[签名组件入口](apps/app/tests/acceptance/workspace-progress.probe.tsx)共用原六个位置。`sidebar.header` 进入工具和技能并返回原按钮。`sidebar.agent-list` 展示授权目录，`sidebar.expert-tabs` 在概览与技能间切换。`sidebar.expert-result` 单挂载 `reports.text` → ExpertReportText 或 `support.answer` → ExpertAnswerText。`sidebar.task-progress` 展示任务和局部错误，`sidebar.footer` 打开摘要、提纲和工作区。四次提纲请求均令一项进度贡献抛错，分别批准、拒绝、导航后停止、停用后停止。每轮先确认相邻审批与停止仍可操作。`verifyShellAction` 从签名文档只取根线程和请求定位，联查 SQLite 原接纳、原调用及审批。批准和拒绝分别核对审批 ID、Invocation ID、唯一的持久决定序号及消费记录。后两次核对原执行和接纳水位、实际取消、未消费和零决定。随后同 ID 重新挂载一次并撤下。没有新增 Slot、工具权限或隐式发送。Renderer 自身异常与 Schema 反例由[结果组件测试](packages/harness/client-ui/tests/expert-result.test.tsx)单独验证。

<a id="stage-f-matrix"></a>

## F3 · 逐项核验

位置指向用户实际入口。验收列中“签名”是现有签名扩展文档中的生产组件或页面验证，“WXT”是解压包入口。SQLite 为真实文件库，模拟 DOM、受控服务、测试夹具和正式生产入口的边界见[工程复验](#engineering)。下表的短名称指向实际测试文件，选择器按原参数单独执行。

| 编号与范围 | 用户入口与授权 | 可核对的事实与拒绝行为 | 复验依据 | 结论 |
| --- | --- | --- | --- | --- |
| <a id="f01"></a>**F01** 产品入口 | 历史、更多插件、原生服务、原生任务、旧定时任务。Shell 分别检测 API、取票、读取和写入能力。无 API 保留旧服务，取票失败停留原生错误。只读、未配置、空目录与满载均有可操作返回路径。 | WXT 三种环境均实载侧栏及设置页。已发布空目录不回退静态授权，第三页连接受限后可在释放时重新尝试。 | [WXT 入口](apps/app/tests/acceptance/verify-harness-sidebar.ts) · [布局及焦点](apps/app/tests/acceptance/verify-harness-display.ts) · [签名 service-catalog](packages/harness/storage/tests/acceptance/sidebar-service-catalog.ts) · [签名 plugins](packages/harness/storage/tests/acceptance/sidebar-plugins.ts)<br>`--service-catalog` `--plugins`<br>例 `verifyNativeSettings / verifyNativeTasks` | 通过 |
| <a id="f02"></a>**F02** 六个 Slots | 更多插件、专家列表、标签、结果、进度和底部入口。按 Shell 实例声明、排序、精确释放。拒绝重复 ID、重复 key 和未声明位置，晚加载的旧实例不能覆盖新注册。 | 注册表 7 项、出口 6 项、专家标签 12 项。StrictMode 重挂与切会话后仅保留本代订阅。签名双页切换标签仅挂一项。 | [UI registry](packages/harness/client-ui/tests/registry.test.ts) · [UI slot-outlet](packages/harness/client-ui/tests/slot-outlet.test.tsx) · [UI expert-tabs](packages/harness/client-ui/tests/expert-tabs.test.tsx) · [签名 expert-tabs](packages/harness/storage/tests/acceptance/sidebar-expert-tabs.ts) · [六槽探针](apps/app/tests/acceptance/workspace-progress.probe.tsx)<br>`--expert-turn` `--client-plugins`<br>例 `声明和插件在同一轮替换，已卸载实例的冲突回调和过期撤销都失效` | 通过 |
| <a id="f03"></a>**F03** 双 Renderer 与 Shell | 选中 reports 或 support，绑定、解绑并打开历史。只读授权先于降级。原专家、版本、renderer key、Schema 1 及本地注册共同决定单个组件。失权清除正文。错版、冲突、缺项或抛错保留授权安全文本。 | 两种来源分别运行两个 Renderer。7 项结果测试覆盖异常。进度贡献故障时仍可答复原审批与停止，随后同 ID 正常重挂。Shell 显式发送另见 F13。 | [签名 client-plugins](packages/harness/storage/tests/acceptance/sidebar-client-plugins.ts) · [UI expert-result](packages/harness/client-ui/tests/expert-result.test.tsx) · [UI plugin-runtime](packages/harness/client-ui/tests/plugin-runtime.test.tsx) · [签名 browser-plugin](packages/harness/storage/tests/acceptance/sidebar-browser-plugin.ts)<br>`--expert-presentation` `--browser-plugin`<br>例 `渲染器异常与暂停均只回退本项，Shell 可继续核对，卸载后按同 key 恢复` | 通过 |
| <a id="f04"></a>**F04** 原生根目录与历史权限 | 历史 → 原生，选中后再打开正文。`thread/list`、`thread/read`、`history/read` 及两类 watch 分权。先在 SQL 隔离 Profile 和内部根，再分页。禁止内部 Browser、专家管理线程、全文检索和原事件。 | 16 项一页，覆盖相同时间、非 BMP ID、并发插入、归档、原选择保留、晚到响应和撤权。仅选择不会请求正文。 | [同库目录](packages/harness/storage/tests/repositories.test.ts) · [SQLite thread-list-watch](packages/harness/storage/tests/integration/native-thread-list-watch-sqlite.test.ts) · [UI thread-list](packages/harness/client-ui/tests/thread-list.test.tsx) · [扩展 thread-list](apps/app/lib/browseros/harness-thread-list.test.ts) · [签名 thread-list-watch](packages/harness/storage/tests/acceptance/sidebar-thread-list-watch.ts)<br>`--thread-list` `--thread-list-watch` `--thread-history`<br>例 `签名目录发现全新根会话，跨 Profile、内部委派和两类专家管理线程均无提示` | 通过 |
| <a id="f05"></a>**F05** 固定窗口与恢复 | 翻页、停读、查看更新、跟随底部和重连。`history/watch` 仅提供失效提示。固定 `throughSeq`、当前持久水位和已安装窗口独立。提前、重复、乱序或缺口经核权重读，拒绝混页和过期游标。 | 同窗核对用户、助手、工具、审批、压缩、专家和产物引用 7 类。26 项历史组件测试含滚动锚点、新记录、回底、过期和换代清理。 | [签名 thread-history](packages/harness/storage/tests/acceptance/sidebar-thread-history.ts) · [签名 thread-transcript](packages/harness/storage/tests/acceptance/sidebar-thread-transcript.ts) · [SQLite thread-history-watch](packages/harness/storage/tests/integration/native-thread-history-watch-sqlite.test.ts) · [UI thread-history](packages/harness/client-ui/tests/thread-history.test.tsx) · [事件游标](packages/harness/client/tests/event-cursor.test.ts)<br>`--thread-history` `--thread-history-watch`<br>例 `错线程、错 Profile、边界漂移、跨页重复或乱序、游标环和未知载荷均不能拼接` | 通过 |
| <a id="f06"></a>**F06** 原执行与原请求 | 目录与历史的执行行、定位最近或更早执行。`thread/turn/locate` 与 `thread/turn/read` 核对原根、Turn 及接纳水位，活动槽变化不能替代原执行结算。错主体、未来水位或其他执行均拒绝。 | 同一原根覆盖 created、running、waiting_approval、waiting_remote、cancelling、completed、failed、cancelled、interrupted。A 离槽后再读原状态不覆盖 B。 | [SQLite thread-turn-read](packages/harness/storage/tests/integration/native-thread-turn-read-sqlite.test.ts) · [签名 thread-turn](packages/harness/storage/tests/acceptance/sidebar-thread-turn.ts) · [UI thread-turn](packages/harness/client-ui/tests/thread-turn.test.tsx) · [签名 thread-expert](packages/harness/storage/tests/acceptance/sidebar-thread-expert.ts)<br>`--thread-turn` `--thread-interrupt`<br>例 `原根连续接纳的九种持久状态可独立核对，A 离槽后 B 不覆盖其实际终态` | 通过 |
| <a id="f07"></a>**F07** 摘要、委派和原审批 | 显式选页、批准一次或拒绝、展开委派、核对摘要。主文档授权、原根审批、委派、子执行、原生 AX、工具结算和最终助手记录分别核对。收起按原实例退订，独立结果查询不写固定历史。 | 审批 6 种场景，停止含丢回执。已加载助手消息只定位一次。离窗可读原结果，历史核对不再访问页面。 | [签名 thread-approval](packages/harness/storage/tests/acceptance/sidebar-thread-approval.ts) · [签名 thread-delegation](packages/harness/storage/tests/acceptance/sidebar-thread-delegation.ts) · [签名 thread-summary](packages/harness/storage/tests/acceptance/sidebar-thread-summary.ts) · [SQLite browser-gateway](packages/harness/storage/tests/integration/native-browser-gateway-sqlite.test.ts) · [扩展 thread-delegation-watch](apps/app/lib/browseros/harness-thread-delegation-watch.test.ts)<br>`--thread-approval` `--browser-sidebar-progress` `--browser-sidebar-submit` `--browser-sidebar-cancel`<br>例 `static Native Gateway success 按原 invocation 结算` | 通过 |
| <a id="f08"></a>**F08** 可信 Browser 插件 | 启用插件 → 提取页面提纲 → 原执行回读。仅 `page_outline` 的原文档与用途有效。撤权、换文档、换实例和过期不得新增 AX。失去结果读取权后清空两页。 | 签名提纲按原调用核对 1 次委派、1 次子工具和 1 次 AX。22 项双装配测试含在途排空、退出不明、停用、重启与旧引用失效。 | [签名 browser-plugin](packages/harness/storage/tests/acceptance/sidebar-browser-plugin.ts) · [SQLite browser-plugin](packages/harness/storage/tests/integration/native-browser-plugin-sqlite.test.ts) · [UI browser-outline](packages/harness/client-ui/tests/browser-outline.test.tsx) · [AX 工具](packages/harness/browser/src/tools/page-outline.ts)<br>`--browser-plugin` `--plugin-lifecycle`<br>例 `static 原提纲仅一次派发，绑定原授予和用途，禁用、换实例、重启后仍可核对，撤权通知双面板` | 通过 |
| <a id="f09"></a>**F09** 工作区 | 侧栏或设置页选目录、相对路径提交、预览、停止。原授予、原接纳和原任务分别核验。拒绝越界或替换后的旧授权。改源文件仍读受控持久结果，过期、撤权或断开时清除正文并丢弃晚到回复。 | 两次命令共 3 次真实目录选择。工作区夹具按 42 种种子另计，含空文件、UTF‑8 截断、停止竞争、丢回执与恢复。原任务与 Browser 可同 Host 执行。 | [SQLite workspace-grant](packages/harness/storage/tests/integration/native-workspace-grant-sqlite.test.ts) · [SQLite workspace-browser-coexistence](packages/harness/storage/tests/integration/native-workspace-browser-coexistence-sqlite.test.ts) · [签名 thread-workspace](packages/harness/storage/tests/acceptance/sidebar-thread-workspace.ts) · [扩展 workspace-preview](apps/app/lib/browseros/harness-workspace-preview.test.ts) · [扩展 workspace-interrupt](apps/app/lib/browseros/harness-workspace-interrupt.test.ts)<br>`--workspace-sidebar-picker` `--workspace` `--thread-workspace` `--workspace-sidebar-cancel`<br>例 `cordis 同一 Native Host 结算固定工作区读取与原 Browser 委派` | 通过 |
| <a id="f10"></a>**F10** 专家发现 | 设置注册授权候选，另一页观察，再刷新、禁用、删除和重注册。`agent/list/watch` 和发现、管理分权。按原配置和请求核对，坏 Card、网络越权、旧版本和失效绑定拒绝。 | 同目录两种装配各 3 次认证发现、3 次真实 `list_expert_agents` 工具派发、0 次远端任务。重启后核对可信后继、3 份持久回执和异 Profile 空表。 | [SQLite orchestrator-directory](packages/harness/storage/tests/integration/native-orchestrator-directory-sqlite.test.ts) · [签名 expert-registration](packages/harness/storage/tests/acceptance/sidebar-expert-registration.ts) · [签名 expert-config-change](packages/harness/storage/tests/acceptance/sidebar-expert-config-change.ts) · [签名 expert-unregistration](packages/harness/storage/tests/acceptance/sidebar-expert-unregistration.ts) · [SQLite product-experts](packages/harness/storage/tests/integration/native-product-experts-sqlite.test.ts)<br>`--expert-directory` `--startup-profile`<br>例 `static 双端注册、撤下和换版与获准 Orchestrator 实际派发共享原目录` | 通过 |
| <a id="f11"></a>**F11** A2A 原任务 | 发送文本、批准、显式查询和显式取消，回到非最近历史。发送、查询、取消各自核验用途和凭据。原请求、专家版本、远端 Task/Context 与首次结果、最近有效观察、取消结算及真实终态分别持久化。 | 专家专项 reports 发送/查询/取消为 2/3/1，support 为 1/0/0。历史专项分别 1/1/1、1/0/0。只读展开、切换、重连和重挂均零新增远端请求。 | [签名 expert-turn](packages/harness/storage/tests/acceptance/sidebar-expert-turn.ts) · [签名 thread-expert](packages/harness/storage/tests/acceptance/sidebar-thread-expert.ts) · [SQLite expert-task](packages/harness/storage/tests/integration/native-expert-task-sqlite.test.ts) · [SQLite expert-cancel](packages/harness/storage/tests/integration/native-expert-cancel-sqlite.test.ts)<br>`--expert-turn` `--thread-expert`<br>例 `static 原任务查询和取消串行，取消必须单独批准，保留首次回执与最近查询` | 通过 |
| <a id="f12"></a>**F12** 审批、停止与未知回执 | 两页竞争答复、原任务停止、显式核对或移除本地定位。原审批 ID、请求、操作、版本及接纳绑定。未送达、提交后丢回复、旧回调和自然终态竞争分别核对。未确认不自动重发，移除本地记录不撤销已接纳任务。 | 网页审批适配 42 项、原根停止适配 43 项。分别实测批准/拒绝、审批/停止、取消后结算、跨页清理、后继任务隔离和按原决定恢复。 | [扩展 browser-approval](apps/app/lib/browseros/harness-browser-approval.test.ts) · [扩展 browser-interrupt](apps/app/lib/browseros/harness-browser-interrupt.test.ts) · [扩展 browser-approval-attempt](apps/app/lib/browseros/harness-browser-approval-attempt.test.ts) · [SQLite browser-turn-control](packages/harness/storage/tests/integration/native-browser-turn-control-sqlite.test.ts) · [签名 browser-interrupt](packages/harness/storage/tests/acceptance/sidebar-browser-interrupt.ts)<br>`--thread-approval` `--thread-interrupt` `--workspace-admission-dismiss` `--workspace-cancel-cross-tab`<br>例 `答复回执不符合原决定 0，保留核对目标且不再提交` | 通过 |
| <a id="f13"></a>**F13** 普通原生文本 | 原生对话 → 新建空根 → 当前最新历史发送。`chat/turn/thread/create` 零模型。`chat/turn/start` 只允许获权、无活动执行和原水位。`chat/turn/admission` 只查原请求。拒绝错主体、同键异参、过期、登记或锁失败。 | 两页共 3 次接纳和回复，0 工具。14 项输入测试另验 Enter、换行、中文组字、连按、字节上限和草稿。断线后只留定位及摘要，不落原文、附件或旧会话。 | [签名 chat-submit](packages/harness/storage/tests/acceptance/sidebar-chat-submit.ts) · [SQLite chat-turn](packages/harness/storage/tests/integration/native-chat-turn-sqlite.test.ts) · [UI chat-submit](packages/harness/client-ui/tests/chat-submit.test.tsx) · [扩展 chat-submit](apps/app/lib/browseros/harness-chat-submit.test.ts)<br>`--thread-chat`<br>例 `static 原生两面板并发幂等、只读回执、续写水位、模型上下文与工具隔离` | 通过 |
| <a id="f14"></a>**F14** 模型、Preset 与技能 | 下一轮配置、查看已授权技能并显式加载。`model/list`、`preset/list`、`skill/list`、`skill/read` 与工具授权分离。仅新接纳换配置。原文件身份或版本变化、撤权后旧 `TurnSkillBinding` 不能借新授权。 | 两条模型路由各实际收到 1 次请求。旧模型快照不变。技能覆盖同内容替换、版本不符、截断、纯文本和权限回收，展开或重挂不重放加载。 | [签名 skill](packages/harness/storage/tests/acceptance/sidebar-skill.ts) · [SQLite skill-catalog](packages/harness/storage/tests/integration/skill-catalog-sqlite.test.ts) · [SQLite skill](packages/harness/storage/tests/integration/native-skill-sqlite.test.ts) · [SQLite model-catalog](packages/harness/storage/tests/integration/model-catalog-sqlite.test.ts) · [签名 chat-submit](packages/harness/storage/tests/acceptance/sidebar-chat-submit.ts)<br>`--chat-presets` `--skills` `--service-catalog`<br>例 `static 已接纳技能不会随目录替换，同一 Client 新 Turn 使用新版本` | 通过 |
| <a id="f15"></a>**F15** MCP 能力 | 原生服务 → 出站 MCP → 显式发现。`mcp/list` 读取零隐式连接。`mcp/discover` 复核主体、端点、用途和原版本，凭据不进入 UI。旧引用不能派发到新连接。 | 受控 HTTPS Streamable HTTP 协商、分页及白名单发布，拒绝重复项。坏候选不覆盖有效目录。断流、变更通知或撤权撤下。混合目录每页一份观察，零工具执行。 | [签名 mcp](packages/harness/storage/tests/acceptance/sidebar-mcp.ts) · [SQLite mcp](packages/harness/storage/tests/integration/native-mcp-sqlite.test.ts) · [SQLite mcp-client](packages/harness/storage/tests/integration/mcp-client-sqlite.test.ts) · [UI mcp](packages/harness/client-ui/tests/mcp.test.tsx)<br>`--mcp` `--service-catalog`<br>例 `static 已授权 HTTPS MCP 只读快照、并发发现、坏候选、连接失效与撤权` | 通过 |
| <a id="f16"></a>**F16** ACP 与子执行 | 执行行 → 驱动与配置、父子委派。`agent/execution/read` 分开显示原 Preset、驱动能力和当前操作权。查询不取得启动或停止权，真实父子归属和工具结算才可展示。 | 签名历史核对 2 次原接纳、2 个真实 stdio 子进程退出。28 项 ACP 集成含权限拒绝、握手及 prompt 中断、断管、撤权与恢复零重放。 | [签名 agent-execution](packages/harness/storage/tests/acceptance/sidebar-agent-execution.ts) · [SQLite acp-driver](packages/harness/storage/tests/integration/acp-driver-sqlite.test.ts) · [SQLite agent-execution](packages/harness/storage/tests/integration/native-agent-execution-sqlite.test.ts) · [UI agent-execution](packages/harness/client-ui/tests/agent-execution.test.tsx)<br>`--agent-execution`<br>例 `static 真实单轮 ACP、输出投影、审批默认拒绝和重放幂等` | 通过 |
| <a id="f17"></a>**F17** Jobs 任务中心 | 设置 → 定时任务 → `#/scheduled/native`。目录、详情、事件续读、提交、取消及观察分权。同键重放返回原结果。覆盖分页、队列和配额，排队与运行中取消分别核验，硬退出后按原任务恢复。 | 签名两页 3 接纳、2 取消、2 模型尝试。存储与 UI 分别核对 queued、claimed、running、cancelling、completed、failed、cancelled、interrupted。 | [签名 jobs](packages/harness/storage/tests/acceptance/sidebar-jobs.ts) · [SQLite native-jobs](packages/harness/storage/tests/integration/native-jobs-sqlite.test.ts) · [SQLite jobs](packages/harness/storage/tests/integration/jobs-sqlite.test.ts) · [UI jobs](packages/harness/client-ui/tests/jobs.test.tsx)<br>`--jobs`<br>例 `static 专用根同事务接纳、双页只读核对、事件续读、跨代换版与重启` | 通过 |
| <a id="f18"></a>**F18** Workflow | 任务中心 → 受信模板 → 运行和节点详情。`workflow/submit` 绑定原定义。独立工具不构造 Agent 或 Job。依赖、条件、检查点、缺输入、失败、取消及重启按原图核验。工具结算不明不派后继。 | summary、review、measure、summary-measure、measure-report，conditional 两分支及 queued-summary、queued-review。签名 3 次接纳、1 次取消、1 个 ToolTask、4 次模型尝试。 | [签名 workflow](packages/harness/storage/tests/acceptance/sidebar-workflow.ts) · [SQLite workflow](packages/harness/storage/tests/integration/native-workflow-sqlite.test.ts) · [SQLite workflow-conditions](packages/harness/storage/tests/integration/workflow-conditions-sqlite.test.ts) · [SQLite sequential-workflow-job](packages/harness/storage/tests/integration/sequential-workflow-job-sqlite.test.ts) · [UI workflow-run](packages/harness/client-ui/tests/workflow-run.test.tsx)<br>`--workflow`<br>例 `static 五种定义与父任务、同请求、条件两侧、跨代原图、检查点和独立工具结算` | 通过 |
| <a id="f19"></a>**F19** 诊断、上下文与产物 | 原会话、执行 → 诊断 → 确认导出并下载。诊断、上下文来源、压缩、导出和下载独立核权。固定水位后追加不改变导出前缀。跨连接/主体、重放、过期、错偏移及读取中撤权不得交付。 | Chromium 完成事件与落盘回读的字节、摘要、UTF‑8、JSON 和逐行 JSONL 顺序一致。空数据与裁剪如实显示，Blob URL 已收回。两轮字节数见工程复验。 | [签名 diagnostics](packages/harness/storage/tests/acceptance/sidebar-diagnostics.ts) · [SQLite diagnostics](packages/harness/storage/tests/integration/native-diagnostics-sqlite.test.ts) · [扩展 artifact](apps/app/lib/browseros/harness-artifact.test.ts) · [UI artifact](packages/harness/client-ui/tests/artifact.test.tsx) · [UI diagnostics](packages/harness/client-ui/tests/diagnostics.test.tsx)<br>`--diagnostics` `--artifact-download`<br>例 `static 原主体、原执行与上下文证据，跨连接拒绝、JSON 与固定 JSONL、重启及独立授权` | 通过 |
| <a id="f20"></a>**F20** 可信插件生命周期 | 工具与技能 → 已安装的可信插件、展示绑定。`plugins/enabled/set`、`plugins/mutation/read`、`ui/contributions/read` 和 `ui/presentation/set` 分权。依赖失败、循环、激活失败和排空失败不发布新能力。无代码下载或核心替换。 | 13 项原生生命周期集成覆盖写前、已提交、已发布硬退出与异装配重开。同键异参、旧实例和旧释放拒绝。Host 与 Client 可独立改变，分别核对工具、Hook、Scope、Fiber 及视图回收。 | [签名 plugins](packages/harness/storage/tests/acceptance/sidebar-plugins.ts) · [SQLite plugin-lifecycle](packages/harness/storage/tests/integration/native-plugin-lifecycle-sqlite.test.ts) · [UI plugin-runtime](packages/harness/client-ui/tests/plugin-runtime.test.tsx) · [UI plugin-directory](packages/harness/client-ui/tests/plugin-directory.test.tsx) · [插件实例](packages/harness/cordis/tests/plugin-runtime.test.ts)<br>`--plugins` `--plugin-lifecycle` `--client-plugins`<br>例 `static before 设置写入时进程硬退出，异装配只读恢复原请求` | 通过 |
| <a id="f21"></a>**F21** SQLite 和装配 | 启动、迁移、提交、跨装配重启。原接纳、配置、调用和终态按 SQLite 回读。旧库缺证拒绝猜测。验证提交前、已提交未回复、发布前及运行中断，保持原请求不重放。 | 新库与 27→28→29、失败回滚、重开均核验。静态和 Cordis 编译 C6 复核业务、持久记录、观察回执和资源交接，正式 Native Host 使用静态入口。 | [迁移回滚](packages/harness/storage/tests/migrations.test.ts) · [SQLite crash-recovery](packages/harness/storage/tests/integration/crash-recovery.test.ts) · [SQLite loop-crash-recovery](packages/harness/storage/tests/integration/native-loop-crash-recovery.test.ts) · [编译双装配](packages/harness/storage/tests/acceptance/verify-host.ts)<br>例 `v27 原地升级只增加可空来源统计，DDL 与版本同事务回滚` | 通过 |
| <a id="f22"></a>**F22** 签名与容量 | 两份扩展文档持续在线，第三份设置页尝试访问。原生目录或历史观察与详情使用本页已认证连接。第三页无权挤占。释放后显式重试，断线换票，迟到退订不能撤销新实例。 | 每页 1 条连接，目录/历史加合法详情每页 2 个订阅。拒绝超出 2 条连接、每连接 4 个在途、8,192 字节消息及 65,536 字节缓冲的请求，实测峰值另列。 | [签名 browser-plugin](packages/harness/storage/tests/acceptance/sidebar-browser-plugin.ts) · [签名 progress](packages/harness/storage/tests/acceptance/sidebar-progress.ts) · [SQLite control-plane](packages/harness/storage/tests/integration/native-control-plane-sqlite.test.ts) · [扩展 thread-delegation-watch](apps/app/lib/browseros/harness-thread-delegation-watch.test.ts) · [传输拒绝](packages/harness/app-server/tests/server.test.ts)<br>`--workspace-subscription-budget` `--browser-plugin`<br>例 `历史观察与既有订阅共享容量，先发回执，合并背压提示，撤权后归还名额` | 通过 |
| <a id="f23"></a>**F23** 隔离与缩权 | 切换 Profile、主体、Host、Thread，撤回读或写授权。原票据、授予、游标、待核对请求不跨主体交付。模型内部请求、私有输出、凭据和端点不得进入公开记录、扩展存储或导出。 | 同 Profile 多次重启，另一普通 Profile 无原任务。隐身、访客无 Host。沙箱仍为 trusted-local，required 在不支持时于 I/O 前拒绝。44 项 LPAC 仅说明受测命令与资源范围。 | [Chromium](packages/harness/storage/tests/acceptance/verify-chromium-native-ipc.ts) · [SQLite profile-binding](packages/harness/storage/tests/integration/native-profile-binding-sqlite.test.ts) · [SQLite control-plane](packages/harness/storage/tests/integration/native-control-plane-sqlite.test.ts) · [沙箱](packages/harness/sandbox/tests/service.test.ts)<br>`--startup-profile`<br>例 `static 启动主体限制握手和 SQLite 授权` | 通过 |
| <a id="f24"></a>**F24** 兼容与回退 | 新 Client 探测旧 Host，旧 Client 使用新 Host，侧栏切换来源。使用独立验证的阶段 D 快照和真实旧库。未发布、缺能力与授权拒绝分离。旧版对话、草稿、历史、设置及定时任务独立。 | 两种组合各有两个签名面板，各页能读一次技能。新 Client 仅探测，旧 Client 不调用新方法，账本不增。协议错版和未授权另验。 | [双向旧端](packages/harness/storage/tests/acceptance/verify-client-compatibility.ts) · [签名 service-catalog](packages/harness/storage/tests/acceptance/sidebar-service-catalog.ts) · [扩展 connection](apps/app/lib/browseros/harness-connection.test.ts) · [WXT 入口](apps/app/tests/acceptance/verify-harness-sidebar.ts)<br>`--service-catalog`<br>例 `授权拒绝和损坏的票均不重试，也不阻塞其他面板` | 通过 |
| <a id="f25"></a>**F25** WXT 真实入口 | 本次解压生产包，当前、取票失败、旧 Chromium 三入口。实际加载侧栏和设置，核对无 API 与有 API 但授权失败，正常窗口下仍依真实权限降级。未把签名探针写入生产包。 | 280×440、336×600、820×720，各验浅深两种主题。输入法事件、焦点回收、Esc、长标题、长草稿滚动和四份 Geist 字体。交互与包检查分列。 | [WXT 入口](apps/app/tests/acceptance/verify-harness-sidebar.ts) · [布局及焦点](apps/app/tests/acceptance/verify-harness-display.ts)<br>例 `verifyHarnessDisplay / verifyDialogCycle / verifyHarnessFonts` | 通过 |
| <a id="f26"></a>**F26** 工程与释放 | 独立运行、进程外检查和工作树复核。全量测试与定向回归分开统计。核对退出码、stderr、私有 stdout、EOF、进程消失、端口重绑、SQLite 重新取得写入权及受控监听关闭。 | 按下方工程表核对每次有效执行版本、测试发现和资源交接。预期拒绝及硬退出单列，不计为正常 EOF。 | [编译双装配](packages/harness/storage/tests/acceptance/verify-host.ts) · [依赖图](packages/harness/storage/tests/acceptance/verify-host-graph.ts) · [正式入口](packages/harness/storage/tests/acceptance/verify-native-host-product.ts) · [Chromium](packages/harness/storage/tests/acceptance/verify-chromium-native-ipc.ts) · [启动清单](apps/server/src/harness/native-product-manifest.ts)<br>例 `verifyNativeProductGraph / verifyC6Graph` | 通过 |

<a id="engineering"></a>

## F4 · 工程复验

### 版本与证据边界

- 本轮编号 `pr16-stage-f-df43bcf1790f42ac876adf2ccd443410`。以下时间统一为 UTC。隔离目录按命令保存参数、开始、结束、退出码、输出与现场摘要。开工文件快照、每次替换前的内容、构建前目录、构建输入和逐文件产物指纹分开保存。仓库只放脱敏结论和可复现入口。
- Windows 10 专业工作站版 10.0.19045 x64，PowerShell 5.1，Bun 1.4.2，Node 24.14.0，TypeScript 7.0.2，Biome 2.5.11，WXT 0.21.4。签名扩展 ID 为 `bflpfmnmnokmjhmgnolecpppdbdophmk`。两套 Chromium 版本同为 151.0.8162.137，`chrome.exe` SHA‑256 均为 `908c948bc847bc04aa6d32c39d2fcd6a9b144cf7058d72ad5b55c10f1513242b`。当前渠道 `chrome.dll` 为 `5c14246d3a3d516cb855a33aec962ef350fe322b571b880fb9b278015dbe1e1e`，无 API 旧渠道为 `5906c88ff84cae71df423296e3b4ed19de13c63623070b1e33da3927067be98f`。能力以实际入口探测判定。
- **版本锁定。** 2026‑12‑22 14:50:24～14:50:41 重新采集最终源码和验收脚本。项目快照 3,969 项，按 Git 跟踪和未忽略的未跟踪文件枚举，排除 .env 类文件、已删除文件和目录。其中去除 Markdown 与上游登记后的 3,864 个路径按 `[项目相对路径, 工作树字节 SHA‑256]` 排序，对 JSON 数组的 UTF‑8 字节复算 SHA‑256，得到 `582bef67c57778bdcf291fd113bdcf2999d044e038fe69db72360af70131f862`。原有产品输入未变，汇总只采用重锁后同版联合验收。说明文字和验证映射单独复核。
- [方法表](packages/harness/protocol/src/app/methods.ts)、[应用契约](packages/harness/protocol/src/app/schema.ts)、[装配](apps/server/src/harness/native-product-bootstrap.ts)及 Windows 启动核对 102 个请求、11 个通知，应用协议、私有 IPC、事件、投影、插件和展示版本均为 1。SQLite 保留迁移 29。协议、数据库、签名权限和容量无变更。

| 层次 | 本轮验证了什么 | 不能由此推断什么 |
| --- | --- | --- |
| 单元与组件 | 内存夹具、模拟 DOM、StrictMode、故障注入和过期回调，精确断言操作及清理 | 不能替代真实页面、系统选择器和原生 I/O |
| 文件 SQLite、静态与 Cordis | 事务、确认、强制中断后恢复、授权、工具派发、同一专家目录和写入权交接 | 内部获准的测试 Orchestrator 不等于签名普通聊天也能使用工具 |
| Windows exe | 分开检查正式 Native Host 和验收用静态、Cordis C6 入口，核实编译图、业务证据及退出 | 正式产品走静态 Host。未更换安装或发行渠道 |
| 既有签名扩展 | 真实 Chromium 的已签名文档进行取票、手势、双页操作、真实原生授权、AX 和下载。生产组件经[进度](apps/app/tests/acceptance/workspace-progress.probe.tsx)、[原生历史](apps/app/tests/acceptance/thread-history.probe.tsx)、[服务](apps/app/tests/acceptance/service-catalog.probe.tsx)、[任务中心](apps/app/tests/acceptance/task-center.probe.tsx)入口装入。专用注入 Host 另列 | 未把这一版 WXT 重新签名。组件探针不证明此次页面打包或导航成功 |
| WXT 解压生产包 | 原始入口、导航、主题、键盘和缺能力时的真实回退。只在隔离用户目录加载 | 无签名身份，不能证明获权执行 |
| 受控服务与旧端 | 专用本地 HTTPS A2A/MCP、受控模型、真实 ACP stdio、D 版源码与二进制交叉 | 未使用用户密钥，无任意云供应商、旧安装升级或第三方插件兼容结论 |

关键验收入口按工作树原始字节核对，脚本路径包含在开工与终检的增量清单中。

| 入口 | SHA‑256 |
| --- | --- |
| [Windows 验收](packages/harness/storage/tests/acceptance/verify-native-host-product.ts) | `bee1f4b17f973a70700152687241ba03799361ac9edc331e88f1e271915927ee` |
| [Chromium 交接](packages/harness/storage/tests/acceptance/verify-chromium-native-ipc.ts) | `bab3152e70f32ac646fdfe7c52ef919c8c6668dff430bc32b509e375baa7c79a` |
| [签名提纲](packages/harness/storage/tests/acceptance/sidebar-browser-plugin.ts) | `e2f971555eb476b969d24be760338ed0ba1407faa0b0161f3e00462012c01f12` |
| [诊断下载](packages/harness/storage/tests/acceptance/sidebar-diagnostics.ts) | `3e661fc68ea63d3df38627d3edf25f4d525b113106b76c0f20064c3fa632b24b` |
| [旧端交叉](packages/harness/storage/tests/acceptance/verify-client-compatibility.ts) | `36011655e4778631ca3289e6928c2a12ddf19de238b5ec2fd73bda979ccdce2e` |
| [WXT 入口](apps/app/tests/acceptance/verify-harness-sidebar.ts) | `c23ce7ff9f364c5a53835c7e3caf052812f9a9b95ce59c62bfe88f3ebc9df972` |

<a id="gate-numbers"></a>

### 最终运行

| 指标 | 最终实测 |
| --- | --- |
| 工程联合验证 | 21 组类型检查、SQLite 定向 23 文件/246 项/5,212 expect、Client UI 41 文件/281 项/2,796 expect、服务端 8 文件/49 项/510 expect |
| 全量回归 | Harness 29 包/250 文件/5,408 项/34,673 expect；扩展 133 文件/1,270 项/8,754 expect；Browser MCP 9 文件/41 项/231 expect |
| Windows 与构建 | Cordis POC 通过；Windows 双装配 44 LPAC + 4 IPC、两套 C6 和 CordisReady 共 51 项；WXT 92 文件/10,314,795 字节；Native Host 入口核验通过 |
| 代码质量 | Biome 732 文件，0 错误、0 警告，1 条既有信息；git diff --check 与暂存差异检查通过 |
| 版本锁定 | 最终源码摘要 SHA-256 `582bef67c57778bdcf291fd113bdcf2999d044e038fe69db72360af70131f862` |

<a id="signed-evidence"></a>

### 签名、资源与兼容复验

| 项目 | 最终实测 |
| --- | --- |
| 签名场景 | 58 个默认场景（使用独立成功重跑 `joint-retry-default2`），回归 22 组、交叉 18 组、工作区及兼容场景均通过。失败的默认初跑与三次普通工作区超时均未计入通过 |
| 启动与资源 | 181 个签名启动记录、419 个唯一 Host epoch、238 次直接释放、399 次预期拒绝、108 个业务键；每个有效 Host 均核对 EOF、stderr drained、stdout clean、SQLite owner handed off |
| 容量上限 | maxConnected 1、maxPending 4、maxSubscriptions 2、largestRequest 3045、largestReply 5655、maxBuffered 3045，均低于约束 |
| 下载 | 诊断 JSON 1,329 字节，Rollout JSONL 7,973 字节。真实 Chromium 下载事件、落盘字节、SHA-256、UTF-8、JSON/JSONL 结构和固定 throughSeq 均一致 |
| 工作区选择 | `--workspace-sidebar-picker` 与普通 `--workspace` 均通过。普通入口真实选择同一临时目录两次，目录仅含 `stage12.txt`，替换授权、断线清除、迟到结果丢弃和撤权均通过 |
| WXT 与兼容 | 当前签名 Chromium、原生不可用、旧 Chromium 三种入口连续三轮通过；双向旧端交叉通过。未重签 CRX，WXT 验证使用解压生产包 |
<a id="issues"></a>

### 发现、修复与复验

| 环节 | 原因和可重现表现 | 处置和复验依据 |
| --- | --- | --- |
| 历史弹窗 · 产品 | `display1-entry-fail` 在取票失败入口送出组字 Esc 后历史被关闭。`display2-entry-fail` 反向 Tab 离开弹窗 | 历史监听跳过已处理事件、组字状态和 229 键码。抽取 `cycleDialogFocus` 共用当前对话框的首尾切换。保持嵌套窗口、自身键盘处理、Esc 返回和原按钮焦点 |
| 浅深主题 · 产品 | `display3-entry-fail` 切换系统主题后输入文字颜色未变。`display4-entry-fail` 历史背景和标题仍保留原配色 | 仅调整[侧栏样式](apps/app/entrypoints/sidepanel/sidepanel.css)。按实际计算样式、输入文字对比度、焦点和长草稿滚动核验，保留旧版来源。见最终 WXT 三轮 |
| 长标题 · 验收夹具 | `display6-entry-main` 的受控页面缺少字符集声明，中文标题未按预期解码。切换主题时可能在样式过渡中取值 | 明确测试页 UTF‑8，等主题及有限动画结束。保留原题头内容、溢出及配色断言，三种入口整套复验 |
| 专家发现 · 验收夹具 | `type-seed`、`bridge1-type-storage` 暴露模型准备参数、工具契约和可空值错误。`discover1～4` 的测试 Orchestrator 进入 failed，表明夹具未完成实际派发 | 使用同一 Boot 目录和正式绑定，按原配置和已批准的测试主体组装内部模型。按 Turn 区分预算，断言完成、原工具清单、派发、原版本和释放。签名通用 `turn/start` 继续拒绝。两种装配的定向和全量分别核对 |
| 核心操作 · 证据缺口 | 原来可见终态计数，但组件异常期间的原操作和决定缺少逐次核对 | 复用签名连接的动作和真实 SQLite 只读联查。一次批准、一拒绝、两次显式停止均先以 `--browser-plugin` 独立复验，再进入默认和专项。旧的汇总及反例断言仍执行 |
| 下载 · 证据缺口 | 原客户端在保存前核对摘要，原测试回读文件并核对结构、字节及 SQLite 顺序，缺落盘 SHA‑256 与原回包的独立比对 | [保存链](packages/harness/storage/tests/acceptance/sidebar-diagnostics.ts)逐片核对原会话、产物、偏移和长度。原响应原样交还客户端，末片摘要与落盘结果比对，另核导出请求的原线程和固定水位 |
| 真实目录 · 环境 | `p0`、`p1` 未能在限定时间操作归属明确的选择器。`p3` 的临时目录副本未按期产生启动证据 | 改用同一输出目录下独立的运行文件副本与桌面工具可识别的程序别名。`p2`、`p4` 完成前置选目录验证。未变更产品时限，未绕过原生选择，最终复验另列 |
| 版本锁定 | 13:59 开始的预验期间，在两处独立的签名脚本补原审批和下载摘要。预验默认套件退出 0，指纹保护在下一组开始前检测到下载脚本变化并停止，调度进程退出 1 | 单独验证两项，再锁定完整工作树并从头执行联合验收。此前默认 58 场、直接管道、起始检查及定向试跑均不计入最终签名总数 |
| 临时统计工具 | 首次 Biome 调度参数传成单个字符串，未启动的 15 条记录不计。初次浏览器树比较误把完整构建目录等同于运行副本 | 改用参数数组并核对每批实际扫描范围。运行副本按独立清单验 3,385 个原始文件及一个同字节的 `GensideAI.exe` 别名。记录未复制的 54 个构建辅助程序、其他可执行文件、中间产物和日志。两套原目录未作替换 |

<a id="source-verification"></a>

### 上游与复用

依照[来源登记](vendor/deepseek-harness/UPSTREAM.json)按工作树原始字节复算，未用行尾归一化替代。185 条记录保持原序，PR‑16 的 63 条对应 DeepSeek Harness 231 个文件、Codex 128 个文件及 738 个去重目标，来源提交见下表。登记的文件和目标均存在，来源哈希不匹配 0。另从两个固定提交使用 `git cat-file --batch` 读出同路径对象，359 项均逐字节一致，只有换行差异的文件也为 0。与原路径逐字节相同的 26 个文件包括 24 个 Client 源码、样式、声明或许可文件，以及既有 Cordis context 和 fiber 两个文件。

- **K 原样沿用。** SlotCore、Notifier、Button、Input、Pill、StateDot、DisclosureRow、MessageText、Modal、RiskConfirmation 和相应样式继续走随包模块。未引入第三方脚本、上游工作树路径或新复制件。
- **E/A 继续适配。** 既有 Session、SessionManager、WorkspaceManager、Connection、scoped-slots、ToolCallTree、插件清单、Jobs 与 Workflow 由签名客户端及授权投影承接。历史与 Modal 复用本地焦点约束。更新 `client-ui-thread-directory`、`client-ui-risk-confirmation`、`native-client-plugin-presentation`、`native-browser-page-outline`、`client-ui-native-diagnostics` 五条的实际目标、差异和测试映射，未重写来源指纹。
- **R 控制面边界。** 本轮未新增替换。上游全权 Session 与插件机制不能直接持有本项目的 Profile 票据、授权或事实日志，继续由现行 Host 执行。对照 Codex 的 thread_events、thread_routing、history_pagination、pending_interactive_replay、agents_overview_details、AppServerSession History、core-plugins 和插件请求处理。Rust 用于核对归属、时序与生效配置，未运行 Rust 套件。
- **N 本地验收。** 上游没有本项目的专用签名与授权契约。同目录派发、签名扩展故障和跨版本验证使用本项目设施。
- **上游复验。** 从上述 63 条登记提取 `packages/client/**/tests/*.spec.ts(x)` 去重。DeepSeek 原树和将对应导入映射至已迁入文件的第二轮，各 65 文件、1,329 项，退出 0，分别用时 43.077 秒、36.555 秒。第二轮在上游 React 18.3.1 测试环境记录到 22 个本地迁入模块。21 个为完整文件，另一个[图标模块](vendor/deepseek-harness/packages/client/ui-primitives/src/icons/index.tsx)是 E 类提取。首次统计把它视为完整文件，逐段复核后确认导入及 IconChevronDownOutline14、IconCloseOutline16、IconWarningOutline16 三个定义均与原文相同。许可、类型声明和图标 props 单独按字节查验。映射验证和原树测试不叠加到产品测试数。详情见[复用说明](vendor/deepseek-harness/README.md)。

<a id="reproduce"></a>

### 另一台验收机如何复验

在相同工作树安装锁文件对应依赖，使用受控桌面、测试扩展和相应的 Chromium 产物。以下从 BrowserOS Agent 根执行。每条都检查退出码，场景独占测试目录。保留输出、UTC 起止和最终状态。真实目录选择时仅选当前用例打印的临时 `workspace`，确认目录内仅有测试用 `stage12.txt`。不要指定正式 Profile 或生产凭据。

<details>
<summary>工程、签名、选择器和 WXT 入口命令</summary>

```powershell
$ErrorActionPreference = 'Stop'
function Invoke-Pr16ClientCheck {
    param([Parameter(Mandatory)][string[]]$BunArgs)
    $start = [DateTimeOffset]::UtcNow
    & bun @BunArgs
    $code = $LASTEXITCODE
    Write-Output "$start -> $([DateTimeOffset]::UtcNow) exit=$code"
    if ($code -ne 0) { throw "bun exited $code" }
}
$integration = 'packages/harness/storage/tests/integration'
$cases = @(
    'expert-catalog','expert-presentation','native-product-experts',
    'native-expert-registration','native-expert-task','native-expert-cancel',
    'native-orchestrator-directory','native-browser-gateway','native-browser-plugin',
    'native-plugin-lifecycle','native-thread-list-watch','native-thread-history-watch',
    'native-thread-turn-read','native-thread-expert','native-workspace-browser-coexistence',
    'native-chat-turn','model-catalog','skill-catalog','native-mcp','acp-driver',
    'native-jobs','native-workflow','native-diagnostics'
) | ForEach-Object { "$integration/$_-sqlite.test.ts" }
Invoke-Pr16ClientCheck -BunArgs @('--version')
Invoke-Pr16ClientCheck -BunArgs (@('run','./scripts/run-bun-test.ts') + $cases)
foreach ($dir in @('packages/harness/client-ui/tests','apps/server/tests/harness')) {
    Invoke-Pr16ClientCheck -BunArgs @('run','./scripts/run-bun-test.ts',$dir)
}
$modules = 'protocol core-api core browser bundle cordis preset experts jobs workflow context compaction observability storage boot app-server client client-ui'.Split(' ')
$targets = @($modules | ForEach-Object { "packages/harness/$_" }) + @('packages/browser-mcp','apps/app','apps/server')
foreach ($package in $targets) {
    Invoke-Pr16ClientCheck -BunArgs @('run','--cwd',$package,'typecheck')
}
Invoke-Pr16ClientCheck -BunArgs @('run','test:harness')
Invoke-Pr16ClientCheck -BunArgs @('run','--cwd','apps/app','test')
Invoke-Pr16ClientCheck -BunArgs @('run','--cwd','packages/browser-mcp','test')
Invoke-Pr16ClientCheck -BunArgs @('run','test:harness:cordis:windows')
Invoke-Pr16ClientCheck -BunArgs @('run','test:harness:composition:windows')
Invoke-Pr16ClientCheck -BunArgs @('run','--cwd','apps/app','build')
Invoke-Pr16ClientCheck -BunArgs @('run','build:harness:native:windows')

$browser = 'D:\codehub\gensideai\chromium\src\out\Default_browseros_x64\pr16-03-browser\chrome.exe'
$legacy = 'D:\codehub\gensideai\chromium\src\out\Default_browseros_x64\chrome.exe'
$extensionId = 'bflpfmnmnokmjhmgnolecpppdbdophmk'
$verify = @('run','verify:harness:native:windows',$browser,$extensionId)
Invoke-Pr16ClientCheck -BunArgs $verify
$groups = @(
    'jobs workflow diagnostics artifact-download thread-chat thread-history thread-approval browser-sidebar-progress thread-expert thread-workspace workspace-sidebar-progress workspace-sidebar-cancel chat-presets skills mcp service-catalog agent-execution plugins plugin-lifecycle client-plugins expert-presentation browser-plugin',
    'startup-profile expert-directory expert-turn browser-sidebar-submit browser-sidebar-cancel thread-list thread-list-watch thread-history-watch thread-turn thread-interrupt workspace-sidebar-submit workspace-subscription-budget workspace-admission-parallel workspace-admission-dismiss workspace-admission-retry workspace-cancel-reopen workspace-cancel-cross-tab workspace-cancel-parallel-turns',
    'workspace-seeded workspace-turn-events workspace-restored-turn-events workspace-admission-turn-events workspace-check-admission-turn-events workspace-cancel-turn-events workspace-resume-turn-events workspace-cancel workspace-cancel-active-tabs workspace-cancel-peer-refresh workspace-cancel-select workspace-cancel-hide workspace-cancel-unhide python-domain'
)
foreach ($group in $groups) {
    foreach ($selector in $group.Split(' ')) {
        Invoke-Pr16ClientCheck -BunArgs ($verify + @("--$selector"))
    }
}
Invoke-Pr16ClientCheck -BunArgs ($verify + @('--workspace-sidebar-picker'))
Invoke-Pr16ClientCheck -BunArgs ($verify + @('--workspace'))
$entry = 'apps/app/tests/acceptance/verify-harness-sidebar.ts'
foreach ($round in 1..3) {
    Invoke-Pr16ClientCheck -BunArgs @($entry,$browser)
    Invoke-Pr16ClientCheck -BunArgs @($entry,$browser,'--native-unavailable')
    Invoke-Pr16ClientCheck -BunArgs @($entry,$legacy)
}
```

旧端需要独立校验过的阶段 D 项目根 `$priorD`，包含旧 Core、storage、旧 UI/Client、依赖和 `dist/harness-native`。不得用干净 HEAD 或手改 `user_version` 代替。将旧端输入与阶段 E 开工时保存的 D 版来源指纹核对后执行以下命令。

```powershell
$compat = 'packages/harness/storage/tests/acceptance/verify-client-compatibility.ts'
$dHost = '58e11eb9380851b0f69ae09d34d3f08c55a06f7c96d5af05f56d13618993f9ed'
Invoke-Pr16ClientCheck -BunArgs @($compat,$browser,$extensionId,$priorD,$dHost)
```

</details>

**复算口径。** 用 `git diff --relative --name-only --diff-filter=ACMRT HEAD -- .` 和 `git ls-files --others --exclude-standard -- .` 合并候选。补入本轮实际文件、PR‑16 登记的 targetFiles、实施记录与 A～E 报告引用的现有代码路径。筛选 JS、TS、JSX、TSX 及模块扩展名、CSS、JSON、JSONC，排除原样 vendor 目录，去重并排序。每 50 项调用 `bun x biome check`，最后核对 Git 跟踪差异、暂存差异及未跟踪文本。产物按项目根相对路径、正斜线、升序、原始长度和字节 SHA‑256 记录。Bun meta 按入口和 `bytesInOutput > 0` 分别统计输入和实际进入产物的模块。

**上游测试复现。** 在固定提交的 DeepSeek Harness 根运行 `node ./node_modules/vitest/vitest.mjs run --maxWorkers=3 --config ./vitest.config.ts` 并追加上述 65 条 spec 路径。第二轮复用相同 projects 与原树 React，把 UI Slots 入口、sessions/notifier、message-chrome 和迁入的八个 primitives 的相应导入解析到本项目 `vendor/deepseek-harness/packages/client` 下同路径。以 Vite transform 实际加载路径去重。在两轮都检查每个 spec 成功后再对照迁入清单。此映射只用于上游测试，WXT 生产入口使用本仓库模块。

<a id="changes"></a>

## 工作树与文件清单

开工 BrowserOS 225 修改、362 项未跟踪，展开 777 项。Chromium 310 修改、46 项未跟踪，展开 567 项。DeepSeek Harness 和 Codex 干净。四个暂存区为空。

### 本轮改动

按开工内容比较，共 5 个新文件、21 个已有文件。部分原文件开工时尚未被 Git 跟踪，新增与修改按开工时是否存在判断。

| 分组 | 文件 | 实际变化 |
| --- | --- | --- |
| 新增 · 产品 | [dialog-focus.ts](packages/harness/client-ui/src/views/dialog-focus.ts) | 共用首尾 Tab 循环，保留 IME、嵌套弹窗和动态控件归属 |
| 修改 · 产品 | [HarnessThreadHistory.tsx](apps/app/screens/sidepanel/index/HarnessThreadHistory.tsx)、[sidepanel.css](apps/app/entrypoints/sidepanel/sidepanel.css)、[thread-history.ts](packages/harness/client-ui/src/thread-history.ts)、[useExpertDialogFocus.ts](packages/harness/client-ui/src/views/useExpertDialogFocus.ts) | 历史键盘和主题、导出与共享焦点逻辑 |
| 新增 · 验证 | [同目录双装配](packages/harness/storage/tests/integration/native-orchestrator-directory-sqlite.test.ts)、[双向旧端](packages/harness/storage/tests/acceptance/verify-client-compatibility.ts)、[WXT 显示与键盘](apps/app/tests/acceptance/verify-harness-display.ts) | 本轮缺失的三组可复验断言 |
| 修改 · 夹具 | [native-loop.ts](packages/harness/storage/tests/fixtures/native-loop.ts)、[native-expert-host.ts](packages/harness/storage/tests/fixtures/native-expert-host.ts)、[expert-catalog.ts](packages/harness/storage/tests/fixtures/expert-catalog.ts) | 注入同一受信目录和内部测试执行，复用原配置、模型及派发证据 |
| 修改 · 入口和场景 | [verify-harness-sidebar.ts](apps/app/tests/acceptance/verify-harness-sidebar.ts)、[workspace-progress.probe.tsx](apps/app/tests/acceptance/workspace-progress.probe.tsx)、[sidebar-browser-plugin.ts](packages/harness/storage/tests/acceptance/sidebar-browser-plugin.ts)、[sidebar-client-plugins.ts](packages/harness/storage/tests/acceptance/sidebar-client-plugins.ts)、[sidebar-diagnostics.ts](packages/harness/storage/tests/acceptance/sidebar-diagnostics.ts) | 生产导航、故障后 Shell 控制、运行中接入后的双结果和历史、原分块与磁盘摘要的独立比对 |
| 修改 · Windows 验收 | [verify-native-host-product.ts](packages/harness/storage/tests/acceptance/verify-native-host-product.ts)、[verify-chromium-native-ipc.ts](packages/harness/storage/tests/acceptance/verify-chromium-native-ipc.ts) | 场景分支、种子、启动代、进程和释放逐项核对。未向正式 Host 增加测试方法 |
| 新增 · 文档 | 本总报告 | 逐片覆盖、复验和结束点 |
| 修改 · 文档和记录 | [实施方案](GensideAI_Native_Harness_Implementation_V1.md#pr-16-stage-f)、[扩展](apps/app/README.md)、[服务端](apps/server/README.md)、[Client UI](packages/harness/client-ui/README.md)、[Storage](packages/harness/storage/README.md)、[vendor](vendor/deepseek-harness/README.md)、[登记](vendor/deepseek-harness/UPSTREAM.json) | 用户入口、使用限制、变更记录、来源和验证映射 |
