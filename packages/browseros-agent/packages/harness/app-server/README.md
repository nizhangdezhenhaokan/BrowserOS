# Harness App Server

## 可信 Browser 只读提纲

[RPC 分发](src/rpc/dispatch-request.ts)把新只读方法 `browser/turn/outline/read` 路由到受权原任务读取器。对未交付结果再次检查有效性。`plugins/settings/read` 传递显式提取选项，旧端仍用空参数对象。结果撤回复用可释放的原委派观察，不增加订阅或连接限额。

## Client 插件与原专家展示绑定

[原服务路由](src/rpc/dispatch-request.ts)在签名连接处理展示目录和绑定，复用服务变更与原专家任务失效提示。发送前重验原投影，不占第三个订阅名额。

## 可信插件目录与 Host 启停

[请求分派](src/rpc/dispatch-request.ts)沿用原目录交付前核权。在有受管目录时旧插件快照也检查当前授权、发布代与快照内容。已有独立只读装配仍可通过原 Runtime 查询。设置变化借用现有服务目录观察，设置写入只响应显式请求。

`@browseros/harness-app-server/server` 接收 Host 认证过的连接，使用 Harness JSON-RPC 协议调用 Core 和记账审批。传输只需要按序发送一条消息，并在队列无法接纳时报告失败。

| 实现顺序 | 文件 | 职责 |
| --- | --- | --- |
| 1 | [server.ts](src/server.ts) | 连接内的 `initialize` 和 `initialized` 状态、可信身份、请求容量、请求与连接收尾 |
| 2 | [dispatch-request.ts](src/rpc/dispatch-request.ts) | 复用协议表校验完整请求和响应并保留请求 ID，调用 Core 或 Boot，映射结构化错误 |
| 3 | [Core 事件服务](../core/src/events/thread-events.ts) | 经授权读取 SQLite 固定窗口，按游标接续实时已提交事件 |
| 4 | [thread-subscriptions.ts](src/subscriptions/thread-subscriptions.ts) | 同一连接内的订阅水位、身份、替换、精确释放和断线排空 |
| 5 | [Bun WebSocket Host](../../../apps/server/src/harness/websocket.ts) | 检查 Origin、认证和容量，绑定 loopback 监听器，并与 Boot 一同关停 |

## 连接与方法

[agent/list](src/rpc/dispatch-request.ts) 只转交当前签名连接绑定的 `listAgents` 控制器，携带原 Caller、空参数和本次查询信号。普通连接及缺少实现的 Host 返回 `CAPABILITY_UNSUPPORTED`。目录换版或条目撤权时，首帧写出前以原 RPC ID 返回 `STALE_RESOURCE`。本次读取不建立订阅。

[agent/expert/skills/read](src/rpc/dispatch-request.ts) 沿用同一只读交付路径，向可选 `readExpertSkills` 控制器传递原专家 ID 与版本。无控制器时拒绝，排队期间换版、撤下或失去读取许可时替换为同一请求的过期错误。查询不占订阅名额，也不转发给任务执行器。

[agent/list/watch](src/subscriptions/agent-list-subscription.ts) 使用同一目录读权限，要求签名入口和订阅能力。核权前先占用一个共享名额，与 Thread、工作区授予和 Browser 委派合计受原连接上限约束。同一连接最多观察一批。仅发现中保留监听，[交付器](src/subscriptions/change-delivery.ts) 暂存回执写出前到达的结束提示，按序交付一次 `agent/list/changed`。交付完成、无需等待、读取被拒或断连均归还名额。回执和通知不携带 Card 内容，也不创建 Thread 事件。

[单次专家任务](src/rpc/dispatch-request.ts) 通过[可选控制器](src/server.ts)分派 `expert/turn/*`。正式产品仅给本代签名票据兑换的连接装配。能力、接纳核对和首次回执读取复用已有可取消的查询与交付检查。创建 Thread、接纳、审批和停止是独立命令。连接关闭不回放命令，也不取消已接纳的 Turn。未装配入口时报告能力不可用，沿用原连接、消息和订阅上限。

