# Harness App Server

`@browseros/harness-app-server/server` 接收 Host 认证过的连接，使用 Harness JSON-RPC 协议调用 Core 和记账审批。传输只需要按序发送一条消息，并在队列无法接纳时报告失败。

| 实现顺序 | 文件 | 职责 |
| --- | --- | --- |
| 1 | [server.ts](src/server.ts) | 连接内的 `initialize` 和 `initialized` 状态、可信身份、请求容量、请求与连接收尾 |
| 2 | [dispatch-request.ts](src/rpc/dispatch-request.ts) | 复用协议表校验完整请求和响应并保留请求 ID，调用 Core 或 Boot，映射结构化错误 |
| 3 | [Core 事件服务](../core/src/events/thread-events.ts) | 经授权读取 SQLite 固定窗口，按游标接续实时已提交事件 |
| 4 | [thread-subscriptions.ts](src/subscriptions/thread-subscriptions.ts) | 同一连接内的订阅水位、身份、替换、精确释放和断线排空 |
| 5 | [Bun WebSocket Host](../../../apps/server/src/harness/websocket.ts) | 检查 Origin、认证和容量，绑定 loopback 监听器，并与 Boot 一同关停 |

## 连接与方法

`workspace/read/result` 仅由绑定了固定工作区入口的连接分派。该结果到达传输写入队列后仍可撤回。首帧尚未发布且授权失效时，原请求 ID 收到 `STALE_RESOURCE`。

`workspace/read/grant/current` 沿用同一连接入口和首帧复核。当前授予或空值在队列中失效时，用原 RPC ID 报告 `STALE_RESOURCE`，由扩展发起新的查询。

签名连接可启用 `workspace/read/grant/watch`，计入连接订阅额度。启用回执进入原发送序列，随后交付待发提示。每条连接最多发送一条在途提示，期间变化合并，关闭连接即解绑。 [连接监听](src/subscriptions/workspace-grant-subscription.ts)

Windows Native Host 为已兑换签名票的工作区连接提供专用事件入口，并为授予监听和一条 Thread 订阅各留一个名额。先订阅 Thread 仍可启用授予监听。Thread 订阅复用原连接的水位、响应先行、精确退订及退出排空。 [连接配额](src/server.ts) · [Thread 订阅](src/subscriptions/thread-subscriptions.ts)

Driver 描述由 Boot 的实际注册结果提供，`initialize` 和 `capabilities/read` 返回同一快照。平台审批随 Boot 服务单独装配。

Host 认证后为每条连接分配 `connectionId`，绑定 `profileId` 和 `subjectId`。App Server 按 `initialize` → 成功响应 → `initialized` 开放业务方法。客户端信息作为自报元数据。重复握手和握手之前的请求返回 `INVALID_REQUEST`。未知方法、无效参数、Core 业务拒绝及内部异常使用现有协议错误。

`model/list` 调用 Boot 的可选只读服务，传递原 Caller 和查询取消信号，按公共目录 Schema 校验结果。缺少服务时返回 `CAPABILITY_UNSUPPORTED`。

`workspace/read/thread/create`、`workspace/read/start` 和 `workspace/read/admission` 使用宿主借给该已认证连接的固定工作区读取入口。没有该入口时返回 `CAPABILITY_UNSUPPORTED`。原回执查询和状态读取使用连接取消信号。产品签名扩展的 `turn/read` 和 `turn/interrupt` 通过同一入口校验专用 Thread 和确切 Turn，接纳和中断的所有权继续由 Boot 管理。

`browser/turn/thread/create` 和 `browser/turn/start` 使用已初始化签名连接上的固定入口，返回原 Thread 创建结果和 Turn 接纳凭据。Host 负责接纳和结算。RPC 回执只发送给原连接，断线释放本次等待。 [连接分派](src/rpc/dispatch-request.ts)

`browser/turn/approval/read` 也使用 Host 绑定的签名入口，传递连接的取消信号。首帧发布前若原 Tab 已撤权，单写入者在同一 RPC ID 下交付原 Turn 快照和空审批。 [连接分派](src/rpc/dispatch-request.ts)

