# Harness Client

截至 2026-11-26，Client 已接通 WebSocket、应用握手、RPC、固定窗口读取、Thread 订阅和显式重连恢复。规划核对基线为 BrowserOS `ca67e464f`、Codex `67f0994b53` 和 DeepSeek Harness `47f943859b`。首期交付面向浏览器的 TypeScript SDK，由调用方提供 WebSocket 工厂。生产包的工作区依赖只有 `@browseros/harness-protocol`。Host 持有认证和执行生命周期，联调时由 Bun 测试工厂注入 Origin 和测试凭据。 [Harness 协作规则](../AGENTS.md) · [实施方案 §8.2、§15.9、§16.2](../../../GensideAI_Native_Harness_Implementation_V1.md)

## TS 文件与实现顺序

第 1–6 项已实现，正式 Client 已接入 WebSocket + SQLite 闭环。

| 顺序 | 生产文件 | 职责 | 运行代码复用判断 |
| --- | --- | --- | --- |
| 1 | `src/transports/websocket.ts` | 管理单条 socket 的打开、消息、异常与关闭。上行发送一条 JSON 文本，下行设置 `binaryType = 'arraybuffer'`，每条连接独立限制重组字节数、解码完整消息。断开即丢弃残片。 | 直接调用本项目 `createWebSocketMessageDecoder`。DeepSeek 的浏览器传输将请求发往 HTTP，两个只读 WS 流只接受文本。Codex 的远端传输使用 Rust/Tungstenite。两者均需替换传输主体。 |
| 2 | `src/rpc/requests.ts` | 为当前连接分配 RPC ID，登记原方法和等待者，再发送。按 ID 路由乱序响应，用原方法校验结果，保留错误的 `code/message/data`。发送失败、取消本地等待或连接关闭时清理等待表和监听器。 | 提取 DeepSeek `JsonRpcLineTransport.request`、`handleIncomingResponse`、`failPending` 的等待表与清理片段。写入、ID 来源、无参字段省略、严格解析和按方法验型接本项目协议。 |
| 3 | `src/client.ts` | 公开连接、类型化业务请求、重连和关闭入口。每代连接完成 `initialize`，校验协议和事件版本、保存 Host 返回的身份与能力，发出无参数的 `initialized` 后才开放业务调用。第三批在此协调重订阅。 | 直接调用本项目 WebSocket 传输、RPC 请求分派和初始化 Schema。Codex 的双阶段握手与 DeepSeek 的连接代际检查作为行为对照。 |
| 4 | `src/services/thread-reads.ts` | 读取 Thread、Turn 快照，核对响应目标。支持按需读取一页公共 Item，也可完整读取历史窗口或事件窗口。列表、创建、启动、中断、审批等单次调用沿用类型化请求。 | 直接使用本项目 Thread、Turn、history、event-stream 的参数、结果和 Schema。跨页范围与完成条件按本项目协议新增。Codex Item 列表及 DeepSeek Session 历史的分页语义见下文。 |
| 5 | `src/subscriptions/event-cursor.ts` | 为事件分页回放和实时通知共用一个事实应用入口。在已认证的 Profile/Thread 内串行应用，识别相同事实、身份冲突和断点。等待消费者成功应用后记录游标，失败保留上一个成功位置。 | 本项目提供 `HarnessLifecycleEvent`。DeepSeek 的 Session 用 seq 去除重叠，投影按 key 保留较大 seq 的值。两者都缺少这里要求的事实身份、内容核对和应用确认。此段新增。 |
| 6 | `src/subscriptions/thread-subscriptions.ts` | 区分要继续观察的 Thread 和当前连接绑定。处理订阅成功、替换、精确退订、有界队列和恢复。新连接握手后，从该身份最后已应用的位置取得新绑定。 | 直接使用本项目 subscribe、unsubscribe、thread/event 的 Schema。订阅 ID 由服务端签发，回补边界由持久日志给出。两套上游的订阅和恢复状态机均不能整文件接入。 |

已公开 `@browseros/harness-client/client` 和 `@browseros/harness-client/websocket`。方法名、参数、结果和通知从 protocol 的公开子路径导入。 [方法表](../protocol/src/app/methods.ts) · [请求、响应及通知校验器](../protocol/src/app/schema.ts)