[原任务查询](src/rpc/dispatch-request.ts)复用同一签名控制器的可选方法。`expert/task/read` 只读已获授权的 Host 快照，交付前再次检查有效性。`expert/task/refresh` 单独核权并接纳一次只读工具执行。未配置查询时刷新不可用，首次回执仍由 `expert/turn/read` 提供。

[原任务取消](src/rpc/dispatch-request.ts)分为 `expert/task/cancel` 风险确认后接纳和 `expert/task/cancel/approval/respond` 原管理调用答复。两项均为可选的签名写命令，缺少控制器时返回能力不可用。只授予取消时 `expert/task/read` 仍可核对取消记录。接纳、决定和远端观察分别交付，失联后只能只读核对。沿用原连接容量，不创建额外订阅，不随断开撤销 Host 任务。

[agent/discovery/watch](src/subscriptions/agent-list-subscription.ts) 与旧目录观察共用同一名额和交付器。签名入口按当前批次返回快照，只有发现中会发送一次 `agent/discovery/changed`。面板再用 `agent/list` 读取获准的条目。`agent/discovery/refresh` 需要同一签名连接具备批次观察能力并安装独立[控制器](../../../apps/server/src/harness/native-expert-refresh.ts)。请求只传前驱批次，响应只含前驱与新批次。普通连接、无订阅能力及未配置的 Host 都不提供该操作。断开只撤销本连接的监听与待交付消息，已接纳的发现由 Host 持有。

[候选与注册](src/rpc/dispatch-request.ts)沿用[已协商批次观察的签名入口](src/server.ts)。`agent/expert/candidates/read` 和 `agent/expert/registration/read` 交付前复核身份与快照，失效时返回 `STALE_RESOURCE`。`agent/expert/register` 交给 Host 独立授权并验证，已接纳的批次在客户端断开后继续。未装配控制器、普通连接或缺少订阅能力时不开放这些方法。目录变化沿用 `agent/discovery/watch` 的配额和交付顺序。

[移除注册](src/rpc/dispatch-request.ts)在相同签名入口和订阅能力下通过可选的 `expertRegistration.removal` 处理。列表和回执只读，发出前再次核对可交付性。显式写入由 Host 保有，断连释放本连接，不重放写入。旧 Host 可继续提供目录、启停和注册。复用批次观察与原连接容量，未新增常驻订阅。

[配置换版](src/rpc/dispatch-request.ts)通过可选的 `expertRegistration.config` 接入签名连接，要求协商订阅能力。后继清单与原请求回执均在交付前再核验，显式换版才启动验证。客户端断开不停止 Host 正在处理的换版。沿用 `agent/discovery/watch`，不额外占用订阅位。未提供该服务时，已有目录和注册操作仍可独立使用。

[设置读取与启停](src/rpc/dispatch-request.ts)沿用同一签名连接。只有具备订阅能力、批次观察和相应控制器的连接可调用 `agent/expert/settings/read` 与 `agent/expert/enabled/set`。设置快照发出前复核交付资格，已变更的快照返回 `STALE_RESOURCE`。启停回执只说明原配置已提交，发现进度复用原观察，不增加常驻连接、订阅名额或事件类型。断开连接不会回滚 Host 已接纳的命令。

`workspace/read/result` 仅由绑定了固定工作区入口的连接分派。该结果到达传输写入队列后仍可撤回。首帧尚未发布且授权失效时，原请求 ID 收到 `STALE_RESOURCE`。

`workspace/read/grant/current` 沿用同一连接入口和首帧复核。当前授予或空值在队列中失效时，用原 RPC ID 报告 `STALE_RESOURCE`，由扩展发起新的查询。

