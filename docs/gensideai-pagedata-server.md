# 浏览器网页数据通信与组件联动：现状分析与任务规划

> **第一阶段：静态代码分析已完成。** 基线为当前仓库 `2a926c8bf`。原方案中的实时更新、长连接、财务取数和网页交互均为后续目标，并非现有功能，也不在本阶段实现。本阶段仅更新本文件，未改动功能代码、扩展清单或 Chromium 补丁；未连接真实业务页面验证。

## 1. 范围与结论

目标是在 BrowserOS **右侧扩展 Side Panel** 中建立网页数据服务（Page Data Service），按组件声明从授权网页提取结构化数据。AI 问答使用页面标题、URL、正文及选区；财务审核只从业务允许名单中的页面读取已确认的字段。服务首期运行在扩展内，不新增后端或 WebSocket，不修改 Chromium，也不依赖截图或大模型识别。

- **已有**：按标签页绑定的扩展侧栏、WXT Content Script 入口、有类型的短消息、录制器导航监听、选中文本采集、React 会话状态。
- **可复用**：侧栏归属解析、WXT 脚本入口和清理模式、导航事件选型、React Context 与订阅 Hook 模式。录制器、聊天会话流和 MCP 工具本身不作为网页数据传输层。
- **缺口**：当前没有通用组件注册与 URL 匹配、按文档隔离的实时数据订阅、正文和财务字段提供者、用于该服务的 Port 连接与恢复机制。目标财务审核 UI 和 DOM 数据接入均待做，不能把现有财务品牌欢迎页、凭据处理或证据浮层当成已实现的 DOM 审核。

## 2. 现有代码与复用方案

