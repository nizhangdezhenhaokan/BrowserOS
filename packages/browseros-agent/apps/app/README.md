# BrowserOS Agent App 目录说明

## 侧栏键盘操作与原生服务入口

在侧栏使用「历史临时对话记录」查看当前来源，或用「原生对话」打开普通文本会话。仅在浏览器提供签名接口时出现相应入口。取票失败保留原生错误，用户可以主动切回旧版。打开历史时焦点移到关闭按钮，Tab 与 Shift+Tab 在可用控件间循环。输入法组字时 Escape 交给输入法，正常按下则先退出最上层对话框。关闭后焦点回到原入口，保留原草稿。

「更多插件」进入设置中的工具与技能。原生服务配置、任务中心与旧服务各自核权。侧栏暗色主题使用独立的背景、标题和输入文字颜色。运行 [WXT 验收](tests/acceptance/verify-harness-sidebar.ts) 会同时检查[三种宽度、两种主题、字体、长标题、焦点和草稿滚动](tests/acceptance/verify-harness-display.ts)。签名双页、旧端及解压包各自的覆盖见[总验收](../../GensideAI_Native_Harness_PR16_Stage_F_Acceptance.md#stage-f-matrix)。

## 可信 Browser 只读提纲

从侧栏「网页摘要」显式选页，打开「查看提取插件」。只有签名目录确认当前可用时才能点击「提取页面提纲」。[提取菜单](lib/browseros/harness-browser-extraction.ts)复用本页签名连接，发起手势授权后再核对原实例，换版时须重新选择。未知接纳只核对原输入、请求键、用途及授予指纹。批准一次或拒绝和显式停止仍由 Shell 负责。原执行完成后，在进度或原生历史点「查看提纲」。[结果观察](lib/browseros/harness-browser-outline.ts)只读原任务，断线或撤权清空，重新连接先核验身份和父子证据。扩展存储不保留页面、提纲、原授权或模型输入。

## Client 插件与原专家展示绑定

在「更多插件 → 工具与技能 → 原生服务 → 可信插件」启停各 Client 视图。展开「专家展示绑定」，核对专家原版本与兼容条目，勾选影响范围后绑定或解除。停用只撤下视图，保留原绑定和 Host 任务。报告、问答及技能标签来自 [WXT 随包表](entrypoints/sidepanel/plugin-manifest.ts)。进度与原生历史共享[已核验的展示目录](lib/browseros/harness-ui-contributions.ts)，各自注册并精确释放。不可用时只保留获准的通用展示。

已认证的 Host 返回 `1+ui.` 前缀时，侧栏先使用空展示目录，只有签名读回的兼容入口能激活。清单不可用、未获授权或目录 API 不兼容时保留通用界面。「核对插件目录」只重读，旧 Host 缺少该方法时本连接不再探测，已授权的技能仍可用。

## 可信插件目录与 Host 启停

在侧栏「更多插件 → 工具与技能 → 原生服务」展开「可信插件」。[目录](lib/browseros/harness-plugins.ts)只在展开时借用当前签名连接，按名称或标识在本地筛选。核对版本、设置修订和实际状态后勾选影响说明，再确认启停。失去响应时点「核对插件回执」，未确认不会重发。[会话记录](lib/browseros/harness-plugin-mutation.ts)按 Profile 和主体隔离，保存原命令定位，换票后只读核对。缺少观察授权可手动刷新，连接占满时先释放不用的面板。

BrowserOS Agent Extension 是 BrowserOS 内置的浏览器扩展，负责提供 AI 交互界面，包括新标签页、侧边栏聊天、首次使用引导和设置管理等功能。

这里提供应用主页、侧边栏聊天、模型与智能体配置、MCP 连接、定时任务和技能录制入口。本地 [BrowserOS Server](../server/) 提供 Agent 执行和工具服务；扩展负责界面、浏览器事件、页面注入和与服务通信。

本文按当前源码说明各个子文件夹的用途，路径均相对于 `apps/app/`。

## 1. 整体结构

在原生会话的「最近执行」或「本轮执行」中展开「Browser 委派详情」。[签名读取](lib/browseros/harness-thread-delegation.ts)核对原接纳后显示审批、委派、Browser 子任务与原生 AX 快照状态。刷新只读取该次委派。重开时按本页保存的展开选择重新核验。

展开 Browser 委派详情会借用本面板的观察连接。收起、切换执行或退出会话后先排空原实例，随后才可换绑。断线重连重新核对原目标，旧 Host 保留手动刷新。连接异常或收起均不会停止任务。

选择原生会话后可点“定位最近执行”，再点“查找更早执行”。也可以在“查看历史对话”中直接点“定位快照内执行”。前者以当前会话水位为上限，后者以已安装的历史水位为上限。查找更早执行时，范围还会缩小到所选执行接纳之前。已通过原 Browser 接纳校验且实际完成的任务可点“查看摘要”。同一完成消息已在历史中时提供定位按钮，否则显示独立结果。只保存页内定位和展开意图，恢复须重新查询。

### 普通原生对话的模型与预设

在「模型与运行配置」展开「原生对话配置」可查当前签名身份允许的组合。在侧栏打开普通原生对话，展开「本轮 · Host 默认」，点击「本轮使用」后再发送。最近接纳的模型及版本由 Host 按原请求核对。选择仅在本面板本会话消费一次。按 Esc 可以收起目录并回到配置按钮，选择和输入草稿仍保留。失效时需刷新、重选或明确改用默认。

### 原生技能查看与原文件授权

在工具与技能设置页展开「原生服务」。技能行显示公开版本、仅目录或禁止模型调用等信息。「加载技能」按原引用读取纯文本，每次只保留一个预览。目录变化、失去可见性和断线都清空正文，恢复只读目录。旧版工具与技能独立。

### 出站 MCP 目录和显式发现

在工具与技能 → 原生服务 → 出站 MCP 服务查看当前获准的服务和工具。核对只读 Host 的本地目录，发现和重新发现会显式连接服务。页面区分首次未连接、发现中、已发布、更新失败保留旧版及目录失效。授权不足时没有发现按钮。

### Jobs 任务中心

后台和工作流共用[风险确认主题](styles/harness-expert-dialog.css)。确认框挂在页面最外层，按 Esc 只关闭当前确认并返回触发按钮，目录按键不接管弹窗或输入法组合。详见[阶段 D 报告](../../GensideAI_Native_Harness_PR16_Stage_D_Acceptance.md)。

从主页「原生任务」或「定时任务 → 查看原生任务」进入 `#/scheduled/native`。入口独立挂载 [NativeTasksPage](screens/scheduled-tasks/NativeTasksPage.tsx)，无需旧服务先返回。选择原记录查看独立进度和关联执行。后台文本只在明确提交时创建专用会话。关闭页面不停止执行。回执丢失后另一页可以只读核对。[签名适配](lib/browseros/harness-jobs.ts) · [会话登记](lib/browseros/harness-task-actions.ts)

### 工作流执行与节点详情

原生任务的工作流页签使用 [签名适配](lib/browseros/harness-workflow.ts)。只提交已发布的定义选择、模板版本、原请求键与有界文本。直接运行按原运行定位，排队提交先看父任务。目录切换复用同一条连接与 `jobs/watch`，切出时旧读取失效。原回执丢失后在相应目录只读核对。

### 执行诊断、上下文与签名下载

从原生历史的会话或执行行展开「会话诊断与导出」或「执行诊断与上下文」。在原生任务中心，具有原 Turn 的后台任务和工作流节点也提供执行入口。[签名读取](lib/browseros/harness-diagnostics.ts)借用本页连接，按需核对当前授权。历史前缀与观测窗口分开，浏览记录不会重新派发任务。导出先确认用途，再按「下载文件」。[下载](lib/browseros/harness-artifact.ts)校验身份、长度、顺序、媒体类型、SHA-256 与内容后才交给浏览器。收起、断线与切换后不续传，已保存的本地文件由用户管理。

### 原执行驱动、配置和子委派

在原生历史中选定会话，定位某一轮或更早一轮，展开「驱动与配置」。网页摘要进度也可核对原根配置。该入口只读，展示原 Agent 和 Preset 版本、驱动能力及限制。ACP 不提供启动、恢复或停止按钮。

### 普通原生文本对话

在正常窗口的[侧栏](screens/sidepanel/index/Chat.tsx)点「原生对话」。从「最近」点「新建原生对话」，也可选择已有的普通对话并点「打开普通对话」。创建空对话不会调用模型。输入纯文本后点「发送」或按 Enter，Shift + Enter 换行。输入法确认候选词不会发送。支持保留换行和首尾空白，最多 4096 个 UTF-8 字节，JSON 字符串最多 6144 字节。消息中的路径和命令按文字处理。

[原生入口](screens/sidepanel/index/HarnessThreadHistory.tsx)与旧版对话互斥显示。旧版消息、草稿、已选 Tab、附件、模型与会话 ID 均不带入。关闭原生视图可回到原来的旧版草稿。普通对话需要独立的[可信启动配置](../server/README.md#普通原生文本对话的独立授权)。缺少签名 API 时隐藏该入口。签名服务不可用或旧 Host 缺少能力时保留提示，不自动改用旧版发送。

[提交适配器](lib/browseros/harness-chat-submit.ts)只借用当前签名连接。另一个面板正在处理、当前 Turn 活动、历史还未加载到最新水位时暂停发送。若发送结果未知，重开同一会话后点「核对原请求」。查无记录时可继续核对，重连或换页后须再次核对。也可在本次核对的「移除登记」里勾选并确认，随后自行决定是否重新输入。移除只释放本地登记，不能证明原任务未执行，也不会取消它。接纳成功后到公开历史查看实际回复和执行状态。

扩展会话存储按 Profile、主体、Host 代与 Thread 隔离，只保留原请求 ID、初始水位、原文摘要和可选回执。不保存提交正文或票据。关闭原生视图会释放原生草稿。浏览器会话结束或 Host 换代后不沿用旧登记，应先查看原会话历史。

### 工作区原执行

目录或历史中的工作区读取执行行先复核原接纳。点“查看结果”从原工具结算取 UTF-8 有界预览，不按历史路径访问磁盘。授权更换、撤销或页面失联时清除正文。运行中的“取消本次读取”只针对本行。未收到答复时点“核对原任务状态”，确认仍在运行后可以再次显式取消。切换或退出页面不发送取消。

### 原专家任务

在原生目录或历史正文展开专家执行，点“核对本地记录”只重读本地回执。首次回复、远端查询和取消回执可按来源切换。选中较早记录时，“回执当时”与当前远端状态分开显示。两名专家共用[可信结果注册](screens/sidepanel/index/ExpertResultContribution.ts)，不支持的专家或版本显示安全文本。历史面板打开时，[ChatLayout](components/layout/ChatLayout.tsx) 暂停背景任务和快捷入口的订阅，保留输入状态。旧 Host 缺少定位能力时明确提示，绝不取最近一次登记代替。

点侧栏时钟打开[历史对话记录](screens/sidepanel/index/ConversationHistoryOverlay.tsx)。有原生连接 API 时默认进入「原生会话」，按最近或已归档分页，每页最多 16 条。筛选只在本地匹配已加载的标题。点击一条后显示该会话的快照版本、时间、智能体、驱动、ID 和是否有活动任务。选择会话核对元数据和有原引用的执行状态，不自动读取正文，不变更聊天草稿、发送目标或正在执行的任务。

[原生目录](lib/browseros/harness-thread-list-watch.ts)显示「自动更新」时，新会话和原选择的活动状态会自动核对。在列表上方时自动更新。向下阅读或已加载超过八页时，点「查看更新」切换到新列表，尽量保持正在阅读的会话位置。自动更新和手动刷新按已加载页数核对，最多重读八页，之后可以继续手动加载。筛选只针对当前已显示窗口的标题。活动状态来自原会话快照，不代表任务成功或失败。

选中的原生会话有活动任务时，会按原执行 ID [查询当前状态](lib/browseros/harness-thread-turn.ts)。活动任务更换后仍可核对上一轮。点「查看历史对话」，在同轮最后一条已加载的记录下展开「本轮执行」，可看执行 ID、接纳与起止时间、时长和核验水位。点「刷新执行状态」只查当前状态，保留已打开的历史页。审批提示和「正在取消」都不能代替最终结果。本地执行已完成时，摘要和远端专家结果仍需查看相应任务。

在目录展开「最近执行」，或在历史中展开对应的「本轮执行」。如果这是仍在运行、已通过原接纳核验的网页摘要，Shell 会显示「取消本次摘要」。核对执行 ID 后点击即可。即使两个面板都在观察，也只使用当前面板的[签名连接](lib/browseros/harness-thread-interrupt.ts)。任务恰好先完成时，界面显示真实完成状态。历史记录、工作区读取和专家任务各自保留原来的权限。

在同一行看到[网页摘要审批](lib/browseros/harness-thread-approval.ts)时，先核对执行 ID、委派原因、操作、资源范围和有效期，再点「批准一次」或「拒绝」。键盘可聚焦详情并滚动查看全文。原网页已导航或授权已撤回时，点「刷新执行状态」会重新查证。提交前也会复查原审批。历史消息里的审批记录只供查阅。

看到「审批结果未确认」或「审批待核对」时点「核对审批回执」。断线后回到同一扩展会话，展开原执行即可继续核对。未查到决定时保留入口，不会补交批准或拒绝。审批记录序号证明 Host 已保存决定。工具是否派发、原任务是否结束，分别看委派详情和执行状态。任务进度、设置页和历史使用[同一套提交和核对逻辑](lib/browseros/harness-browser-approval.ts)，在两个面板同时观察时，目录和历史使用各自已认证的连接。

看到「取消结果未确认」时点「核对原任务状态」。操作只查原执行，断线和重新打开面板都不会重发。若核对后仍在运行，原尝试仍匹配，可由用户点「再次取消本次摘要」。收起、换会话或关闭面板不会取消正在运行的任务。目录、历史和摘要进度面板共用同一笔待核对记录。

重连或重新打开后，只按本页保存的原定位重新核验。若缺少状态读取许可或旧服务未提供该方法，原生目录、历史正文各按自己的权限继续显示。

目录与正文共用[签名连接及恢复逻辑](lib/browseros/harness-thread-watch-connection.ts)，切换时先归还当前连接。临时断线后重取票并核对 Host 代、Profile 与主体。目录从首页重新读取，不能跨代使用游标。旧 Host 没有订阅能力时仍可手动刷新。观察失效时清除原目录与定位，用户可重新刷新。容量或授权拒绝不会触发持续重连。

点「查看历史对话」后，[签名读取器](lib/browseros/harness-thread-history.ts)在每次连接先复核原会话，再用独立权限读取该快照的公开记录。每次最多 8 条，按创建顺序展示。点「加载更多记录」继续同一快照。点「刷新」重新核对最新快照。消息按原文显示，工具、审批、上下文压缩、专家任务及产物引用可展开查看公开摘要，均无执行和下载操作。

已打开的原生历史会在[同一签名连接](lib/browseros/harness-thread-history-watch.ts)上观察后续提交。到达末页且靠近底部时，短对话自动更新并跟随。阅读较早记录、尚有续页或一次更新超出回读上限时，原内容和阅读位置保留。出现「有新记录」后点「查看更新」，从最新快照第一页开始阅读。旧版 Host 未提供观察能力时可手动刷新。

关闭后重开、切换回原生或页面重新可见时，仅在上次已打开正文且原身份核验通过时重读原快照首页。点「返回目录」后只恢复会话选择。本页 `sessionStorage` 保存定位和水位，不保存正文、标题、票据或游标。临时断线后按原身份换票，重新观察并核对原请求。观察失效时清空原视图和定位。正文被拒时清除内容，目录核验也失败时一并清除原列表和定位。

[历史入口](screens/sidepanel/index/HarnessThreadHistory.tsx)一次只挂载一个来源。「旧版对话」保留原搜索、打开、批量管理和删除。没有原生 API 时直接沿用旧版。原生取票失败时可刷新或显式切换，原生 Thread ID 不传给旧版服务。关闭、切换来源或隐藏侧栏即释放原生读取。重新显示时先核验原 Host 代、Profile、主体，再点查原会话。身份变化时清空定位，刷新可读取当前目录。

[签名适配器](lib/browseros/harness-thread-list.ts)每次取新票，只有成功握手后的只读操作遇到断线才按原身份退避重试，最多三次。每个页面的 `sessionStorage` 只留已核验定位及版本下界，不保存标题、活动任务、游标、票据或快照正文。禁用存储时仍可在当前视图选择。

2026-12-15 侧边栏头部的「更多插件」通过 `sidebar.header` 挂载。点击后在新标签页打开「设置 → 工具与技能」，回到原标签页可继续编辑草稿。侧栏按位置装配头部、目录、专家标签、专家结果、进度和页脚。新建对话时重新挂载。 [入口装配](entrypoints/sidepanel/App.tsx) · [贡献组件](screens/sidepanel/index/MorePlugins.tsx) · [Client UI 契约与验收](../../packages/harness/client-ui/README.md)

展开「智能体与专家」可查看当前 Profile 已装配的网页摘要、工作区读取和已授权的 A2A 专家。选择内置项后点「打开」即可转到原页脚表单。选择专家默认显示概览，查看技能不会发起专家任务。点击「刷新」重新核对当前权限和版本，按 Esc 收起。切换对话、隐藏或关闭侧栏会丢弃本次选择。没有原生 API 或处于隐身窗口时隐藏该入口。未获授权的构建只显示本地错误，不影响输入或审批。 [目录贡献](screens/sidepanel/index/AgentListContribution.tsx) · [表单导航](components/layout/AgentShortcuts.tsx)

选中有技能的专家后，点「技能详情」查看名称、说明与标签，展开「专家版本」可核对原版本。按左右方向键循环切换，Home 或 End 跳到首末项。技能栏的「刷新」只读取当前已发布的技能，不重新发现。阅读失败可点「重试」。缺少本地组件或旧 Host 不支持时保留概览。 [可信标签](screens/sidepanel/index/ExpertSkillsContribution.ts) · [Shell](components/layout/ChatLayout.tsx)

选中允许执行的专家后，输入一条文本，点击「提交任务」。提交会先把原文交给已配置的模型。[审批区](components/layout/ExpertTurnShell.tsx)独立于目录，核对专家、版本和将发送的原文后选择「批准一次」或「拒绝」。查看首次回执时，远端任务仍可能在执行。「停止本地执行」无法撤回已发送的消息。

[签名适配器](lib/browseros/harness-expert-turn.ts)用短连接按原请求核对接纳、审批和首次回执。侧栏关闭或切换对话后重挂，会在同一 Host、Profile 和主体下恢复。任务完成后停止轮询。收到目录失效提示时，已挂载的面板仍会清除旧正文，再核对原授权。[扩展会话记录](lib/browseros/harness-expert-turn-record.ts)只跟踪一条任务，保存原引用、请求键、摘要、接纳和操作定位，不写入原文、答复选择、专家结果或凭据。未确认时按界面提示核对，不能据此推断失败。需要提交下一条时，先核对并移除上次本地记录。清理不停止 Host 或远端任务。 [Host 配置](../server/README.md#native-expert-text)

原专家返回 Task 且开启[独立查询许可](../server/README.md#native-expert-task-read)时，侧栏的[专家进度](screens/sidepanel/index/ExpertTaskProgressContribution.tsx)会显示当前远端状态。点「刷新远端任务」主动查询一次。状态和查询提示留在进度区，已核验正文可在结果区切换。首次回执始终单独保留。查询失败会标明错误并保留上一条有效观察。远端完成、已取消、已拒绝或失败后不再提供刷新。

在「专家任务」中，默认展开最新的[专家结果](../../packages/harness/client-ui/src/views/ExpertResultPanel.tsx)。即时答复直接展示。远端任务可切换「首次回执」「远端查询」「取消回执」，每项标明来源和版本。当前选择的历史正文不改变实际任务状态。取消结算也可以显示仍在处理。收起、切换和调整行距不请求 Host 或远端服务。

[本地 Renderer](screens/sidepanel/index/ExpertResultContribution.ts) 随 WXT 构建。与[启动示例](../server/README.md#native-expert-text)相同，`reports` 展示原文、行数、字符数和宽行距开关，`support` 用引文展示答复。两个 ID 只选择本地样式，不创建专家或授予执行权。其他专家、缺少或冲突的组件、Schema 或固定专家版本不匹配、加载或渲染失败时显示安全纯文本。结果区不执行外部链接、标签或脚本。

目录失效时两个可见面板先清除结果，再由[原请求读取](lib/browseros/harness-expert-turn.ts)复用[目录批次订阅](lib/browseros/harness-agent-batch.ts)。如仍在发现，使用当前连接等待同一批次结束，再核对原任务，期间不显示旧正文。身份或版本不匹配则清除，重挂不会借用新专家的权限。[双页面验收](../../packages/harness/storage/tests/acceptance/sidebar-expert-turn.ts) · [连接与重挂测试](lib/browseros/harness-expert-turn.test.ts)

[查询适配器](lib/browseros/harness-expert-task.ts)在同一短连接核对原授权和最近版本。跨页操作锁与会话记录复用提交、答复的保护，未确认时只保存动作定位、本地任务句柄和比较版本。另一面板、断线重连和重新挂载只读 Host 快照。已接纳查询未结算时短暂定时核对。未查到新版本时，用户可点「核对查询回执」或再次明确刷新。既未配置查询又未配置取消的 Host 和即时回复只显示首次回执。关闭侧栏、停止本地执行或清理记录都不会发出远端取消。

原任务有[独立取消许可](../server/README.md#native-expert-task-cancel)且远端尚未终结时，可在 Shell 点击「取消远端任务」。核对目标、勾选风险提示并点「申请取消」。审批出现后核对原任务、取消执行和到期时间，点「批准一次」才允许外发。拒绝或过期不外发。已发生的操作无法撤销。等待审批或调用未结算时，不能同时刷新或移除记录。

「核对取消接纳回执」和「核对取消审批回执」只查询原任务。两页共用操作锁，在发送前保存原比较版本或管理版本和审批身份。失联或重挂不重发请求。取消调用已结算时，远端仍可能在处理，也可能先完成。以实际远端状态为准，另有查询授权时可点「刷新远端任务」核实。移除仅清理扩展会话中的定位，Host 回执继续保留。

[签名读取](lib/browseros/harness-expert-skills.ts) 复用原[目录观察](lib/browseros/harness-agent-list-watch.ts)。请求只发专家 ID 和原版本，客户端同时核对 Host、Profile、主体、目录修订号和有序技能名。握手后断线最多再取票三次。跨面板只传播批次失效提示，换版、撤权或失去原选择时清除正文，不能把旧内容套给同名专家。标签选择不跨对话保存。

正式 Host 按 [Profile 启动配置](../server/README.md#native-product-experts)发现专家。展开时若显示「正在发现专家…」，内置入口仍可使用。整批通过后，[侧栏](lib/browseros/harness-agent-list-watch.ts)自动重新核权并显示专家。失败时保留内置入口与上一次通过校验的目录，提示「本次专家发现失败」。发现中断线会重新取票，收起或隐藏后停止观察。再次展开和手动刷新只读取当前状态与目录，均不会重新请求 Agent Card。旧 Host 缺少观察能力时仍可手动刷新。

要从当前已授权的服务重新读取 Agent Card，点击「重新发现专家」。若上次发现失败，点击「重试发现」。每次操作只针对当前 Profile 的同一份启动配置。已有专家未变化时保留选择，换版后请重新选择。没有配置或旧 Host 不支持该操作时只显示原来的「刷新」。

点击「管理专家」查看当前个人资料已获授权的专家。点击「禁用」会清除该专家的旧选择和详情，不会取消已开始的任务。禁用状态在重启后保留。即使所有专家都已禁用，也能通过「管理专家」按专家 ID 找到并「重新启用」。等到重新验证通过，才可以再次选择。显示「已启用，暂不可用」时可点击「重试发现」。

[启停操作](lib/browseros/harness-agent-settings.ts)使用当前配置和版本。若连接中断，侧栏会重新读取 Host 的设置和目录。看到「未确认专家设置」时请点击「刷新」核对。切换个人资料或关闭侧栏后再次打开时，管理面板默认收起。若管理不可用，原有目录仍可读取。

[显式操作](lib/browseros/harness-agent-refresh.ts)在回执不明时只读核对，面板不会再次发送。其他展开的面板通过 `BroadcastChannel` 仅获知原批次 ID 已失效，各自从 Host 读取有权查看的目录。没有跨页通道时可点击「刷新」或重新展开。Chromium 同时只能处理一个取票回调，[签名连接](lib/browseros/harness-connection.ts)用 Web Locks 将取票排队，等待者可以退出，拿到票立即交接。握手与订阅不持锁。

在「设置 → 工具与技能 → 专业智能体 → 注册」中，输入 ID 可筛选[当前 Profile 已授权的候选](../server/README.md#注册候选专家)。选中一项，核对 ID 和版本，点击「验证并注册」。本机会联网校验所选专家与现有启用目录，成功后保存并启用该版本。已展开的侧栏会分别核对新目录。验证失败保留原目录，请重新读取候选后再确认。

[注册弹窗](screens/mcp-settings/HarnessExpertRegistrationDialog.tsx)关闭后，已接纳的验证仍继续。[签名适配器](lib/browseros/harness-expert-registration.ts)只在扩展会话存储中按 Profile 和主体保留待核对的原请求。两页同时确认只发出一次注册。收到同批变化后，各自核对原回执。断线后换票核对，重开入口可继续核对。查不到回执时可点击「核对原请求」或「结束核对并重新选择」。后者先再查一次，仅释放相同记录，不会取消或重新发送原请求。完整浏览器重启后以 Host 数据库和最新目录为准。

在「智能体与专家 → 管理专家」找到已注册的专家，点击「移除」，核对专家 ID 和配置版本，勾选风险提示后确认。移除仅影响当前个人资料，清除该次注册的启停设置。已有任务继续由 Host 处理，历史回执保留。要再次使用，请到「设置 → 工具与技能 → 专业智能体 → 注册」重新选择并验证。预置专家仍使用启停操作。

[移除适配器](lib/browseros/harness-expert-unregistration.ts)沿用[管理连接](lib/browseros/harness-agent-list-watch.ts)，与注册共用[会话锁和精确释放](lib/browseros/harness-expert-request.ts)，分别保存原请求。断线或重新打开管理面板时自动核对。原记录损坏或无法取得会话锁时，暂停移除操作并保留原数据，仍可查看目录和启停专家。未确认时可点击「核对移除回执」。未查到回执时，「结束核对」会先再查一次，释放记录不会撤销已接纳的请求。扩展会话结束后，新会话从已授权目录读取当前状态，持久回执留在原 Profile。

在「智能体与专家 → 管理专家」中，已注册且具有[可信后继](../server/README.md#切换已注册专家的配置)的条目可见「切换配置」。若已禁用，需先重新启用。核对 ID 和两个版本，阅读端点及认证变化的提示，勾选后点「确认切换」。主机联网验证后发布新目录。若原注册或批次已变更，请重新核对当前版本再确认。撤销弹窗、收起或切换视图不会取消已被 Host 接纳的操作。

[换版适配器](lib/browseros/harness-expert-config-change.ts)与移除复用[原请求控制器](lib/browseros/harness-expert-mutation.ts)。签名管理读取在同一连接完成。每个 Profile 和主体分别保存待核对的原请求，换版和移除使用不同的会话键。跨页消息只含失效批次。丢失响应时点击「核对换版回执」或重开管理面板，均只查询原请求。仅在连续核实查空后才可「结束换版核对」。若原记录损坏或双端版本无法核对，保留记录。历史回执不替代当前目录。整进程退出后，扩展会话清空，Host 仍保留已提交的配置及回执。

设置页先检查 Chromium 是否发布旧服务端口。已确认旧服务或缺少签名 API 时保留原 HTTP 表单。Native 模式即使启动失败也隐藏旧端口，取票或注册失败只在本页提示。Native Host 不导入旧设置，不允许扩展指定端点或密钥。目录不占用常驻连接，双连接额度已满可稍后手动重试。

2026-12-15 PR-16 第二片新增 `sidebar.task-progress`。在同一浏览器会话的普通窗口中，提交过工作区读取后可在侧栏头部下方点击「查看上次工作区读取」。扩展在点击时才取票，核对原身份和接纳回执，显示 Host 的实际状态。断线后可「重新连接」。有更新的回执时，先「收起」再打开即可查看最新任务。收起、切换对话或隐藏面板会释放该次观察，任务仍由 Host 管理。 [侧栏组件](screens/sidepanel/index/WorkspaceProgressContribution.tsx) · [会话适配](lib/browseros/harness-workspace-progress.ts) · [设置页和侧栏共用的查询逻辑](lib/browseros/harness-workspace-task.ts)

2026-12-15 PR-16 第三片增加「查看上次网页摘要」。在侧栏页脚或「设置 → 工具与技能 → 网页摘要」中选定标签页并提交，只有收到确认回执才会更新侧栏入口。点击后跟踪原任务，查询失败可「重试」。收起不会取消任务。 [进度贡献](screens/sidepanel/index/BrowserTurnProgressContribution.tsx) · [最近回执](lib/browseros/harness-browser-receipt.ts) · [根任务进度](lib/browseros/harness-browser-progress.ts)

2026-12-15 PR-16 第四片在「任务已结束」旁增加「查看摘要」。点击后才读取原任务的正文，无需重新授权网页。拒绝委派或快照受限时可见「本次任务暂无网页摘要」。查询失败时点击「重试读取」只会重查结果。「隐藏摘要」清空正文并保留进度。同一身份下有新回执时，先「收起」再打开即可切换任务。 [正文面板](../../packages/harness/client-ui/src/views/BrowserTurnSummaryPanel.tsx) · [设置页和侧栏共用的原任务校验](lib/browseros/harness-browser-turn.ts)

2026-12-15 PR-16 第五片在工作区读取「已完成」旁增加「查看结果」。原授予仍有效时，点击可预览本次任务实际读到的内容。文件后来被改动也不会重读磁盘。最多显示 8,192 字节，超出时标注省略字节数。空文件单独提示。「隐藏结果」清除正文并保留进度。撤权、断线、切换对话或关闭面板也会清除正文。旧回执缺少授予 ID 时只显示进度。 [结果面板](../../packages/harness/client-ui/src/views/WorkspaceReadPreviewPanel.tsx) · [签名预览](lib/browseros/harness-workspace-preview.ts)

2026-12-16 PR-16 第六片在侧栏增加网页摘要审批。点击侧栏「查看上次网页摘要」或「刷新」，有待审批委派时可查看原因、操作、资源范围、有效期和原任务 ID，再选「批准一次」或「拒绝」。面板显示 Host 已记录的决定及序号。处理后可继续在侧栏查看任务进度。 [侧栏 Shell](components/layout/BrowserTurnShell.tsx) · [审批面板](../../packages/harness/client-ui/src/views/BrowserTurnApprovalPanel.tsx)

答复后没有收到可靠回执时，使用「核对审批回执」。重新打开普通侧栏后，同一扩展会话、Host 代、Profile 和主体下仍可按原任务核对。即使有更新的网页摘要任务，也不会覆盖待核对项。查无决定或连接失败可继续核对。重挂和核对都不会自动提交决定、重新授权或重开任务。

在「查看上次网页摘要」中，即使没有展开委派详情，也可以看到原任务开始运行、等待审批、正在取消或已经结束。另一页批准或拒绝后，侧栏自动核对原任务并更新审批和停止按钮。只有 Host 确认原任务已完成时才显示「查看摘要」。点击后才查询正文。仅发生网页导航时，原任务可能没有新记录，可点击「刷新」重新核对。提交答复前始终复查原审批和授权。

点击「Browser 委派详情」或聚焦标题后按 Enter、空格展开。原审批、委派调用、Browser 子任务、原生 AX 快照和根任务是否已记录子任务结果分别展示。子任务已完成时，AX 仍可能失败。点击详情内的「刷新」只查这些记录。收起详情后继续更新根进度。

[共享签名观察](lib/browseros/harness-browser-turn-watch.ts)只占用一条连接。工作区可同时使用另一条。断线后撤下旧操作，每次查看最多自动重连三次。仍无法核对时点击「重试」。显示「仅手动刷新」时，点击「刷新」可查询旧 Host 上的进度。切换对话或关闭侧栏后，重新点击「查看上次网页摘要」即可从会话回执恢复。没有自动重发、重新授权或自动取消。

在侧栏点「查看上次网页摘要」，核对原任务 ID 后可点「取消本次摘要」。等待审批或已开始读取网页时都能停止。关闭侧栏、收起进度或切换对话只会结束本页等待。看到「正在取消」时，侧栏会继续跟踪 Host 的实际收尾结果。如果任务先完成，仍可按原回执查看摘要。

若显示「取消结果未确认」，在同一扩展会话重开侧栏，点对应任务的「核对原任务状态」。核对只查询原任务。若仍在运行且登记未被其他页面替换，可点「再次取消本次摘要」。新任务、当前标签页和审批决定各自独立。未发送时无需核对这次点击，可重新查看原任务。 [停止控制](components/layout/BrowserTurnShell.tsx) · [取消与核对](lib/browseros/harness-browser-interrupt.ts)

2026-12-16 PR-16 第七片在[工作区 Shell](components/layout/WorkspaceTaskShell.tsx)增加「取消本次读取」。先点「查看上次工作区读取」，核对原任务 ID 后再取消。设置页与侧栏共用同一条取消登记。侧栏无法登记时不发送取消。看到「正在取消」时继续等 Host 收尾。如果读取已经完成，仍可按原授权「查看结果」。

取消结果未确认时，可在同一扩展会话中重开侧栏，点「核对原任务状态」。即使已有更新的任务，也只查询所选的原任务。原尝试仍有效、任务仍在运行时可点「再次取消本次读取」。撤权后也能核对原任务状态，不能取回正文。收起后可切回最近一次读取。设置页中隐藏的尝试不会出现在空闲列表，查看对应任务时仍受防重保护。

2026-12-16 PR-16 第八片增加侧栏页脚「网页摘要」。在普通窗口打开入口，手动选择一个已加载的 HTTP(S) 标签页，确认后点击「授权并提交网页摘要」。刷新列表或切换活动页不会替你选择。页面重新加载、导航、关闭或被替换后要重新选。新授权会替换上次网页授权。输入框中的草稿和聊天附件不参与提交。 [页脚贡献](screens/sidepanel/index/BrowserTurnSubmitContribution.tsx) · [选页规则](hooks/use-harness-browser-tabs.ts)

看到「已接纳」后，点上方「查看上次网页摘要」。如果还在查看较早的任务，先收起它，再查看最近任务。在 Shell 中核对原委派，选择「批准一次」或「拒绝」，侧栏会继续跟踪实际进度。可交付的摘要在任务结束后通过「查看摘要」读取。若提示「回执未保存」，展开页脚可核对本次任务 ID，原入口可能仍指向较早的任务。

网页摘要显示「接纳未确认」时，点「核对原回执」。如果查到原任务，侧栏可从「查看上次网页摘要」继续看进度，设置页会显示原任务状态。查不到时仍保留记录，可以稍后再查。核对不会再次授权、提交网页或替你批准委派。

如果决定停止核对，在「网页摘要」中找到对应的登记序号，点击「移除待核对记录」。阅读提示、勾选后点击「确认移除」。点击「取消」或在确认区按 Escape 可回到列表。移除后将失去该条核对入口，已经接纳的任务仍会继续。重新选页并授权提交会创建新请求，可能重复执行。

2026-12-16 PR-16 第九片增加侧栏页脚「工作区读取」。在普通窗口展开入口，点「选择工作区」并在系统对话框里选定目录。已有授权时可直接输入文件相对路径，例如 `notes/plan.txt`。点「提交读取」，看到「已接纳」后在上方点「查看上次工作区读取」，完成后可查看结果。更换目录会清空未提交的路径，取消选择保留原授权。撤销授权后已打开的原文预览会清除。 [页脚入口](screens/sidepanel/index/WorkspaceReadSubmitContribution.tsx) · [读取面板](../../packages/harness/client-ui/src/views/WorkspaceReadSubmitPanel.tsx)

若显示「接纳未确认」，点「核对原回执」。同一扩展会话中重开侧栏，可展开「工作区读取」并点「核对上次未确认的读取」。有多条记录时按路径逐条选取。核对不会再次读取文件。若未查到回执，先确认原授权仍有效，再决定是否「重试原请求」。切回列表、收起和重开均不会自动重发。若提示记录仅在本页可用，请在切换对话或重载前完成核对。

2026-12-17 PR-16 第十片支持在同一扩展会话重开侧栏或「设置 → 工具与技能」后核对网页摘要。在侧栏展开「网页摘要」，连接确认来源后，按登记序号选择未确认的请求。会话记录暂时不可读时可点「重新读取」。签名握手失败时可点「重新连接」。任一页面核对成功，其他页面会同步移除对应的核对入口。显示「仅本页可核对」时，请在切换对话或重载前核对。换用其他 Profile、主体或 Host 后不能恢复原记录。 [原回执核对](lib/browseros/harness-browser-admission.ts) · [会话记录](lib/browseros/harness-browser-pending-admission.ts)

2026-12-17 PR-16 第十一片在侧栏和设置页共用[移除确认](../../packages/harness/client-ui/src/views/BrowserAdmissionActions.tsx)。同一扩展会话的其他页面同步收起对应记录，其他待核对项、最近回执与审批记录保留。「仅本页可核对」的记录只在本页清除。若提示无法移除，可稍后重试。 [共用登记操作](lib/browseros/harness-session-receipt.ts) · [跨页测试](lib/browseros/harness-browser-admission.test.ts)

支持原生 Harness 工作区 API 的 Chromium 中，「设置 → 工具与技能」提供「工作区只读任务」。在系统选择器里授权目录后输入文件相对路径，提交一次读取，查看该 Turn 的状态或取消。接纳回执丢失时，可在当前页点击「核对原回执」查询原接纳。查到后继续查看原 Turn，查不到时保留原请求供再次核对。原授予仍有效时也可以显式点击「重试原请求」。 [扩展调用](lib/browseros/harness-workspace-task.ts) · [设置入口](screens/mcp-settings/HarnessWorkspaceReadCard.tsx)

支持原生 Browser Gateway 的 Windows 构建提供 `chrome.browserOS.grantHarnessBrowserSnapshot(tabId, callback)`。内置签名扩展凭用户手势可为同一普通 Profile 中选定 Tab 的当前主文档申请只读授权，等 Host 确认后取得 `grantId` 和 `expiresAt`。 [扩展 API 声明](lib/browseros/chrome-browser-os.d.ts)

2026-12-07 签名 Harness 客户端可用原 `grantId` 提交固定 Browser Turn，取得 `created` 回执。调用方在发送前保留冻结的原请求。断线或超时只结束该次等待，已经接纳的 Turn 由 Host 处理。 [Browser Turn 客户端](lib/browseros/harness-browser-turn.ts)

2026-12-07 「设置 → 工具与技能」中的「网页摘要」列出可选的普通窗口网页标签页。用户明确选中一页并点击「授权并提交网页摘要」时，Chromium 用该点击为原 Tab 主文档签发授予。卡片收到原回执后显示「已接纳」和 Turn ID。回执丢失时，本页保留原请求并显示「接纳未确认」。 [设置卡片](screens/mcp-settings/HarnessBrowserTurnCard.tsx)

2026-12-08 收到原回执后，可在本页点击「查看任务状态」。卡片取得新签名票，以原回执读取已提交的根 Turn 状态和可交付的待决项。待决项显示审批原因、操作摘要、资源范围和有效期。原 Tab 导航或授予撤回后，同一 Host 代仍可读取原任务状态。 [任务状态](screens/mcp-settings/HarnessBrowserTurnCard.tsx)

2026-12-08 对本页显示的原 Browser 委派可点击「批准一次」或「拒绝」。卡片通过新签名票复查原委派，再发送冻结的决定与原审批身份，收到匹配的持久回执后显示决定和审批记录序号。答复结果未知时，本页内存保留原目标和本页所选决定。 [审批答复](screens/mcp-settings/HarnessBrowserTurnCard.tsx)

2026-12-08 同一页面的「核对审批回执」用新签名票只读查询原审批。匹配的持久回执显示该决定与原审批记录序号。查无决定或查询失败时保留未确认状态，用户可再次核对。 [回执核对](screens/mcp-settings/HarnessBrowserTurnCard.tsx)

2026-12-08 批准或拒绝后仍可查询原任务的运行状态和终态。状态刷新保留审批回执或未确认提示，查不通时保留最后一次读取的快照。界面在父 Turn 完成时仍单独显示委派的拒绝决定。 [设置卡片](screens/mcp-settings/HarnessBrowserTurnCard.tsx)

2026-12-08 原根 Turn 完成后可点击「查看摘要」。设置页换票只读核对原回执和快照水位，将已提交的根助手正文按纯文本展示。原 Tab 导航后，同一 Host 代仍可查已授权正文。拒绝或快照失败后显示「本次任务暂无网页摘要」。查询断线时可再次读取。 [设置卡片](screens/mcp-settings/HarnessBrowserTurnCard.tsx)

原页核对到接纳后，用同一签名连接获取原 Turn 快照。非终态从该快照的 `throughSeq` 接续事件，终态直接显示。会话存储不可用时，已保留在当前页的原输入仍可只读核对。 [原回执核对](lib/browseros/harness-workspace-task.ts)

点击「取消本次读取」后，若取消结果未确认，可点击「核对原任务状态」。页面在需要时重新取票，只读取原 Turn，授权已撤回时也可查询。仍在运行时保留未确认提示，并允许用户显式再次取消。服务已确认进入收尾时显示「正在取消」，任务先完成时显示实际终态。 [设置卡片](screens/mcp-settings/HarnessWorkspaceReadCard.tsx)

同一浏览器会话内，重开设置页可以核对未确认的取消。「查看上次读取」若指向同一 Turn，也使用这个只读查询。扩展在发送取消前按原 Turn 记下当前尝试、原接纳回执及连接身份。空闲页按最近登记顺序列出待核对记录，可直接选择任意一条。只有一条时显示「核对上次未确认的取消」。签名连接就绪后仅显示匹配原 Profile、主体和 Host 代的记录，多条时显示各自的 Turn ID。断线时只显示通用标签，重新取票后核对原身份。收到同一次尝试的确认或明确拒绝，或核对到原 Turn 正在取消或已结束，才清理对应记录。会话存储不可用时，当前页仍可跟踪原任务。 [取消记录](lib/browseros/harness-workspace-pending-interrupt.ts)

核对取消后，如果原 Turn 快照仍是非终态，设置页在取得快照的同一签名连接上从 `throughSeq` 接续原 Thread。运行中保留原待核对记录。进入取消收尾就结清该记录，并继续观察到终态。打开已结束的原 Turn 只读取一次状态。旧 Host 沿用轮询。 [恢复与续接](lib/browseros/harness-workspace-task.ts)

已打开且空闲的设置页会随会话存储更新待核对列表。点击后按所选尝试 ID 只读恢复原 Turn。记录已替换或清理时，旧入口产生零 Turn 请求，其他记录仍可继续核对。已发出的查询继续交付原 Turn 的状态。「返回待核对列表」只结束本页观察。跨页监听在页面离开时释放。 [设置卡片](screens/mcp-settings/HarnessWorkspaceReadCard.tsx)

签名连接身份匹配时，可以点「隐藏」将一条取消记录移出默认列表。其他设置页及同一浏览器会话内重开的设置页会同步该显示状态。展开「已隐藏的取消」后仍可按原尝试只读核对。隐藏和展开都只操作当前浏览器会话的界面状态，原记录继续参与活动页的取消防重，并按原回执或已确认状态结清。 [隐藏记录](lib/browseros/harness-workspace-pending-interrupt.ts) · [设置卡片](screens/mcp-settings/HarnessWorkspaceReadCard.tsx)

展开「已隐藏的取消」后，可将身份匹配的一条记录「移回默认列表」。该记录回到原登记位置，其他隐藏记录可继续单独处理。移回和隐藏由同一个会话锁更新，已打开和重开的设置页都读取同一份状态。移回产生零业务 RPC，用户点击核对时才查询原 Turn。 [会话记录](lib/browseros/harness-workspace-pending-interrupt.ts) · [设置卡片](screens/mcp-settings/HarnessWorkspaceReadCard.tsx)

正在跟踪同一原 Turn 的设置页共享对应的待核对状态，并提供「核对原任务状态」。不同 Turn 可同时保留待核对记录，各自处理竞争点击、核对和清理。显式再次取消须先只读核对该尝试，且真实快照仍允许取消。迟到读回执只能核对原尝试，取消收尾和终态仍以 Host 快照为准。 [共享尝试](lib/browseros/harness-workspace-pending-interrupt.ts) · [取消与核对](lib/browseros/harness-workspace-task.ts)

设置页保持打开时，断线会释放旧观察。换票后点击「继续查询状态」或「核对原任务状态」，会沿用取得原 Turn 快照的签名连接，从非终态快照的 `throughSeq` 续接。再点核对时，活跃观察沿用同一订阅。恢复只读取原 Turn，旧 Host 使用原轮询。 [本页续查](screens/mcp-settings/HarnessWorkspaceReadCard.tsx)

若原尝试已在另一页结清，跟踪页曾看到该尝试且共享槽中没有替换项，暂停跟踪的页面可用当前签名连接补查一次原 `turn/read`。活跃跟踪、正在进行的本页核对和本页已收到的权威回执继续负责状态交付。存储读取失败保留上次有效观测。收到 Host 的取消收尾或终态才收起提示，断线或查询失败后仍可手动核对。 [跟踪页补查](screens/mcp-settings/HarnessWorkspaceReadCard.tsx) · [会话监听](lib/browseros/harness-workspace-pending-interrupt.ts)

本页首次提交成功后，卡片在原签名连接上从接纳水位订阅专用 Thread。已提交的原 Turn 状态事件触发一次精确读取，快照的 `throughSeq` 决定是否还需补查。启用订阅时暂停定时读取，旧 Host 沿用原轮询。终态、离开页面或断线时释放原订阅。撤权仍立即收回预览，原 Turn 继续按同一回执查询。 [观察入口](lib/browseros/harness-workspace-task.ts)

重开设置页后点击「查看上次读取」，卡片先查原 Turn 快照。任务仍在执行时，卡片在返回快照的签名连接上，从该快照的 `throughSeq` 接续事件。查询与订阅之间提交的新事实由 Host 回补。快照已是终态时直接显示状态。 [恢复入口](lib/browseros/harness-workspace-task.ts) · [设置卡片](screens/mcp-settings/HarnessWorkspaceReadCard.tsx)

已完成的任务可在原工作区授予仍有效时点「查看结果」。每次查询按原 Turn 读取已结算的纯文本预览和省略字节数。文件后来修改时仍返回原结算。重试只查询原结果。开始新任务会清除当前预览。

「撤销工作区授权」会立即关闭预览，并由 Chromium 撤销本卡片显示的授予。回执未确认时可重试撤销。已接纳的原 Turn 仍可跟踪，丢失的接纳回执可按原请求核对。撤销后要提交新的读取或查看新任务结果，请重新选择工作区。

重开设置页时，卡片换票查询本代 Native Host 的当前授予。仍然有效时显示「已有工作区授权」，并提供原来的撤销入口。查询失败时可重试查询授权。 [扩展调用](lib/browseros/harness-workspace-task.ts) · [工作区卡片](screens/mcp-settings/HarnessWorkspaceReadCard.tsx)

同一浏览器会话内，扩展会话存储保留最近一条已确认接纳回执、原工作区授予 ID 及原 Profile、主体和 Host 代。「查看上次读取」用当前签名连接核对原身份及回执，再显示原 Turn 的实际状态。任务仍在执行时可以显式取消。缺少授予 ID 的旧回执继续支持查看状态和取消。 [会话回执](lib/browseros/harness-workspace-receipt.ts)

发送提交前，扩展按原 Thread 和请求键保存待核对输入，其他设置页提交时各自保留。重开设置页可点击「核对上次未确认的读取」，有多条时可选任一原请求。换票后复核所选记录的 Profile、主体、Host 代、原授予和路径，再用原参数只读查询接纳。查到后转入原 Turn，查空时保留该条供再次核对。较早的回执晚到仍可结清自己的记录，「查看上次读取」继续指向已确认的较新提交。 [待核对存储](lib/browseros/harness-workspace-pending-admission.ts) · [设置入口](screens/mcp-settings/HarnessWorkspaceReadCard.tsx)

核对到接纳回执且原 Turn 仍在运行时，卡片用同一条签名连接从原快照的 `throughSeq` 接续事件。若快照已是终态，卡片直接显示状态。待核对记录继续按原登记结清。 [恢复与续接](lib/browseros/harness-workspace-task.ts)

重开后查空会恢复所选原请求的只读路径。点击「重试原请求」才在当前签名连接核对原授予，以原 Thread、请求键、授予和路径提交。若另一页已经结清该记录，当前页按原参数只读查询回执。原授予撤回或重授时，可以继续核对或返回待核对列表。返回列表保留待核对记录。 [恢复与重试](lib/browseros/harness-workspace-task.ts) · [设置入口](screens/mcp-settings/HarnessWorkspaceReadCard.tsx)

在侧栏「工作区读取」或设置页，可从列表或已锁定的原请求点「移除待核对记录」。核对相对路径和登记序号，勾选风险提示，再点「确认移除」。点「取消」或在确认区按 Escape 会返回原处。移除后无法在此核对该条回执，已接纳的任务仍由 Host 继续执行。再次提交可能重复读取。

[共用控制器](lib/browseros/harness-workspace-admission.ts)只释放所选项。另一页移除或结清该项时，本页撤下旧确认、停止对应的只读核对、清空被锁定的路径。其他路径草稿、最近回执和目录授权保留。授权仍有效时可重新输入，下一次提交使用新请求键。若记录仅在本页可用，确认只释放本页输入，不触碰同键的会话登记。

[会话锁](lib/browseros/harness-workspace-pending-admission.ts)内重读原身份、工作区、相对路径、请求键和登记序号。空列表保留最大序号。读取失败时可点「重新读取待核对记录」，写入失败后须重新确认。点击移除不会重新授权、重试读取、取消任务或撤销目录授权。 [设置入口](screens/mcp-settings/HarnessWorkspaceReadCard.tsx) · [侧栏入口](screens/sidepanel/index/WorkspaceReadSubmitContribution.tsx)

通过两种入口恢复的任务都可以在原授予仍有效时手动预览。预览正文只在当前页面显示。本页撤权、重置或刷新授予时清理预览和在途等待。 [设置卡片](screens/mcp-settings/HarnessWorkspaceReadCard.tsx)

同一 Profile 内，设置页先启用签名 Native Host 的授予提示，再查询当前授予。发起页未收到选择或撤销回执时，其他打开的设置页仍能收回正文和在途预览，并查询实际授予。旧 Host 使用会话提示兼容路径。原 Turn、接纳回执和状态跟踪继续可用。 [连接适配器](lib/browseros/harness-workspace-task.ts) · [兼容提示](lib/browseros/harness-workspace-grant-invalidation.ts)

设置页保持打开时，签名连接断开会清除活动授权、已显示的正文及在途查询，原 Turn 和待核对输入继续保留。点击「重新连接并查询授权」会换票读取当前授予。原 Profile、主体、Host 代及工作区授予 ID 都匹配时，才可再次点「查看结果」。状态和接纳回执仍按原任务只读查询。 [设置卡片](screens/mcp-settings/HarnessWorkspaceReadCard.tsx)

2026-12-05 增加工作区只读任务。重链 Chromium 上的内置签名扩展使用同一 Client 适配器验证了系统目录选择、接纳、换票和完成状态。扩展开发构建通过。 [签名扩展探针](../../packages/harness/storage/tests/acceptance/native-extension-page.ts)

2026-12-05 增加完成态结果预览，扩展探针覆盖原结果重查和换票。 [签名扩展探针](../../packages/harness/storage/tests/acceptance/native-extension-page.ts)

2026-12-05 真实 Chromium 重载签名扩展页面后挂载正式工作区卡片，通过恢复的授权按钮撤销原授予。 [页面验收](../../packages/harness/storage/tests/acceptance/verify-chromium-native-ipc.ts)

2026-12-05 真实 Chromium 关闭原签名扩展标签页再打开新页。撤销授予后点击「查看上次读取」，正式卡片只发出原 `turn/read` 并显示原完成状态。 [页面验收](../../packages/harness/storage/tests/acceptance/verify-chromium-native-ipc.ts)

2026-12-05 增加「核对原回执」。当前页保留提交时的完整请求，换票后通过只读 RPC 查找原回执。查到的确认回执沿用最近任务的会话存储。 [调用与测试](lib/browseros/harness-workspace-task.test.ts)

2026-12-05 重开设置页后可只读核对最近一条未确认接纳。存储故障时继续提供当前页追踪，双页并发时按原请求清理。 [存储与竞争测试](lib/browseros/harness-workspace-pending-admission.test.ts)

2026-12-05 真机重开签名扩展后通过两条任务恢复路径查看原结算。实际目录选择器的同目录重授得到新 ID，本页撤权后丢弃迟到的预览响应。 [真实 Chromium 验收](../../packages/harness/storage/tests/acceptance/verify-chromium-native-ipc.ts)

2026-12-06 设置页跨页同步已确认的授予变更。初始查询前注册监听，关闭页面时取消订阅。新的提示取消旧授权查询，本页原生操作在途时于回执后核对当前授权。 [通知边界测试](lib/browseros/harness-workspace-grant-invalidation.test.ts)

2026-12-06 增加同一设置页的签名连接断线清理和换票恢复。回归覆盖迟到的授权及正文、等待会话存储时断线、原连接结束监听，以及换票后原身份复核。 [适配器测试](lib/browseros/harness-workspace-task.test.ts) · [签名扩展验收](../../packages/harness/storage/tests/acceptance/verify-chromium-native-ipc.ts)

2026-12-06 增加 Host 授予提示、每次换票重新启用、旧 Host 兼容和同页清理。 [适配器测试](lib/browseros/harness-workspace-task.test.ts)

2026-12-06 增加取消回执未确认后的原 Turn 续查。复用签名连接与原接纳回执，按 `throughSeq` 保留更新状态。 [适配器测试](lib/browseros/harness-workspace-task.test.ts) · [签名验收](../../packages/harness/storage/tests/acceptance/verify-native-host-product.ts)

2026-12-06 增加重开设置页后的取消核对。页面开启时只加载接续入口，点击后才读取原 Turn。跨页按尝试 ID 条件清理，迟到回执无法移除另一页的后续取消。 [会话存储测试](lib/browseros/harness-workspace-pending-interrupt.test.ts) · [签名验收](../../packages/harness/storage/tests/acceptance/verify-native-host-product.ts)

2026-12-06 增加已打开设置页的取消核对入口同步。先注册会话存储监听再读取，并按读取代次丢弃迟到结果。正式 Client 按点击绑定的尝试 ID 核对原任务。 [会话存储测试](lib/browseros/harness-workspace-pending-interrupt.test.ts) · [签名验收](../../packages/harness/storage/tests/acceptance/verify-native-host-product.ts)

2026-12-06 增加正在跟踪同一原 Turn 的双页取消协调。共享槽比较与登记在同一个 Web Lock 内，RPC 在锁外发送。存储或锁不可用时，当前页继续使用原本的取消与只读核对。 [双页竞争测试](lib/browseros/harness-workspace-task.test.ts) · [签名验收](../../packages/harness/storage/tests/acceptance/verify-native-host-product.ts)

2026-12-06 会话存储按原接纳身份保留并行取消，兼容既有单条记录。活动页按原回执匹配，空闲页按最近待核对尝试接续，两者共享原身份与尝试 ID 校验。 [会话存储测试](lib/browseros/harness-workspace-pending-interrupt.test.ts) · [签名验收](../../packages/harness/storage/tests/acceptance/verify-native-host-product.ts)

2026-12-06 会话存储独立保留并行提交的待核对接纳，兼容旧单条记录。重开或跨页变更后按所选原请求核对，最近确认回执按提交前的登记顺序保留。 [接纳测试](lib/browseros/harness-workspace-pending-admission.test.ts) · [签名验收](../../packages/harness/storage/tests/acceptance/verify-native-host-product.ts)

2026-12-06 重开页查空后可显式重试原请求，继续使用原登记顺序。另一页抢先结清时只读核对原回执。 [适配器测试](lib/browseros/harness-workspace-task.test.ts) · [签名验收](../../packages/harness/storage/tests/acceptance/verify-native-host-product.ts)

2026-12-06 支持显式移除一条待核对接纳记录。存储锁内校验原请求和登记序号，兼容旧单条及旧列表。两个签名设置页可观察同一份移除结果。 [会话存储测试](lib/browseros/harness-workspace-pending-admission.test.ts) · [签名验收](../../packages/harness/storage/tests/acceptance/verify-native-host-product.ts)

2026-12-06 签名设置页可从多条待核对取消中选一条，只读恢复原 Turn，再返回列表选择剩余记录。旧入口按尝试 ID 失效，单条入口沿用原文案。 [适配器测试](lib/browseros/harness-workspace-task.test.ts) · [签名验收](../../packages/harness/storage/tests/acceptance/verify-native-host-product.ts)

2026-12-06 签名设置页可隐藏一条待核对取消。共享锁按原尝试更新可见性，隐藏记录继续支持跨页防重、只读核对和原回执结清。 [会话存储测试](lib/browseros/harness-workspace-pending-interrupt.test.ts) · [签名验收](../../packages/harness/storage/tests/acceptance/verify-native-host-product.ts)

2026-12-06 签名设置页可将一条已隐藏的待核对取消移回原列表位置。跨页通知和本页写入后的刷新共用读取代次，原尝试继续参与防重和只读核对。 [会话存储测试](lib/browseros/harness-workspace-pending-interrupt.test.ts) · [签名验收](../../packages/harness/storage/tests/acceptance/verify-native-host-product.ts)

2026-12-06 另一签名设置页结清原取消尝试后，已连接且暂停轮询的跟踪页补查一次原 Turn。沿用原连接、接纳身份与快照水位，后继尝试接管本页提示。 [只读补查测试](lib/browseros/harness-workspace-task.test.ts) · [签名验收](../../packages/harness/storage/tests/acceptance/verify-native-host-product.ts)

2026-12-06 签名设置页按同一连接的 Thread 事件刷新本页首次接纳的原 Turn。真实 Chromium 验证授予撤销与事件监听共存，暂缓事件时零定时查询，交付原快照后精确退订。 [观察测试](lib/browseros/harness-workspace-task.test.ts) · [签名验收](../../packages/harness/storage/tests/acceptance/verify-native-host-product.ts)

2026-12-06 签名设置页重开后从原快照水位接续 Thread。真实 Chromium 使用持久化的运行快照，验证交接间提交的终态回补、精确退订和已结束任务只读一次。 [观察测试](lib/browseros/harness-workspace-task.test.ts) · [签名验收](../../packages/harness/storage/tests/acceptance/verify-native-host-product.ts)

2026-12-06 签名设置页重开后核对丢失的接纳回执，从仍在运行的原 Turn 快照水位续接。真实 Chromium 截断接纳回执，验证原请求只读核对、终态回补与精确退订。 [观察测试](lib/browseros/harness-workspace-task.test.ts) · [签名验收](../../packages/harness/storage/tests/acceptance/verify-native-host-product.ts)

2026-12-06 签名设置页重开后核对未确认的取消，从原 Turn 快照水位续接。验收截住原取消请求，检查恢复页只读查询、终态回补后结清原尝试与精确退订。 [观察测试](lib/browseros/harness-workspace-task.test.ts) · [签名验收](../../packages/harness/storage/tests/acceptance/verify-native-host-product.ts)

2026-12-07 签名设置页在原文档断线换票后，可手动按快照水位接续原 Turn。正式卡片覆盖普通续查和取消核对两条入口。 [本页续查测试](lib/browseros/harness-workspace-task.test.ts) · [签名验收](../../packages/harness/storage/tests/acceptance/verify-native-host-product.ts)

2026-12-07 签名设置页在原文档只读核对丢失的接纳回执，按原 Turn 快照水位接续。当前页和重开页共用快照校验与登记结清。 [核对测试](lib/browseros/harness-workspace-task.test.ts) · [签名验收](../../packages/harness/storage/tests/acceptance/verify-native-host-product.ts)

2026-12-15 网页摘要与工作区读取分别维护最近回执和查询动作。两者共用[身份绑定与存储监听](lib/browseros/harness-session-receipt.ts)及[可见性清理](lib/browseros/harness-sidebar-progress.ts)。网页摘要每次查询独立取票，以 `browser/turn/approval/read` 核对原根任务及当前待审批提示。读取正文时重新核对 Host 代、Profile 和主体，以 `browser/turn/result/read` 查询原根任务，校验接纳序号和最低快照水位。查询结束即关闭连接。最近任务的扩展会话记录只含身份、接纳回执与本地顺序号。不会把票据、授予、标题、URL、原请求、审批内容或摘要写入侧栏缓存。 [回执测试](lib/browseros/harness-browser-receipt.test.ts) · [进度测试](lib/browseros/harness-browser-progress.test.ts) · [正文校验测试](lib/browseros/harness-browser-turn.test.ts) · [签名验收](../../packages/harness/storage/README.md#browser-sidebar-progress)

2026-12-15 签名设置页和侧栏共用工作区读取的状态名称、快照水位判定、事件订阅与兼容轮询。侧栏使用独立的只读查询连接。真实 Chromium 验证收起、对话组件重挂、断线重连、终态补查及资源释放。 [侧栏测试](lib/browseros/harness-workspace-progress.test.ts) · [签名验收](../../packages/harness/storage/README.md#workspace-sidebar-progress)

2026-12-15 侧栏预览与终态观察使用不同的连接。每次点击先复核原 Host 代、Profile 与主体，同一条签名连接依次调用 `workspace/read/grant/watch`、`workspace/read/grant/current` 和 `workspace/read/result`。不支持监听时可回设置页查看。原授予发生变更即停止预览，重新授权同一目录也不能恢复原结果。显示期间保留一条连接，连接满额时可隐藏已有预览后手动重试。正文只保留在展开的面板中。 [签名查询测试](lib/browseros/harness-workspace-preview.test.ts) · [会话生命周期测试](../../packages/harness/client-ui/tests/workspace-read-preview.test.tsx)

2026-12-16 [签名审批适配器](lib/browseros/harness-browser-approval.ts)供设置页和侧栏共用。每次答复先核对原连接身份，登记尝试，再在同一连接重读原根任务。待审批目标、展示内容、参数摘要、策略版本及有效期必须与用户看到的请求一致。已过期、授权已失效、快照水位回退或无法登记尝试时不发出答复。收到匹配的决定且记录序号晚于复查快照才确认成功。

[待核对登记](lib/browseros/harness-browser-approval-attempt.ts)独立使用 `session:harness.browser.approval-attempts`。Web Locks 只保护跨页登记和条件清理。记录含原连接身份、Thread、Turn、接纳序号、审批 ID、调用 ID 和本次尝试 ID，不含决定、审批正文、票据或 Tab 授予。只读核对用新票据向 Host 提交原四个目标标识。迟到的清理不能删除后来的尝试。 [签名答复测试](lib/browseros/harness-browser-approval.test.ts) · [登记测试](lib/browseros/harness-browser-approval-attempt.test.ts) · [签名实测](../../packages/harness/storage/README.md#browser-sidebar-progress)

2026-12-16 [侧栏取消适配器](lib/browseros/harness-workspace-interrupt.ts)沿用[工作区 Client](lib/browseros/harness-workspace-task.ts)和 `session:harness.workspace.pending-interrupt`。侧栏必须在同源锁内登记成功才可发送。设置页在会话存储不可用时仍保留原连接操作能力。只读核对取得的连接和尝试 ID 必须与再次点击一致。跨页替换、清理和迟到回执由目标与尝试 ID 共同约束。 [适配器回归](lib/browseros/harness-workspace-interrupt.test.ts) · [签名场景](../../packages/harness/storage/README.md#workspace-sidebar-cancel)

2026-12-16 [网页摘要提交适配器](lib/browseros/harness-browser-submit.ts)由设置页和 `sidebar.footer` 共用。授权点击同步进入 Chromium，再取一次性票据。签名连接依次调用 `browser/turn/thread/create` 和 `browser/turn/start`，后者绑定原 Thread、授权 ID、请求键和固定摘要指令。只把原 Thread 的有效接纳回执交给最近任务记录。收起、隐藏、卸载和对话切换只释放侧栏自身的等待、监听和连接。 [选页测试](hooks/use-harness-browser-tabs.test.tsx) · [提交测试](lib/browseros/harness-browser-submit.test.ts) · [签名侧栏验收](../../packages/harness/storage/README.md#browser-sidebar-submit)

2026-12-16 [读取提交适配器](lib/browseros/harness-workspace-submit.ts)由设置页和侧栏复用。各自先监听授权变化再取当前授权，目录选择与撤权由用户点击触发。签名连接创建专用 Thread 后，先在会话内登记原请求，再核验授权和连接并提交。确认回执按登记顺序发布到原有进度入口。重新挂载只列出同一 Host 代、Profile 与主体的待核对记录。查证和重试绑定原 Thread、请求键、工作区与路径。 [提交测试](lib/browseros/harness-workspace-submit.test.ts) · [签名侧栏验收](../../packages/harness/storage/README.md#workspace-sidebar-submit)

2026-12-17 PR-16 第十二片在工作区设置卡片和侧栏页脚接入[共用移除确认](../../packages/harness/client-ui/src/views/AdmissionDismissConfirmation.tsx)。跨页移除会释放对应的重试输入，漏收登记通知时仍跟踪本页原请求。沿用原核对、显式重试、撤权和 Host 收尾流程。 [并发与重挂测试](lib/browseros/harness-workspace-submit.test.ts) · [会话锁测试](lib/browseros/harness-workspace-pending-admission.test.ts)

2026-12-17 PR-16 第十三片把网页摘要原根任务的停止与核对接入侧栏 Shell。与工作区共用[停止面板](../../packages/harness/client-ui/src/views/TurnInterruptPanel.tsx)和[会话登记规则](lib/browseros/harness-session-interrupt.ts)，按原接纳分别防重。 [跨页与重挂测试](lib/browseros/harness-browser-interrupt.test.ts) · [生产构建检查](tests/acceptance/verify-harness-sidebar.ts)

2026-12-18 PR-16 第十四片把 [Browser 委派只读查询](lib/browseros/harness-browser-delegation.ts)接入侧栏进度。核对原接纳和父子两条事件流的序号，收起或换页后丢弃迟到回复。 [适配器测试](lib/browseros/harness-browser-delegation.test.ts) · [签名扩展验收](../../packages/harness/storage/README.md#browser-sidebar-delegation)

2026-12-19 PR-16 第十七片接入 `sidebar.agent-list` 与[签名目录查询](lib/browseros/harness-agent-list.ts)，和 Browser 操作共用[单次连接生命周期](lib/browseros/harness-short-connection.ts)。通过[普通与隐身窗口、旧 Host 和在途卸载测试](lib/browseros/harness-agent-list.test.ts)、[WXT 入口检查](tests/acceptance/verify-harness-sidebar.ts)及[签名侧栏验收](../../packages/harness/storage/README.md#sidebar-agent-list)。

2026-12-19 PR-16 第十八片用[正式 Host 签名验收](../../packages/harness/storage/README.md#native-product-experts)核对 HTTPS 专家的说明和技能、刷新与重挂、原 Profile 重启及不同 Profile 隔离。沿用已有目录贡献与连接。

2026-12-19 PR-16 第十九片接入 [签名启动发现观察](lib/browseros/harness-agent-list-watch.ts)，与网页摘要共用[可取消的重连等待](lib/browseros/harness-subscription.ts)。已验证[在途变更、补读核权、版本冲突、按需降级、断线恢复与卸载](lib/browseros/harness-agent-list-watch.test.ts)及[真实签名侧栏自动更新](../../packages/harness/storage/README.md#native-product-experts)。

2026-12-19 修复 Windows 下的[云同步关闭提示测试](components/cloud-sync/CloudSyncRetiredNotice.test.tsx)和[构建归档测试](lib/build/archive-source-maps.test.ts)。按当前中文界面验证[添加模型](screens/ai-settings/AddProviderSection.test.tsx)及[已配置模型和智能体菜单](screens/ai-settings/configured-targets.helpers.test.ts)，全量 111 个文件共 1,079 项通过。

2026-12-21 PR-16 第四十六片 增加原生预设只读设置和本轮选择。 [实施与验证](../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-chat-presets)

2026-12-21 PR-16 第四十七片 接入签名技能目录与原版阅读。 [实施与验证](../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-skill-directory)

2026-12-21 PR-16 第四十八片 接入出站 MCP 目录，和技能共用一条观察连接。 [实施与验证](../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-mcp-inventory)

2026-12-22 PR-16 阶段 D 补充后台取消、工作流取消及诊断导出的键盘和窄屏复验。

2026-12-21 PR-16 第五十片 增加旧定时任务与原生任务往返、键盘操作、撤权和丢回执验证。 [实施与验证](../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-jobs)

2026-12-21 PR-16 第五十一片 接入定义选择、父任务往返与节点详情，切换不另行握手。 [实施与验证](../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-workflow)

2026-12-22 PR-16 阶段 F 修复历史弹窗组字退出、Tab 越界和深色主题，补充真实 WXT 入口与签名故障隔离验证。

2026-12-22 PR-16 阶段 E 联合 保留旧端兼容并对受管目录失效和后继 API 采用通用视图。 [验收记录](../../GensideAI_Native_Harness_PR16_Stage_E_Acceptance.md)

2026-12-22 PR-16 第五十五片 接入提纲显式选页、接纳核对、审批停止与原证据核对。 [实施与验证](../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-browser-page-outline)

2026-12-22 PR-16 第五十四片 接入展示编辑、跨页变化和受管视图释放。 [实施与验证](../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-client-plugins)

2026-12-22 PR-16 第五十三片 新增可信插件入口、原请求核对与跨页互斥。 [实施与验证](../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-host-plugins)

2026-12-21 PR-16 第五十二片 接入原生历史和任务中心的诊断、上下文与受管文件保存。 [实施与验证](../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-diagnostics)

2026-12-21 PR-16 第四十九片 接入原生历史和网页摘要进度，复用签名连接并隔离旧回复。 [实施与验证](../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-agent-execution)

2026-12-21 PR-16 [阶段 C 联合验收](../../GensideAI_Native_Harness_PR16_Stage_C_Acceptance.md) 覆盖两种原生服务同时开启、原生配置的键盘交互和两种历史入口的隔离。

2026-12-21 PR-16 第四十二片 [阶段 B](../../GensideAI_Native_Harness_PR16_Stage_B_Acceptance.md) 增加普通原生对话的独立入口、显式提交、双面板防重与原接纳核对。保留旧版草稿和独立历史来源。

2026-12-21 PR-16 [阶段 A 联合验收](../../GensideAI_Native_Harness_PR16_Stage_A_Acceptance.md)覆盖没有本页定位记录时从历史直接查找执行、双面板断线与撤权、六处贡献和旧版对话。展开、切换或刷新只读结果不发起新任务。

2026-12-20 PR-16 第三十七片 在原执行行核验父子执行、AX 调用与委派结算。双装配 SQLite 和签名双面板专项通过。

2026-12-20 PR-16 第三十八片 在目录或历史观察之外，按需使用本面板第二个名额观察原委派，收起后精确归还。应用协议 66 个请求、8 个通知。验证了旧 Host、两种装配、双面板反复换绑和断线补读。

2026-12-20 PR-16 第三十九片 从原生会话显式定位已离槽执行并核对网页摘要，已加载的助手正文只展示一次。定位、执行状态和原摘要独立授权。验证了 SQLite 连续任务、固定窗口、两页签名读取和重挂。

2026-12-21 PR-16 第四十片 在原生目录或历史执行行核对工作区原读取，受控预览和显式停止均借用本页连接。静态和 Cordis 验证历史与授予观察共存、原授予撤销和替换、跨连接退订隔离。Windows 双签名页验证原结算、空文件、取消防重和丢包恢复。

2026-12-21 PR-16 第四十一片 按原接纳定位历史专家任务，分别核验首次回执、最近的有效查询和取消结算，复用受信任的本地结果视图。验证静态与 Cordis、签名双面板、两个 Renderer、撤权与断线重挂。历史操作没有新增外发。

2026-12-20 PR-16 第三十六片接入原网页摘要的 Shell 审批与只读回执核对。[原执行审批测试](lib/browseros/harness-thread-approval.test.ts)覆盖批准与拒绝竞争、停止、迟到响应、断线、重新挂载和身份变化。[跨页登记](lib/browseros/harness-browser-approval-attempt.ts)只保存原接纳、审批与尝试标识，排队期间可以随视图退出。[生产侧栏验收](tests/acceptance/verify-harness-sidebar.ts)检查上方审批区变矮或消失后，正在阅读的正文仍在原位置。

2026-12-20 PR-16 第三十五片在原生会话详情接入网页摘要显式停止。[共用取消与跨页测试](lib/browseros/harness-browser-interrupt.test.ts)覆盖两种回执格式、换轮时撤下操作、原审批隔离和未确认恢复。[签名双面板验收](../../packages/harness/storage/tests/acceptance/sidebar-thread-turn.ts)分别验证持续在线和掉线恢复。

2026-12-20 PR-16 第三十四片接入根会话原执行状态、历史关联和重挂核对。[签名适配测试](lib/browseros/harness-thread-list.test.ts)与[双面板验收](../../packages/harness/storage/tests/acceptance/sidebar-thread-turn.ts)覆盖换票、迟到响应及实际取消。

2026-12-20 PR-16 第三十三片接入目录变化提示、新会话发现与活动快照更新。[签名适配与恢复](lib/browseros/harness-thread-list.test.ts) · [多页与双面板验收](../../packages/harness/storage/tests/acceptance/sidebar-thread-list-watch.ts)

2026-12-20 PR-16 第三十二片接入历史变化提示和自动更新。[签名连接与恢复](lib/browseros/harness-thread-list.test.ts) · [同一根会话双侧栏](../../packages/harness/storage/tests/acceptance/sidebar-thread-history.ts)

2026-12-20 PR-16 第三十一片接入只读历史正文和固定快照续页。[签名读取与拒绝](lib/browseros/harness-thread-list.test.ts) · [双窗口断线和重挂](../../packages/harness/storage/tests/acceptance/sidebar-thread-transcript.ts)

2026-12-20 PR-16 第三十片在现有历史入口增加原生根会话目录。[签名与恢复测试](lib/browseros/harness-thread-list.test.ts) · [双页探针](tests/acceptance/thread-history.probe.tsx) · [WXT 入口验收](tests/acceptance/verify-harness-sidebar.ts)

2026-12-20 PR-16 第二十九片在 [Shell](components/layout/ExpertTurnShell.tsx) 接入 `sidebar.expert-result`。两种随包视图按原版本展示，目录换版、禁用和断线重连均按原请求核对。

2026-12-20 PR-16 第二十八片增加远端任务风险确认与独立审批，未确认时仅核对原请求。[跨页面与换票测试](lib/browseros/harness-expert-turn.test.ts) · [真实双页签名验收](../../packages/harness/storage/tests/acceptance/sidebar-expert-turn.ts)

2026-12-20 PR-16 第二十七片接入原任务查询和跨页恢复。[扩展回执测试](lib/browseros/harness-expert-turn.test.ts) · [双文档签名验收](../../packages/harness/storage/tests/acceptance/sidebar-expert-turn.ts)

2026-12-20 PR-16 第二十六片接入专家文本提交、独立审批与首次回执。通过[丢回执、跨页防重和重新挂载测试](lib/browseros/harness-expert-turn.test.ts)与[双页签名验收](../../packages/harness/storage/tests/acceptance/sidebar-expert-turn.ts)。

2026-12-20 PR-16 第二十五片接入专家技能标签。通过[签名只读、断线与卸载测试](lib/browseros/harness-expert-skills.test.ts)和[双页签名交互](../../packages/harness/storage/tests/acceptance/sidebar-expert-tabs.ts)。

2026-12-20 PR-16 第二十四片增加[签名换版](lib/browseros/harness-expert-config-change.ts)、精确回读与跨页恢复。通过[换版](lib/browseros/harness-expert-config-change.test.ts)和[移除](lib/browseros/harness-expert-unregistration.test.ts)回归。

2026-12-19 PR-16 第二十三片增加[显式移除与原请求恢复](lib/browseros/harness-expert-unregistration.ts)。通过[断线、双面板和历史回执测试](lib/browseros/harness-expert-unregistration.test.ts)及签名扩展验收。

2026-12-19 PR-16 第二十二片在[专业智能体注册入口](screens/mcp-settings/IntegrationsSection.tsx)接入候选、明确确认与原请求核对。通过[会话和签名适配测试](lib/browseros/harness-expert-registration.test.ts)、[设置页测试](screens/mcp-settings/MCPSettingsPage.test.tsx)、[三种 WXT 入口](tests/acceptance/verify-harness-sidebar.ts)和[实际签名双页面验证](../../packages/harness/storage/tests/acceptance/sidebar-expert-registration.ts)。

2026-12-19 PR-16 第二十一片在现有目录增加[管理专家](../../packages/harness/client-ui/src/views/ExpertSettingsPanel.tsx)。通过[原版本、失效通知和断线回读测试](lib/browseros/harness-agent-refresh.test.ts)及[真实侧栏与重启验收](../../packages/harness/storage/README.md#native-product-experts)。

2026-12-19 PR-16 第二十片增加[签名显式重新发现、跨面板核对与失败重试](lib/browseros/harness-agent-refresh.test.ts)。通过[并发取票与撤回](lib/browseros/harness-connection.test.ts)、[审批回执](lib/browseros/harness-browser-approval.test.ts)和[双面板签名实测](../../packages/harness/storage/tests/acceptance/sidebar-expert-refresh.ts)。

2026-12-18 PR-16 第十六片接入[网页摘要根任务自动更新](lib/browseros/harness-browser-progress.ts)，与委派详情共用签名观察。覆盖[跨页审批、终态回读、在途取消和重连](lib/browseros/harness-browser-turn-watch.test.ts)及[真实签名验收](../../packages/harness/storage/README.md#browser-sidebar-progress)。

2026-12-18 PR-16 第十五片接入 Browser 委派自动更新。验证[握手复用、原身份、重连和旧代隔离](lib/browseros/harness-browser-delegation-watch.test.ts)与[签名侧栏](../../packages/harness/storage/README.md#browser-sidebar-delegation)的跨页审批和取消。

```text
app/
├── entrypoints/    # 扩展入口：应用页、侧边栏、后台和内容脚本
├── screens/        # 按功能组织的完整页面
├── modules/        # 业务数据请求、状态管理和 React Hooks
├── components/     # 页面之间复用的界面组件
├── lib/            # 浏览器适配、通信、存储和公共工具
├── hooks/          # 通用 React Hooks
├── assets/         # 通过代码导入、参与打包的图片与图标
├── public/         # 按原路径复制到扩展产物的静态资源
├── styles/         # 全局样式、主题和字体声明
├── schema/         # GraphQL Schema 源文件
├── generated/      # GraphQL 自动生成代码
├── .wxt/           # WXT 自动生成的类型与配置
├── dist/           # 扩展构建产物及 Source Map 归档
└── node_modules/   # 当前工作区依赖
```

阅读代码可以从 `entrypoints/` 开始，沿着页面引用找到 `screens/`，再查看 `modules/` 的业务逻辑以及 `lib/` 的通信、存储实现。页面复用的界面放在 `components/`。

## 2. entrypoints：扩展从哪里启动

WXT 根据这里的目录和文件识别扩展入口。页面入口通常由 `index.html`、`main.tsx` 和 `App.tsx` 组成，分别负责 HTML 容器、React 初始化和路由。

| 子目录 / 文件 | 用途 | 主要阅读位置 |
| --- | --- | --- |
| `entrypoints/app/` | 完整应用页，构建为 `app.html`。主页、设置、定时任务、引导等功能通过同一页面的 Hash 路由访问。 | `App.tsx` 查看路由；`main.tsx` 查看主题、查询缓存、分析等初始化。 |
| `entrypoints/sidepanel/` | 浏览器原生侧边栏页面，构建为 `sidepanel.html`，承载聊天界面。 | `App.tsx` 引入聊天页面；`sidepanel.css` 管理侧边栏专用样式。 |
| `entrypoints/background/` | 扩展后台 Service Worker。监听浏览器事件与消息，管理侧边栏、会话订阅、定时任务同步、旧数据迁移和诊断注册。 | `index.ts`；`scheduledJobRuns.ts` 处理定时任务运行。 |
| `entrypoints/glow.content/` | 注入网页的 Agent 执行反馈脚本，显示边缘发光效果、停止按钮及完成反馈。 | `index.ts`；`GlowMessage.ts` 定义消息类型。 |
| `entrypoints/content.ts` | 普通网页内容脚本，注册专业智能体证据浮层。 | 具体实现位于 `lib/browseros/`。 |
| `entrypoints/selection.content.ts` | 监听网页选中文字，按标签页保存文本、页面标题和 URL，供聊天上下文使用。 | 数据存储位于 `lib/selected-text/`。 |

当前没有独立的 `entrypoints/newtab/`、`entrypoints/options/` 或 `entrypoints/onboarding/`；相关页面集中在 `entrypoints/app/` 的路由中。

## 3. screens：每个功能页面在哪里

这里按用户看到的功能组织代码，包含页面及其专用子组件、辅助函数和 Hooks。下表中的应用路由均为 `app.html#` 后的路径。

| 子目录 | 用途 | 路由 / 使用位置 |
| --- | --- | --- |
| `screens/agent-command/` | 应用首页的任务输入和会话发起界面。 | `/home` |
| `screens/newtab/` | 主页与新标签页相关界面，包括聊天、最近访问、任务结果及个性化。 | `/home` 的布局与子页面 |
| `screens/sidepanel/` | 侧边栏聊天、消息展示、工具执行过程和会话历史。 | `sidepanel.html`，部分组件也被其他页面复用 |
| `screens/ai-settings/` | 模型提供商和聊天目标配置，包括 API Key、模型选择、OAuth、ACP 编程智能体及默认目标。 | `/settings/ai` |
| `screens/mcp-settings/` | MCP 服务与工具、集成、技能、A2A 专业智能体及采集服务配置。 | `/settings/mcp` |
| `screens/connect-mcp/` | 连接应用与 MCP 服务，包含自定义 MCP 添加对话框。 | `/connect-apps` |
| `screens/customization/` | 外观和工具栏设置。 | `/settings/customization` |
| `screens/scheduled-tasks/` | 定时任务列表、创建、技能选择和运行结果展示。 | `/scheduled` |
| `screens/skill-recorder/` | 浏览器自动化中心，本地管理任务、打开初始网页及录制侧边栏。 | `/skill-recorder` |
| `screens/onboarding-ai/` | 首次配置 AI 的引导页。 | `/onboarding/ai` |
| `screens/features/` | 产品功能介绍与视频展示。 | `/features` |

进一步细分的目录：

| 子目录 | 用途 |
| --- | --- |
| `screens/newtab/index/` | 主页内容组件，如聊天、品牌展示、最近访问、导入提示和任务结果。 |
| `screens/newtab/layout/` | 主页布局、焦点区域及路由辅助逻辑。 |
| `screens/newtab/personalize/` | 个性化配置页面和模板，对应 `/home/personalize`。 |
| `screens/sidepanel/index/` | 聊天主界面及专用组件，如输入区、消息操作、工具批次、选中文字和历史浮层。 |
| `screens/sidepanel/history/` | 会话历史界面。 |
| `screens/sidepanel/history/components/` | 历史会话的分组、列表、条目及格式化工具。 |
| `screens/sidepanel/history/local/` | 本地会话历史视图。 |
| `screens/ai-settings/graphql/` | AI 设置相关 GraphQL 文档定义，供代码生成扫描。 |

诊断页路由为 `/settings/diagnostics`，组件来自共享包 `@browseros/diagnostics/view`，因此本目录没有对应的 `screens/diagnostics/`。

## 4. modules：业务数据和状态如何组织

这里封装功能领域的数据请求、状态协调和 React Hooks。常见命名中，`*.api.ts` 负责请求，`*.hooks.ts` 负责 React 集成，`*.helpers.ts` 负责辅助逻辑。

| 子目录 | 用途 |
| --- | --- |
| `modules/agents/` | ACP 智能体的查询、创建、更新和探测，以及 A2A 智能体请求与响应处理。 |
| `modules/browseros/` | 在 React 中获取本地 Agent Server 地址和浏览器能力信息。 |
| `modules/chat/` | 聊天核心逻辑：会话上下文、请求构造、消息流、恢复与持久化、聊天目标选择和执行历史跟踪。 |
| `modules/chat-actions/` | 输入框交互，包括模式切换、附加标签页、提交消息和停止执行。 |
| `modules/conversations/` | 会话列表查询、历史列表组织和当前会话上下文。 |
| `modules/llm-providers/` | 模型提供商的服务端读写、查询刷新、OAuth 流程和授权状态。 |
| `modules/local-first-migration/` | 将旧扩展存储中的模型配置、默认提供商、定时任务和运行记录迁移到本地服务，包含等待服务就绪及迁移标记管理。 |
| `modules/schedules/` | 定时任务及运行记录的 API 请求、React Hooks、辅助逻辑和变更通知。 |
| `modules/skill-recorder/` | 为目标标签页打开原生侧边栏，通过 `/skill-recorder/panel` 控制本地录制器。 |
| `modules/skills/` | 技能相关 API 请求。 |
| `modules/workspace/` | 工作目录选择、最近目录和当前选中目录的状态管理。 |

## 5. components：哪些界面可以复用

| 子目录 | 用途 |
| --- | --- |
| `components/agents/` | 智能体品牌标识、适配器图标和页面提示。 |
| `components/ai-elements/` | AI 交互组件，如消息、Markdown、代码块、推理过程、工具调用、引用、输入框和工作流画布。 |
| `components/chat/` | 业务聊天组件，如模型/智能体选择、专业证据引用和临时凭据提示。 |
| `components/chat/__fixtures__/` | 聊天组件测试或预览所用的示例数据。 |
| `components/cloud-sync/` | 云同步功能退役后的提示组件。 |
| `components/elements/` | 应用级小组件，如标签页选择、工作目录选择、主题切换和应用选择。 |
| `components/layout/` | 应用侧栏、设置侧栏和聊天页面的整体布局。 |
| `components/mcp/` | MCP 服务图标、API Key 对话框等共享组件。 |
| `components/promo/` | Product Hunt 等推广展示组件及展示状态存储。 |
| `components/sidebar/` | 应用与设置导航侧栏，包含品牌、历史和用户区域。 |
| `components/ui/` | 基础 UI 控件，如按钮、输入框、对话框、菜单、标签页、滚动区和 Markdown 编辑器。 |
| `components/ui/svgs/` | 以 React 组件形式维护的品牌 SVG 图标。 |

根目录下的 `components/theme-provider.tsx` 提供主题上下文。

## 6. lib：浏览器、通信、存储和工具

这里提供接口与基础能力，`modules/` 则围绕具体业务组织数据和状态。`lib/` 也包含 Provider 和少量 Hooks，并非所有文件都是纯工具函数。

| 功能 | 说明 |
|---|---|
| Provider Selector | 选择已配置的 LLM Provider |
| Tab Attachment | 添加浏览器标签页作为上下文 |
| Tool Calls | 可视化展示 MCP Tool 调用过程 |
| Message Actions | Like、Dislike、Copy |
| Conversation Management | 旧版对话创建与历史管理、签名原生根会话目录和只读正文的分页、观察、原执行核对及 Shell 网页摘要停止 |
| 网页摘要 | 从页脚显式选页、授权提交，在侧栏批准一次或拒绝原委派 |
| 任务进度 | 按需查看上次工作区读取或网页摘要的进度，根任务完成后可查看网页摘要正文 |

消息目录进一步分为：

| 子目录 | 用途 |
| --- | --- |
| `lib/messaging/runtime/` | 扩展运行时消息类型、发送与监听，如获取标签页 ID、切换侧边栏和停止 Agent。 |
| `lib/messaging/server/` | 与后台服务请求相关的消息封装，以及聊天请求体构造。 |
| `lib/messaging/sidepanel/` | 携带搜索内容打开侧边栏的消息。 |
| `lib/messaging/schedules/` | 定时任务相关消息。 |

`lib/` 根目录还包含附件处理（`attachments.ts`）、环境变量读取（`env.ts`）、样式工具（`utils.ts`）、平台判断（`useIsMac.ts`）和年份工具（`getCurrentYear.ts`）。

## 7. 资源、样式和自动生成目录

| 目录 | 用途 | 修改方式 |
| --- | --- | --- |
| `hooks/` | 通用 React Hooks，目前包含判断移动端视口的 `use-mobile.ts`。 | 手动维护。 |
| `assets/` | 代码通过 import 引用的品牌图片、头像、背景和图标，由构建工具处理。 | 修改源资源及其引用。 |
| `assets/mcp-icons/` | MCP 服务与第三方集成图标。 | 按对应服务维护图标。 |
| `public/` | 静态文件直接复制到扩展产物，包含 favicon 等。 | 修改源文件，注意资源路径。 |
| `public/icon/` | Manifest 使用的不同尺寸扩展图标。 | 替换对应尺寸图片。 |
| `public/geist/` | Geist 字体。 | 与 `styles/global.css` 的字体声明配套维护。 |
| `public/geist-mono/` | Geist Mono 等宽字体。 | 与字体声明配套维护。 |
| `styles/` | 全局样式、Tailwind 声明、主题变量和字体定义，主要文件是 `global.css`。 | 手动维护；侧边栏专用样式另见 `entrypoints/sidepanel/sidepanel.css`。 |
| `schema/` | GraphQL Schema 源文件，默认使用 `schema.graphql`。 | Schema 变化后重新运行代码生成。 |
| `generated/`、`generated/graphql/` | GraphQL 类型、文档封装、fragment 辅助代码及 Schema 副本。 | 由 `bun run codegen` 生成，不直接编辑。 |
| `.wxt/` | WXT 生成的 TypeScript 配置、声明和自动导入信息，`types/` 是生成的类型目录。 | 由 WXT 生成，不直接编辑。 |
| `dist/` | 扩展构建输出。开发版通常在 `chrome-mv3-dev/`，生产版通常在 `chrome-mv3/`；`sourcemaps/` 保存构建归档的 Source Map。 | 从源码重新构建；其他本地验证产物可能随工作环境出现。 |
| `node_modules/` | 安装的依赖。 | 使用 Bun 管理。 |

`generated/`、`.wxt/`、`dist/` 和 `node_modules/` 均由工具生成，并被当前 `.gitignore` 排除。

## 8. 要改某项功能，先找哪里

| 要修改的内容 | 优先查看 |
| --- | --- |
| 应用路由或新增页面 | `entrypoints/app/App.tsx`、对应 `screens/` 目录。 |
| 主页任务输入 | `screens/agent-command/`。 |
| 侧边栏聊天布局、消息样式 | `screens/sidepanel/index/`、`components/chat/`、`components/ai-elements/`。 |
| 侧边栏宽度、滚动或定位 | `entrypoints/sidepanel/sidepanel.css`、`components/layout/ChatLayout.tsx`。 |
| 聊天请求、恢复或消息流 | `modules/chat/`，并结合 `modules/conversations/`、`lib/rpc/` 查看。 |
| 模型或智能体配置 | `screens/ai-settings/`、`modules/llm-providers/`、`modules/agents/`。 |
| MCP、技能或专业智能体管理 | `screens/mcp-settings/`、`screens/connect-mcp/`、`modules/skills/`、`lib/mcp/`。 |
| 定时任务 | `screens/scheduled-tasks/`、`modules/schedules/`、`lib/schedules/`、`entrypoints/background/scheduledJobRuns.ts`。 |
| 网页证据浮层 | `entrypoints/content.ts` 和 `lib/browseros/` 中对应实现。 |
| 主题、配色和产品图片 | `styles/global.css`、`components/theme-provider.tsx`、`assets/`、`public/`。 |
| 扩展名称、权限或构建行为 | `wxt.config.ts`。 |

测试主要与被测代码放在一起，使用 `*.test.ts` / `*.test.tsx` 命名；当前没有统一的顶层 `tests/` 目录。

## 9. 根目录配置与常用命令

| 文件 | 用途 |
| --- | --- |
| `package.json` | 工作区依赖和开发、构建、检查脚本。 |
| `wxt.config.ts` | WXT、Manifest、Vite、Tailwind、Sentry 和 Source Map 归档配置。 |
| `web-ext.config.ts` | 开发浏览器路径、独立用户目录、启动参数和端口配置。 |
| `web-ext.config.test.ts` | 开发浏览器配置测试。 |
| `tsconfig.json` | TypeScript 配置。 |
| `biome.json` | 代码格式化和静态检查配置。 |
| `codegen.ts` | GraphQL Schema 来源、文档扫描和生成输出配置。 |
| `components.json` | UI 组件工具配置。 |
| `.gitignore` | 构建产物、依赖、环境变量和生成代码的忽略规则。 |
| `CHANGELOG.md` | 版本变更记录。 |
| `CLAUDE.md` | 面向代码助手的项目说明。 |

开发环境使用 Bun；版本要求见 [工作区根 package.json](../../package.json)。从 `packages/browseros-agent/` 安装工作区依赖，再进入本目录：

```powershell
# 在 packages/browseros-agent/ 下执行
bun install

# 首次配置时，从示例创建共享开发环境文件；已有文件则保留
if (!(Test-Path .env.development)) {
  Copy-Item .env.development.example .env.development
}

Set-Location apps/app
bun run dev
```

**第二步：打开浏览器扩展管理页面**

```text
chrome://extensions
```

**第三步：加载扩展**

1. 开启 Developer Mode（开发者模式）。
2. 点击 Load unpacked（加载已解压的扩展程序）。
3. 选择 WXT 生成的扩展构建目录，通常位于 `dist/` 下。
4. 确认 BrowserOS Agent Extension 加载成功。

### 4.4 环境变量

扩展开发配置统一存放在 Monorepo 根目录：

```text
.env.development
```

示例：

```env
SENTRY_ORG=your-org
SENTRY_PROJECT=your-project
SENTRY_AUTH_TOKEN=your-token
```

上述变量主要用于 Sentry 相关功能。

### 4.5 GraphQL Schema

默认使用项目内置 Schema：

```text
schema/schema.graphql
```

通常不需要额外配置。

如果需要使用其他 API 项目的 GraphQL Schema，可设置：

```env
GRAPHQL_SCHEMA_PATH=/path/to/api-repo/.../schema.graphql
```

随后执行：

```bash
bun run codegen
```

生成对应的 GraphQL 类型代码。

---

## 5. 工程规范与开发工具

### 5.1 Bun

项目统一使用 Bun 作为 Runtime 和 Package Manager。

安装依赖：

```bash
bun install
```

执行项目脚本：

```bash
bun run <script>
```

Bun 版本限制通过 `package.json` 中的 `engines` 字段管理。

### 5.2 Biome

项目使用 `biome.json` 统一管理代码检查和格式化。

主要规范：

| 类型 | 规范 |
|---|---|
| 缩进 | 2 个空格 |
| 字符串 | 单引号 |
| 分号 | 不使用 |
| Lint | Biome 推荐规则及自定义检查 |
| 未使用代码 | 检测 Unused Imports / Variables |
| CSS | 支持 Tailwind CSS Directive 解析 |
| Import | 通过 Assist Action 自动整理导入顺序 |

### 5.3 常用开发命令

| 命令 | 功能 |
|---|---|
| `bun run dev` | 启动开发环境，支持 Hot Reload |
| `bun run build` | 构建生产环境扩展 |
| `bun run zip` | 创建可分发 ZIP |
| `bun run lint` | 执行 Biome Lint |
| `bun run lint:fix` | 自动修复可修复的 Lint 问题 |
| `bun run typecheck` | TypeScript 类型检查 |
| `bun run test` | 运行 WXT 类型准备和按文件隔离的扩展测试 |
| `bun run codegen` | 生成 GraphQL 类型代码 |
| `bun run clean:cache` | 清理构建缓存 |

[源码映射归档测试](lib/build/archive-source-maps.test.ts)使用工作区 WXT CLI 在临时目录构建两个入口。[测试配置](tests/fixtures/source-map-build.config.ts)在本地记录两个入口的完整映射，调用扩展的 `build:done` 进行归档，并核对扩展目录与 WXT 输出清单。测试不上传文件。

---

## 6. 发布与更新流程

### 6.1 发布机制

BrowserOS Agent Extension 正式发布时会被构建为签名后的 CRX 文件。

主要 GitHub Actions Workflow：

| Workflow | 职责 |
|---|---|
| `release-browseros.yml` | BrowserOS 产品整体发布 |
| `release-extensions.yml` | 构建和发布扩展 CRX |
| `release-extension-feeds.yml` | 生成和发布扩展更新 Feed |

当产品发布配置满足以下条件时，会触发扩展发布：

```text
extensions = alpha
或
extensions = prod
```

同时需要设置：

```text
extensions_version
```

### 6.2 独立发布 Agent Extension

如果仅发布 Agent Extension，可以通过 GitHub CLI 手动触发 Workflow：

```bash
gh workflow run release-extensions.yml \
  -f version=0.0.119 \
  -f extension=agent
```

参数说明：

- `version`：指定扩展版本，例如 `0.0.119`。
- `extension`：指定扩展类型，此处为 `agent`。

### 6.3 发布更新 Feed

更新 Feed 使用独立 Workflow，默认以 `dry-run` 模式执行，不会直接正式发布。

**第一步：生成并检查 Feed**

```bash
gh workflow run release-extension-feeds.yml \
  -f channel=alpha \
  -f pins=agent=0.0.119
```

**第二步：确认 CRX 与 Diff**

检查扩展版本、CRX 文件和生成的更新 Feed 差异。

**第三步：正式发布 Feed**

```bash
gh workflow run release-extension-feeds.yml \
  -f channel=alpha \
  -f pins=agent=0.0.119 \
  -f publish=true
```

### 6.4 完整发布流程

```text
Agent Extension 代码更新
            ↓
运行测试与生产构建
            ↓
release-extensions.yml
            ↓
生成签名 CRX
            ↓
release-extension-feeds.yml
            ↓
Feed Dry-run
            ↓
检查 CRX / Diff
            ↓
publish=true
            ↓
正式发布更新 Feed
```

### 6.5 历史发布方式

以下方式属于历史方案，不再是当前正常发布路径：

- GitHub Release ZIP 分发。
- Extension Component Tag Trigger。

当前发布流程以 **签名 CRX + Extension Feed** 为主。

---

## 7. 总结

BrowserOS Agent Extension 是 BrowserOS 的 AI 用户交互层，其主要特点包括：

- **功能模块化**：新标签页、侧边栏、首次引导和设置页面职责清晰。
- **前后端分离**：扩展主要负责 UI，BrowserOS Server 负责 Agent Loop、MCP 和 CDP。
- **多模型支持**：通过统一配置管理不同的 LLM Provider。
- **浏览器上下文集成**：支持将标签页信息提供给 AI Agent。
- **可视化执行反馈**：展示工具调用过程和 Agent 页面操作状态。
- **统一开发工具链**：基于 WXT、React、Bun 和 Biome。
- **自动化发布**：通过 GitHub Actions 管理 CRX 构建及更新 Feed 发布。

整体上，该扩展为 BrowserOS 提供 AI 交互界面，并通过本地 Server 连接模型推理、浏览器控制和外部工具能力。