授予观察可按 `{ releasable: true }` 启用，`workspace/read/grant/unwatch` 只释放本连接原 `watchId`。新旧实例切换等待发送和监听排空。原无参模式可重复启用，不允许无参请求接管有标识的实例。

[原专家任务观察](src/subscriptions/expert-turn-subscription.ts) 复用根订阅和两名额限制。写出定位回执前重核原版本，撤权时只发 `STALE_RESOURCE` 并归还名额。观察期间 `expert/turn/changed` 仅含实例和状态，`revoked` 后关闭。精确退订核对连接、原根、接纳水位和观察实例。

签名连接可启用 `workspace/read/grant/watch`，计入连接订阅额度。启用回执进入原发送序列，随后交付待发提示。每条连接最多发送一条在途提示，期间变化合并，关闭连接即解绑。 [连接监听](src/subscriptions/workspace-grant-subscription.ts)

Windows Native Host 为已兑换签名票的工作区连接提供专用事件入口。授予监听、工作区 Thread、Browser 委派和专家目录观察共享原有两个订阅名额，每一类至多一个。仅使用工作区时，授予与 Thread 可按任意顺序启用。Thread 订阅复用原连接的水位、响应先行、精确退订及退出排空。 [连接配额](src/server.ts) · [Thread 订阅](src/subscriptions/thread-subscriptions.ts)

Driver 描述由 Boot 的实际注册结果提供，`initialize` 和 `capabilities/read` 返回同一快照。平台审批随 Boot 服务单独装配。

Host 认证后为每条连接分配 `connectionId`，绑定 `profileId` 和 `subjectId`。App Server 按 `initialize` → 成功响应 → `initialized` 开放业务方法。客户端信息作为自报元数据。重复握手和握手之前的请求返回 `INVALID_REQUEST`。未知方法、无效参数、Core 业务拒绝及内部异常使用现有协议错误。

`model/list` 调用 Boot 的可选只读服务，传递原 Caller 和查询取消信号，按公共目录 Schema 校验结果。缺少服务时返回 `CAPABILITY_UNSUPPORTED`。

`workspace/read/thread/create`、`workspace/read/start` 和 `workspace/read/admission` 使用宿主借给该已认证连接的固定工作区读取入口。没有该入口时返回 `CAPABILITY_UNSUPPORTED`。原回执查询和状态读取使用连接取消信号。产品签名扩展的 `turn/read` 和 `turn/interrupt` 通过同一入口校验专用 Thread 和确切 Turn，接纳和中断的所有权继续由 Boot 管理。

`browser/turn/thread/create` 和 `browser/turn/start` 使用已初始化签名连接上的固定入口，返回原 Thread 创建结果和 Turn 接纳凭据。Host 负责接纳和结算。RPC 回执只发送给原连接，断线释放本次等待。 [连接分派](src/rpc/dispatch-request.ts)

`browser/turn/admission` 仅转交已绑定的 `BrowserTurnControl.readAdmission`，附带当前连接的取消信号。缺少该能力时返回 `CAPABILITY_UNSUPPORTED`。成功报文严格校验原接纳回执或显式空值。连接关闭只停止本次等待。此路径不调用 `turn/start` 或 Browser 提交入口。

`browser/turn/interrupt` 只交给该签名连接的 `BrowserTurnControl.interrupt`。没有绑定时返回 `CAPABILITY_UNSUPPORTED`，不能改调通用或工作区入口。它与 `turn/interrupt` 共用每连接一个取消名额，普通请求队列饱和时仍可处理。连接断开只结束回执交付，Host 继续监督已经接手的执行。 [连接调度](src/server.ts) · [请求分派](src/rpc/dispatch-request.ts)

`browser/turn/approval/read` 也使用 Host 绑定的签名入口，传递连接的取消信号。首帧发布前若原 Tab 已撤权，单写入者在同一 RPC ID 下交付原 Turn 快照和空审批。 [连接分派](src/rpc/dispatch-request.ts)