## 连接与握手

`createHarnessClient(options)` 创建 Client。并发 `connect()` 共用当前连接和握手结果。每条新连接用协议常量发送 `initialize`，验证服务端返回的协议版本和事件版本，发送无参数的 `initialized` 后开放类型化 `request(method, params)` 和通知回调。握手默认有 10 秒总时限，覆盖 socket 打开和应用握手。服务端业务错误通过公开的 `JsonRpcResponseError` 暴露。 [Client 入口](src/client.ts) · [握手协议](../protocol/src/app/initialize.ts)

`initialization` 读取当前就绪连接的 Host 身份和能力快照副本。`connectionSignal` 可观察对应连接何时结束。`reconnect()` 结束旧连接的本地等待，再通过工厂打开新连接并重新握手，按新身份恢复匹配的订阅。旧连接的关闭与迟到帧只影响原连接。握手失败后可重新连接，`close()` 结束整个 Client 生命周期。 [握手和重连测试](tests/client.test.ts)

已完成握手时，`connect()` 直接返回当前连接的快照。订阅恢复期间也可调用，例如在 `installHistory` 中取得当前连接。发起新连接或共享在途握手的 `connect()`，以及 `reconnect()`，会等待该次订阅恢复完成。 [历史安装回调测试](tests/client.test.ts)

## WebSocket 传输

`connectHarnessWebSocket` 创建单条连接，等 socket 打开后返回 `send(text)`、`close()` 和本地生命周期 `signal`。调用方提供 URL、构造 socket 的工厂、下行完整消息的字节上限和同步 `onMessage(text)` 回调。工厂可使用浏览器原生 WebSocket，也可注入测试用的 Bun WebSocket。

工厂可异步发现端点和申请凭据，握手期限覆盖这一步。取消会结束原连接等待并关闭迟到的 socket。宿主可在发送 `initialized` 前校验本次 Host 身份，Windows 扩展用它核对 Chromium 取票回执中的 `hostEpoch`。

传输按顺序向回调交付完整文本。每条连接直接调用 protocol 的 `createWebSocketMessageDecoder` 重组 UTF-8 分片，完整文本由 RPC 层解析和校验。连接故障、解码失败、显式关闭或调用方取消时，移除监听器并释放分片状态。返回的 `signal` 同步终止，供 RPC 层结束等待。 [传输入口](src/transports/websocket.ts) · [WebSocket 分片解码](../protocol/src/rpc/websocket-framing.ts)

每条连接收到 `initialize` 成功响应后，Client 使用该次握手公布的 `maxMessageBytes` 校验完整上行 JSON 的 UTF-8 字节数。等于上限的消息正常发送，超限的普通 RPC 在本地以 `RangeError` 拒绝，其余挂起的请求和订阅继续使用当前连接。`maxReassembledBytes` 控制下行重组。 [发送入口](src/client.ts) · [上行大小回归](tests/client.test.ts)

## RPC 请求

`createRpcRequests(transport)` 为每条连接建立独立等待表。调用 `request(method, params)` 获得对应方法的结果类型，无参方法传入 `undefined` 并在消息中省略 `params`。请求在发送前用 protocol Schema 校验并登记原方法，收到成功响应后按该方法校验结果。服务端错误以 `JsonRpcResponseError` 保留 `code`、`message` 和 `data`。

`receive(text)` 同步分派响应，并把已校验的服务端通知交给上层。可用 `onResult` 在处理下一条消息前确认订阅响应。无法关联的 `id: null` 错误、格式或方法不匹配的消息交由 WebSocket 回调终止连接。合法但已经结束等待的 ID 对应回复会被忽略。

调用方可用请求级 `AbortSignal` 放弃单次本地等待。发送失败会清理对应条目，连接结束会以传输的原因拒绝所有剩余等待。Client 通过本层的 `notify('initialized')` 完成握手。 [请求实现](src/rpc/requests.ts) · [协议校验表](../protocol/src/app/schema.ts)

## 快照与固定窗口

就绪 Client 提供 `readThread({ threadId })` 和 `readTurn({ threadId, turnId })`。前者核对已认证 Profile 和 Thread。后者按协议回显核对 Thread 和 Turn。

