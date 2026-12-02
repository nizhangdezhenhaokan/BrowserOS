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

Driver 描述由 Boot 的实际注册结果提供，`initialize` 和 `capabilities/read` 返回同一快照。平台审批随 Boot 服务单独装配。

Host 认证后为每条连接分配 `connectionId`，绑定 `profileId` 和 `subjectId`。App Server 按 `initialize` → 成功响应 → `initialized` 开放业务方法。客户端信息作为自报元数据。重复握手和握手之前的请求返回 `INVALID_REQUEST`。未知方法、无效参数、Core 业务拒绝及内部异常使用现有协议错误。

`model/list` 调用 Boot 的可选只读服务，传递原 Caller 和查询取消信号，按公共目录 Schema 校验结果。缺少服务时返回 `CAPABILITY_UNSUPPORTED`。

已接通 `health/ping`、`capabilities/read`、Thread 创建、快照和列表、Turn 接纳、快照和中断、公共 Item 历史、固定事件页、连接订阅和审批答复。`thread/resume` 可接入独立的资源恢复实现，当前 Core 装配会返回 `CAPABILITY_UNSUPPORTED`。重连通过 `thread/read`、`history/read`、`events/read` 和 `thread/subscribe` 恢复读取。审批提示走持久 `approval/requested` 事件，决定由 Boot 交给真实账本提交。

## 事件与生命周期

订阅成功响应进入发送顺序后才消费句柄。原绑定保留到替换准备成功。取消需要精确的 Thread 与订阅 ID。连接释放会取消准备与读取、销毁已移交的订阅并等待当前请求退出。单个流在 SQLite 中按页回补固定水位，追平后等待对应 Thread 的提交提示。发送按订阅等待传输确认。WebSocket 出现背压时等待 drain，关闭或发送失败时由客户端从最后应用的 seq 重连。

Host 使用 `createHostLifecycle()` 启动并关闭同一份 Core 和 SQLite。它要求配置精确的 Origin 白名单及从凭据解析可信主体的函数。独立入口见 [Server README](../../../apps/server/README.md#harness-websocket)。生产凭据与 Profile 绑定待产品装配提供。协议版本和事件格式均为 1，SQLite 使用现有迁移至 0009。

每条连接在普通 `maxPendingRequests` 之外为 `turn/interrupt` 和 `approval/respond` 各保留一个名额。两类请求沿用原身份、授权与重复请求 ID 检查。连接退出等待已进入的普通和控制 RPC。

## 复用依据

- 本地 Codex `67f0994b53` 的 `app-server/src/lib.rs`、`message_processor.rs`、`request_processors/initialize_processor.rs`、`connection_rpc_gate.rs`、`connection_cleanup.rs`、`thread_state.rs` 和 `transport.rs` 用于核对握手门禁、回复发送、连接清理和订阅归属。上游把这些能力接到 Rust、Tokio、进程级服务和 Codex 专属消息，本模块用既有 TypeScript 协议和 Core 组合实现同类生命周期。
- 本地 DeepSeek Harness `47f943859b` 的 `packages/sdk/server/src/server.ts` 和 `packages/sdk/protocol/src/transport.ts` 用于核对分派、传输入口以及外部 owner 的边界。上游服务器持有 Cordis 会话与模型装配，逐行传输会归一化参数并忽略坏帧。当前入口直接复用 Harness 严格 RPC 和应用 Schema、SQLite 的事件窗口、Core 门面、Boot 审批等待器及 Host 生命周期。

## 变更记录

- 2026-11-30 新增 `model/list` 真实连接分发，复用原握手、读权和业务错误。 [目录双装配验收](../storage/tests/integration/model-catalog-sqlite.test.ts)

- 2026-11-25 完成 C5。覆盖可信身份、握手、分派、查询、审批、订阅与独立 Bun WebSocket。复用原 NativeLoop 夹具，在真实 WebSocket 和 SQLite 中验证三个模型步骤、两次工具、Item 事实、断线完成、重连回补和关闭。另覆盖未认证、Origin、跨 Profile、容量和迟到句柄回收。 [连接测试](tests/server.test.ts) · [SQLite 闭环](../storage/tests/integration/native-loop-sqlite.test.ts)

- 2026-11-25 异步传送完整 RPC 和订阅通知，等待下行写入后再推进订阅游标。 [WebSocket 集成](../storage/tests/integration/native-loop-sqlite.test.ts)

- 2026-11-25 给取消和审批各增加一个连接级保留名额。真实 WebSocket 测试将四个历史请求挂在 Core 授权入口，验证取消和审批可在这些请求释放前提交。 [并发验证](../storage/tests/integration/native-loop-sqlite.test.ts)

- 2026-11-26 接通实际 Driver 能力公告。真实 WebSocket 验证 Native Loop 描述、可用的独立平台审批以及 `thread/resume` 未装配时的协议错误。 [集成测试](../storage/tests/integration/native-loop-sqlite.test.ts)

- 2026-12-02 分派 `diagnostics/read`，复用已认证 Caller 和连接读取消信号。Host 未配置窗口时按现有规则返回 `CAPABILITY_UNSUPPORTED`。 [RPC 分派](src/rpc/dispatch-request.ts) · [WebSocket 与 SQLite 验收](../storage/tests/integration/diagnostics-read-sqlite.test.ts)

- 2026-12-02 接通 `diagnostics/export` RPC，借用原 Caller 与连接取消信号。HTTP 附件在独立 Host 的同一端口交付。 [导出协议](../protocol/src/app/diagnostics.ts) · [双装配](../storage/tests/integration/diagnostics-export-sqlite.test.ts)

- 2026-12-02 分派 `rollout/export`，沿用 Caller、读操作信号和业务错误。服务未启用时返回 `CAPABILITY_UNSUPPORTED`。 [导出协议](../protocol/src/app/rollout.ts)
