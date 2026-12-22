# Harness Client UI

## 历史与确认窗口的键盘焦点

[cycleDialogFocus](src/views/dialog-focus.ts)供历史 Shell 和 [useExpertDialogFocus](src/views/useExpertDialogFocus.ts) 共用。每次 Tab 按当前文档重新查找可用控件，过滤隐藏、禁用以及已失去交互能力的节点。只在首尾或当前焦点离开弹窗时接管。嵌套确认框由自身处理，组字中的 Escape 不关闭窗口。释放时由调用方恢复入口焦点。

进度贡献和专家结果组件保持独立的异常边界。单项失败后，Shell 仍持有原审批和停止控制，复用相同 ID 的下一次挂载获得独立实例。详见[故障与恢复验收](../../../GensideAI_Native_Harness_PR16_Stage_F_Acceptance.md#scenarios)。

## 可信 Browser 只读提纲

[提交面板](src/views/BrowserTurnSubmitPanel.tsx)只消费 Shell 的命名动作。审批、停止与委派详情均区分提纲和摘要。[进度源](src/store/browser-turn-progress.ts)在入口只给出用途，原执行完成才提供随视图失效的只读动作。[提纲面板](src/views/BrowserOutlinePanel.tsx)按需展开，使用原 MessageText 安全文本展示候选和截断提示。进度与原生会话各自在关闭、换代、断线和撤权时释放观察。 插件启停与专家绑定共用[弹窗键盘适配](src/views/useExpertDialogFocus.ts)。输入法组合时保留 Esc，普通 Esc 关闭当前弹窗并归还焦点。

## Client 插件与原专家展示绑定

[Client 实例](src/plugins/runtime.ts)以 Shell 所属身份和注册代选取随包工厂。受管空列表、停用、版本不兼容、重复或异常仅显示通用界面。进度和历史各自持有 Slot 注册，结果仅接收冻结的公开快照。[展示设置](src/views/ExpertPresentationPanel.tsx)复用原确认框和设置回执，不触发远端任务。

受管模式用空展示目录表示尚未取得授权，不能用静态映射填补空项。管理视图区分旧端缺能力和当前读取未获授权。前者只提示不支持，后者允许显式重新核对目录。已有 Shell 审批与停止不依赖任何可选贡献。

## 可信插件目录与 Host 启停

[可信插件面板](src/views/PluginInventoryPanel.tsx)按需读取设置与当前发布的工具，区分启用、依赖缺失、正在激活、已就绪、排空、失败与停用。[状态源](src/store/plugin-directory.ts)合并在途读取，收到变化先使旧行失效。确认框只对原行有效，重新加载后重新确认。未确认记录只允许核对与显式本地移除。

侧边栏头部的「更多插件」在新标签页打开「设置 → 工具与技能」。网页摘要和工作区读取都可从侧栏页脚或设置页提交。侧栏可分别查看最近一次已接纳的任务，并在 Shell 中取消原网页摘要或工作区读取、处理网页摘要审批或核对未确认的操作。原对话和草稿留在侧栏。`@browseros/harness-client-ui` 提供 `./slots`、`./agent-list`、`./expert-registration`、`./expert-turn`、`./workspace-progress`、`./browser-progress` 和 `./thread-history` 七个入口。 [实施方案 §14.8～14.11](../../../GensideAI_Native_Harness_Implementation_V1.md) · [扩展装配](../../../apps/app/entrypoints/sidepanel/App.tsx)

## 声明、贡献与撤销

- 每个侧边栏 App 持有独立的 [SlotRegistry](src/slots/registry.ts)。[ChatLayout](../../../apps/app/components/layout/ChatLayout.tsx) 在挂载时声明本布局实际使用的位置，卸载时撤销整个声明。内置 `root` 只承载这些声明，布局仍由 Shell 直接渲染。
- `activate(owner, apply)` 给受信的本地模块一个实例专用的 `SlotRegistrar`。返回的释放函数会撤销本次贡献和声明订阅。激活同步失败时回滚本次已安装项。释放后保留的旧注册接口不能再写入。
- `register(entry)` 要求位置已声明。`inject(entry, onConflict)` 可先等待声明，位置关闭时撤销贡献，重新声明时再次注册。立即冲突同步拒绝，等待期间才出现的冲突终止该注入并通知仍活跃的实例。两个方法都返回可单独调用的撤销函数。
- 每个 list 内的 `id` 唯一，按 `order` 升序排列，缺省为 0，同序保持注册顺序。keyed 的 `key` 在位置内唯一，版本变化不会放宽唯一性。适配层只提交选定字段，任何调用都使用上游默认 priority。

[SlotMap 与 SlotProps](src/slots/slot-map.ts) 限定六个位置。产品侧栏已接入 `sidebar.header`、`sidebar.agent-list`、`sidebar.expert-tabs`、`sidebar.expert-result`、`sidebar.task-progress` 和 `sidebar.footer`。其中专家标签只挂载选中项，结果区只挂载匹配原任务的一个本地组件。

## React 与任务边界

[SlotOutlet](src/slots/SlotOutlet.tsx) 订阅指定位置的稳定快照。每个贡献独立使用 Suspense 和错误边界。加载中、组件异常、缺少匹配 key 或 Schema 版本不符时使用 Shell 的 fallback，默认只隐藏该项。按注册实例设置 React key，使同名贡献重挂时清除旧状态。

[ChatHeader](../../../apps/app/screens/sidepanel/index/ChatHeader.tsx) 以当前 `conversationId` 为 Outlet 的 key，切换本地会话时重建组件并释放旧订阅。该标识只用于 React 生命周期。[更多插件](../../../apps/app/screens/sidepanel/index/MorePlugins.tsx) 只取得打开固定设置页的动作。输入、发送和停止留在聊天布局内，网页摘要审批由 Shell 直接挂载。此入口无 Harness RPC、票据或任务句柄，卸载不会发起取消。后续受权数据通过 [Harness Client](../client/README.md) 获取，Host 继续持有执行和审批事实。

## 原生根会话目录

[`./thread-history`](src/thread-history.ts)向 [Shell 历史入口](../../../apps/app/screens/sidepanel/index/HarnessThreadHistory.tsx)提供 [ThreadListPanel](src/views/ThreadListPanel.tsx) 和 [createThreadDirectory](src/store/thread-list.ts)。沿用六个 Slot，历史对话由 Shell 打开。旧版查询、导航和删除只随旧版来源挂载。目录与正文的读取端口不能创建、恢复或执行 Turn。只有 Shell 能在已核验的原执行旁绑定专用的网页摘要停止操作。

- 首个订阅者触发首页，StrictMode 重挂和多个消费者共用当前读取。用 `Notifier` 合并快照通知。切换归档、选择另一行、刷新或最后一人卸载时中止原读取，迟到的旧结果不能回填。
- 保留 SQLite 的页序。空页可以有下一页。后页暂时失败可按原游标重试，保留已验证行和选择。重复 ID、重复游标、时间倒序异常或授权冲突会清空目录。筛选在本地完成，按回车选择长列表末项后快照回到可视区域。
- 重挂只重读首页和之前已确认的会话。即使它原在第二页也不自动翻页。签名适配器复核原身份、来源、驱动、Agent、创建时间、归档、更新时间和水位下界。快照的活动槽位不说明任务成功或失败。

[签名目录观察](../../../apps/app/lib/browseros/harness-thread-list-watch.ts)将挂接、列表和点查绑定到本面板的一条连接。第一位读者收到回执后重读首页，之后只把变化提示标记为待核对。在途收到多次提示时废弃旧页，合并为一轮补查。归档切换沿用该连接。返回目录或换票恢复时也从首页开始。打开正文前释放目录连接，最后一个读者离开时中止读取和恢复等待。

[分页窗口](src/store/thread-list-window.ts)为每一轮单独保存身份、游标和有序行。每轮按 SQLite 的更新时间倒序、同毫秒 Thread ID 的 UTF-8 字节升序校验。自动更新和手动刷新均在新窗口中回读原页数，最多 8 页，每页 16 条。按原 ID 单独核对已选快照，即使它已经移出当前页，也继续显示当前活动状态。最近核验的窗口与已显示窗口分开持有。正在阅读较后位置或超过预算时，原列表保留，点「查看更新」才整体切换并按原 Thread 恢复[阅读位置](src/views/history-scroll.ts)。后台失败时禁止沿用失效游标。撤权、身份冲突和校验失败会释放观察并清空元数据与定位。

## 普通原生文本对话

Shell 通过 [NativeChatEntry](src/views/ChatSubmitPanel.tsx) 打开原生目录。[目录状态源](src/store/thread-list.ts)只在用户主动新建时调用专用创建方法。空会话回执先校验 Profile、根会话类型和初始水位，再交给[正文状态源](src/store/thread-history.ts)重新核权。创建、选择或重挂均不会发送消息。

[createChatSubmit](src/store/chat-submit.ts)绑定一个未归档的 `native-chat` 根会话。只有正文已读至最新固定水位、没有活动执行、当前连接和本地登记可用时才能发送。输入法组合期间、重复按键及 Shift + Enter 不触发提交。通过 `Notifier.notifyNow` 同步受控输入，状态通知继续合并。每个面板的草稿仅保留在本视图。只在己方原请求被确认时清除己方草稿。即使浏览器合并了存储通知，迟到的发送回执或拒绝也不能覆盖另一面板的后继登记和核对入口。

提交、接纳核对和移除各有独立的用户动作。未确认时禁止追加，查无原接纳也不自动重试。手动核对成功后由历史源重新读取公开快照，避免将新消息直接拼入旧窗口。切换身份时释放监听并丢弃旧回调。原有六个 Slot、历史 Item 与 Renderer 均不获得发送端口。 [状态与 DOM 测试](tests/chat-submit.test.tsx)

## 原生根会话的执行状态

[createThreadTurns](src/store/thread-turn.ts)由当前目录实例持有。目录和历史各自核验 `ThreadSnapshot` 后交接同一个状态源，始终借用当前面板已认证的连接。活动槽只提供原执行定位，离槽和换轮后继续按原 ID 核对。并发操作串行读取，同一目标合并补查。以原 ID、接纳序号、投影水位和时间检查当前状态，拒绝旧代响应、终态回退和取消路径冲突。状态读取受拒时只撤下对应状态，目录与正文按各自权限保留。

[ThreadTurnPanel](src/views/ThreadTurnPanel.tsx)展示最近两次已观察的活动轮次和一项显式展开。窗口内同轮只在末个公开 Item 后显示一次。更早的未核验轮次在当前会话中继续排队，页级定位最多额外恢复 8 项待核对引用。断线清空状态，重挂从原 Thread 的已核验快照重新查证。没有活动槽或公开引用时不猜测执行。固定历史页和执行水位互不推进，状态组件局部降级。执行时长取持久起止差，整秒与分钟复用上游 `formatRunDuration`，不足一秒显示毫秒。

## 原生会话的 Browser 委派详情

[执行行](src/views/ThreadTurnPanel.tsx)在本代原任务核验通过后，复用 [BrowserTurnDelegationPanel](src/views/BrowserTurnDelegationPanel.tsx) 和原委派状态源。[原接纳可见性](src/store/thread-turn-delegation.ts)与审批答复、停止独立，离槽后仍能查看。仅保存展开意图，重挂重新取数。进度区与历史各自持有组件生命周期。

## 委派自动更新

展开后使用 [现有状态源](src/store/browser-turn-delegation.ts) 订阅原委派，手动刷新和提示合并读取。收起即中止详情订阅。断线恢复重新验证原接纳，`ended` 仅触发最后一次回读，不能证明审批、AX 或执行成功。

## 已离槽的执行与原摘要

目录和历史共用[显式向前定位](src/store/thread-turn.ts)。目录使用最新已核验的会话水位，历史使用已安装快照的 `throughSeq`。只在用户明确定位时移动焦点和滚动，切换或断线时丢弃旧响应。公开历史和独立摘要只按原 Thread、Turn、已完成助手 Item、完成序号和正文一致时[定位](src/store/thread-turn-summary.ts)。旧页不接收新结果。空结果可重试，组件异常不影响审批与停止。

## 原生会话工作区执行

[工作区状态源](src/store/thread-workspace.ts) 只暴露当前行可否查看及一次受控预览。复用 [WorkspaceReadPreviewPanel](src/views/WorkspaceReadPreviewPanel.tsx) 的空文件、截断字节与授权失效处理。Shell 的 [TurnInterruptPanel](src/views/TurnInterruptPanel.tsx) 独立核对取消请求，已在途的回执归原视图。只保存展开意图，重挂重新核权。

## 历史中的原专家任务

[只读状态源](src/store/thread-expert-task.ts) 共用首次回执、最近有效观察和已结算取消的校验与投影。只有 Shell 可请求本地核对。[执行行](src/views/ThreadExpertTaskPanel.tsx) 复用 `ExpertTaskProgress`、`ExpertResultPanel` 和独立的 `sidebar.expert-result` 注册范围。按原专家、版本、本地 key 和 Schema 选择一项，冲突、未知版本或异常均在结果内显示安全文本。选择历史回执时，用“回执当时”标注旧状态，避免与任务当前状态混淆。切换和撤回时清空投影并释放对应贡献。

## 原生会话中的网页摘要审批

[ThreadTurnPanel](src/views/ThreadTurnPanel.tsx)只在展开原执行时渲染 [BrowserTurnApprovalPanel](src/views/BrowserTurnApprovalPanel.tsx)。[ApprovalFlow](src/views/ApprovalFlow.tsx)用同一个执行 ID 和可滚动详情描述两个决策按钮。历史 Item 继续显示固定快照。展开、加载更多或切换会话不会提交决定。Slot 和专家 Renderer 没有答复接口。

[原执行控制](src/store/thread-turn-interrupt.ts)让审批与停止共用展开项、接纳序号、连接寿命和串行状态核对。[签名适配器](../../../apps/app/lib/browseros/harness-thread-approval.ts)从原委派提示发起独立详情查询。提示、历史审批 Item 或执行状态都不能单独生成可操作的审批。收起、换轮、撤权或断连时清理旧提示。审批授权单独失效时仍保留合法的停止入口。

[createBrowserTurnApproval](src/store/browser-turn-approval.ts)与任务进度共用。按原接纳和审批身份识别请求，按 `attemptId` 隔离迟到的核对。已有尝试只能核对。到期、停止和已处理的请求撤下操作，已经发出的答复仍由 Host 结算。持久决定触发原执行补查，保留历史 `throughSeq`、分页游标和阅读位置。展开执行且当前没有加载正文时，[侧栏样式](../../../apps/app/entrypoints/sidepanel/sidepanel.css)把滚动锚点留给正文。另一面板答复导致控件收起时，读者仍能看到同一条记录。翻页继续使用原快照的显式锚点。

## 原生会话中的网页摘要停止

[展开行控制](src/store/thread-turn-interrupt.ts)只绑定当前展开的一项。目录或正文交接连接、撤权、换轮和收起时撤下旧操作。[Shell 签名适配器](../../../apps/app/lib/browseros/harness-thread-interrupt.ts)先核对原根、Profile、主体和 Host 代，再通过已有 `browser/turn/delegation/read` 验证原接纳三元组。普通会话、已归档记录、工作区读取、专家执行和内部线程不会因此获得取消能力。专用核验失败时保留独立授权的只读状态。

[TurnInterruptPanel](src/views/TurnInterruptPanel.tsx)和 [createTurnInterrupt](src/store/turn-interrupt.ts)与任务进度共用。详情行的按钮引用同一行的执行 ID。点击时复用原执行的串行 `thread/turn/read` 队列。进入等待存储锁、发送取消和处理回执时分别检查操作所属实例。换轮可终止尚未发送的等待，已经发出的请求由 Host 结算。

[执行状态源](src/store/thread-turn.ts)将取消回复作为原执行补查的最低水位。`cancelling` 只能继续收尾，或在更高水位进入 `cancelled`、`interrupted`。若取消时执行已经结束，按核验后的真实终态和时间显示。未确认时只恢复原尝试的核对入口，普通刷新永远不会代替显式重试。历史窗口的 `throughSeq`、分页游标、阅读锚点独立维护。

## 原生历史对话

点「查看历史对话」后，[ThreadHistoryPanel](src/views/ThreadHistoryPanel.tsx) 使用 [createThreadHistory](src/store/thread-history.ts) 按原 Profile、主体、Host 代、Thread 和选定 `throughSeq` 加载一页。单次只保留一项在途读取。按「加载更多记录」顺序追加，检查重复游标、Item ID、跨页创建顺序和固定水位。请求期间仍可滚动，[滚动锚点](src/views/history-scroll.ts)随之更新。临时错误保留已核对页供重试。刷新重新核验会话并打开最新窗口。

签名观察、快照复核及正文分页共用面板连接。[状态源](src/store/thread-history.ts)把提示合并成一次待复查标记。最新 `ThreadSnapshot` 只说明已持久化的上界，[已安装窗口](src/store/thread-history-window.ts)另有自己的 `throughSeq`、游标和 Item 集。新水位必须从第一页开始，自动更新时末页校验通过才整体替换。提示本身不写入定位。断线换票后重新订阅并核对，未交付的续页只续原水位、原游标。

读到末页并贴近底部时，自动回读最多为已读页数加一页，上限 8 页。上滚阅读、存在未读页或超出预算时保留当前内容，显示「有新记录」。点「查看更新」重新核对并切到最新第一页。在途上滚同样保留旧窗口。旧 Host 缺少观察能力时显示「手动刷新」。空闲断线重连后，它需要重新读取原窗口首页核验正文。自动重连耗尽后，点一次刷新即可重新握手并读取最新快照。撤权提示停止观察并清空视图和定位。

[ThreadHistoryItem](src/views/ThreadHistoryItem.tsx)用 MessageText 显示用户及助手原文。仅原专家线程中符合协议并与 Core 固定编码相同的输入按原专家、版本和提问展示。工具调用、审批记录、上下文压缩、专家任务引用和产物引用使用 DisclosureRow 展示公开信息。状态只描述快照，不调用工具、改变审批、取回专家结果或下载产物。单条渲染异常由 SlotErrorBoundary 隔离。

返回目录只保留原会话选择。切换来源、隐藏或关闭后，最后一个观察者释放本页请求和正文。原定位区分已核对的元数据水位和已安装的正文水位，重挂时重新核验原身份和原 Thread，从原窗口第一页开始读取。正文权限被拒时清空正文和恢复标记。原身份、目录权限或目标失效时同时清空元数据。观察只接收失效提示，不订阅原始事件。

## 智能体与专家目录

展开「智能体与专家」时，[AgentListPanel](src/views/AgentListPanel.tsx) 通过[只读适配器](../../../apps/app/lib/browseros/harness-agent-list.ts) 查询当前签名连接可见的入口。选择内置项后再点「打开网页摘要」或「打开工作区读取」，由 [Shell](../../../apps/app/components/layout/AgentShortcuts.tsx) 展开已挂载的表单并移入焦点。已有选择和草稿保留。选页、目录授权、提交、审批和停止仍由原控制处理。Browser 子委派没有独立入口。

外部专家和内置项分组显示。外部专家默认显示文本概览，已发布技能的专家可按原版本查看技能明细。选择不改变模型、会话或任务。刷新或重连时先隐藏旧投影，重新确认同一 Host 代次、Profile 和主体后，内置项按 ID、专家按 ID 与原版本匹配。撤权、换版、读取失败、收起、隐藏、换对话或卸载都会清除失效选择。再次展开重新取票，不自动提交。

[批次观察](../../../apps/app/lib/browseros/harness-agent-list-watch.ts)在一条签名连接上先订阅再查询。发现中可选择和打开内置入口，完成后自动补读，失败时显示固定提示。绑定、状态与快照通过[状态源](src/store/agent-list.ts)同步，保留等待期间的有效选择。单次查询限时 10 秒，等待本批结束单独限时 15 秒。已握手的连接中断后最多重新取票三次。授权或容量被拒时由用户显式重试，旧 Host 缺少观察能力时仍支持单次查询。

点击「重新发现专家」发起[显式操作](../../../apps/app/lib/browseros/harness-agent-refresh.ts)，失败后按钮改为「重试发现」。旧 Host、未配置专家的 Profile 和单次查询视图隐藏此按钮。已发布的目录在发现期间仍可查看，失败时保留上次有效版本。重试使用失败批次的 ID，同版保留选择，换版或撤权要求重新选择。

已展开面板只接收旧批次失效提示，重新向 Host 核权。读取期间收到的后续变化合并为一次补读。回执丢失只核对原身份、前驱和现有批次，不能把旧批次或后续无关批次当作成功。收起与重挂都不会重放发现请求。

「管理专家」按需展开 [ExpertSettingsPanel](src/views/ExpertSettingsPanel.tsx)。[扩展适配器](../../../apps/app/lib/browseros/harness-agent-settings.ts)在现有签名连接上读取与目录同批的设置，按身份、专家、配置和原行版本提交一次。配置与实际可用性分开显示，只有目录内已校验的专家才能显示名称和详情。没有管理授权的页面保留目录，已禁用或从未发布的条目用可信 ID 展示。

提交中不提前改动展示状态。操作回执丢失后按原批次的直接后继、目标和行版本加一核对。不能确认时提示刷新。其他面板只接收批次失效提示。禁用会清除该专家的原选择，重新启用等待整批发现结果。管理按钮随批次和行版本重建，旧回调不能反向启用。收起、重挂或身份改变后管理默认关闭，已接纳的变化和执行由 Host 保持。

观察随批次结束或视图释放而退出。手动刷新只读取已发布目录与当前批次状态，不重新触发发现。[状态源](src/store/agent-list.ts) 复用 Notifier，组件沿用 DisclosureRow、Button、MessageText、[Pill](../../../vendor/deepseek-harness/packages/client/ui-primitives/src/Pill.tsx)、配套样式和 SlotCore。受信启动方继续控制候选清单与端点。授权的单次文本提交和首次回执见下节。原任务正文由[结果视图](#专家结果与本地-renderer)展示。

## 在当前专家下查看技能

[AgentListPanel](src/views/AgentListPanel.tsx) 保留专家名、ID 和通用概览。[ExpertTabs](src/views/ExpertTabs.tsx) 只激活 Shell 提供的[随包贡献](../../../apps/app/screens/sidepanel/index/ExpertSkillsContribution.ts)。`sidebar.expert-tabs` 使用 `插件 ID/专家 ID/视图 ID`，各段按本地规则检查，注册者必须匹配第一段。重复注册不能覆盖旧项。Card 字段只参与文本展示，不能指定组件、标签文案、顺序或链接。

概览默认选中，不读取明细。左右方向键循环，Home 和 End 到首末项，当前按钮是唯一的 Tab 停靠点。每个按钮有对应的面板，只有活动项挂载内容。[SlotOutlet](src/slots/SlotOutlet.tsx) 按 `only` 和当前专家过滤，贡献只收到专家 ID、版本和本次选择绑定的读取函数。无技能、缺少本地贡献、撤销注册或组件异常时保留概览。旧 Host 不支持该方法时回退概览，临时失败可以在原标签重试。

[技能视图](src/views/ExpertSkillsPanel.tsx) 显示技能名、说明、标签和可展开的版本。[状态源](src/store/expert-tabs.ts) 用 Notifier 通知视图。最后一个订阅释放时终止读取并清除正文。刷新不叠加请求，切回同一标签也不能复用旧组件的回调。没有技能正文写入扩展存储或历史会话。

[目录状态源](src/store/agent-list.ts) 继续接收原批次失效提示。两页独立核对签名快照，不广播选择或技能内容。重连和刷新期间撤下旧内容，同一 Host、Profile、主体与原专家版本可恢复所选标签并重新读取。换版、禁用、移除、撤权或身份改变时清空选择。收起、换对话和卸载释放订阅及贡献，重开从概览开始。Shell 保留发送、停止和审批。


## 提交单次文本任务

1. 在「智能体与专家」选择有执行授权的 JSONRPC 专家。[输入区](src/views/ExpertTextComposer.tsx)先通过 Shell 核对原版本的执行能力。可用时显示专家 ID 和模型读取提示。输入非空原文，按 Enter 或点「提交任务」。输入法选词、连续按键和并发提交不会重复发送。没有技能标签也可以使用。
2. 在独立的[专家任务区](src/views/ExpertTurnPanel.tsx)核对目标、原文和有效期。[审批控制](src/views/ApprovalFlow.tsx)与网页摘要共享，只有「批准一次」与「拒绝」。首次执行结果分为即时消息、带本地句柄与初始状态的任务，以及发送未确认。外部内容按纯文本展示。本地停止、审批结果、根任务终态和远端状态分开显示。
3. [状态源](src/store/expert-turn.ts)根据会话记录只读恢复。活动任务约每 850 毫秒核对，待审批按到期时间调整，最长 10 秒。终态停止定时查询。目录失效提示仍会清除所有可见面板的旧内容并触发重新核权，旧按钮和过期回调不更新当前记录。关闭或隐藏只释放观察和本页连接。答复或停止丢回执时先读原调用，绝不自动重发。移除不确定的本地记录需要风险确认。

[Shell](../../../apps/app/components/layout/ExpertTurnShell.tsx)持有签名连接与执行动作。复用已迁入的 SlotCore、Notifier、Input、Button、Pill、DisclosureRow、MessageText 与配套样式。沿用 DeepSeek InputBar 的输入法和提交保护、ApprovalPanel 的决定和详情交互、Session 与 Connection 的重新核对与过期回调隔离。仅保存当前 Host 的原请求定位，连接容量不变。 [配置](../../../apps/server/README.md#native-expert-text) · [上游记录](../../../vendor/deepseek-harness/UPSTREAM.json)

### 原专家任务进度

[进度贡献](../../../apps/app/screens/sidepanel/index/ExpertTaskProgressContribution.tsx)挂在 `sidebar.task-progress`，与 Shell 共用同一 [Notifier 状态源](src/store/expert-turn.ts)。Slot 只接收展示值、订阅与原快照的刷新动作，无法从进度接口取得审批原文、答复、停止或清理方法。只有原本地执行终结、已批准且首次回执为 Task、又有查询或取消权限时，才会提供远端进度。仅有取消权限时不提供刷新按钮。[进度视图](src/views/ExpertTaskProgress.tsx)显示实际远端状态与查询提示。正文只在[结果区](#专家结果与本地-renderer)展示，进度接口不含正文和任务句柄。

点击「刷新远端任务」才接纳 GetTask。查询中禁止重复刷新，约每 850 毫秒核对本地快照，结算后停止。查询失败保留上次有效值，远端返回失败、已完成、已取消或已拒绝时停止提供刷新。「远端查询」切换到已核验正文。沿用 ToolRow 的状态提示，复用原样的 StateDot、Button 和样式。单独撤销贡献不会中断审批或任务。[交互测试](tests/expert-task.test.tsx)

### 原专家任务取消

[取消面板](src/views/ExpertTaskCancelPanel.tsx)位于 Shell。点击「取消远端任务」，核对专家和任务句柄，勾选风险提示后点「申请取消」。申请接纳后还要核对原发送任务、取消执行、资源、版本和期限，选择「批准一次」或「拒绝」。未勾选、Esc、切换任务、卸载只关闭确认。重复点击不创建第二次调用。拒绝或过期后如仍可取消，必须重新申请。授权缺失、原任务已终结、已有派发或未确认的请求不会提供新的申请入口。

本地停止只针对首次执行。取消审批决定不能证明已派发，调用结算也可能返回处理中或已完成。进度按最近核实的远端观察更新。取消结算正文、首次回执和最近有效查询可在同一个结果区分别查看。原样复用 RiskConfirmation、Modal、Button 及其样式，沿用 InputBar 的独立动作和 ApprovalPanel 的按审批身份挂载。审批等待期间只核对本地快照。进度 Slot 撤销不影响 Shell 的决定，关闭页面不取消远端任务。 [配置](../../../apps/server/README.md#native-expert-task-cancel) · [回执与重挂](../../../apps/app/lib/browseros/harness-expert-task.ts)

### 专家结果与本地 Renderer

[ExpertResultPanel](src/views/ExpertResultPanel.tsx) 使用 `source.result` 的 `getSnapshot`、`subscribe`。它与进度和 Shell 共用一个 Notifier 和原任务观察。只读状态源没有提交、刷新、取消或审批方法。组件只接收一个冻结的 `result`，不接收来源请求、会话句柄、连接和凭据。

[状态源](src/store/expert-turn.ts) 在分流前校验已批准的首次回执和远端原请求八项绑定，再生成[展示快照](src/store/expert-result.ts)。`schemaVersion: 1` 仅表示本地有界外部文本，最长 2048 个 UTF-16 码元，来源固定为 `external-agent-data`。即时 Message 仅有首次正文。Task 可以在以下回执间切换，每次只挂一份正文。

| 入口 | 版本依据 | 展示时机 |
| --- | --- | --- |
| 首次回执 | 发送线程 `throughSeq` | 已接收的 Message 或 Task。首次 Task 保留初始远端状态 |
| 远端查询 | 管理线程 `observedVersion` | 最近一次核验通过的 GetTask 结果。失败和进行中采用最近有效观察 |
| 取消回执 | 管理线程 `receipt.version` | 仅展示 `settled` 且有 `observation` 的结算。没有正文时明确标出 |

管理线程中版本较新的观察优先，发送线程的水位不参与大小比较。查看历史不改变进度和审批。新任务、新结果、权限失效或卸载会撤销旧组件。缺失、未确认、跨任务和损坏的远端数据不能覆盖合法首次回执。撤权时连首次正文一起清除。

[随包绑定表](../../../apps/app/screens/sidepanel/index/ExpertResultContribution.ts) 把 `reports` 映射到 `reports.text`，`support` 映射到 `support.answer`。两者分别以[报告原文和引文](src/views/ExpertTextRenderers.tsx)展示，字符与行数只统计已收到的文本。增加贡献时在本地指定 `pluginId`、`expertId`、`key`、`schemaVersion` 和组件，可用 `expertRevision` 限定已知版本。通用文本组件在挂载时绑定 Host 已核验的原专家版本。当前目录选项和正文均不决定组件。

`SlotRegistry` 对每次注入保留独占的专家、版本、回执来源和结果版本绑定。`SlotOutlet` 精确匹配 key、Schema 版本和该绑定对象。没有绑定、多个候选、重复 key、预先占位、加载中、版本不兼容及渲染异常均回退到本地 MessageText。禁止按文本解析 HTML、脚本、链接、业务字段、组件路径或权限。组件的展开、切换及排版按钮只修改本地展示状态。 [结果与重挂测试](tests/expert-result.test.tsx) · [历史与归属测试](tests/expert-task.test.tsx) · [类型契约](tests/registry.types.ts)

## 注册已授权的专家

[ExpertRegistrationPanel](src/views/ExpertRegistrationPanel.tsx) 由[设置页原入口](../../../apps/app/screens/mcp-settings/IntegrationsSection.tsx)按需挂载。选择专家并核对版本后才能点击「验证并注册」。筛选只匹配候选 ID，配置变化会撤回旧选择。确认时按打开的签名身份、批次、专家 ID 和版本发起一次注册。用户关闭弹窗时仅释放视图，Host 继续处理已接纳的批次。

[状态源](src/store/expert-registration.ts) 沿用 Notifier 和 WorkspaceManager 的在途失效合并。按钮只消费当前快照。原样迁入的 [Modal](../../../vendor/deepseek-harness/packages/client/ui-primitives/src/Modal.tsx) 使用当前文档的 Portal，复用 Button、Input、Pill 和配套样式。Esc 与遮罩关闭后焦点回到入口。跨页提示只携带前驱批次。既有 SlotCore 管理的 `sidebar.agent-list` 独立核权并更新。注册弹窗错开目录读取，按原批次重读候选或核对待确认的原请求。即使另一页已清除会话记录，仍以本页原键查询。

[签名适配器](../../../apps/app/lib/browseros/harness-expert-registration.ts) 在写出前登记原请求。写入或核对单次等待上限为 18 秒。断线、重新挂载或同一扩展会话内的 Host 重启只触发原键核对。未查到回执时可继续查询，明确结束核对前再读原请求。注册回执只确认持久化，实际可用性以目录为准。

## 移除运行时专家注册

在「智能体与专家 → 管理专家」中，[启停面板](src/views/ExpertSettingsPanel.tsx)只给同一批次、同一配置版本的运行时注册显示「移除」。预置项只显示启停操作。已禁用的注册也可移除。[确认交互](src/views/ExpertUnregistration.tsx)原样使用 DeepSeek Harness 的 [RiskConfirmation](../../../vendor/deepseek-harness/packages/client/ui-primitives/src/RiskConfirmation.tsx) 和样式。必须勾选再确认。内容超出窗口时先显示标题、专家 ID 和版本，按 Tab 可到达确认框。[焦点管理](src/views/useExpertDialogFocus.ts)使取消和 Escape 归还焦点，换批、身份改变或卸载使原勾选失效。

[状态源](src/store/agent-list.ts)复用 Notifier 和 `sidebar.agent-list`，按原视图、原行及注册 ID 防重。未确认时保留[原请求](src/store/expert-unregistration.ts)，重连或重开管理面板只读核对。空回执允许显式结束核对，结束前须再读一次。历史回执只说明该代已移除，同名新注册以签名快照为准。卸载仅释放视图资源。

## 已注册专家的配置换版

[管理行](src/views/ExpertSettingsPanel.tsx)只展示与原注册、配置版本和发现批次匹配的直接后继。需启用该项才可点击「切换配置」。[换版操作](src/views/ExpertConfigChange.tsx)与移除共用[风险确认](src/views/ExpertRiskButton.tsx)，沿用 DeepSeek 的 RiskConfirmation、Modal、Button、Pill 和样式。用户核对专家 ID、版本变化、端点及认证风险后勾选并确认。Escape、取消和过期快照都不发送请求。版本改变时不得沿用上次勾选。

[状态源](src/store/agent-list.ts)按视图、原行、原注册和启停修订提交一次。[回执状态](src/store/expert-config-change.ts)区分当前版本、历史成功、冲突和待核对。未确认时仅核对原请求，查空后才能显式结束核对。目录仍使用 Notifier 和原 SlotCore 注册。切换不会启动专家任务或代替 Shell 的审批与停止操作。

## 工作区读取进度

1. [侧栏适配器](../../../apps/app/lib/browseros/harness-workspace-progress.ts) 仅在普通窗口、原生接口可用且面板可见时监听扩展会话内的最近一条接纳回执。格式通过校验才显示「查看上次工作区读取」。入口出现不取票，回执上的旧状态也不用于展示。
2. 点击后，[工作区任务 Client](../../../apps/app/lib/browseros/harness-workspace-task.ts) 通过已有签名连接流程取新票，先核对 Host 代、Profile 和主体，再按原 Thread 与 Turn 调用 `turn/read`。快照的 Thread、Turn、`acceptedSeq` 必须与原回执一致。身份或快照不符时显示「暂时无法查询」。
3. 非终态在同一连接上从快照的 `throughSeq` 订阅原 Thread。只有原接纳的状态事件会唤醒合并的精确查询，事件本身不结算任务。订阅能力缺失、配额声明不足或旧 Host 明确不支持时，沿用设置页 750 毫秒间隔的串行查询。其他订阅错误停止观察，等待手动重连。
4. [状态源](src/store/workspace-task-progress.ts) 固定当前任务。其他页面接纳下一次读取后，「重新连接」仍核对原任务和水位，「收起」后才可选最新一条。终态立即释放连接并保留显示。「正在取消」仍需观察。断线、收起或卸载均不代表任务失败或取消。
5. [进度贡献](../../../apps/app/screens/sidepanel/index/WorkspaceProgressContribution.tsx) 随本地对话重挂。收起释放当前观察，最后一个订阅者离开、面板隐藏或页面退出还会停止存储监听。重新可见只恢复入口。聊天的 `conversationId` 只影响组件生命周期，工作区任务归属来自接纳回执。
6. 初查或跟随到 `completed` 后，[进度视图](src/views/WorkspaceTaskProgress.tsx) 在持有原授予 ID 的回执上提供「查看结果」。旧回执仍可查看进度。查看进度不申请新授权、不提交读取，也不核销设置页的取消尝试。

### 取消与核对原读取

[WorkspaceTaskShell](../../../apps/app/components/layout/WorkspaceTaskShell.tsx) 按对话持有进度和[停止控制](src/store/turn-interrupt.ts)。[操作区](src/views/WorkspaceTaskInterruptPanel.tsx)与进度 Outlet 独立挂载。撤下单个贡献仍保留 Shell 订阅。Slot 只取得原进度源，不能调用取消。聊天草稿、发送、聊天停止和网页摘要审批保持独立。

- 「取消本次读取」绑定已经查询的原任务与签名连接。按 Host 代、Profile、主体、Thread、Turn、接纳序号与设置页共用[会话记录](../../../apps/app/lib/browseros/harness-workspace-pending-interrupt.ts)和 Web Lock。无法登记时侧栏不提交。一次点击至多发送一条 `turn/interrupt`，参数只有原 Thread 与 Turn。
- [适配器](../../../apps/app/lib/browseros/harness-workspace-interrupt.ts)校验响应目标与进度水位。同水位不同状态、旧快照和迟到的旧尝试都不能核销新记录。「正在取消」继续观察到终态。派发前授权复核失败时显示 Host 的「已中断」。如果返回「已完成」，沿用下方预览流程。断线、隐藏、收起与切换对话只释放本地资源。
- 响应未确认时，重新挂载只恢复同一扩展会话、同一身份下的核对入口。点击「核对原任务状态」才重新取票，按所选尝试查询原 `turn/read`。不重新提交读取、申请授权或重发取消。原尝试仍匹配且快照允许取消时，用户才可在该连接上「再次取消本次读取」。设置页隐藏的尝试仅在查看该任务时可见。收起后回到最近一次接纳入口。

### 查看工作区原结果

点击后，[预览适配器](../../../apps/app/lib/browseros/harness-workspace-preview.ts) 为本次展开独立取票并复核原 Host 代、Profile 和主体。在同一连接上先启用 `workspace/read/grant/watch`，再用 `workspace/read/grant/current` 核对原授予 ID。授权不匹配或 Host 不支持监听时，保留已确认的终态并提示检查设置。重新选择同一路径不能恢复旧授权。

`workspace/read/result` 只提交原 Thread、Turn。原接纳序号及进度水位在状态查询时核对。[Host](../boot/src/factories/workspace-read-result.ts) 从原成功派发的结算中取值，交付时复核授予。Client 校验[响应结构与 UTF-8 字节数](../protocol/src/app/workspace-read.ts)，再核对原目标。文件变动不会触发重新读盘。预览最多 8,192 字节，不切开字符，明确显示「空文件」或「已省略 N 字节」。

[结果面板](src/views/WorkspaceReadPreviewPanel.tsx) 只取得正文、总字节数、省略字节数和失效信号，不接收身份、路径、票据或连接。查询和显示期间保留一条授权监听连接。撤权、断线或换代会使在途和已显示结果同时失效。「隐藏结果」、收起、切换对话、面板隐藏和卸载会清空正文并释放连接。再次查看或「重试读取」都要重新核验。正文不进入进度快照和会话存储。

## 页脚提交工作区读取

[工作区读取贡献](../../../apps/app/screens/sidepanel/index/WorkspaceReadSubmitContribution.tsx)和「网页摘要」共用对话级 `sidebar.footer`。两个操作由 SlotCore 分别注册和撤销，位于聊天表单之外。「工作区读取」仅在有原生目录选择与连接接口的普通窗口显示。展开才建立签名连接。按 Escape 收起并交还焦点。切换聊天、隐藏和卸载会释放本地监听和连接，Host 继续管理已接纳的任务。

- [面板](src/views/WorkspaceReadSubmitPanel.tsx)使用原样迁入的 [Input](../../../vendor/deepseek-harness/packages/client/ui-primitives/src/Input.tsx)、配套 CSS Modules 和已有 Button。只接收受控的相对路径、状态与操作。不会收到根目录、票据或 Client。多行草稿和聊天发送、停止、审批仍由 Shell 管理。
- [侧栏和设置页共用的提交逻辑](../../../apps/app/lib/browseros/harness-workspace-submit.ts)提取 `WorkspacePicker` 的选择、忙碌与重试交互和 `NativeDirectoryFlow` 的单次选择、取消与卸载保护。点击同步进入 Chromium 选择器。取消保留原输入，换目录后以 Host 新快照为准。无授权不能提交。相对路径提示仅帮助输入，实际文件访问由 Host 核验。
- [专用 Client](../../../apps/app/lib/browseros/harness-workspace-task.ts)在原连接创建 Thread，按原请求键、工作区和路径[登记待核对记录](../../../apps/app/lib/browseros/harness-workspace-pending-admission.ts)。发送前再检查原连接与授权。只将匹配原 Thread 的接纳回执交给已有进度入口。较早登记的迟到回执不能挤掉较新任务。
- 未确认时点「核对原回执」。重挂只列同一 Host 代、Profile、主体的记录，选择后才用完整原请求查接纳和原 Turn。查空且原授权仍有效时可显式「重试原请求」。授权更换或撤销后仍能核对，不能改投新目录。会话登记失败时只在当前组件保留未知请求，切换对话或重载后无法恢复。侧栏与设置页继续使用同一份预览撤权和原任务取消机制。
- 列表每行和锁定的原请求均可打开[移除确认](src/views/AdmissionDismissConfirmation.tsx)。与[网页摘要](src/views/BrowserAdmissionActions.tsx)共用受控勾选、取消、确认及焦点恢复。确认区只接收标题、可选相对路径和当前选择绑定的动作。路径按纯文本显示。输入法组合期间的 Escape 不退出，普通 Escape 只取消当次确认。重新打开须重新勾选。
- [扩展控制器](../../../apps/app/lib/browseros/harness-workspace-admission.ts)在签名连接匹配时才提供列表和路径。另一页移除或结清原登记后，撤下对应的确认和重试，停止该项的只读核对，保留无关草稿。仅本页的请求只清理内存，旧版登记序号 0 仍走存储锁。移除不会触发授权、读取、重试或任务取消。重新输入后仍要显式提交。

## 页脚提交网页摘要

[侧栏](../../../apps/app/entrypoints/sidepanel/App.tsx)注册 `browseros.browser-submit`。[Chat](../../../apps/app/screens/sidepanel/index/Chat.tsx) 按对话挂载 `sidebar.footer`，经 [ChatFooter](../../../apps/app/screens/sidepanel/index/ChatFooter.tsx) 的可选辅助区放在聊天表单外。输入、发送、停止和审批始终由 Shell 管理。新标签页不挂载本入口。

- [提交面板](src/views/BrowserTurnSubmitPanel.tsx)只接收候选、当前选择、状态文本与受控动作。鼠标展开保留草稿焦点，按 Escape 收起并将键盘焦点交还入口。可见高度不足时将选页和授权排成两行。
- [扩展贡献](../../../apps/app/screens/sidepanel/index/BrowserTurnSubmitContribution.tsx)先确认签名接口可用且承载窗口为非隐身窗口。展开才[列出普通窗口中的已加载网页](../../../apps/app/hooks/use-harness-browser-tabs.ts)。无默认目标。导航、同地址重载、移除和替换同步清空选择，迟到的列表不能恢复授权目标。
- 用户点击后，[提交适配器](../../../apps/app/lib/browseros/harness-browser-submit.ts)在同一手势中调用 Chromium 授予原 Tab 主文档。授权确认后才握手、创建固定根 Thread 并提交一次。授予和提交各阶段检查选择、有效期与视图生命期。新授权替换上次授权。收起、隐藏、切换对话和卸载不取消 Host 已接纳的任务。
- 确认接纳后自动收起，提示可查看进度、已有更新任务或回执未保存。展开可看任务 ID。断线、回执丢失或目标不一致时保留「接纳未确认」，本页锁住重复提交。

### 网页摘要接纳核对与记录移除

- [会话登记](../../../apps/app/lib/browseros/harness-browser-pending-admission.ts)与工作区共用严格解析、按身份与原请求键去重、Web Locks 和带代次的变更监听。提交前写入 Host 代、Profile、主体、原 Thread、请求键、授予指纹和顺序号。原始授予、票据、标题、地址及输入均不写会话。登记失败时仅可在本页核对。发送前失效或收到明确拒绝会撤销本次登记。
- [恢复控制器](../../../apps/app/lib/browseros/harness-browser-admission.ts)只在可见的设置卡片或展开的页脚监听记录。重挂有候选时先换票握手，按同一 Host 代、Profile 和主体过滤。Slot 只收到展示序号、提示和绑定动作。点击「核对原回执」才以新票据和固定摘要指令调用 `browser/turn/admission`。查空、冲突或断线保留待核对项，可再次手动查询。全程不申请 Tab 授予、不重发原请求、不答复审批。
- 命中后在同一连接调用 `browser/turn/approval/read`，校验 Thread、Turn、接纳序号、请求键及驱动。确认后按原顺序发布最近回执，再精确移除该项。其他页面重读会话，旧回执不能覆盖新任务。若最近回执已写入但清理失败，可按原序号再次核对，不重复写入。隐藏、卸载和切换对话会释放本视图的连接、监听与正在排队的锁请求。
- 不再需要核对某一项时，在[侧栏页脚](src/views/BrowserTurnSubmitPanel.tsx)或[设置卡片](../../../apps/app/screens/mcp-settings/HarnessBrowserTurnCard.tsx)点击该行「移除待核对记录」。[共用面板](src/views/BrowserAdmissionActions.tsx)标明目标和重复提交风险。勾选后才可「确认移除」。点击「取消」或在确认区按 Escape 返回列表。确认不会跨收起、重挂或列表换代保留。
- [移除操作](../../../apps/app/lib/browseros/harness-browser-pending-admission.ts)复用[会话锁内重读和匹配](../../../apps/app/lib/browseros/harness-session-receipt.ts)，只清除同一 Host 代、Profile、主体、Thread、请求键、授予指纹及序号的登记。序号 0 仅解除本页等待。存储失败可重新确认。原记录在另一页消失时，停止对应的只读查询，迟到回执不能恢复入口或顶替新任务。
- 移除不调用业务 RPC，不申请新授予，也不删除最近回执或审批尝试。原任务是否已接纳仍由 Host 判定。移除后选页恢复为空，用户须重新选页并点击授权按钮才能提交新请求。

## 网页摘要进度

1. 侧栏页脚和[设置页](../../../apps/app/screens/mcp-settings/HarnessBrowserTurnCard.tsx) 在用户手势中取得原 Tab 授予。提交前登记原请求和本地顺序号，确认接纳后才发布[最近回执](../../../apps/app/lib/browseros/harness-browser-receipt.ts)。最近回执在会话内只保存 Host 代、Profile、主体、根任务接纳回执和排序信息。跨页迟到的旧回执不能覆盖新回执，未确认的提交不会替换上次可查任务。
2. [网页摘要贡献](../../../apps/app/screens/sidepanel/index/BrowserTurnProgressContribution.tsx) 与工作区和专家任务贡献共享 `sidebar.task-progress` 列表。Shell 只挂载一个 SlotOutlet。各贡献只绑定本实例的进度源，不向其他贡献传递查询动作。无原生接口、隐身、无有效回执或面板隐藏时不显示入口。
3. 点击「查看上次网页摘要」才通过[签名适配器](../../../apps/app/lib/browseros/harness-browser-progress.ts)取票、握手并核对 Host 代、Profile 和主体。[共享观察](../../../apps/app/lib/browseros/harness-browser-turn-watch.ts)先绑定原 Thread、根 Turn 和 `acceptedSeq`，再从 `browser/turn/approval/read` 读取状态与有效审批。即使委派尚未创建或详情保持折叠，原根提交也会触发补查。点击「刷新」只重查根任务。仅网页授权变化而无线程提交时也可这样核对。
4. [进度状态源](src/store/browser-turn-progress.ts)只接纳水位不倒退、同水位状态一致的快照。`running` 可同时有待审批委派。审批到期或失效可单独撤下提示。新的有效审批仅交付当前 Shell。另一页决定或停止后，侧栏自动更新。收到 `ended` 后必须查到真实终态，证据冲突时停止展示操作并提供「重试」。
5. 根任务 `completed` 时显示「任务已结束」。仅有原任务读取动作时才提供「查看摘要」。点击后核对 Host 代、Profile 和主体。若同一原接纳仍有观察连接，可共用它，否则重新取票。[共享查询](../../../apps/app/lib/browseros/harness-browser-turn.ts) 只把原 `threadId`、`turnId` 发给 `browser/turn/result/read`。Client 校验结果结构、Item 序号及 65,536 字节上限。非空结果还须匹配原 Thread、Turn 和 `acceptedSeq`，且 `throughSeq` 不早于完成快照。
6. [正文面板](src/views/BrowserTurnSummaryPanel.tsx) 逐字显示 Host 核准的根任务正文，保留换行，长文在面板内滚动。即使根任务已结束，拒绝委派和快照受限也可能返回 `summary: null`，此时显示「本次任务暂无网页摘要」。读取失败可「重试读取」，只重查结果。正文仅保存在展开的面板内，「隐藏摘要」清空正文并保留进度。
7. 同一身份下，已展开的进度及正文查询保持原接纳，收起重开才切到最新任务。切换 Host 代、Profile、主体或对话，隐藏面板或卸载时，清理本视图的等待、定时器及监听，丢弃迟到回复。原任务由 Host 管理。

两项进度复用 [任务状态源](src/store/task-progress.ts)、[会话身份与监听](../../../apps/app/lib/browseros/harness-session-receipt.ts) 和 [面板可见性处理](../../../apps/app/lib/browseros/harness-sidebar-progress.ts)。终态立即结束进度观察。结果读取单独绑定当前视图和调用方的取消信号。网页摘要的根进度和展开的详情共用一条签名连接。终态回读和在途 Shell 操作结束后释放连接。工作区仍可用另一条连接在结果可见期间持续监听授权。两份长文本同时展开时分别限高和滚动，保留聊天输入区。

## 网页摘要委派详情

在 `sidebar.task-progress` 的[网页摘要进度](src/views/BrowserTurnProgress.tsx)下，取得有效根快照后，点击「Browser 委派详情」或在标题上按 Enter、空格展开。[详情面板](src/views/BrowserTurnDelegationPanel.tsx)按独立事实显示原审批、委派调用、Browser 子任务和原生 AX 快照。根任务是否记录子任务结果单独提示。子任务已完成、AX 失败时仍显示实际失败。摘要另走正文读取。

[详情状态源](src/store/browser-turn-delegation.ts)沿用 Notifier。展开时才加入[原任务观察](../../../apps/app/lib/browseros/harness-browser-delegation-watch.ts)，只增加 `browser/turn/delegation/read`。两种查询各自串行，读取时收到多次变化只再补查一次。详情上的「刷新」只核对委派。详情慢或查询失败不阻塞原根进度。收起详情、撤销 Slot 贡献时保留 Shell 持有的根观察。原根已结束时仍可单次核对委派。

[断线恢复](../../../apps/app/lib/browseros/harness-browser-turn-watch.ts)在每次查看期间最多自动重连三次。根进度显示「正在重连」时，旧审批和停止操作失效。换票核对原身份、重新订阅并补查根任务及仍展开的详情。旧响应不能覆盖新代快照。重连耗尽时显示「重试」。仅旧 Host 或明确缺少订阅能力时回到手动刷新。授权或接纳冲突不会触发降级。

[签名适配器](../../../apps/app/lib/browseros/harness-browser-delegation.ts)只接受原身份、原根接纳和不早于根快照的读取结果。相同的父流水位不能替换审批、父调用或结算，但子流水位可以自行推进。查询随原视图和当前展开的生命周期释放。即使根进度观察已结束，仍可核对委派。Shell 继续负责输入、发送、审批与停止。窄侧栏内进度和控制区可滚动。

沿用 SlotCore、StateDot、Button、MessageText 和 Notifier。原样迁入 DisclosureRow、配套 CSS 和图标类型，仅提取下箭头。ToolRow 仅沿用受控展开和状态展示交互。[上游登记](../../../vendor/deepseek-harness/README.md#client-ui-的委派详情) · [React 与订阅测试](tests/browser-turn-delegation.test.tsx) · [签名验收](../storage/README.md#browser-sidebar-delegation)

## 网页摘要审批

[BrowserTurnShell](../../../apps/app/components/layout/BrowserTurnShell.tsx) 按对话创建进度、审批和停止状态源。[审批面板](src/views/BrowserTurnApprovalPanel.tsx) 与任务进度 Outlet 并列。业务贡献的快照只带待批提示。审批内容、答复、核对操作和连接均不放进 Slot。输入、发送和停止始终由聊天布局管理。

1. 查看网页摘要进度期间，有效的原根委派会自动显示原因、操作、资源范围、到期时间和任务 ID。长说明支持键盘滚动。收起、刷新和到期撤下旧按钮。单项渲染异常局部降级。
2. [审批状态源](src/store/browser-turn-approval.ts) 同步锁定「批准一次」和「拒绝」，仅接受仍在展示的请求。[签名适配器](../../../apps/app/lib/browseros/harness-browser-approval.ts) 与原设置页共用。点击后优先借用同一原接纳的签名连接，核对原身份、登记尝试并重读原任务。审批 ID、调用、策略、参数或展示内容变化时不答复。决定回执只确认持久记录，执行结果仍查原任务。
3. [扩展会话登记](../../../apps/app/lib/browseros/harness-browser-approval-attempt.ts) 只保存原身份、接纳与核对所需标识，登记失败不提交。结果未确认时保留「核对审批回执」。重新挂载、切换对话或收到同一身份的新任务后，仍可按原目标手动核对。核对项与当前观察的身份、Thread、根 Turn 及接纳序号完全匹配时共用连接。查无决定或查询失败时保留入口，核对成功显示 Host 记录的实际决定和序号。核对不重答、不再取 Tab 授予。
4. 面板隐藏、身份变化或卸载时停止监听、关闭本视图的连接、清除审批详情并丢弃迟到响应。重新显示只在本地发现待核对项。接纳和审批的持久事实由 Host 保存。

## 网页摘要停止与核对

[BrowserTurnShell](../../../apps/app/components/layout/BrowserTurnShell.tsx) 在进度 Slot 外直接挂载 [TurnInterruptPanel](src/views/TurnInterruptPanel.tsx)。网页摘要和工作区读取各持有独立的[停止状态源](src/store/turn-interrupt.ts)，工作区保留原有导出。卸载单个贡献不影响停止、审批或聊天操作。

1. 查看原根任务后，只有已核验且仍可停止的快照才显示「取消本次摘要」。点击后立即撤下这次查询的审批按钮。停止不产生审批决定，也不会清除待核对的审批回执。重新查看仍由 Host 返回有效审批。
2. [签名适配器](../../../apps/app/lib/browseros/harness-browser-interrupt.ts)复核同一签名连接的原 Host 代、Profile、主体，登记成功后才发一次 `browser/turn/interrupt`。只提交原 Thread、根 Turn 和接纳序号。工作区与网页摘要复用[会话登记逻辑](../../../apps/app/lib/browseros/harness-session-interrupt.ts)，存储槽分别独立。短锁保护同一槽的读写，网页摘要另按原接纳即时试取发送锁，两页同时点击不会排队重发。如果登记或清理还在等锁，收起或卸载视图会终止这次等待。已发出的取消仍由 Host 处理。
3. [取消登记](../../../apps/app/lib/browseros/harness-browser-pending-interrupt.ts)只含原身份和接纳回执、尝试 ID 及点击时的水位。重挂只恢复核对入口。点击「核对原任务状态」后，单独读取所选根任务，接纳和水位必须匹配。仍在运行且尝试未被替换时才提供「再次取消本次摘要」。收起后可回到最新接纳。普通刷新、核对和恢复都不自动重发。
4. 「正在取消」继续观察至实际终态。根状态先到时撤下按钮，原视图继续等待取消回执。此后收起进度会立即解除本页等待，迟到响应不能改写 Shell，未确认的原尝试仍可核对。迟到的「正在取消」不能覆盖已确认的终态。自动回读不消费待核对记录，也不解锁「再次取消」。明确答复或用户主动查询确认进入收尾或终态后，按尝试 ID 精确清理。任务抢先完成时，正文仍须满足实际完成水位。

## 复用与差异

`client-ui-expert-tabs` 复用既有 SlotCore、Notifier、Button、Pill、DisclosureRow、MessageText 与样式。提取 ConversationSession 的按 ID 回退、PluginsSettingsSection 的键盘导航和 scoped-slots 的单项挂载。仅保留当前标签实例，加载旧版本明细的组件不能藏在后台。Codex 的 Agent 选择器和窄栏标签仅作行为对照。[来源与测试映射](../../../vendor/deepseek-harness/UPSTREAM.json) · [React 交互与生命周期](tests/expert-tabs.test.tsx) · [签名双面板](../storage/tests/acceptance/sidebar-expert-tabs.ts)

直接使用 DeepSeek Harness 的 [SlotCore](../../../vendor/deepseek-harness/packages/client/ui-slots/src/index.ts) 完成注册、排序、声明通知、快照与级联撤销。提取其 React 注册实例 key 和局部错误边界，用 React 19 的 `useSyncExternalStore` 订阅。按同步声明订阅适配上游 `SlotRegistry.inject`，用前端实例管理释放函数，无需 Cordis Service、上游 Session 或 Store。Codex 的 Rust TUI 用作会话归属、路由、审批和中断职责的行为对照。提交、源文件 SHA-256、符号和测试对应见 [UPSTREAM.json](../../../vendor/deepseek-harness/UPSTREAM.json) 中的 `client-ui-slot-core` 和 `client-ui-sidebar-header`。

原样使用 DeepSeek [Notifier](../../../vendor/deepseek-harness/packages/client/runtime/src/client/sessions/notifier.ts) 的微任务合并和订阅释放。沿用 `ProjectionValueStore.channel` 的 `HostObservable` 形式，用 React 19 订阅整份稳定快照。原生链路使用已有 [Harness Client](../client/README.md) 的稀疏水位、重放和退订，未引入上游连续序号的 Session、连接协议或选择器 shim。Codex 的线程路由和活跃任务退订测试用于核对退出只释放视图的边界。见 `client-ui-workspace-notifier` 和 `client-ui-workspace-progress` 两项来源记录。

原样复用 DeepSeek [StateDot](../../../vendor/deepseek-harness/packages/client/ui-primitives/src/StateDot.tsx)、CSS Modules 样式及类型声明。通过最小入口接入当前 React 19 与 clsx，在侧栏局部绑定颜色并保留可访问的状态文字。提取 `sessionStatuses` 的待批展示顺序，沿用本项目的原任务查询。Codex 的线程路由、待审批提示和退出行为用于验证视图归属。见 `client-ui-state-dot` 和 `client-ui-browser-progress`。

原样复用 DeepSeek [MessageText](../../../vendor/deepseek-harness/packages/client/ui-primitives/src/markdown/MessageText.tsx) 与[配套样式](../../../vendor/deepseek-harness/packages/client/ui-primitives/src/markdown/MessageText.module.css)。摘要和工作区正文按字面文本显示，Markdown、HTML、链接和图片均不解析。DeepSeek 的 `turn-tail` 和 Codex 的 `TurnItemsView`、`handle_turn_complete` 用于核对完成状态与结果可用性的区别。摘要资格由[本项目 Host](../boot/src/factories/browser-turn-result.ts)判定。见 `client-ui-message-text` 和 `client-ui-browser-summary`。

工作区协议只返回字节前缀，缺少 DeepSeek `ReadBlock` 和 `readCardModel` 要求的行号和完整行数。沿用原始 MessageText，字节提示由外层面板负责。Codex `fs/readFile` 按路径发起新读取，侧栏使用现有已结算结果查询。参考其 `WatchKey` 与线程路由按连接和视图释放监听。见 `client-ui-workspace-preview`。

原样复用 DeepSeek [Button](../../../vendor/deepseek-harness/packages/client/ui-primitives/src/Button.tsx) 和[样式](../../../vendor/deepseek-harness/packages/client/ui-primitives/src/Button.module.css)。提取 `ApprovalPanel` 按请求重挂、详情独立滚动和答复防重交互。上游的会话答复与输入框替换机制不适用于签名审批。Codex 的线程路由、审批 ID 与已结清请求恢复规则用作行为对照。见 `client-ui-button` 和 `client-ui-browser-approval`。

工作区读取和网页摘要取消沿用同一 Button、CSS Modules 和 Notifier。提取 DeepSeek `InputBar` 的独立停止键、停止图标、禁用和鼠标焦点保持交互。上游按会话或子 Agent 寻址，侧栏只操作已核验的原 Turn。参考 Codex 对同一 Turn 合并重复中断及终态匹配清理的行为，不按后来的活动 Turn 改投。见 [client-ui-workspace-interrupt 和 client-ui-browser-interrupt](../../../vendor/deepseek-harness/UPSTREAM.json)。

页脚沿用原样迁入的 SlotCore、Button 和配套 CSS Modules。提取 DeepSeek `ConversationRoot` 在常驻输入框旁放置辅助操作的方式，以及 `InputBar` 的鼠标焦点保持和禁用交互。沿用原生下拉框和签名 Client。Codex 的按原线程确认提交与断线处理用于核对生命周期。详见 [client-ui-browser-submit](../../../vendor/deepseek-harness/UPSTREAM.json)。

接纳核对沿用迁入的 Button、样式和 SlotCore。提取 DeepSeek 会话重同步时淘汰旧请求、按原键等待确认的交互，参考 Codex 按原提交确认的职责划分。签名短连接、扩展会话和 SQLite 接纳事实分别由本项目管理。 [来源与验证映射](../../../vendor/deepseek-harness/UPSTREAM.json)

移除确认继续使用原样迁入的 Button、CSS Modules 和 SlotCore。提取 DeepSeek `PopupSelectController` 的原选项绑定、防重复确认与失效保护，适配 `RiskConfirmation` 的说明、受控勾选和取消操作。以行内确认保留 Shell 的输入和审批区域。Codex 的恢复草稿和提示关闭行为用于核对原请求归属与草稿保护。来源及差异见 `client-ui-browser-admission-dismiss`。

## 验证

从 `packages/browseros-agent` 运行。最后一步使用带 `chrome.sidePanel.browserosToggle` 的 BrowserOS Chromium，在临时 Profile 中加载 WXT 生产目录，检查原生侧边栏、打开设置、草稿、会话切换、重载和关闭重开。测试使用本地加载的扩展，不需要启动 Host。

```powershell
bun run --filter '@browseros/harness-client-ui' typecheck
bun run --filter '@browseros/harness-client-ui' test
bun run --filter '@browseros/app' typecheck
bun run ./scripts/run-bun-test.ts --cwd=apps/app ./apps/app/screens/sidepanel ./apps/app/screens/mcp-settings ./apps/app/lib/browseros ./apps/app/hooks/use-harness-browser-tabs.test.tsx
Push-Location apps/app
try { bun x --no-install wxt build } finally { Pop-Location }
bun apps/app/tests/acceptance/verify-harness-sidebar.ts ..\..\..\chromium\src\out\Default_browseros_x64\chrome.exe
```

同一验收脚本在无原生 API 的构建中检查目录、页脚、进度、取消与审批隐藏。有 API 但无匹配 Host 时，检查待核对的网页摘要只显示重连提示且隐藏未验证的记录、未验证的工作区记录不展示路径或移除按钮、授权查询失败后的重试提示、显式选页、同址重载失效、Escape 收起与草稿、双进度入口、独立失败降级、两类任务的取消核对与较早的网页摘要审批核对、重挂恢复与按钮样式。签名验收另在临时 Profile 的已有签名扩展中挂载由当前源码构建的 Shell、停止面板、审批面板、页脚和进度贡献。[工作区进度](../storage/README.md#workspace-sidebar-progress)和[提交故障场景](../storage/README.md#workspace-sidebar-submit)使用预置目录的编译夹具，交互式目录选择使用编译产品 Host，[网页摘要验收](../storage/README.md#browser-sidebar-progress) 使用编译产品 Host 和本地模型响应夹具。

Windows 签名验收从同一目录运行。`$browser` 为包含签名扩展、原生侧栏和 Harness 连接接口的 BrowserOS Chromium 可执行文件路径，`$extensionId` 为该构建内的签名扩展 ID。

```powershell
bun run build:harness:native:windows
bun run verify:harness:native:windows "$browser" "$extensionId" --expert-directory
bun run verify:harness:native:windows "$browser" "$extensionId" --startup-profile
bun run verify:harness:native:windows "$browser" "$extensionId" --workspace-admission-dismiss
bun run verify:harness:native:windows "$browser" "$extensionId" --workspace-sidebar-submit
# 交互验收时选择控制台打印的临时 workspace 目录
bun run verify:harness:native:windows "$browser" "$extensionId" --workspace-sidebar-picker
bun run verify:harness:native:windows "$browser" "$extensionId" --workspace-sidebar-progress
bun run verify:harness:native:windows "$browser" "$extensionId" --workspace-sidebar-cancel
bun run verify:harness:native:windows "$browser" "$extensionId" --browser-sidebar-progress
bun run verify:harness:native:windows "$browser" "$extensionId" --browser-sidebar-submit
bun run verify:harness:native:windows "$browser" "$extensionId" --browser-sidebar-cancel
```

[契约编译用例](tests/registry.types.ts) · [注册和声明生命周期](tests/registry.test.ts) · [状态源](tests/workspace-task-progress.test.ts) · [React DOM 回归](tests/slot-outlet.test.tsx) · [扩展适配器](../../../apps/app/lib/browseros/harness-workspace-progress.test.ts) · [原生侧边栏验收](../../../apps/app/tests/acceptance/verify-harness-sidebar.ts)

[网页摘要状态测试](tests/browser-turn-progress.test.ts) · [正文面板测试](tests/browser-turn-summary.test.tsx) · [会话回执测试](../../../apps/app/lib/browseros/harness-browser-receipt.test.ts) · [签名查询适配测试](../../../apps/app/lib/browseros/harness-browser-progress.test.ts) · [原结果校验测试](../../../apps/app/lib/browseros/harness-browser-turn.test.ts)

[Shell 审批测试](tests/browser-turn-approval.test.tsx) · [签名答复与回执核对](../../../apps/app/lib/browseros/harness-browser-approval.test.ts) · [跨页尝试登记](../../../apps/app/lib/browseros/harness-browser-approval-attempt.test.ts)

[共用停止控制测试](tests/turn-interrupt.test.tsx) · [原任务取消、跨页及重挂测试](../../../apps/app/lib/browseros/harness-browser-interrupt.test.ts) · [签名 Chromium 取消验收](../storage/README.md#browser-sidebar-cancel)

[页脚面板测试](tests/browser-turn-submit.test.tsx) · [选页与监听](../../../apps/app/hooks/use-harness-browser-tabs.test.tsx) · [签名提交与回执](../../../apps/app/lib/browseros/harness-browser-submit.test.ts) · [Windows 侧栏提交实测](../storage/README.md#browser-sidebar-submit)

[原请求签名查询与重挂](../../../apps/app/lib/browseros/harness-browser-admission.test.ts) · [跨页登记与精确清理](../../../apps/app/lib/browseros/harness-browser-pending-admission.test.ts) · [请求及回执丢失的签名实测](../storage/README.md#browser-sidebar-submit)

[读取面板与聊天控制](tests/workspace-read-submit.test.tsx) · [授权、提交、核对与重挂](../../../apps/app/lib/browseros/harness-workspace-submit.test.ts) · [Windows 目录选择和签名提交](../storage/README.md#workspace-sidebar-submit)

[移除确认和取消](tests/browser-admission-actions.test.tsx) · [与原工作区登记的兼容性](../../../apps/app/lib/browseros/harness-workspace-pending-admission.test.ts) · [设置页与侧栏竞争](../storage/README.md#browser-sidebar-progress)

## 普通原生对话的模型与预设

`PresetPanel` 在输入区按需读取配置。`ModelSelectPanel` 只让用户选择精确兼容组合。`createModelPreset` 独立管理当前面板的暂存、最近接纳和重连后重核。对端面板的提交不消费本地选择，旧响应不更新新主体。

## 原生技能查看与原文件授权

`./services` 导出 `ServiceCatalogPanel` 和 `SkillPanel`。技能阅读只消费原版本引用，使用 Notifier、DisclosureRow、Button、Pill、StateDot 和 MessageText。迟到响应按请求所有者隔离，文档隐藏或卸载撤下正文。

## 出站 MCP 目录和显式发现

`McpPanel` 与 `SkillPanel` 共用 `ServiceCatalogPanel` 生命周期。技能和 MCP 共用 [createServiceDirectory](src/store/service-directory.ts)。每个连接每类目录同时只保留一个读取，突发提示先撤销旧投影，再合并补查。已发出的技能正文读取与显式发现各自占一个名额直至结算。`createMcpPanel` 丢弃失效行并限制主动发现。响应丢失或重挂只读已发布状态。目录展示独立于任何执行操作。

## Jobs 任务中心

[JobListPanel](src/views/JobListPanel.tsx) 通过 [共享目录](src/store/task-directory.ts) 读取固定页窗，单飞合并提示。列表按持久顺序展示，活动任务才更新时长。详情区将八种 Job 状态与原执行分开显示。目录内按 Esc 收起详情并返回原行。输入法组合期间不处理。弹窗挂在文档根节点，[确认焦点](src/views/useExpertDialogFocus.ts)与[目录按键](src/views/TaskControls.tsx)隔离，关闭确认不会同时收起底层任务。取消必须确认风险，未知请求只有原记录核对入口。

## 工作流执行与节点详情

[工作流面板](src/views/WorkflowRunPanel.tsx) 使用后台目录的窗口、选择与确认机制。共用一个观察通道，按原身份往返父任务和运行。节点行提取 DeepSeek `StatusDisclosure`，未完成及跳过的节点保持展开，已完成节点可手动展开。取消留在 Shell，工具派发、调用结算、节点状态和运行状态分别展示。

## 执行诊断、上下文与签名下载

[DiagnosticsPanel](src/views/DiagnosticsPanel.tsx)共用于原生会话、原执行和后台任务。展开才读取。区分诊断时间窗、组装时水位、当前持久水位、估算、计量上界及实际用量。公开压缩与内部检查点分别显示。[ArtifactPanel](src/views/ArtifactPanel.tsx)使用既有风险确认，生成和保存分别需要用户操作。只接受原视图的受管引用，关闭、撤权和中止清空状态。

## 原执行驱动、配置和子委派

原执行行和网页摘要进度共用 `AgentExecutionPanel`。`createExecutionBinding` 绑定会话身份及原轮次。`createTaskDetail` 和 `useTaskDetail` 共享一次在途读取、释放和重挂。能力说明不会生成新的可执行按钮，原委派行继续负责父子事实。

## 变更记录

- 2026-12-22 PR-16 阶段 D 联调确认框焦点、主题标记与 Esc 归属，验证三个视口下的后台、工作流和导出视图。[验收报告](../../../GensideAI_Native_Harness_PR16_Stage_D_Acceptance.md)

- 2026-12-22 PR-16 阶段 F 抽取历史和确认窗口共用的焦点循环，补充签名组件故障及同 ID 恢复验证。

- 2026-12-22 PR-16 阶段 E 联合 明确受管空目录及旧端、未授权状态的不同交互。 [验收记录](../../../GensideAI_Native_Harness_PR16_Stage_E_Acceptance.md)

- 2026-12-22 PR-16 第五十五片 在原六个 Slot 与原生执行详情内显示提纲，避免过期回调。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-browser-page-outline)

- 2026-12-22 PR-16 第五十四片 支持精确标签、双 Renderer、异常回退和卸载。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-client-plugins)

- 2026-12-22 PR-16 第五十三片 原生服务增加独立的插件管理视图，复用已有交互组件和观察连接。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-host-plugins)

- 2026-12-21 PR-16 第五十二片 以共用状态源和局部异常边界接入诊断、上下文与导出，不增加 Slot。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-diagnostics)

- 2026-12-21 PR-16 第五十一片 接入工作流选择、检查点和有界节点视图。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-workflow)

- 2026-12-21 PR-16 第五十片 验证八态、过期回复和 StrictMode 重挂。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-jobs)

- 2026-12-21 [阶段 C 联合验收](../../../GensideAI_Native_Harness_PR16_Stage_C_Acceptance.md) 合并目录提示，验证单页容量、窄屏配置、Esc 关闭、草稿保留和执行详情隔离。

- 2026-12-21 PR-16 第四十九片 加入驱动与配置视图，独立隔离读取失败和过期响应。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-agent-execution)

- 2026-12-21 PR-16 第四十八片 增加出站 MCP 服务状态与显式发现视图。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-mcp-inventory)

- 2026-12-21 PR-16 第四十七片 增加原生设置区及显式阅读。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-skill-directory)

- 2026-12-21 PR-16 第四十六片 增加下一次选择及已接纳版本展示。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-chat-presets)

- 2026-12-21 PR-16 第四十二片 接入原生目录和历史正文的独立普通对话输入及接纳核对，复用 Button、StateDot、Notifier 和确认控件。 [阶段 B 验收](../../../GensideAI_Native_Harness_PR16_Stage_B_Acceptance.md)

- 2026-12-21 PR-16 [阶段 A 联合验收](../../../GensideAI_Native_Harness_PR16_Stage_A_Acceptance.md)补查固定历史直接定位、早期回执标注和窄侧栏长正文。[异常隔离测试](tests/thread-turn-delegation.test.tsx) 在详情渲染故障后实际点击 Shell 审批与停止。
- 2026-12-21 PR-16 第四十一片 按原接纳定位历史专家任务，分别核验首次回执、最近的有效查询和取消结算，复用受信任的本地结果视图。验证静态与 Cordis、签名双面板、两个 Renderer、撤权与断线重挂。历史操作没有新增外发。
- 2026-12-21 PR-16 第四十片 在原生目录或历史执行行核对工作区原读取，受控预览和显式停止均借用本页连接。静态和 Cordis 验证历史与授予观察共存、原授予撤销和替换、跨连接退订隔离。Windows 双签名页验证原结算、空文件、取消防重和丢包恢复。
- 2026-12-20 PR-16 第三十九片 从原生会话显式定位已离槽执行并核对网页摘要，已加载的助手正文只展示一次。定位、执行状态和原摘要独立授权。验证了 SQLite 连续任务、固定窗口、两页签名读取和重挂。
- 2026-12-20 PR-16 第三十八片 在目录或历史观察之外，按需使用本面板第二个名额观察原委派，收起后精确归还。应用协议 66 个请求、8 个通知。验证了旧 Host、两种装配、双面板反复换绑和断线补读。
- 2026-12-20 PR-16 第三十七片 在原执行行核验父子执行、AX 调用与委派结算。双装配 SQLite 和签名双面板专项通过。
- 2026-12-20 PR-16 第三十六片在目录和历史的原执行展开行复用 Shell 审批。[历史视图测试](tests/thread-history.test.tsx)核对两个决定、执行 ID 关联、原游标、滚动锚点、撤权和反复重挂。已有[进度审批测试](tests/browser-turn-approval.test.tsx)覆盖到期、按请求重挂和局部异常。
- 2026-12-20 PR-16 第三十五片在目录和历史展开行复用 Shell 停止控制。[执行核对](tests/thread-turn.test.tsx)与[历史操作](tests/thread-history.test.tsx)覆盖回包顺序、连续换轮、固定旧页、断线重挂及撤权。
- 2026-12-20 PR-16 第三十四片增加[执行状态、归属和恢复测试](tests/thread-turn.test.tsx)与[固定历史关联测试](tests/thread-history.test.tsx)，原始正文、审批和任务控制继续分别归属原服务和 Shell。
- 2026-12-20 PR-16 第三十三片接入可见根会话的目录订阅、整窗刷新、原选择与阅读位置保持。[动态分页、在途失效、切换和重挂](tests/thread-list.test.tsx)

- 2026-12-20 PR-16 第三十二片接入根会话历史的签名只读观察、提示、滚动跟随与断线恢复。[窗口切换与卸载](tests/thread-history.test.tsx) · [双面板](../storage/tests/acceptance/sidebar-thread-history.ts)

- 2026-12-20 PR-16 第三十一片接入七类只读历史记录及固定快照分页。[界面、授权与恢复](tests/thread-history.test.tsx) · [双窗口签名验证](../storage/tests/acceptance/sidebar-thread-transcript.ts)
- 2026-12-20 PR-16 第三十片增加签名目录视图与单项快照核对。[加载、分页、过期响应及重挂](tests/thread-list.test.tsx) · [双页签名验收](../storage/tests/acceptance/sidebar-thread-history.ts)
- 2026-12-20 PR-16 第二十九片接入第六个 Slot，按已核验回执单项展示，复用本地文本与状态组件。[展示与降级](tests/expert-result.test.tsx) · [切换与版本](tests/expert-task.test.tsx)
- 2026-12-20 PR-16 第二十八片增加 Shell 风险确认、原取消审批与结算展示。[交互与释放测试](tests/expert-task.test.tsx) · [双页断线验收](../storage/tests/acceptance/sidebar-expert-turn.ts)
- 2026-12-20 PR-16 第二十七片接入原任务进度与显式刷新，复用现有 Slot 和 Shell 状态源。[双页验收](../storage/tests/acceptance/sidebar-expert-turn.ts)
- 2026-12-20 PR-16 第二十六片增加专家任务输入和 Shell 审批与回执区。通过[交互、失败降级和释放测试](tests/expert-turn.test.tsx)及[签名双页恢复验收](../storage/tests/acceptance/sidebar-expert-turn.ts)。

- 2026-12-20 PR-16 第二十五片接入 `sidebar.expert-tabs`。通过[多标签、键盘、降级、过期回调与卸载测试](tests/expert-tabs.test.tsx)及[注册类型检查](tests/registry.types.ts)。

- 2026-12-20 PR-16 第二十四片增加配置风险确认、原行防重和历史回执展示。通过[React 交互和状态源](tests/expert-config-change.test.tsx)及[签名侧栏验收](../storage/tests/acceptance/sidebar-expert-config-change.ts)。

- 2026-12-19 PR-16 第二十三片在原目录增加移除风险确认和回执恢复。通过[React 交互和状态源](tests/expert-unregistration.test.tsx)及[签名双面板验收](../storage/tests/acceptance/sidebar-expert-unregistration.ts)。

- 2026-12-19 PR-16 第二十二片增加[注册面板和状态源](src/expert-registration.ts)。通过[确认、取消、筛选、旧按钮、跨页核对、重挂与未确认恢复](tests/expert-registration.test.tsx)及[Windows 签名双页验收](../storage/tests/acceptance/sidebar-expert-registration.ts)。

- 2026-12-19 PR-16 第二十一片增加原配置的禁用与重新启用。通过[管理开关、重复按钮、断线和重挂测试](tests/agent-list.test.tsx)和[签名双页及 Host 重启验收](../storage/README.md#native-product-experts)。

- 2026-12-19 PR-16 第二十片在原目录增加显式重新发现和失败重试。已验证[并发点击、跨面板失效、旧选择移除、迟到回调与重挂](tests/agent-list.test.tsx)和[真实签名侧栏](../storage/README.md#native-product-experts)。

- 2026-12-19 PR-16 第十九片在原 `sidebar.agent-list` 自动同步启动发现。已验证[发现中使用内置入口、保留选择、失败、重连及重挂](tests/agent-list.test.tsx)和[签名 Chromium 下的实际发布](../storage/README.md#native-product-experts)。

- 2026-12-19 PR-16 第十八片原样复用目录组件和样式。[正式签名侧栏](../storage/README.md#native-product-experts)实测 HTTPS 专家详情、选中项刷新、重挂、同 Profile 重启和另一 Profile 隔离。
- 2026-12-19 PR-16 第十七片接入 `sidebar.agent-list`。通过[选择、原版本、错误恢复与重挂测试](tests/agent-list.test.tsx)、[旧 Host 与窗口隔离](../../../apps/app/lib/browseros/harness-agent-list.test.ts)和[签名侧栏实测](../storage/README.md#sidebar-agent-list)。其他 Slot 和原任务控制不变。
- 2026-12-18 PR-16 第十六片让原根与按需展开的委派共享观察。验证[审批与停止、断线及实际终态](../../../apps/app/lib/browseros/harness-browser-turn-watch.test.ts)、[详情展开与原正文入口](tests/browser-turn-delegation.test.tsx)和[签名侧栏](../storage/README.md#browser-sidebar-progress)。来源与适配见 [client-ui-browser-turn-watch](../../../vendor/deepseek-harness/UPSTREAM.json)。
- 2026-12-18 PR-16 第十五片让展开的委派详情自动更新，支持断线后恢复、旧 Host 手动刷新和重挂。验证[审批与停止独立、卸载和迟到更新](tests/browser-turn-delegation.test.tsx)及[真实签名侧栏](../storage/README.md#browser-sidebar-delegation)。
- 2026-12-18 PR-16 第十四片在网页摘要进度中增加 Browser 委派详情，支持键盘展开、显式刷新、失败重试及重挂核对。验证根终态、旧响应、卸载释放、原角色控制和窄侧栏布局。
- 2026-12-18 取消登记或清理在等待会话锁时，收起进度即可退出排队。两个扩展页面实测网页摘要与工作区读取的排队撤销、原记录保留及重新取得锁。 [测试夹具](../../../apps/app/lib/browseros/__fixtures__/session-locks.ts)
- 2026-12-17 PR-16 第十三片由 Shell 显式取消原网页摘要，支持跨页防重、未确认时只读核对及重挂恢复。与工作区读取共用停止面板和状态源，保留各自的签名授权与执行归属。

- 2026-12-17 PR-16 第十二片在工作区读取列表和当前原请求上接入[共享确认区](src/views/AdmissionDismissConfirmation.tsx)。支持跨页同步、仅本页释放和重新输入。网页摘要沿用同一组件。 [键盘与焦点](tests/admission-dismiss-confirmation.test.tsx) · [工作区视图](tests/workspace-read-submit.test.tsx)

- 2026-12-17 PR-16 第十一片增加网页摘要待核对记录的逐条确认移除、跨页同步和重新选页。已接纳的原任务继续由 Host 管理。

- 2026-12-17 PR-16 第十片补齐网页摘要原请求只读核对、跨页同步和重挂恢复。设置页与侧栏共用同一控制器，Shell 继续持有审批。

- 2026-12-16 PR-16 第九片增加工作区读取页脚贡献。接入原生目录选择、相对路径、签名提交、回执核对和同一会话重挂恢复。沿用原进度、预览和取消。

- 2026-12-16 PR-16 第八片接入 `sidebar.footer`，复用设置页的签名提交、最近回执、进度与 Shell 审批。

- 2026-12-16 PR-16 第七片增加工作区原任务显式取消、跨页防重、未确认核对和重挂恢复。[交互回归](tests/workspace-task-interrupt.test.tsx) · [签名适配测试](../../../apps/app/lib/browseros/harness-workspace-interrupt.test.ts) · [Windows 签名验收](../storage/README.md#workspace-sidebar-cancel)

- 2026-12-16 PR-16 第六片由 Shell 挂载网页摘要审批，支持批准一次、拒绝、未确认回执核对和重新挂载恢复。复用 Button 和 Notifier。沿用原进度 Slot、签名授权和持久审批事务。

- 2026-12-15 PR-16 第五片增加工作区原结果预览与撤权清除。[签名查询测试](../../../apps/app/lib/browseros/harness-workspace-preview.test.ts)覆盖握手、授权、目标与响应校验，[面板测试](tests/workspace-read-preview.test.tsx)覆盖隐藏、失效、重试与切换任务。沿用原 Slot、协议与回执。
- 2026-12-15 PR-16 第四片在原网页摘要进度中按需读取并显示正文。复用 MessageText，原任务校验与设置页共用。没有新增 Slot、协议或存储字段。
- 2026-12-15 PR-16 第三片增加网页摘要根任务只读查询与待审批提示。同一 Slot 独立绑定两个贡献，保留工作区事件订阅。

- 2026-12-15 PR-16 第二片接入 `sidebar.task-progress`，增加工作区读取的只读状态、断线重连及终态释放。保留现有协议和迁移版本。
- 2026-12-15 新增 SlotCore 适配、列表和按 key 渲染、实例撤销及侧边栏「更多插件」入口。应用协议、私有 IPC、事件、投影与数据库迁移均无变化。