[根会话状态读取](../../../apps/app/lib/browseros/harness-thread-turn.ts)借用目录或历史观察的已认证 Client，调用 `request('thread/turn/read', { threadId, turnId, throughSeq }, { signal })`。请求携带定位时的水位，响应携带当前持久水位。用 `matchesThreadTurn` 复核原引用。这个读操作不修改历史页、事件应用位置或订阅名额，连接失效后由原观察者负责换票。

[签名目录](../../../apps/app/lib/browseros/harness-thread-list-watch.ts)用 `request('thread/list/watch', {})` 挂接提示，回执后在同一连接调用 `request('thread/list', …)` 和 `readThread` 确认可见目录与原选择。`thread/list/changed` 只失效本代的分页窗口，不推进任何事件游标。[共享连接](../../../apps/app/lib/browseros/harness-thread-watch-connection.ts)按 `connectionSignal` 和面板生命周期隔离新旧回复、通知与换票，目录重连从首页开始。仅原身份和快照一致的历史正文可续原水位游标。

[签名历史面板](../../../apps/app/lib/browseros/harness-thread-history-watch.ts)复用本 Client 的 `request('history/watch', {threadId, throughSeq})`、`onNotification`、`connectionSignal`、`readThread` 和 `readHistoryPage`。`history/changed` 不提供事件或重放游标，不调用 `subscribeThread`。各次握手独立，先核对原身份，再在同一连接上观察、确认和分页。保持 `readHistory` 的完整窗口语义。

`readHistoryPage({ threadId, limit?, throughSeq?, cursor? }, { signal })` 通过[共享历史校验](src/services/thread-reads.ts)只发一次 `history/read`。签名扩展先核对原 `ThreadSnapshot`，每页显式给出同一个 `throughSeq`。协议检查 Item 归属、次序和边界，Client 核对当前连接的 Profile、原 Thread、指定水位、页大小和游标进展。跨页顺序、重复 Item、旧请求隔离及翻页由[读取方](../client-ui/src/store/thread-history.ts)负责。单页不会安装完整视图或推进订阅。

`readHistory({ threadId, limit?, throughSeq? })` 从窗口第一页开始，沿不透明 `nextCursor` 读取全部公共 Item。`readEvents({ threadId, afterSeq, limit?, throughSeq? })` 沿数字 `nextAfterSeq` 读取持久事实，并在最终结果保留原始 `afterSeq`。未指定 `throughSeq` 时取首个响应的边界。后续请求显式传回该边界，检查响应的 Profile、Thread、上界、页大小及跨页身份。历史额外核对创建顺序和游标循环。事件额外核对回显的分页起点，窗口内允许协议定义的稀疏序号。

两种窗口读完末页后一次性返回可安装的数据和 `throughSeq`。每次读取绑定开始时的已认证连接，可通过第二个参数 `{ signal }` 取消。连接关闭、取消或任一页失败时直接拒绝，服务端的 `CURSOR_EXPIRED` 等结构化错误原样传递。调用方完成视图安装后才可把该边界作为已应用游标。 [读取实现](src/services/thread-reads.ts) · [历史协议](../protocol/src/app/history.ts) · [事件协议](../protocol/src/app/event-stream.ts)

## 事件应用游标

`createEventCursor({ profileId, threadId, afterSeq, applyEvent })` 从调用方已安装的视图边界开始。`apply({ afterSeq, event })` 处理单条投递，`applyWindow(result)` 回放已读取到末页的固定事件窗口。两者核对事实归属和投递接续，共用按 `seq` 与 `eventId` 建立的记录。身份和内容都一致的重投只确认重复。遇到冲突或快照边界之前缺少记录的旧事实时，返回错误供调用方恢复。 [游标实现](src/subscriptions/event-cursor.ts) · [事件协议](../protocol/src/app/event-stream.ts)

`appliedSeq` 在消费者应用成功后推进。回放失败时保留最后成功的位置，完整回放后才确认窗口的 `throughSeq`。回放重叠的完整窗口时，仍按事实身份和内容核对已覆盖区间里的事件，之后从当前游标接续新事实，允许跨过已确认的空区间。实时新事件要求投递的 `afterSeq` 等于当前游标，允许协议定义的稀疏序号。消费回调负责其视图更新的原子性。游标只保留成功事实的身份和 Web Crypto SHA-256 内容摘要。对象键顺序不影响摘要，数组元素顺序仍参与比较。每个游标同时处理一次应用，订阅层负责限制排队并核对当前连接和订阅 ID。 [游标测试](tests/event-cursor.test.ts)