签名 Browser 连接使用同一个 `approval/respond` wire 方法，由 Host 借出的固定入口核对原审批和一次性批准。答复一旦进入 Host，连接关闭只结束回执等待，原账本负责结算。 [连接分派](src/rpc/dispatch-request.ts)

签名 Browser 连接用 `browser/turn/approval/receipt/read` 核对原审批。连接取消信号只作用于本次只读查询。读结果走既有的 RPC 回执写入顺序。 [连接分派](src/rpc/dispatch-request.ts)

签名连接的 `browser/turn/delegation/read` 只调用 `BrowserTurnControl.readDelegation`。原根目标由严格协议校验，断线信号仅中止本次读取。未绑定时返回 `CAPABILITY_UNSUPPORTED`，禁止回退到通用或工作区读取。这个普通请求不占用取消控制名额。 [分派](src/rpc/dispatch-request.ts) · [断开与迟到响应](tests/server.test.ts)

`thread/turn/locate` 只调用本签名连接借出的定位器，未装配返回能力缺失。它不调用工作区或通用控制器。

[`thread/turn/read` 分发](src/rpc/dispatch-request.ts)仅调用已注入的 `readThreadTurn`，沿用连接 Caller、请求期限和关闭信号。缺少此服务时返回 `CAPABILITY_UNSUPPORTED`。它与工作区 `turn/read` 的可见性和返回类型独立，不增加订阅或打开事件流。

[签名目录观察](src/subscriptions/thread-list-subscription.ts)通过 `thread/list/watch` 占用同一连接上的一个订阅名额。每连接只允许一项已挂接或挂接中的目录。复用 [createRootSubscription](src/subscriptions/root-subscription.ts) 和 [createChangeDelivery](src/subscriptions/change-delivery.ts)，回执成功交付后才推送 `thread/list/changed`。在途变化合并，`unavailable` 终止该绑定并归还容量。交付失败关闭连接，断开排空监听。没有注入观察入口的连接返回 `CAPABILITY_UNSUPPORTED`，不回退到通用事件。签名面板切换到正文前会主动交还目录连接。

`history/watch` 只使用已协商订阅能力且由签名入口注入的 [watchHistory](src/subscriptions/thread-history-subscription.ts)。[共用根订阅](src/subscriptions/root-subscription.ts)在异步授权前预占一个名额，与通用事件、Browser 委派、专家和工作区共用上限。重复绑定和超额均返回 `HOST_UNAVAILABLE`，不能借新请求替换目标。缺少入口时返回 `CAPABILITY_UNSUPPORTED`。

先写入 `watching` 回执，排队期间合并 `history/changed`，通知只含 `changed` 或 `unavailable`。失效提示送达后归还名额，断线排空在途核对、发送及迟到句柄。监听器不转交 `thread/event`，也不接管审批、停止或任务执行。

[根观察](src/subscriptions/root-subscription.ts) 对可释放请求记录本连接的原目标和独立实例。`browser/turn/delegation/unwatch` 只归还精确命中的本连接观察，同时等待发送队列和 Host 句柄关闭。已结束、跨连接和过期请求均不影响新绑定。Boot 收到的仍是三字段原接纳。

`browser/turn/delegation/watch` 还要求当前连接支持订阅并绑定 `BrowserTurnControl.watchDelegation`。[委派订阅](src/subscriptions/browser-turn-delegation-subscription.ts)在异步核验前占位。同一连接不能借第二个请求更换目标，重复或超额返回 `HOST_UNAVAILABLE`。原根已结束时只回复 `ended` 并归还名额。

[共用通知发送逻辑](src/subscriptions/change-delivery.ts)先写启用回执，发送受阻期间只保留最新提示。`browser/turn/delegation/changed` 只允许 `watching` 或 `ended`。发送结束提示后归还名额。校验失败、授权失效或写入失败时关闭连接，排空通知、在途请求和迟到句柄。该观察不申请通用 Thread 事件订阅，不占用审批或停止控制的保留名额。