签名 Browser 连接使用同一个 `approval/respond` wire 方法，由 Host 借出的固定入口核对原审批和一次性批准。答复一旦进入 Host，连接关闭只结束回执等待，原账本负责结算。 [连接分派](src/rpc/dispatch-request.ts)

签名 Browser 连接用 `browser/turn/approval/receipt/read` 核对原审批。连接取消信号只作用于本次只读查询。读结果走既有的 RPC 回执写入顺序。 [连接分派](src/rpc/dispatch-request.ts)

签名 Browser 连接通过 Host 绑定的 `browser/turn/result/read` 查询原根摘要。分派复用原 RPC 取消信号及响应写入路径。 [连接分派](src/rpc/dispatch-request.ts)

已接通 `health/ping`、`capabilities/read`、Thread 创建、快照和列表、Turn 接纳、快照和中断、公共 Item 历史、固定事件页、连接订阅和审批答复。`thread/resume` 可接入独立的资源恢复实现，当前 Core 装配会返回 `CAPABILITY_UNSUPPORTED`。重连通过 `thread/read`、`history/read`、`events/read` 和 `thread/subscribe` 恢复读取。审批提示走持久 `approval/requested` 事件，决定由 Boot 交给真实账本提交。

## 事件与生命周期

订阅成功响应进入发送顺序后才消费句柄。原绑定保留到替换准备成功。取消需要精确的 Thread 与订阅 ID。连接释放会取消准备与读取、销毁已移交的订阅并等待当前请求退出。单个流在 SQLite 中按页回补固定水位，追平后等待对应 Thread 的提交提示。发送按订阅等待传输确认。WebSocket 出现背压时等待 drain，关闭或发送失败时由客户端从最后应用的 seq 重连。