## Thread 订阅

原生会话 Shell 在已有 Client 上以 `{ releasable: true }` 借用授予观察。收起时等待精确的 `workspace/read/grant/unwatch`，不关闭所借连接。旧 Host 无法提供可释放的授予监听时不交付原生历史预览。

历史中的专家任务在当前连接上请求 `expert/turn/watch`。仅在原三元组与返回目标一致时，用 `expert/turn/read` 和已授权的 `expert/task/read` 核对本地快照。`expert/turn/changed` 必须匹配当前 `watchId`，失效立即清空，收起按原实例 `expert/turn/unwatch`。未支持时不回放远端命令。

签名扩展启用授予监听后可通过 `onNotification` 接收 `workspace/read/grant/changed`。公共 Client 按方法将 `thread/event` 交给 Thread 游标，将授予提示交给通知观察者。 [通知分派](src/client.ts)

`client.subscribeThread({ threadId, afterSeq }, { applyEvent, installHistory? })` 返回句柄。`binding` 是当前连接上订阅凭据的副本，`appliedSeq` 是视图最后成功应用的位置。`binding.throughSeq` 表示服务端回补交接水位。成功响应同步换绑，失败则继续使用原绑定。句柄的 `unsubscribe()` 精确释放其当前绑定并移除恢复意图，旧句柄不会退掉新绑定。托管消费使用 `applyEvent`，`onNotification` 可观察独立的通知副本。同一 Thread 的订阅状态由同一个入口管理。 [订阅实现](src/subscriptions/thread-subscriptions.ts)

重连期间也可以调用原句柄的 `unsubscribe()`。本地立即移除恢复意图，并结束已退订 Thread 的历史读取或应用等待。已有绑定时，退订等待服务端确认。恢复请求已发送且尚无绑定时，退订在本地完成，恢复任务继续等待响应。收到成功响应后，Client 直接按返回的订阅 ID 释放服务端绑定，跳过该绑定的本地安装和事件应用。已进入的消费回调由调用方自行结束。 [重连退订测试](tests/thread-subscriptions.test.ts)

同一 Profile、主体和 Thread 复用同一个 `applyEvent` 函数引用时，若传入的 `afterSeq` 不超过已应用位置，新订阅沿用现有游标和事实记录。换绑时已经开始的旧回调仍可完成应用，新绑定回补中的同一事实会经过该游标去重。传入更高的已安装快照边界或换用另一个消费函数时，从指定边界建立游标。用旧边界重建独立视图时，传入新视图的消费函数。 [事件游标](src/subscriptions/event-cursor.ts) · [换绑回归](tests/thread-subscriptions.test.ts)

每个 Thread 串行应用事件，默认最多有 128 条待应用事件，可用 `maxQueuedEventsPerThread` 调整。当前绑定的队列溢出、事实接续异常或应用失败会关闭连接，通过 `connectionSignal.reason` 暴露原因。退订或换绑后，旧回调的迟到失败只结束旧应用任务，连接上的其余订阅继续接收。显式重连等待已开始的应用完成，以最后成功的 `afterSeq` 建立新绑定。Profile 或主体变化会清除原订阅恢复意图。消费者应用中的异步工作由消费者负责结束。 [订阅测试](tests/thread-subscriptions.test.ts)

事件出队后，Client 在异步摘要完成时再次核对连接和绑定。`close()`、退订或换绑使原绑定失效后，仍在计算摘要的事件会被跳过，保留此前已应用的游标。 [关闭期间的摘要回归](tests/client.test.ts)

服务端返回某个 Thread 的恢复 RPC 错误时，句柄的 `restoreError` 保留原始错误，`binding` 为空。当前连接继续恢复其余 Thread，并接受普通 RPC。该订阅在下一次重连重试，也可通过原句柄退订。重试成功会清除错误。 [多 Thread 恢复测试](tests/client.test.ts)