签名 Browser 连接通过 Host 绑定的 `browser/turn/result/read` 查询原根摘要。分派复用原 RPC 取消信号及响应写入路径。 [连接分派](src/rpc/dispatch-request.ts)

已接通 `health/ping`、`capabilities/read`、Thread 创建、快照和列表、Turn 接纳、快照和中断、公共 Item 历史、固定事件页、连接订阅和审批答复。`thread/resume` 可接入独立的资源恢复实现，当前 Core 装配会返回 `CAPABILITY_UNSUPPORTED`。重连通过 `thread/read`、`history/read`、`events/read` 和 `thread/subscribe` 恢复读取。审批提示走持久 `approval/requested` 事件，决定由 Boot 交给真实账本提交。

## 普通文本的签名入口

[连接装配](src/server.ts)按已认证 Peer 注入可选 `chatTurn`。[请求分派](src/rpc/dispatch-request.ts)分别调用 `chat/turn/thread/create`、`chat/turn/start` 和 `chat/turn/admission` 的控制器。未装配时返回 `CAPABILITY_UNSUPPORTED`。签名调用方不能借此使用 `thread/create`、`turn/start` 或任何通用工具权限。已有历史观察连接承担提交和只读核对，不分配新连接与订阅名额。成功回执只证明接纳，不能推断执行完成。

## 事件与生命周期

订阅成功响应进入发送顺序后才消费句柄。原绑定保留到替换准备成功。取消需要精确的 Thread 与订阅 ID。连接释放会取消准备与读取、销毁已移交的订阅并等待当前请求退出。单个流在 SQLite 中按页回补固定水位，追平后等待对应 Thread 的提交提示。发送按订阅等待传输确认。WebSocket 出现背压时等待 drain，关闭或发送失败时由客户端从最后应用的 seq 重连。

Host 使用 `createHostLifecycle()` 启动并关闭同一份 Core 和 SQLite。它要求配置精确的 Origin 白名单及从凭据解析可信主体的函数。独立入口见 [Server README](../../../apps/server/README.md#harness-websocket)。生产凭据与 Profile 绑定待产品装配提供。协议版本和事件格式均为 1，SQLite 使用现有迁移至 0009。

每条连接在普通 `maxPendingRequests` 之外为 `turn/interrupt` 和 `approval/respond` 各保留一个名额。两类请求沿用原身份、授权与重复请求 ID 检查。连接退出等待已进入的普通和控制 RPC。

## 复用依据

- 本地 Codex `67f0994b53` 的 `app-server/src/lib.rs`、`message_processor.rs`、`request_processors/initialize_processor.rs`、`connection_rpc_gate.rs`、`connection_cleanup.rs`、`thread_state.rs` 和 `transport.rs` 用于核对握手门禁、回复发送、连接清理和订阅归属。上游把这些能力接到 Rust、Tokio、进程级服务和 Codex 专属消息，本模块用既有 TypeScript 协议和 Core 组合实现同类生命周期。
- 本地 DeepSeek Harness `47f943859b` 的 `packages/sdk/server/src/server.ts` 和 `packages/sdk/protocol/src/transport.ts` 用于核对分派、传输入口以及外部 owner 的边界。上游服务器持有 Cordis 会话与模型装配，逐行传输会归一化参数并忽略坏帧。当前入口直接复用 Harness 严格 RPC 和应用 Schema、SQLite 的事件窗口、Core 门面、Boot 审批等待器及 Host 生命周期。

## 普通原生对话的模型与预设

`chatTurn` 只经正式签名入口提供 `preset/list`。`model/list` 沿用运行时查询。正式目录写出前重新核对当前授权结果，撤下或换版时替换过期响应。

## 原生技能查看与原文件授权

通过原有根订阅和变更交付将服务提示合并为每面板一份，计入连接配额。列表和正文在交付前再核权。关闭连接释放监听。

## 出站 MCP 目录和显式发现

按原连接逐次核查 MCP 读取或发现权限，交付队列复核快照版本。原生技能与出站 MCP 共用无数据服务提示。目录接纳回执不表示已发布。

## Jobs 任务中心

后台 RPC 使用 [现有分发](src/rpc/dispatch-request.ts) 与目录交付机制。一个任务中心只占一个后台观察名额。变更提示合并，断连释放，承载页负责重新核权和补读。副作用没有自动重试。

## 工作流执行与节点详情

工作流请求通过现有后台任务服务分发，`jobs/watch` 统一提示任务和可见运行变化。通知只使读取失效，不携带节点内容，不为每行建立订阅。

## 执行诊断、上下文与签名下载

[签名 Peer](src/server.ts)按连接持有检查接口，未装配时返回能力缺失。检查结果和分块必须经过原 RPC 的写出前核权。手动读取后台目录时也跟踪授权撤销，活动订阅优先使用不可用通知。释放下载不创建额外订阅或连接。

## 原执行驱动、配置和子委派

`readAgentExecution` 接收已认证连接和原目标，在独立路由上返回受控配置。未装配时走原能力缺失响应。请求复用当前连接，不占订阅。

## 变更记录

- 2026-12-22 PR-16 第五十五片 接入原提纲签名结果与交付复核。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-browser-page-outline)