| 能力 | 实际路径与职责 | 复用方案与限制 |
|---|---|---|
| 左侧原生导航（不在本项目范围） | [`.features.yaml`](../packages/browseros/chromium_patches/.features.yaml) 的 `gensideai-left-sidebar` 特性及 [`left_sidebar_view.cc`](../packages/browseros/chromium_patches/chrome/browser/ui/views/frame/left_sidebar_view.cc) 管理导航入口、打开或复用网页、按标签和主框架提交导航刷新高亮。 | 与右侧扩展 Side Panel 是两套 UI。左侧入口配置不是组件注册表，原生导航观察器不接到网页数据链路。 |
| 右侧 Side Panel 宿主 | Chromium [`side_panel_service.cc`](../packages/browseros/chromium_patches/chrome/browser/extensions/api/side_panel/side_panel_service.cc) 提供按标签页切换；扩展 [`background/index.ts`](../packages/browseros-agent/apps/app/entrypoints/background/index.ts) 为已有及新建标签准备选项，[`toggleSidePanel.ts`](../packages/browseros-agent/apps/app/lib/browseros/toggleSidePanel.ts) 禁用全局入口并注册 `sidepanel.html?tabId=…`。 | 保留已有打开/关闭及按标签注册流程；后台不持有 Page Data Service，也不新增浏览器原生接口。 |
| 入口与组件管理 | [`sidepanel/main.tsx`](../packages/browseros-agent/apps/app/entrypoints/sidepanel/main.tsx) 根据标签页是否有录制器上下文选择 `BrowserRecorderPanel` 或普通 `App`；[`sidepanel/App.tsx`](../packages/browseros-agent/apps/app/entrypoints/sidepanel/App.tsx) 使用静态 `HashRouter`，通过 [`ChatLayout.tsx`](../packages/browseros-agent/apps/app/components/layout/ChatLayout.tsx) 渲染 [`Chat.tsx`](../packages/browseros-agent/apps/app/screens/sidepanel/index/Chat.tsx)。 | 在普通 `App` 分支挂载服务，不接入录制器分支。组件注册表只声明网页数据需求，不替代路由、聊天目标选择或布局。 |
| 面板归属与标签切换 | [`panelTab.ts`](../packages/browseros-agent/apps/app/lib/browseros/panelTab.ts) 优先从 URL 解析归属，旧面板无参数时回退查询一次；[`chat-session.hooks.ts`](../packages/browseros-agent/apps/app/modules/chat/chat-session.hooks.ts) 缓存归属，发送时按归属查标签。相比之下，[`ChatFooter.tsx`](../packages/browseros-agent/apps/app/screens/sidepanel/index/ChatFooter.tsx) 用活动标签查询和 `onActivated` 显示选区，监听器未按 `windowId` 过滤；`Chat.tsx` 的初始附加标签也来自一次活动标签查询。 | 以面板归属为单一数据来源。后续统一页脚显示和发送取数；手动附加其他标签仍是独立操作。不能照搬页脚监听来重绑定当前面板。 |
| 导航事件 | [`modules/skill-recorder/browser-events.ts`](../packages/browseros-agent/apps/app/modules/skill-recorder/browser-events.ts) 已监听 `onCommitted`、`onHistoryStateUpdated`、`onReferenceFragmentUpdated` 及标签激活，导航仅处理活动 HTTP(S) 主框架并转成录制操作。 | 复用事件选型及主框架过滤思路，不复用录制回调。新 Monitor 按面板归属过滤和清理监听；非 HTTP(S) 导航也必须导致旧快照失效。 |
| 现有 Content Scripts | [`selection.content.ts`](../packages/browseros-agent/apps/app/entrypoints/selection.content.ts) 在 `document_idle` 注入，通过 `mouseup` 读取选区并截断到 5000 字符；[`content.ts`](../packages/browseros-agent/apps/app/entrypoints/content.ts) 管理专家证据浮层及清理；[`glow.content/index.ts`](../packages/browseros-agent/apps/app/entrypoints/glow.content/index.ts) 通过运行时短消息控制提示浮层；[`skill-replay.content.ts`](../packages/browseros-agent/apps/app/entrypoints/skill-replay.content.ts) 在 HTTP(S) 匹配框架的 `document_start` 安装用户操作录制。 | 复用注入配置、`ctx.onInvalidated` 等生命周期做法及 `getSelection()` 逻辑。新脚本单独接收网页数据订阅，不复用浮层或全框架录制器作为数据通道。 |
| 通信 | [`runtimeMessages.ts`](../packages/browseros-agent/apps/app/lib/messaging/runtime/runtimeMessages.ts) 和 [`serverMessages.ts`](../packages/browseros-agent/apps/app/lib/messaging/server/serverMessages.ts) 使用 `@webext-core/messaging` 定义短消息；后台 `runtime.getTabId` 从 `sender.tab` 取 ID；[`conversationPanelBroker.browser.ts`](../packages/browseros-agent/apps/app/lib/browseros/conversationPanelBroker.browser.ts) 通过 `tabs.sendMessage` 发 Glow。 | 保留现有短消息及聊天/服务器通信。网页数据需要独立命名的 Port、握手、消息校验和生命周期管理；现有 `getTabId` 不能代替文档身份。 |
| DOM 提取与失效 | [`selectedTextStorage.ts`](../packages/browseros-agent/apps/app/lib/selected-text/selectedTextStorage.ts) 用 WXT 本地存储按 `tabId` 保存选区、URL、标题和时间，页脚与会话分别监听；后台关标签时删除选区。录制器的 [`page-operations.ts`](../packages/browseros-agent/apps/app/modules/skill-recorder/page-operations.ts) 有 DOM 事件和 `selectionchange` 示例；[`browser-mcp/src/tools/read.ts`](../packages/browseros-agent/packages/browser-mcp/src/tools/read.ts) 可经 CDP 按需读取页面文本等。 | 现有选区缓存没有文档身份，不能保证同一标签导航后不读到旧选区；鼠标事件也不覆盖键盘选区。计划用订阅时的 `selectionchange` 与初始读取替代侧栏消费链路；保留新标签页等旧消费者，待另行迁移。MCP 读取是按需工具，不接入持续订阅，也不用于绕过站点权限。 |
| React 状态 | [`chat-session-context.tsx`](../packages/browseros-agent/apps/app/modules/chat/chat-session-context.tsx) 用 Context 暴露 `useChatSession`，会话 Hook 使用 `@ai-sdk/react` 的 `useChat`；[`automation-tasks.ts`](../packages/browseros-agent/apps/app/screens/skill-recorder/automation-tasks.ts) 已使用 `useSyncExternalStore`。入口的 `QueryProvider` 与这些机制分开。 | 沿用 Context 注入和 `useSyncExternalStore` 订阅模式，不将网页快照放进聊天消息、WXT 本地存储或服务端 Query 缓存；不引入额外状态库。 |

## 3. 扩展权限与注入

- 源配置 [`wxt.config.ts`](../packages/browseros-agent/apps/app/wxt.config.ts) 已声明 `sidePanel`、`tabs`、`webNavigation`、`scripting`、`storage` 与 `browserOS` 等权限；显式 `host_permissions` 只有 `http://127.0.0.1/*`，未声明 `activeTab` 或 `optional_host_permissions`。`tabs` 可提供标签元数据，不等同于读取网页 DOM 的权限。
- 本地已有生产产物 `packages/browseros-agent/apps/app/dist/chrome-mv3/manifest.json` 为 MV3，包含 `side_panel.default_path`、`background.service_worker`，并声明匹配普通网页的 `content_scripts`；同目录的 `chrome-mv3-dev/manifest.json` 在本次检查的产物中没有静态 `content_scripts`，而 `background.js` 包含动态注册。两者是未重新构建的本地快照。后续以源码及新生成的发布包为验收依据，不把开发包额外的 host 匹配项当成生产权限。
- 首选 WXT 声明式、隔离世界、仅主框架的轻量入口：遵守站点访问控制，仅在通过校验的订阅到达时采集，不为首期自动扩大权限。`content_scripts.matches` 决定静态脚本的注入范围；若另需以 `chrome.scripting` 编程式注入，必须独立评估目标 host 授权，不因为已有 `scripting` 就视为可注入。
- URL 匹配规则不授予权限。浏览器内部页、扩展页以及浏览器或用户不允许注入的页面，不读取 DOM；首期排除非 HTTP(S) 和子框架。对无脚本、无访问权或脚本尚未就绪的情况提供可解释状态，不能用无限重试或 `browserOS` 特权兜底。财务业务 host 与路径由业务配置明确列出，不硬编码进 Chromium。

