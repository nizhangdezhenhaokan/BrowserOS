# BrowserOS Agent Extension

BrowserOS Agent Extension 是 BrowserOS 内置的浏览器扩展，负责提供 AI 交互界面，包括新标签页、侧边栏聊天、首次使用引导和设置管理等功能。

项目基于 [WXT](https://wxt.dev) 和 React 构建，通过与本地 BrowserOS Server 通信，实现 AI 对话、浏览器自动化、MCP 工具调用及多模型提供商管理。

用户文档：[BrowserOS Documentation](https://docs.browseros.com)

---

## 1. 系统架构

### 1.1 架构定位

BrowserOS Agent Extension 主要负责用户交互与界面展示，AI Agent 的实际执行逻辑由本地 [BrowserOS Server](../../apps/server/) 提供。

| 组件 | 主要职责 |
|---|---|
| BrowserOS Agent Extension | 新标签页、侧边栏聊天、设置管理、用户交互 |
| BrowserOS Server | Agent Loop、MCP 工具、CDP 浏览器控制 |
| LLM Provider | 提供大模型推理能力 |
| MCP Server | 提供外部工具与服务能力 |

### 1.2 交互流程

支持原生 Harness 工作区 API 的 Chromium 中，「设置 → 工具与技能」提供「工作区只读任务」。在系统选择器里授权目录后输入文件相对路径，提交一次读取，查看该 Turn 的状态或取消。接纳回执丢失时，可在当前页点击「核对原回执」查询原接纳。查到后继续查看原 Turn，查不到时保留原请求供再次核对。原授予仍有效时也可以显式点击「重试原请求」。 [扩展调用](lib/browseros/harness-workspace-task.ts) · [设置入口](screens/mcp-settings/HarnessWorkspaceReadCard.tsx)

支持原生 Browser Gateway 的 Windows 构建提供 `chrome.browserOS.grantHarnessBrowserSnapshot(tabId, callback)`。内置签名扩展凭用户手势可为同一普通 Profile 中选定 Tab 的当前主文档申请只读授权，等 Host 确认后取得 `grantId` 和 `expiresAt`。 [扩展 API 声明](lib/browseros/chrome-browser-os.d.ts)

2026-12-07 签名 Harness 客户端可用原 `grantId` 提交固定 Browser Turn，取得 `created` 回执。调用方在发送前保留冻结的原请求。断线或超时只结束该次等待，已经接纳的 Turn 由 Host 处理。 [Browser Turn 客户端](lib/browseros/harness-browser-turn.ts)

2026-12-07 「设置 → 工具与技能」中的「网页摘要」列出可选的普通窗口网页标签页。用户明确选中一页并点击「授权并提交网页摘要」时，Chromium 用该点击为原 Tab 主文档签发授予。卡片收到原回执后显示「已接纳」和 Turn ID。回执丢失时，本页保留原请求并显示「接纳未确认」。 [设置卡片](screens/mcp-settings/HarnessBrowserTurnCard.tsx)

2026-12-08 收到原回执后，可在本页点击「查看任务状态」。卡片取得新签名票，以原回执读取已提交的根 Turn 状态和可交付的待决项。待决项显示审批原因、操作摘要、资源范围和有效期。原 Tab 导航或授予撤回后，同一 Host 代仍可读取原任务状态。 [任务状态](screens/mcp-settings/HarnessBrowserTurnCard.tsx)

2026-12-08 对本页显示的原 Browser 委派可点击「批准一次」或「拒绝」。卡片通过新签名票发送冻结的决定与原审批身份，收到匹配的持久回执后显示决定和审批记录序号。答复结果未知时，本页保留原目标和所选决定。 [审批答复](screens/mcp-settings/HarnessBrowserTurnCard.tsx)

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

待核对列表的「移除待核对记录」只更新选中项的扩展会话存储。其他设置页通过原监听更新入口，已接纳的原 Turn 继续由 Host 管理。清空后会话键仍保留最大登记序号，避免旧按钮或迟到回执命中重新登记的同键请求。 [登记与移除](lib/browseros/harness-workspace-pending-admission.ts) · [设置入口](screens/mcp-settings/HarnessWorkspaceReadCard.tsx)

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

```text
用户
 │
 ▼
BrowserOS Agent Extension
 │
 ├── New Tab（新标签页）
 ├── Side Panel（聊天界面）
 ├── Onboarding（首次使用引导）
 └── Options（设置页面）
 │
 ▼
BrowserOS Server
 │
 ├── Agent Loop
 ├── MCP Tools
 └── CDP Connections
 │
 ▼
LLM / Browser / External Tools
```

扩展负责接收用户请求、展示 AI 响应及执行状态；Server 负责模型调用、工具执行和浏览器操作。

---

## 2. 核心功能模块

### 2.1 功能总览

| 模块 | 入口目录 | 主要功能 |
|---|---|---|
| Background | `entrypoints/background.ts` | 扩展后台事件与服务管理 |
| New Tab | `entrypoints/newtab/` | 统一搜索、AI 提问、标签页上下文 |
| Side Panel | `entrypoints/sidepanel/` | AI 聊天、Agent 任务、工具调用展示 |
| Onboarding | `entrypoints/onboarding/` | 首次使用引导、模型配置 |
| Options | `entrypoints/options/` | LLM Provider、MCP、应用设置 |
| Glow Content | `entrypoints/glow.content/` | AI 操作网页时的可视化反馈 |

### 2.2 Background：扩展后台服务

`background.ts` 是浏览器扩展的 Service Worker，负责处理扩展级后台事件与服务通信。

主要职责：

- 控制 Side Panel 的打开与关闭。
- 检查 BrowserOS Core 健康状态。
- 获取 MCP Tools。
- 备份 LLM Provider 配置。
- 处理扩展首次安装事件，自动打开 Onboarding 页面。

### 2.3 New Tab：AI 新标签页

替换浏览器默认的新标签页，提供统一搜索入口和快捷操作能力。

| 功能 | 说明 |
|---|---|
| Unified Search | 支持 Google 搜索或直接向 AI 提问 |
| Tab Context | 将已打开的标签页作为 AI 上下文 |
| Search Suggestions | 实时获取 Google 搜索建议 |
| AI Suggestions | 根据上下文推荐可执行的 AI 操作 |
| Top Sites | 快速访问常用网站 |
| Theme Toggle | 支持 Light / Dark Mode |

标签页上下文处理流程：

```text
当前打开的标签页
       ↓
提取标签页内容
       ↓
构建 AI Context
       ↓
发送给 AI
```

### 2.4 Side Panel：AI 聊天与 Agent 交互

Side Panel 是 BrowserOS 的主要 AI 交互界面。

**对话模式**

- Chat Mode：普通 AI 对话。
- Agent Mode：执行浏览器自动化任务。

**主要功能**

| 功能 | 说明 |
|---|---|
| Provider Selector | 选择已配置的 LLM Provider |
| Tab Attachment | 添加浏览器标签页作为上下文 |
| Tool Calls | 可视化展示 MCP Tool 调用过程 |
| Message Actions | Like、Dislike、Copy |
| Conversation Management | 创建对话、查看历史会话 |

MCP 工具调用示例：

```text
用户输入任务
    ↓
AI Agent
    ↓
调用 MCP Tool
    ├── read_page
    ├── click
    └── navigate
    ↓
返回执行结果
    ↓
Side Panel 展示
```

### 2.5 Onboarding：首次使用引导

为首次使用 BrowserOS 的用户提供多步骤配置流程，包括：

- 欢迎页面与产品功能介绍。
- 动画功能展示卡片。
- 分步骤 Setup Wizard。
- LLM Provider 配置指南。

### 2.6 Options：应用设置

负责管理扩展配置及外部服务连接。

| 设置模块 | 功能 |
|---|---|
| AI Settings | 配置 API Key、Model、Base URL |
| LLM Hub | 管理 Chat 场景使用的模型提供商 |
| MCP Settings | 查看、管理已连接的 MCP Server |
| Connect MCP | 添加 Managed MCP Server 或 Custom MCP Server |

支持的模型提供商包括 OpenAI、Anthropic、Azure、Bedrock 等。

### 2.7 Glow Content：Agent 操作反馈

`glow.content/` 是一个 Content Script。

当 AI Agent 正在操作某个浏览器标签页时，页面视口周围会显示橙色脉冲发光效果，用于提示用户当前页面正在被 AI Agent 操作。

---

## 3. 项目目录结构

项目路径：`apps/app/`

| 目录或文件 | 作用 |
|---|---|
| `entrypoints/` | 浏览器扩展各运行入口 |
| `entrypoints/app/` | 完整应用页面入口，对应 `app.html` |
| `entrypoints/sidepanel/` | 侧边栏入口与专用样式；之前修复偏移的 `sidepanel.css` 在这里 |
| `entrypoints/background/` | 扩展后台逻辑，负责事件监听、消息通信、侧边栏操作等 |
| `entrypoints/content.ts` | 注入网页的内容脚本 |
| `entrypoints/selection.content.ts` | 网页选中文本相关功能 |
| `screens/` | 按页面组织的界面，例如侧边栏、设置、新标签页、定时任务 |
| `screens/mcp-settings/` | MCP、技能、专业智能体管理界面 |
| `screens/sidepanel/` | 侧边栏聊天界面及组件 |
| `modules/` | 按业务领域组织的数据请求、状态和 Hooks，例如聊天、模型、会话、工作区 |
| `components/` | 可复用组件，包括布局、基础 UI、聊天组件 |
| `lib/` | 浏览器接口、消息通信、存储及辅助函数 |
| `hooks/` | 通用 React Hooks |
| `assets/` | 参与构建的图片、字体等资源 |
| `public/` | 构建时直接复制的静态资源 |
| `styles/` | 全局样式和主题 |
| `schema/` | GraphQL Schema 等声明 |
| `generated/` | 自动生成的代码 |
| `wxt.config.ts` | 扩展构建配置、Manifest、Vite 配置等 |
| `web-ext.config.ts` | 开发时浏览器启动配置 |
| `codegen.ts` | GraphQL 代码生成配置 |
| `components.json` | UI 组件生成工具配置 |
| `.wxt/`、`dist/` | WXT 生成内容和扩展构建产物 |

各目录职责：

- `entrypoints/`：定义浏览器扩展的运行入口。
- `screens/`：组织完整的页面。
- `modules/`：封装业务功能与状态逻辑。
- `components/`：提供通用 UI 组件。
- `hooks/`：封装可复用 React Hooks。
- `lib/`：存放公共工具和基础逻辑。
- `schema/`、`generated/`：管理 GraphQL Schema 及生成代码。

---

## 4. 本地开发

### 4.1 环境要求

- [Bun](https://bun.sh)：JavaScript Runtime 与 Package Manager。
- Chrome 或 Chromium 系浏览器。
- 本地 BrowserOS Server：完整 Agent 功能所需。

### 4.2 初始化与启动

在 `apps/app/` 目录下执行：

```bash
# 创建 Monorepo 共享开发环境变量文件
(cd ../.. && cp .env.development.example .env.development)

# 安装依赖
bun install

# 启动开发环境
bun run dev

# 生产构建
bun run build

# 创建可分发 ZIP
bun run zip
```

### 4.3 加载浏览器扩展

**第一步：启动开发环境**

```bash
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
| `bun run codegen` | 生成 GraphQL 类型代码 |
| `bun run clean:cache` | 清理构建缓存 |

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