- 2026-12-22 PR-16 第五十四片 连接展示控制，沿用服务目录通道。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-client-plugins)

- 2026-12-22 PR-16 第五十三片 保留旧快照路径，新增三种管理请求分派及过期交付保护。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-host-plugins)

- 2026-12-21 PR-16 第五十二片 增加检查与精确释放的分派，验证写出前失效及连接关闭。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-diagnostics)

- 2026-12-21 PR-16 第五十一片 复用现有订阅交付，接入工作流五项授权请求。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-workflow)

- 2026-12-21 PR-16 第五十片 纳入现有连接、订阅、在途和帧限制。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-jobs)

- 2026-12-21 PR-16 第四十九片 接线 `agent/execution/read` 并保留现有容量。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-agent-execution)

- 2026-12-21 PR-16 第四十八片 接线两项窄方法，沿用原容量。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-mcp-inventory)

- 2026-12-21 PR-16 第四十七片 复用订阅与交付门禁。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-skill-directory)

- 2026-12-21 PR-16 第四十六片 复用原只读投递边界核对组合。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-chat-presets)

- 2026-12-21 PR-16 第四十二片 复用签名操作类型及现有 RPC 和容量控制，接入空会话、纯文本与原接纳核对。 [阶段 B 验收](../../../GensideAI_Native_Harness_PR16_Stage_B_Acceptance.md)

- 2026-12-21 PR-16 第四十一片 按原接纳定位历史专家任务，分别核验首次回执、最近的有效查询和取消结算，复用受信任的本地结果视图。验证静态与 Cordis、签名双面板、两个 Renderer、撤权与断线重挂。历史操作没有新增外发。
- 2026-12-21 PR-16 第四十片 在原生目录或历史执行行核对工作区原读取，受控预览和显式停止均借用本页连接。静态和 Cordis 验证历史与授予观察共存、原授予撤销和替换、跨连接退订隔离。Windows 双签名页验证原结算、空文件、取消防重和丢包恢复。
- 2026-12-20 PR-16 第三十九片 从原生会话显式定位已离槽执行并核对网页摘要，已加载的助手正文只展示一次。定位、执行状态和原摘要独立授权。验证了 SQLite 连续任务、固定窗口、两页签名读取和重挂。
- 2026-12-20 PR-16 第三十八片 在目录或历史观察之外，按需使用本面板第二个名额观察原委派，收起后精确归还。应用协议 66 个请求、8 个通知。验证了旧 Host、两种装配、双面板反复换绑和断线补读。
- 2026-12-20 PR-16 第三十四片将八字段状态读取接入独立可选端口，保持工作区路由。[静态及 Cordis 产品测试](../storage/tests/integration/native-workspace-tool-task-sqlite.test.ts)已覆盖。
- 2026-12-20 PR-16 第三十三片将目录观察纳入现有订阅上限。已验证[回执顺序、压力合并、终止与释放](tests/server.test.ts)。

