# PR-16 第四十二片 · 阶段 B 普通原生文本对话

2026-12-21，Windows x64，Bun 1.4.2。本文只覆盖 Shell 显式提交、独立执行许可、原请求接纳和未确认回执核对。[实施记录](GensideAI_Native_Harness_Implementation_V1.md#pr-16-chat-submit) · [阶段 A](GensideAI_Native_Harness_PR16_Stage_A_Acceptance.md)

## 使用入口

1. 由可信启动进程按[服务端配置](apps/server/README.md#普通原生文本对话的独立授权)为指定 Profile 和主体启用 `HARNESS_NATIVE_CHAT_PRESET`。普通对话默认关闭。Browser、专家、旧版聊天和目录读取授权都不能代替它。
2. 在普通窗口的侧栏点「原生对话」。点「新建原生对话」只建立空根会话。续写时从原生目录选中已有的普通对话，点「打开普通对话」。创建结果未知时先刷新目录核实。
3. 在最新一页输入原文，按 Enter 或点「发送」。Shift + Enter 换行。首尾空白、换行、@、斜杠、感叹号和路径均按文字处理。未加载至最新、活动执行未结束、正在重连或等待本地登记时禁止发送。
4. 未收到接纳回执时点「核对原请求」。同一扩展会话、原 Profile、主体、Host 代和 Thread 内可在另一页或重挂后核对。查无记录只代表本次查询未找到。结果只对本连接的原请求有效，重新连接或挂载后需再核对。可以稍后再核对，或点「移除登记」、勾选风险提示后确认。移除操作不会取消或重发，重新发送可能造成重复执行。
5. 回执确认后从原生历史读取公开回复和实际状态。切到旧版仍保留原旧版草稿，不交接消息、Tab、附件、模型设置或会话 ID。原生草稿只在当前视图内保存。

## 权限和持久化

| 操作 | 已认证连接上的请求 | Host 约束 |
| --- | --- | --- |
| 新建 | `chat/turn/thread/create` | 必须为空参数对象。返回未归档 `native-chat` 根会话，初始水位 1、无活动 Turn，不调模型。 |
| 发送 | `chat/turn/start` | `threadId`、`expectedThroughSeq`、UUID v4 `clientRequestId` 和单项 `text`。只接受有效非空文本。UTF-8 原文最多 4096 字节，JSON 字符串最多 6144 字节。 |
| 核对 | `chat/turn/admission` | 同一定位，正文换为原文 UTF-8 的 SHA-256。核权前后均须满足读取条件。返回原接纳回执或 `null`，不派发。 |
| 读回复 | `history/read`、`history/watch`、`thread/turn/read` | 继续独立核权。已接纳不等于执行完成，固定历史窗口只安装同一水位的完整分页。 |

- 原接纳唯一键沿用 SQLite 的 Profile、Thread 与请求 ID。核对原主体、Host 代、原文和提交前水位，接纳序号必须是该水位加一。先查同键再接纳，新键在准备前与事务内检查版本。已有历史的每个 Turn 都要有同主体、同类的根接纳证据。
- `storage.session` 按四项身份分隔。只保存定位、正文摘要和可选回执，不保存提交原文、凭据或连接票。面板间使用 Web Locks 和同键监听。锁或登记不可用时停止发送，明确重读后再核实。换 Host 代或结束浏览器会话后不复用旧登记，应先查看原历史。
- 新增 3 个请求，合计 73 个请求和 9 个通知。应用、私有 IPC、事件和投影版本均为 1，SQLite 迁移 27。保持最多 2 条连接、每条 2 个订阅、4 个待处理请求和 8192 字节消息限制。目录或正文连接承担对应操作，未新增长期连接或业务 Slot。
- 固定 DeepSeek V4.1 Flash 模板、独立凭据与 `native-chat-deepseek` 路由。每轮最多 1 次模型尝试、1024 个输出 token。保留 Native Loop 的历史、消息及输入预算，不自动压缩或承诺无限上下文。无工具、浏览器资源、工作区文件、专家委派、通用执行控制或自动重试。

<a id="stage-b-matrix"></a>
## 业务验收矩阵

| 场景 | 核对结果 | 可复核证据 |
| --- | --- | --- |
| 两个发送手势 | 新建无 Turn，IME 确认、重复按键和换行均不误发 | [UI 测试](packages/harness/client-ui/tests/chat-submit.test.tsx) |
| 权限和输入 | 写与读独立。策略只见方法、访问类别和目标，非法参数不进入授权 | [协议](packages/harness/protocol/tests/app/chat-turn.test.ts) · [调用方](packages/harness/core/tests/access/caller-access.test.ts) |
| 可信配置 | 缺省、错误配置、其他 Profile 或主体、只开 Browser 均不能发送 | [产品配置](apps/server/tests/harness/native-product-chat-config.test.ts) |
| 同键重放 | 同键原文返回原回执。改文、改水位、改指纹、换代不复用 | [SQLite](packages/harness/storage/tests/integration/native-chat-turn-sqlite.test.ts) |
| 异键竞写 | 同一水位只有 1 个接纳、1 个 Turn、1 次模型尝试。活动槽或旧水位拒绝新请求 | [静态与 Cordis](packages/harness/storage/tests/integration/native-chat-turn-sqlite.test.ts) |
| 会话归属 | 工作区或其他 Profile 的空会话不能冒用。其他主体不能续写，关闭执行后原历史仍可独立读取 | [真实 Host](packages/harness/storage/tests/integration/native-chat-turn-sqlite.test.ts) |
| 模型路线 | 续写包含本会话上轮公开消息，Browser 无请求，模型提议委派时执行失败且没有调用工具 | [受控提供方](packages/harness/storage/tests/fixtures/native-chat-provider.ts) |
| 跨页与恢复 | 锁冲突、失效响应、断开和重挂均不重发。保留另一页草稿，存储中没有正文 | [扩展适配器](apps/app/lib/browseros/harness-chat-submit.test.ts) |
| 真实签名双面板 | 两页分别维持本页连接。四次明确提交中一次请求在传输前丢失、一次回复丢失。最终 3 次接纳、3 次模型回复、0 次工具调用。核对和移除不增加执行 | [签名探针](packages/harness/storage/tests/acceptance/sidebar-chat-submit.ts) |
| 后继登记 | 存储通知先交付或合并时，旧提交回执只能清除本页已确认原文。迟到拒绝保留原草稿，两种结果都保留下一请求的核对入口 | [接纳状态测试](packages/harness/client-ui/tests/chat-submit.test.tsx) |
| 字节边界 | 连续两轮各 4096 字节，其中一轮 JSON 编码正好 6144 字节。固定窗口通过多帧读回原文，核对没有增加调用。编码超出 1 字节时拦截 | [真实 SQLite](packages/harness/storage/tests/integration/native-chat-turn-sqlite.test.ts) · [入参校验](packages/harness/protocol/tests/app/chat-turn.test.ts) |
| 风险确认 | 查无记录后才允许移除。旧响应不能解锁新登记。Esc 恢复焦点，再次打开须重新勾选。仅确认时隐藏已锁定的输入框 | [确认控件](packages/harness/client-ui/src/views/ChatSubmitPanel.tsx) |
| 原有入口 | 正常解压版、无 Host、旧版无签名 API。旧版草稿、历史来源切换、焦点和六个 Slots 保持 | [WXT 入口](apps/app/tests/acceptance/verify-harness-sidebar.ts) |
| 资源 | 签名文档关闭后 WebSocket 归零，Host EOF 退出 0、SQLite 所有权交还 | [IPC 验收](packages/harness/storage/tests/acceptance/verify-chromium-native-ipc.ts) |

## 工程复核

- [来源登记](vendor/deepseek-harness/UPSTREAM.json) 的 `client-ui-native-chat-submit` 记录 DeepSeek `47f943859bef60e4160492346772ded9b24f765a` 和 Codex `67f0994b532b8740f14b5b738af7b7b2a915b1d6`、文件 SHA-256、复用符号、落点和测试。20 份原样文件含许可，DeepSeek 原树及映射至已迁入文件的 11 个测试文件各通过同名 339 项。Codex 只做源码与测试行为对照。
- 复用已迁入的 Button、StateDot、Notifier、历史渲染、SlotCore 和配套样式。参考 InputBar 的组合输入、Session 的发送状态、SessionManager 的创建时机和 Connection 的代次隔离。保留多行输入，未引入上游队列或命令解析。
- [独立模块验证](packages/harness/storage/tests/integration/native-chat-turn-sqlite.test.ts)在两种装配各跑 6 个场景，另验收生产混合路由拒绝共享配置对象、Provider 或凭据引用。签名专项通过，采用本地受控 SSE 模型和合成凭据。已有签名扩展文档加载生产组件探针。WXT 为另行解压运行的生产构建。没有向真实外部模型发送消息，未重签 CRX 或重建 Chromium。
- 布局夹具使用 WXT 产物样式和真实输入组件，在 280×440、336×600、400×740 核对目录、输入和确认三个状态的布局与焦点。窄屏未出现横向溢出。WXT 的 Chrome MV3 产物共 10.18 MB，仍有 PURE 注释处理、字体留待运行时解析、混合导入和大分块提示。四份 Geist 字体与源文件逐字节相同。产物核对了六个 Slots、三个新方法和三类历史结果入口，未包含验收探针、测试凭据或本机上游路径。
- 9 个受影响的包和应用单独类型检查通过。定向 4 文件 32 项通过，覆盖协议、扩展、Client UI 和两种装配的 SQLite 流程。服务端 Harness 7 文件 48 项通过。扩展全量 123 文件 1,231 项通过，按用例名核对阶段 A 全部保留并新增 6 项。各集存在交叉，未累加。
- 真实 Chromium 解压 WXT 入口验证通过，覆盖正常环境、Host 不可用和旧版无签名 API 三种路径。签名扩展专项另验收两个窗口、接纳前丢帧、接纳后丢回执和原键核对。旧提交回执晚到时保留下一次待核对登记，已补原通知先送达和通知合并的回归用例。
- Windows 产品 Native Host 编译通过，448 个模块。Windows 双装配验收通过 51 项。静态 C6 的依赖图为 526 个模块，其中 Cordis 0 个，Cordis C6 为 550 个模块，其中 Cordis 8 个。两种 exe 的审批、派发、持久事实、投影和观察回执一致。正常退出和输出阻塞关闭均交还 SQLite 写入权，退出后端口可再次绑定。
- 用独立临时夹具补验编译 Host 的 9 次启动，复用[产品验收](packages/harness/storage/tests/acceptance/verify-native-host-product.ts)的私有握手与取票流程。首轮在启用配置下只新建空会话。后续沿用同一临时 SQLite 库，分别测试未配置、显式关闭、配置指向其他 Profile、配置指向其他主体、仅启用 Browser、开关非法、模板版本非法、缺失密钥。8 次均能读取原会话元数据，三项普通对话方法均返回 `CAPABILITY_UNSUPPORTED`。累计 1 个 Thread、0 个 Turn、0 次模型调用，逐次核实端口释放与 SQLite 交还。该补验独立于 Chromium 场景统计。
- Harness 全量 29 个包类型检查通过，220 文件 5,090 项通过。与阶段 A 的 217 文件 5,048 项逐项比对，没有缺项，新增 42 项。Biome 按项目配置检查本片 60 份源码、测试、样式和协议包清单，共 61 个文件。vendor 目录按仓库约定单独核对新增登记、来源摘要与原有 174 条记录。
- Chromium 签名验收在默认 41 场中保留阶段 A 的 40 场，新增普通文本对话。另跑工作区历史 6 场、专家历史 1 场、工作区进度 3 场、工作区取消 5 场，共 56 个场景。固定历史与普通对话各独立复跑一次。58 个不同 Host 代中，正式产品 43 次、工作区夹具 14 次、授权竞争夹具 1 次。每次均读完错误流，标准输出仅含 IPC，管道 EOF 后退出码为 0，SQLite 写入权已交还。
- 本片保留工作树原有修改，未修改 Chromium 源码。检查新增文件与修改前副本，未出现意外行尾转换、空白错误或合并标记。

## 复现入口

在 BrowserOS Agent 目录执行。签名场景使用独立临时 Profile。测试提供方由验收脚本启动，不需要真实模型密钥。

```powershell
bun run ./scripts/run-bun-test.ts apps/app/lib/browseros/harness-chat-submit.test.ts packages/harness/client-ui/tests/chat-submit.test.tsx packages/harness/protocol/tests/app/chat-turn.test.ts packages/harness/storage/tests/integration/native-chat-turn-sqlite.test.ts
bun run test:harness
bun run test:harness:composition:windows
bun run --cwd apps/app typecheck
bun run --cwd apps/server typecheck
bun run ./scripts/run-bun-test.ts apps/server/tests/harness
bun run --cwd apps/app test
bun run --cwd apps/app build
bun run build:harness:native:windows
$browser = "D:\codehub\gensideai\chromium\src\out\Default_browseros_x64\pr16-03-browser\chrome.exe"
$extensionId = "bflpfmnmnokmjhmgnolecpppdbdophmk"
bun run verify:harness:native:windows "$browser" "$extensionId"
bun run verify:harness:native:windows "$browser" "$extensionId" --thread-history
bun run verify:harness:native:windows "$browser" "$extensionId" --thread-workspace
bun run verify:harness:native:windows "$browser" "$extensionId" --thread-expert
bun run verify:harness:native:windows "$browser" "$extensionId" --workspace-sidebar-progress
bun run verify:harness:native:windows "$browser" "$extensionId" --workspace-sidebar-cancel
bun run verify:harness:native:windows "$browser" "$extensionId" --thread-chat
bun apps/app/tests/acceptance/verify-harness-sidebar.ts "$browser"
bun apps/app/tests/acceptance/verify-harness-sidebar.ts "$browser" --native-unavailable
bun apps/app/tests/acceptance/verify-harness-sidebar.ts "D:\codehub\gensideai\chromium\src\out\Default_browseros_x64\chrome.exe"
git diff --check
```

## 本轮文件清单

按本轮开始时的工作树区分新增和修改，含本文与实施记录。此前未提交的文件在本轮继续修改时列入“修改”。

| 位置 | 新增 | 修改 |
| --- | --- | --- |
| `项目根目录` | [GensideAI_Native_Harness_PR16_Stage_B_Acceptance.md](GensideAI_Native_Harness_PR16_Stage_B_Acceptance.md) | [GensideAI_Native_Harness_Implementation_V1.md](GensideAI_Native_Harness_Implementation_V1.md) |
| `apps/app` | [lib/browseros/harness-chat-submit.test.ts](apps/app/lib/browseros/harness-chat-submit.test.ts)、[lib/browseros/harness-chat-submit.ts](apps/app/lib/browseros/harness-chat-submit.ts) | [README.md](apps/app/README.md)、[components/layout/ChatLayout.tsx](apps/app/components/layout/ChatLayout.tsx)、[entrypoints/sidepanel/sidepanel.css](apps/app/entrypoints/sidepanel/sidepanel.css)、[lib/browseros/harness-expert-turn-record.ts](apps/app/lib/browseros/harness-expert-turn-record.ts)、[lib/browseros/harness-session-receipt.ts](apps/app/lib/browseros/harness-session-receipt.ts)、[lib/browseros/harness-thread-history.ts](apps/app/lib/browseros/harness-thread-history.ts)、[lib/browseros/harness-thread-list-watch.ts](apps/app/lib/browseros/harness-thread-list-watch.ts)、[screens/sidepanel/index/Chat.tsx](apps/app/screens/sidepanel/index/Chat.tsx)、[screens/sidepanel/index/ConversationHistoryOverlay.tsx](apps/app/screens/sidepanel/index/ConversationHistoryOverlay.tsx)、[screens/sidepanel/index/HarnessThreadHistory.tsx](apps/app/screens/sidepanel/index/HarnessThreadHistory.tsx)、[tests/acceptance/verify-harness-sidebar.ts](apps/app/tests/acceptance/verify-harness-sidebar.ts)、[tests/acceptance/workspace-socket.probe.ts](apps/app/tests/acceptance/workspace-socket.probe.ts) |
| `apps/server` | [src/harness/native-product-chat-config.ts](apps/server/src/harness/native-product-chat-config.ts)、[tests/harness/native-product-chat-config.test.ts](apps/server/tests/harness/native-product-chat-config.test.ts) | [README.md](apps/server/README.md)、[src/harness/native-host.ts](apps/server/src/harness/native-host.ts)、[src/harness/native-product-bootstrap.ts](apps/server/src/harness/native-product-bootstrap.ts)、[src/harness/native-product-browser-config.ts](apps/server/src/harness/native-product-browser-config.ts)、[src/harness/native-product-browser.ts](apps/server/src/harness/native-product-browser.ts)、[src/harness/native-product-entry.ts](apps/server/src/harness/native-product-entry.ts)、[src/harness/websocket.ts](apps/server/src/harness/websocket.ts) |
| `packages/harness/app-server` | — | [README.md](packages/harness/app-server/README.md)、[src/rpc/dispatch-request.ts](packages/harness/app-server/src/rpc/dispatch-request.ts)、[src/server.ts](packages/harness/app-server/src/server.ts) |
| `packages/harness/boot` | [src/factories/chat-turn.ts](packages/harness/boot/src/factories/chat-turn.ts) | [README.md](packages/harness/boot/README.md)、[src/core-bootstrap.ts](packages/harness/boot/src/core-bootstrap.ts)、[src/lifecycle/host-runtime.ts](packages/harness/boot/src/lifecycle/host-runtime.ts) |
| `packages/harness/client-ui` | [src/store/chat-submit.ts](packages/harness/client-ui/src/store/chat-submit.ts)、[src/views/ChatSubmitPanel.tsx](packages/harness/client-ui/src/views/ChatSubmitPanel.tsx)、[tests/chat-submit.test.tsx](packages/harness/client-ui/tests/chat-submit.test.tsx) | [README.md](packages/harness/client-ui/README.md)、[src/store/thread-history.ts](packages/harness/client-ui/src/store/thread-history.ts)、[src/store/thread-list.ts](packages/harness/client-ui/src/store/thread-list.ts)、[src/thread-history.ts](packages/harness/client-ui/src/thread-history.ts)、[src/views/ThreadHistoryPanel.tsx](packages/harness/client-ui/src/views/ThreadHistoryPanel.tsx)、[src/views/ThreadListPanel.tsx](packages/harness/client-ui/src/views/ThreadListPanel.tsx) |
| `packages/harness/core-api` | — | [README.md](packages/harness/core-api/README.md)、[src/ports/persistence.ts](packages/harness/core-api/src/ports/persistence.ts) |
| `packages/harness/core` | [src/runtime/chat-turn.ts](packages/harness/core/src/runtime/chat-turn.ts)、[src/runtime/text-digest.ts](packages/harness/core/src/runtime/text-digest.ts) | [README.md](packages/harness/core/README.md)、[src/access/caller-access.ts](packages/harness/core/src/access/caller-access.ts)、[src/access/service-boundary.ts](packages/harness/core/src/access/service-boundary.ts)、[src/create-harness-core.ts](packages/harness/core/src/create-harness-core.ts)、[src/runtime/expert-turn.ts](packages/harness/core/src/runtime/expert-turn.ts)、[src/runtime/turn-admission.ts](packages/harness/core/src/runtime/turn-admission.ts)、[src/runtime/turn-controller.ts](packages/harness/core/src/runtime/turn-controller.ts)、[tests/access/caller-access.test.ts](packages/harness/core/tests/access/caller-access.test.ts) |
| `packages/harness/protocol` | [src/app/chat-turn.ts](packages/harness/protocol/src/app/chat-turn.ts)、[tests/app/chat-turn.test.ts](packages/harness/protocol/tests/app/chat-turn.test.ts)、[tests/app/fixtures/chat-turn.ts](packages/harness/protocol/tests/app/fixtures/chat-turn.ts) | [README.md](packages/harness/protocol/README.md)、[package.json](packages/harness/protocol/package.json)、[src/app/common.ts](packages/harness/protocol/src/app/common.ts)、[src/app/expert-turn.ts](packages/harness/protocol/src/app/expert-turn.ts)、[src/app/methods.ts](packages/harness/protocol/src/app/methods.ts)、[src/app/schema.ts](packages/harness/protocol/src/app/schema.ts)、[tests/app/methods.test.ts](packages/harness/protocol/tests/app/methods.test.ts)、[tests/app/schema.test.ts](packages/harness/protocol/tests/app/schema.test.ts) |
| `packages/harness/storage` | [tests/acceptance/sidebar-chat-submit.ts](packages/harness/storage/tests/acceptance/sidebar-chat-submit.ts)、[tests/fixtures/native-chat-provider.ts](packages/harness/storage/tests/fixtures/native-chat-provider.ts)、[tests/integration/native-chat-turn-sqlite.test.ts](packages/harness/storage/tests/integration/native-chat-turn-sqlite.test.ts) | [README.md](packages/harness/storage/README.md)、[src/sqlite/repositories/admission-repository.ts](packages/harness/storage/src/sqlite/repositories/admission-repository.ts)、[tests/acceptance/verify-chromium-native-ipc.ts](packages/harness/storage/tests/acceptance/verify-chromium-native-ipc.ts)、[tests/acceptance/verify-native-host-product.ts](packages/harness/storage/tests/acceptance/verify-native-host-product.ts)、[tests/fixtures/native-expert-host.ts](packages/harness/storage/tests/fixtures/native-expert-host.ts) |
| `vendor/deepseek-harness` | — | [README.md](vendor/deepseek-harness/README.md)、[UPSTREAM.json](vendor/deepseek-harness/UPSTREAM.json) |