## 4. 拟新增模块与落点

下列路径相对于 `packages/browseros-agent/apps/app/`，是计划落点，不代表文件已存在。

| 模块 | 建议路径 | 职责 |
|---|---|---|
| URL Monitor | `modules/page-data/url-monitor.ts` | 用现有 `resolvePanelTabId` 初始化归属，获取窗口、标签及当前主文档；归一化主框架提交、SPA History/Hash 变化、标签生命周期。不依赖 `ChatFooter`。 |
| Component Registry + URL Matcher | `modules/page-data/registry.ts`、`modules/page-data/url-matcher.ts` | 组件声明 ID、适用 URL 与需要的数据 key。`ai-chat` 使用 `page.context` 和 `page.selection`；拟新增 `finance-review` 仅在允许名单内订阅 `finance.document`。规则先判断协议、来源、路径边界，再按需看 query/Hash；不使用字符串包含判断 host。 |
| Protocol + Connection Manager | `modules/page-data/protocol.ts`、`modules/page-data/connection.ts` | 定义版本化消息及运行时 schema；连接当前归属文档，处理握手、重订阅、超时、断开恢复和迟到消息。 |
| Content Script + Data Providers | `entrypoints/page-data.content.ts`、`modules/page-data/providers/` | 接收命名 Port；在脚本端再次检查实际 URL、provider 白名单及订阅身份。通用 provider 读取标题、URL、限量可见正文和选区；财务 provider 只读取约定字段。按需安装 `MutationObserver` 或 `selectionchange`，对变化合并、去重并清理资源。 |
| Page Data Store + React 接入 | `modules/page-data/store.ts`、`modules/page-data/page-data-context.tsx` | 面板内存保存当前上下文的快照与状态，按 key 提供 `usePageData(key)`；无订阅、离页、断连或不可访问时失效。普通侧栏负责挂载，业务组件只消费数据。 |
| 财务审核组件 | `screens/sidepanel/finance-review/` | 只渲染已校验的 `finance.document`，区分加载、未匹配、缺字段和不可访问。真实业务规则确认前，用脱敏样例或本地 fixture。 |
| Page Actions（后续） | 待独立设计 | 首期只读，不开放填写或提交。后续若需要高亮、滚动等能力，单独定义动作白名单、参数和结果、文档校验及敏感操作确认；不允许通过消息传任意脚本。 |

### 生命周期与数据隔离

1. **归属优先**：逻辑面板始终绑定自身 `tabId`，以 `tabs.get` 得到 `windowId`。同窗口切到另一标签只暂停旧面板采集，不把旧面板改绑新标签；原标签重新激活时核对实际主文档并同步。其他窗口的激活事件不得改变归属。面板卸载、标签关闭或替换时释放连接与监听；不从已消失的归属回退到任意活动标签。
2. **新文档与同文档路由分开处理**：初始挂载及重开时查询已提交的主框架身份；主框架 `onCommitted` 清空旧快照并按新文档连接，刷新或回退到相同 URL 也不能沿用旧快照。History/Hash 改变时，即使 `documentId` 不变，也应重新匹配并换订阅世代。正文或选区变化不重跑导航。明确处理页面恢复和脚本晚于导航提交就绪的情况。
3. **连接与版本**：优先用 `chrome.tabs.connect(tabId, { name, documentId })` 定向连接，Content Script 用 `runtime.onConnect` 接收。首期只接受主框架；若目标版本需要 `frameId: 0` 回退，须以可信导航上下文和握手校验文档身份，无法确认时不采集。`SUBSCRIBE`、`UNSUBSCRIBE` 管理订阅；`DATA_SNAPSHOT` 初始化，`DATA_UPDATE` 发送变更后的完整结构化快照，`DATA_INVALIDATED`/`ERROR` 反映失效或错误。Store 仅接收当前连接、当前文档、当前订阅世代内版本递增的数据。
4. **清理与恢复**：以面板归属、主文档、订阅世代及 `dataKey` 区分快照；导航、权限失效、最后一个消费者退订或断连后不继续展示旧值。有效归属仍活跃时才有限次数退避重连，重连必须重新校验并取完整快照。切换或卸载取消待执行重试、DOM 观察器和事件监听；React Strict Mode 重挂载不能留下重复采集。
5. **最小取数**：正文与选区设大小上限，避免表单控件值、隐藏节点及敏感字段；财务仅对匹配页面的目标容器采集明确列出的字段，未挂载时有限等待，缺字段不跨页面猜测。原始 DOM 和业务快照不写日志、不持久化、不随实时更新发给 AI；用户明确发送聊天时，沿现有请求路径附带允许使用的选区。正文是否随聊天发送需另行确认。