恢复收到 `CURSOR_EXPIRED` 时，有 `installHistory` 回调的订阅会按 `snapshotThroughSeq` 读完固定窗口，等待消费者安装历史，再从该水位订阅。有其他视图的消费者需要在确认前一并恢复所需状态。缺少恢复回调时通过 `restoreError` 暴露结构化错误。当前 SQLite 装配的重连从保留的持久日志回补，过期分支使用可控协议夹具验证。 [历史协议](../protocol/src/app/history.ts) · [真实联调](../storage/tests/integration/native-loop-sqlite.test.ts)

## 两套上游的复用依据

在这六项职责中，未找到符合实施方案 K 类条件、可原样纳入生产包的上游整文件。下面区分计划提取的源码与用于核对行为的源码。实际提取时按 §15.9 记录源文件、提交、符号、目标、差异、许可和对应测试。

| 来源 | 已核对的行为与拟采用范围 |
| --- | --- |
| DeepSeek SDK | 已从 `47f943859b` 的 `JsonRpcLineTransport.request`、`handleIncomingResponse` 和 `failPending` 提取等待表登记、取消监听、释放和批量拒绝逻辑，落在 `src/rpc/requests.ts`。将 Node 字节流写入和行解析换为现有 WebSocket 文本传输及 Harness Schema，按连接分配数字 ID，断线原因来自传输信号。原 `JsonRpcResponseError` 按 Harness 的已校验错误载荷适配。 [transport.ts](../../../../../../deepseek-harness/packages/sdk/protocol/src/transport.ts) · [上游传输层测试](../../../../../../deepseek-harness/packages/sdk/protocol/tests/transport.spec.ts) · [本地请求测试](tests/requests.test.ts) · [MIT 许可](LICENSE.deepseek) |
| DeepSeek Web Client | 参考 `ConnectionController` 对代际和 AbortController 的检查。上游用 `host.describe` 与 mux/host 两条流判定就绪，RPC 通过 fetch，并拥有后台重拨循环。本项目以每条双向 WebSocket 的对象身份和生命周期信号防护迟到回调，由调用方显式触发重连。 [connection.ts](../../../../../../deepseek-harness/packages/client/connection/src/client/connection.ts) · [web-api-client.ts](../../../../../../deepseek-harness/packages/client/connection/src/client/web-api-client.ts) · [rpc.ts](../../../../../../deepseek-harness/packages/client/connection/src/client/rpc.ts) |
| DeepSeek Session | `installWindow`、`appendLive` 和 `repairGap` 面向会话尾页、`beforeSeq` 与 UI 窗口。`ProjectionValueStore.apply` 接收整值覆盖。本项目要验证同一固定窗口的所有页，区分两个事实身份冲突，且文本增量只能成功应用一次。这些文件作为行为对照。 [session.ts](../../../../../../deepseek-harness/packages/client/runtime/src/client/sessions/session.ts) · [projection-store.ts](../../../../../../deepseek-harness/packages/client/runtime/src/client/sessions/projection-store.ts) |
| Codex App Server Client | `remote.rs` 提供两阶段握手、按 ID 分发回复和断线拒绝未完成请求的参考。实现依赖 Rust、Tokio 和 Codex 消息类型。`thread/items/list` 支持不透明游标，但没有 Harness Item 历史的固定 `throughSeq` 契约。 [remote.rs](../../../../../../codex/codex-rs/app-server-client/src/remote.rs) · [remote_websocket.rs](../../../../../../codex/codex-rs/app-server-client/src/remote_websocket.rs) · [thread.rs](../../../../../../codex/codex-rs/app-server-protocol/src/protocol/v2/thread.rs) |
| Codex TypeScript SDK | `Thread.runStreamed` 经过 `CodexExec.run` 启动 CLI，从 stdout 逐行读取事件。该调用链没有当前 WS 连接上的请求关联或 Thread 订阅绑定。 [thread.ts](../../../../../../codex/sdk/typescript/src/thread.ts) · [exec.ts](../../../../../../codex/sdk/typescript/src/exec.ts) |

## 恢复与游标