Host 使用 `createHostLifecycle()` 启动并关闭同一份 Core 和 SQLite。它要求配置精确的 Origin 白名单及从凭据解析可信主体的函数。独立入口见 [Server README](../../../apps/server/README.md#harness-websocket)。生产凭据与 Profile 绑定待产品装配提供。协议版本和事件格式均为 1，SQLite 使用现有迁移至 0009。

每条连接在普通 `maxPendingRequests` 之外为 `turn/interrupt` 和 `approval/respond` 各保留一个名额。两类请求沿用原身份、授权与重复请求 ID 检查。连接退出等待已进入的普通和控制 RPC。

## 复用依据

- 本地 Codex `67f0994b53` 的 `app-server/src/lib.rs`、`message_processor.rs`、`request_processors/initialize_processor.rs`、`connection_rpc_gate.rs`、`connection_cleanup.rs`、`thread_state.rs` 和 `transport.rs` 用于核对握手门禁、回复发送、连接清理和订阅归属。上游把这些能力接到 Rust、Tokio、进程级服务和 Codex 专属消息，本模块用既有 TypeScript 协议和 Core 组合实现同类生命周期。
- 本地 DeepSeek Harness `47f943859b` 的 `packages/sdk/server/src/server.ts` 和 `packages/sdk/protocol/src/transport.ts` 用于核对分派、传输入口以及外部 owner 的边界。上游服务器持有 Cordis 会话与模型装配，逐行传输会归一化参数并忽略坏帧。当前入口直接复用 Harness 严格 RPC 和应用 Schema、SQLite 的事件窗口、Core 门面、Boot 审批等待器及 Host 生命周期。

## 变更记录

- 2026-12-08 增加签名 Browser 根摘要的专用分派。双装配核对原结果及普通连接拒绝。 [双装配联调](../storage/tests/integration/native-browser-turn-control-sqlite.test.ts)
- 2026-12-08 签名 Browser 连接支持按原审批身份只读核对回执。双装配验证专用分派、普通连接拒绝及原持久决定返回。 [双装配联调](../storage/tests/integration/native-browser-turn-control-sqlite.test.ts)

- 2026-12-08 `approval/respond` 对已绑定的签名 Browser 连接使用专用答复入口，沿用协议版本 1 和原审批控制名额。双装配校验签名门禁与原决定回执。 [连接分派](src/rpc/dispatch-request.ts) · [双装配联调](../storage/tests/integration/native-browser-turn-control-sqlite.test.ts)

- 2026-12-08 增加签名 Browser 审批查询，连接测试覆盖首帧前撤权和响应替换。 [连接测试](tests/server.test.ts)

- 2026-12-07 连接可取得固定 Browser Turn 提交入口，返回原 SQLite 接纳凭据。 [SQLite 双装配联调](../storage/tests/integration/native-browser-turn-control-sqlite.test.ts)

- 2026-12-06 Windows Native Host 签名连接为授予提示和一条专用 Thread 各留一个名额。编译产品核对授予先启用及精确退订，真实 Chromium 核对 Thread 先启用和额度复用。 [产品验收](../storage/tests/acceptance/verify-native-host-product.ts)

- 2026-12-06 增加授予提示的签名票门禁、订阅占用、回执顺序和背压合并验证。 [连接测试](tests/server.test.ts)

- 2026-12-05 将 `workspace/read/admission` 分派到独立的只读入口，已兑换签名扩展票的连接可核对原接纳。 [分派](src/rpc/dispatch-request.ts) · [真实 SQLite 联调](../storage/tests/integration/native-workspace-tool-task-sqlite.test.ts)

- 2026-12-05 增加签名扩展当前授予查询，复用原预览的首帧门禁。连接测试覆盖排队中的授予和空值失效后用原请求 ID 拒绝。 [连接测试](tests/server.test.ts)

- 2026-12-05 增加原工作区 Turn 的定向预览。连接测试覆盖成功响应已排队后撤权及同一请求 ID 的拒绝。 [连接测试](tests/server.test.ts)

- 2026-11-30 新增 `model/list` 真实连接分发，复用原握手、读权和业务错误。 [目录双装配验收](../storage/tests/integration/model-catalog-sqlite.test.ts)

- 2026-11-25 完成 C5。覆盖可信身份、握手、分派、查询、审批、订阅与独立 Bun WebSocket。复用原 NativeLoop 夹具，在真实 WebSocket 和 SQLite 中验证三个模型步骤、两次工具、Item 事实、断线完成、重连回补和关闭。另覆盖未认证、Origin、跨 Profile、容量和迟到句柄回收。 [连接测试](tests/server.test.ts) · [SQLite 闭环](../storage/tests/integration/native-loop-sqlite.test.ts)

- 2026-11-25 异步传送完整 RPC 和订阅通知，等待下行写入后再推进订阅游标。 [WebSocket 集成](../storage/tests/integration/native-loop-sqlite.test.ts)

- 2026-11-25 给取消和审批各增加一个连接级保留名额。真实 WebSocket 测试将四个历史请求挂在 Core 授权入口，验证取消和审批可在这些请求释放前提交。 [并发验证](../storage/tests/integration/native-loop-sqlite.test.ts)

- 2026-11-26 接通实际 Driver 能力公告。真实 WebSocket 验证 Native Loop 描述、可用的独立平台审批以及 `thread/resume` 未装配时的协议错误。 [集成测试](../storage/tests/integration/native-loop-sqlite.test.ts)

- 2026-12-02 分派 `diagnostics/read`，复用已认证 Caller 和连接读取消信号。Host 未配置窗口时按现有规则返回 `CAPABILITY_UNSUPPORTED`。 [RPC 分派](src/rpc/dispatch-request.ts) · [WebSocket 与 SQLite 验收](../storage/tests/integration/diagnostics-read-sqlite.test.ts)

- 2026-12-05 支持已兑换扩展票的连接递交固定只读 ToolTask。复用取消保留名额与原 Turn 回执，覆盖同主体普通连接拒绝、断线后原凭据重查及精确取消。 [RPC 分派](src/rpc/dispatch-request.ts) · [双装配真实 SQLite](../storage/tests/integration/native-workspace-tool-task-sqlite.test.ts)

- 2026-12-02 接通 `diagnostics/export` RPC，借用原 Caller 与连接取消信号。HTTP 附件在独立 Host 的同一端口交付。 [导出协议](../protocol/src/app/diagnostics.ts) · [双装配](../storage/tests/integration/diagnostics-export-sqlite.test.ts)

- 2026-12-02 分派 `rollout/export`，沿用 Caller、读操作信号和业务错误。服务未启用时返回 `CAPABILITY_UNSUPPORTED`。 [导出协议](../protocol/src/app/rollout.ts)