## 5. 实施顺序与依赖

| 任务 | 状态 | 前置依赖 | 交付与验收 |
|---|---|---|---|
| P0：现状核对与项目文档 | 已完成（静态分析） | 无 | 本文记录代码证据、路径、可复用边界与阶段计划。 |
| P1：公共数据链路 | 待实施 | P0 | 先定面板归属、URL 规则、协议与权限策略；再实现 Monitor、连接、Content Script、Store 及只读 fixture provider。用 fixture 验证初始快照、更新、失效与重连，不依赖实际财务站点。 |
| P2：AI 问答接入 | 待实施 | P1 | 接入 `page.context` / `page.selection`，校验显示和发送使用同一文档；覆盖鼠标与键盘选区及清空语义。保留附加标签及其他旧消费者行为，不因 DOM 更新发起聊天请求。 |
| P3a：财务数据契约 | 待业务确认，可与 P1/P2 并行 | P0、业务方授权与脱敏样本 | 确认生产/测试来源、路径规则、字段字典（如单据编号、金额、明细）、空值和金额格式、SPA 就绪条件及权限。确认字段在主文档、iframe 或 Shadow DOM。若不在可访问的主文档，另评估权限和范围，不把 `all_frames` 当成解决方案。 |
| P3b：财务审核接入 | 待实施 | P1、P3a | 实现 provider、业务匹配和只读组件。匹配页动态更新；非匹配页不启动财务 provider；离页立即销毁订阅和旧数据。 |
| P4：集成与稳定性验收 | 待实施 | P2、P3b | 使用新构建的生产形态 MV3 清单和 BrowserOS 验证下列矩阵。P1 起就补相应单元测试及 fixture，不等 P4 才验证生命周期。 |
| P5：网页交互 | 非首期 | P4、独立权限及产品评审 | 先审核动作范围、确认方式与失败语义，再决定是否实施。 |

### P4 验证矩阵

| 场景 | 预期结果 |
|---|---|
| 普通授权网页、浏览器限制页、用户撤销站点访问 | 授权网页有内容；受限或撤权时无 DOM 数据并清除旧快照；开发包与发布包的差异不掩盖权限问题。 |
| 选中、改选与清空文本 | 鼠标和键盘触发更新；页脚及发送取数与面板归属一致；从旧标签或旧文档收到消息不影响当前状态。 |
| 刷新、跨文档跳转、后退/前进、SPA History/Hash 路由 | 重建或重订阅正确目标；同 URL 新文档、同文档不同路由都不会显示前一页业务数据。 |
| 多标签、多窗口、面板关闭再打开、服务工作线程重启 | 不跨标签或窗口串用；停用面板不保留监听或重试；重新打开取当前快照。 |
| 延迟注入、断线、突发 DOM 更新、长时间运行 | 重试有上限，恢复后获取新快照；去重与节流有效；没有泄漏的观察器、Port 或重复订阅。 |
| 财务路由正例及近似错配、延迟渲染、字段缺失、离页 | 只在符合规则的页面取数；数据值变化正确渲染；非匹配页不采集；字段缺失可诊断，离页不留旧值。 |

用例优先沿用扩展已有 Bun 测试结构（如 [`panelTab.test.ts`](../packages/browseros-agent/apps/app/lib/browseros/panelTab.test.ts) 和 [`runtimeMessages.test.ts`](../packages/browseros-agent/apps/app/lib/messaging/runtime/runtimeMessages.test.ts)），用假的导航/Port/时钟做竞态测试，再用 BrowserOS 与受控 HTML fixture 验证实际注入和生命周期。P3 真实站点验证只使用获授权环境及脱敏样例。

## 6. API 参考

- Chrome for Developers：[Content Scripts](https://developer.chrome.com/docs/extensions/develop/concepts/content-scripts)、[声明权限](https://developer.chrome.com/docs/extensions/develop/concepts/declare-permissions)。
- Chrome for Developers：[Web Navigation API](https://developer.chrome.com/docs/extensions/reference/api/webNavigation)、[Tabs API](https://developer.chrome.com/docs/extensions/reference/api/tabs)、[扩展消息通信](https://developer.chrome.com/docs/extensions/develop/concepts/messaging)。