1. **普通重连。** 结束旧连接的本地等待，丢弃旧解码器和订阅绑定。新握手返回的 Profile 与主体都匹配时，才能继续对应的 Thread 视图。显式退订或关闭 Client 后不再恢复该订阅。已接纳 Turn 由 Core 继续执行。恢复逻辑只重建读取和订阅。若调用方需要核实丢失的启动响应，可用原 `clientRequestId` 和原输入显式重试。当前装配对资源恢复 `thread/resume` 返回 `CAPABILITY_UNSUPPORTED`。 [初始化契约](../protocol/src/app/initialize.ts) · [App Server 分派](../app-server/src/rpc/dispatch-request.ts)
2. **重建 Item 视图。** 确定目标 `throughSeq`，用 `history/read` 的不透明 `nextCursor` 翻到末页。每页核对 Profile、Thread、固定上界和跨页 Item 顺序。所有页成功安装后才以该边界接续 Item 视图。任一页失败，保留原视图和游标。若消费方同时维护 Turn 或审批视图，还需恢复其对应状态。协议返回 `CURSOR_EXPIRED` 时使用错误携带的 `snapshotThroughSeq` 重建。 [公共历史](../protocol/src/app/history.ts) · [错误契约](../protocol/src/rpc/errors.ts)
3. **固定窗口读事件。** 首个 `events/read` 结果确定上界，后续页锁定该值，使用数字 `nextAfterSeq` 接续，并核对服务端回显的起点。只读查询不改变订阅游标。用于回放时，通过与实时通知相同的应用入口。 [固定事件窗口](../protocol/src/app/event-stream.ts)
4. **订阅交接。** 成功响应先于新绑定的第一条通知，Client 应在分派该响应时安装绑定。替换失败保留原有效绑定。响应里的 `throughSeq` 只标记服务端回补交接水位。投递时先核对连接代际、订阅 ID 和事实归属，再在同一 Thread 按 `seq` 与 `eventId` 识别重复。相同身份和内容只应用一次，身份或内容冲突则停止推进。对新事实核对通知的 `afterSeq` 与上次成功应用位置，再检查 seq 递增。当前 SQLite 全量日志额外验证逐号相邻。通用 wire Schema 只保证严格递增。 [订阅服务](../app-server/src/subscriptions/thread-subscriptions.ts) · [协议接续语义](../protocol/README.md) · [SQLite 事件读取](../storage/src/sqlite/event-store.ts)
5. **应用失败与慢消费者。** 每个 Thread 串行等待应用结果，RPC 回复仍可独立到达。应用失败或队列溢出时停止该次投递，恢复起点取最后成功位置。重连须与旧绑定仍在执行的应用回调协调，避免在两个连接上并发追加同一增量。跨 Client 实例恢复时，由调用方提供与已安装视图一致的游标。 [事件流约定](../protocol/src/app/event-stream.ts)

## 计划测试与联调

| 文件 | 验收场景 |
| --- | --- |
| [`tests/websocket.test.ts`](tests/websocket.test.ts) | 用真实 Bun WebSocket 验证单条文本上行、跨帧 UTF-8 重组、断线后的解码器隔离、重组超限、主动关闭、连接取消和升级失败。 |
| [`tests/requests.test.ts`](tests/requests.test.ts) | 乱序和同步响应、迟到回复、严格请求与通知、结构化错误、本地取消和断线清理。真实 Bun WebSocket 验证方法结果异常会关闭连接并排空等待。 |
| [`tests/client.test.ts`](tests/client.test.ts) | 通过真实 Bun WebSocket 与可控对端验证握手顺序、并发连接、版本拒绝、上行 UTF-8 字节上限、超时、关闭、摘要期间关闭、重连、历史安装中调用 `connect()` 和旧 socket 的迟到回复。 |
| [`tests/thread-reads.test.ts`](tests/thread-reads.test.ts) | 通过可控 RPC 响应覆盖页间有新提交时的固定上界、快照范围、分页异常、续页失败和取消。公开入口的固定历史读取另由真实 Bun WebSocket 测试覆盖。 |
| [`tests/event-cursor.test.ts`](tests/event-cursor.test.ts) | 异步应用确认、重复与冲突、接续边界、重叠稀疏窗口、回放失败和从最后成功位置恢复。 |
| [`tests/thread-subscriptions.test.ts`](tests/thread-subscriptions.test.ts) | 成功响应紧跟第一条通知、替换失败、同一消费者换绑回补去重、不同视图独立回补、旧绑定迟到、退订后旧回调失败、当前绑定回调失败、队列溢出、跨连接等待已开始应用、过期快照恢复、恢复订阅或历史读取期间退订、主体变化和退订回包丢失。 |
| [`storage/tests/integration/native-loop-sqlite.test.ts`](../storage/tests/integration/native-loop-sqlite.test.ts) | 正式 Client 替换手写握手和 RPC，生产订阅句柄跨断线恢复，测试工厂负责 Bun 鉴权头、帧大小观察和切断分片。保留三个并发订阅和四个挂起读请求下的取消、审批。所有连接断开后同一 Turn 仍完成三次模型调用、两次工具执行，重连按已应用游标补齐长正文与终态。 |