- 2026-12-20 PR-16 第三十二片接入签名历史订阅，共用根订阅占位和交付流程。[先回执、背压、失效与断线](tests/server.test.ts)

- 2026-12-20 PR-16 第二十八片增加原任务取消与审批路由，沿用短连接和写出前检查。[路由测试](tests/server.test.ts) · [受控 HTTPS 验证](../storage/tests/integration/native-expert-cancel-sqlite.test.ts)
- 2026-12-20 PR-16 第二十七片接入 1 项只读查询与 1 项显式接纳命令。[签名入口与交付前撤权](tests/server.test.ts) · [独立授权、掉线与防重](../storage/tests/integration/native-expert-task-sqlite.test.ts)
- 2026-12-20 PR-16 第二十六片接入签名专家任务的 3 项查询与 4 项命令。通过[静态与 Cordis 端到端测试](../storage/tests/integration/native-expert-turn-sqlite.test.ts)，核对普通连接拒绝、原目标绑定及掉线恢复。

- 2026-12-20 PR-16 第二十五片增加技能明细可选控制器。通过[缺少能力、目标透传和写出前失效测试](tests/server.test.ts)。

- 2026-12-20 PR-16 第二十四片增加后继、换版、原请求核对三项路由。通过[签名入口、只读交付与能力降级](tests/server.test.ts)。

- 2026-12-19 PR-16 第二十三片接入运行时注册列表、显式移除和只读核对。通过[签名门禁、能力缺失和迟到交付测试](tests/server.test.ts)。

- 2026-12-19 PR-16 第二十二片接入候选、注册与回执核对。通过[签名入口、控制器缺失、订阅能力与过期交付测试](tests/server.test.ts)。

- 2026-12-19 PR-16 第二十一片接入签名专家设置读写。通过[控制器缺失、订阅能力、排队失效与原请求分派测试](tests/server.test.ts)。

- 2026-12-19 PR-16 第二十片接入显式重新发现与单批观察，保持原目录只读入口。已验证[非签名拒绝、参数校验、共享名额和通知顺序](tests/server.test.ts)。

- 2026-12-19 PR-16 第十九片接入启动发现观察。已验证[普通连接和无订阅能力拒绝、重复观察、共享容量、回执先行、背压及断开清理](tests/server.test.ts)。

- 2026-12-19 PR-16 第十七片接入签名只读目录，沿用工作区的排队响应复核。已验证[普通连接拒绝、原参数及失效响应替换](tests/server.test.ts)。既有连接与订阅额度不变。
- 2026-12-18 PR-16 第十五片为委派和工作区授予共用通知发送流程。已验证[先回执后通知、背压、连接名额、异常提示与断开清理](tests/server.test.ts)。
- 2026-12-18 PR-16 第十四片增加签名 Browser 委派只读分派。沿用应用协议 1 和原连接生命周期。已验证额外子目标被拒绝、断开取消读取、迟到回复丢弃及[普通连接无此能力](../storage/tests/integration/native-browser-turn-control-sqlite.test.ts)。

- 2026-12-17 PR-16 第十三片接入签名原根取消，沿用既有取消成功响应和独立调度名额。 [缺少能力与并发测试](tests/server.test.ts) · [双装配验证](../storage/tests/integration/native-browser-turn-control-sqlite.test.ts)

- 2026-12-17 接入签名网页摘要原接纳查询。通过真实 WebSocket 和 SQLite 验证普通连接拒绝、换票核对、显式空回执及参数约束。 [集成测试](../storage/tests/integration/native-browser-turn-control-sqlite.test.ts)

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
