# GensideAI Native Harness · PR-16 阶段 E 验收

2026-12-22 · Windows x64 · 当前 BrowserOS 工作树 · 第五十三至五十五片

**交付范围**　用户能查看、启停已安装的可信能力，独立管理本地专家视图，在一次明确授权后提取原页面的提纲候选。设置、运行实例、原执行与历史结果分别核验。完成范围截至阶段 E，不包含阶段 F、PR-17 调度或 PR-18 发行切换。

[操作与配置](#use) · [权限与数据](#contract) · [上游和复用](#reuse) · [E01～E18](#matrix) · [复验结果](#tests) · [复验命令](#commands) · [限制与工作树](#limits) · [文件清单](#files)

<a id="use"></a>

## 从产品入口使用

| 分片 | 步骤 | 如何确认结果 |
| --- | --- | --- |
| [53 · Host 启停](GensideAI_Native_Harness_Implementation_V1.md#pr-16-host-plugins) | 在侧栏点「更多插件 → 工具与技能 → 原生服务 → 可信插件」。按名称或标识筛选，核对网页提纲的版本、依赖、设置与发布修订。点「启用插件」或「停用插件」，勾选影响说明并确认 | 「已就绪」才表示 Host 实例可用。停用立即阻断新工作，原调用退出前可能显示正在排空。依赖缺失、激活失败、无设置权和未加载分别处理。另一页收到变化后重新核对 |
| [54 · Client 展示](GensideAI_Native_Harness_Implementation_V1.md#pr-16-client-plugins) | 在同一入口独立启用「报告文本」「问答文本」或「专家技能标签」。在「专家展示绑定」核对专家原版本和兼容视图，点「绑定展示」或「解除绑定」，勾选影响说明后确认 | 任务进度、原生历史分别挂载匹配视图。停用只撤下视图并保留绑定，解除绑定会回到通用展示。移除后重注册或专家换版需要重新确认。专家启停和执行权限保持独立 |
| [55 · 页面提纲](GensideAI_Native_Harness_Implementation_V1.md#pr-16-browser-page-outline) | 在侧栏「网页摘要」中明确选页，点「查看提取插件」。有权且可用时点「提取页面提纲」，通过用户手势授权原主文档，再在 Shell 对原委派批准一次、拒绝或显式停止 | 任务完成后在进度或原生会话查看、隐藏和重新核对提纲。原摘要入口保留。查看只读持久证据，不再访问页面。关闭来源页、停用插件或重启后，仍有权的原身份可以重读已完成的提纲 |

### 断线与并发

- 设置变更发出后未收到回执时，使用「核对插件回执」。原请求只读核对，空回执仍属未知。明确移除本地记录前再查一次，不撤销 Host 已经提交的决定。
- 若设置页提示连接已满，先关闭一个不再使用的原生观察视图，再手动重试。两个面板同修订竞争时只有原有效命令能成功，过期确认需重新加载。插件目录缺少持续观察权时可以手动核对，受管专属展示在不能证明授权时撤下。
- 提纲接纳、审批或停止丢失回执时，仅核对原操作。审批决定、父级派发、子工具实际读取、父级记录子结果、根执行终态及原提纲可读性各有独立证据。关闭、收起、断线或重挂释放视图，不会隐式重做或取消任务。

### 本地受信配置

由受信启动方设置 `HARNESS_NATIVE_PLUGINS_CONFIG`，指向本地 Profile 清单的绝对路径。下面是覆盖三条路径的最小示例，两类实例初始均关闭。替换 `profileId` 和 `subjectId` 为受信启动身份。仅查看目录时可省略变更及执行权限。

```json
{
  "profileId": "example-profile",
  "subjectId": "example-subject",
  "revision": "example-1",
  "observe": true,
  "outline": {
    "manage": true,
    "discover": true,
    "execute": true,
    "readResult": true
  },
  "client": {
    "manage": true,
    "bind": true
  }
}
```

[配置解析器](apps/server/src/harness/native-product-plugin-config.ts)只接受严格的固定字段。`revision` 为 1 至 64 个字母、数字、点、下划线或短横线。`outline`、`client` 至少声明一个。所有可选布尔位省略时均为关。`enabled` 控制本配置首次安装的期望值，`manage` 允许修改对应一侧的开关，`bind` 仅允许编辑展示。`observe` 单独启用持续目录观察。`discover`、`execute`、`readResult` 分别限制工具发现、派发及结果读取。

示例不提供模型、网页或 A2A 授权。网页提纲仍需已有 Browser 服务、模型与原文档授权。专家展示需要独立获准的 `reports` 或 `support` 原注册及对应数据读取权。无需打开模型、技能或 MCP 才能检查可信插件目录。配置中不能指定安装位置、代码、URL、命令、任意权限或凭据。文件变化使当前 Host 代的旧授权失效，恢复须由受信启动方重新载入。

启动未指定清单或有效清单只声明 Host 侧时，既有 Client 展示保持原行为。已明确指定清单但文件缺失、损坏或绑定身份不符时，Host 仍提示必须核对展示授权，同时拒绝插件快照、设置、修改及回执读取。新 Client 只保留独立获权的通用视图。此时修复配置需重启，反复点击「核对插件目录」不会绕过授权。

<a id="contract"></a>

## 协议、授权与持久化

原有 96 个请求增加 6 个，分片结束时依次为 99、101、102 个。通知保持 11 个。应用协议、私有 IPC、事件及投影均为 1，插件 API 与 UI 展示 API 均为 1。SQLite 仅增加迁移 29。未变更 Chromium 授予方式、原生 primitive、Agent Card 权限或 Browser 子预算。

| 请求或通道 | 许可与目标 | 交付与失败边界 |
| --- | --- | --- |
| `plugins/snapshot` | 原严格空参数，按 Profile、主体、有效插件和工具可见权分别过滤 | 仅列出存在真实注册的获准插件。若工具不可见，保留获准条目并隐藏工具。64 个插件、每项 32 个工具、共 128 个工具的上限与旧响应结构不变 |
| 新增 `plugins/settings/read` | 只读探测 API 和当前期望配置。传 `{browserTools:true}` 才可能取得提纲用途 | 设置按本地声明和授权一次完整返回，协议上限 8 项，当前随包最多 4 项。提纲选择要求真实就绪、`discover` 和 `execute`，缺一不发可执行选择 |
| 新增 `plugins/enabled/set` | 只允许管理被声明一侧的真实插件，绑定原版本、侧别、期望修订、配置摘要、实例代与请求 ID | Web Lock 协调同主体面板，Host 在写入及提交前复核。重复原请求只取既有结果，同键异参冲突。停用先阻断新工作再排空 |
| 新增 `plugins/mutation/read` | 同主体、相应设置或绑定权，提供完整原命令 | 按原请求返回已提交回执或空值，绝不重发。修订必须等于原预期加一。回执不能证明当前实例仍就绪 |
| 新增 `ui/contributions/read` | 启用受管 Client 策略，当前原专家注册和版本与本地兼容模块相交 | 至多 6 项描述、2 个匹配专家，每专家至多 2 个绑定。Host 只提供声明和期望值，实际挂载由当前文档核对 |
| 新增 `ui/presentation/set` | 独立 `bind` 权，另核对原专家版本、注册摘要、专家目录修订、Slot、key、Schema 及本地插件身份 | 绑定需要启用相符模块，解除只撤下指定绑定。与启停共用原请求和修订账本。换版、换注册或过期确认不得作用到后继 |
| `service/catalog/watch` 与 `service/catalog/changed` | 原连接、独立目录观察授权 | 变动只发失效提示。核对设置、快照和展示修订，冲突时有界重读。失去授权或连接后撤下受管内容 |
| `browser/turn/start` 与 `browser/turn/admission` | 增加可选 `extraction`，固定 `page_outline`、随包 ID、插件版本、Schema、原实例代、配置摘要及原文档授予 | 不带字段仍走摘要。未知接纳只核对原请求。原审批、停止和回执接口不变，不接受 URL、路径、脚本或任意工具参数 |
| `browser/turn/delegation/read` 与 `browser/turn/delegation/watch` | 提纲委派才投影用途。使用 `observeResult: true` 必须能精确退订 | 沿用原父子观察和名额。只读终态的交付失效不等于新的执行终态。收起、切换和卸载释放观察 |
| 新增 `browser/turn/outline/read` | 只读原 `threadId`、`turnId`、`acceptedSeq`，核对原主体、当前 `readResult`、接纳及实际调用 | 返回 `outline: null` 或带版本、父子水位、结算序号、截断标志和不可信候选的原结果。已完成结果可在重新授权的 Host 代回读。不能据此发起任务、访问子线程或查询原始 AX |

### 五类状态不能互相替代

1. **本地清单与配置**　[Host 清单](packages/harness/bundle/src/optional-plugins.ts)和 [WXT 工厂表](apps/app/entrypoints/sidepanel/plugin-manifest.ts)固定入口。受信文件经严格解析和默认值补齐后计算 SHA‑256，`configRevision` 覆盖身份、策略和清单修订。Host 只恢复当前配置的获授权设置。
2. **持久意图**　[迁移 29](packages/harness/storage/src/migrations/0029-plugin-settings.sql)增加 `harness_plugin_settings` 和 `harness_plugin_setting_latest`。按 Profile、主体、配置摘要和顺序修订追加，原请求在同一主体跨配置唯一。设置键、规范命令、摘要、原 ID、修订在同一写事务保存。无新线程事件，原业务数据保留。只按当前读权查询原请求。
3. **本代实况**　设置 `revision` 与工具发布 `catalogRevision`、专家目录 `catalogRevision` 各有作用域。两种目录修订均不能跨 Host 代比较。开关目标的实例代与原派发的工具实例引用分别核对。排空期间等待真实工具退出与 Hook 完成。旧注册 ID、已撤销引用与旧清理回调均不能接管后继。
4. **文档内视图**　受管部署沿用 `serverInfo.version` 的 `1+ui.1` 提示，从未配置或清单有效且只声明 Host 时仍为 `1`。明确配置但清单无效时沿用受管提示并拒绝目录操作。只有当前签名连接查得的有效展示目录才能授权受管展示。旧 Host 未知方法只探测一次。无权、过期、数据错误及明确解绑均不可当成旧版兼容入口。权限丢失时清除原数据，组件缺失或异常时保留仍获权的通用安全文本。
5. **原执行证据**　私有配置冻结原资源摘要、委派和工具注册引用。子级只继承本次 Tab，原摘要只见 `snapshot`，提纲只见 `page_outline`。子级仍为两步、至多一次调用。原接纳、批准、父委派、子执行、工具与父结算及根终态必须相符。历史页面保留原 `throughSeq`，独立结果不能直接拼入固定窗口。

[提纲提取器](packages/harness/browser/src/tools/page-outline.ts)只投影 `rootWebArea` 和 `heading` 的文本候选。先核对原始输入字节和字符合法性，最多 12 行、每项 128 个 Unicode 标量，候选文本 JSON 编码后最多 2,600 字节。空页或无匹配项可返回空文本，条数、单项或总预算裁剪时提示截断。原始输入越界拒绝交付，未结算时不拿模型回答代替。工具输出使用每次独立的不可信边界标记，历史核对版本、原提示、标记、正文、副作用和模型内容一致性。页面名称中可含换行，不能用候选证明 DOM 层级或业务事实。

<a id="reuse"></a>

## 公共模块与上游复用

- [设置与回执](packages/harness/boot/src/catalog/plugin-settings.ts)使用同一 [SQLite 仓储](packages/harness/storage/src/sqlite/repositories/plugin-settings-repository.ts)和提交前校验。管理目录沿用 [原插件目录](packages/harness/boot/src/catalog/plugin-catalog.ts)和 [装配工厂](packages/harness/boot/src/factories/plugin-directory.ts)。[实例生命周期](packages/harness/boot/src/catalog/plugin-lifecycle.ts)管理依赖、独占注册和排空。[可选 Fiber](packages/harness/boot/src/plugins/optional-tool.ts)仅在 Cordis 装配中载入。原 Core、工具注册、Hook、作用域、原服务观察及执行器各自保持唯一职责。
- [设置命令](apps/app/lib/browseros/harness-plugin-mutation.ts)共享会话记录、原命令核对和同主体互斥。[文档级展示来源](apps/app/lib/browseros/harness-ui-contributions.ts)与[前景页面交接](apps/app/lib/browseros/harness-panel-activity.ts)只借用当前认证连接。进度与历史读取同一有效绑定，各自拥有 [Client 实例](packages/harness/client-ui/src/plugins/runtime.ts)所在的渲染作用域。原六个 Slot 为 `sidebar.header`、`sidebar.agent-list`、`sidebar.expert-tabs`、`sidebar.expert-result`、`sidebar.task-progress`、`sidebar.footer`。Shell 独占提交、审批、停止、风险确认与设置变更。
- [展示绑定](packages/harness/boot/src/factories/expert-presentation.ts)和 WXT 入口双向匹配。`reports` 对应 `browseros.reports@1 → reports.text → ExpertReportText` 和 `browseros.a2a@1 → skills`。`support` 对应 `browseros.support@1 → support.answer → ExpertAnswerText`。所有文本 Schema 为 1。只交付匹配的原结果，Task/Context 及结果版本仍由原任务状态源核对。Renderer 不持有 RPC 或凭据。
- [Browser 读取](packages/harness/boot/src/factories/browser-read.ts)与[租约实现](packages/harness/browser/src/tools/snapshot.ts)沿用 BrowserService 和真实网关。共享一次派发、物理退出和不可信内容封装。[原结果核验](packages/harness/boot/src/factories/browser-turn-outline.ts)与[侧栏纯文本视图](packages/harness/client-ui/src/views/BrowserOutlinePanel.tsx)独立于摘要解码。新增 Browser 对现有 protocol 工作区包的直接依赖并同步 `bun.lock`，未引入远端加载器。

### 来源核对

[来源表](vendor/deepseek-harness/UPSTREAM.json)中每条的 `sourceSha256`、`behaviorReference.sourceSha256`、`symbols`、`targetFiles`、`localChanges`、`testMapping` 分别给出逐文件 SHA‑256、行为对照、复用符号、实际落点、差异和测试。保持此前 182 项不变，新增 3 项。核对后合计 185 项。三片去重后核对 DeepSeek 77 条路径、Codex 26 条路径，含许可，覆盖 159 个本轮源码、测试、样式、清单、锁文件及 SQL 目标。

| 片次及登记 ID | DeepSeek / Codex 来源数 | 实际适配 | DeepSeek 原树与迁入映射分别通过 |
| --- | ---: | --- | ---: |
| 53 · `native-trusted-plugin-lifecycle` | 57 / 18 | E/A 取 PluginInventoryGateway、PluginInventorySettingsTab 的筛选重载与 Fiber 释放。R 以签名目录、固定装配、原服务失效提示替换外部加载与连接。N 增加受信策略和回执 | 各 19 套件、448 项 |
| 54 · `native-client-plugin-presentation` | 63 / 22 | E/A 取 WorkspaceManager、Connection、createSlotRenderer、ToolCallTree 与 ToolRow 的版本交接与单项绑定。R 用 WXT 清单和原注册身份。N 增加当前授权与本地模块求交 | 各 23 套件、510 项 |
| 55 · `native-browser-page-outline` | 55 / 9 | E/A 取 ToolRuntime 的可见性与实际派发区分，以及 Session、ConnectionController、GenericToolCard 的原调用恢复。R 用原文档、执行账本与租约。N 增加候选解码与只读核验 | 各 21 套件、658 项 |

**K 原样保留**　[已迁入的 DeepSeek 文件](vendor/deepseek-harness/README.md)中 SlotCore、Notifier、Button、Input、Pill、StateDot、DisclosureRow、MessageText、Modal、RiskConfirmation 及相关样式等 24 个原件逐字节一致，复用既有入口和许可。输入法与焦点处理落在本地适配。原树和迁入映射按文件、测试全名与状态逐一对照，三片间有重复，不能相加作为独立测试总数。

DeepSeek Harness 为 `47f943859bef60e4160492346772ded9b24f765a`，Codex 为 `67f0994b532b8740f14b5b738af7b7b2a915b1d6`。Codex 的插件目录、配置重载、工具路由、线程归属与历史分页采用 Rust 行为对照，未移植或运行 Rust 测试。两棵上游源码树只用于开发核对。

<a id="matrix"></a>

## 阶段 E 业务验收矩阵

“签名”表示在当前 Chromium 的真实签名扩展文档内加载生产组件探针，经过真实手势、签名票据与正式编译 Host。“解压”表示加载当前 WXT 构建。动态专家和模型仅接入受控本地夹具。布局检查用同版生产组件、受控只读投影及受记录的 Shell 回调。各层证据分别列出，不把布局夹具计作签名业务执行。

| 编号 | 场景和核心断言 | 可复核证据 | 结论 |
| --- | --- | --- | --- |
| E01 | 同份清单分别经静态、Cordis 和正式 Host。工具引用按实例签发，启停不重复创建 Core。静态及正式图无 Cordis，独立 Cordis 产物仍加载原运行时 | [实例测试](packages/harness/boot/tests/plugin-lifecycle.test.ts)、[真实双装配](packages/harness/storage/tests/integration/native-plugin-lifecycle-sqlite.test.ts)、[构建图](packages/harness/storage/tests/acceptance/verify-host-graph.ts)、C6 两产物与正式签名 | 通过 |
| E02 | 只见 Host、只见 Client、就绪、禁用、依赖缺失、激活失败和排空分开。无发现权不返回工具。核对完整快照时拒绝不同发布修订混合、重复项、越限和伪造游标 | [协议上下限](packages/harness/protocol/tests/app/plugins.test.ts)、[目录一致性](apps/app/lib/browseros/harness-plugins.test.ts)、`--plugins`、`--plugin-lifecycle`。随包目录采用受限单页，容量与旧快照分帧实测见下文 | 通过 |
| E03 | 跨 Profile、跨主体、不同 Host 代、注入路径、越权写和旧票据均无权。配置文件替换、观察撤销及异步交付前再次核权，清除旧展示 | [清单读取](apps/server/src/harness/native-product-manifest.ts)、[原目录隔离](packages/harness/storage/tests/integration/plugin-catalog-sqlite.test.ts)、[提纲交付竞态](apps/app/lib/browseros/harness-browser-outline.test.ts)、`--plugins` 的清单缺失与双页撤权，`--browser-plugin` 的提纲撤权 | 通过 |
| E04 | 同修订竞争、同键重放和异参冲突。丢回执后换线，另一页核对原命令。核对时不再写设置，重新启用不复活旧代 | [设置双页](packages/harness/storage/tests/acceptance/sidebar-plugins.ts)先按两页合计只写一次断言，再核对修订 1～3。[SQLite 仓储](packages/harness/storage/src/sqlite/repositories/plugin-settings-repository.ts)独立检查命令摘要与设置键 | 通过 |
| E05 | 依赖环、重复注册、不兼容 API 与半途失败不能发布。停用立即关闭新派发，原工具和 Hook 分别排空。排空未完成不能宣称已释放，旧引用失效 | [生命周期与失败回滚](packages/harness/boot/tests/plugin-lifecycle.test.ts)、[真实派发排空](packages/harness/storage/tests/integration/native-browser-plugin-sqlite.test.ts)、原 Boot 与 Cordis 关闭测试 | 通过 |
| E06 | 28 升 29 保留专家数据。27 升 29 不伪造上下文。提交前、提交后发布前、发布后回执前三处硬退出，静态与 Cordis 互换重开，只恢复已提交配置 | [迁移](packages/harness/storage/tests/migrations.test.ts)、[旧库诊断](packages/harness/storage/tests/integration/native-diagnostics-sqlite.test.ts)、[插件持久化](packages/harness/storage/tests/integration/native-plugin-lifecycle-sqlite.test.ts)共六次硬退出。独立核对原回执及所有权 | 通过 |
| E07 | 双页动态启停，三轮撤挂与恢复后焦点可用。六个原位置有真实贡献，保留 Shell 审批与停止。StrictMode、过期注入、注册冲突和卸载不泄漏实例 | [实例测试](packages/harness/client-ui/tests/plugin-runtime.test.tsx)、[Slot 测试](packages/harness/client-ui/tests/slot-outlet.test.tsx)、[双页](packages/harness/storage/tests/acceptance/sidebar-client-plugins.ts)、[生产组件探针](apps/app/tests/acceptance/workspace-progress.probe.tsx) | 通过 |
| E08 | 受控 HTTPS A2A 运行中注册后另一页出现入口，刷新、禁用、移除、重新注册及换版按原授权处理。获准 Orchestrator 的模型可见工具和实际派发均仅有 `list_expert_agents`，新旧专家版本可区分 | [发现与派发](packages/harness/storage/tests/integration/expert-catalog-sqlite.test.ts)、[绑定与重启](packages/harness/storage/tests/integration/expert-presentation-sqlite.test.ts)、`--client-plugins`、既有签名专家目录与普通文本回归 | 通过 |
| E09 | 进度和历史按原注册分别使用报告和问答视图。解除、缺模块、错版本、错 Schema、重复 key 或组件异常时局部降级。核对原 Message、Task、最新观察及取消结算 | `--expert-presentation` 两位专家各一次显式发送，查看、换绑、重连与重挂没有新增远端查询、取消或任务。`--thread-expert` 及 [可信结果测试](packages/harness/client-ui/tests/expert-result.test.tsx)检查原有任务结果路径 | 通过 |
| E10 | 真实选页与手势，原根批准一次，单父委派、单子工具、单 AX。核对页面独有标题与提纲候选，脚本样本文字不可执行，正文私有标记不进入产物 | [签名提纲](packages/harness/storage/tests/acceptance/sidebar-browser-plugin.ts)成功场核对 2 个 Turn、2 次工具调用、4 次受控模型尝试、原文档日志、SQLite 输出与两页只读回看 | 通过 |
| E11 | 拒绝、换文档、改选、授权替换、超时、撤权、停用、停止或回执丢失。未获权时无新 AX，已派发失去退出凭据时保留未知，不重派。摘要与提纲证据不能互代 | `--browser-plugin` 拒绝场含三次根任务，零委派、零 AX。[SQLite 双装配 22 项](packages/harness/storage/tests/integration/native-browser-plugin-sqlite.test.ts)含真实派发后排空与丢回执。`--thread-approval`、`--browser-sidebar-progress` 验证原链 | 通过 |
| E12 | 空输入、多字节、伪造角色行、脚本、截断、预算溢出、失效引用与历史回读。停用后无新入口，仍有读权时可核对原结果，撤权后两页清除 | [候选与边界标记](packages/harness/browser/tests/page-outline.test.ts)、[纯文本与卸载](packages/harness/client-ui/tests/browser-outline.test.tsx)、[展示投影](apps/app/lib/browseros/harness-browser-outline.ts)及签名提纲两场 | 通过 |
| E13 | 常驻双侧栏、满观察名额、并发提交、乱序、先通知后首读、断网和重挂均需核对原身份。第三个签名设置文档满额时明确提示，释放后主动重试恢复，无额外后台连接 | [设置状态](packages/harness/client-ui/src/store/plugin-directory.ts)、[页面交接](apps/app/lib/browseros/harness-panel-activity.ts)、`--browser-plugin` 的三文档检查和[连接计数](apps/app/tests/acceptance/workspace-socket.probe.ts)。峰值和退出证据见下表 | 通过 |
| E14 | 旧 Client 可读原服务，旧 Host 仅探测且不写。无签名 API、缺模块、离线、授权拒绝不展示可用的越权动作。终端安装包无测试脚本、私有标记或本机上游路径 | [能力处理](apps/app/lib/browseros/harness-plugins.test.ts)、D/E 双向签名交叉、清单失效与原技能并存、解压 WXT 三种入口、本地模块失配及产物扫描 | 通过 |
| E15 | 280、336、820 像素，浅深两种主题，Tab 循环、IME 组合 Esc、不穿透底层、焦点归还、异常视图、标记文本、批准与停止。旧版来源、草稿和历史锚点各自保持 | 6 组 Chromium 布局交互、[解压侧栏](apps/app/tests/acceptance/verify-harness-sidebar.ts)、原生历史与原任务视图专项 | 通过 |
| E16 | 阶段 A 与现有 B 业务保持。网页摘要、工作区授权与停止、专家原任务和取消、七类历史、连续根执行、固定分页、审批与取消竞争、显式文本提交与未知回执核对 | 默认集合及 `--thread-chat`、`--thread-history`、`--thread-approval`、`--browser-sidebar-progress`、`--thread-expert`、`--thread-workspace`、`--workspace-sidebar-progress`、`--workspace-sidebar-cancel` | 通过 |
| E17 | 阶段 C、D 回归。主备模型、Preset、技能撤权、HTTPS MCP、ACP 进程、队列、节点与检查点、诊断与固定水位下载。文件内容和下载完成事件逐项对应 | `--chat-presets`、`--skills`、`--mcp`、`--service-catalog`、`--agent-execution`、`--jobs`、`--workflow`、`--diagnostics`、`--artifact-download` 及原默认集合 | 通过 |
| E18 | 全量测试和发布构建逐条等待退出。检查每个不同 Host 代、管道、EOF、SQLite 所有权、端口、受控进程、非预期帧与浏览器释放 | [产品验收](packages/harness/storage/tests/acceptance/verify-native-host-product.ts)、[Chromium IPC](packages/harness/storage/tests/acceptance/verify-chromium-native-ipc.ts)、[双装配验收](packages/harness/storage/tests/acceptance/verify-host.ts)、本轮日志及哈希 | 通过 |

<a id="tests"></a>

## 复验结果

### 分片结束时的独立复验

每片先执行本片的类型检查、受影响用例、实际入口与构建，再记录本片结果。表中数字属于各片当时的版本。多片有重合用例，最终回归另列。成功命令的退出码均为 0。

| 片次 | 类型检查与定向用例 | Biome 和产品构建 | 独立业务证据 |
| --- | --- | --- | --- |
| 53 | 12 项类型检查，39 文件 1,857 项测试，5,565 次 `expect`。另核对 5 个激活、排空及失败释放用例 | 59 文件。WXT 10.29 MB。正式 Host 打包 794 模块，启动图 602，Cordis 0 | `--plugins` 与 `--plugin-lifecycle` 分别验证签名目录、权限、跨页防重、重连、撤权、丢回执。11 个插件 SQLite 用例中含两方向共 6 次进程硬退出 |
| 54 | 12 项类型检查，78 文件 2,144 项测试，8,791 次 `expect` | 累计 91 文件。WXT 10.30 MB。正式 Host 打包 796 模块，启动图 604，Cordis 0 | `--client-plugins`、`--expert-presentation`、原 `--expert-turn`。真实受控 A2A 接入、展示切换、解绑、恢复，静态与 Cordis 下均有获权 Orchestrator 实际派发 |
| 55 | 13 项类型检查，97 文件 2,457 项测试，14,446 次 `expect`。Browser MCP 9 文件 41 项。焦点修复后单复验 Client UI 41 文件 281 项 | 累计 157 文件。WXT 10.31 MB。正式 Host 打包 799 模块，启动图 607，Cordis 0 | 22 个静态和 Cordis SQLite 提纲用例。`--browser-plugin` 两场、`--thread-approval` 六场、`--browser-sidebar-progress` 十四场。复验前两片四组签名入口，280、336、820 像素浅深主题均核对键盘和滚动 |

### 联合检查前的授权与兼容复验

- [升级回归](packages/harness/storage/tests/integration/native-diagnostics-sqlite.test.ts)与相关三文件合计 53 项、793 次 `expect`。旧诊断数据不伪造来源。重建临时 v27 结构后升级至 v29，复核插件表、索引和产物来源列。
- [无效清单](packages/harness/storage/tests/integration/native-plugin-lifecycle-sqlite.test.ts)、[专家映射](packages/harness/storage/tests/integration/expert-presentation-sqlite.test.ts)及[扩展适配](apps/app/lib/browseros/harness-plugins.test.ts)合计 22 项、412 次 `expect`。未指定清单、指定文件不存在、错误主体、畸形 JSON、有效 Host 专用清单与受管握手分别核对。在无其他服务时，2 种装配均对 6 个插件方法及两类回执返回 `PERMISSION_DENIED`。
- 用上述示例调用实际清单解析器，验证默认关闭、8 类越界或非法输入、替换文件后原策略失效、监听释放。完整的 1 个 Host 与 3 个 Client 条目加提纲选择响应为 1,275 字节，2 个专家及 3 个绑定为 1,842 字节。管理接口按有界全集交付，无分页游标，不支持第 9 项。旧快照边界样本为 64 个插件、128 个工具、66,088 字节。按既有分帧器拆成 10 帧含终止帧，逐帧不超过 8,192 字节。接收方只有收齐才得到完整快照，较小累计预算的解码器明确拒绝。此处是协议分帧验证，签名业务实际峰值另列。
- [默认及专项签名检查](packages/harness/storage/tests/acceptance/sidebar-plugins.ts)增加 `signed native plugins-denied`。指定缺失的文件，两个面板各自首次读取和手动核对均显示未获权，没有插件变更控件。各自明确加载一次已授权技能，两个面板均无启停和绑定写请求，SQLite 设置表为空，Thread、Turn、事件、模型和工具计数均不变。仅此场允许 Host 固定的「插件配置不可用」诊断字节数，其他场景既有 stderr 断言保留。
- 开工快照与现版共用相同的 `initialize.ts` 与 `capabilities.ts`。两版的请求与对应成功响应表一致配对。新增方法在旧解析器一律为 `METHOD_NOT_FOUND`。空目录、满目录、未知字段、错误修订、重复 ID、目录和贡献越界均经两版严格 Schema 对照。报告的配置样例直接提交给现版清单解析器验证。
- 额外用 2,048 组确定性样本运行本地提纲提取与历史解码。覆盖汉字、组合字符、表情、双向控制符、换行、伪造角色行、脚本和 HTML 文本。184 组空结果，1,711 组标明截断，758 组保留尖括号文本，各范围可交叠。最大候选编码 2,566 字节，工具结果 5,874 字节，模型内容 2,871 字节。每组输入预算减少 1 字节后均拒绝，畸形代理码点和非法预算也拒绝。全部通过原提纲解码且不匹配旧摘要快照。这些投影检查不产生网页操作。

### 最终同版回归

使用 Bun 1.4.2，Windows x64。在新增的拒绝场景真实通过后固定本轮清单，逐条串行执行。21 项独立类型检查覆盖 18 个 Harness 包、Browser MCP、扩展和服务端。完整 `test:harness` 另覆盖 29 个包的类型检查。两组有重叠，不将包数累加。

| 套件 | 本轮文件 / 测试 | 断言次数 | 阶段 D 文件 / 测试 | 新增 / 丢失 | 退出码 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Harness | 249 / 5,406 | 34,529 | 240 / 5,309 | 97 / 0 | 0 |
| 扩展 | 133 / 1,270 | 8,754 | 130 / 1,254 | 16 / 0 | 0 |
| 服务端 Harness | 8 / 49 | 510 | 8 / 49 | 0 / 0 | 0 |
| Browser MCP | 9 / 41 | 231 | 单独核对 | 单独执行 | 0 |
| Windows 双装配 | 51 项 | 逐项匹配 | 51 项 | 0 / 0 | 0 |

- Harness 新增 97 项分布于装配生命周期 5、Browser 4、Client UI 8、Core 授权 6、协议 32、存储与集成 42。按文件和测试名保留重复次数，去掉运行耗时和临时标识后逐个比对。全量通过数按进程成功输出计，断言次数为 Bun 报告的 `expect()`，另有 Node 断言不在此数内。
- 从改动范围的 41 个测试、夹具及验收文件解析测试调用。原有 23 个文件的 1,633 处断言全部对应，其中 6 处按请求数、库版本、表集合和探针选择参数更新。当前范围共 2,104 处断言，未发现新增 `skip`、`todo` 或 `only`。该静态核对与运行时断言分别计数。
- Windows 独立 Cordis 程序实际验证依赖注入、作用域隔离、异步释放、失败回滚及重试。双装配的 51 项包括 44 项 LPAC 检查、4 项原生 IPC、2 个 C6 产物和 CordisReady。各产品以真实进程启动，按业务断言、退出码和资源释放一起判定。
- 本轮源码、测试、样式和包清单 157 个文件分 4 批执行 Biome。Markdown、上游登记、锁文件、SQL 等另核对 UTF‑8、行尾、空白、来源哈希、链接和冲突标记。Git 差异与未跟踪文件逐项检查，开工快照和所有未触及文件另作哈希复核。

### 静态、Cordis 与真实持久化

两套 C6 可执行文件的启动图分别为 639 模块、0 个 Cordis 模块，以及 664 模块、8 个 Cordis 模块。两套均实测审批、派发、持久事实、投影、观察回执、退出、端口重绑、MCP 和专家监听器释放。正常 EOF 和 Windows stdout 阻塞两条退出路径均交还 SQLite。

存储集成 78 文件 966 项，含 409 对同名静态与 Cordis 用例。三份插件集成文件合计 39 项，分别为 Host 13、Client 4、提纲 22。其中 19 对双装配、1 项独立目录可见性核验。另有专家与插件目录集成 15 项，以及 Jobs、Workflow 11 文件 182 项，均包含于 Harness 全量。硬退出场景由原进程真正结束后再以新实例重开，不将占有中的 SQLite 当作可重入。

### 签名扩展、场景去重和真实业务结果

| 分组 | 完整启动 | 独立业务场景 | 重复执行 | 组成 |
| --- | ---: | ---: | ---: | --- |
| 默认签名 | 57 | 57 | 0 | 阶段 D 原 50 场，加插件目录与明确拒绝、生命周期、Client 启停、展示绑定和提纲两场。56 次正式 Host、1 次网页授予竞争夹具 |
| 22 组专项 | 53 | 15 | 38 | 额外覆盖 1 个正式原专家历史和 14 个工作区夹具。原专项重复 31 次，本阶段复验 7 次 |
| 联合合计 | **110** | **72** | **38** | 正式 Host 95 次、网页授予竞争夹具 1 次、工作区夹具 14 次。去重后分别为 57、1、14 |
| 旧端双向交叉 | 2 | 另列 | 另列 | 阶段 D Host 配本版 Client、阶段 E Host 配旧 Client。不计入上面 110 次或 72 场 |

每场按原选择器、实际种子、执行分支和业务完成行确认。默认集合输出 53 种不同标签。「签名快照授予」同名两场分别是正常文档和延迟回执竞争，「只读产品」同名四场分别验证目录、七类历史、目录观察和原有只读入口。复核这些差异后才计为 57 场。按阶段 D 对照，原 50 个默认场景、17 组专项、65 个不同业务场景均保留。每组专项和默认集都实际进入对应场景并逐项检查。分片内调试和复验不重复计入。

| 专项 | 启动 | 默认外 | 覆盖 | 退出码 |
| --- | ---: | ---: | --- | ---: |
| `--jobs` | 1 | 0 | 任务中心，3 次接纳、2 次取消、2 次模型尝试，无重放 | 0 |
| `--workflow` | 1 | 0 | 3 次接纳、1 次取消、1 个 ToolTask、4 次模型尝试，无重放 | 0 |
| `--diagnostics` | 1 | 0 | 原 Thread、Turn 和来源证据、权限失效 | 0 |
| `--artifact-download` | 1 | 0 | 真实 JSON 和 JSONL 下载、停止、撤权及资源释放 | 0 |
| `--thread-chat` | 1 | 0 | IME 输入、三次接纳、答复与回执中断核对 | 0 |
| `--thread-history` | 1 | 0 | 七类公开 Item、固定窗口、断线和重挂，零新增执行 | 0 |
| `--thread-approval` | 6 | 0 | 批准、拒绝、丢回执、未发出、停止竞争和撤权 | 0 |
| `--browser-sidebar-progress` | 14 | 0 | 原摘要进度、委派、审批、原接纳、确认丢失和快照上限 | 0 |
| `--thread-expert` | 1 | 1 | 非最近一次的原专家、两个 Renderer、查询和取消记录、撤权和释放 | 0 |
| `--thread-workspace` | 6 | 6 | 工作区原执行、授权预览和原停止核对 | 0 |
| `--workspace-sidebar-progress` | 3 | 3 | 原进度、空文件、截断、撤权和切换 | 0 |
| `--workspace-sidebar-cancel` | 5 | 5 | 原停止、未知回执、撤权和实际终态 | 0 |
| `--chat-presets` | 1 | 0 | 两个固定模型路由、原快照和丢回执 | 0 |
| `--skills` | 1 | 0 | 显式加载、换版、失效撤下 | 0 |
| `--mcp` | 1 | 0 | 受控 HTTPS 发现、授权和目录失效 | 0 |
| `--service-catalog` | 1 | 0 | 同一观察，技能和 MCP 分别撤权 | 0 |
| `--agent-execution` | 1 | 0 | 两个原始接纳、真实 ACP 子进程退出 | 0 |
| `--plugins` | 2 | 0 | 指定清单缺失时明确拒绝，正常目录双页只读和撤权 | 0 |
| `--plugin-lifecycle` | 1 | 0 | Host 启停、反向竞争、回执丢失和原请求恢复 | 0 |
| `--client-plugins` | 1 | 0 | Client 启停、独立开关、重挂和精确释放 | 0 |
| `--expert-presentation` | 1 | 0 | 两位专家、分别绑定、通用降级及原历史恢复 | 0 |
| `--browser-plugin` | 2 | 0 | 手势与原文档、审批、一次 AX、拒绝、导航、停用、停止和结果撤权 | 0 |

**连接与执行证据**　每次启动核对唯一 `hostEpoch`、私有 stdout 纯净、stderr 固定字节及排空、EOF 退出码 0、进程退出和 SQLite 所有权交还。联合 110 次加双向交叉共 112 个不同 Host 代。业务探针在原产品两页签名 WebSocket 上执行，观察峰值如下。下表 30 份记录来自默认集和五项阶段 E 专项，含两次第三文档交接。表内为每个指标各自的最大值，不能相加作为同时占用数。

| 阶段 E 场景 | 页记录 | 请求字节 | 响应字节 | 单页连接 | 单连接订阅 | 在途请求 | 缓冲字节 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 缺失清单拒绝 | 4 | 249 | 861 | 1 | 1 | 2 | 249 |
| 只读插件目录 | 4 | 135 | 467 | 1 | 1 | 3 | 183 |
| Host 启停和回执 | 4 | 362 | 467 | 1 | 1 | 4 | 362 |
| Client 启停和恢复 | 4 | 595 | 1418 | 1 | 1 | 4 | 595 |
| 原专家展示绑定 | 4 | 608 | 1625 | 1 | 2 | 4 | 608 |
| 第三页满额与恢复 | 2 | 135 | 467 | 1 | 1 | 2 | 135 |
| 真实页面提纲 | 4 | 672 | 3192 | 1 | 2 | 4 | 712 |
| 提纲拒绝与撤权 | 4 | 624 | 1048 | 1 | 1 | 4 | 624 |
| 全部阶段有测量的签名场景峰值 | — | 3,045 | 5,655 | 1 | 2 | 4 | 3,045 |

正式 Host 总连接上限 2，单连接订阅 2、在途请求 4、单帧 8,192 字节、缓冲 65,536 字节。两份侧栏持续占用时，第三个设置页显示满额，等待已有页面主动释放后显式重试成功。双页共用各自连接，收起、卸载和切换释放所持资源。断线对原任务重新核权，不重发写命令。检查记录包含文档卸载后连接归零，受控模型、A2A、MCP、浏览器和 SQLite 随各场结束释放。

### 真实下载、兼容性及解压扩展

- **下载**　默认集与 `--artifact-download` 各运行一次。两轮 Chromium 下载管理器均报告完成，每轮隔离目录只有 `gensideai-diagnostics.json` 1,329 字节和 `gensideai-rollout.jsonl` 7,973 字节。UTF‑8 文件字节数匹配各自 ArtifactRef。诊断符合公开包 Schema，JSONL 清单只有一个配置版本，固定水位的行数、连续序号及逐行内容均与隔离 SQLite 相符。显式中止和传输中撤权不交付额外文件，只有主动放弃产生一次释放，未调用 `events/read`。两页对象 URL 计数均归零，执行账本不变。见[下载断言](packages/harness/storage/tests/acceptance/sidebar-diagnostics.ts)。
- **旧 Host**　从阶段 E 开工时含阶段 D 修改的文件快照在工作区外编译，未以 HEAD 替代未提交业务代码。旧 Host 打包 785 模块，启动图 593 模块、0 个 Cordis。两份真实签名文档加载本版 Client，各自发现插件设置方法不支持。手动核对不会重复发送该探测，两页均能显式读取技能一次，未写插件、发起 Turn 或发现 MCP，数据库保持 v28。
- **旧 Client**　两份文档加载开工快照中的原服务面板，连接已设置 Host 与 Client 可信策略的本版正式 Host。数据库从 28 升到 29，技能读取可用，旧界面未出现管理动作，未调用新增插件目录或绑定方法。两页均无配置写入和新增执行，设置表为空。以上交叉都检查原始服务授权和能力缺失，不宣称旧客户端具备新展示管控。
- **解压 WXT**　当前 Chromium、当前 Chromium 模拟原生不可用、旧版无签名 API 的 Chromium 三种入口通过。验证历史来源、原草稿、键盘焦点、工具与技能入口、旧注册及定时任务、原生任务、网页和工作区权限降级、会话切换、关闭与重开。新旧 Chromium 的真实解压设置页另各测 280、336、820 像素，均未暴露被拒的行或可用写操作，切换来源后原文档卸载。
- **交互验证**　同一版生产组件与 WXT 样式配受控输入及可核对的 Shell 回调，Chromium 下 3 种宽度 × 2 种主题通过插件筛选、确认、IME、键盘、焦点、长文本、异常降级、审批与停止。原任务和诊断等 8 类组件复测 24 个宽度场景，弹窗 Esc 和焦点恢复、组件异常后操作、监听与计时器释放均通过。这里验证实际界面及回调，签名业务数据另在上述双文档中验证。

### 构建标识和一致性

同一份工作区的最终验收按步骤检查日志和退出码。21 项独立类型检查、服务端测试、Harness、Windows Cordis、双装配、扩展全量、Browser MCP、WXT、正式 Host 编译、产物取证、签名默认集、22 组专项、3 种解压入口和差异检查共 57 步，成功执行的累计命令时间约 46 分 25 秒。补充复验、前期调试与重跑时间另计。

- 正式 Host 打包 799 模块，实际启动图 607 模块、0 个 Cordis。阶段 D 与 E 的构建元数据各含 261 个依赖输入，本地输入分别为 379 与 393，核对各自源码和资产。未引入本地上游仓库运行时依赖。
- WXT MV3 版本 `0.0.161`，共 92 个文件 10,313,989 字节。对 15 个 JS、CSS、HTML、JSON 文本产物核对生产入口、操作文本、原 RPC、新方法和受控私有标记。未发现验收探针、私有配置变量、测试数据标记或本机上游仓库引用。
- 在签名前后逐文件核对正式 Host、元数据和 92 份 WXT 产物，哈希不变。WXT 按相对路径排序，逐行使用小写摘要、两个空格、正斜线相对路径和 LF，清单 SHA‑256 为 `61ba96be289d4dd92a8aa33507023a27ded4524d22f5dae4aa8be2d9f1d3e66f`。
- 本轮纳入完整性核对的 3,307 个非 Markdown 工作区文件按路径生成 SHA‑256 清单。最终验收前后摘要 `96997cd7b02e4d21bb5f9ba25a72d231ab8a7e0dbe2f180dd221678c06208179`。文档和验收报告另核对。

| 本轮实物 | 字节 | SHA‑256 |
| --- | ---: | --- |
| `dist/harness-c6/harness-host.exe` | 97,805,312 | `8f125b3472c721b891e16734a6125365b0cf49d3997170f809bd6de5a6a87e22` |
| `dist/harness-c6/harness-host-cordis.exe` | 97,872,384 | `20753938f04714217cbbe6f9e29b37f5c3c2369adc434fa65eb0b5fc132407da` |
| `dist/harness-cordis/cordis-poc.exe` | 86,347,264 | `0d52c176b84f96f291e8b7c93db776411d8a3cfcbe3d530e1c6ff248111b8b01` |
| `dist/harness-native/harness-native-host.exe` | 97,595,392 | `02efdce7166050ce825bfd889ea90b6d6f93249f7cc00aeb9b2b0ff968338e29` |
| `dist/harness-native/harness-native-host.exe.meta.json` | 634,811 | `3712975ffed0772f6f0d0e694ba12f253951982773f81e41150d6f7324b149d0` |
| `apps/app/dist/chrome-mv3/manifest.json` | 1,602 | `c03648ec60dbb236bfb989f85328cf1adf03da39aa75698ca4fab61f28055e8c` |
| `apps/app/dist/chrome-mv3/app.html` | 853 | `3fd2544d18ce51a34030b6d980a06d5ea8cc663a43934f59b7556e884c522bf9` |
| `apps/app/dist/chrome-mv3/sidepanel.html` | 651 | `0b7a7305ef103a8389b1b7a8a209ba7761958eaa165d3b4ca1f8216ce1e34483` |
| 开工快照另编译的阶段 D Host | 97,541,632 | `58e11eb9380851b0f69ae09d34d3f08c55a06f7c96d5af05f56d13618993f9ed` |

### 发现的问题与重验

| 环节 | 观察与处理 | 如何确认修复 |
| --- | --- | --- |
| 协议与装配 | 扩展请求联合和授权目标时，新方法、可选字段、Reader、确认类型、作用域或装配参数有遗漏，旧迁移与请求计数仍用此前数值。补齐方法、精确目标、声明和调用方。Browser 直接使用 protocol，显式添加原工作区依赖并同步锁文件 | 受影响包和调用链重新编译。计数、严格 Schema、原最小授权目标、迁移升级及全量测试重跑 |
| 原操作与迟到响应 | 刷新目录时旧确认框可能继续附着在当前行。按原版本、实例代与持久修订隔离确认，切换时释放旧视图。签名探针曾在旧行已移除或新行尚未就绪时读取按钮，改为等待实际挂载的原目标 | 旧行不可执行，确认与解绑操作按原目标触发。静态、Cordis、两签名页面和 StrictMode 回归覆盖 |
| 实际 AX 派发 | 父执行的私有用途标记曾阻挡子接纳，测试未见 AX。将原用途和注册证据留在父级，子级按原准入规则只继承受权 Tab。修复读结果的独立入口及测试选择器 | 真实提纲只调用一次，摘要仍独占原工具。拒绝和原授权失效时没有提纲派发。模型请求、实际网关、SQLite 和展示分别核对 |
| 操作与探针 | 设置监听地址取错，部分确认、恢复、冷启动和第三页满额探针等待了错误时点。布局探针早期还曾引用页面外变量。按真正在监听的夹具、实际启用的按钮和页面内事件复验。组合输入中的 Esc 曾使风险框关闭，改在本地焦点适配层拦截该事件，保留上游原件 | 重跑签名操作、三文档连接交接、键盘、焦点、滚动与窄屏。生产连接、订阅额度、工具预算和 Host 期限未扩大 |
| 首轮全量 | 2 个诊断用例失败。临时 v27 夹具只撤回 v28 的列，未撤回后续 v29 表。按目标版本重建该临时库，加入表、索引及来源列前后断言，生产迁移不变 | 定向 53 项通过，随后的 249 文件回归 5,404 项通过。加入两种装配的无效清单用例后再次全量通过 |
| 清单失效 | 指定清单无效时有恢复旧静态展示的风险。区分未指定和不可核验，握手保留受管提示。最初无其他服务时两种装配返回了「不支持」，因空实例集合丢弃了拒绝处理器。改为即使没有可观察实例也保留六个明确的拒绝处理器 | 3 文件 22 项定向、`--plugins` 双面板及默认集合再次验证。既有技能独立可用，插件设置表无写入 |
| 跨版本复验 | 开工源码快照未含编译需要的 WASM 与 Jinja 模板。只在仓库外补齐两份未改动的资产及各自许可，逐文件核对 SHA‑256。输入分类曾将包内 `node_modules` 下的 Jinja 依赖重复计数，已按路径互斥统计 | 重新编译旧 Host，在两代完整本地输入图与各自快照逐项一致后，真实双面板交叉读取原服务。未切换任何工作树 |

<a id="commands"></a>

## 工程复验命令

在本仓库 BrowserOS Agent 根目录以 Windows PowerShell 串行执行。每条外部命令等待退出。正式签名验收依赖已有签名 Chromium、扩展和本地隔离能力。以下为仓库内可复验命令。补充的开工快照对照、日志汇总、受控布局与跨版本检查使用本机仓库外材料，不把辅助脚本或测试配置打入产品。

```powershell
Set-Location -LiteralPath 'D:\codehub\gensideai\BrowserOS\packages\browseros-agent'
$ErrorActionPreference = 'Stop'
$browser = 'D:\codehub\gensideai\chromium\src\out\Default_browseros_x64\pr16-03-browser\chrome.exe'
$legacy = 'D:\codehub\gensideai\chromium\src\out\Default_browseros_x64\chrome.exe'
$extensionId = 'bflpfmnmnokmjhmgnolecpppdbdophmk'
function Invoke-StageEVerification {
    param([Parameter(Mandatory)][string[]]$BunArgs)
    & bun @BunArgs
    if ($LASTEXITCODE -ne 0) { throw "退出码 $LASTEXITCODE  $($BunArgs -join ' ')" }
}
$packages = @(
    'protocol', 'core-api', 'core', 'browser', 'bundle', 'cordis', 'preset', 'experts',
    'jobs', 'workflow', 'context', 'compaction', 'observability', 'storage', 'boot',
    'app-server', 'client', 'client-ui'
) | ForEach-Object { "packages/harness/$_" }
foreach ($package in ($packages + @('packages/browser-mcp', 'apps/app', 'apps/server'))) {
    Invoke-StageEVerification -BunArgs @('run', '--cwd', $package, 'typecheck')
}
Invoke-StageEVerification -BunArgs @('run', './scripts/run-bun-test.ts', 'apps/server/tests/harness')
Invoke-StageEVerification -BunArgs @('run', 'test:harness')
Invoke-StageEVerification -BunArgs @('run', 'test:harness:cordis:windows')
Invoke-StageEVerification -BunArgs @('run', 'test:harness:composition:windows')
Invoke-StageEVerification -BunArgs @('run', '--cwd', 'apps/app', 'test')
Invoke-StageEVerification -BunArgs @('run', '--cwd', 'packages/browser-mcp', 'test')
Invoke-StageEVerification -BunArgs @('run', '--cwd', 'apps/app', 'build')
Invoke-StageEVerification -BunArgs @('run', 'build:harness:native:windows')
$verify = @('run', 'verify:harness:native:windows', $browser, $extensionId)
Invoke-StageEVerification -BunArgs $verify
$scenarios = @(
    '--jobs', '--workflow', '--diagnostics', '--artifact-download',
    '--thread-chat', '--thread-history', '--thread-approval', '--browser-sidebar-progress',
    '--thread-expert', '--thread-workspace', '--workspace-sidebar-progress', '--workspace-sidebar-cancel',
    '--chat-presets', '--skills', '--mcp', '--service-catalog', '--agent-execution',
    '--plugins', '--plugin-lifecycle', '--client-plugins', '--expert-presentation', '--browser-plugin'
)
foreach ($scenario in $scenarios) {
    Invoke-StageEVerification -BunArgs ($verify + @($scenario))
}
$entry = 'apps/app/tests/acceptance/verify-harness-sidebar.ts'
Invoke-StageEVerification -BunArgs @($entry, $browser)
Invoke-StageEVerification -BunArgs @($entry, $browser, '--native-unavailable')
Invoke-StageEVerification -BunArgs @($entry, $legacy)

# 从本报告的完整路径表重建本轮源码清单，包含未跟踪及开工前即有变动的文件。
$report = 'GensideAI_Native_Harness_PR16_Stage_E_Acceptance.md'
$lines = Get-Content -LiteralPath $report -Encoding UTF8
$files = @($lines | ForEach-Object {
    if ($_ -match '^\| \[[^\]]+\]\(([^)]+)\) \| (新增|修改) \|' -and
        $Matches[1] -match '\.(tsx?|css)$|/package\.json$') {
        [regex]::Match($_, '\]\(([^)]+)\)').Groups[1].Value
    }
} | Sort-Object -Unique)
if ($files.Count -ne 157) { throw "实际变更清单有 $($files.Count) 项" }
$env:HARNESS_STAGE_E_FILES = Join-Path $env:TEMP ("pr16-stageE-" + [guid]::NewGuid().ToString('N') + '.txt')
$files | Set-Content -LiteralPath $env:HARNESS_STAGE_E_FILES -Encoding UTF8
foreach ($f in $files) {
    if (-not (Test-Path -LiteralPath $f -PathType Leaf)) { throw "缺少文件 $f" }
}
for ($i = 0; $i -lt $files.Count; $i += 50) {
    $last = [Math]::Min($i + 49, $files.Count - 1)
    Invoke-StageEVerification -BunArgs (@('x', 'biome', 'check') + $files[$i..$last])
}
git diff --check
if ($LASTEXITCODE -ne 0) { throw 'Git 差异检查失败' }
```

<a id="limits"></a>

## 已知边界与工作树

- **发布边界**　原有签名扩展双文档加载生产组件探针，正式 Host、底层签名票据、用户手势、网页 AX、SQLite 和下载管理器均实际参与。生产 WXT 以解压包独立测试。未重签 CRX、未重编 Chromium，也未把受控 HTTPS、模型、MCP、A2A 或 ACP 夹具结果当作任意外部供应商的验证。没有直接在用户的正式 Profile 上启用插件或写入授权。
- **配置边界**　仅支持随包声明且当前身份已获权的本地模块。没有在线安装、远程脚本、任意第三方插件、核心服务热替换或通用沙箱。管理目录为有界单页，持久化采用原命令和修订。当前无持续观察权时不能激活需要持续核验的受管贡献。换版或更换原注册需重新绑定。移除本地待核对记录不会回滚已提交操作。
- **网页证据**　AX 的名称可包含换行或伪造标签，界面只显示有界、不可信的文本候选。不能推断 DOM 层级、节点 ID 或断言页面业务事实。候选为空或被裁剪是可识别的结果。提纲权限不提供任意读页、脚本或写操作。原结果读取仍需单独授权。
- **构建提示**　WXT 构建保留了 Zod 注释处理、WXT Storage 动静态混合导入、4 个 Geist 字体构建时未解析、3 个压缩后超过 500 kB 的 JS 分块提示。四份字体的源文件与产物 SHA‑256 一致，侧栏及设置页各实载 4 份。未改动无关依赖、分块策略或字体路径。扩展大分块仍是后续性能评估事项。
- **范围**　E01～E18 在以上边界内均通过。未运行 Codex 的 Rust 测试，未做厂商上线、跨平台发布或阶段 F 的 PR‑16 总验收。本次阶段 B 回归按已有第四十二片执行。未补做其他片次或提前实施 PR‑17、PR‑18。

### 四个仓库

| 仓库及分支 | HEAD | 开工短状态 → 结束短状态 | 展开项 | 暂存 |
| --- | --- | --- | --- | ---: |
| BrowserOS · `feat/agent-extension-zh-cn`，原领先 6 | `426a1d828a528ac6b28049dafb99addd7d0027fc` | 211 修改、325 未跟踪 → 225 修改、362 未跟踪 | 716 → 777 | 0 |
| Chromium · `browseros` | `8f5d36bc16f57115aeeff34baf4ad6aa964d509c` | 310 修改、46 未跟踪，保持不变 | 567 → 567 | 0 |
| DeepSeek Harness · `master` | `47f943859bef60e4160492346772ded9b24f765a` | 干净 → 干净 | 0 → 0 | 0 |
| Codex · `main` | `67f0994b532b8740f14b5b738af7b7b2a915b1d6` | 干净 → 干净 | 0 → 0 | 0 |

以展开状态逐行核对，BrowserOS 原 716 项保留，新增状态为 14 个原先干净的跟踪文件和 47 个新文件。另 115 个本轮修改文件开工时已有修改或未跟踪，故下表的文件总数高于 Git 状态净增量。原 3,362 个纳入开工快照的文件中 3,233 个未触及文件哈希不变。四个仓库均未暂存、提交、推送、重置或清理。

<a id="files"></a>

## 本轮文件清单

按开工前的逐文件快照核对，新增 47 个、修改 129 个，共 176 个。已存在的未跟踪文件按修改计。片次反映相对上一片末的内容变化，同一文件可出现多个片次。联合项包含最终记录。

| 片次 | 首次新增 | 再次修改或原有文件修改 | 本片合计 |
| --- | ---: | ---: | ---: |
| 53 | 23 | 52 | 75 |
| 54 | 11 | 55 | 66 |
| 55 | 12 | 91 | 103 |
| 联合 | 1 | 19 | 20 |

### 项目根目录（3）

| 相对文件 | 类型 | 片次 |
| --- | --- | --- |
| [GensideAI_Native_Harness_Implementation_V1.md](GensideAI_Native_Harness_Implementation_V1.md) | 修改 | 53、54、55、联合 |
| [GensideAI_Native_Harness_PR16_Stage_E_Acceptance.md](GensideAI_Native_Harness_PR16_Stage_E_Acceptance.md) | 新增 | 联合 |
| [bun.lock](bun.lock) | 修改 | 55 |

### apps/app（33）

| 相对文件 | 类型 | 片次 |
| --- | --- | --- |
| [README.md](apps/app/README.md) | 修改 | 53、54、55、联合 |
| [entrypoints/sidepanel/plugin-manifest.ts](apps/app/entrypoints/sidepanel/plugin-manifest.ts) | 新增 | 54 |
| [lib/browseros/harness-agent-list.ts](apps/app/lib/browseros/harness-agent-list.ts) | 修改 | 54 |
| [lib/browseros/harness-browser-admission.test.ts](apps/app/lib/browseros/harness-browser-admission.test.ts) | 修改 | 55 |
| [lib/browseros/harness-browser-admission.ts](apps/app/lib/browseros/harness-browser-admission.ts) | 修改 | 55 |
| [lib/browseros/harness-browser-approval.ts](apps/app/lib/browseros/harness-browser-approval.ts) | 修改 | 55 |
| [lib/browseros/harness-browser-delegation.ts](apps/app/lib/browseros/harness-browser-delegation.ts) | 修改 | 55 |
| [lib/browseros/harness-browser-extraction.test.ts](apps/app/lib/browseros/harness-browser-extraction.test.ts) | 新增 | 55 |
| [lib/browseros/harness-browser-extraction.ts](apps/app/lib/browseros/harness-browser-extraction.ts) | 新增 | 55 |
| [lib/browseros/harness-browser-interrupt.ts](apps/app/lib/browseros/harness-browser-interrupt.ts) | 修改 | 55 |
| [lib/browseros/harness-browser-outline.test.ts](apps/app/lib/browseros/harness-browser-outline.test.ts) | 新增 | 55 |
| [lib/browseros/harness-browser-outline.ts](apps/app/lib/browseros/harness-browser-outline.ts) | 新增 | 55 |
| [lib/browseros/harness-browser-pending-admission.ts](apps/app/lib/browseros/harness-browser-pending-admission.ts) | 修改 | 55 |
| [lib/browseros/harness-browser-progress.ts](apps/app/lib/browseros/harness-browser-progress.ts) | 修改 | 55 |
| [lib/browseros/harness-browser-receipt.ts](apps/app/lib/browseros/harness-browser-receipt.ts) | 修改 | 55 |
| [lib/browseros/harness-browser-submit.test.ts](apps/app/lib/browseros/harness-browser-submit.test.ts) | 修改 | 55 |
| [lib/browseros/harness-browser-submit.ts](apps/app/lib/browseros/harness-browser-submit.ts) | 修改 | 55 |
| [lib/browseros/harness-browser-turn.ts](apps/app/lib/browseros/harness-browser-turn.ts) | 修改 | 55 |
| [lib/browseros/harness-connection.ts](apps/app/lib/browseros/harness-connection.ts) | 修改 | 54 |
| [lib/browseros/harness-expert-skills.ts](apps/app/lib/browseros/harness-expert-skills.ts) | 修改 | 54 |
| [lib/browseros/harness-expert-turn.ts](apps/app/lib/browseros/harness-expert-turn.ts) | 修改 | 54 |
| [lib/browseros/harness-panel-activity.ts](apps/app/lib/browseros/harness-panel-activity.ts) | 新增 | 54 |
| [lib/browseros/harness-plugin-mutation.ts](apps/app/lib/browseros/harness-plugin-mutation.ts) | 新增 | 53、54 |
| [lib/browseros/harness-plugins.test.ts](apps/app/lib/browseros/harness-plugins.test.ts) | 新增 | 53、联合 |
| [lib/browseros/harness-plugins.ts](apps/app/lib/browseros/harness-plugins.ts) | 新增 | 53、54 |
| [lib/browseros/harness-services.ts](apps/app/lib/browseros/harness-services.ts) | 修改 | 53 |
| [lib/browseros/harness-thread-delegation.ts](apps/app/lib/browseros/harness-thread-delegation.ts) | 修改 | 55 |
| [lib/browseros/harness-thread-expert.ts](apps/app/lib/browseros/harness-thread-expert.ts) | 修改 | 54 |
| [lib/browseros/harness-thread-watch-connection.ts](apps/app/lib/browseros/harness-thread-watch-connection.ts) | 修改 | 53、54、55 |
| [lib/browseros/harness-ui-contributions.ts](apps/app/lib/browseros/harness-ui-contributions.ts) | 新增 | 54、联合 |
| [screens/sidepanel/index/BrowserTurnSubmitContribution.tsx](apps/app/screens/sidepanel/index/BrowserTurnSubmitContribution.tsx) | 修改 | 55 |
| [tests/acceptance/workspace-progress.probe.tsx](apps/app/tests/acceptance/workspace-progress.probe.tsx) | 修改 | 54 |
| [tests/acceptance/workspace-socket.probe.ts](apps/app/tests/acceptance/workspace-socket.probe.ts) | 修改 | 53、55 |

### apps/server（8）

| 相对文件 | 类型 | 片次 |
| --- | --- | --- |
| [README.md](apps/server/README.md) | 修改 | 53、54、55、联合 |
| [src/harness/native-browser-turn.ts](apps/server/src/harness/native-browser-turn.ts) | 修改 | 55 |
| [src/harness/native-product-bootstrap.ts](apps/server/src/harness/native-product-bootstrap.ts) | 修改 | 53、54、55、联合 |
| [src/harness/native-product-browser.ts](apps/server/src/harness/native-product-browser.ts) | 修改 | 55 |
| [src/harness/native-product-entry.ts](apps/server/src/harness/native-product-entry.ts) | 修改 | 53、联合 |
| [src/harness/native-product-expert-registration.ts](apps/server/src/harness/native-product-expert-registration.ts) | 修改 | 54 |
| [src/harness/native-product-experts.ts](apps/server/src/harness/native-product-experts.ts) | 修改 | 54 |
| [src/harness/native-product-plugin-config.ts](apps/server/src/harness/native-product-plugin-config.ts) | 新增 | 53、54、联合 |

### packages/browser-mcp（2）

| 相对文件 | 类型 | 片次 |
| --- | --- | --- |
| [README.md](packages/browser-mcp/README.md) | 修改 | 55 |
| [src/tools/trust-boundary.ts](packages/browser-mcp/src/tools/trust-boundary.ts) | 修改 | 55 |

### packages/harness/app-server（2）

| 相对文件 | 类型 | 片次 |
| --- | --- | --- |
| [README.md](packages/harness/app-server/README.md) | 修改 | 53、54、55 |
| [src/rpc/dispatch-request.ts](packages/harness/app-server/src/rpc/dispatch-request.ts) | 修改 | 53、54、55 |

### packages/harness/boot（23）

| 相对文件 | 类型 | 片次 |
| --- | --- | --- |
| [README.md](packages/harness/boot/README.md) | 修改 | 53、54、55、联合 |
| [package.json](packages/harness/boot/package.json) | 修改 | 53 |
| [src/catalog/plugin-lifecycle.ts](packages/harness/boot/src/catalog/plugin-lifecycle.ts) | 新增 | 53 |
| [src/catalog/plugin-settings.ts](packages/harness/boot/src/catalog/plugin-settings.ts) | 新增 | 53 |
| [src/core-bootstrap.ts](packages/harness/boot/src/core-bootstrap.ts) | 修改 | 53、54、55 |
| [src/factories/browser-policy.ts](packages/harness/boot/src/factories/browser-policy.ts) | 修改 | 55 |
| [src/factories/browser-read.ts](packages/harness/boot/src/factories/browser-read.ts) | 新增 | 55 |
| [src/factories/browser-turn-admission.ts](packages/harness/boot/src/factories/browser-turn-admission.ts) | 修改 | 55 |
| [src/factories/browser-turn-approval.ts](packages/harness/boot/src/factories/browser-turn-approval.ts) | 修改 | 55 |
| [src/factories/browser-turn-delegation.ts](packages/harness/boot/src/factories/browser-turn-delegation.ts) | 修改 | 55 |
| [src/factories/browser-turn-evidence.ts](packages/harness/boot/src/factories/browser-turn-evidence.ts) | 修改 | 55 |
| [src/factories/browser-turn-outline.ts](packages/harness/boot/src/factories/browser-turn-outline.ts) | 新增 | 55 |
| [src/factories/browser-turn-result.ts](packages/harness/boot/src/factories/browser-turn-result.ts) | 修改 | 55 |
| [src/factories/browser.ts](packages/harness/boot/src/factories/browser.ts) | 修改 | 55 |
| [src/factories/expert-presentation.ts](packages/harness/boot/src/factories/expert-presentation.ts) | 新增 | 54 |
| [src/factories/expert-turn-watch.ts](packages/harness/boot/src/factories/expert-turn-watch.ts) | 修改 | 54 |
| [src/factories/expert-turn.ts](packages/harness/boot/src/factories/expert-turn.ts) | 修改 | 54 |
| [src/factories/plugin-directory.ts](packages/harness/boot/src/factories/plugin-directory.ts) | 新增 | 53、54、55 |
| [src/factories/service-catalog.ts](packages/harness/boot/src/factories/service-catalog.ts) | 修改 | 53、54、55、联合 |
| [src/lifecycle/host-runtime.ts](packages/harness/boot/src/lifecycle/host-runtime.ts) | 修改 | 55 |
| [src/plugins/core-plugin.ts](packages/harness/boot/src/plugins/core-plugin.ts) | 修改 | 53 |
| [src/plugins/optional-tool.ts](packages/harness/boot/src/plugins/optional-tool.ts) | 新增 | 53 |
| [tests/plugin-lifecycle.test.ts](packages/harness/boot/tests/plugin-lifecycle.test.ts) | 新增 | 53 |

### packages/harness/browser（8）

| 相对文件 | 类型 | 片次 |
| --- | --- | --- |
| [README.md](packages/harness/browser/README.md) | 修改 | 53、55 |
| [package.json](packages/harness/browser/package.json) | 修改 | 53、55 |
| [src/api.ts](packages/harness/browser/src/api.ts) | 修改 | 55 |
| [src/service.ts](packages/harness/browser/src/service.ts) | 修改 | 55 |
| [src/tools/page-outline.ts](packages/harness/browser/src/tools/page-outline.ts) | 新增 | 53、55 |
| [src/tools/snapshot.ts](packages/harness/browser/src/tools/snapshot.ts) | 修改 | 53、55 |
| [tests/page-outline.test.ts](packages/harness/browser/tests/page-outline.test.ts) | 新增 | 55 |
| [tests/service.test.ts](packages/harness/browser/tests/service.test.ts) | 修改 | 55 |

### packages/harness/bundle（3）

| 相对文件 | 类型 | 片次 |
| --- | --- | --- |
| [README.md](packages/harness/bundle/README.md) | 修改 | 53 |
| [package.json](packages/harness/bundle/package.json) | 修改 | 53 |
| [src/optional-plugins.ts](packages/harness/bundle/src/optional-plugins.ts) | 新增 | 53 |

### packages/harness/client-ui（36）

| 相对文件 | 类型 | 片次 |
| --- | --- | --- |
| [README.md](packages/harness/client-ui/README.md) | 修改 | 53、54、55、联合 |
| [package.json](packages/harness/client-ui/package.json) | 修改 | 54 |
| [src/browser-progress.ts](packages/harness/client-ui/src/browser-progress.ts) | 修改 | 55 |
| [src/plugins/runtime.ts](packages/harness/client-ui/src/plugins/runtime.ts) | 新增 | 54 |
| [src/services.ts](packages/harness/client-ui/src/services.ts) | 修改 | 53 |
| [src/store/agent-list.ts](packages/harness/client-ui/src/store/agent-list.ts) | 修改 | 54 |
| [src/store/browser-turn-approval.ts](packages/harness/client-ui/src/store/browser-turn-approval.ts) | 修改 | 55 |
| [src/store/browser-turn-progress.ts](packages/harness/client-ui/src/store/browser-turn-progress.ts) | 修改 | 55 |
| [src/store/expert-result.ts](packages/harness/client-ui/src/store/expert-result.ts) | 修改 | 54 |
| [src/store/expert-tabs.ts](packages/harness/client-ui/src/store/expert-tabs.ts) | 修改 | 54 |
| [src/store/expert-turn.ts](packages/harness/client-ui/src/store/expert-turn.ts) | 修改 | 54 |
| [src/store/plugin-directory.ts](packages/harness/client-ui/src/store/plugin-directory.ts) | 新增 | 53、54 |
| [src/store/task-detail.ts](packages/harness/client-ui/src/store/task-detail.ts) | 修改 | 55 |
| [src/store/task-progress.ts](packages/harness/client-ui/src/store/task-progress.ts) | 修改 | 55 |
| [src/store/thread-turn-delegation.ts](packages/harness/client-ui/src/store/thread-turn-delegation.ts) | 修改 | 55 |
| [src/store/turn-interrupt.ts](packages/harness/client-ui/src/store/turn-interrupt.ts) | 修改 | 55 |
| [src/views/BrowserAdmissionActions.tsx](packages/harness/client-ui/src/views/BrowserAdmissionActions.tsx) | 修改 | 55 |
| [src/views/BrowserOutlinePanel.tsx](packages/harness/client-ui/src/views/BrowserOutlinePanel.tsx) | 新增 | 55 |
| [src/views/BrowserTurnApprovalPanel.tsx](packages/harness/client-ui/src/views/BrowserTurnApprovalPanel.tsx) | 修改 | 55 |
| [src/views/BrowserTurnDelegationPanel.tsx](packages/harness/client-ui/src/views/BrowserTurnDelegationPanel.tsx) | 修改 | 55 |
| [src/views/BrowserTurnProgress.tsx](packages/harness/client-ui/src/views/BrowserTurnProgress.tsx) | 修改 | 55 |
| [src/views/BrowserTurnSubmitPanel.tsx](packages/harness/client-ui/src/views/BrowserTurnSubmitPanel.tsx) | 修改 | 55 |
| [src/views/ExpertPresentationPanel.tsx](packages/harness/client-ui/src/views/ExpertPresentationPanel.tsx) | 新增 | 54 |
| [src/views/ExpertResultPanel.tsx](packages/harness/client-ui/src/views/ExpertResultPanel.tsx) | 修改 | 54 |
| [src/views/ExpertRiskButton.tsx](packages/harness/client-ui/src/views/ExpertRiskButton.tsx) | 修改 | 53、54 |
| [src/views/ExpertTabs.tsx](packages/harness/client-ui/src/views/ExpertTabs.tsx) | 修改 | 54 |
| [src/views/PluginControls.tsx](packages/harness/client-ui/src/views/PluginControls.tsx) | 新增 | 53、55 |
| [src/views/PluginInventoryPanel.tsx](packages/harness/client-ui/src/views/PluginInventoryPanel.tsx) | 新增 | 53、54 |
| [src/views/ServiceCatalogPanel.tsx](packages/harness/client-ui/src/views/ServiceCatalogPanel.tsx) | 修改 | 53 |
| [src/views/ThreadTurnPanel.tsx](packages/harness/client-ui/src/views/ThreadTurnPanel.tsx) | 修改 | 55 |
| [src/views/TurnInterruptPanel.tsx](packages/harness/client-ui/src/views/TurnInterruptPanel.tsx) | 修改 | 55 |
| [src/views/useExpertDialogFocus.ts](packages/harness/client-ui/src/views/useExpertDialogFocus.ts) | 修改 | 53、55 |
| [tests/browser-outline.test.tsx](packages/harness/client-ui/tests/browser-outline.test.tsx) | 新增 | 55 |
| [tests/expert-presentation.test.tsx](packages/harness/client-ui/tests/expert-presentation.test.tsx) | 新增 | 54、55 |
| [tests/plugin-directory.test.tsx](packages/harness/client-ui/tests/plugin-directory.test.tsx) | 新增 | 53 |
| [tests/plugin-runtime.test.tsx](packages/harness/client-ui/tests/plugin-runtime.test.tsx) | 新增 | 54 |

### packages/harness/cordis（1）

| 相对文件 | 类型 | 片次 |
| --- | --- | --- |
| [README.md](packages/harness/cordis/README.md) | 修改 | 53 |

### packages/harness/core-api（6）

| 相对文件 | 类型 | 片次 |
| --- | --- | --- |
| [README.md](packages/harness/core-api/README.md) | 修改 | 53、55 |
| [package.json](packages/harness/core-api/package.json) | 修改 | 53 |
| [src/configuration-data.ts](packages/harness/core-api/src/configuration-data.ts) | 修改 | 55 |
| [src/configuration.ts](packages/harness/core-api/src/configuration.ts) | 修改 | 55 |
| [src/ports/persistence.ts](packages/harness/core-api/src/ports/persistence.ts) | 修改 | 53 |
| [src/ports/plugin-settings.ts](packages/harness/core-api/src/ports/plugin-settings.ts) | 新增 | 53 |

### packages/harness/core（7）

| 相对文件 | 类型 | 片次 |
| --- | --- | --- |
| [README.md](packages/harness/core/README.md) | 修改 | 53、54、55 |
| [src/access/admission-resolver.ts](packages/harness/core/src/access/admission-resolver.ts) | 修改 | 55 |
| [src/access/caller-access.ts](packages/harness/core/src/access/caller-access.ts) | 修改 | 53、54、55 |
| [src/access/service-boundary.ts](packages/harness/core/src/access/service-boundary.ts) | 修改 | 53、54、55 |
| [src/runtime/turn-admission.ts](packages/harness/core/src/runtime/turn-admission.ts) | 修改 | 55 |
| [src/runtime/turn-controller.ts](packages/harness/core/src/runtime/turn-controller.ts) | 修改 | 55 |
| [tests/access/caller-access.test.ts](packages/harness/core/tests/access/caller-access.test.ts) | 修改 | 53、54、55 |

### packages/harness/protocol（13）

| 相对文件 | 类型 | 片次 |
| --- | --- | --- |
| [README.md](packages/harness/protocol/README.md) | 修改 | 53、54、55 |
| [package.json](packages/harness/protocol/package.json) | 修改 | 54 |
| [src/app/browser-read.ts](packages/harness/protocol/src/app/browser-read.ts) | 新增 | 55 |
| [src/app/browser-turn.ts](packages/harness/protocol/src/app/browser-turn.ts) | 修改 | 55 |
| [src/app/methods.ts](packages/harness/protocol/src/app/methods.ts) | 修改 | 53、54、55 |
| [src/app/plugins.ts](packages/harness/protocol/src/app/plugins.ts) | 修改 | 53、54、55 |
| [src/app/schema.ts](packages/harness/protocol/src/app/schema.ts) | 修改 | 53、54、55 |
| [src/app/ui-contributions.ts](packages/harness/protocol/src/app/ui-contributions.ts) | 新增 | 54 |
| [tests/app/fixtures/browser-turn.ts](packages/harness/protocol/tests/app/fixtures/browser-turn.ts) | 修改 | 55 |
| [tests/app/fixtures/plugin-settings.ts](packages/harness/protocol/tests/app/fixtures/plugin-settings.ts) | 新增 | 53、54 |
| [tests/app/methods.test.ts](packages/harness/protocol/tests/app/methods.test.ts) | 修改 | 53、54、55 |
| [tests/app/plugins.test.ts](packages/harness/protocol/tests/app/plugins.test.ts) | 修改 | 53 |
| [tests/app/schema.test.ts](packages/harness/protocol/tests/app/schema.test.ts) | 修改 | 53、55 |

### packages/harness/storage（29）

| 相对文件 | 类型 | 片次 |
| --- | --- | --- |
| [README.md](packages/harness/storage/README.md) | 修改 | 53、54、55、联合 |
| [src/api.ts](packages/harness/storage/src/api.ts) | 修改 | 53 |
| [src/migrations/0029-plugin-settings.sql](packages/harness/storage/src/migrations/0029-plugin-settings.sql) | 新增 | 53 |
| [src/migrations/manifest.ts](packages/harness/storage/src/migrations/manifest.ts) | 修改 | 53 |
| [src/sqlite/access-scope.ts](packages/harness/storage/src/sqlite/access-scope.ts) | 修改 | 53 |
| [src/sqlite/repositories/admission-repository.ts](packages/harness/storage/src/sqlite/repositories/admission-repository.ts) | 修改 | 55 |
| [src/sqlite/repositories/plugin-settings-repository.ts](packages/harness/storage/src/sqlite/repositories/plugin-settings-repository.ts) | 新增 | 53、54 |
| [src/sqlite/repository-views.ts](packages/harness/storage/src/sqlite/repository-views.ts) | 修改 | 53 |
| [tests/acceptance/sidebar-browser-plugin.ts](packages/harness/storage/tests/acceptance/sidebar-browser-plugin.ts) | 新增 | 55 |
| [tests/acceptance/sidebar-client-plugins.ts](packages/harness/storage/tests/acceptance/sidebar-client-plugins.ts) | 新增 | 54 |
| [tests/acceptance/sidebar-expert-registration.ts](packages/harness/storage/tests/acceptance/sidebar-expert-registration.ts) | 修改 | 54 |
| [tests/acceptance/sidebar-expert-turn.ts](packages/harness/storage/tests/acceptance/sidebar-expert-turn.ts) | 修改 | 54 |
| [tests/acceptance/sidebar-plugins.ts](packages/harness/storage/tests/acceptance/sidebar-plugins.ts) | 新增 | 53、54、联合 |
| [tests/acceptance/sidebar-service-catalog.ts](packages/harness/storage/tests/acceptance/sidebar-service-catalog.ts) | 修改 | 55 |
| [tests/acceptance/verify-chromium-native-ipc.ts](packages/harness/storage/tests/acceptance/verify-chromium-native-ipc.ts) | 修改 | 55、联合 |
| [tests/acceptance/verify-native-host-product.ts](packages/harness/storage/tests/acceptance/verify-native-host-product.ts) | 修改 | 53、54、55、联合 |
| [tests/fixtures/browser-turn-evidence.ts](packages/harness/storage/tests/fixtures/browser-turn-evidence.ts) | 修改 | 55 |
| [tests/fixtures/native-expert-host.ts](packages/harness/storage/tests/fixtures/native-expert-host.ts) | 修改 | 55 |
| [tests/fixtures/native-plugins.ts](packages/harness/storage/tests/fixtures/native-plugins.ts) | 新增 | 53 |
| [tests/fixtures/plugin-crash-child.ts](packages/harness/storage/tests/fixtures/plugin-crash-child.ts) | 新增 | 53 |
| [tests/fixtures/wire-client.ts](packages/harness/storage/tests/fixtures/wire-client.ts) | 修改 | 55 |
| [tests/integration/diagnostics-read-sqlite.test.ts](packages/harness/storage/tests/integration/diagnostics-read-sqlite.test.ts) | 修改 | 53 |
| [tests/integration/expert-catalog-sqlite.test.ts](packages/harness/storage/tests/integration/expert-catalog-sqlite.test.ts) | 修改 | 54 |
| [tests/integration/expert-presentation-sqlite.test.ts](packages/harness/storage/tests/integration/expert-presentation-sqlite.test.ts) | 新增 | 54 |
| [tests/integration/native-browser-plugin-sqlite.test.ts](packages/harness/storage/tests/integration/native-browser-plugin-sqlite.test.ts) | 新增 | 55 |
| [tests/integration/native-diagnostics-sqlite.test.ts](packages/harness/storage/tests/integration/native-diagnostics-sqlite.test.ts) | 修改 | 53、联合 |
| [tests/integration/native-plugin-lifecycle-sqlite.test.ts](packages/harness/storage/tests/integration/native-plugin-lifecycle-sqlite.test.ts) | 新增 | 53、联合 |
| [tests/integration/plugin-catalog-sqlite.test.ts](packages/harness/storage/tests/integration/plugin-catalog-sqlite.test.ts) | 修改 | 53 |
| [tests/migrations.test.ts](packages/harness/storage/tests/migrations.test.ts) | 修改 | 53 |

### vendor/deepseek-harness（2）

| 相对文件 | 类型 | 片次 |
| --- | --- | --- |
| [README.md](vendor/deepseek-harness/README.md) | 修改 | 53、54、55、联合 |
| [UPSTREAM.json](vendor/deepseek-harness/UPSTREAM.json) | 修改 | 53、54、55、联合 |
