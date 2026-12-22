# Harness 使用的 DeepSeek 源码

## PR‑16 复用核对

[阶段 F](../../GensideAI_Native_Harness_PR16_Stage_F_Acceptance.md#source-verification)沿用既有 SlotCore、Notifier、交互控件、正文及配套样式。`client-ui-thread-directory` 和 `client-ui-risk-confirmation` 的本地适配共用焦点循环，原 Modal、RiskConfirmation 和样式保持原字节。`native-client-plugin-presentation` 与 `native-browser-page-outline` 增补运行时专家发现、双向旧端及组件抛错时的授权验证。`client-ui-native-diagnostics` 增补原分块摘要与磁盘文件比对。详细文件、来源和用例见 [UPSTREAM.json](UPSTREAM.json)。

按源仓 Windows 工作树文件计算登记哈希。原树测试、映射到本地迁入模块的同组测试、实际 WXT 和签名探针分开计数。Codex 的 Rust 实现用于比较请求归属、审批重放、分页和插件有效配置。

## 可信 Browser 只读提纲

[登记](UPSTREAM.json) `native-browser-page-outline` 继续使用原 SlotCore、Notifier、MessageText、DisclosureRow、StateDot、Button、Pill 和样式。提取工具目录与真实派发分离、按原调用标识组织结果、视图撤销和重连补查的行为。Browser 资源租约、原注册证明、手势和 AX 核验由本地实现，保留原安全边界。Codex Rust 只作行为对照。

## Client 插件与原专家展示绑定

[登记](UPSTREAM.json) `native-client-plugin-presentation` 复用原 SlotCore、Notifier 和随包组件与样式。提取 scoped-slots 的注册归属、WorkspaceManager 的串行补读和 Connection 的重连重核。以已装模块表、原注册、专家版本、固定 key 和 Schema 取交集。动态 Runner 不进入产品。Codex 仅作本地目录及过期响应行为对照。

[联合验收](../../GensideAI_Native_Harness_PR16_Stage_E_Acceptance.md)核对旧端兼容、不可核验清单、升级路径与两种装配。启动策略区分和迁移夹具属于本地适配，复用原登记的生命周期和界面文件，无新增上游副本。

## 可信插件目录与 Host 启停

[登记](UPSTREAM.json) `native-trusted-plugin-lifecycle` 沿用 SlotCore、Notifier、Input、Button、Pill、StateDot、DisclosureRow、Modal、RiskConfirmation 与样式。按 `PluginInventoryGateway.list` 和 `PluginInventorySettingsTab` 提取实际就绪、筛选、失效与刷新逻辑。以公开名称和插件标识代替模块路径。Boot 激活与 Cordis Fiber 清理只供生命周期对照，未引入动态加载器。Codex 仅参考有效配置变更、身份筛选和页面恢复。

## Client UI 的 SlotCore

固定提交 `47f943859bef60e4160492346772ded9b24f765a`。保留 [MIT 许可证](LICENSE) 和 [ui-slots/src](packages/client/ui-slots/src) 的 `index.ts`、`store.ts`、`renderer.ts` 三份原文件。私有工作区 `@deepseek-ai/dsh-client-ui-slots` 只导出根入口，运行时无外部依赖。React 只用于类型检查。原包的 invariant 入口及其 Cordis、invariants peer 不在这个闭包中。

更新时从同一提交复制这三个文件，核对相对导入闭包与许可，保留本地窄入口。在上游 Vitest 中将包名解析到这里的 `src/index.ts`，运行 `core.client.spec.ts` 和 `dynamic-keys.client.spec.ts`。再运行 [本项目的 Client UI 验收](../../packages/harness/client-ui/README.md#验证)。文件哈希和适配差异见 [UPSTREAM.json](UPSTREAM.json) 的 `client-ui-slot-core` 和 `client-ui-sidebar-header`。

## Client UI 的 Notifier

2026-12-15 PR-16 第二片从同一提交原样迁入 [notifier.ts](packages/client/runtime/src/client/sessions/notifier.ts)，使用已有的 [MIT 许可证](LICENSE)。私有包只开放 `@deepseek-ai/dsh-client-runtime/notifier`，不引入完整 runtime。更新时按 [UPSTREAM.json](UPSTREAM.json) 的 `client-ui-workspace-notifier` 核对文件哈希，将上游 Vitest 的 `../src/client/sessions/notifier.ts` 导入解析到本仓库副本，运行原始 `notifier.client.spec.ts` 和 [本地状态源及 React 验收](../../packages/harness/client-ui/README.md#验证)。其余会话、React 绑定和 Codex 线程归属的复用边界见 `client-ui-workspace-progress`。

## Client UI 的 StateDot

2026-12-15 PR-16 第三片从同一提交原样迁入 [StateDot.tsx](packages/client/ui-primitives/src/StateDot.tsx)、[样式](packages/client/ui-primitives/src/StateDot.module.css) 和 [CSS Modules 类型声明](packages/client/ui-primitives/src/css-modules.d.ts)，保留 [MIT 许可证](LICENSE)。[私有包](packages/client/ui-primitives/package.json) 通过 `@deepseek-ai/dsh-client-ui-primitives/state-dot` 提供状态点。原包依赖 React 18，当前组件使用扩展的 React 19 与 clsx。无需上游其余 primitives、工作台或主题包。四个颜色变量由[侧栏样式](../../apps/app/entrypoints/sidepanel/sidepanel.css)局部提供，状态文本由[本项目视图](../../packages/harness/client-ui/src/views/BrowserTurnProgress.tsx)提供。

更新时按 [UPSTREAM.json](UPSTREAM.json) 的 `client-ui-state-dot` 逐个核对源文件和许可哈希。将上游原始 `state-dot.client.spec.tsx` 中的包入口解析到迁入副本，运行 7 项用例。再运行 [Client UI、生产扩展和签名侧栏验证](../../packages/harness/client-ui/README.md#验证)。`client-ui-browser-progress` 记录待审批展示规则和 Codex 线程归属的适配依据。状态源与工作区共用原样保留的 Notifier。

## Client UI 的 MessageText

2026-12-15 PR-16 第五片的[工作区结果面板](../../packages/harness/client-ui/src/views/WorkspaceReadPreviewPanel.tsx)继续通过原包入口使用 MessageText 和配套 CSS。两份文件与同一上游提交逐字节一致。工作区结果只有 UTF-8 字节前缀，不具备 `ReadBlock` 需要的完整行数。字节提示和撤权清除由项目面板处理。来源与验证见 `client-ui-workspace-preview` 和[签名预览验收](../../packages/harness/storage/README.md#workspace-sidebar-progress)。

2026-12-15 PR-16 第四片从同一提交逐字节迁入 [MessageText.tsx](packages/client/ui-primitives/src/markdown/MessageText.tsx) 和 [MessageText.module.css](packages/client/ui-primitives/src/markdown/MessageText.module.css)。沿用 MIT 许可、CSS Modules 类型声明和 React 19，在现有私有包增加 `@deepseek-ai/dsh-client-ui-primitives/message-text`。上游用此组件显示字面文本。本项目的[网页摘要面板](../../packages/harness/client-ui/src/views/BrowserTurnSummaryPanel.tsx)只将 Host 核准的字符串交给它，换行和断词沿用原样式，外层负责限高与滚动。无需上游 Markdown、图像、语言环境或图标依赖。

更新时按 [UPSTREAM.json](UPSTREAM.json) 的 `client-ui-message-text` 核对两个文件的 SHA-256。将上游 Vitest 中的包入口解析到本地 `MessageText.tsx`，运行 `markdown.client.spec.tsx -t MessageText`。再核对[正文面板回归](../../packages/harness/client-ui/tests/browser-turn-summary.test.tsx)和[签名侧栏实测](../../packages/harness/storage/README.md#browser-sidebar-progress)。原任务校验、DeepSeek 会话末条消息选择与 Codex 线程路由的适配依据见 `client-ui-browser-summary`。

## Client UI 的 Button、审批与停止交互

2026-12-16 PR-16 第六片从同一提交原样迁入 [Button.tsx](packages/client/ui-primitives/src/Button.tsx) 和 [Button.module.css](packages/client/ui-primitives/src/Button.module.css)。保留 [MIT 许可](LICENSE)、现有 CSS Modules 声明、clsx 和 React 19。通过[私有包](packages/client/ui-primitives/package.json)的 `@deepseek-ai/dsh-client-ui-primitives/button` 导出。[侧栏](../../apps/app/entrypoints/sidepanel/sidepanel.css)在审批和工作区取消区域绑定实际使用的配色变量、焦点和布局。

[网页摘要审批面板](../../packages/harness/client-ui/src/views/BrowserTurnApprovalPanel.tsx)提取上游 `ApprovalPanel` 按请求重挂、详情滚动与答复防重交互。上游 `PendingApproval.answer` 和替换输入框的注册方式依赖其 Session 与 Mux 协议。本项目保留 Shell 输入区、签名连接和 Host 持久回执。Codex Rust TUI 的线程路由与结清请求按行为对照。

更新时按 [UPSTREAM.json](UPSTREAM.json) 的 `client-ui-button` 和 `client-ui-browser-approval` 核对提交与哈希。将 Vitest 中 `atoms.client.spec.tsx` 的 Button 导入解析到迁入副本，运行 `-t Button` 三项原测试，再执行[本地状态与 React 测试](../../packages/harness/client-ui/README.md#验证)及[签名审批验收](../../packages/harness/storage/README.md#browser-sidebar-progress)。

2026-12-16 PR-16 第七片沿用上面的 Button、样式和 [Notifier](packages/client/runtime/src/client/sessions/notifier.ts)。[工作区控制面板](../../packages/harness/client-ui/src/views/WorkspaceTaskInterruptPanel.tsx)提取同一提交 `InputBar` 的独立停止键、图标、禁用及保留输入焦点的交互。上游 `Session.cancel` 使用会话或子 Agent 地址，本项目绑定已接纳的工作区 Turn。Codex Rust 的同一 Turn 防重和按目标清理只作行为对照。详见 `client-ui-workspace-interrupt`。复测时对 `notifier.client.spec.ts` 使用上游默认 Node 环境，Button 用例沿用源文件的 jsdom 声明。

2026-12-17 PR-16 第十三片在[共用停止面板](../../packages/harness/client-ui/src/views/TurnInterruptPanel.tsx)和[独立状态源](../../packages/harness/client-ui/src/store/turn-interrupt.ts)继续原样复用 Button、Button.module.css 和 Notifier。工作区读取保留既有入口。网页摘要使用独立的原根任务控制，复用第七片从 `InputBar` 提取的按钮、图标、禁用和鼠标焦点保持。上游 `Session.cancel` 依赖会话运行时并能直接寻址子 Agent。本项目只向已核验的原根提交取消，子委派由 Host 监督。

更新时按 [client-ui-browser-interrupt](UPSTREAM.json) 核对 DeepSeek、Codex 的来源哈希及目标文件。用上游的 InputBar、apply、Session、Notifier 和 atoms 用例验证原行为，再让通知器和组件测试解析到迁入的文件。Codex 仅对照按 Turn 防重和终态清理。目标发生变化时保留原身份，不采纳自动改投其他活跃 Turn 的逻辑。

## Client UI 的委派详情

2026-12-18 PR-16 第十四片从 DeepSeek Harness `47f943859bef60e4160492346772ded9b24f765a` 原样迁入 [DisclosureRow](packages/client/ui-primitives/src/DisclosureRow.tsx)、[配套 CSS](packages/client/ui-primitives/src/DisclosureRow.module.css)和 [IconProps](packages/client/ui-primitives/src/icons/props.ts)。[图标入口](packages/client/ui-primitives/src/icons/index.tsx)只保留原 `IconChevronDownOutline14` 和类型导入。通过仓内包的 `./disclosure-row` 导出，沿用已有许可、React、clsx 和 CSS Modules。

[委派详情](../../packages/harness/client-ui/src/views/BrowserTurnDelegationPanel.tsx)提取 ToolRow 的受控展开、整行与键盘切换、状态展示。上游工具模型、参数和结果卡依赖其会话及工具上下文。本项目只展示 Host 签名投影，支持手动刷新与提交后自动核对，沿用 StateDot、Button、MessageText、Notifier 和 SlotCore。Codex `67f0994b532b8740f14b5b738af7b7b2a915b1d6` 的 Rust TUI 仅对照父子任务归属与分离展示，不接入活跃线程路由。

更新时按 [UPSTREAM.json](UPSTREAM.json) 的 `client-ui-disclosure-row` 和 `client-ui-browser-delegation` 核对提交、文件 SHA-256、原样副本及箭头提取范围。运行上游 atoms、tool-row、notifier、core 和 dynamic-keys 五组客户端测试，再映射仓内副本复跑。用[本地用例](../../packages/harness/client-ui/tests/browser-turn-delegation.test.tsx)和[签名侧栏](../../packages/harness/storage/README.md#browser-sidebar-delegation)验证适配差异。

## Client UI 的委派观察

2026-12-18 PR-16 第十五片沿用上一节的 DisclosureRow、StateDot、Button、MessageText、配套样式、Notifier、SlotCore 和原箭头。来源仍为 DeepSeek Harness `47f943859bef60e4160492346772ded9b24f765a`。没有新增 vendor 运行依赖。

[共享观察适配器](../../apps/app/lib/browseros/harness-browser-turn-watch.ts)原样提取 `connection.ts` 的可取消 `sleep`，按 ConnectionController 默认参数计算带抖动的退避时间。适配 Session 的 `resync`、`doOpen`，按连接代次隔离旧响应，先订阅再读基线，对读取期间的新提示再查一次。上游使用 `host.describe`、多路流、会话历史与待答复请求重放。本项目只通过原 Host、Profile 和主体核验后的签名连接补读原根委派。第十六片将每次展开的连接改为一次查看内共用，每次查看最多自动重连三次。恢复时只读原任务。

Codex `67f0994b532b8740f14b5b738af7b7b2a915b1d6` 仅对照父线程归属、换代后旧通道隔离、重新建立视图和重连耗尽。Rust TUI 的缓冲区与活动线程切换不属于签名只读协议。

按 [client-ui-browser-delegation-watch](UPSTREAM.json) 核对文件 SHA-256、差异和用例。运行 Session、Connection、ToolRow、atoms、Notifier、SlotCore 与动态 key 七组原测试，再映射已迁入的组件、Notifier 和 SlotCore 复跑。用[本项目扩展用例](../../apps/app/lib/browseros/harness-browser-delegation-watch.test.ts)和[签名侧栏](../../packages/harness/storage/README.md#browser-sidebar-delegation)验证适配行为。

## Client UI 的原根进度观察

2026-12-18 PR-16 第十六片沿用 [client-ui-browser-delegation-watch](UPSTREAM.json) 的来源和固定版本。原样复用 DisclosureRow、StateDot、Button、MessageText、配套样式、Notifier 与 SlotCore。沿用原下箭头和可中止等待函数。无新增 vendor 依赖。

[共享观察](../../apps/app/lib/browseros/harness-browser-turn-watch.ts)保留 ConnectionController 的代次隔离、退避与取消，按 Session 的 `resync`、`doOpen`、`acceptLiveEvent` 和 `repairGap` 处理重连与首读期间的变化。本项目的通知没有事件序号或审批事实。根与委派分别合并唤醒，通过各自受限的签名读取和持久水位核对。沿用 Codex 的线程归属与重新建立事件通道行为对照。Rust TUI 和上游会话历史、双流运行时均未引入。

[client-ui-browser-turn-watch](UPSTREAM.json) 记录来源提交、SHA-256、保留和提取范围及测试映射。[共享观察回归](../../apps/app/lib/browseros/harness-browser-turn-watch.test.ts) · [React 交互](../../packages/harness/client-ui/tests/browser-turn-delegation.test.tsx) · [签名侧栏](../../packages/harness/storage/README.md#browser-sidebar-progress)

## Client UI 的智能体与专家目录

2026-12-19 PR-16 第十七片在 [UPSTREAM.json](UPSTREAM.json) 的 `client-ui-pill` 和 `client-ui-agent-list` 登记提交、文件摘要、依赖和验证。原样迁入 [Pill.tsx](packages/client/ui-primitives/src/Pill.tsx) 和 [Pill.module.css](packages/client/ui-primitives/src/Pill.module.css)，沿用 MIT 许可、React 和 clsx，通过私有包 `./pill` 入口消费。DisclosureRow、原箭头、Button、MessageText、Notifier 与 SlotCore 沿用原记录。

[选择面板](../../packages/harness/client-ui/src/views/AgentListPanel.tsx) 与[状态源](../../packages/harness/client-ui/src/store/agent-list.ts) 提取 PresetMenu、AgentPresetSeat、AgentPresetSeatController 的展示、显式选择与过期结果处理。上游的会话预设切换和写入 API 依赖其会话运行时。本项目只在本次展开中选择，刷新按本地授权和专家版本核对。Codex 的 Rust TUI 仅参考根入口筛选和选择失效处理，能力读取沿用本项目签名 Client。

原树和指向迁入文件的同一组 Vitest 均覆盖选择组件、基础组件、SlotCore、Notifier 和 ToolRow。另用[本地 React 测试](../../packages/harness/client-ui/tests/agent-list.test.tsx)及[签名侧栏](../../packages/harness/storage/README.md#sidebar-agent-list)验证同名专家隔离、重挂和打开原表单。

## Native Host 的 Profile 专家发现

2026-12-19 PR-16 第十八片在 [UPSTREAM.json](UPSTREAM.json) 的 `native-product-expert-directory` 登记本次引用的提交、SHA-256、提取范围和验证。沿用上一片的选择面板、Pill、DisclosureRow、Button、MessageText、配套样式、Notifier 与 SlotCore。没有改动迁入的源码。

[启动配置](../../apps/server/src/harness/native-product-expert-config.ts)提取 DeepSeek `profile.ts` 在启动时检查受信清单、固定实际配置的做法。凭据沿用已迁入的启动环境快照与本项目的按用途授权。[发现生命周期](../../apps/server/src/harness/native-product-experts.ts)提取 `connection.ts` 的首次启动、故障隔离、代次检查和销毁时等待在途工作。上游使用 Cordis 插件、MCP 连接和工具注册，本项目按原生身份协商启动一次 A2A 发现，复用 Boot 的停止屏障。Codex 的 Rust 模型目录和 MCP 目录仅用于对照授权快照与可用目录的发布时机。

上游 Profile、Connection、启动环境和凭据测试与[本地配置测试](../../apps/server/tests/harness/native-product-expert-config.test.ts)、[发现测试](../../apps/server/tests/harness/native-product-experts.test.ts)、[双装配及签名 Chromium](../../packages/harness/storage/README.md#native-product-experts)分别验证来源行为与必要差异。UI 复验同时在原树和映射至迁入源码的环境中运行。

## Client UI 的启动发现同步

2026-12-19 PR-16 第十九片在 [UPSTREAM.json](UPSTREAM.json) 的 `client-ui-agent-list-watch` 登记来源提交、文件 SHA-256、符号、差异和验收。继续原样使用 Pill、DisclosureRow、Button、MessageText、StateDot、Input、CSS、Notifier 和 SlotCore，沿用原箭头提取片段与 MIT 许可。

[侧栏观察](../../apps/app/lib/browseros/harness-agent-list-watch.ts)提取 DeepSeek Harness 的 `WorkspaceManager.refresh`、`handleHostEnvelope`、`handleConnected` 对在途快照和重连的处理，以及 `Session.resync`、`doOpen` 对旧代响应的隔离。上游使用完整 Workspace 变更、Host 流和会话重放。第十九片在每代 Host 观察一批启动发现，先绑定签名观察，再读目录，暂存在途结束提示后按原连接重新核权。跨代只保留用于核对的选择键和身份，旧条目不再展示。

第十五片从 `ConnectionController` 提取的可取消等待和退避计算移入[共享订阅模块](../../apps/app/lib/browseros/harness-subscription.ts)，供原根进度和目录使用。仅已握手的连接断开后自动重取票。Codex 的 Rust MCP 启动状态和模型目录只用于对照旧轮次隔离、就绪后权限复核与运行中任务互不影响。

DeepSeek 原树和映射到迁入 UI 的环境各运行 17 个测试文件。另核对 19 个原样文件与两个图标片段。[适配器](../../apps/app/lib/browseros/harness-agent-list-watch.test.ts)、[状态与面板](../../packages/harness/client-ui/tests/agent-list.test.tsx)、[双装配及签名侧栏](../../packages/harness/storage/README.md#native-product-experts)覆盖原协议差异和资源释放。

## Client UI 的显式重新发现

2026-12-19 PR-16 第二十片在 [UPSTREAM.json](UPSTREAM.json) 的 `client-ui-expert-refresh` 登记来源、差异和验证。复用原组件、CSS Modules、Notifier 与 SlotCore。沿用 [WorkspaceManager 的在途保护](../../packages/harness/client-ui/src/store/agent-list.ts)和 [Session、Connection 的重连补读](../../apps/app/lib/browseros/harness-agent-list-watch.ts)。[扩展适配器](../../apps/app/lib/browseros/harness-agent-refresh.ts)只发送一次显式请求，按前驱、回执与当前批次核对，跨面板只广播失效前驱。上游工作区增量不包含本产品的签名身份和发现批次，不能直接套用。

DeepSeek `registerConfigurableProviders` 对照整批校验后替换的语义。Codex Rust 的 MCP 刷新、失效策略拒绝和工具目录发布用于核对权限与版本归属。本项目沿用 [ExpertCatalog.refresh](../../packages/harness/experts/src/registry/catalog.ts)、Host 配置、A2A 发现和临时凭据。没有引入两个上游的运行时或依赖。

在第十九片测试集合上增加 `packages/llm/llm/tests/topology.spec.ts`。原树与映射到本地组件各通过 18 个文件 405 项测试。复核 19 个原样文件及折叠箭头片段。[Windows 签名侧栏](../../packages/harness/storage/tests/acceptance/sidebar-expert-refresh.ts)验证并发重试、断开、换版与重挂。

## Client UI 的专家禁用与重新启用

2026-12-19 PR-16 第二十一片在 [UPSTREAM.json](UPSTREAM.json) 的 `client-ui-expert-settings` 登记原提交、SHA-256、涉及文件和验证。沿用第二十片的 SlotCore、Notifier、Button、Pill、DisclosureRow、MessageText 与配套 CSS Modules。迁入源码和包导出保持原样。

[目录状态](../../packages/harness/client-ui/src/store/agent-list.ts)提取 DeepSeek `WorkspaceManager.refresh`、`handleConnected`、`upsert`、`remove` 的在途保护、重连重读和旧结果隔离。[管理视图](../../packages/harness/client-ui/src/views/ExpertSettingsPanel.tsx)提取 `PluginInventorySettingsTab` 的行标识、配置与运行状态分开呈现、过期加载丢弃及选择清理。上游库存页按插件 Fiber 展示只读状态，无法提供本项目的 A2A 启停与配置版本核对。这里沿用原签名连接、[启停命令](../../apps/app/lib/browseros/harness-agent-settings.ts)和 SQLite 条件写入。未迁入工作区增量、插件库存服务、样式或翻译依赖。

Codex 的 `can_toggle_plugin`、`set_plugin_enabled`、`PluginEnabledSet` 和配置写入测试用于核对可操作范围、原对象归属和并发状态。其 Rust 异步写入使用通用配置路径。本项目仅接受可信清单内的原配置，同前驱变更冲突时重新核对。

在第二十片的测试集合上增加 `ui-settings-plugin-inventory/tests` 下三份测试。原树和映射迁入模块后各通过 21 个文件 413 项测试，测试身份逐项一致。复核 19 个原样文件和折叠箭头片段。另以[签名双页](../../packages/harness/storage/tests/acceptance/sidebar-expert-refresh.ts)和[原 Profile 重启](../../packages/harness/storage/tests/acceptance/verify-chromium-native-ipc.ts)验证实际行为。

## 普通原生对话的模型与预设

[登记](UPSTREAM.json) `client-ui-native-chat-presets` 引用已迁入的基础控件、Notifier、SlotCore 和样式。提取 ModelSelect 的可选组合与失效提示、AgentPresetSeat 的暂存和消费、ProviderEditor 的版本校验。Host 发布精确组合，省去会话级直接切换、任意 Provider 编辑和 YAML 装配。Codex 模型列表和默认值测试用于核对请求归属。

2026-12-21 PR-16 第四十六片 核对 24 份原样文件，13 套原树与映射测试各 363 项。 [实施与验证](../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-chat-presets)

## 原生技能查看与原文件授权

`client-ui-native-skill-directory` 沿用原组件、样式和 Notifier 登记。提取 SkillRow 的名称、状态和结果阅读，参考文件系统监听、工具技能目录与 Codex 技能选择行为。使用本项目的文件身份、授权及分页契约，禁止自动注入对话。

2026-12-21 PR-16 第四十七片 核对 24 个原样文件和两侧各 444 项测试。 [实施与验证](../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-skill-directory)

## 出站 MCP 目录和显式发现

`client-ui-native-mcp-inventory` 沿用 MCP 出站实现与原样 UI 组件。提取上游连接代、串行刷新、注册撤下和状态行语义，适配按批次显式发现、签名核对和公开工具名白名单。Codex 参考连接状态与当前会话归属。

2026-12-21 PR-16 第四十八片 登记 DeepSeek 17 套件原树及映射各 478 项和 Codex 行为参考。 [实施与验证](../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-mcp-inventory)

## Jobs 任务中心

`client-ui-native-jobs` 沿用原样迁入的 24 份源码、样式、声明与许可。只提取 JobListAction 的分段时长、Esc 和焦点恢复。上游按会话聚合和 kill 状态无法取代本项目持久八态、主体隔离和真实退出。Codex ResumePicker 和 AgentsOverview 只作行为对照。

## 工作流执行与节点详情

`client-ui-native-workflow` 登记从 `ui-workflow-run` 提取的 `ManualDisclosure` 和 `StatusDisclosure`。组件交互沿用原实现，传入本地持久节点。保留原始依赖、样式与许可证登记。上游按 Session 展示成员，不作本地运行归属和终态的依据。

## 执行诊断、上下文与签名下载

`client-ui-native-diagnostics` 的适配还包含原生任务与导出确认共用的[应用主题](../../apps/app/styles/harness-expert-dialog.css)。在 Portal 内设置本地标记并归还焦点，保留原样控件，避免标题变化造成遮罩丢失。

`client-ui-native-diagnostics` 对应本次快照。沿用已登记的 24 个原样文件。从 `packages/session-query/session-log-export/src/client/controller.ts` 提取 `downloadUrl`，保留函数实现，适配单次操作与销毁。来源缺失降级、压缩折叠和背压处理参考实际控制器、CompactionItem、contextProvenance 与 ResponseCapacityGate。签名协议不传路径、请求头和私有轨迹。Codex 的只读恢复与历史压缩行为仅作对照。

## 原执行驱动、配置和子委派

`client-ui-native-agent-execution` 沿用已迁入的展示组件、通知及样式。参考 DeepSeek 子执行归属索引、只读说明与 ACP 退出处理以及 Codex AgentsOverview 和 ThreadRouting。项目按原接纳和已核实的直接父子证据显示，不从通用会话树授予访问。

2026-12-22 PR-16 阶段 D 联合核验 58 个 DeepSeek 和 15 个 Codex 不同来源文件，原树与迁入映射按测试文件和名称去重为 21 文件 522 项。[复用与验证](../../GensideAI_Native_Harness_PR16_Stage_D_Acceptance.md#stage-d-reuse)

2026-12-21 PR-16 第五十片 15 个上游套件在原树和迁入映射各通过 435 项，逐项一致。 [实施与验证](../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-jobs)

2026-12-21 PR-16 第五十一片 原树与迁入映射 13 套件各 372 项，24 个原样文件一致。 [实施与验证](../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-workflow)

2026-12-22 PR-16 阶段 F 更新原登记的焦点适配与验证映射，保留既有来源、哈希及许可。

2026-12-22 PR-16 阶段 E 联合 补记清单失效与升级回归，保留全部历史来源。 [验收记录](../../GensideAI_Native_Harness_PR16_Stage_E_Acceptance.md)

2026-12-22 PR-16 第五十五片 新增 55 项 DeepSeek、9 项 Codex 来源与协议、提纲及生命周期验证映射。 [实施与验证](../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-browser-page-outline)

2026-12-22 PR-16 第五十四片 记录 63 个 DeepSeek 与 22 个 Codex 文件哈希、23 套件两种解析各 510 项。 [实施与验证](../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-client-plugins)

2026-12-22 PR-16 第五十三片 登记 57 个 DeepSeek、18 个 Codex 来源文件，19 套件原树及映射各 448 项。 [实施与验证](../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-host-plugins)

2026-12-21 PR-16 第五十二片 登记 44 个 DeepSeek 文件与 4 个 Codex 文件摘要，15 套件原树与映射各 393 项。 [实施与验证](../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-diagnostics)

2026-12-21 PR-16 第四十九片 14 个上游套件原树及映射各通过 406 项，Windows 均有一项上游 Unix 目录权限条件不适用。 [实施与验证](../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-agent-execution)

## 模型及能力服务联合复核

2026-12-21 [阶段 C](../../GensideAI_Native_Harness_PR16_Stage_C_Acceptance.md)沿用 24 份已登记的原样文件，四条记录分别列出上游提交、源码与测试 SHA-256、复用符号、当前落点及验证映射。技能与 MCP 在本地提取 `createServiceDirectory`，将连续的目录失效提示合并为在途请求之后的一次复核。原始上游模块和样式未改动。原树和迁入映射的 ACP 测试各保留上游自带的 1 项 Unix 权限平台条件，Codex Rust 仅作为行为对照。

## 原生普通文本提交

[阶段 B](../../GensideAI_Native_Harness_PR16_Stage_B_Acceptance.md)沿用已登记的 SlotCore、Notifier、Button、Pill、StateDot、DisclosureRow、MessageText、Input 与样式。输入本身采用多行 textarea，提取上游 `InputBar` 的输入法保护和换行交互，保留 `Session.prompt` 的同步忙状态和错误反馈。`SessionManager.create` 与 `Connection` 对照空会话建立和重连代次。WXT 沿用原生目录与正文的签名通道，Host 执行独立授权，不引入上游队列、命令扩展或附件提交。Codex 仅对照纯文本提交、请求归属和重连行为。

2026-12-21 PR-16 第四十二片在 [UPSTREAM.json](UPSTREAM.json) 登记 `client-ui-native-chat-submit`。20 份既有文件逐字节核对。DeepSeek 原树与映射后的 11 个测试文件各通过 339 项同名测试。Codex 源码及测试用于行为对照，未执行 Rust 测试。

## 原生会话详情联合复核

2026-12-21 PR-16 [阶段 A 联合验收](../../GensideAI_Native_Harness_PR16_Stage_A_Acceptance.md)覆盖以下五项登记。复用范围、提交、文件散列和逐项测试见 [UPSTREAM.json](UPSTREAM.json)。本轮没有覆盖迁入源码。固定快照内向前定位、连接上的精确退订、回执当时的状态标注和组件异常后的 Shell 控制均为本项目适配。两次 Vitest 运行分别使用原仓和本项目已迁入的实现，核对用例全名及结果。Codex 仅作本地 Rust 源码与测试对照。

## 原生会话的 Browser 委派详情

2026-12-20 PR-16 第三十七片 在 [UPSTREAM.json](UPSTREAM.json) 登记 `client-ui-thread-delegation`。共享核验包含 24 个与上游字节一致的文件、20 套原仓及迁入映射测试，461 项名称和结果一致。复用第十四片的 DisclosureRow、StateDot、Button、MessageText 和现有父子投影。DeepSeek ToolCallTree 的调用归属、ToolRow 的展开行为及 Codex AgentsOverview 的父子定位用于适配。它们依赖的事件树和私有详情没有进入历史。

## 原生会话委派持续观察与精确释放

2026-12-20 PR-16 第三十八片 在 [UPSTREAM.json](UPSTREAM.json) 登记 `client-ui-thread-delegation-watch`。沿用第十五、三十二和三十七片已经迁入的展示、通知及订阅恢复实现。只提取 Session、Connection 的恢复代次及重读行为。原生目录和委派共享一个签名连接，Host 发放实例标识，收起时按原目标排空交付。

## 原执行定位与网页摘要核对

2026-12-20 PR-16 第三十九片 在 [UPSTREAM.json](UPSTREAM.json) 登记 `client-ui-thread-summary`。沿用已迁入的 MessageText、Button、DisclosureRow、Notifier 和滚动锚点。结合 Session 与 ChatView 的稳定消息身份、Codex 历史翻页界限和选中执行路由，只对已安装窗口定位，独立结果不修改历史。

## 原生会话工作区结果与停止

2026-12-21 PR-16 第四十片 在 [UPSTREAM.json](UPSTREAM.json) 登记 `client-ui-thread-workspace`。沿用原样迁入的 Notifier、MessageText、Button、Pill、DisclosureRow 和配套样式。沿用 Session、Connection 的所有权和断线清除思路。工作区原授权和结算依赖本项目 Host，复用原进度预览、停止面板、会话锁与待核对登记。

## 原生会话的专家回执与可信结果

2026-12-21 PR-16 第四十一片 在 [UPSTREAM.json](UPSTREAM.json) 登记 `client-ui-thread-expert`。沿用已有 Notifier、SlotCore、MessageText、DisclosureRow、StateDot、Pill、Button 与样式，确认弹层仍由原控制器拥有。提取 Session、Connection、ToolCallTree、GenericToolCard 和 scoped-slots 的目标归属、单项挂载和失效恢复行为。只有本地组件看得到受限结果投影，历史中不接受远端组件、脚本或工具权限。上游 Rust 实现仅作行为对照。

## Client UI 的原生会话网页摘要审批

2026-12-20 PR-16 第三十六片在 [UPSTREAM.json](UPSTREAM.json) 登记 `client-ui-thread-approval`。沿用 `client-ui-browser-approval`、`client-ui-thread-interrupt` 和两类观察连接。复核 DeepSeek Harness `47f943859bef60e4160492346772ded9b24f765a` 的 20 个原样文件，含 MIT 许可、Button、Pill、DisclosureRow、StateDot、Notifier、SlotCore、配套样式和历史视图依赖。原树与迁入映射分别执行 14 套测试，374 项名称和结果一致。

沿用 ChatView 的分页锚点做法。历史展开行单独排除易变的审批控件，交由 Chromium 锚定可见正文。[ApprovalFlow](../../packages/harness/client-ui/src/views/ApprovalFlow.tsx)和 [BrowserTurnApprovalPanel](../../packages/harness/client-ui/src/views/BrowserTurnApprovalPanel.tsx)沿用 ApprovalPanel 的请求标识、焦点、可滚动详情和一次性选择。上游 PendingWait 通过 `rpcId` 答复。本项目用签名连接核对原 Browser 接纳和审批四字段，单独记录待核对尝试。Session.resync、SessionManager 的断开与重连处理和 ConnectionController 的连接代次用于区分旧面板操作和重新验证的视图。

Codex `67f0994b532b8740f14b5b738af7b7b2a915b1d6` 的 AppServerRequests、ThreadRouting、PendingInteractiveReplay、ThreadEvents 与相关 Rust 测试只作行为对照。按原会话和请求归属恢复，决议和失效时清理交互。历史投影不恢复写权限。详见[第三十六片](../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-thread-approval)。

## Client UI 的原生会话网页摘要停止

2026-12-20 PR-16 第三十五片在 [UPSTREAM.json](UPSTREAM.json) 以 `client-ui-thread-interrupt` 登记原根执行停止。沿用 `client-ui-browser-interrupt` 与 `client-ui-thread-turn` 的实现和 MIT 许可。复核 DeepSeek Harness `47f943859bef60e4160492346772ded9b24f765a` 的 20 个原样文件，包括 Button、Pill、DisclosureRow、StateDot、Notifier、SlotCore 及样式。14 个套件在原树与迁入模块映射下分别执行，374 个用例的名称与结果一致。

[Shell 停止面板](../../packages/harness/client-ui/src/views/TurnInterruptPanel.tsx)保留 InputBar 独立停止与焦点行为。详情内引用同一行的执行 ID。按 Session 的 `cancel`、`resync` 与 SessionManager 的 `handleDisconnected`、`handleConnected` 分开管理点击、运行状态及重建，沿用 ConnectionController 的连接代次隔离。会话 ID 自身不能证明原 Browser 接纳。[扩展适配器](../../apps/app/lib/browseros/harness-thread-interrupt.ts)借用已认证的本代连接，按原执行和接纳序号复核。Codex AgentsOverview、ThreadRouting、ThreadEvents 及相关 Rust 测试只作行为对照。遇到活动轮次冲突时禁止改投后继任务。详见[第三十五片](../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-thread-interrupt)。

## Client UI 的原根执行状态

2026-12-20 PR-16 第三十四片在 [UPSTREAM.json](UPSTREAM.json) 分别登记 `client-ui-message-chrome` 原样迁入和 `client-ui-thread-turn` 交互适配。从上游 `47f943859bef60e4160492346772ded9b24f765a` 原样迁入 [message-chrome.ts](packages/client/ui-conversation/src/client/chat/message-chrome.ts)，通过[私有包入口](packages/client/ui-conversation/package.json)复用 `formatRunDuration`。沿用原有许可、翻译类型、Notifier、DisclosureRow、StateDot、Button、Pill、SlotCore 与样式。只在本地传入中文时间单位和亚秒显示规则。

[状态源](../../packages/harness/client-ui/src/store/thread-turn.ts)提取 SessionManager、Session 的原执行定位和断线重查。[展示](../../packages/harness/client-ui/src/views/ThreadTurnPanel.tsx)提取 TurnTailNodeView 的尾部归属与可信起止时间。上游空闲状态、会话全量消息和 Codex Rust 事件不能直接证明本项目的原轮结算。使用签名状态白名单，复核原 ID 和水位，独立维护固定历史窗口。来源、哈希、差异和验证见[实施记录](../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-thread-turn)。

## Client UI 的原生根会话目录观察

2026-12-20 PR-16 第三十三片在 [UPSTREAM.json](UPSTREAM.json) 登记 `client-ui-thread-list-watch`。继续通过已迁入的包入口原样使用 Notifier、SlotCore、Input、Button、Pill、StateDot 和配套样式。目录和正文切换沿用历史视图的组件与锚点，未改动 vendor 源文件。核对了含许可证在内的 19 个文件。上游原树与映射到迁入模块的 11 个测试文件各 279 项，逐项名称和结果一致。

提取 SessionManager 的单次在途刷新、待补查合并和 Connection 的连接代次隔离。上游 `mergeOrderedBaseline` 保留原列表顺序，不能直接用于最新活动排序的 SQLite 分页。[目录状态源](../../packages/harness/client-ui/src/store/thread-list.ts)从新首页重建并核验整窗，[连接适配](../../apps/app/lib/browseros/harness-thread-watch-connection.ts)只在原签名身份上换票恢复。Codex 的 ThreadList、ResumePicker 和 PageLoading 仅参考分页归属、过时代次和失败恢复。未引入 Rust、上游传输或额外运行依赖。

## Client UI 的原生会话历史观察

2026-12-20 PR-16 第三十二片在 [UPSTREAM.json](UPSTREAM.json) 登记 `client-ui-thread-history-watch`。沿用已迁入的 SlotCore、Notifier、MessageText、DisclosureRow、StateDot、Button、Pill、Input 和样式，未改动上游副本。原树及映射至迁入文件的 10 个测试文件各通过 219 项。

[历史状态源](../../packages/harness/client-ui/src/store/thread-history.ts)提取 Session 的单次核对、缺口补查和代次隔离。[签名观察](../../apps/app/lib/browseros/harness-thread-history-watch.ts)复用 Connection 退避适配及本项目换票逻辑。[历史面板](../../packages/harness/client-ui/src/views/ThreadHistoryPanel.tsx)沿用 ChatView 锚点，按滚动位置和已安装内容决定是否跟随。只允许公开 Item，不能直接引入上游完整会话事件或复用跨水位的拼接。Codex 的 AppServerSession、HistoryPagination、ThreadEvents 和 TranscriptOverlay 仅对照请求归属、预算、迟到交付和滚动位置，未引入 Rust 依赖。[窗口与重挂](../../packages/harness/client-ui/tests/thread-history.test.tsx) · [签名实测](../../packages/harness/storage/tests/acceptance/sidebar-thread-history.ts)

## Client UI 的原生会话历史正文

2026-12-20 PR-16 第三十一片在 [UPSTREAM.json](UPSTREAM.json) 登记 `client-ui-thread-history`。复核 19 个文件的 SHA-256，沿用既有 MIT 许可、SlotCore、Notifier、Input、Button、Pill、DisclosureRow、StateDot、MessageText、类型和配套样式。DisclosureRow 的图标继续使用已提取的子集。本片未改动迁入源文件。

从 DeepSeek Session 提取读取防重和代次失效处理。从 ChatView 提取[滚动锚点](../../packages/harness/client-ui/src/views/history-scroll.ts)，参考 MessageItem、AssistantNodeView 和 CompactionItem 的分项渲染，接入[七类公开记录](../../packages/harness/client-ui/src/views/ThreadHistoryItem.tsx)。现有协议按创建序号向后追加，消费 `throughSeq` 和不透明游标。上游的 `beforeSeq`、节点树、Markdown 扩展和提交控制未引入。Codex 的 AppServerSession、TranscriptPreview 和 TranscriptOverlay 只用于核对请求归属、读取预算、去重和位置恢复，不读取本机 rollout 文件。

原树和本地迁入件映射各执行 10 个测试文件，219 项逐名一致。另用本仓[交互测试](../../packages/harness/client-ui/tests/thread-history.test.tsx)、[真实 SQLite](../../packages/harness/storage/tests/history-query.test.ts) 和[签名双窗口](../../packages/harness/storage/tests/acceptance/sidebar-thread-transcript.ts)验证适配后的授权和恢复。

## Client UI 的原生根会话目录

2026-12-20 PR-16 第三十片在 [UPSTREAM.json](UPSTREAM.json) 登记 `client-ui-thread-directory`。沿用原样迁入的 Notifier、SlotCore、Input、Button、Pill、StateDot 与 CSS Modules。原有六个 Slot 随 Shell 装配，历史视图直接使用 [Shell 入口](../../apps/app/screens/sidepanel/index/HarnessThreadHistory.tsx)与现有错误边界。此次没有新增 vendor 源码或运行时依赖。

[状态源](../../packages/harness/client-ui/src/store/thread-list.ts)提取 DeepSeek `SessionManager.refreshList` 的单次在途读取、快照通知和加载与空状态区分，沿用 Connection 退避。`WorkspaceBrowser` 与 `deriveSearchResults` 只取已加载标题筛选与显式选择。上游 Session 会维护实例并按全量基线合并，产品按原 Profile 与 SQLite 不透明游标分页，禁止内容检索、自动打开 Session 和加载历史。Codex `ResumePicker` 与 `PaginationState` 属于 Rust TUI，借鉴请求代次、失效响应隔离和后页错误恢复。这里由每次读取的 AbortSignal 和 [Harness Client](../../apps/app/lib/browseros/harness-thread-list.ts)实现。

逐字节检查 14 个既有源文件、声明、样式与许可。DeepSeek 原树及映射到已迁入实现后的 10 个测试文件各 262 项通过，逐项名称与结果相同。Codex 源码和测试仅用于行为对照。[目录交互](../../packages/harness/client-ui/tests/thread-list.test.tsx) · [签名双页](../../packages/harness/storage/tests/acceptance/sidebar-thread-history.ts)

## Client UI 的专家结果

2026-12-20 PR-16 第二十九片在 [UPSTREAM.json](UPSTREAM.json) 登记 `client-ui-expert-result`。核对 DeepSeek Harness 固定提交中 17 份逐字节一致的文件（含许可）和已提取的 `IconChevronDownOutline14`。直接使用 SlotCore、Notifier、DisclosureRow、StateDot、Button、Pill、MessageText 与配套样式，无新增上游副本。13 个原树 Vitest 套件与替换为本地迁入文件后的 245 项结果逐一相同。

[结果组件](../../packages/harness/client-ui/src/views/ExpertResultPanel.tsx)提取 ToolCallTree 的按 key 单项选择、GenericToolCard 的通用展示、ToolRow 的局部展开和 scoped-slots 的按注册实例挂载与失败隔离。上游 ToolCallBlock、工具专用回调、文件动作和渲染环境与本项目不同，因此只使用核验后的有界外部文本。组件映射静态随 WXT 构建，不接收远端组件描述。[按挂载绑定的校验](../../packages/harness/client-ui/src/slots/registry.ts)防止相同 key 的预占项取得数据。

沿用 Session 的订阅代次与原请求恢复思路，目录和结果区复用[同一套批次匹配](../../apps/app/lib/browseros/harness-agent-batch.ts)。Codex 的 Thread 归属、事件路由、MCP 结果文本与测试只用于核对行为，未迁入 Rust 或其传输。原样迁入的组件由[结果测试](../../packages/harness/client-ui/tests/expert-result.test.tsx)和[真实签名双页](../../packages/harness/storage/tests/acceptance/sidebar-expert-turn.ts)核验。 [回执选择](../../packages/harness/client-ui/tests/expert-task.test.tsx) · [重连与晚到通知](../../apps/app/lib/browseros/harness-expert-turn.test.ts)

## Client UI 的原专家任务取消

2026-12-20 PR-16 第二十八片在 [UPSTREAM.json](UPSTREAM.json) 登记 `client-ui-expert-task-cancel`。沿用第二十六片的单次发送和第二十七片的查询状态源。原样使用本地 RiskConfirmation、Modal、Button、Pill、DisclosureRow、StateDot、MessageText、Notifier、SlotCore 及样式。复核固定提交中 21 份字节一致的文件和既有的下箭头、警告、关闭三个图标片段，未改动上游源码。

[取消面板](../../packages/harness/client-ui/src/views/ExpertTaskCancelPanel.tsx)复用 [风险确认](../../packages/harness/client-ui/src/views/ExpertRiskButton.tsx)和 [ApprovalFlow](../../packages/harness/client-ui/src/views/ApprovalFlow.tsx)。从 InputBar 提取独立动作，从 ApprovalPanel 提取按调用身份挂载及单次答复。Session 和 Connection 的代次失效逻辑适配为[核对原请求](../../apps/app/lib/browseros/harness-expert-task.ts)，断线重挂不重新发包。Codex 的线程归属、审批匹配、提交与回执分离只用于行为对照。上游协议没有本项目的 Profile、专家原版本、私有 Task 及 Context 绑定和 SQLite 审批核销，继续使用本地签名授权与 Host 工具执行。

DeepSeek 原树与映射到迁入实现的 15 个 Vitest 文件各通过 368 项测试，逐项一致。实际映射涵盖确认框和 Modal 的 CSS Modules、文本与状态组件、Notifier 和 SlotCore。[双装配测试](../../packages/harness/storage/tests/integration/native-expert-cancel-sqlite.test.ts)验证业务与权限边界，[签名双页](../../packages/harness/storage/tests/acceptance/sidebar-expert-turn.ts)验证确认、防重、丢失回执和实际远端状态。

## Client UI 的专家标签与技能明细

2026-12-20 PR-16 第二十五片在 [UPSTREAM.json](UPSTREAM.json) 登记 `client-ui-expert-tabs`。逐字节核对 DeepSeek Harness `47f943859bef60e4160492346772ded9b24f765a` 的 15 份既有完整文件，覆盖许可、类型、SlotCore、Notifier、Button、Pill、DisclosureRow、MessageText 及样式，另核对既有 `IconChevronDownOutline14` 片段。原树与映射本地组件的两轮 Vitest 各通过 13 个文件、304 项，按文件、完整测试名和结果逐项比对。

[专家标签](../../packages/harness/client-ui/src/views/ExpertTabs.tsx) 提取 ConversationSession 的稳定 ID 选择和 PluginsSettingsSection 的方向键、Home、End 与焦点行为。[SlotOutlet](../../packages/harness/client-ui/src/slots/SlotOutlet.tsx) 提取 scoped-slots 的 `only` 过滤。上游插件设置页保留已访问的面板，本地在切换时卸载旧组件，避免保留已失效的正文和读连接。概览由 Shell 保底，标签来自 WXT 随包注册。继续用原目录观察核对批次，用独立的[签名短连接](../../apps/app/lib/browseros/harness-expert-skills.ts)读取原专家版本。

Codex `67f0994b532b8740f14b5b738af7b7b2a915b1d6` 的 Agent 选择器按 ID 恢复选择、隐藏不再可见的项，窄栏标签保证活动项可见。Rust TUI 的线程、缓冲区和键盘事件与 React 无法直接共用，只作行为对照。验证见[React 标签](../../packages/harness/client-ui/tests/expert-tabs.test.tsx)、[断线和身份核对](../../apps/app/lib/browseros/harness-expert-skills.test.ts)、[双装配](../../packages/harness/storage/tests/integration/native-expert-skills-sqlite.test.ts)和[签名双面板](../../packages/harness/storage/tests/acceptance/sidebar-expert-tabs.ts)。

## Client UI 的可信配置换版

2026-12-20 PR-16 第二十四片在 [UPSTREAM.json](UPSTREAM.json) 登记 `client-ui-expert-config-change`。沿用 `client-ui-risk-confirmation` 与 `client-ui-modal` 记录中的原版组件，复用 Button、Pill、已保留的图标和配套样式、Notifier、SlotCore。未改动上游源码或新增依赖。核对 DeepSeek Harness `47f943859bef60e4160492346772ded9b24f765a` 的 23 份完整文件和 3 个图标片段。原树和映射本地模块的两轮验证各通过 16 个文件的 439 项测试，逐项核对测试名称。

[风险确认](../../packages/harness/client-ui/src/views/ExpertRiskButton.tsx)沿用 PopupSelectController 的单选、勾选、取消和一次确认。[换版控制器](../../apps/app/lib/browseros/harness-expert-config-change.ts)提取 ProviderEditor 只在提交成功后推进版本及冲突时保留原绑定的行为。[管理快照](../../apps/app/lib/browseros/harness-agent-list-watch.ts)提取 WorkspaceManager 刷新期间防止旧快照回填、重连后重新读取的逻辑。上游通用设置编辑、凭据写入和工作区事件不适用于本项目。端点由可信启动清单指定，客户端只确认原注册和目标版本。

Codex `67f0994b532b8740f14b5b738af7b7b2a915b1d6` 的 `ConfigManager::apply_edits` 和 `version_conflict_rejected` 用于对照目标约束与版本检查。无需引入 Rust 或文件配置接口。项目行为由[React](../../packages/harness/client-ui/tests/expert-config-change.test.tsx)、[签名回读](../../apps/app/lib/browseros/harness-expert-config-change.test.ts)、[双装配](../../packages/harness/storage/tests/integration/native-expert-config-change-sqlite.test.ts)和[真实侧栏](../../packages/harness/storage/tests/acceptance/sidebar-expert-config-change.ts)验证。

## Client UI 的专家注册移除

2026-12-19 PR-16 第二十三片在 [UPSTREAM.json](UPSTREAM.json) 新增 `client-ui-risk-confirmation` 和 `client-ui-expert-unregistration`。从 DeepSeek Harness `47f943859bef60e4160492346772ded9b24f765a` 原样迁入 [RiskConfirmation](packages/client/ui-primitives/src/RiskConfirmation.tsx) 和[样式](packages/client/ui-primitives/src/RiskConfirmation.module.css)，以 `./risk-confirmation` 导出。只从图标入口提取 [IconWarningOutline16](packages/client/ui-primitives/src/icons/index.tsx)。沿用已有 Modal、Button、Pill、配套样式、Notifier、SlotCore 和 [MIT 许可](LICENSE)。

[移除确认](../../packages/harness/client-ui/src/views/ExpertUnregistration.tsx) 提取 `PopupSelectController` 绑定原选项、勾选后确认、取消清空及单次提交的交互。上游 `WorkspaceManager` 按工作区 ID 排除迟到结果，[签名适配器](../../apps/app/lib/browseros/harness-expert-unregistration.ts)按原注册 ID 核对，允许同名专家重新注册。会话重连复用现有观察，真实移除由 Host 的独立授权与 SQLite 事务处理。Codex `67f0994b532b8740f14b5b738af7b7b2a915b1d6` 的 `plugin_uninstall_response`、`uninstall_plugin` 及 v2 测试仅参考写前目标校验与卸载后清单更新。其 Rust 插件目录、缓存管理与 A2A 契约不同。

上游原树与映射本地保留模块分别通过 16 个文件的 439 项测试，逐项核对测试身份和实际模块路径。23 个完整文件的 SHA-256 及 3 个图标片段均一致。另用 [React 测试](../../packages/harness/client-ui/tests/expert-unregistration.test.tsx)和[签名扩展验收](../../packages/harness/storage/tests/acceptance/sidebar-expert-unregistration.ts)核对换版、断线、重新注册和重启恢复。

## Client UI 的候选专家注册

2026-12-19 PR-16 第二十二片在 [UPSTREAM.json](UPSTREAM.json) 的 `client-ui-modal` 和 `client-ui-expert-registration` 分别记录原样保留与提取适配的范围、源提交、SHA-256 和验证。原样保留 [Modal](packages/client/ui-primitives/src/Modal.tsx) 和[配套样式](packages/client/ui-primitives/src/Modal.module.css)，沿用 [MIT 许可](LICENSE)。从原图标入口第 210 至 222 行提取 `IconCloseOutline16` 到[已有入口](packages/client/ui-primitives/src/icons/index.tsx)。通过私有包的 `./modal` 导出组件，声明已有的 React DOM 运行时与类型依赖。焦点管理、主题变量和窄窗口布局由[本地视图](../../packages/harness/client-ui/src/views/ExpertRegistrationPanel.tsx)与[设置页样式](../../apps/app/screens/mcp-settings/harness-expert-registration.css)负责。

[注册状态](../../packages/harness/client-ui/src/store/expert-registration.ts)和[签名适配器](../../apps/app/lib/browseros/harness-expert-registration.ts)采用 `CustomProviderCard` 在打开时绑定版本、确认时只创建一次的交互，沿用 `WorkspaceManager` 在途请求互斥、快照失效补读与重连恢复逻辑。上游表单允许录入服务地址和凭据。此处只允许从受信候选中选择一项，断线后按原请求查询回执。继续使用已迁入的 Button、Input、Pill、Notifier 和 SlotCore，目录更新沿用第十九至二十一片的签名订阅和批次核对。

参考 Codex 的 `resolve_installable_plugin`、`install_plugin`、`plugin_install_response` 及 v2 安装测试，在联网前校验目标及授权。Rust 插件安装、市场源和持久化契约与当前 A2A 目录不同，仅借鉴行为。

上游原树与映射本地保留模块后各通过 14 个文件的 401 项测试，逐项核对测试身份和实际加载路径。字节比对覆盖 21 个原样文件及关闭、折叠两个图标片段。另以 [WXT 设置页](../../apps/app/tests/acceptance/verify-harness-sidebar.ts)、[真实签名双页](../../packages/harness/storage/tests/acceptance/sidebar-expert-registration.ts)和[原 Profile 重启](../../packages/harness/storage/tests/acceptance/verify-chromium-native-ipc.ts)验证用户确认、单次提交和恢复。

## Client UI 的网页摘要快捷操作

2026-12-16 PR-16 第八片沿用 `client-ui-slot-core` 和 `client-ui-button` 的五份原文件。[页脚面板](../../packages/harness/client-ui/src/views/BrowserTurnSubmitPanel.tsx)和[侧栏装配](../../apps/app/screens/sidepanel/index/Chat.tsx)提取 DeepSeek `ConversationRoot` 中输入框旁的辅助操作布局、`InputBar` 的独立按钮与鼠标焦点保持。保留扩展原有聊天表单与原生下拉框，目标来自当前窗口可访问的普通网页。上游的会话发送、模型选择和动作菜单不具备 Chromium 的手势授予与签名协议。Codex 的原线程提交确认和断线处理仅作行为对照。详见 [client-ui-browser-submit](UPSTREAM.json)。

更新时按清单核对提交和 SHA-256。将上游 Vitest 的 `@deepseek-ai/dsh-client-ui-slots` 解析到 [index.ts](packages/client/ui-slots/src/index.ts)，运行 `core.client.spec.ts` 和 `dynamic-keys.client.spec.ts`。单独将原子组件入口解析到 [Button.tsx](packages/client/ui-primitives/src/Button.tsx)，运行 `atoms.client.spec.tsx` 的 Button 用例，确认加载同目录 CSS Modules。再验证[扩展选页、提交与签名侧栏](../../packages/harness/client-ui/README.md#验证)。

2026-12-16 PR-16 第九片从 DeepSeek Harness 原样迁入 [Input.tsx](packages/client/ui-primitives/src/Input.tsx) 与 [Input.module.css](packages/client/ui-primitives/src/Input.module.css)。沿用 MIT 许可、CSS Modules 声明和现有 React、clsx，私有包只增 `./input` 导出。[工作区页脚](../../packages/harness/client-ui/src/views/WorkspaceReadSubmitPanel.tsx)复用既有 Button、配套样式与 SlotCore。对应 [client-ui-input 和 client-ui-workspace-submit](UPSTREAM.json)。

[提交适配器](../../apps/app/lib/browseros/harness-workspace-submit.ts)提取 `WorkspacePickFlow` 的直接选择、忙碌、失败重试，以及 `NativeDirectoryFlow` 的单次请求、取消和卸载保护。原生授权必须在点击时进入 Chromium，扩展只取不透明授权 ID。上游在 Effect 中取本机路径并创建工作区的流程与此契约不兼容。Codex Rust 的线程归属、提交确认和恢复行为仅作对照。

更新时以本地 Input 和 Button 构造测试入口，运行上游 `atoms.client.spec.tsx` 的对应原用例及 SlotCore 原测试。另跑上游 `workspace-picker.client.spec.tsx`、`client-flow.client.spec.tsx` 和[本地签名读取验收](../../packages/harness/storage/README.md#workspace-sidebar-submit)，分别核对交互来源和实际授权、恢复、撤权边界。

2026-12-17 PR-16 第十片沿用 `client-ui-button`、`client-ui-slot-core` 的五份原文件。按 [client-ui-browser-admission 记录](UPSTREAM.json)核对来源。提取 DeepSeek `Session.resync` 淘汰旧代请求、`PendingWait` 按稳定标识等待权威确认的交互。Codex `bind_submission`、`acknowledged` 提供只释放原提交的行为依据。上游复用长连接回放或本地 Rust 草稿。本项目在[恢复控制器](../../apps/app/lib/browseros/harness-browser-admission.ts)中用扩展会话登记、签名握手和按原请求只读核对，避免重发原始授权及提交。

更新时运行上游 `session.client.spec.ts`、`atoms.client.spec.tsx` 和两个 SlotCore 测试。将 Button、Input、配套样式及 SlotCore 指向本地副本，其余组件沿用上游，再跑组件与 SlotCore 测试。用[签名验收](../../packages/harness/storage/README.md#browser-sidebar-submit)验证重挂恢复与原接纳。

## 网页摘要待核对记录移除

2026-12-17 PR-16 第十一片沿用 `client-ui-button`、`client-ui-slot-core` 的五份原样文件。[恢复控制器](../../apps/app/lib/browseros/harness-browser-admission.ts)提取 `PopupSelectController` 的选项绑定、取消、确认前勾选与过期回调保护。[确认区](../../packages/harness/client-ui/src/views/BrowserAdmissionActions.tsx)提取 `RiskConfirmation` 的风险说明和受控操作，使用两处入口共用的行内布局。上游控制器需要命令上下文与输入令牌，原窗口通过 Portal 覆盖页面。本片只操作扩展登记并保留 Shell 输入和审批。Codex 的提交归属和提示关闭测试用于核对原请求及草稿保护。

更新时核验 [client-ui-browser-admission-dismiss](UPSTREAM.json) 中的提交、源文件哈希和验证映射。运行上游 `popup.client.spec.ts`、`popup-view.client.spec.tsx`、基础组件与 SlotCore 测试，并用迁入副本重跑基础组件与 SlotCore 测试。检查[签名侧栏](../../packages/harness/storage/README.md#browser-sidebar-submit)与[跨页移除](../../packages/harness/storage/README.md#browser-sidebar-progress)。

## 工作区待核对记录移除

2026-12-17 PR-16 第十二片沿用 `client-ui-workspace-submit` 的 Button、Input、各自的 CSS Modules 及 SlotCore 三个文件。七份源文件均原样使用。将第十一片的受控确认提取为 [AdmissionDismissConfirmation](../../packages/harness/client-ui/src/views/AdmissionDismissConfirmation.tsx)，复用 PopupSelectController 的选择绑定与 RiskConfirmation 的勾选门槛。确认区放在所属视图内，避免上游 Modal 的全页遮罩与文档级键盘监听影响 Shell。

[工作区适配器](../../apps/app/lib/browseros/harness-workspace-admission.ts)沿用本地原登记及会话锁。上游工作区选择器不持有本项目的签名回执和授权。Codex 的 Rust TUI 只提供按原请求绑定、返回时保留草稿的行为参考。来源、差异、目标文件和验证见 [client-ui-workspace-admission-dismiss](UPSTREAM.json)。

## Cordis 与 Cosmokit

框架源码固定到 DeepSeek Harness 提交 `47f943859bef60e4160492346772ded9b24f765a`。保留两个包的 `src/`、各自的 MIT 许可证，以及 DeepSeek 项目的 MIT 许可证。框架原始提交和 DeepSeek 对生命周期、配置、错误处理的补丁记录随源码保存。[DeepSeek 固定提交](https://github.com/deepseek-ai/deepseek-harness/tree/47f943859bef60e4160492346772ded9b24f765a/vendor) · [上游修改记录](vendor/README.md)

| 包 | 固定提交中的版本 | Harness 消费方式 |
| --- | --- | --- |
| `@deepseek-ai/cordis` | 4.0.1 | 通过包根入口加载 Bun TypeScript 源码，提供 Context、依赖注入、插件与资源释放。 |
| `@deepseek-ai/cosmokit` | 1.8.2 | Cordis 的工具函数和类型依赖，通过同一工作区解析。 |
| `@standard-schema/spec` | 1.1.0 | Cordis 配置校验使用的类型，版本与完整性由根 `bun.lock` 固定。 |

本地包清单使用私有 workspace，根导出分别指向运行源码和配套声明。POC 只加载静态入口表中的插件。源码导入闭包包括 Cordis、Cosmokit 和上述类型包，完整发布包的 CLI 与可选 Loader 等入口在此无需装配。

### 框架更新与核对

升级时先核对固定提交和上游修改记录，再从同一提交复制两个包的 `src/`、许可证及修改记录。运行 `bun install` 更新工作区链接及锁文件。Bun 直接从源码编译，Harness 的严格 TypeScript 工程读配套的 `types/*.d.ts`。声明从这份源码生成，使用仓库锁定的 TypeScript 版本。输入类型依赖要求先生成 Cosmokit。以下 PowerShell 命令在 `packages/browseros-agent` 下运行。

```powershell
foreach ($part in @('cosmokit', 'cordis')) {
  $pkgDir = "vendor/deepseek-harness/vendor/$part"
  bun x --no-install tsc --ignoreConfig --target es2024 --module esnext --moduleResolution bundler --types node --declaration --emitDeclarationOnly --allowImportingTsExtensions --skipLibCheck --strictNullChecks --noImplicitAny false --noImplicitThis false --strictFunctionTypes false --noUncheckedIndexedAccess false --exactOptionalPropertyTypes false --rootDir "$pkgDir/src" --outDir "$pkgDir/types" "$pkgDir/src/index.ts"
  if ($LASTEXITCODE -ne 0) { throw "生成 $part 声明失败" }
}
```

提交前核对生成的声明、运行 Harness 类型检查和 Cordis 的源码与 Windows 编译验收。包更新时同步查验已删除的上游源码及其对应的声明。