实现后运行根命令 `bun run test:harness`，再进入 C6/CoreReady 总验收。 [根测试入口](../../../package.json) · [CoreReady 门槛](../../../GensideAI_Native_Harness_Implementation_V1.md)

## 变更记录

- 2026-12-21 PR-16 第四十一片 按原接纳定位历史专家任务，分别核验首次回执、最近的有效查询和取消结算，复用受信任的本地结果视图。验证静态与 Cordis、签名双面板、两个 Renderer、撤权与断线重挂。历史操作没有新增外发。
- 2026-12-21 PR-16 第四十片 在原生目录或历史执行行核对工作区原读取，受控预览和显式停止均借用本页连接。静态和 Cordis 验证历史与授予观察共存、原授予撤销和替换、跨连接退订隔离。Windows 双签名页验证原结算、空文件、取消防重和丢包恢复。
- 2026-12-20 PR-16 第三十四片沿用 Client 请求和中止机制，无新增连接 API。[原引用、拒绝和连接回收](../../../apps/app/lib/browseros/harness-thread-list.test.ts)已覆盖。
- 2026-12-20 PR-16 第三十三片记录目录和正文复用 Client 的请求与通知能力，无新增 Client API。[代次、只读和容量检查](../../../apps/app/lib/browseros/harness-thread-list.test.ts)

- 2026-12-20 PR-16 第三十二片记录通用 Client 接入签名历史观察的调用边界，无新增 Client API。[换票和恢复](../../../apps/app/lib/browseros/harness-thread-list.test.ts)

- 2026-12-20 PR-16 第三十一片增加按需单页读取，与完整窗口共用同一连接及范围校验。[单页、完整窗口与取消](tests/thread-reads.test.ts)
- 2026-12-06 新增授予通知分流测试，核对同一连接收到空提示后可继续查询授权。 [Client 测试](tests/client.test.ts)

- 2026-12-05 接入异步 WebSocket 工厂和 Host 身份校验。扩展在每次显式连接与重连前取新票。

- 2026-11-26 核对两个固定上游、现有协议、服务端和 SQLite 联调夹具，记录首批 TS 文件、复用处置与验收顺序。当前交付为规划，运行验证留待实现。
- 2026-11-26 实现 WebSocket 传输入口，直接复用 protocol 分片解码器。连接收发与清理按浏览器 WebSocket 接口实现。DeepSeek 的浏览器只读流和 Codex 的 Rust 压缩传输用作源码对照。通过包级 TypeScript 和真实 Bun WebSocket 传输测试。 [传输测试](tests/websocket.test.ts)
- 2026-11-26 实现单连接 RPC 请求分派，复用协议校验表并适配 DeepSeek SDK 的等待表生命周期。Codex `remote.rs` 的 Rust 请求分发作为行为对照。 [请求测试](tests/requests.test.ts)
- 2026-11-26 接通正式 Client 的握手、业务调用和显式重连。参考 Codex `initialize_remote_connection` 的确认顺序与 DeepSeek `ConnectionController` 的代际防护，使用本项目的协议、传输和请求层实现。 [握手测试](tests/client.test.ts)
- 2026-11-26 接通 Thread、Turn 快照和固定窗口历史、事件读取。直接复用本项目校验器及 RPC 请求层。Codex `thread/items/list` 提供按项游标与方向，DeepSeek `Session.loadOlder` 以 `beforeSeq` 向前读取 UI 窗口。两处作为行为对照，固定窗口的跨页核对按 Harness 契约实现。 [读取测试](tests/thread-reads.test.ts)
- 2026-11-26 实现事件游标，复用持久事件、游标和固定窗口 Schema。DeepSeek 的 `Session.appendLive` 与 `ProjectionValueStore.apply` 按 seq 丢弃旧项，Codex `Thread.runStreamedInternal` 顺序交付 CLI 事件。两处作为行为对照，本项目增加事实身份和内容核对，并等待消费者确认。 [游标测试](tests/event-cursor.test.ts)
- 2026-11-26 接通 Thread 订阅与重连恢复，复用已有 RPC 同步确认、事件游标和固定历史读取。DeepSeek `SessionManager` 和 `ConnectionController` 的 mux 重同步，以及 Codex `remote.rs` 的事件队列作为行为对照。Harness 按本项目的订阅凭据、身份和已应用游标接续。 [订阅测试](tests/thread-subscriptions.test.ts) · [真实联调](../storage/tests/integration/native-loop-sqlite.test.ts)
- 2026-11-26 修复同一消费函数换绑时旧回调与新回补重复应用增量的问题。复用现有事件游标和串行消费队列。DeepSeek `Session.appendLive` 的重叠投递处理和 Codex `remote.rs` 的握手缓冲作为行为对照，事实身份及回调确认沿用本项目实现。 [换绑回归](tests/thread-subscriptions.test.ts)
- 2026-11-26 将重连时的订阅 RPC 错误记录在对应 Thread 的句柄上。复用 Client 已有的 `JsonRpcResponseError`。Codex `remote.rs` 区分单请求失败与连接失败，DeepSeek `SessionManager` 独立发起各会话重同步，两处作为行为对照。 [多 Thread 恢复测试](tests/client.test.ts)
- 2026-11-26 修复已退订回调的迟到失败导致同一连接断开的问题。错误处理复用事件队列已有的绑定身份和连接信号检查。DeepSeek `ConnectionController` 在回调后重查连接代际，Codex `remote.rs` 通过 Rust 通道转交通知，两处作为行为对照。本项目在 Thread 绑定层核对异步应用失败的归属。 [订阅测试](tests/thread-subscriptions.test.ts)
- 2026-11-26 支持恢复途中退订，复用本项目的精确退订 RPC 与历史读取取消。参考 Codex `session_lifecycle.rs` 清理迟到的 Thread 启动结果和 DeepSeek `Session.resync()` 失效旧窗口请求。Codex 以 Thread ID 取消，DeepSeek 使用会话窗口代际，本项目以当前连接签发的订阅 ID 释放迟到绑定。 [重连退订测试](tests/thread-subscriptions.test.ts)
- 2026-11-26 修复摘要计算期间失效的绑定仍启动消费者的问题。将事件队列已有的绑定检查复用于摘要完成后的交付点。DeepSeek `ConnectionController.isGenerationActive` 与 `Session.doOpen` 在发布前重查代际，Codex `remote.rs` 用 Rust 通道转交通知。两处作为行为对照，Harness 在事件游标调用消费者前核对当前绑定。 [关闭期间的摘要回归](tests/client.test.ts)
- 2026-11-26 修复历史安装回调等待 `connect()` 的循环依赖。复用 Client 已发布的握手快照。DeepSeek `ConnectionController` 先发布就绪状态，再由 `SessionManager` 发起会话重同步。Codex `remote.rs` 在握手成功后打开 Rust 事件通道。两处作为行为对照，Harness 继续让 `reconnect()` 等待订阅恢复。 [历史安装回调测试](tests/client.test.ts)
- 2026-11-26 按握手公布的字节上限校验完整上行 JSON。复用 Host 已声明的传输能力与 Client 单请求发送失败清理，沿用协议分片的 UTF-8 计量。Codex `remote_websocket.rs` 对压缩帧按握手头分片，DeepSeek `rpc.ts` 通过 HTTP 发送 JSON，两处作为传输行为对照。 [上行大小回归](tests/client.test.ts)
- 2026-11-26 修复重叠稀疏窗口回放。复用协议的完整窗口校验和现有事实核对，从已确认游标接续窗口里的新事实。DeepSeek `Session.appendLive` 按尾部序号跳过重叠，Codex `Thread.runStreamedInternal` 顺序交付 CLI 事件，两处作为行为对照。Harness 保留固定窗口水位及事实身份和内容核对。 [重叠窗口回归](tests/event-cursor.test.ts)
