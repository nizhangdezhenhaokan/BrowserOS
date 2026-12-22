# @browseros/harness-protocol

## 可信 Browser 只读提纲

`plugins/settings/read` 显式传 `{browserTools:true}` 才能取得可选的 [BrowserReadSelection](src/app/browser-read.ts)。原空对象不增加提取字段。`browser/turn/start` 与 `browser/turn/admission` 允许绑定相同的 `extraction`，省略仍为网页摘要。`browser/turn/delegation/read` 仅在该用途返回 `purpose: "page_outline"`。可释放观察以 `observeResult: true` 订阅结果失效。新增 [browser/turn/outline/read](src/app/browser-turn.ts) 只认原根 `threadId`、`turnId` 与 `acceptedSeq`，返回空或版本 1 的候选、截断标志、父子水位和结算序号。候选至多 12 行，每项 128 个 Unicode 标量，文本 JSON 编码后最多 2,600 字节。

## Client 插件与原专家展示绑定

[展示契约](src/app/ui-contributions.ts)新增 `ui/contributions/read` 和 `ui/presentation/set`。目录 API 1，最多 6 个展示条目、2 个兼容专家，每专家至多 2 个绑定。当前固定清单为 3 项。`catalogRevision` 是本代专家发布修订，`revision` 是持久设置修订。变更与核对使用相同的严格命令类型，不接受模块地址。

## 可信插件目录与 Host 启停

[plugins.ts](src/app/plugins.ts) 保持 `plugins/snapshot` 的严格空参数、旧结果和工具过滤。`plugins/settings/read` 首次协商 API 1，返回至多 8 项本地声明、持久修订、Host 内发布修订、实例代与可用性。`plugins/enabled/set` 绑定原版本、作用面、配置哈希、预期修订、实例代和请求 ID。`plugins/mutation/read` 用完整原命令查回执，空值不判断失败。原 `service/catalog/changed` 仅提示重读。全局版本保持 1。

GensideAI Native Harness 的公共协议模块，负责定义 Client、Host、执行内核和 Chromium 原生能力网关之间交换的命令、结果、事件和可序列化数据。

本模块是 Harness 首先建设的一级模块。先明确协议，再由 `core-api` 定义进程内执行端口，随后由 `core`、领域服务、`app-server` 和 `client` 实现相应行为。实施依据见 [Native Harness 实施方案](../../../GensideAI_Native_Harness_Implementation_V1.md)第 8、15.1–15.2 和 16.1 节。

## 当前状态

- 目标包名：`@browseros/harness-protocol`。
- 模块路径：`BrowserOS/packages/browseros-agent/packages/harness/protocol/`。
- `src/rpc/types.ts` 已定义四个基础类型；`src/rpc/version.ts` 已定义 JSON-RPC 和 Harness 的版本常量及对应类型；`src/rpc/errors.ts` 已定义标准错误码、通用错误载荷和首期业务错误，均附简短中文注释。
- `src/rpc/messages.ts` 已定义请求、通知、成功响应、错误响应和消息联合类型，附简短中文注释。
- `src/rpc/schema.ts` 已完成消息与业务错误的运行时校验、JSON 文本解析；新增 [测试](tests/rpc/schema.test.ts)和 [JSON fixtures](tests/rpc/fixtures/messages.json)。
- `src/app/initialize.ts` 已定义初始化请求、成功结果、完整响应和 initialized 确认通知；`src/app/capabilities.ts` 已定义共享能力描述及 `capabilities/read` 查询请求、结果和成功响应。
- `src/app/health.ts` 已定义 `health/ping` 活性探测请求、结果、成功响应及校验。
- `src/app/common.ts` 已定义公共分页游标、参数、泛型结果和业务项目 Schema 工厂。
- `src/app/thread.ts` 定义线程元数据、来源、快照、创建、读取、列表、目录观察和恢复方法，以及目录变化提示。
- `src/app/turn.ts` 已定义执行状态、文本输入、预算限制、错误摘要、执行快照，以及启动、完整查询、根会话状态读取和中断四种方法的类型与校验。
- `src/app/approval.ts` 已定义一次性决定、待决审批数据及 `approval/respond` 的请求、提交凭据、完整 RPC 类型与校验。
- `src/app/item.ts` 已定义七类公共展示载荷、工具/审批状态、本地委派引用及 ThreadItem 投影校验。
- `src/app/event-stream.ts` 已定义固定窗口事件读取、当前连接订阅/取消订阅和 `thread/event` 通知的类型与校验。
- `src/app/history.ts` 定义固定边界的 `history/read`、签名只读观察 `history/watch` 和失效提示 `history/changed`。
- [agent/list](src/app/agent.ts) 显式传 `{}`，只读签名连接绑定的 Profile。结果给出已装配的内置根入口、`catalogRevision` 和最多 16 名可见专家。可选的 `expertTextTasks: true` 仅表明 Host 已装配签名文本任务入口，具体专家仍需另查执行权限。未装配时省略字段，兼容严格校验旧格式的客户端。启用后需使用能识别新字段的客户端。每个专家包含本地 `expertId`、`expertRevision`、名称、说明、至多 8 个技能名、协议绑定和流式标志。目录修订号为 0 时专家列表必须为空。拒绝重复 ID、内部 Browser 子委派、路由、凭据及额外字段。 [请求与结果样例](tests/app/fixtures/agent.json)
- [agent/expert/skills/read](src/app/agent.ts) 只接收原目录项的 `expertId`、`expertRevision`。成功结果回显两者，包含正整数 `catalogRevision` 和顺序不变的 `skills`。最多 8 项，每项只含 `name`、`description`、`tags`，名称与说明上限分别为 80、160，每项最多 8 个长度不超过 32 的标签。允许同名和重复标签。请求和响应拒绝其他字段，不能指定 Profile、路由、凭据、技能调用或 UI 组件。旧版引用不可用时返回 `STALE_RESOURCE`。 [协议样例](tests/app/fixtures/agent.json) · [边界测试](tests/app/agent.test.ts)
- [普通原生对话](src/app/chat-turn.ts) 分开新建空会话、提交文本和只读核对。三个方法单独授权，不开放通用 `turn/start`。
- [单次专家文本任务](src/app/expert-turn.ts) 由签名调用方先按 `expertId` 和 `expertRevision` 查询执行能力，再创建专用 Thread。`start` 提交 `threadId`、`clientRequestId`、原专家引用和未裁剪的非空 `text`。拒绝孤立代理项、UTF-8 超过 4096 字节或 JSON 字符串超过 6144 字节的原文。身份、路由、模型、工具和凭据不由客户端传入。
- `expert/turn/watch` 仅接收原根 `threadId`、`turnId`、`acceptedSeq`。成功给出 `watchId` 和 Host 核验的 `ExpertTurnTarget`，不含原正文、端点、内部管理线程或审计。`expert/turn/changed` 只含实例和 `changed` 或 `revoked`。提示不能证明远端执行进展。`expert/turn/unwatch` 按原三元组和实例释放，返回 `unsubscribed` 或 `not_found`。旧端缺少方法时不降级为根据历史猜测原请求。

- `expert/turn/admission` 用原文 UTF-8 的 SHA-256 小写十六进制 `textDigest` 代替原文。`receipt: null` 仅指本次未查到。`read`、`interrupt` 和 `approval/respond` 还要求原 `turnId`、`acceptedSeq`。审批另带 `approvalId`、`invocationId` 和 `approve_once` 或 `reject`。核对只读，停止仅针对本地执行。
- `ExpertTurnView` 回显原目标和已读水位，按 [canRecordApproval](src/app/approval.ts) 和审批事务的共同规则，仅在 `running` 或 `waiting_approval` 且原审批仍待答复时返回原文。批准后可带首次回执。`message` 与 `task` 均标记 `external-agent-data`，协议最多接受 2048 个 UTF-16 代码单元。A2A Client 隐去已知识别信息后最多保留 1024 个 Unicode 码点。`task` 另带本地句柄和首次观察状态。`unconfirmed` 表示可能已发送。审批决定、远端状态和 Host 的 Turn 终态分别核对。 [样例](tests/app/fixtures/expert-turn.ts) · [边界测试](tests/app/expert-turn.test.ts)
- [expert/task/read](src/app/expert-task.ts) 只读 Host 已有快照。请求为原 `ExpertTurnTarget` 加首次回执的本地 `taskId`，不接收远端标识、路由或凭据。`version` 为最近一次查询的接纳序号，0 表示尚未查询。`observedVersion` 和 `latest` 只表示最近一次成功观察，没有时分别为 0 和 `null`。查询阶段为 `initial`、`refreshing`、`updated` 或 `failed`。查询中和失败时允许保留此前成功值，只有 `updated` 允许两个版本相同且为正数。远端失败状态也是有效观察。
- 启用取消时，`expert/task/read` 另给出 `cancellation.canRefresh` 和最近一次取消的 `receipt`。未接纳过取消时回执为空。仅授权取消也可读取本地快照，此时没有 GetTask 执行权。未开启取消时省略整个字段，保留原响应。开启前需更新使用严格 Schema 的客户端。
- `expert/task/cancel` 需原任务目标、`expectedVersion` 和显式风险确认 `confirmed: true`。返回的 `version` 只证明管理执行已接纳。取消与查询共用一条管理线程，调用 [expertTaskVersion](src/app/expert-task.ts) 取两种接纳序号的最大值作为下次比较版本，初值为 0。
- `expert/task/cancel/approval/respond` 在原目标外另带取消接纳 `version` 和 `approval`。后者包含管理 Thread、Turn、审批和调用四项身份，仅接受 `approve_once` 或 `reject`。返回原决定的持久凭据。
- 取消回执独立保存管理执行状态、待审批、决定或审批关闭身份。`active` 表示管理尚在运行，`not-dispatched` 表示未派发，`unconfirmed` 表示可能已外发且结果未确认，只有 `settled` 携带已核验的 `observation`。本地停止、接纳、批准与调用结算均不能单独证明远端已取消。[expertTaskState](src/app/expert-task.ts) 按接纳顺序选取有证据的远端状态，保留首次回执和最近成功的查询正文。
- [sameExpertTaskTarget](src/app/expert-task.ts) 比较原专家 ID、专家版本、Thread、Turn、请求键、原文摘要、接纳序号和本地任务句柄。签名扩展与 [Client UI 的只读结果](../client-ui/src/store/expert-result.ts) 共用这一比较。Task 的查询与取消观察在同一管理线程按版本排序，首次回执的 `throughSeq` 单独标记。Renderer key、组件和文本展示 Schema 由 Client 本地持有，不加入签名报文。原外部文本上限、来源、审批校验及严格对象契约不变。
- `expert/task/refresh` 另传 `expectedVersion`。只在独立授权下接纳一次 GetTask，回显目标、比较版本和更新的接纳序号。接纳后须另读实际查询结果。版本、首次回执、原本地执行终态和远端状态各有独立含义。[样例](tests/app/fixtures/expert-task.ts) · [边界测试](tests/app/expert-task.test.ts)
- [agent/list/watch](src/app/agent.ts) 同样只接收 `{}`。回执中 `inactive` 表示未启用启动发现且没有已发布目录，`discovering` 表示本代仍在发现，`failed` 表示本批失败，三者的 `catalogRevision` 均为 0。`ready` 必须携带正安全整数版本。仅 `discovering` 保持观察，随后由 Host 发送一次 `agent/list/changed`，只含 `ready` 或 `failed` 和相应版本。通知不含专家、身份或错误正文。Client 在同一连接上用 `agent/list` 重新核权，断开后重新观察并读取快照。
- [agent/discovery/watch](src/app/agent.ts) 只接收 `{}`，查询并按需观察当前批次。返回 Host 签发的 `discoveryId`、`previousDiscoveryId`、`status` 与 `catalogRevision`。只有首批前驱为 `null`。`discovering` 时监听一次 `agent/discovery/changed`，提示必须与原批及前驱一致。`ready` 返回正版本，`failed` 保留上一次成功版本或 0。已有可读目录时，旧 `agent/list/watch` 继续返回该版 `ready`。
- [agent/discovery/refresh](src/app/agent.ts) 只接受 `{ afterDiscoveryId }`。独立授权后，已结束批次可创建一个后继。同前驱请求返回同一对 UUID v4，回执只表示接纳。未知前驱、已跨多批或试图以在途批次发起下一批均被拒绝。断线后只观察和读目录，核对原身份、前驱和已知回执。目录内容未变时可成功换批而保持原版本。[严格样例](tests/app/fixtures/agent.json)
- [agent/expert/settings/read](src/app/agent.ts) 以 `{}` 读取当前签名主体获准管理的配置。响应为 `{ discoveryId, items }`，含 1 至 16 个唯一的 `expertId`，每项携带可信配置版本 `configRevision`、启停版本 `revision` 和 `enabled`。版本 0 表示未改动且默认启用。已禁用和发现失败的配置仍可管理，能力与可用性只从同批次的 `agent/list` 核对。
- [agent/expert/enabled/set](src/app/agent.ts) 显式提交 `{ expertId, configRevision, expectedRevision, afterDiscoveryId, enabled }`。成功回执含新行的四个字段和前后两个不同的批次 ID。启用还需重新发现授权。回执只确认设置已持久化，发现失败可显式重试。两项方法都不接收 Profile、地址、凭据或 Card。应用协议保持版本 1，旧 Host 可按能力不支持处理。[严格样例与拒绝项](tests/app/agent.test.ts)
- [agent/expert/candidates/read](src/app/agent.ts) 只接收 `{}`，返回 `{ discoveryId, discovering, items }`。候选为当前 Profile 已授权且可注册的 0 至 16 个唯一专家，每项只有 `expertId` 与 `configRevision`。未注册的候选不进入启停列表或普通目录。
- [agent/expert/register](src/app/agent.ts) 只接收 `{ requestId, expertId, configRevision, afterDiscoveryId }`。请求 ID 和原批次为 UUID v4。成功返回原请求 ID、专家 ID、配置版本以及前驱 `previousDiscoveryId` 与不同的后继 `discoveryId`。注册回执确认持久化，当前可用性仍以签名目录为准。
- [agent/expert/registration/read](src/app/agent.ts) 使用相同四个原始参数，只读返回 `{ receipt }`。空回执表示尚未查到，不能据此重放注册。上述方法都不接收 Profile、端点、凭据或任意 Card。目录复用原批次通知，旧 Host 沿用能力降级。[注册样例](tests/app/fixtures/agent.json)
- [agent/expert/registration/list](src/app/agent.ts) 接收 `{}`，返回当前批次 `discoveryId` 和 0 至 16 项运行时注册。每项只有 `expertId`、`configRevision` 和原注册回执的 `discoveryId`（记作 `registrationId`）。包含禁用项，排除预置项。专家 ID 和注册 ID 各自唯一。
- [agent/expert/unregister](src/app/agent.ts) 要求上述三项及启停版本 `expectedRevision`、当前批次 `afterDiscoveryId` 和新请求 `requestId`。移除回执保留原注册三项、启停版本和请求 ID，将原批次记为 `previousDiscoveryId`，返回新的 `discoveryId`。新批次与原批次、原注册均不同。
- [agent/expert/unregistration/read](src/app/agent.ts) 用完全相同的六个参数只读核对，返回 `{ receipt }`。空值不能证明移除，也不能触发自动重发。同名重新注册后，旧注册和移除回执只证明各自的历史操作。[严格样例](tests/app/fixtures/agent.json)
- [agent/expert/config/candidates/read](src/app/agent.ts) 接收 `{}`，返回当前 `discoveryId` 和最多 16 项已有注册的直接后继。每项只含 `expertId`、`registrationId`、`configRevision` 和 `targetConfigRevision`。原版本与目标版本须不同，专家 ID 和注册 ID 各自唯一。
- [agent/expert/config/change](src/app/agent.ts) 要求上述四项、原启停版本 `expectedRevision`、当前批次 `afterDiscoveryId` 及新请求键 `requestId`。回执保留原绑定，将前驱记为 `previousDiscoveryId`，带回不同于前驱及原注册的 `discoveryId`。变更配置不替换原注册 ID。
- [agent/expert/config/change/read](src/app/agent.ts) 用同一组七项参数只读核对 `{ receipt }`。`null` 表示暂未查到，历史回执不代表当前配置。三项方法均不接收端点、Profile、凭据或 Agent Card。沿用原发现通知和订阅容量。[严格样例](tests/app/fixtures/agent.json)
- `src/app/model.ts` 定义 `model/list`。请求显式传 `{}`，结果只含 `catalogRevision` 与最多 128 个模型。每项包含 `providerId`、`providerRevision`、`modelId`、`displayName` 和 `capabilities`。能力包含上下文与输出 token 容量、工具调用和推理标记。版本 0 表示尚未发布，Profile 和主体由认证连接确定。 [公开 Schema](src/app/model.ts) · [wire 样例](tests/app/fixtures/model.json)
- `src/app/methods.ts` 已建立 102 个请求和 11 个通知的类型映射、完整消息联合及通知方向类型。
- `src/app/schema.ts` 已汇总完整请求/成功响应校验表、分方向通知校验、按方法选择的响应工厂和请求文本解析；首轮 app 文件均已补齐，真实分发/授权/传输后续实现。
- 已复核 app 的 12 个文件，修复 6 处单条记录/列表页一致性缺口，并新增 25 项审计回归；具体修复与仍待实现的运行时安全约束见下文“app 目录完整性复核”。
- `src/events/envelope.ts` 已定义事件格式版本、Thread 序号/读取边界、UTC 时间、公共元数据及具名事件 Schema 工厂。
- `src/events/lifecycle.ts` 已定义 15 种核心持久事件、具体 DTO/关联/序号校验和封闭的已知事件联合；实际控制器、投影及广播后续实现。
- 已复核 events 与 app 的 DTO、身份关联、序号和版本处理，修复创建序号占用、子结算边界和文本结束位置溢出，并新增 67 项跨入口审计回归；见下文“events 目录一致性复核”。
- `package.json` 与 `tsconfig.json` 已配置，包使用 Zod `4.5.2`，提供五个 `./rpc/*`、十三个 `./app/*`、`./events/envelope` 和 `./events/lifecycle` 子入口，以及独立 test/typecheck 命令。
- [根 package.json](../../../package.json)已将 `packages/harness/*` 纳入 workspace，并同步 [bun.lock](../../../bun.lock)；已通过 workspace 脚本和包名子入口验证实际发现与运行。
- 本 README 中未标明已实现的协议结构、首轮范围和完成标准属于建设计划，不表示相关能力已经实现或验收。

## 维护约定

**以后对本模块的每次修改或新增内容，都必须在同一次变更中更新本 README。**

更新要求：

1. 更新与实际变更对应的正文，包括目录、公共导出、方法、事件、字段、错误、依赖、版本或行为说明，使正文始终反映当前状态。
2. 在文末“变更记录”追加记录，至少包含日期、修改或新增内容、协议兼容性影响，以及实际执行的验证或未验证事项。
3. 涉及 wire 字段、方法、事件或错误语义时，说明新增、修改或移除的具体内容，并同步维护 Schema 与 fixtures。
4. 引入新的源码参考时，补充参考文件、借鉴内容以及与 GensideAI 设计的差异。
5. 计划内容与已实现内容分别标明；只有具备实现和验证证据后，才更新为已完成。
6. 新增或修改代码时，为涉及的类型、接口、函数和关键逻辑补充或同步简短中文注释，说明用途或必要约束，保持简单易懂。

## 模块职责与依赖边界

本模块承载：

- JSON-RPC 请求、成功响应、错误响应和通知格式。
- 协议版本、初始化和能力协商的数据定义。
- Thread、Turn、Item 的公共 DTO，以及启动、中断、查询等方法的参数与结果。
- 持久事件 envelope、事件载荷、读取和订阅游标。
- 审批与交互所需的公共数据，以及后续领域定义、贡献描述、artifact 和 native 协议。
- 对跨进程输入进行校验所需的运行时 Schema，以及序列化和兼容性 fixtures。

本模块保持可序列化数据与运行时 Schema 的边界，不依赖 Core 实现、模型 SDK、数据库、React、Hono 或 Cordis。WebSocket upgrade、stdio 读写、网络连接、请求分发、执行状态机和业务授权由各自的实现模块负责。

`core-api` 承载 `RuntimeFacade`、`ExecutionContext`、`ExecutionDriver`、持久化和模型等进程内端口。跨进程传输使用本模块 DTO，不直接传递 Driver、Context、AbortSignal、React 组件或可执行函数。

## 已有实现

### `src/rpc/types.ts`

当前通过 `./rpc/types` 子入口导出以下基础类型：

| 类型 | 用途 |
| --- | --- |
| `JsonPrimitive` | JSON 基础值：string、number、boolean、null |
| `JsonValue` | 递归表示 JSON 基础值、对象和数组 |
| `JsonObject` | 属性值为 `JsonValue` 的字符串键对象 |
| `JsonRpcId` | 用于匹配请求与响应的 string 或 number 标识 |

这些声明只提供静态类型。有限数字、JSON 值及 RPC ID 的安全整数等运行时约束已由 `schema.ts` 实现。

### `src/rpc/version.ts`

当前在源文件中导出以下版本常量和类型：

| 导出 | 值或类型 | 用途 |
| --- | --- | --- |
| `JSON_RPC_VERSION` | 字符串字面量 `"2.0"` | RPC 消息中的 `jsonrpc` 字段 |
| `JsonRpcVersion` | `typeof JSON_RPC_VERSION` | 保持消息格式版本的静态类型一致 |
| `HARNESS_PROTOCOL_VERSION` | 数字字面量 `1` | 初始化时协商的 Harness 应用协议版本 |
| `HarnessProtocolVersion` | `typeof HARNESS_PROTOCOL_VERSION` | 表示当前支持的 Harness 协议版本 |

Harness 应用协议首版采用数字 `1`，这是 GensideAI 自定义的版本选择；首期仅支持精确匹配，不推断其他版本兼容。`app/initialize.ts` 已校验请求与结果的版本为 `1`；Host 的版本错误映射、认证与连接状态控制后续实现。事件格式版本由 events/envelope.ts 的 HARNESS_EVENT_SCHEMA_VERSION 独立定义，当前也为 1；事件、数据库迁移、投影和插件 API 不共用版本计数器。

已在 `packages/browseros-agent` 根目录执行并通过以下文件级检查：

```powershell
node node_modules/typescript/bin/tsc --ignoreConfig --noEmit --strict --skipLibCheck --target ES2022 --module ESNext --moduleResolution Bundler packages/harness/protocol/src/rpc/version.ts
node node_modules/@biomejs/biome/bin/biome check packages/harness/protocol/src/rpc/version.ts
```

以上为 `version.ts` 初次实现时的文件级检查；当前另提供覆盖源代码与测试的包级 TypeScript 配置。初始化协商和完整应用协议验证仍属于后续建设范围。

### `src/rpc/errors.ts`

标准错误码和 error 载荷依据 [JSON-RPC 2.0 规范第 5.1 节](https://www.jsonrpc.org/specification#error_object)定义：

| `JSON_RPC_ERROR_CODES` 成员 | 数值 | 含义 |
| --- | --- | --- |
| `PARSE_ERROR` | `-32700` | JSON 文本解析失败 |
| `INVALID_REQUEST` | `-32600` | RPC 请求格式无效 |
| `METHOD_NOT_FOUND` | `-32601` | 方法不存在或不可用 |
| `INVALID_PARAMS` | `-32602` | 方法参数无效 |
| `INTERNAL_ERROR` | `-32603` | RPC 内部错误 |

`JsonRpcErrorCode` 是上述五个标准错误码的联合类型。通用 `JsonRpcError` 定义 `code: number`、`message: string` 和可选 `data: JsonValue`，供消息定义复用；`JsonRpcErrorSchema` 已校验 code 为安全整数及 data 的 JSON 合法性。

业务错误使用自定义 `HARNESS_RPC_ERROR_CODE = -32000`，属于规范允许实现自行定义的服务端错误范围。`HARNESS_ERROR_CODES` 和 `HarnessErrorCode` 定义方案第 8.2 节要求的九类业务标识：

- `TURN_ALREADY_ACTIVE`、`REQUEST_ID_CONFLICT`、`CAPABILITY_UNSUPPORTED`。
- `PERMISSION_DENIED`、`APPROVAL_EXPIRED`、`STALE_RESOURCE`。
- `HOST_UNAVAILABLE`、`RESULT_INDETERMINATE`、`CURSOR_EXPIRED`。

`HarnessRpcError` 将数字 code 固定为 `-32000`，并要求 data 为 `HarnessErrorData`。data 包含业务 `code`、必填 `retryable`，以及可选 `threadId`、`turnId`、`invocationId`、`approvalId` 关联信息。`CURSOR_EXPIRED` 分支还要求 `snapshotThroughSeq`，表示所需快照的 `throughSeq`；具体快照读取与订阅接续流程留给事件和应用协议实现。

`retryable` 只表达是否可重试请求，不授权重做有副作用的工具调用。其他初始化、鉴权、超限和超时等错误随对应方法实现补充；此文件定义错误数据，不包含抛出异常、错误响应发送或业务状态处理。对应运行时 Schema、业务错误测试和消息 fixtures 已补齐。

已在 `packages/browseros-agent` 根目录执行并通过以下文件级检查：

```powershell
node node_modules/typescript/bin/tsc --ignoreConfig --noEmit --strict --exactOptionalPropertyTypes --skipLibCheck --target ES2022 --module ESNext --moduleResolution Bundler packages/harness/protocol/src/rpc/errors.ts
node node_modules/@biomejs/biome/bin/biome check packages/harness/protocol/src/rpc/errors.ts
```

### `src/rpc/messages.ts`

源码：[messages.ts](src/rpc/messages.ts)。公开入口：`@browseros/harness-protocol/rpc/messages`。

本文件定义消息的静态类型，依赖 `types.ts` 的 JSON 值与 ID 类型、`version.ts` 的 `JsonRpcVersion` 和 `errors.ts` 的 `JsonRpcError`。实际收到的数据由 `schema.ts` 在运行时检查。

消息定义参考 Codex 的 `JSONRPCMessage` 分类，并按 [JSON-RPC 2.0 规范第 4–5 节](https://www.jsonrpc.org/specification#request_object)保留 `jsonrpc: "2.0"`、区分请求和通知，以及互斥的响应结果与错误。

| 导出类型 | 用途 |
| --- | --- |
| `JsonRpcParams` | 对象参数 `JsonObject` 或位置参数 `JsonValue[]` |
| `JsonRpcRequest<TParams>` | 包含 id、method 和可选 params 的请求 |
| `JsonRpcNotification<TParams>` | 包含 method 和可选 params、无需响应的通知 |
| `JsonRpcSuccessResponse<TResult>` | 包含请求 id 和必填 result 的成功响应 |
| `JsonRpcErrorResponse<TError>` | 包含 id 和必填 error 的错误响应 |
| `JsonRpcResponse<TResult, TError>` | 成功响应与错误响应的联合 |
| `JsonRpcMessage` | 单条请求、通知或响应的联合 |

四类消息的字段如下：

| 消息类型 | 必填字段 | 可选字段 | 不允许携带的字段 |
| --- | --- | --- | --- |
| `JsonRpcRequest` | jsonrpc、id、method | params | result、error |
| `JsonRpcNotification` | jsonrpc、method | params | id、result、error |
| `JsonRpcSuccessResponse` | jsonrpc、id、result | 无 | error、method、params |
| `JsonRpcErrorResponse` | jsonrpc、id、error | 无 | result、method、params |

字段含义：

- `jsonrpc`：消息格式版本，固定为字符串 `"2.0"`。内部 `JsonRpcEnvelope` 为四类消息复用此字段，不作为公共类型导出。
- `id`：关联请求与响应的字符串或数字；成功响应原样返回请求 ID，错误响应在无法识别 ID 时使用 null。
- `method`：请求或通知的方法名。这里提供字符串类型，方法是否存在由应用层判断。
- `params`：存在时必须是 JSON 对象或数组；不传参数时省略该字段，null 和显式 undefined 均被拒绝。
- `result`：成功结果，必须存在；null、false、0、空字符串和 JSON 对象/数组均可作为结果。
- `error`：复用 `JsonRpcError` 的 code/message/data 格式，具体业务错误可使用 `HarnessRpcError`。

泛型参数的作用：`TParams extends JsonRpcParams` 细化参数，`TResult extends JsonValue` 细化成功结果，`TError extends JsonRpcError` 细化错误载荷。未指定时使用对应的通用类型。`JsonRpcResponse` 联合成功与错误响应，`JsonRpcMessage` 再联合请求、通知和响应。

类型约束如下：

- 所有消息通过内部 `JsonRpcEnvelope` 复用 `JsonRpcVersion`，版本固定为 `"2.0"`。
- 请求 ID 复用 `JsonRpcId`，采用本项目既定的 string/number 范围。规范允许但不推荐请求使用 null；本项目只在无法识别请求 ID 的错误响应中使用 null。
- 通知省略 id；请求和通知省略 result/error，响应省略 method/params。
- 成功响应的 result 必填，允许 null；错误响应的 error 必填。以可选 never 字段约束 result/error 互斥。
- 泛型参数可细化 JSON 参数、JSON 结果和错误载荷；`JsonRpcErrorResponse<HarnessRpcError>` 可表达已有的 Harness 业务错误。
- `JsonRpcMessage` 表示一个消息对象；消息数组和 JSON-RPC batch 未纳入首期类型。

消息格式、参数为对象或数组、ID 数字范围及字段存在性已由 `schema.ts` 校验。具体方法参数的业务含义由后续应用 Schema 校验。此文件只定义类型，不发送消息或分发方法。

类型使用示例，使用 `example/echo` 演示数据定义：

```ts
import { JSON_RPC_ERROR_CODES } from '@browseros/harness-protocol/rpc/errors'
import type {
  JsonRpcErrorResponse,
  JsonRpcNotification,
  JsonRpcRequest,
  JsonRpcSuccessResponse,
} from '@browseros/harness-protocol/rpc/messages'
import { JSON_RPC_VERSION } from '@browseros/harness-protocol/rpc/version'

// 请求带 ID，参数由泛型限定。
const request: JsonRpcRequest<{ text: string }> = {
  jsonrpc: JSON_RPC_VERSION,
  id: 'ui:1',
  method: 'example/echo',
  params: { text: '你好' },
}

// 通知省略 ID，无需等待响应。
const notification: JsonRpcNotification = {
  jsonrpc: JSON_RPC_VERSION,
  method: 'initialized',
}

// 成功响应使用相同 ID，result 必须存在。
const response: JsonRpcSuccessResponse<{ text: string }> = {
  jsonrpc: JSON_RPC_VERSION,
  id: request.id,
  result: { text: '你好' },
}

// 错误响应只携带 error。
const errorResponse: JsonRpcErrorResponse = {
  jsonrpc: JSON_RPC_VERSION,
  id: request.id,
  error: {
    code: JSON_RPC_ERROR_CODES.INVALID_PARAMS,
    message: 'Invalid params',
  },
}
```

已在 `packages/browseros-agent` 根目录执行并通过以下文件级检查：

```powershell
node node_modules/typescript/bin/tsc --ignoreConfig --noEmit --strict --exactOptionalPropertyTypes --skipLibCheck --target ES2022 --module ESNext --moduleResolution Bundler packages/harness/protocol/src/rpc/messages.ts
node node_modules/@biomejs/biome/bin/biome check packages/harness/protocol/src/rpc/messages.ts
```

初次实现时另通过临时消费者执行类型校验：7 个有效样例通过，11 个无效组合被类型系统拒绝，覆盖 result/error 同时存在、响应缺少 ID、请求或成功响应使用 null ID、标量参数、请求混入响应字段、错误版本、batch、undefined 结果、业务错误缺少 data 和通知携带 ID。临时文件已清理；当前已补充持久 fixtures 和运行时校验测试。

### `src/rpc/schema.ts`

源码：[schema.ts](src/rpc/schema.ts)。公开入口：`@browseros/harness-protocol/rpc/schema`。

本文件检查真实输入是否符合 `messages.ts` 和 `errors.ts` 的类型约束，并提供一条 JSON 文本的解析入口。依赖 Zod，以及已有的消息类型、错误码、JSON 类型和版本常量。

使用 [Zod](https://zod.dev/api) `4.5.2` 定义运行时 Schema，并通过 `satisfies z.ZodType<...>` 检查与已有协议类型的对应关系。可选字段采用 `exactOptional()`，允许省略而拒绝显式 undefined；消息、错误对象与业务错误详情采用严格对象校验，拒绝未知字段，不静默删除字段。

| 导出 | 校验内容或返回内容 |
| --- | --- |
| `JsonValueSchema` | 有限、无环的 JSON 基础值、普通对象和密集数组 |
| `JsonRpcIdSchema` | 字符串或 JavaScript 安全整数 ID |
| `JsonRpcParamsSchema` | JSON 对象或数组参数，保留原始数据键和值 |
| `HarnessErrorDataSchema` | 九类业务错误详情、boolean retryable、可选非空关联 ID 和必要的快照游标 |
| `HarnessRpcErrorSchema` | code 固定为 `-32000`、message 为字符串、data 符合业务详情 Schema |
| `JsonRpcErrorSchema` | 通用 code/message/data；数字码 `-32000` 额外校验 Harness 详情 |
| `JsonRpcRequestSchema` | 必填 jsonrpc/id/method，以及可省略的对象或数组 params |
| `JsonRpcNotificationSchema` | 必填 jsonrpc/method 和可选 params，拒绝 id |
| `JsonRpcSuccessResponseSchema` | 必填 jsonrpc/id/result，拒绝 error 和请求字段 |
| `JsonRpcErrorResponseSchema` | 必填 jsonrpc/id/error，允许 null ID，拒绝 result 和请求字段 |
| `JsonRpcResponseSchema` | 成功或错误响应中的一种 |
| `JsonRpcMessageSchema` | 请求、通知、成功响应或错误响应中的一种 |
| `JsonRpcParseResult` | 解析成功与失败结果的联合类型 |
| `parseJsonRpcMessage(text)` | 接收 JSON 文本，返回 `JsonRpcParseResult` |

内部实现包含以下部分，不对外导出：

| 名称 | 作用 |
| --- | --- |
| `JsonVisit` | 遍历栈的一条记录，保存待检查的值与是否正在离开容器 |
| `getJsonChildren(value)` | 读取当前容器的直接子值；容器结构有效时返回数组，无效时返回 undefined |
| `isJsonValue(value)` | 通过栈和祖先集合迭代检查所有子值，拒绝循环引用，允许共享的无环子对象 |
| `harnessErrorContext` | 复用业务错误的 retryable 与 threadId/turnId/invocationId/approvalId 校验规则 |

`getJsonChildren` 先检查容器原型，再读取自身属性。对象允许 `Object.prototype` 或 null 原型；数组要求 `Array.prototype`。数组会跳过 length，并核对属性数量和标准索引，拒绝空洞或额外字段。属性通过 `Object.getOwnPropertyDescriptor` 读取，要求可枚举的数据属性，因此不会执行属性 getter。它检查一层容器，子值继续交给 `isJsonValue` 检查。

`isJsonValue` 使用进入/离开容器的栈记录维护祖先集合。只有遇到当前祖先才判定为循环，离开容器后会移除该容器，所以两个字段引用同一个合法子对象可以通过。基础值要求为 null、字符串、布尔值或有限数字。

调用 Schema 时可使用：

- `.parse(value)`：校验成功返回数据；失败抛出 Zod 校验错误，适合由调用方统一捕获错误的场景。
- `.safeParse(value)`：成功返回 `{ success: true, data }`，普通校验失败返回 `{ success: false, error }`，适合分支处理。
- `parseJsonRpcMessage(text)`：先解析 JSON 文本，再校验完整 RPC 消息，将语法错误与消息格式错误转换为协议错误信息。

解析结果为以下两种之一：

```ts
type JsonRpcParseResult =
  // 成功时返回已校验的单条消息。
  | { success: true; data: JsonRpcMessage }
  // 失败时返回可识别的请求 ID 和协议错误信息。
  | { success: false; id: JsonRpcId | null; error: JsonRpcError }
```

JSON 语法错误返回 `-32700`，无效消息格式返回 `-32600`。格式错误仍保留可识别的字符串或安全整数 ID（包括 `0`）；无法识别或文本无法解析时返回 null。这些结果只提供给调用方，不自动发送响应；传输端仍需按消息方向、通知语义和连接状态处理错误。

文本解析流程为：`JSON 文本 → JSON.parse → JsonRpcMessageSchema.safeParse → 成功消息或带 ID 的协议错误`。

以下示例使用包的公开入口：

```ts
import {
  JsonRpcMessageSchema,
  parseJsonRpcMessage,
} from '@browseros/harness-protocol/rpc/schema'

// 已经是 JavaScript 数据时，直接校验消息。
const checked = JsonRpcMessageSchema.safeParse({
  jsonrpc: '2.0',
  id: 0,
  method: 'health/ping',
})
if (checked.success) {
  console.log(checked.data)
}

// 收到 JSON 文本时，使用解析入口。
const parsed = parseJsonRpcMessage(
  '{"jsonrpc":"2.0","id":0,"method":"health/ping"}',
)
if (parsed.success) {
  console.log(parsed.data)
} else {
  // 错误包含可识别的 ID、数字码和简短说明。
  console.log(parsed.id, parsed.error.code, parsed.error.message)
}

// 文本解析失败：id 为 null，错误码为 -32700。
const syntaxError = parseJsonRpcMessage('{')

// 消息版本不匹配：保留 ID 0，错误码为 -32600。
const invalidMessage = parseJsonRpcMessage(
  '{"jsonrpc":"1.0","id":0,"method":"health/ping"}',
)
```

当前校验规则：

- 消息要求 `jsonrpc: "2.0"`，拒绝 batch、请求/响应字段混合、result/error 同时存在，以及未声明的顶层扩展字段。
- 请求 ID 和成功响应 ID 使用 string/安全整数；错误响应允许 null。通用错误数字码采用安全整数，以保证跨 JavaScript/原生端准确传递；其他合法数字码可以保留其 JSON data。
- 业务错误必须携带 code 和 boolean retryable；可选关联 ID 必须为非空字符串。`CURSOR_EXPIRED` 必须携带非负安全整数 `snapshotThroughSeq`。
- JSON 数据中的数字必须有限。拒绝 undefined、BigInt、函数、Symbol、类实例、getter、符号或不可枚举属性、稀疏数组和循环引用；允许共享的无环子对象。
- JSON 容器采用迭代遍历，已验证 5000 层嵌套不触发递归调用栈溢出。参数字符串不做 trim 或类型转换，`__proto__` 等合法数据键保持为数据。
- 初始化、能力查询、活性探测、Thread、Turn 和审批响应参数已由对应 app 文件校验；其余方法、Host 版本错误映射、权限和连接控制随对应模块实现。传输字节大小和队列限制由 Host 执行。当前提供 Zod 运行时 Schema，JSON Schema/native 绑定生成留待后续实现。

### `src/app/initialize.ts`

源码：[initialize.ts](src/app/initialize.ts)。公开入口：`@browseros/harness-protocol/app/initialize`。

本文件完成初始化的可序列化数据与运行时校验，复用现有 RPC 消息类型、ID 校验、JSON 值校验和版本常量。DTO 从 Zod Schema 推导；完整消息 Schema 通过 `satisfies z.ZodType<...>` 与通用 RPC 类型核对。

| 导出 | 用途 |
| --- | --- |
| `INITIALIZE_METHOD` | 请求方法名 `initialize` |
| `INITIALIZED_METHOD` | 确认通知名 `initialized` |
| `ClientInfoSchema`、`ClientInfo` | 客户端 name/version 和可选 title |
| `ServerInfoSchema`、`ServerInfo` | 服务端 name/version |
| `InitializeSessionSchema`、`InitializeSession` | Host 绑定的 connectionId/profileId/subjectId |
| `InitializeParamsSchema`、`InitializeParams` | 初始化参数 |
| `InitializeResultSchema`、`InitializeResult` | 初始化成功结果 |
| `InitializeRequestSchema`、`InitializeRequest` | 带必填 params 的完整初始化请求 |
| `InitializeSuccessResponseSchema`、`InitializeSuccessResponse` | 携带初始化结果的完整成功响应 |
| `InitializedNotificationSchema`、`InitializedNotification` | 省略 id 和 params 的确认通知 |

初始化参数：

| 字段 | 要求 |
| --- | --- |
| `protocolVersion` | 必填，等于 `HARNESS_PROTOCOL_VERSION`，当前为 `1` |
| `clientInfo.name`、`clientInfo.version` | 必填非空字符串，只描述客户端软件 |
| `clientInfo.title` | 可省略的展示字符串 |
| `capabilities` | 可省略的客户端功能声明，定义见 capabilities.ts；省略时不填充默认值 |

请求参数严格拒绝额外字段，包括 profileId、subjectId、connectionId、hostEpoch 或 session。客户端自报的软件信息与功能声明用于展示和协商，权限主体及 Profile 由 Host 的认证连接绑定。

初始化成功结果：

| 字段 | 要求 |
| --- | --- |
| `protocolVersion` | 当前应用协议版本 `1` |
| `eventSchemaVersion` | Host 发布的事件格式版本，正安全整数；客户端另行判断事件格式支持范围 |
| `hostEpoch` | 当前 Host 启动实例的非空标识 |
| `serverInfo` | Host 提供的软件名称和版本，均为非空字符串 |
| `session.connectionId` | 当前已认证连接的非空标识，重连重新建立 |
| `session.profileId` | 宿主确认的非空 Profile 标识 |
| `session.subjectId` | 宿主认证的非空权限主体标识 |
| `capabilities` | 此连接可见的实际 Driver、传输能力与限制 |

应用协议与事件 Schema 版本分别报告；`eventSchemaVersion: 2` 在数据格式上是有效正整数，不代表客户端已经支持该事件版本。软件 version 字符串也不作为协议版本使用。

目标握手流程：Host 先完成认证与身份绑定，Client 发送 `initialize` 请求，Host 校验版本并返回成功结果，Client 确认支持后发送 `initialized` 通知。该通知只包含 jsonrpc/method，不携带 id 或 params。

Host 提供认证身份和 Origin 检查。App Server 用同一套 Schema 校验协议版本，并在收到合法的 `initialized` 确认后开放业务请求。 [握手实现](../app-server/src/server.ts)

使用示例：

```ts
import {
  INITIALIZE_METHOD,
  INITIALIZED_METHOD,
  InitializeRequestSchema,
  InitializedNotificationSchema,
} from '@browseros/harness-protocol/app/initialize'
import { HARNESS_PROTOCOL_VERSION, JSON_RPC_VERSION } from '@browseros/harness-protocol/rpc/version'

// 初始化请求只声明客户端信息与协议版本。
const initializeRequest = InitializeRequestSchema.parse({
  jsonrpc: JSON_RPC_VERSION,
  id: 'ui:init:1',
  method: INITIALIZE_METHOD,
  params: {
    protocolVersion: HARNESS_PROTOCOL_VERSION,
    clientInfo: { name: 'gensideai-client', version: '0.1.0' },
  },
})

// Client 接收并确认成功结果后，再发送确认通知。
const initializedNotification = InitializedNotificationSchema.parse({
  jsonrpc: JSON_RPC_VERSION,
  method: INITIALIZED_METHOD,
})
```

完整请求、成功响应和确认通知见 [initialize.json](tests/app/fixtures/initialize.json)；结果使用虚构的 Host/连接/主体标识。fixture 中的消息字节上限和订阅限额是测试样例值，生产限制由 Host 配置提供。

### `src/app/capabilities.ts`

源码：[capabilities.ts](src/app/capabilities.ts)。公开入口：`@browseros/harness-protocol/app/capabilities`。该文件同时提供初始化复用的能力描述和 `capabilities/read` 查询协议；查询直接复用 `InitializeResult.capabilities` 的数据结构。

| 导出 | 用途 |
| --- | --- |
| `DriverKindSchema`、`DriverKind` | native-loop、acp、tool-task 三类驱动 |
| `DriverCapabilitiesSchema`、`DriverCapabilities` | interrupt/resume/steer/approvalBridge 和 contextInspection |
| `DriverDescriptorSchema`、`DriverDescriptor` | 驱动 kind 与实际能力 |
| `TransportCapabilitiesSchema`、`TransportCapabilities` | 当前控制面连接的类型、消息字节上限与订阅限制 |
| `InitializeClientCapabilitiesSchema`、`InitializeClientCapabilities` | 客户端可选功能：threadEvents、approvalResponses、interactionResponses |
| `HarnessCapabilitiesSchema`、`HarnessCapabilities` | 已注册驱动列表与当前传输描述 |
| `CAPABILITIES_READ_METHOD` | 查询方法名 `capabilities/read` |
| `CapabilitiesReadRequestSchema`、`CapabilitiesReadRequest` | 包含必填 ID、固定方法名且省略 params 的查询请求 |
| `CapabilitiesReadResultSchema`、`CapabilitiesReadResult` | 直接复用 `HarnessCapabilitiesSchema` 和 `HarnessCapabilities` |
| `CapabilitiesReadSuccessResponseSchema`、`CapabilitiesReadSuccessResponse` | 携带能力快照的完整成功响应 |

Driver 的字段对应方案第 5.1 节；contextInspection 为 full/partial/opaque。Driver 的 resume 描述驱动自身恢复能力，不表示 `thread/resume` 会自动重做历史执行。驱动列表允许为空，以便控制面先就绪；同一 kind 重复出现会被拒绝。

传输 kind 为 websocket 或 stdio，表示当前 App 控制面连接。`maxMessageBytes` 要求正安全整数；支持订阅时 `maxSubscriptionsPerConnection` 必须为正安全整数，不支持时必须为 0。私有 Chromium 通道仍有独立的认证和方法白名单。

WebSocket 下行短消息为单条 JSON 文本。超限消息依次发送连续的二进制 UTF-8 分片，再以单字节文本换行结束。同一连接的消息保持串行，每片均满足 `maxMessageBytes`。客户端为每条连接设置 `socket.binaryType = 'arraybuffer'`，从 `@browseros/harness-protocol/rpc/websocket-framing` 导入 `createWebSocketMessageDecoder(maxBytes)`，传入本地允许重组的最大消息字节数。将每个 `message.data` 交给同一个解码器，返回字符串后按原 JSON-RPC Schema 校验。返回 null 时等待后续分片。断线后丢弃该解码器，用最后完整应用的事件 seq 重新订阅。 [传输编解码](src/rpc/websocket-framing.ts)


客户端 capabilities 可整体省略；提供时三个功能字段必须明确为 boolean。能力描述和功能声明用于协商，实际权限与限制由 Host/Core 执行。

`capabilities/read` 在初始化之后查询当前连接可见的能力。请求省略 params，包括空对象和显式 undefined；profileId、subjectId 等额外字段也会被拒绝。查询范围由已认证连接决定。成功响应要求同一请求 ID 和必填 result，result 就是能力快照；错误响应复用通用 RPC 错误格式。

使用示例：

```ts
import {
  CAPABILITIES_READ_METHOD,
  CapabilitiesReadRequestSchema,
  CapabilitiesReadSuccessResponseSchema,
} from '@browseros/harness-protocol/app/capabilities'
import { JSON_RPC_VERSION } from '@browseros/harness-protocol/rpc/version'

// 查询当前连接的能力，省略参数和身份选择字段。
const capabilitiesRequest = CapabilitiesReadRequestSchema.parse({
  jsonrpc: JSON_RPC_VERSION,
  id: 0,
  method: CAPABILITIES_READ_METHOD,
})

// 演示只有控制面就绪时的响应，实际值由 Host 提供。
const capabilitiesResponse = CapabilitiesReadSuccessResponseSchema.parse({
  jsonrpc: JSON_RPC_VERSION,
  id: capabilitiesRequest.id,
  result: {
    drivers: [],
    transport: {
      kind: 'websocket',
      subscriptions: true,
      maxMessageBytes: 1_048_576,
      maxSubscriptionsPerConnection: 16,
    },
  },
})
```

查询 fixtures 见 [capabilities.json](tests/app/fixtures/capabilities.json)，覆盖三类驱动和 full/partial/opaque 可见程度；[查询测试](tests/app/capabilities.test.ts)覆盖消息往返、ID 0、身份字段注入、非法成功响应和初始化兼容性。样例数值仅用于说明和测试。Host 的身份认证、当前能力采集、查询处理和请求/响应关联仍由后续 app-server 实现。

### `src/app/health.ts`

源码：[health.ts](src/app/health.ts)。公开入口：`@browseros/harness-protocol/app/health`。

`health/ping` 是方案第 8.1 节的活性探测方法。成功结果表示 Host 能处理本次 RPC 请求，并报告当前启动实例；整体服务就绪、模型可用性和 Chromium 连接状态由对应能力与 Host 另行表达。

| 导出 | 用途 |
| --- | --- |
| `HEALTH_PING_METHOD` | 探测方法名 `health/ping` |
| `HealthPingResultSchema`、`HealthPingResult` | 成功结果：固定 status 和 Host 启动标识 |
| `HealthPingRequestSchema`、`HealthPingRequest` | 必填 ID、固定方法名且省略 params 的完整请求 |
| `HealthPingSuccessResponseSchema`、`HealthPingSuccessResponse` | 携带活性结果的完整成功响应 |

`HealthPingResult` 采用单向推导：`HealthPingResultSchema → z.infer → HealthPingResult`。结果 Schema 后不要添加 `satisfies z.ZodType<HealthPingResult>`，否则该 Schema 与从自身推导的类型相互引用，会触发隐式 any 的循环推导错误。完整请求和成功响应 Schema 上的 satisfies 可以保留，因为它们约束的是独立定义的消息类型，没有从对应消息 Schema 反向推导。

结果字段：

| 字段 | 要求 |
| --- | --- |
| `status` | 必填字面量 `"ok"`，表示此次探测成功 |
| `hostEpoch` | 必填非空字符串，含义与初始化结果中的 hostEpoch 一致 |

请求必须省略 params，包括空对象和显式 undefined；不接受 profileId 或其他额外字段。完整消息复用 `JsonRpcRequest`、`JsonRpcSuccessResponse`、JSON 值/ID 校验与版本常量。成功响应要求 result，拒绝同时携带 error；失败使用通用 RPC 错误格式。

使用示例：

```ts
import {
  HEALTH_PING_METHOD,
  HealthPingRequestSchema,
  HealthPingSuccessResponseSchema,
} from '@browseros/harness-protocol/app/health'
import { JSON_RPC_VERSION } from '@browseros/harness-protocol/rpc/version'

// 探测请求通过 ID 关联响应，不携带参数。
const healthRequest = HealthPingRequestSchema.parse({
  jsonrpc: JSON_RPC_VERSION,
  id: 0,
  method: HEALTH_PING_METHOD,
})

// 响应样例：实际 hostEpoch 由 Host 填入。
const healthResponse = HealthPingSuccessResponseSchema.parse({
  jsonrpc: JSON_RPC_VERSION,
  id: healthRequest.id,
  result: { status: 'ok', hostEpoch: 'host-1' },
})
```

Host 的探测处理、认证与调用准入后续在 app-server 实现；Host 提供真实 hostEpoch，Client 负责响应 ID 关联，并可与初始化时的 hostEpoch 比较。Schema 负责消息格式。此 RPC 契约与产品 HTTP health 适配分别实现。

测试见 [health.test.ts](tests/app/health.test.ts)，持久消息样例见 [health.json](tests/app/fixtures/health.json)。覆盖请求/响应 JSON 往返、ID 0 和字符串 ID、初始化 hostEpoch 语义、无参数约束、非法结果字段和混合成功/错误响应。

### 私有 Host IPC

`src/native/host-ipc.ts` 定义独立的 IPC 版本 1。浏览器通过本次启动参数和 `native/handshake` 请求同时提供 `browserEpoch` 与 `launchId`。两者与预期启动身份及 IPC 版本一致后，响应回显身份并返回 SQLite owner 对应的 `hostEpoch`。能力公告列出本通道实际开放的 `health/ping` 和 64 KiB 帧限额。健康查询沿用现有请求、响应 Schema，返回同一个 `hostEpoch`。当前 Chromium 请求 ID 使用 `browser:` 前缀。

`src/rpc/jsonl-framing.ts` 在累积前按 UTF-8 字节检查每行限额，LF 分隔符计在行外。完整帧以严格 UTF-8 解码，支持多帧同块和多字节字符跨块。超长、非法 UTF-8 与半帧 EOF 终止传输，完整帧中的 JSON/RPC 格式错误沿用公开 envelope 的错误码。 [帧测试](tests/jsonl-framing.test.ts)

Chromium 与 Host 可在 v1 握手中共同确认 `browser-snapshot-v1`。Chromium 单向发布或撤回绑定 Profile 和主体的限时授予。Host 的固定 `native/browser.snapshot` 只携带原 `invocationId`、`grantId`、Profile、期限和字节上限，使用 `host:` 请求 ID。Chromium 以原身份发出 `entered` 通知，在 AX 回调退出后发送最终结果。Host 的取消通知保留同一身份和退出等待。每连接单快照，帧上限 64 KiB，AX 文本上限 8 KiB，授予最长 60 秒。 [私有契约](src/native/browser-gateway.ts)

签名扩展触发的单 Tab 授予使用 `native/browser.grant` 的带 ID 请求形式。请求 ID 为 `browser:grant:<grantId>`，参数沿用授予通知的 Schema。Host 在同一管道为启动绑定的主体安装授予后，使用原请求 ID 回送 `hostEpoch`、`grantId` 和 `expiresAt`。Chromium 回送扩展前复核本代连接及原主文档。旧授予通知继续用于原快照探针。 [授予回执 Schema](src/native/browser-gateway.ts)

Gateway 装配从可信启动描述捕获 `profileBinding`。握手请求和响应核对同一 `profileId`、`subjectId`，每份 Tab 授予继续核对启动主体。纯健康探针沿用无主体的 v1 消息。 [主体 Schema](src/native/profile-binding.ts) · [握手 Schema](src/native/host-ipc.ts)

双方可独立协商 `client-connection/v1`。Chromium 通过 `native/client.connect` 发送已核验的扩展 ID，Host 返回实绑 loopback 端口、`hostEpoch`、一次性票和 UTC 过期毫秒。连接票在 WebSocket 升级使用，有效期为 15 秒。扩展请求同时提供固定子协议 `browseros.harness.v1` 和 `ticket.<票>`，Host 选定固定子协议。 [连接票 Schema](src/native/client-connection.ts)

Windows 单 Profile 产品 Host 可独立协商 `workspace-read-grant/v1`。Chromium 通过 `native/workspace.grant` 发送本次 `hostEpoch`、启动主体、递增 `revision`、所选本地目录和 24 字节的目录身份。Host 在打开原生根句柄时核对身份，回执只含 `hostEpoch`、`revision` 和不透明的 `workspaceId`。`native/workspace.revoke` 仅撤回同代同主体的当前授予，并返回 `revoked`。替换失败保留旧授予，未知回执关闭该代连接，EOF 撤回其授予。应用协议、健康探针及现有 IPC 版本沿用 1。 [授予 Schema](src/native/workspace-grant.ts)

扩展可先导入 `@browseros/harness-protocol/browser-config`，以无 JIT 模式运行共享 Schema，符合禁止动态求值的 CSP。

### `src/app/common.ts`

源码：[common.ts](src/app/common.ts)。公开入口：`@browseros/harness-protocol/app/common`。

该文件提供 Thread 列表、History 等查询可以复用的分页数据结构与校验规则。它定义数据格式，具体查询、游标生成和校验、权限过滤以及默认页大小和上限由对应服务实现。

| 导出 | 用途 |
| --- | --- |
| `PaginationCursorSchema`、`PaginationCursor` | 非空字符串分页游标，原样传递 |
| `PaginationLimitSchema` | 正安全整数页大小，不内置默认值或业务上限 |
| `PaginationParamsSchema`、`PaginationParams` | 可选 limit/cursor 的严格参数对象 |
| `PaginationResult<TItem>` | items 与必填 nextCursor 的通用结果类型，项目限定为 JSON 值 |
| `createPaginationResultSchema(itemSchema)` | 根据业务项目 Schema 创建分页结果校验器并保留项目类型 |
| `PaginationResultSchema` | 项目可以是任意合法 JSON 值的通用分页结果校验器 |

分页字段约定：

| 字段 | 要求 |
| --- | --- |
| 请求 `limit` | 可省略；提供时为正安全整数，拒绝 0、负数、小数、非有限数字和字符串转换 |
| 请求 `cursor` | 第一页省略；后续页原样使用上一页返回的非空字符串 |
| 结果 `items` | 必填数组，可为空；业务工厂进一步检查每个项目 |
| 结果 `nextCursor` | 必填；有下一页时为非空字符串，末页显式返回 null |

参数可为 `{}`，不会被填充默认值；显式 undefined、null 游标和额外字段会被拒绝。服务端需要按配置解析默认页大小并执行实际页大小上限。含业务筛选字段的方法可复用 `PaginationLimitSchema`、`PaginationCursorSchema` 来构建自己的完整参数 Schema；通用参数对象本身只接受 limit/cursor。

分页 cursor 是服务端生成的不透明字符串，客户端不 trim、不解析，也不作为 Thread 事件订阅的 afterSeq 使用。参数 Schema 会拒绝 afterSeq 和 profileId 等额外字段；游标的真实有效性、授权范围和查询条件关联由查询服务验证。

空 items 不自动表示分页结束，以 nextCursor 是否为 null 判断。结果不自动填充游标，也不推断 total 或 hasMore；未知结果字段会被拒绝。返回项目数量是否符合请求 limit，由查询服务结合对应请求执行。

分页参数和游标类型由 Schema 单向推导。泛型 `PaginationResult<TItem>` 独立声明，工厂用 satisfies 核对返回类型，不存在 Schema 与其自身推导类型的循环引用。项目 Schema 的输入/输出限定为 JSON 值；工厂在业务校验前后检查 JSON 合法性，例如业务数值转换溢出成 Infinity 时仍会拒绝结果。

使用示例：

```ts
import { z } from 'zod'
import {
  createPaginationResultSchema,
  PaginationParamsSchema,
} from '@browseros/harness-protocol/app/common'

// 第一页省略 cursor，服务端另外执行页大小策略。
const paginationParams = PaginationParamsSchema.parse({ limit: 20 })

// 业务方法提供每个项目的具体字段校验。
const ItemSchema = z.strictObject({ id: z.string(), title: z.string() })
const ItemPageSchema = createPaginationResultSchema(ItemSchema)

// 末页必须显式返回 nextCursor: null。
const paginationPage = ItemPageSchema.parse({
  items: [{ id: 'item-1', title: '示例' }],
  nextCursor: null,
})
```

测试见 [common.test.ts](tests/app/common.test.ts)，持久样例见 [pagination.json](tests/app/fixtures/pagination.json)。覆盖参数省略、数值边界、不透明游标、事件序号隔离、末页及空的非末页、JSON 往返、业务项目字段校验和转换后数值溢出。

### `src/app/thread.ts`

源码：[thread.ts](src/app/thread.ts)。公开入口：`@browseros/harness-protocol/app/thread`。

该文件按实施方案第 6、8.1–8.2、9.6–9.8 和 13 节定义持久线程协议。Thread 表示会话；AgentDefinition 是其配置绑定，DriverSession 是可失效的运行资源，Turn 表示一次被接纳的执行，不能共用一个状态或身份。

公共数据导出：

| 导出 | 用途 |
| --- | --- |
| `ThreadOriginSchema`、`ThreadOrigin` | 以 type 区分 root 顶层会话和 delegation 内部委派会话 |
| `ThreadSchema`、`Thread` | 线程元数据，不嵌入全部 Turn/Item 或私有驱动句柄 |
| `ThreadSnapshotSchema`、`ThreadSnapshot` | thread、activeTurnId 与 throughSeq 的一致读取快照 |

Thread 字段均必填：

| 字段 | 要求与含义 |
| --- | --- |
| `threadId` | 非空持久标识，不限定 UUID，可保留旧 conversationId |
| `profileId` | 非空 Profile 归属，由 Host/服务端确定 |
| `agentDefinitionId` | 非空 Agent 定义标识，由服务端解析并绑定 |
| `driver` | 复用 DriverKindSchema：native-loop、acp 或 tool-task；不表示当前驱动一定可用 |
| `title` | 展示字符串，空字符串表示尚无标题 |
| `archived` | 归档布尔值，与 Turn 执行状态分别管理 |
| `origin` | root 只有 type；delegation 还必须提供非空 delegationId、parentThreadId |
| `createdAt`、`updatedAt` | 非负安全整数 Unix 毫秒，updatedAt 不得早于 createdAt |

时间字段明确使用毫秒，与 Codex Thread 的 Unix 秒不同；事件 occurredAt 使用 events/envelope.ts 定义的 UTC ISO 8601 三位毫秒文本。委派线程的 parentThreadId 不能等于自身 threadId；跨 Profile、祖先链、委派记录存在性和父子授权由服务端验证。origin 是导航摘要，完整的父 Turn/Item/invocation 与子执行关系仍由持久 Delegation 记录管理。

快照字段也均必填：thread 为上述元数据；activeTurnId 为非空字符串或 null，表示当前非终态 Turn（包括取消中），没有时显式为 null；throughSeq 为快照已应用的 Thread 内非负安全整数事件序号，尚无事件时可为 0，但此时 activeTurnId 必须为 null，因为活跃执行已有正序号接纳事实。Thread 元数据、活跃 Turn 引用与序号须由后续存储/查询服务在一致边界下读取，Schema 本身不实现事务或核对外键。

快照不包含历史正文、完整 Turn 状态、待决审批或全部 Item 投影。Client 按独立授权读取所需视图，签名原生根会话使用 `thread/turn/read` 和 `history/read`。元数据快照不包含完整对话。`app/event-stream.ts` 已定义订阅协议；只有相关视图在同一 throughSeq 边界恢复完成，才能以该值作为 afterSeq 接续，服务端仍须实现 backlog/live 原子交接。

方法常量和业务参数/结果导出：

| 方法常量 | 参数导出 | 结果导出 |
| --- | --- | --- |
| `THREAD_CREATE_METHOD` | `ThreadCreateParamsSchema`、`ThreadCreateParams` | `ThreadCreateResultSchema`、`ThreadCreateResult` |
| `THREAD_READ_METHOD` | `ThreadReadParamsSchema`、`ThreadReadParams` | `ThreadReadResultSchema`、`ThreadReadResult` |
| `THREAD_LIST_METHOD` | `ThreadListParamsSchema`、`ThreadListParams` | `ThreadListResultSchema`、`ThreadListResult` |
| `THREAD_LIST_WATCH_METHOD` | `ThreadListWatchParamsSchema`、`ThreadListWatchParams` | `ThreadListWatchResult` |
| `THREAD_RESUME_METHOD` | `ThreadResumeParamsSchema`、`ThreadResumeParams` | `ThreadResumeResultSchema`、`ThreadResumeResult` |

完整 RPC 消息导出：

| 方法 | 请求类型与校验 | 成功响应类型与校验 |
| --- | --- | --- |
| `thread/create` | `ThreadCreateRequest`、`ThreadCreateRequestSchema` | `ThreadCreateSuccessResponse`、`ThreadCreateSuccessResponseSchema` |
| `thread/read` | `ThreadReadRequest`、`ThreadReadRequestSchema` | `ThreadReadSuccessResponse`、`ThreadReadSuccessResponseSchema` |
| `thread/list` | `ThreadListRequest`、`ThreadListRequestSchema` | `ThreadListSuccessResponse`、`ThreadListSuccessResponseSchema` |
| `thread/list/watch` | `ThreadListWatchRequestSchema` | `ThreadListWatchSuccessResponseSchema` |
| `thread/resume` | `ThreadResumeRequest`、`ThreadResumeRequestSchema` | `ThreadResumeSuccessResponse`、`ThreadResumeSuccessResponseSchema` |

共 54 个公共导出，含目录观察、变更通知、根会话分类函数和专家管理 Agent 常量。完整请求要求 `jsonrpc="2.0"`、有效 id、固定 method 和必填 params 对象。创建与列表使用默认配置时也要传 `{}`。完整成功响应要求 jsonrpc、id 和 result，拒绝同时携带 error、method、params 或未知字段。失败复用 rpc/errors.ts 和 rpc/schema.ts 的错误契约。

各方法语义：

| 方法 | 参数与结果 | 后续服务须执行的行为 |
| --- | --- | --- |
| `thread/create` | 可选 title、agentDefinitionId；返回 ThreadSnapshot | 解析默认 Agent、检查权限、创建顶层持久会话并提交；不隐式启动 Turn |
| `thread/read` | 仅 threadId；返回 ThreadSnapshot | 按认证 scope 只读查询，不加载或执行全部历史 |
| `thread/list` | 可选 limit、cursor、query、archived、includeInternal；返回 items/nextCursor | 在授权范围内筛选与分页；列表项目为 Thread 元数据 |
| `thread/list/watch` | 仅允许显式空对象 `{}`，成功后返回 `{status: "watching"}` | 已签名连接观察当前 Profile 的可见根会话，回执后另读首页 |
| `thread/resume` | 仅 threadId，与读取参数复用；返回 ThreadSnapshot | 恢复可读会话与可恢复资源，不自动继续或重做旧 Turn |

列表复用 common.ts 的页大小、游标和泛型结果工厂，不内置默认页大小或业务上限。archived 省略或 false 表示只查询未归档线程，true 表示只查询已归档线程；includeInternal 省略或 false 排除内部委派线程，true 也只能查询已授权的线程。query 为非空标题/历史文本查询。Schema 保留省略状态，不填充默认值；真正的默认策略、搜索、授权过滤和内部线程隐藏由查询服务执行。服务端应使用稳定排序，并将分页游标绑定 Profile、查询条件及有效期；后续页保留相同筛选条件。空页是否结束以 nextCursor 为准，列表没有跨 Thread 的全局 throughSeq。

`thread/list/watch` 需要独立观察和目录读取许可。每条连接同时只观察一份目录。`THREAD_LIST_CHANGED` 对应 `thread/list/changed`，由 Host 单向发送，`ThreadListChangedNotificationSchema` 拒绝 id 和额外字段。`ThreadListChanged` 仅允许 `{status: "changed"}` 或终止提示 `{status: "unavailable"}`。前者合并多次提交，要求从首页重新核对。后者要求撤下原目录。提示不提供 Thread、主体、时间、事件序号、分页游标、快照或正文。断线后重新挂接，不重放提示。

正式 Native Host 的签名目录入口仅使用 `thread/list` 和 `thread/read` 的元数据。列表允许归档筛选、页大小与同一范围下的续页，禁止 `query` 和 `includeInternal: true`。通用 Schema 仍供有相应权限的调用方使用。[isDirectoryThread](src/app/thread.ts) 只接受根来源，排除 `native-expert-task-read` 与 `native-expert-task-control` 管理线程。Host 在分页前实施限制，扩展收到快照后再核对原始身份。`activeTurnId` 为空只说明没有活动槽位。

ThreadListResultSchema 进一步拒绝单页重复 threadId 和混合 Profile，即使两个重复身份携带不同元数据也不能通过。页内 Profile 一致仍不证明它属于当前连接，服务端与 Client 必须分别核对真实授权范围。公共 thread/create 的结果只接受 root 来源，不能把内部 delegation 会话当作公共创建结果；thread/read 和 thread/resume 仍可在授权后返回内部线程。

所有参数严格拒绝额外字段和显式 undefined，不接受客户端传入 profileId、subjectId、grants 或委派父子关系。创建时请求 agentDefinitionId 只是配置选择，不能授予能力；driver 由服务端解析，读取/恢复不能通过参数覆盖 Agent/Driver。恢复也不接收 history、path、input 或 afterSeq，不隐式订阅事件；需要执行时通过 turn/start 显式提交新输入。

RPC id 只关联请求和响应。thread/create 尚未定义持久幂等键，Client 不能因创建响应丢失而盲目重试并声称只创建一次；Turn 接纳的 clientRequestId 已在 turn.ts 中定义。Schema 校验格式，不核对响应与请求的 ID/目标是否一致，关联检查由 Client 执行。

使用示例：

```ts
import {
  ThreadCreateRequestSchema,
  ThreadListRequestSchema,
  ThreadReadSuccessResponseSchema,
  ThreadResumeRequestSchema,
} from '@browseros/harness-protocol/app/thread'

// 创建请求不指定 Profile 或 Driver，由已认证服务端解析。
const threadCreateRequest = ThreadCreateRequestSchema.parse({
  jsonrpc: '2.0',
  id: 'ui:create:1',
  method: 'thread/create',
  params: { title: '读取页面标题', agentDefinitionId: 'orchestrator' },
})

// 默认查询由服务端排除已归档及内部委派线程。
const threadListRequest = ThreadListRequestSchema.parse({
  jsonrpc: '2.0',
  id: 'ui:list:1',
  method: 'thread/list',
  params: { limit: 20 },
})

// 假设服务端从同一读取边界返回以下快照。
const threadReadResponse = ThreadReadSuccessResponseSchema.parse({
  jsonrpc: '2.0',
  id: 'ui:read:1',
  result: {
    thread: {
      threadId: 'thr_1',
      profileId: 'profile-1',
      agentDefinitionId: 'orchestrator',
      driver: 'native-loop',
      title: '读取页面标题',
      archived: false,
      origin: { type: 'root' },
      createdAt: 1793491200000,
      updatedAt: 1793491201000,
    },
    activeTurnId: null,
    throughSeq: 12,
  },
})

// 恢复只定位线程，不携带旧输入；事件订阅后续单独建立。
const threadResumeRequest = ThreadResumeRequestSchema.parse({
  jsonrpc: '2.0',
  id: 'ui:resume:1',
  method: 'thread/resume',
  params: { threadId: threadReadResponse.result.thread.threadId },
})
```

类型从 Schema 单向推导；完整消息的 satisfies 只核对独立定义的消息类型，避免循环推导。源码附简短中文注释；测试见 [thread.test.ts](tests/app/thread.test.ts)，五组完整请求与响应及目录变化提示见 [thread.json](tests/app/fixtures/thread.json)。覆盖消息往返、ID、参数存在性、未知字段、权限字段注入、Driver 复用、来源关联、时间/序号边界、分页结果、getter 防护及静态类型。根会话的实际可见范围与订阅一致性另见[SQLite 目录观察](../storage/tests/integration/native-thread-list-watch-sqlite.test.ts)和[签名双面板验收](../storage/tests/acceptance/sidebar-thread-list-watch.ts)。

### `src/app/turn.ts`

源码：[turn.ts](src/app/turn.ts)。公开入口：`@browseros/harness-protocol/app/turn`。

该文件依据实施方案第 6、8.1–8.2、9.1、9.5 和 10.1 节定义一次被持久接纳的执行。它提供协议数据与校验；实际接纳、状态迁移、幂等记录、预算扣减、取消和终态提交属于后续 Core/Storage。一个 Thread 同时最多一个非终态 Turn，UI 断连只释放连接与订阅，不取消执行。

公共数据及辅助函数导出：

| 导出 | 用途 |
| --- | --- |
| `TurnStatusSchema`、`TurnStatus` | 九种执行状态 |
| `TurnTerminalStatusSchema`、`TurnTerminalStatus` | completed/failed/cancelled/interrupted 四种终态 |
| `isTerminalTurnStatus(status)` | 判断终态并收窄 TypeScript 类型，不执行状态迁移 |
| `TurnInputItemSchema`、`TurnInputItem` | 首期非空文本输入项 |
| `TurnInputSchema`、`TurnInput` | 至少一个输入项的有序数组 |
| `TurnBudgetLimitsSchema`、`TurnBudgetLimits` | 调用方请求的可选预算上限 |
| `TurnErrorSchema`、`TurnError` | 已接纳执行的脱敏错误摘要 |
| `TurnSchema`、`Turn` | 指定执行的公共数据 |
| `TurnSnapshotSchema`、`TurnSnapshot` | turn 与所属 Thread 的 throughSeq 一致读取快照 |

状态含义：

| 状态 | 含义 | 是否终态 |
| --- | --- | --- |
| `created` | 输入、幂等记录和接纳事实已经提交，尚未开始执行 | 否 |
| `running` | 驱动正在执行；首期父 Turn 等待本地子委派时也保持此状态 | 否 |
| `waiting_approval` | 执行等待持久审批决定 | 否 |
| `waiting_remote` | 驱动确实等待远端任务，不用于本地子委派 | 否 |
| `cancelling` | 取消已进入收尾，阻止后续执行并处理在途调用 | 否 |
| `completed` | 执行正常完成 | 是 |
| `failed` | 执行失败，必须有错误摘要 | 是 |
| `cancelled` | 显式取消完成 | 是 |
| `interrupted` | 进程异常等导致执行中断，恢复时提交终态 | 是 |

cancelling 仍占用 Thread 的活跃执行槽位，不能接纳另一轮。首期不定义 paused、waiting_child 或 steer 状态。Schema 只校验单个状态值及其数据组合，不验证两条历史记录之间的合法迁移；TurnController 必须按照方案执行状态机。isTerminalTurnStatus 的私有集合从终态 Schema 取值构建，不另外维护一份终态字符串清单。

Turn 字段均必填：

| 字段 | 要求与含义 |
| --- | --- |
| `threadId`、`turnId` | 非空持久身份，服务端验证目标与 Thread/Profile 授权关系 |
| `clientRequestId` | 非空客户端接纳幂等键，不等同单次连接 RPC id |
| `driver` | 复用 native-loop/acp/tool-task；本轮只有一个服务端固定的驱动 |
| `status` | 当前已提交的执行状态 |
| `acceptedSeq` | 正安全整数，本轮接纳事实所在的 Thread 事件序号 |
| `createdAt` | 持久接纳时间，非负安全整数 Unix 毫秒 |
| `startedAt` | Unix 毫秒或 null，开始时间不得早于 createdAt |
| `completedAt` | Unix 毫秒或 null，表示进入任一终态的时间，不得早于开始或接纳时间 |
| `error` | 严格的 code/message 对象或 null，不是 RPC error 对象 |

created 的 startedAt 必须为 null；running、waiting_approval、waiting_remote 和 completed 必须有 startedAt。取消尚未运行的执行、驱动启动失败或未观察到开始的异常中断允许 startedAt 为 null。终态必须有 completedAt，非终态必须为 null；异常恢复时记录服务端确认并提交终态的时间，不伪造实际进程崩溃时刻。

failed 必须有非空 code/message 错误摘要；interrupted 可有摘要，其余状态 error 必须为 null。执行错误 code 是开放的非空字符串，可表示 DRIVER_START_FAILED 等运行原因，不受 RPC 九类业务错误限制。服务端负责脱敏字符串内容；Schema 拒绝 stack、凭据对象或 retryable 等额外字段，也不据此授予自动重试工具或整轮执行的权限。

Turn DTO 不嵌入完整输入、Item、内部模型请求、DriverSession 句柄或有效授权，也不作为数据库表的完整镜像。Profile/Agent/配置 revision、生效预算及其他接纳上下文仍由服务端冻结并持久保存。TurnSnapshot 的 throughSeq 是所属 Thread 的正安全整数游标，不能小于 turn.acceptedSeq；created 可以停在接纳序号，其他八种状态必须严格晚于接纳序号，因为它们依赖后续状态事实。它不是 Turn 独立序号或分页 cursor。一致读取及事件接续仍由存储/订阅服务保证，正文和 Item 通过后续历史/事件接口读取。

输入采用 `[{ type: 'text', text: '...' }]`，至少一个项，每项 text 非空，保留原文、空白和顺序。首期尚未定义媒体、artifact、技能引用或工具结果输入；不接受任意 JSON 充当这些类型。消息字节、项数量及内容大小的容量限制由 Host/Core 实际配置和执行。

预算字段均可省略，不自动填默认值；budget 本身省略或为 `{}` 时沿用服务端策略：

| 字段 | 数值约束与用途 |
| --- | --- |
| `maxSteps` | 非负安全整数，模型 Loop 步数上限 |
| `maxModelAttempts` | 非负安全整数，模型请求及重试尝试上限 |
| `maxToolCalls` | 非负安全整数，工具调用次数上限 |
| `maxInputTokens` | 非负安全整数，本轮累计输入 token 上限 |
| `maxOutputTokens` | 非负安全整数，本轮累计输出 token 上限 |
| `timeoutMs` | 正安全整数，从持久接纳起计算的墙钟毫秒上限，包含审批和远端等待 |
| `maxConcurrency` | 正安全整数，本轮执行活动并发上限，不放宽单 Thread 互斥或委派限制 |
| `maxArtifactBytes` | 非负安全整数，本轮新产出 artifact 累计字节上限 |

计数、token 和字节上限允许 0，以表达禁止对应活动；时间和并发必须为正。预算请求只能与服务端、AgentDefinition 的限制求交，不能扩大权限或解除平台限制。外部 Driver 未报告的 token 不伪造精确用量，服务端需按真实能力治理；本 Schema 不实施计费或预算求交。

方法常量和参数/结果导出：

| 方法常量 | 参数导出 | 结果导出 |
| --- | --- | --- |
| `TURN_START_METHOD` | `TurnStartParamsSchema`、`TurnStartParams` | `TurnStartResultSchema`、`TurnStartResult` |
| `THREAD_TURN_READ_METHOD` | `ThreadTurnReadParamsSchema`、`ThreadTurnReadParams` | `ThreadTurnViewSchema`、`ThreadTurnView` |
| `TURN_READ_METHOD` | `TurnReadParamsSchema`、`TurnReadParams` | `TurnReadResultSchema`、`TurnReadResult` |
| `TURN_INTERRUPT_METHOD` | `TurnInterruptParamsSchema`、`TurnInterruptParams` | `TurnInterruptResultSchema`、`TurnInterruptResult` |

完整 RPC 消息导出：

| 方法 | 请求类型与校验 | 成功响应类型与校验 |
| --- | --- | --- |
| `turn/start` | `TurnStartRequest`、`TurnStartRequestSchema` | `TurnStartSuccessResponse`、`TurnStartSuccessResponseSchema` |
| `thread/turn/locate` | `ThreadTurnLocateRequestSchema` | `ThreadTurnLocateSuccessResponseSchema` |
| `agent/execution/read` | `AgentExecutionRequestSchema` | `AgentExecutionSuccessResponseSchema` |
| `thread/turn/read` | `ThreadTurnReadRequestSchema` | `ThreadTurnReadSuccessResponseSchema` |
| `turn/read` | `TurnReadRequest`、`TurnReadRequestSchema` | `TurnReadSuccessResponse`、`TurnReadSuccessResponseSchema` |
| `turn/interrupt` | `TurnInterruptRequest`、`TurnInterruptRequestSchema` | `TurnInterruptSuccessResponse`、`TurnInterruptSuccessResponseSchema` |

共 44 个公共导出。完整请求要求 jsonrpc="2.0"、有效 id、固定 method 和必填 params。所有对象严格拒绝未知字段和显式 undefined，先通过公共 JSON 守卫再校验业务字段；完整成功响应只接受 jsonrpc、id、result。类型从 Schema 单向推导，satisfies 只核对独立定义的完整消息类型，避免循环引用。

四种方法分别遵循下列约定。

- `turn/start`：必填 threadId、clientRequestId、input，可选 budget。结果为 threadId、turnId、固定 status="created" 和正整数 acceptedSeq；服务端须在输入、幂等记录和接纳事实同事务提交后响应，不能仅内存排队就报告成功，也不等待模型执行结束。
- 幂等规则：认证和目标授权检查后，识别 Profile/Thread 范围内的既有 clientRequestId。相同键及相同语义输入/预算返回原接纳凭据；相同键而输入或预算改变返回 REQUEST_ID_CONFLICT。新的请求键遇到非终态 Turn 返回 TURN_ALREADY_ACTIVE，不把第二个输入隐式追加到运行中的模型请求。去重须先辨认既有请求，不能把原请求的重试误报为新一轮并发。
- 接纳凭据的 created 描述原接纳事实，即使响应抵达或幂等重试时执行已结束，仍返回原凭据；当前状态通过 turn/read 或事件查询。网络重试保留 clientRequestId 及完整语义参数，RPC id 可另行生成；此规则不允许重放历史工具副作用。
- `thread/turn/locate` 接受 `{ threadId, throughSeq }`，返回 `{ reference }`。引用为 `{ threadId, turnId, acceptedSeq }` 或 `null`，以 `acceptedSeq - 1` 向前再查一条。禁止提供自报身份、正文、幂等键或未来水位。旧 Host 缺失时可从公开历史定位。

- `thread/turn/read` 接受严格的 `{ threadId, turnId, throughSeq }`。原生根会话的活动槽、显式定位或公开 Item 提供原执行 ID，已核对快照提供引用水位。Host 独立授权并返回当前 `ThreadTurnView`，只含 `threadId`、`turnId`、`acceptedSeq`、`status`、`createdAt`、`startedAt`、`completedAt` 和 `throughSeq`。`matchesThreadTurn` 核对原会话、原执行和 `acceptedSeq ≤ 引用水位 ≤ 当前持久水位`。当前状态可以比已安装的历史页新，不能用它推进正文游标。
- `ThreadTurnView` 与完整 `Turn` 共用九种状态和时间规则。只有 `completed`、`failed`、`cancelled` 和 `interrupted` 是终态。离槽、换轮、审批 Item 或取消接纳均不证明最终结果。签名产品仍将 `turn/read` 留给已授权工作区，不用它回退或补足私有字段。
- `turn/read`：必填 threadId 和 turnId，返回 TurnSnapshot。可以查询活跃或历史终态执行，服务端验证所属关系和权限。
- `turn/interrupt`：复用相同目标参数，必须同时提供 threadId 和预期 turnId。成功结果为 threadId、turnId、status、throughSeq；status 只能为 cancelling 或四种终态，throughSeq 是正整数已提交 Thread 游标。目标已经终态可返回该终态作为无操作确认；旧面板中断旧 Turn 不得取消同 Thread 的新 Turn。
- 中断确认不保证收到响应时执行已停止，也不承诺网页、远端任务或其他副作用已回滚。在途调用无法确认时保留独立的未知结果事实，Client 通过事件或查询观察收尾。实际 Driver 不支持所需中断时明确报告 CAPABILITY_UNSUPPORTED，不假报取消成功。

参数不接受 profileId、subjectId、grants、parentTurnId、turnId（start）、Driver/Agent/Provider 覆盖等字段。Agent、Driver 和工具范围在服务端 admission 解析并固定；更换绑定需独立 Thread 配置命令。前置失败复用 RPC 标准/业务错误；本次不增加新的 RPC 错误码。请求目标及响应 ID/目标的匹配、幂等比较、授权和执行能力检查均须由后续 Server/Client 实现，Schema 通过不代表这些行为已经发生。

使用示例：

```ts
import {
  isTerminalTurnStatus,
  TurnInterruptSuccessResponseSchema,
  TurnReadSuccessResponseSchema,
  TurnStartRequestSchema,
  TurnStartSuccessResponseSchema,
} from '@browseros/harness-protocol/app/turn'

// 网络重试保留 params，clientRequestId 与本次 RPC id 各司其职。
const turnStartRequest = TurnStartRequestSchema.parse({
  jsonrpc: '2.0',
  id: 'ui:turn:start:1',
  method: 'turn/start',
  params: {
    threadId: 'thr_1',
    clientRequestId: 'send_001',
    input: [{ type: 'text', text: '读取已授权页面的标题' }],
    budget: { maxSteps: 20, maxToolCalls: 60, timeoutMs: 180000 },
  },
})

// 此响应只确认持久接纳，实际返回值由服务端产生。
const turnStartResponse = TurnStartSuccessResponseSchema.parse({
  jsonrpc: '2.0',
  id: turnStartRequest.id,
  result: {
    threadId: 'thr_1',
    turnId: 'turn_1',
    status: 'created',
    acceptedSeq: 12,
  },
})

// 后续查询可以看到执行已经运行，接纳凭据不会被改写。
const turnReadResponse = TurnReadSuccessResponseSchema.parse({
  jsonrpc: '2.0',
  id: 'ui:turn:read:1',
  result: {
    turn: {
      threadId: 'thr_1',
      turnId: turnStartResponse.result.turnId,
      clientRequestId: turnStartRequest.params.clientRequestId,
      driver: 'native-loop',
      status: 'running',
      acceptedSeq: turnStartResponse.result.acceptedSeq,
      createdAt: 1793491200000,
      startedAt: 1793491200100,
      completedAt: null,
      error: null,
    },
    throughSeq: 15,
  },
})

// cancelling 仍不是终态，客户端继续观察指定执行的查询或事件。
const turnInterruptResponse = TurnInterruptSuccessResponseSchema.parse({
  jsonrpc: '2.0',
  id: 'ui:turn:interrupt:1',
  result: {
    threadId: 'thr_1',
    turnId: turnReadResponse.result.turn.turnId,
    status: 'cancelling',
    throughSeq: 16,
  },
})
const turnIsTerminal = isTerminalTurnStatus(turnInterruptResponse.result.status)
```

源码附简短中文注释。测试见 [turn.test.ts](tests/app/turn.test.ts)，四组完整 RPC 消息及启动失败数据见 [turn.json](tests/app/fixtures/turn.json)。覆盖消息往返、输入/预算、九种状态和终态分类、时间与错误一致性、接纳凭据、目标字段、Thread 游标关联、JSON getter 防护及静态类型。本次测试不模拟持久去重、真实预算治理、并发互斥或取消传播；这些行为需在后续 Core/Storage/App Server 集成验收。

### `src/app/chat-turn.ts`

公开子入口 `@browseros/harness-protocol/app/chat-turn`。[创建](src/app/chat-turn.ts)仅接受 `{}`，返回未归档的 `native-chat` 根会话。Driver 为 `native-loop`，初始水位 1，活动槽为空。创建本身不运行模型。

提交绑定 `threadId`、`expectedThroughSeq`、UUID v4 `clientRequestId` 和单项 `text`。[SignedTurnTextSchema](src/app/common.ts) 与专家文本共用，拒绝空白及孤立代理，保留首尾空白和换行。UTF-8 原文最多 4096 字节，编码成 JSON 字符串后最多 6144 字节。没有附件、工具、端点或模型选择字段。

核对用原文 SHA-256 的 64 位小写十六进制 `textDigest` 替代正文。返回 `{ receipt }`，原接纳须满足同一 Thread、`status=created` 和 `acceptedSeq=expectedThroughSeq+1`。`null` 仅表示这次查询未找到记录。同键改文或改水位返回 `REQUEST_ID_CONFLICT`，失效身份或新请求基于旧水位时拒绝。能力缺失不回退到其他写入口。执行状态继续读取 `thread/turn/read` 和固定窗口的公开历史。

### `src/app/expert-turn.ts`

公开子入口 `@browseros/harness-protocol/app/expert-turn`。`EXPERT_TURN_AGENT` 标识专用根线程，不能通过普通任务发送。新建、接纳、答复、停止分别复用原有的 `ThreadCreateResult`、`TurnStartResult`、`ApprovalRespondResult` 和 `TurnInterruptResult`。前述 [7 项专家请求](src/app/expert-turn.ts) 均由公共 Schema 表分派。未装配签名入口时返回能力不可用。已接纳请求键对应其他正文或目标时返回 `REQUEST_ID_CONFLICT`。读视图与原专家、原执行或派发证据不匹配时拒绝交付。已提交的决定可幂等核对，决定本身不代表已经发送。

### `src/app/workspace-read.ts`

`workspace/read/result` 复用 `TurnReadParams`。成功结果包含 `threadId`、`turnId`、`text`、原始 `bytes` 和 `omittedBytes`。`text` 为最多 8 KiB 的 UTF-8 前缀，其实际字节数加 `omittedBytes` 等于 `bytes`。已完成的空文件返回零字节预览。当前授予和确切原调用由宿主校验。 [请求和响应 Schema](src/app/workspace-read.ts)

`workspace/read/grant/current` 省略 `params`，只在兑换签名扩展票后开放。成功结果仅有 `workspaceId`，取值为当前授予 UUID 或 `null`。排队期间授予身份变化时使用原 RPC ID 返回 `STALE_RESOURCE`。 [当前授予 Schema](src/app/workspace-read.ts)

`workspace/read/grant/watch` 也支持严格参数 `{ releasable: true }`，此时成功回执带 UUID v4 `watchId`。`workspace/read/grant/unwatch` 仅接受 `{ watchId }`，在本连接按实例返回 `unsubscribed` 或 `not_found`。通知仍无参数。

已兑换签名票的连接可通过无参 `workspace/read/grant/watch` 开启本代授予提示。成功结果为 `{ "status": "watching" }`。Host 在启用回执之后发送 `workspace/read/grant/changed`，通知省略 `id` 和 `params`。接收方以 `workspace/read/grant/current` 复查实际授予。 [授予通知 Schema](src/app/workspace-read.ts)

协议版本 1 下提供固定工作区方法。`workspace/read/thread/create` 省略 `params`，返回 `ThreadCreateResult`。`workspace/read/start` 接受 `{ threadId, clientRequestId, workspaceId, path }`，返回 `TurnStartResult`。`workspaceId` 复用 Chromium 工作区授予回执中的 UUID，`path` 为相对路径，由原文件后端校验。请求均按封闭字段校验。状态查询与精确取消复用 `turn/read` 和 `turn/interrupt`。宿主按连接授予这些权限。 [工作区请求 Schema](src/app/workspace-read.ts)

固定 Browser Turn 同样使用版本 1。`browser/turn/thread/create` 省略 `params`，返回原 `ThreadCreateResult`。`browser/turn/start` 接受封闭字段 `{ threadId, clientRequestId, grantId, input, extraction? }`，返回原 `TurnStartResult`。授予 UUID 与文本输入复用既有 Schema，能力由 Host 按已认证连接提供。 [Browser Turn Schema](src/app/browser-turn.ts)

`browser/turn/admission` 只读核对网页原接纳。提纲必须同时给出原 `extraction`，摘要省略该字段。请求严格包含原 `threadId`、`clientRequestId`、完整 `input` 和 `browserGrantFingerprint`。指纹为 `SHA-256(UTF-8("browseros-browser-grant:v1\n" + grantId))` 的 64 位小写十六进制表示，前缀以一个 LF 结尾。不能传原 `grantId`、Tab、连接身份、额外字段或新授权。指纹仅供已授权读取时比较，没有派发能力。

成功响应为 `{ receipt: TurnStartResult | null }`。同主体、同 Host 代的原根请求完整匹配时返回原接纳回执。同键改动输入或指纹返回 `REQUEST_ID_CONFLICT`。显式 `null` 只表示本次读视图未见接纳，调用方应保留未确认状态。旧 Host 不支持该方法时也不能自动重发。 [请求与响应](src/app/browser-turn.ts) · [方法映射](src/app/methods.ts)

`browser/turn/interrupt` 显式取消已接纳的网页摘要或提纲根任务。请求严格包含原 `threadId`、`turnId` 和正整数 `acceptedSeq`，其余字段一律拒绝。签名连接身份由 Host 提供。响应沿用 [TurnInterruptResult](src/app/turn.ts)，只含同一 Thread 和 Turn、`status`、`throughSeq`。返回 `cancelling` 表示正在收尾。若原执行已经结束，返回该执行的实际终态。

原接纳和根归属不符时拒绝，不改投新的活跃 Turn。回执不确定时只用 `browser/turn/approval/read` 查看原根快照，核对接纳序号和事件水位。再次取消需要用户显式操作。 [请求定义](src/app/browser-turn.ts) · [方法与结果映射](src/app/methods.ts) · [完整报文](src/app/schema.ts)

`browser/turn/approval/read` 接受原回执的 `{ threadId, turnId }`，返回同一读视图的 `{ snapshot, pendingApproval }`。快照沿用 `TurnReadResult`，审批沿用 `PendingApproval` 并绑定同一 Thread 与 Turn。没有可交付的待决审批时该字段为 `null`。 [Browser Turn Schema](src/app/browser-turn.ts)

`browser/turn/approval/receipt/read` 接受原 `threadId`、`turnId`、`invocationId` 和 `approvalId`。查询返回 `{ receipt }`，其中回执沿用 `ApprovalRespondResult`。原身份已核对但当前没有持久决定时为 `null`，由设置页保留未确认状态。 [Browser Turn Schema](src/app/browser-turn.ts)

签名只读方法 `browser/turn/delegation/read` 与原根取消共用严格目标 `{ threadId, turnId, acceptedSeq }`。只能指定原根任务，额外传入子任务、审批、工具、授权或身份字段均为无效参数。已认证但没有 Browser 控制器时返回 `CAPABILITY_UNSUPPORTED`，无法匹配原接纳或证据冲突时返回 `STALE_RESOURCE`。查询不需要原文档仍存活，没有授予或重放能力。

成功结果回显上述三个字段、父流 `throughSeq` 和 `delegation`。水位不得早于接纳，有委派时必须更晚。`delegation: null` 仅表示当前没有可核对的委派。其余情况返回以下只读投影。

| 字段 | 含义 |
| --- | --- |
| `approval` | 原审批记录，取 `pending`、`approve_once`、`reject`、`expired` 或 `cancelled`。不能据此显示可操作的审批按钮。 |
| `status` | 原 `delegate_agent` 的 `ToolInvocationStatus`，独立于根 Turn。 |
| `child` | 无子接纳时为 `null`。有子任务时须有原批准，返回原子 Turn 的 `status` 和独立的 `throughSeq`。 |
| `child.settled` | 父流已提交且核对了 `delegation/settled`。此时子任务必须处于终态。子任务进入终态时水位至少为 3。 |
| `child.axStatus` | 原生 AX 快照的 `ToolInvocationStatus`，无可核对调用时为 `null`。子任务完成时不能声称 AX 仍在准备、授权或派发。快照失败和子任务完成可以同时成立。 |

本方法不返回子执行标识、参数、原始输出、摘要或错误详情。根任务状态、正文和审批回执沿用各自权限与方法。 [契约](src/app/browser-turn.ts) · [严格请求与响应测试](tests/app/schema.test.ts)

委派观察可加 `releasable: true`。安装监听后 Host 为本连接的本次绑定发放 UUID v4 `watchId`，后续提示携带同一标识。旧调用无此字段。`browser/turn/delegation/unwatch` 同时要求 `threadId`、`turnId`、`acceptedSeq` 和 `watchId`。命中且排空后返回 `unsubscribed`，失配或已结束返回 `not_found`。未请求实例的旧监听只能依靠终态或断开回收。

签名只读方法 `browser/turn/delegation/watch` 使用与详情查询相同的严格原根目标 `{ threadId, turnId, acceptedSeq }`。成功回执为 `{ status: "watching" }` 或 `{ status: "ended" }`。原根已经结束时直接返回后者。每条连接同时只允许一个在准备或已启用的委派观察，占一个现有订阅名额。能力缺失返回 `CAPABILITY_UNSUPPORTED`，重复申请或名额不足返回可重试的 `HOST_UNAVAILABLE`。

回执之后，`browser/turn/delegation/changed` 通知的 `params` 在未请求可释放观察时仅含相同的 `status`，省略 `id`。父子流的多次变化可以合并。收到回执或提示都要用原接纳补读 `browser/turn/delegation/read`。`ended` 仅结束观察，最后一次回读仍须校验。通知不含事件、游标或工具状态，不能据此判断根任务、委派或 AX 是否成功。断线失去本代监听，重连重新申请。[方法与通知映射](src/app/methods.ts) · [完整消息校验](src/app/schema.ts)

`browser/turn/result/read` 接受原 `{ threadId, turnId }` 并返回 `{ summary }`。有正文时返回原 Thread、Turn、`acceptedSeq`、`itemId`、`itemSeq`、`throughSeq` 和最多 64 KiB 的完整 UTF-8 文本。Item 序号晚于接纳序号且小于等于读水位。原任务缺少可交付正文时返回 `summary: null`。正文授权由 Host 核对。 [Browser Turn Schema](src/app/browser-turn.ts)

`workspace/read/admission` 复用提交参数，返回 `{ receipt: TurnStartResult | null }`。若当前授权读视图查到完整匹配的已提交接纳，则返回原回执。同键变更路径或授予会返回 `REQUEST_ID_CONFLICT`。空回执只表示本次读视图中未查到提交，调用不会接纳或派发。 [工作区响应 Schema](src/app/workspace-read.ts)

### `src/app/approval.ts`

源码：[approval.ts](src/app/approval.ts)。公开入口：`@browseros/harness-protocol/app/approval`。

该文件依据实施方案第 8.1–8.2、9.1、10 和 13 节定义审批的公共数据与独立决定请求。待决审批必须由服务端持久保存，后续通过 approval/requested 持久事件及授权查询恢复；本文件提供可复用 DTO，不实现事件 envelope、读取方法、待决表或实际审批服务。

全部 13 个公共导出：

| 导出 | 用途 |
| --- | --- |
| `APPROVAL_RESPOND_METHOD` | 固定方法名 approval/respond |
| `ApprovalDecisionSchema`、`ApprovalDecision` | approve_once 或 reject 的封闭决定集合 |
| `PendingApprovalSchema`、`PendingApproval` | 服务端发布的待决审批及展示说明 |
| `ApprovalRespondParamsSchema`、`ApprovalRespondParams` | 四个目标标识及一次性决定 |
| `ApprovalRespondResultSchema`、`ApprovalRespondResult` | 已持久记录决定的提交凭据 |
| `ApprovalRespondRequest`、`ApprovalRespondRequestSchema` | 完整独立 RPC 请求及校验 |
| `ApprovalRespondSuccessResponse`、`ApprovalRespondSuccessResponseSchema` | 完整成功响应及校验 |

决定约定：

| 决定 | 含义 |
| --- | --- |
| `approve_once` | 仅同意该审批原绑定的具体调用一次，不扩大到其他调用、参数、页面或未来会话 |
| `reject` | 拒绝该操作；不隐式中断整个 Turn，若要停止执行需独立调用 turn/interrupt |

不提供永久放行、会话级放行、策略修改、自动批准或 cancel 等决定。初始化 approvalResponses 仅声明客户端支持提交审批，不能作为主体有权批准的证明；模型或 Orchestrator 也不能因持有审批 ID 就代用户批准。

PendingApproval 的字段如下，除 delegationId 外均必填：

| 字段 | 要求与含义 |
| --- | --- |
| `approvalId` | 服务端生成的非空持久审批身份，与 RPC id 分开 |
| `profileId` | 服务端绑定的非空 Profile 身份 |
| `threadId`、`turnId`、`invocationId` | 非空实际执行身份及工具调用关联，不能以父执行代替子执行 |
| `toolName` | 非空工具名称 |
| `reason` | 非空审批原因，供用户理解本次操作 |
| `argumentsDigest` | 非空规范化参数摘要，作为不透明字符串原样保留，不限定摘要算法 |
| `argumentsSummary` | 脱敏的可读参数说明，允许空字符串，不传递完整内部参数或凭据 |
| `resourceScopeSummary` | 非空可读资源范围说明，不能作为有效 grant 或机器授权规则 |
| `policyRevision` | 非空策略绑定版本，不限定具体版本字符串格式 |
| `requestedAt`、`expiresAt` | 非负安全整数 Unix 毫秒，expiresAt 必须严格晚于 requestedAt |
| `delegationId` | 可选的非空父委派记录；子审批仍使用实际子 Thread/Turn/invocationId |

DTO 只表示待决数据，不混入已批准、已消费等数据库状态。Schema 校验字段格式和时间先后，不读取本机时钟，也不保证记录此刻仍待决或未过期。真实参数摘要、机器资源范围、权限主体、策略版本及有效期由服务端绑定；展示说明不参与授权。approvalId 发行后不能原地替换其绑定内容，若需改变参数或资源应重新判定并创建新的审批身份。当前策略与撤权仍须在决定提交和实际派发前重新检查。

请求 params 必填以下五项：

| 字段 | 要求 |
| --- | --- |
| `approvalId` | 非空目标审批身份，作为决定去重依据 |
| `threadId`、`turnId`、`invocationId` | 非空预期实际执行身份，由服务端与审批记录核对 |
| `decision` | approve_once 或 reject |

请求不能覆盖 Profile、subject、delegation、参数摘要、策略、资源范围、有效期或 grants，也不接受额外 clientRequestId；审批决定以持久 approvalId 及原决定去重。完整请求还必须有 jsonrpc="2.0"、有效 id 和固定 method；不接受没有 id 的通知或长期挂起的服务端请求响应来保存决定。

成功 result 的八个字段均必填：approvalId、threadId、turnId、invocationId 确认目标；decision 确认原决定；status 固定为 recorded；decidedAt 为非负安全整数 Unix 毫秒；decidedSeq 为原决定事实所在的正安全整数 Thread 事件序号。reject 也能得到 recorded，表示拒绝决定提交成功。decidedSeq 属于实际审批线程，不是当前 throughSeq、分页 cursor 或父线程游标；同一决定重试保留原 decidedAt/decidedSeq。

提交凭据不表示审批当前仍有效、已消费或工具已执行，不包含 grant、工具结果和新的 Turn 状态。完整成功响应只包含 jsonrpc、id、result，与 error 互斥。Client 负责请求/响应 ID、目标及决定关联；Schema 不比较两条消息或跨记录的时间。所有对象先通过公共 JSON 守卫，再严格校验字段，拒绝未知字段和显式 undefined；类型由 Schema 单向推导，完整消息的 satisfies 不形成自引用。

后续 ApprovalService/ToolExecutor 必须实现以下行为，本次 Schema 测试不替代这些验收：

- 先验证已认证主体有权回答实际 Profile/Thread/Turn/invocation 的审批，核对不可变绑定及当前有效性。参数、资源、策略、撤权或 Turn 生命周期变化后重新判定，不能直接信任客户端回传的 ID 或“用户点击了批准”。
- 首次回答仍待决且有效的审批时，同事务提交决定、审批状态与持久事件，之后返回 recorded；一次性批准的消费与调用绑定由同一权威存储维护，不能因网络重试再次派发工具。
- 相同目标及同一决定可返回原提交凭据，不新建事实或重复消费；当前访问授权与绑定仍须检查。若决定已记录且此后审批到期、授权撤销或 Turn 已结束，相同重试至多确认已发生的历史决定，不能据此恢复权限或再次执行。待决审批失效时不能作为新的批准接纳。
- 同一审批试图改为另一决定时返回 REQUEST_ID_CONFLICT；待决审批过期返回 APPROVAL_EXPIRED；目标、参数或资源绑定失效、Turn 结束或取消中返回 STALE_RESOURCE；主体无权审批或已撤权返回 PERMISSION_DENIED。Driver 无法提供所需审批桥接时使用 CAPABILITY_UNSUPPORTED。本次复用已有业务错误，不增加数字码。
- 拒绝使该操作不可派发，执行可按自身规则继续解释或结束；UI 断连不自动允许或拒绝。实际派发前再次检查运行状态、权限和一次性批准，不能把提交凭据当成可复用 capability。
- 子审批携带 delegationId 说明来源，决定仍提交到实际子 Thread/Turn/invocation；父 Orchestrator 无权扩展已有批准到新参数或新页面。

使用示例：

```ts
import {
  ApprovalRespondRequestSchema,
  ApprovalRespondSuccessResponseSchema,
  PendingApprovalSchema,
} from '@browseros/harness-protocol/app/approval'

// 假设这些待决数据已由服务端持久保存并经授权发布。
const pendingApproval = PendingApprovalSchema.parse({
  approvalId: 'approval_1',
  profileId: 'profile-1',
  threadId: 'thr_1',
  turnId: 'turn_1',
  invocationId: 'call_1',
  toolName: 'browser.act',
  reason: '需要确认本次页面写操作',
  argumentsDigest: 'args-digest-1',
  argumentsSummary: '填写已确认的文本',
  resourceScopeSummary: '当前授权页面中的指定输入框',
  policyRevision: 'policy-rev-1',
  requestedAt: 1793491200000,
  expiresAt: 1793491380000,
})

// 用户明确选择后，客户端通过独立请求提交本次决定。
const approvalRespondRequest = ApprovalRespondRequestSchema.parse({
  jsonrpc: '2.0',
  id: 'ui:approval:1',
  method: 'approval/respond',
  params: {
    approvalId: pendingApproval.approvalId,
    threadId: pendingApproval.threadId,
    turnId: pendingApproval.turnId,
    invocationId: pendingApproval.invocationId,
    decision: 'approve_once',
  },
})

// 以下是假设服务端完成校验并提交后的响应，只确认决定已记录。
const approvalRespondResponse = ApprovalRespondSuccessResponseSchema.parse({
  jsonrpc: '2.0',
  id: approvalRespondRequest.id,
  result: {
    ...approvalRespondRequest.params,
    status: 'recorded',
    decidedAt: 1793491202000,
    decidedSeq: 20,
  },
})
```

源码附简短中文注释。测试见 [approval.test.ts](tests/app/approval.test.ts)，待决/子委派数据、完整请求/响应及过期错误见 [approval.json](tests/app/fixtures/approval.json)。覆盖 JSON 往返、ID 与必填参数、一次性决定、禁止覆盖绑定、时间边界、实际父子身份、提交凭据、既有错误兼容、getter 防护和静态类型。真实审批持久化、并发决定冲突、到期/撤权、重连恢复、一次性消费及禁止重复派发须在后续模块集成验证。

### `src/app/item.ts`

源码：[item.ts](src/app/item.ts)。公开入口：`@browseros/harness-protocol/app/item`。

该文件依据实施方案第 6、8.2、9.1、9.3、9.5、9.8 和 14 节定义公共展示单元，供后续历史分页与事件载荷复用。ThreadItem 是事件可重建的展示投影，本文件不新增 RPC 方法，也不执行工具、消费审批、读取 artifact 或启动专家任务。UI transcript 与内部模型上下文分别管理，不直接使用 SDK/UIMessage 类型作为此协议。

全部 28 个公共导出：

| 导出 | 用途 |
| --- | --- |
| `AssistantMessageStatusSchema`、`AssistantMessageStatus` | in_progress/completed/interrupted 三种助手文本状态 |
| `ToolInvocationStatusSchema`、`ToolInvocationStatus` | 工具调用的七种事实状态 |
| `ApprovalItemStatusSchema`、`ApprovalItemStatus` | pending/decided/expired/cancelled 四种审批卡片状态 |
| `ItemErrorSchema`、`ItemError` | 复用 TurnErrorSchema 的 code/message 脱敏摘要格式 |
| `DelegationReferenceSchema`、`DelegationReference` | 父工具 Item 上的本地子执行引用 |
| `UserMessageItemPayloadSchema`、`UserMessageItemPayload` | 用户输入载荷 |
| `AssistantMessageItemPayloadSchema`、`AssistantMessageItemPayload` | 可见助手文本载荷 |
| `ToolCallItemPayloadSchema`、`ToolCallItemPayload` | 同一工具调用的状态、结果摘要及附件引用 |
| `ApprovalItemPayloadSchema`、`ApprovalItemPayload` | 原审批请求及决定记录 |
| `ContextCompactionItemPayloadSchema`、`ContextCompactionItemPayload` | 压缩覆盖区间、投影版本与公开说明 |
| `ExpertTaskReferenceItemPayloadSchema`、`ExpertTaskReferenceItemPayload` | 本地 RemoteTaskBinding 与专家目录引用 |
| `ArtifactReferenceItemPayloadSchema`、`ArtifactReferenceItemPayload` | artifact 展示引用 |
| `ItemPayloadSchema`、`ItemPayload` | 按 type 收窄的七类载荷联合 |
| `ThreadItemSchema`、`ThreadItem` | 公共身份、时间、事件序号和载荷组成的完整投影 |

ThreadItem 的九个字段均必填：

| 字段 | 要求与含义 |
| --- | --- |
| `profileId`、`threadId`、`itemId` | 服务端确定的非空持久身份，itemId 不作为客户端执行参数 |
| `turnId` | 非空执行身份或显式 null；导入的消息和线程级附件允许尚无执行关联 |
| `createdAt`、`updatedAt` | 非负安全整数 Unix 毫秒，updatedAt 不得早于 createdAt |
| `createdSeq`、`lastSeq` | 所属 Thread 的正安全整数事件序号，lastSeq 不得小于 createdSeq |
| `payload` | 下表中的一种严格载荷，不能用任意 JSON 替代 |

createdSeq 表示创建此 Item 的事实，lastSeq 表示该投影最后应用的事实。它们不是数组位置、分页 cursor 或跨 Thread 全局时钟；查询快照的 throughSeq 仍在外层查询协议中定义。工具、审批、压缩和专家任务引用必须有 turnId；仅 user_message、assistant_message、artifact_reference 允许 null，不能为导入历史伪造真实运行身份。真实关联存在性、Profile 授权、事件顺序和投影重建仍由服务端执行。

七种载荷：

| type | 字段与用途 |
| --- | --- |
| `user_message` | content 复用 TurnInputSchema：至少一个有序的非空文本输入项，保留原文与空白 |
| `assistant_message` | text 为用户可见字符串，流式开始及无可见输出时可为空；status 为助手文本状态 |
| `tool_call` | invocationId、toolName、argumentsDigest、argumentsSummary、status、resultSummary、error、artifactIds，以及可选 delegation |
| `approval` | status、request、resolution；原请求和凭据复用已有审批 Schema |
| `context_compaction` | fromSeq、throughSeq、projectorVersion、summary，描述已覆盖历史及公开压缩说明 |
| `expert_task_reference` | remoteTaskBindingId、expertId、expertRevision、label，只引用已绑定专家任务 |
| `artifact_reference` | artifactId、label，只引用受授权管理的附件 |

各对象拒绝未知字段，必填字符串身份非空；工具参数/结果摘要、助手文本与压缩说明允许空字符串。所有值先通过公共 JSON 守卫，拒绝 getter、非 JSON 值、循环引用和显式 undefined。ItemPayloadSchema 组合七个已校验 Schema；TypeScript 可按 payload.type 收窄，未知类型不会静默成为自由 JSON。类型均由 Schema 单向推导，不使用自引用 satisfies。

助手的 in_progress/completed/interrupted 只描述这条文本的展示完成情况。取消、失败或崩溃导致的部分文本使用 interrupted，整轮的具体终态和原因仍查询 Turn，不能从消息状态宣告 Turn 成功。

工具调用的约定：

- prepared、authorized、dispatched 表示准备、授权和派发阶段，resultSummary 必须为 null、error 为 null，artifactIds 必须为空，不能提前报告结果。
- succeeded 必须有字符串 resultSummary（允许为空），error 为 null；failed 和 indeterminate 必须有 code/message 错误摘要，允许保留部分结果摘要及附件引用。cancelled 的 error 为 null，可保留已经记录的部分输出。
- resultSummary、argumentsSummary 只是脱敏可读摘要，不是完整工具输出或可直接执行的参数。argumentsDigest 为服务端规范化参数的不透明绑定摘要；artifactIds 是非空身份数组，实际内容和访问权限另行查询。
- 同一调用通过 invocationId 关联调用/结果并更新同一个 Item，不为结果另建一套执行身份。已派发却无法确认结果时保留 indeterminate，不能因本地超时或断连改成成功、失败或已回滚；历史状态迁移与派发事实由 Executor/Storage 验证，单条 DTO 不能证明这些行为。
- delegation 可省略，提供时包含非空 delegationId、targetAgentId、childThreadId、childTurnId。子 Thread/Turn 必须与父 Item 的执行身份分别不同。完整父子记录、实例、预算和权限由委派服务维护；此引用用于展开子线程，不复制子 transcript，也不声明子执行已完成。

审批卡片的约定：

- request 保存原 PendingApproval 数据，不表示读取历史时它此刻仍待决；卡片状态为 pending、expired、cancelled 时 resolution 必须为 null，decided 时必须有原 ApprovalRespondResult 提交凭据。
- 凭据的 approvalId/threadId/turnId/invocationId 必须与 request 一致，原 decidedAt 必须在 `[requestedAt, expiresAt)` 内。request 的 profileId/threadId/turnId 还必须与外层 Item 一致，不能把其他执行的批准展示到本条卡片。
- decidedSeq 必须严格晚于外层 createdSeq，且不能超过 lastSeq；审批卡先由原请求事实创建，后记录决定，不能展示早于卡片或与创建事实共用序号的决定。updatedAt 不得早于 decidedAt；展示批准与拒绝都使用 decided 状态，由凭据中的 decision 区分。
- 卡片保存决定历史，批准后即使当前授权失效，也不能把历史卡片当作有效 grant。当前有效性、一次性消费和取消仍由审批/执行服务判定。

压缩的 fromSeq/throughSeq 为正整数闭区间，throughSeq 不得小于 fromSeq，且必须严格小于外层 createdSeq，不能覆盖压缩记录自身或未来事件。projectorVersion 为正整数，Schema 校验格式，实际支持版本由服务端判断。summary 只允许放可向用户展示的压缩说明，不直接公开内部模型摘要或系统指令；压缩不删除原始日志。

专家引用只携带本地 remoteTaskBindingId、固定 expertId/revision 和非空 label。远端 Task 生命周期独立于本地 Turn，此载荷不伪造远端 completed 状态，也不携带凭据或直连地址。artifact 引用只携带非空 artifactId/label，不含任意路径、URL、base64 内容或可用性断言；完整 ArtifactRef、保留和访问规则随后续 artifact 协议补齐。服务端应按真实绑定与访问范围解析这些不透明身份。

使用示例：

```ts
import { createPaginationResultSchema } from '@browseros/harness-protocol/app/common'
import { ThreadItemSchema } from '@browseros/harness-protocol/app/item'

// 展示文本已经应用到 Thread 的第 14 条事件。
const assistantItem = ThreadItemSchema.parse({
  profileId: 'profile-1',
  threadId: 'thr_1',
  turnId: 'turn_1',
  itemId: 'item_assistant_1',
  createdAt: 1793491201000,
  updatedAt: 1793491202000,
  createdSeq: 13,
  lastSeq: 14,
  payload: {
    type: 'assistant_message',
    text: '正在读取页面标题',
    status: 'in_progress',
  },
})

// 工具已经派发但结果无法确认，保留明确的未知状态。
const toolItem = ThreadItemSchema.parse({
  profileId: 'profile-1',
  threadId: 'thr_1',
  turnId: 'turn_1',
  itemId: 'item_tool_1',
  createdAt: 1793491202000,
  updatedAt: 1793491203000,
  createdSeq: 15,
  lastSeq: 20,
  payload: {
    type: 'tool_call',
    invocationId: 'call_1',
    toolName: 'browser.act',
    argumentsDigest: 'args-digest-1',
    argumentsSummary: '填写已确认的文本',
    status: 'indeterminate',
    resultSummary: null,
    error: { code: 'RESULT_INDETERMINATE', message: '无法确认已派发操作的结果' },
    artifactIds: [],
  },
})

// 历史协议可以复用同一 Item 定义，不另建消息或工具结果类型。
const ItemPageSchema = createPaginationResultSchema(ThreadItemSchema)
const itemPage = ItemPageSchema.parse({
  items: [assistantItem, toolItem],
  nextCursor: null,
})

// type 判别字段会收窄载荷类型。
if (toolItem.payload.type === 'tool_call') {
  const invocationId = toolItem.payload.invocationId
}
```

源码附简短中文注释。测试见 [item.test.ts](tests/app/item.test.ts)，公共元数据、七种载荷和委派组合样例见 [item.json](tests/app/fixtures/item.json)。覆盖独立/联合 Schema、JSON 往返、严格字段、消息、工具结果未知、审批串用与游标/时间一致性、压缩范围、领域引用、分页工厂、getter 防护及静态类型。实际投影器、事件 delta/完成收敛、历史服务、调用/审批消费及跨 Profile 访问仍需后续模块实现和验收。

### `src/events/envelope.ts`

源码：[envelope.ts](src/events/envelope.ts)。公开入口：`@browseros/harness-protocol/events/envelope`。

该文件依据实施方案第 8.1–8.2、9.1、9.4 和 15.2 节定义 Thread 持久事件的公共格式。事件是服务端已经提交的事实，不是 RPC 请求/响应、进程内 Hook 或可以重新执行的工具命令。首批具体事件名、载荷及关联规则已由 lifecycle.ts 定义；持久提交、序号分配、广播和回放由 Core/Storage 实现。

全部 14 个公共导出：

| 导出 | 用途 |
| --- | --- |
| `HARNESS_EVENT_SCHEMA_VERSION`、`HarnessEventSchemaVersion` | 当前事件格式版本 1 及其字面量类型 |
| `ThreadEventSeqSchema`、`ThreadEventSeq` | 已提交事件的正安全整数 Thread 内序号 |
| `ThreadEventCursorSchema`、`ThreadEventCursor` | 非负安全整数读取边界，允许 0 |
| `EventTimestampSchema` | UTC ISO 8601 三位毫秒时间校验 |
| `HarnessEventTypeSchema` | 基础非空事件名称校验，不代表已知事件集合 |
| `HarnessEventEnvelopeShape` | 冻结的公共 Zod 字段定义，供具体事件复用和收紧关联 |
| `HarnessEventEnvelopeSchema`、`HarnessEventEnvelope` | 仅含公共元数据的严格对象校验及推导类型 |
| `HarnessEvent<TType, TPayload>` | 公共元数据加固定名称/JSON 载荷的独立泛型类型 |
| `createHarnessEventSchema(type, payloadSchema)` | 组合固定事件名、具体载荷与公共元数据的工厂 |
| `HarnessEventSchema` | 完整事件的基础格式校验，payload 为合法 JSON 值 |

公共元数据字段：

| 字段 | 要求与含义 |
| --- | --- |
| `schemaVersion` | 必填且精确等于当前版本 1；拒绝字符串、旧版及未来版 |
| `eventId` | 必填非空持久事件身份，唯一性由存储保证，不等同 RPC id |
| `profileId`、`threadId` | 必填非空服务端归属；非 Thread 领域聚合不能借用此游标 |
| `seq` | 必填正安全整数，从 1 开始；同 Thread 的单调性与唯一性由事务保证 |
| `turnId`、`itemId`、`causationId` | 可省略的非空关联身份，提供时不接受 null 或 undefined |
| `occurredAt` | 必填 UTC 时间，固定为 YYYY-MM-DDTHH:mm:ss.sssZ 格式 |

HarnessEventEnvelopeSchema 只校验以上元数据，严格拒绝额外 type/payload。完整事件使用 HarnessEventSchema，除元数据外还必须显式提供非空 type 和 JSON payload；payload 可为 null、对象、数组或其他合法 JSON 值。类型中 optional 关联表示未提供，区别于 ThreadItem 的显式 turnId:null。线程级事件可以没有 Turn；线程级 Item 事件允许有 itemId 而没有 turnId，具体执行事件再按业务收紧。

事件时间不接受数字时间戳、缺失毫秒、非三位小数、本地时间或 +08:00 等偏移写法，不执行 trim、时区转换或本机时钟比较；四位年份范围内通常可直接使用 Date.toISOString() 的输出。日期合法性包含闰年判断。事件先后仍使用所属 Thread 的 seq，不能按 occurredAt 排序来替代事实顺序，也不要求不同事件的时间严格递增。

ThreadEventCursorSchema 用于 afterSeq/throughSeq 这样的已读取边界：0 表示尚无已应用事件，不意味着存在 seq=0 的事实。事件序号与读取边界均拒绝负数、小数、非有限数和不安全整数；它们的 TypeScript 类型只是 number 别名，实际 Thread/授权关联仍由服务端核对。列表分页的 cursor 继续使用 common.ts 的不透明字符串，Job/Workflow/Goal 使用独立 DomainEvent，catalogRevision 和 hostEpoch 也不能混入此格式。

版本分别管理：本模块仅接受 HARNESS_EVENT_SCHEMA_VERSION=1；应用协议版本和 JSON-RPC 版本仍分别为 1、"2.0"。Host 初始化时应如实填报 eventSchemaVersion；InitializeResultSchema 保留正整数报告格式，客户端需要另外判断支持范围，这不意味着当前事件 Schema 能接受任意已报告版本。遇到未来事件格式拒绝处理/写入，不能因初始化报告合法就假设可兼容。

工厂与基础 Schema 的边界：

- HarnessEventSchema 只负责公共结构和 JSON 合法性。它允许未注册的非空 type 作为格式数据通过，因此不能直接作为“已知生命周期事件”或安全回放/写入的最终校验入口。lifecycle.ts 已固定首批已知事件并检查具体载荷和关联，未知控制事件不能静默跳过。当前未定义 ignorable 标记，额外传入会被拒绝。
- createHarnessEventSchema 固定一个事件名，并使用业务 payloadSchema 校验载荷。构造时拒绝空事件名；业务 Schema 输入/输出类型限定为 JSON 值，保留事件名称字面量与具体载荷类型。元数据、type、payload 全部使用严格对象校验。
- 私有 eventInputSchema 先校验原输入是合法 JSON，并要求它自身显式持有 payload，防止业务 Schema 的回退将缺失载荷补成合法事件。载荷使用 nonoptional，转换后再次执行 JSON 守卫，数值溢出成 Infinity 或生成 getter 等非 JSON 输出仍被拒绝。
- 公共 HarnessEventEnvelopeShape 是 Schema 组合字段，不是可发送的事件数据；其对象冻结避免误改公共定义。具体事件可在新的 strictObject 中复用字段，并将 turnId/itemId 改成必填；组合的最外层仍应先经过 JsonValueSchema，不能绕过 getter/非 JSON 防护。
- HarnessEventEnvelope 从 Schema 单向推导；HarnessEvent 是独立泛型组合类型，satisfies 只核对工厂与基础完整事件的输出，不引用自身 Schema 推导类型。

公共格式不证明 profileId 的真实性、事件与 payload 的执行身份一致、seq 已提交/连续、eventId 唯一或因果关联存在。后续服务须在授权 scope 内分配和读取事实，同事务提交后再广播；重复交付去重、缺口识别、游标过期和 backlog/live 原子交接随事件流与存储实现。本次也不提供非 Thread 聚合事件、订阅通知或网络传输。

使用示例（example/* 只用于演示组合，不是已发布的生命周期事件名称）：

```ts
import { z } from 'zod'
import {
  createHarnessEventSchema,
  HARNESS_EVENT_SCHEMA_VERSION,
  HarnessEventEnvelopeSchema,
  ThreadEventCursorSchema,
} from '@browseros/harness-protocol/events/envelope'

// 固定名称并细化载荷，公共元数据复用同一套规则。
const TextChangedEventSchema = createHarnessEventSchema(
  'example/text_changed',
  z.strictObject({ text: z.string() }),
)
const textChangedEvent = TextChangedEventSchema.parse({
  schemaVersion: HARNESS_EVENT_SCHEMA_VERSION,
  eventId: 'event_14',
  profileId: 'profile-1',
  threadId: 'thr_1',
  seq: 14,
  turnId: 'turn_1',
  itemId: 'item_1',
  causationId: 'event_13',
  occurredAt: '2026-11-01T00:00:01.000Z',
  type: 'example/text_changed',
  payload: { text: '已读取页面标题' },
})

// 单独校验元数据时，先拆出 type 和 payload。
const { type: eventType, payload: eventPayload, ...eventMetadata } = textChangedEvent
const checkedEventMetadata = HarnessEventEnvelopeSchema.parse(eventMetadata)

// 第一次读取可以从 0 开始；读取成功后再按已应用事实更新边界。
const initialEventCursor = ThreadEventCursorSchema.parse(0)
const appliedEventCursor = ThreadEventCursorSchema.parse(textChangedEvent.seq)
```

源码附简短中文注释。测试见 [envelope.test.ts](tests/events/envelope.test.ts)，元数据、线程级/关联事件及未注册名称的格式样例见 [envelope.json](tests/events/fixtures/envelope.json)。覆盖版本、身份/可选字段、序号与游标、UTC 日期、JSON 往返、显式载荷、具体名称/载荷工厂、转换后 JSON 防护、字段收紧、初始化/Item 组合及静态类型。事务、授权、完整生命周期语义和真实回放/订阅仍需后续模块集成验证。

### `src/events/lifecycle.ts`

源码：[lifecycle.ts](src/events/lifecycle.ts)。公开入口：`@browseros/harness-protocol/events/lifecycle`。

该文件依据实施方案第 6、8.1–8.2、9 和 14 节定义首批 15 种核心生命周期事件。它复用 envelope 字段及 Thread/Turn/Item/审批 DTO，校验单条事实的结构与可观察关联，不实现持久接纳、真实状态机、投影器、审批消费或消息广播。模型 attempt、usage、导入及其他领域事件随对应协议明确新增，不能使用基础格式或自由 JSON 作为未知事件回退。

公共集合导出：

| 导出 | 用途 |
| --- | --- |
| `HARNESS_LIFECYCLE_EVENT_TYPES` | 15 个具名事件常量，与 RPC 方法名分别管理 |
| `HarnessLifecycleEventTypeSchema`、`HarnessLifecycleEventType` | 封闭的已知事件名校验及类型 |
| `HarnessLifecycleEventSchema`、`HarnessLifecycleEvent` | 全部已知事件的 Schema 联合及按 type 收窄的类型 |

每个具体事件另提供 Schema 和单向推导类型，共 35 个公共导出：

| 事件名 | Schema 与类型 | 严格 payload |
| --- | --- | --- |
| `thread/created` | `ThreadCreatedEventSchema`、`ThreadCreatedEvent` | thread: Thread |
| `turn/created` | `TurnCreatedEventSchema`、`TurnCreatedEvent` | turn: Turn |
| `turn/started` | `TurnStartedEventSchema`、`TurnStartedEvent` | turn: Turn |
| `turn/status_changed` | `TurnStatusChangedEventSchema`、`TurnStatusChangedEvent` | turn: Turn |
| `turn/settled` | `TurnSettledEventSchema`、`TurnSettledEvent` | turn: Turn |
| `item/created` | `ItemCreatedEventSchema`、`ItemCreatedEvent` | item: ThreadItem |
| `item/updated` | `ItemUpdatedEventSchema`、`ItemUpdatedEvent` | item: ThreadItem |
| `item/text_delta` | `ItemTextDeltaEventSchema`、`ItemTextDeltaEvent` | previousSeq、textOffset、delta |
| `item/completed` | `ItemCompletedEventSchema`、`ItemCompletedEvent` | item: ThreadItem |
| `approval/requested` | `ApprovalRequestedEventSchema`、`ApprovalRequestedEvent` | approval: PendingApproval |
| `approval/decided` | `ApprovalDecidedEventSchema`、`ApprovalDecidedEvent` | result: ApprovalRespondResult |
| `approval/expired` | `ApprovalExpiredEventSchema`、`ApprovalExpiredEvent` | approval: 原 PendingApproval |
| `approval/cancelled` | `ApprovalCancelledEventSchema`、`ApprovalCancelledEvent` | approval: 原 PendingApproval |
| `delegation/created` | `DelegationCreatedEventSchema`、`DelegationCreatedEvent` | invocationId、delegation |
| `delegation/settled` | `DelegationSettledEventSchema`、`DelegationSettledEvent` | invocationId、delegation、status、childThroughSeq、summary、error、unresolved |

以上名称表示事实，例如 turn/created 是接纳完成后的事实，turn/start 是客户端命令。首期统一使用 turn/settled 表示四种执行终态，不把失败、取消、异常中断都命名为正常 completed。工具阶段和结果通过已有 tool_call Item 的状态更新/完整内容表达，本次不再建立第二套工具执行身份或透传原始模型工具结果。

公共执行关联规则：

| 类别 | envelope 关联与检查 |
| --- | --- |
| Thread | 省略 turnId/itemId；Profile/Thread 与 payload.thread 一致，创建 seq 必须为 1 |
| Turn | turnId 必填，省略 itemId；Thread/Turn 与 payload.turn 一致 |
| 完整 Item | itemId 必填；Profile/Thread/Item 与载荷一致；有真实 Turn 时必须回传同一 turnId，无 Turn 的历史消息/线程级附件则省略 |
| 文本增量 | turnId/itemId 都必填，指向真实流式助手消息 |
| 审批 | turnId/itemId 都必填；itemId 为审批卡片身份，调用身份仍在审批 DTO 的 invocationId 中 |
| 本地委派 | turnId/itemId 都必填，指向父工具 Item；payload 的 delegation 保留实际独立子 Thread/Turn |

所有具体 Schema 在读取业务字段前复用 JsonValueSchema，公共版本、UTC 三位毫秒、正安全整数 seq 和可选 causationId 均沿用 envelope。对象严格拒绝未知字段和显式 undefined；不接受 RPC envelope、ignorable 或非 Thread 聚合字段。已知事件联合不包含通用 HarnessEventSchema 回退，格式合法的陌生名称也会被拒绝。

首期 seq=1 专属 thread/created，其余 14 类已知事实的 seq 至少为 2。Turn 载荷的 acceptedSeq、完整 Item 的 createdSeq 和文本增量的 previousSeq 也必须至少为 2，不能引用被 Thread 创建占用的序号。该约束属于已知生命周期语义；基础 envelope 仍只校验正安全整数，不承担具体事件分类。

Turn 的状态与序号：

- turn/created 只接受 created，turn.acceptedSeq 必须等于当前事件 seq。输入、幂等记录和接纳事实须由 Core/Storage 在同一事务持久保存；输入可通过对应 user_message Item 事实投影，本事件 DTO 不复制完整输入或内部配置。
- turn/started 只接受首次 running，acceptedSeq 必须小于当前 seq。后续从等待恢复到 running 使用 turn/status_changed，不能为同一变化重复建立两份权威事实。
- turn/status_changed 只接受 running、waiting_approval、waiting_remote、cancelling，且 seq 必须晚于接纳。cancelling 仍占用线程活跃槽位，不能宣称已经停止。
- turn/settled 只接受 completed、failed、cancelled、interrupted，且 seq 晚于接纳；时间与错误继续由 TurnSchema 校验，驱动开始前失败可保留 startedAt:null。

这些检查限定单条事件的状态类别，不证明它声明的前置状态与存储一致。实际允许的历史迁移、唯一活跃 Turn、幂等重试和取消及时性由 TurnController/Storage 核对；payload 中 Profile 之外的外键归属也不能仅靠客户端自报 ID 确认。

Item 与文本增量：

- 完整 Item 的 lastSeq 必须等于事件 seq；item/created 还要求 createdSeq=seq，item/updated 和 item/completed 要求 createdSeq<seq。创建时可直接包含已完整的原子内容，例如用户输入；不要求为这种内容再制造一次同义的完成事实。
- item/completed 表示本次内容已收敛。助手状态必须为 completed/interrupted；工具状态可为 succeeded/failed/cancelled/indeterminate；审批卡不能仍为 pending。用户消息、压缩说明和领域引用可作为完整原子内容。专家引用收敛不代表远端 Task 结束，工具 indeterminate 也不代表副作用已回滚。
- item/updated 是已提交投影事实，不是客户端任意编辑正文的命令。既有 Item 的种类、invocationId、审批绑定及允许变化范围须与历史记录核对，不能因新的完整快照通过 Schema 就更换原输入或调用身份。
- 文本增量的 previousSeq 为该 Item 上一个已应用事件的安全整数序号，至少为 2 且必须小于当前 seq；其他 Item 的事件可以穿插，因此不要求 previousSeq=seq-1。
- textOffset 是追加前的 JavaScript text.length，使用 UTF-16 字符单元，不是 UTF-8 字节、Unicode 码点或视觉字符数；delta 必须是非空字符串，textOffset + delta.length 也必须保持安全整数。这个数值检查不等于实际文本长度或资源上限；后续投影器须检查目标是仍在生成的助手消息、previousSeq 与实际 lastSeq 相同、textOffset 与当前文本长度相同，再追加一次并更新 lastSeq。
- 增量必须先以有界批次落库后发布，不承诺每个 token 独立落库。重复交付先按 Thread/seq/eventId 去重，不能再次追加文本；缺失前序 Item/增量时通过持久读取或快照补齐。最终完整 Item 收敛最终文本，不能把完整内容和已展示增量重复拼接。

审批与委派：

- approval/requested 发布原待决绑定，approval/expired 和 approval/cancelled 保留原请求并分别表示到期/撤回。过期事件 occurredAt 不能早于原 expiresAt；撤回不伪造一个用户 reject 决定，UI 断连也不自动产生这些决定。
- approval/decided 的 Thread/Turn 必须匹配提交凭据，result.decidedSeq 必须等于本事件 seq；approve_once/reject 都是 recorded 事实。原审批归属、卡片 itemId、参数/资源/策略有效性和决定时间区间仍需审批服务与历史请求核对，单条凭据不包含完整原请求，不能代替这些验证。
- 审批决定幂等重试返回原凭据，不另造 approval/decided 事件，也不重复消费或派发工具。审批卡可由审批事实投影；如另发布 Item 快照，它只是展示投影，不能成为第二份审批决定或授权事实来源。
- delegation/created 表示父调用与子执行关联已持久建立。payload.delegation 复用 DelegationReference；childThreadId 和 childTurnId 必须分别不同于父 envelope 的 Thread/Turn。父 invocationId 与 itemId、子归属、同 Profile、目标允许列表、串行/深度、预算与权限交集由委派服务核对。
- delegation/settled 由真实子终态产生，不能使用模型自行宣告的成功。status 复用四种 Turn 终态；failed 必须有错误摘要，interrupted 可有摘要，其余终态 error 为 null。summary 为字符串；unresolved 是必填数组，允许为空，每个事项必须是非空字符串，用于保留部分完成或未知结果。
- childThroughSeq 是已观察到的子线程结算边界，必须是至少为 3 的安全整数：子线程先有创建事实，再有 Turn 接纳及更晚的结算事实。它既可以大于也可以小于父流 seq，二者不能拼成一个全局时钟。父流只保留关联和摘要，完整子 transcript 留在子 Thread；后续服务验证该游标确实覆盖子结算事实，并按授权展开。

私有组合逻辑分别由 threadEventShape/turnEventShape/itemEventShape/executionItemEventShape 收紧公共关联，createTurnEventSchema、createItemEventSchema、createPendingApprovalEventSchema 复用 DTO 与一致性检查，isSettledItem 判断展示收敛；这些辅助定义不额外导出，不实现完整状态机。事件类型从 Schema 单向推导，type 字段会收窄具体 payload；跨记录的历史约束仍需运行时服务验证。

使用示例：

```ts
import {
  HARNESS_LIFECYCLE_EVENT_TYPES,
  HarnessLifecycleEventSchema,
  ItemTextDeltaEventSchema,
} from '@browseros/harness-protocol/events/lifecycle'

// 本批增量已经持久保存；emoji 占两个 UTF-16 字符单元。
const textDeltaEvent = ItemTextDeltaEventSchema.parse({
  schemaVersion: 1,
  eventId: 'event_delta_14',
  profileId: 'profile-1',
  threadId: 'thr_1',
  seq: 14,
  turnId: 'turn_1',
  itemId: 'item_assistant_1',
  occurredAt: '2026-11-01T00:00:01.400Z',
  type: HARNESS_LIFECYCLE_EVENT_TYPES.ITEM_TEXT_DELTA,
  payload: { previousSeq: 13, textOffset: 0, delta: 'A😀' },
})

// 实际消费入口使用已知事件联合，不回退到通用 envelope。
const lifecycleEvent = HarnessLifecycleEventSchema.parse(textDeltaEvent)
if (lifecycleEvent.type === 'item/text_delta') {
  const deltaText: string = lifecycleEvent.payload.delta
  const expectedPreviousSeq: number = lifecycleEvent.payload.previousSeq
}
```

源码附简短中文注释。测试见 [lifecycle.test.ts](tests/events/lifecycle.test.ts)，15 类独立有效事实样例见 [lifecycle.json](tests/events/fixtures/lifecycle.json)。覆盖已知集合、JSON 往返、严格元数据、状态分类、关联串用、接纳/Item/决定序号、文本接续与 UTF-16、审批到期、子执行终态和独立游标、getter 防护及静态类型；这些样例不是实际存储事务或整段运行历史。真实迁移/事务、投影应用、重连去重、授权、审批消费和子执行监督需在后续模块集成验收。

### `src/app/event-stream.ts`

源码：[event-stream.ts](src/app/event-stream.ts)。公开入口：`@browseros/harness-protocol/app/event-stream`。本文件复用 Thread 数字游标、15 类已知持久事实及 RPC 消息格式，定义读取与投递契约，不建立实际网络连接。

| 导出 | 用途 |
| --- | --- |
| `EVENTS_READ_METHOD`、`THREAD_SUBSCRIBE_METHOD` | 固定方法名 `events/read`、`thread/subscribe` |
| `THREAD_UNSUBSCRIBE_METHOD`、`THREAD_EVENT_METHOD` | 固定方法名 `thread/unsubscribe`、通知名 `thread/event` |
| `EventsReadParamsSchema`、`EventsReadParams` | 数字边界读取参数 |
| `EventsReadResultSchema`、`EventsReadResult` | 固定窗口中的有序事件页 |
| `EventsReadRequest`、`EventsReadSuccessResponse` | 完整读取请求和成功响应类型 |
| `EventsReadRequestSchema`、`EventsReadSuccessResponseSchema` | 完整读取消息校验 |
| `ThreadSubscribeParamsSchema`、`ThreadSubscribeParams` | 当前连接的订阅参数 |
| `ThreadSubscribeResultSchema`、`ThreadSubscribeResult` | 订阅身份和回补/实时交接水位 |
| `ThreadSubscribeRequest`、`ThreadSubscribeSuccessResponse` | 完整订阅请求和成功响应类型 |
| `ThreadSubscribeRequestSchema`、`ThreadSubscribeSuccessResponseSchema` | 完整订阅消息校验 |
| `ThreadUnsubscribeParamsSchema`、`ThreadUnsubscribeParams` | 指定线程及预期订阅身份 |
| `ThreadUnsubscribeResultSchema`、`ThreadUnsubscribeResult` | 释放成功或绑定不存在的结果 |
| `ThreadUnsubscribeRequest`、`ThreadUnsubscribeSuccessResponse` | 完整取消订阅请求和成功响应类型 |
| `ThreadUnsubscribeRequestSchema`、`ThreadUnsubscribeSuccessResponseSchema` | 完整取消订阅消息校验 |
| `ThreadEventParamsSchema`、`ThreadEventParams` | 订阅投递上下文和单条持久事实 |
| `ThreadEventNotification`、`ThreadEventNotificationSchema` | 没有 RPC id 的完整服务端通知类型和校验 |

共 32 个公共导出。参数/结果从 Schema 单向推导，完整 RPC 类型复用独立消息类型；对象均为严格 JSON 对象，不接受未知字段或显式 undefined。三个命令必须携带 id 和 params，通知不能携带 id、result 或 error。

**事件读取字段与固定窗口**

| 位置 | 字段 | 含义 |
| --- | --- | --- |
| 请求 params | `threadId` | 非空目标线程；Profile 与主体由已认证连接确定 |
| 请求 params | `afterSeq` | 必填非负安全整数，排除此边界；从头读取显式传 0 |
| 请求 params | `limit?` | 可省略的正安全整数；默认值和实际上限由服务端配置 |
| 请求 params | `throughSeq?` | 可省略的包含上界，不小于 afterSeq；续页固定使用首个结果的值 |
| 成功 result | `profileId`、`threadId` | 服务端确认的唯一授权范围 |
| 成功 result | `afterSeq`、`throughSeq` | 本页使用的排除起点和本轮固定包含上界 |
| 成功 result | `events` | 窗口内严格递增的 `HarnessLifecycleEvent` 数组，可为空 |
| 成功 result | `nextAfterSeq` | 必填；有后续页时是本页末事件 seq，窗口扫描完成时为 null |

首个请求省略 throughSeq 时，服务端捕获当前已提交上界。后续页沿用该上界，以 nextAfterSeq 作为新的 afterSeq，避免运行中的 Thread 不断产生事件而导致本轮读取无法结束。读取范围为 `(afterSeq, throughSeq]`，不用 `common.ts` 的不透明 cursor，也不支持客户端事件类型过滤。

Schema 检查每条事实的 Profile/Thread 与本页一致、seq 位于窗口内且严格递增、eventId 单页不重复。有续页时必须至少返回一条事实，nextAfterSeq 必须等于末事件 seq，且严格位于本页起点与固定上界之间。窗口完成必须显式返回 null；空的完成页可以成立，不能返回无进展的续页。

Schema 不假设 seq 必须连续相邻，也不能证明数据库已完整扫描窗口。服务端必须保证完整性，不能静默过滤未知必需事件或遗漏已提交事实；不支持的事件格式应使读取失败。客户端须核对结果与请求的范围、固定上界和实际页大小。最后一页成功应用后才能把恢复游标推进到 throughSeq，而非在收到响应时提前推进。传入超出已提交日志的边界不能被当成已完成窗口；合法范围、保留范围和实际页大小由服务端检查。

**建立订阅、代际替换与取消**

| 位置 | 字段 | 含义 |
| --- | --- | --- |
| subscribe params | `threadId`、`afterSeq` | 目标线程和客户端已成功应用的排除边界，均必填 |
| subscribe result | `subscriptionId` | 服务端生成的非空当前连接订阅身份 |
| subscribe result | `profileId`、`threadId` | 订阅的授权范围 |
| subscribe result | `afterSeq` | 回显原始起点，客户端须与请求核对 |
| subscribe result | `throughSeq` | 原子建立回补/实时交接时捕获的已提交水位，不小于起点 |
| subscribe result | `status` | 固定为 `subscribed`，只确认绑定建立 |
| unsubscribe params | `threadId`、`subscriptionId` | 精确指定当前连接中预期释放的绑定，均必填 |
| unsubscribe result | `threadId`、`subscriptionId` | 回显检查的目标 |
| unsubscribe result | `status` | `unsubscribed` 表示已释放；`not_found` 表示当前连接不存在该精确绑定 |

首版规定每个连接对同一 Thread 最多有一个活动绑定。每次成功 subscribe 都生成新 subscriptionId，并原子替换旧绑定；即使 afterSeq 相同也不复用旧 ID。订阅失败保留原绑定，替换不额外占用一个活动订阅名额。此规则允许客户端忽略旧绑定的迟到通知；RPC 超时重试只是再次建立替换绑定，不属于持久执行的 clientRequestId 去重。

服务端必须先发成功响应，再发该 subscriptionId 的第一条通知。EventStore 原子衔接从 afterSeq 之后到 throughSeq 的回补和更高序号的实时事实，并按提交顺序投递。throughSeq 是交接水位，**不代表客户端已收到或应用到这里**；仅收到订阅成功响应不能更新已应用游标。需要确定窗口已完整恢复时，使用 events/read 的完成窗口或后续一致性恢复机制。

C5 的 Core 和 SQLite 使用已提交且保留的日志完成上述接续。WebSocket 实例为每条连接分配订阅身份，并等待发送成功响应后启动通知。 [事件服务](../core/src/events/thread-events.ts) · [App Server](../app-server/README.md)

取消订阅只检查当前连接的 threadId + subscriptionId；旧 ID、已取消 ID 或其他连接的 ID 均不能释放新绑定，不存在时返回 not_found，不执行全局订阅搜索。重复取消可安全得到 not_found。取消成功后仍可能有已发送的旧通知，Client 根据当前绑定身份忽略。断线和取消订阅都不取消 Turn；执行中断仍使用 `turn/interrupt`。

初始化的 `transport.subscriptions` 和 `maxSubscriptionsPerConnection` 描述可用性与限额，Client 的 threadEvents 声明不赋予访问权限。服务端仍须验证当前 Profile/主体的 Thread 访问权限、撤权和每连接活动绑定数量。协议不接受客户端指定 profileId、subjectId 或 connectionId。

**通知、接续和恢复**

`thread/event` 的 params 为 `{ subscriptionId, afterSeq, event }`。event 是已提交的 `HarnessLifecycleEvent`，持久事实本身不携带 subscriptionId。Schema 要求 event.seq 大于通知 afterSeq，且拒绝未定义的控制事件。

这里的 afterSeq 表示上一投递边界：第一条通知等于订阅请求的 afterSeq，后续新通知等于上一条通知的 event.seq。它不是客户端处理确认，也不同于 `item/text_delta.payload.previousSeq` 的“该 Item 上次更新”边界。Client 核对当前 subscriptionId、已绑定的 Profile/Thread 和跨通知接续关系，成功应用事实后再记录已应用游标。Schema 只检查单条数据，不能代替这些跨消息校验。

事实按至少一次语义交付。客户端先按 Thread + seq/eventId 识别重复，再检查新通知的接续关系；相同事实身份与内容冲突不能作为普通重复忽略。接续异常时停止推进游标，从最后成功应用的位置重新读取/订阅。重连先 initialize，再使用新连接订阅；旧 subscriptionId 不跨连接复用。

慢消费者必须使用有界队列，溢出时断开并从持久日志恢复，不能静默丢失事实、无限缓存或取消已接纳 Turn。游标过期复用现有 `CURSOR_EXPIRED` 错误及必需的 snapshotThroughSeq，先在授权范围内恢复该边界的一致视图，再接续后续事实；Thread 元数据快照本身不能代替完整历史投影。本文件未新增业务错误码。

以下使用本地示例数据展示校验和接续；send/apply/persist 等实际传输、投影和持久化由后续模块提供：

```ts
import {
  EventsReadRequestSchema,
  EventsReadSuccessResponseSchema,
  ThreadSubscribeRequestSchema,
  ThreadSubscribeSuccessResponseSchema,
  ThreadEventNotificationSchema,
  ThreadUnsubscribeRequestSchema,
} from '@browseros/harness-protocol/app/event-stream'

// 显式读取空窗口 (0, 0]；随后从 0 订阅该线程的实际日志。
const readRequest = EventsReadRequestSchema.parse({
  jsonrpc: '2.0', id: 0, method: 'events/read',
  params: { threadId: 'thread-1', afterSeq: 0, throughSeq: 0, limit: 50 },
})
const readResponse = EventsReadSuccessResponseSchema.parse({
  jsonrpc: '2.0', id: readRequest.id,
  result: {
    profileId: 'profile-1', threadId: 'thread-1',
    afterSeq: 0, throughSeq: 0, events: [], nextAfterSeq: null,
  },
})
let appliedSeq = readResponse.result.throughSeq

// 订阅凭据只建立绑定，不能把 throughSeq 直接记成已应用游标。
const subscribeRequest = ThreadSubscribeRequestSchema.parse({
  jsonrpc: '2.0', id: 'subscribe-1', method: 'thread/subscribe',
  params: { threadId: 'thread-1', afterSeq: appliedSeq },
})
const subscribed = ThreadSubscribeSuccessResponseSchema.parse({
  jsonrpc: '2.0', id: subscribeRequest.id,
  result: {
    subscriptionId: 'subscription-1', profileId: 'profile-1',
    threadId: 'thread-1', afterSeq: appliedSeq, throughSeq: 1,
    status: 'subscribed',
  },
}).result
const notification = ThreadEventNotificationSchema.parse({
  jsonrpc: '2.0', method: 'thread/event',
  params: {
    subscriptionId: subscribed.subscriptionId, afterSeq: appliedSeq,
    event: {
      schemaVersion: 1, eventId: 'event-1', profileId: 'profile-1',
      threadId: 'thread-1', seq: 1, occurredAt: '2026-11-02T00:00:00.000Z',
      type: 'thread/created',
      payload: { thread: {
        threadId: 'thread-1', profileId: 'profile-1',
        agentDefinitionId: 'orchestrator', driver: 'native-loop',
        title: '读取页面', archived: false, origin: { type: 'root' },
        createdAt: 1793577600000, updatedAt: 1793577600000,
      } },
    },
  },
})

// 本例只有一条新事实；完整客户端还须处理去重和投影应用失败。
const { subscriptionId, afterSeq, event } = notification.params
if (subscriptionId !== subscribed.subscriptionId ||
    event.profileId !== subscribed.profileId ||
    event.threadId !== subscribed.threadId || afterSeq !== appliedSeq) {
  throw new Error('订阅身份或接续边界不匹配')
}
// 此处成功应用 event 后，再记录游标。
appliedSeq = event.seq
const unsubscribeRequest = ThreadUnsubscribeRequestSchema.parse({
  jsonrpc: '2.0', id: 'unsubscribe-1', method: 'thread/unsubscribe',
  params: { threadId: subscribed.threadId, subscriptionId },
})
```

源码附简短中文注释。测试见 [event-stream.test.ts](tests/app/event-stream.test.ts)，三组 RPC 消息、固定窗口三页、回补/实时通知和过期错误见 [event-stream.json](tests/app/fixtures/event-stream.json)。新增 143 项测试，覆盖 JSON 往返、数字边界/严格字段、页内授权范围/顺序/去重/进展、订阅凭据、取消目标、通知格式/接续、已知事件复用、既有能力/错误、getter 防护和静态类型。当前测试不证明实际事件存储、原子交接、权限、绑定替换、队列限额或网络时序；这些行为需在后续 Storage/App Server/Client 实现和集成验收。

### `src/app/history.ts`

源码：[history.ts](src/app/history.ts)。公开入口：`@browseros/harness-protocol/app/history`。本文件定义公共 transcript 的只读分页，直接复用 `ThreadItemSchema`，不另外定义历史消息载荷，也不执行模型、工具或历史回放 Hook。

签名观察 `history/watch` 使用严格的 `{threadId, throughSeq}`。正整数水位来自原根会话快照，不能提供游标、主体、Profile 或事件选项。Host 校验独立观察和正文许可后返回 `{status: "watching"}`。同一连接只能绑定一个历史目标，关闭连接即释放。没有订阅能力的 Host 仍可按正文权限逐页读取。

`history/changed` 仅携带 `{status: "changed"}` 或终止提示 `{status: "unavailable"}`，无 id、身份、序号、正文或事件。前者只提示重新核对 `thread/read`，后者撤下原视图。提示可以合并，不能据此推进已展示水位或 `appliedSeq`。新快照从无游标的第一页重建，旧页只能接在同一 `throughSeq` 后。参见[历史消息夹具](tests/app/fixtures/history.json)。

正式 Native Host 对 `history/read` 单独核权，要求同一签名主体、可见根会话及显式正 `throughSeq`。目录授权不授予历史读取。扩展每次沿原窗口和原游标请求一页，返回值仍为七类公开 ThreadItem。未开放原始事件、全文检索、内部委派、专家管理线程或未授权资源内容。通用客户端仍可按下述协议省略首次边界。见[产品策略](../../../apps/server/src/harness/native-product-bootstrap.ts)和[单页读取](../client/src/services/thread-reads.ts)。

| 导出 | 用途 |
| --- | --- |
| `HISTORY_READ_METHOD` | 固定方法名 `history/read` |
| `HISTORY_WATCH_METHOD`、`HistoryWatchParamsSchema`、`HistoryWatchRequestSchema`、`HistoryWatchSuccessResponseSchema` | 观察原根会话及固定快照的请求与回执 |
| `HISTORY_CHANGED`、`HistoryChangedNotificationSchema` | Host 的只读变更或失效提示 |
| `HistoryReadParamsSchema`、`HistoryReadParams` | 目标线程、分页游标、页大小和可选快照边界 |
| `HistoryReadResultSchema`、`HistoryReadResult` | 同一边界上的公共 Item 投影页 |
| `HistoryReadRequest`、`HistoryReadSuccessResponse` | 完整请求和成功响应类型 |
| `HistoryReadRequestSchema`、`HistoryReadSuccessResponseSchema` | 完整 RPC 消息校验 |

共 9 个公共导出。参数/结果从 Schema 单向推导，完整消息复用独立 RPC 类型，避免 Schema 与自身推导类型循环引用。请求必须提供 id 和 params；成功响应要求 result，失败仍走已有错误响应，不把无权限、过期或存储失败转换成空历史。

**参数和结果字段**

| 位置 | 字段 | 含义 |
| --- | --- | --- |
| params | `threadId` | 必填非空目标线程；Profile 与主体由已认证连接确定 |
| params | `limit?` | 可省略的正安全整数；默认值与实际上限由服务端配置 |
| params | `cursor?` | 可省略的非空不透明续页游标，首个请求省略 |
| params | `throughSeq?` | 可省略的非负安全整数，指定要读取的 Thread 投影边界，允许 0 |
| result | `profileId`、`threadId` | 服务端确认的唯一授权范围，均为非空字符串 |
| result | `throughSeq` | 本轮 Item 历史已完整投影的固定包含边界 |
| result | `items` | 公共 `ThreadItem[]`，按 createdSeq 严格升序排列 |
| result | `nextCursor` | 必填；有后续页时是非空不透明游标，末页显式为 null |

分页字段复用 `common.ts` 的 `PaginationLimitSchema`、`PaginationCursorSchema`，结果兼容 `PaginationResult<ThreadItem>` 的扁平 items/nextCursor 结构，并额外提供授权范围和 throughSeq。可选字段只能省略，不能显式传 undefined；严格 JSON 校验拒绝未知字段、getter、非 JSON 值和额外的执行/权限选择字段。

**固定历史快照与翻页**

首个请求未指定 throughSeq 时，历史服务选择已提交且能完整投影的边界，并在结果中返回它。投影可能落后于最新事件，服务端不能把较新的日志水位标在较旧的历史投影上。显式指定边界时，必须读取该边界的真实投影；不能改成最新投影再过滤 lastSeq，也不能静默换成较低边界。

后续 cursor 必须绑定同一 Profile/主体、Thread、throughSeq、固定排序、分页位置和有效的投影版本/代际。cursor 自身可恢复这些服务端信息，因此续页可以省略 throughSeq；若同时提供，必须与 cursor 绑定的边界一致。推荐 Client 在续页请求中显式回传首个结果的 throughSeq，并核对所有后续结果仍使用相同边界。游标内部格式不构成公共 API，不能从字符串中推导事件序号。

Schema 检查页内所有 Item 与结果 Profile/Thread 一致、createdSeq 严格递增、itemId 不重复，以及 lastSeq 不超过 throughSeq；ThreadItem 自身继续检查 lastSeq 不早于 createdSeq、时间及具体载荷关联。创建顺序不要求序号相邻，也不依赖 updatedAt 或 lastSeq 排序，避免已有消息更新后跨页移动。有 nextCursor 时该页必须非空；没有 Item 的完成页仍允许返回 null，包括 throughSeq 为 0 的空历史窗口。

Schema 不能验证不透明游标真实性、是否跨页遗漏/重复、下一游标是否前进或快照是否完整。服务端须在授权后验证游标、实际 limit、边界可用性及窗口完整性；Client 须核对响应 id/范围/边界、跨页顺序和重复身份，不能在同一读取过程中混用新快照的 Item。游标、保留区间或投影代际失效时，复用 `CURSOR_EXPIRED` 和 snapshotThroughSeq 重新恢复，不能返回一页看似有效的新快照继续旧游标。本文件未新增业务错误码或投影版本字段。

**与实时事件及其他视图的关系**

历史返回的是每个 Item 在 throughSeq 时的完整公开状态，可以包含 in_progress 文本、未结算工具和待决审批；工具 indeterminate 状态仍保留，不能改成成功或已回滚。导入消息等允许保留 ThreadItem 的 null turnId，子委派和远端专家仍使用独立引用，不复制子线程 transcript。历史卡片不授予当前审批权限，也不重新触发任何执行。

只有本轮所有页都成功应用后，才能用 throughSeq 作为 `thread/subscribe.params.afterSeq` 接续 Item 变化。不能用末 Item 的 lastSeq 或分页 cursor 替代此边界；Thread 中可能存在不改变 Item 的执行事件。`item/text_delta` 继续核对目标 Item 的 lastSeq 和 UTF-16 文本位置。若边读历史边收通知，Client 需暂存边界之后的事实，待相应基础视图加载完整后按序应用，避免后到的历史页覆盖新状态。

这个边界只描述公共 Item 历史，不代表 Thread 元数据、Turn 状态和所有领域视图已经恢复；其他视图使用各自的查询与事件恢复契约。历史服务不接受客户端指定 profileId/subjectId、任意文件路径、原始模型上下文、Turn 过滤或排序方向；首期固定按整个 Thread 的 Item 创建顺序读取。会话列表与搜索仍复用 `thread/list`，不在本文件增加第二套列表或搜索方法。

以下示例展示消息校验和下一请求构造；实际历史应用和游标记录由后续 Client 完成：

```ts
import {
  HistoryReadRequestSchema,
  HistoryReadSuccessResponseSchema,
} from '@browseros/harness-protocol/app/history'
import {
  ThreadSubscribeRequestSchema,
} from '@browseros/harness-protocol/app/event-stream'

// 首个请求让服务端选择一个可完整读取的快照边界。
const request = HistoryReadRequestSchema.parse({
  jsonrpc: '2.0', id: 'history-1', method: 'history/read',
  params: { threadId: 'thread-1', limit: 50 },
})
const response = HistoryReadSuccessResponseSchema.parse({
  jsonrpc: '2.0', id: request.id,
  result: {
    profileId: 'profile-1', threadId: 'thread-1', throughSeq: 6,
    items: [{
      profileId: 'profile-1', threadId: 'thread-1', turnId: null,
      itemId: 'item-1', createdSeq: 3, lastSeq: 3,
      createdAt: 1793577600000, updatedAt: 1793577600000,
      payload: { type: 'user_message', content: [{ type: 'text', text: '读取页面标题' }] },
    }],
    nextCursor: null,
  },
})
const page = response.result
// 单条 Schema 不知道当前连接的 Profile 或对应请求，Client 另外核对。
if (response.id !== request.id || page.profileId !== 'profile-1' ||
    page.threadId !== request.params.threadId) {
  throw new Error('历史响应范围不匹配')
}

// 有续页则固定快照继续读；末页成功应用后才发送订阅请求。
const nextRequest = page.nextCursor !== null
  ? HistoryReadRequestSchema.parse({
      jsonrpc: '2.0', id: 'history-2', method: 'history/read',
      params: {
        threadId: page.threadId, cursor: page.nextCursor,
        throughSeq: page.throughSeq, limit: 50,
      },
    })
  : ThreadSubscribeRequestSchema.parse({
      jsonrpc: '2.0', id: 'subscribe-1', method: 'thread/subscribe',
      params: { threadId: page.threadId, afterSeq: page.throughSeq },
    })
```

源码附简短中文注释。测试见 [history.test.ts](tests/app/history.test.ts)，同一边界两页、后续新边界、文本通知和过期错误见 [history.json](tests/app/fixtures/history.json)。新增 98 项测试，覆盖消息往返、必填字段/请求 ID、可选分页参数、数字边界、范围/排序/重复/快照限制、七类 Item 复用、未知结果、导入消息、分页结构组合、UTF-16 文本接续、既有错误、getter 防护和静态类型。测试不实现或模拟真实数据库快照、跨页查询、游标签发、投影重建和授权；这些能力须在后续 Storage/History/App Server/Client 集成验收。

### `src/app/methods.ts`

源码：[methods.ts](src/app/methods.ts)。公开入口：`@browseros/harness-protocol/app/methods`。本文件仅提供静态类型，使用 import type 复用已有 DTO，不新增 wire 字段、运行时依赖、可调用函数或方法注册表。

| 导出 | 用途 |
| --- | --- |
| `HarnessRequestMap` | Client 到 Host 的已知请求方法与 params/result 对应表 |
| `HarnessRequestMethod` | 已知请求方法名联合 |
| `HarnessRequestParams<TMethod>` | 按方法名取得参数类型 |
| `HarnessRequestResult<TMethod>` | 按方法名取得成功结果类型 |
| `HarnessRequest<TMethod>` | 该方法或方法集合的完整请求联合，默认包含所有已知请求 |
| `HarnessSuccessResponse<TMethod>`、`HarnessResponse<TMethod>` | 对应结果的成功响应，或成功/通用错误响应联合 |
| `HarnessClientNotificationMap`、`HarnessServerNotificationMap`、`HarnessNotificationMap` | Client 通知、Host 通知及两者合并的载荷映射 |
| `HarnessClientNotificationMethod`、`HarnessServerNotificationMethod`、`HarnessNotificationMethod` | 分方向及全部已知通知名联合 |
| `HarnessNotificationParams<TMethod>` | 按通知名取得参数类型 |
| `HarnessNotification<TMethod>` | 该通知或通知集合的完整消息联合，默认包含全部已知通知 |
| `HarnessClientNotification<TMethod>`、`HarnessServerNotification<TMethod>` | 限定发送方向的完整通知，默认包含该方向全部已知通知 |

共 17 个公共类型导出，没有运行时值导出。映射采用没有任意字符串索引的封闭 type 别名，不通过声明合并自动注册插件方法；后续新增协议须显式同步类型表、运行时 Schema 和验证样例。

**Client 向 Host 发送的 102 项请求**

| 方法 | params | result |
| --- | --- | --- |
| `initialize` | `InitializeParams` | `InitializeResult` |
| `health/ping` | undefined 标记，省略参数 | `HealthPingResult` |
| `capabilities/read` | undefined 标记，省略参数 | `CapabilitiesReadResult` |
| `agent/list` | `AgentListParams` | `AgentListResult` |
| `agent/expert/skills/read` | `AgentExpertSkillsParams` | `AgentExpertSkillsResult` |
| `chat/turn/thread/create` | `ChatTurnCreateParams` | `ThreadCreateResult` |
| `chat/turn/start` | `ChatTurnStartParams` | `TurnStartResult` |
| `chat/turn/admission` | `ChatTurnAdmissionParams` | `ChatTurnAdmissionResult` |
| `expert/turn/capability` | `ExpertTurnSelection` | `ExpertTurnCapability` |
| `expert/turn/thread/create` | `ExpertTurnSelection` | `ThreadCreateResult` |
| `expert/turn/start` | `ExpertTurnStartParams` | `TurnStartResult` |
| `expert/turn/admission` | `ExpertTurnAdmissionParams` | `ExpertTurnAdmissionResult` |
| `expert/turn/read` | `ExpertTurnTarget` | `ExpertTurnView` |
| `expert/turn/watch` | `ExpertTurnWatchParams` | `ExpertTurnWatchResult` |
| `expert/turn/unwatch` | `ExpertTurnUnwatchParams` | `ExpertTurnUnwatchResult` |
| `expert/turn/approval/respond` | `ExpertTurnApprovalParams` | `ApprovalRespondResult` |
| `expert/turn/interrupt` | `ExpertTurnTarget` | `TurnInterruptResult` |
| `expert/task/read` | `ExpertTaskTarget` | `ExpertTaskView` |
| `expert/task/refresh` | `ExpertTaskRefreshParams` | `ExpertTaskRefreshResult` |
| `expert/task/cancel` | `ExpertTaskCancelParams` | `ExpertTaskCancelResult` |
| `expert/task/cancel/approval/respond` | `ExpertTaskCancelApprovalParams` | `ApprovalRespondResult` |
| `agent/list/watch` | `AgentListParams` | `AgentListWatchResult` |
| `agent/discovery/watch` | `AgentListParams` | `AgentDiscoveryState` |
| `agent/discovery/refresh` | `AgentDiscoveryRefreshParams` | `AgentDiscoveryReceipt` |
| `agent/expert/settings/read` | `AgentListParams` | `AgentExpertSettings` |
| `agent/expert/enabled/set` | `AgentExpertEnabledParams` | `AgentExpertEnabledReceipt` |
| `agent/expert/candidates/read` | `AgentListParams` | `AgentExpertCandidates` |
| `agent/expert/register` | `AgentExpertRegistrationParams` | `AgentExpertRegistrationReceipt` |
| `agent/expert/registration/read` | `AgentExpertRegistrationParams` | `AgentExpertRegistrationResult` |
| `agent/expert/registration/list` | `AgentListParams` | `AgentExpertRegistrations` |
| `agent/expert/unregister` | `AgentExpertUnregistrationParams` | `AgentExpertUnregistrationReceipt` |
| `agent/expert/unregistration/read` | `AgentExpertUnregistrationParams` | `AgentExpertUnregistrationResult` |
| `agent/expert/config/candidates/read` | `AgentListParams` | `AgentExpertConfigCandidates` |
| `agent/expert/config/change` | `AgentExpertConfigChangeParams` | `AgentExpertConfigChangeReceipt` |
| `agent/expert/config/change/read` | `AgentExpertConfigChangeParams` | `AgentExpertConfigChangeResult` |
| `preset/list` | `PresetListParams` | `PresetListResult` |
| `skill/list` | `SkillListParams` | `SkillListResult` |
| `mcp/list` | `McpListParams` | `McpListResult` |
| `mcp/discover` | `McpDiscoverParams` | `McpDiscoverResult` |
| `skill/read` | `SkillReadParams` | `SkillReadResult` |
| `service/catalog/watch` | `ServiceWatchParams` | `ServiceWatchResult` |
| `model/list` | `ModelListParams` | `ModelListResult` |
| `plugins/snapshot` | `PluginsSnapshotParams` | `PluginsSnapshotResult` |
| `plugins/settings/read` | `{ browserTools?: true }` | `PluginSettings` |
| `plugins/enabled/set` | `PluginEnabledParams` | `PluginReceipt` |
| `ui/contributions/read` | `{}` | `UiContributions` |
| `ui/presentation/set` | `PresentationChange` | `PluginReceipt` |
| `plugins/mutation/read` | `PluginMutation` | `{ receipt: PluginReceipt 或 null }` |
| `jobs/list` | `HarnessRequestParams<'jobs/list'>` | `JobsPage` |
| `jobs/read` | `HarnessRequestParams<'jobs/read'>` | `JobDetail` |
| `jobs/events/read` | `HarnessRequestParams<'jobs/events/read'>` | `HarnessRequestResult<'jobs/events/read'>` |
| `jobs/submit` | `SignedJobSubmit` | `SignedJobReceipt` |
| `jobs/admission/read` | `SignedJobLocate` | `HarnessRequestResult<'jobs/admission/read'>` |
| `jobs/cancel` | `HarnessRequestParams<'jobs/cancel'>` | `JobRow` |
| `jobs/watch` | `HarnessRequestParams<'jobs/watch'>` | `HarnessRequestResult<'jobs/watch'>` |
| `workflow/list` | `HarnessRequestParams<'workflow/list'>` | `WorkflowPage` |
| `workflow/read` | `WorkflowAddress` | `WorkflowDetail` |
| `workflow/submit` | `SignedWorkflowSubmit` | `SignedWorkflowReceipt` |
| `workflow/admission/read` | `SignedWorkflowLocate` | `HarnessRequestResult<'workflow/admission/read'>` |
| `workflow/cancel` | `WorkflowAddress` | `WorkflowRow` |
| `diagnostics/access` | `InspectionTarget` | `InspectionAccess` |
| `context/read` | `InspectionTarget` | `ContextReadResult` |
| `artifact/read` | `HarnessRequestParams<'artifact/read'>` | `ArtifactChunk` |
| `artifact/release` | `HarnessRequestParams<'artifact/release'>` | `HarnessRequestResult<'artifact/release'>` |
| `diagnostics/read` | `DiagnosticsReadParams` | `DiagnosticsReadResult` |
| `diagnostics/export` | `DiagnosticsExportParams` | `DiagnosticsExportResult` |
| `rollout/export` | `RolloutExportParams` | `RolloutExportResult` |
| `thread/create` | `ThreadCreateParams` | `ThreadCreateResult` |
| `thread/read` | `ThreadReadParams` | `ThreadReadResult` |
| `thread/list/watch` | `ThreadListWatchParams` | `ThreadListWatchResult` |
| `thread/list` | `ThreadListParams` | `ThreadListResult` |
| `thread/resume` | `ThreadResumeParams` | `ThreadResumeResult` |
| `turn/start` | `TurnStartParams` | `TurnStartResult` |
| `browser/turn/thread/create` | undefined 标记，省略参数 | `ThreadCreateResult` |
| `browser/turn/start` | `BrowserTurnStartParams` | `TurnStartResult` |
| `browser/turn/admission` | `BrowserTurnAdmissionParams` | `BrowserTurnAdmissionResult` |
| `browser/turn/interrupt` | `BrowserTurnInterruptParams` | `TurnInterruptResult` |
| `browser/turn/approval/read` | `TurnReadParams` | `BrowserTurnApprovalReadResult` |
| `browser/turn/approval/receipt/read` | `ApprovalTarget` | `BrowserTurnApprovalReceiptReadResult` |
| `browser/turn/delegation/read` | `BrowserTurnDelegationReadParams` | `BrowserTurnDelegationReadResult` |
| `browser/turn/delegation/watch` | `BrowserTurnDelegationWatchParams` | `BrowserTurnDelegationWatchResult` |
| `browser/turn/delegation/unwatch` | `BrowserTurnDelegationUnwatchParams` | `BrowserTurnDelegationUnwatchResult` |
| `browser/turn/result/read` | `TurnReadParams` | `BrowserTurnResultReadResult` |
| `browser/turn/outline/read` | `BrowserTurnInterruptParams` | `{ outline: BrowserTurnOutline \| null }` |
| `workspace/read/grant/current` | undefined 标记，省略参数 | `WorkspaceReadCurrentGrantResult` |
| `workspace/read/grant/watch` | `WorkspaceReadGrantWatchOptions` 或省略 | `WorkspaceReadGrantWatchResult` |
| `workspace/read/grant/unwatch` | `WorkspaceReadGrantUnwatchParams` | `WorkspaceReadGrantUnwatchResult` |
| `workspace/read/thread/create` | undefined 标记，省略参数 | `ThreadCreateResult` |
| `workspace/read/start` | `WorkspaceReadStartParams` | `TurnStartResult` |
| `workspace/read/admission` | `WorkspaceReadStartParams` | `WorkspaceReadAdmissionResult` |
| `workspace/read/result` | `TurnReadParams` | `WorkspaceReadResult` |
| `thread/turn/locate` | `ThreadTurnLocateParams` | `ThreadTurnLocateResult` |
| `agent/execution/read` | `AgentExecutionParams` | `AgentExecutionResult` |
| `thread/turn/read` | `ThreadTurnReadParams` | `ThreadTurnView` |
| `turn/read` | `TurnReadParams` | `TurnReadResult` |
| `turn/interrupt` | `TurnInterruptParams` | `TurnInterruptResult` |
| `approval/respond` | `ApprovalRespondParams` | `ApprovalRespondResult` |
| `events/read` | `EventsReadParams` | `EventsReadResult` |
| `thread/subscribe` | `ThreadSubscribeParams` | `ThreadSubscribeResult` |
| `thread/unsubscribe` | `ThreadUnsubscribeParams` | `ThreadUnsubscribeResult` |
| `history/read` | `HistoryReadParams` | `HistoryReadResult` |
| `history/watch` | `HistoryWatchParams` | `HistoryWatchResult` |

表中的 undefined 是“没有参数”的类型标记，不是发送出去的 JSON 值。`HarnessRequest<'health/ping'>` 与 `HarnessRequest<'capabilities/read'>` 都要求省略 params；有参方法仍要求提供参数对象，默认创建/列表使用 `{}`，不能省略整个对象。启用 strict/exactOptionalPropertyTypes 时，无参消息连显式 params: undefined 也会被静态类型拒绝；具体 Schema 始终保持严格运行时检查。

完整请求按每个方法分别构造后再组成联合，因此 `HarnessRequest<'thread/read' | 'turn/start'>` 仍保留方法与参数的配对，不能用 thread/read 的参数提交 turn/start。默认联合也可以按 message.method 收窄到具体参数，而非得到互不相关的方法名集合与参数集合。

成功响应复用 RPC 的 jsonrpc/id/result 格式，不增加 method。Host/Client 后续使用请求等待表中记录的方法，为响应选择结果 Schema；不能从没有 method 的响应独立推断它属于哪个请求。`HarnessResponse` 还包含既有通用错误响应，错误格式和无法识别请求时的 null ID 约定保持原状。

**通知映射与发送方向**

| 方向 | 通知名 | 参数类型 |
| --- | --- | --- |
| Client → Host | `initialized` | undefined 标记，省略 params 和 id |
| Host → Client | `thread/list/changed` | `ThreadListChanged`，仅提示目录重查或失效 |
| Host → Client | `jobs/changed` | `{ status }`，仅提示本主体获准的任务与运行变化或失效 |
| Host → Client | `service/catalog/changed` | `ServiceCatalogChanged`，仅提示目录变化或失效 |
| Host → Client | `history/changed` | `HistoryChanged`，仅提示重查或失效 |
| Host → Client | `expert/turn/changed` | `ExpertTurnChanged`，仅提示原执行重查或撤权 |
| Host → Client | `thread/event` | `ThreadEventParams`，必须提供 params 且省略 id |
| Host → Client | `agent/list/changed` | `AgentListChanged`，兼容原目录观察的结束提示 |
| Host → Client | `agent/discovery/changed` | `AgentDiscoveryChanged`，原批次的结束提示 |
| Host → Client | `browser/turn/delegation/changed` | `BrowserTurnDelegationWatchResult`，仅作重查提示 |
| Host → Client | `workspace/read/grant/changed` | undefined 标记，省略 params 和 id |

接收 Host 通知时使用 HarnessServerNotification，接收 Client 通知时使用 HarnessClientNotification；合并的 HarnessNotification 适合共用消息处理代码，不能代替方向检查。`approval/requested`、`item/text_delta` 等是 thread/event 内的持久事实名称，不直接加入 RPC 通知表；审批决定仍通过 approval/respond 请求提交。

静态映射只约束已类型化代码，不验证外部 JSON，也不承担初始化状态、认证、授权、可用能力或订阅限额判断。有限数字、未知字段、事件关联、游标和结果完整性仍由现有具体 Schema 及后续服务处理。`app/schema.ts` 已汇总运行时方法/通知校验；实际分发、请求等待表和网络收发仍留给 App Server/Client。

以下示例展示按方法获取类型、构造完整消息和按 method 收窄；类型声明不会在运行时注册或执行请求：

```ts
import type {
  HarnessClientNotification,
  HarnessRequest,
  HarnessRequestParams,
  HarnessRequestResult,
  HarnessSuccessResponse,
} from '@browseros/harness-protocol/app/methods'

// 方法名决定参数类型，不重复声明 Turn 输入结构。
const params: HarnessRequestParams<'turn/start'> = {
  threadId: 'thread-1', clientRequestId: 'send-1',
  input: [{ type: 'text', text: '读取页面标题' }],
}
const request: HarnessRequest<'turn/start'> = {
  jsonrpc: '2.0', id: 'request-1', method: 'turn/start', params,
}
// 接纳响应是消息样例，不表示这里实际启动了执行。
const accepted: HarnessSuccessResponse<'turn/start'> = {
  jsonrpc: '2.0', id: request.id,
  result: {
    threadId: 'thread-1', turnId: 'turn-1',
    status: 'created', acceptedSeq: 2,
  },
}
const result: HarnessRequestResult<'turn/start'> = accepted.result

// 无参消息不发送 params。
const ping: HarnessRequest<'health/ping'> = {
  jsonrpc: '2.0', id: 0, method: 'health/ping',
}
const initialized: HarnessClientNotification = {
  jsonrpc: '2.0', method: 'initialized',
}

// 完整联合保留方法与参数对应关系，判断方法后可直接访问其参数。
function readRequestLabel(message: HarnessRequest): string {
  if (message.method === 'turn/start') return message.params.clientRequestId
  return message.method
}
const label = readRequestLabel(request)
```

源码附简短中文注释。测试见 [methods.test.ts](tests/app/methods.test.ts)，直接复用初始化、能力、健康、Thread、Turn、审批、事件流和历史的既有 JSON fixtures，不新增重复 wire 样例。新增 23 项测试，覆盖 15 个方法与既有具体 Schema 输出的完整配对、JSON 往返、无参/空参数区别、请求/通知联合收窄、响应格式和通知方向；其中 19 个持久的 @ts-expect-error 消费者样例由包级 tsc 验证，包含未知方法、联合参数串用、身份覆盖、错误方向、缺失参数、错误结果和混合响应。这些类型样例不会在运行时执行；当前测试不模拟真实 Dispatcher 或 Client 请求等待表。

### `src/app/schema.ts`

源码：[app/schema.ts](src/app/schema.ts)。公开入口：`@browseros/harness-protocol/app/schema`。本文件按 methods.ts 的静态映射汇总既有完整消息 Schema，不重复定义 DTO，不建立实际 Dispatcher，也不修改既有消息格式。

| 导出 | 用途 |
| --- | --- |
| `HarnessRequestSchemas` | 102 个方法到完整请求 Schema 的只读对应表 |
| `HarnessSuccessResponseSchemas` | 102 个原请求方法到完整成功响应 Schema 的只读对应表 |
| `HarnessClientNotificationSchemas` | Client → Host 通知表，当前仅 initialized |
| `HarnessServerNotificationSchemas` | Host → Client 通知表，含线程事件、会话目录和历史变更提示、专家目录、发现结束与原专家任务、工作区授予、Browser 委派和后台任务变化 |
| `HarnessNotificationSchemas` | 两个方向合并的已知通知表 |
| `HarnessRequestMethodSchema` | 只接受请求表自身键的已知请求名校验 |
| `HarnessNotificationMethodSchema` | 只接受通知表自身键的已知通知名校验 |
| `HarnessRequestSchema` | 接收 unknown 对象，验证完整 RPC 请求及对应方法参数 |
| `HarnessClientNotificationSchema` | Host 使用的 Client 通知校验入口 |
| `HarnessServerNotificationSchema` | Client 使用的 Host 通知校验入口 |
| `HarnessNotificationSchema` | 共用代码使用的已知通知联合入口，不限制两个方向 |
| `createHarnessResponseSchema(method)` | 按原请求方法组合成功响应与通用错误响应 Schema |
| `HarnessRequestParseResult` | 请求文本解析的成功/失败联合，失败复用既有 RPC 错误格式 |
| `parseHarnessRequest(text)` | 请求专用的 JSON 文本解析、外层/方法/参数校验与错误分类 |

共 14 个公共导出，其中 13 个为运行时值、1 个为类型。五张表通过 Object.freeze 防止增删/替换表项，请求、成功响应和分方向通知表还以映射类型检查完整覆盖与类型配对；冻结不要求修改或冻结 Zod 内部对象。表项复用原 Schema 实例，不开放运行时插件方法注册。

**对象入口、方法名和具体校验**

请求入口先使用 `JsonRpcRequestSchema` 检查合法 JSON、RPC 版本、ID、外层字段和参数容器，再选择唯一对应的完整请求 Schema。通知入口同样先检查 `JsonRpcNotificationSchema`，再按名称与方向选择已有 Schema。内部 `createKnownMessageSchema` 统一完成这些步骤，并把具体参数/事实的错误位置原样保留，例如 params.throughSeq 或 params.event.seq。

查表只使用自身键，不把 constructor、toString、__proto__ 等继承属性当作方法。102 个请求名均来自当前封闭协议，审批/Item 等持久事件名不能作为顶层 RPC 方法透传。已知通知名不能作为请求名，反之亦然。无参方法、必填参数、严格字段、JSON getter 防护、事件版本、订阅边界和历史投影约束继续使用各文件已有规则。

Host 接收通知时使用 HarnessClientNotificationSchema，Client 接收通知时使用 HarnessServerNotificationSchema；相反方向的合法通知仍被拒绝。HarnessNotificationSchema 只适用于确实需要处理两个方向的共用代码，不能作为跳过方向判断的入口。聚合请求输出是完整 HarnessRequest 联合，按解析结果的 method 收窄后再使用具体参数；如果调用方已经知道方法，也可直接选择 HarnessRequestSchemas 中的对应项。

**响应必须按原请求方法选择**

响应 wire 不包含 method，不能把所有成功结果做宽松联合后据此猜测方法。调用方从请求等待表取出原方法，通过 HarnessSuccessResponseSchemas[method] 验证成功消息，或使用 createHarnessResponseSchema(method) 同时支持成功和通用错误响应。工厂在构建时也校验传入方法，未类型化代码传入未知或继承属性名会抛出 ZodError。

工厂对方法字面量及泛型调用均保留相应的 HarnessResponse 类型。它校验完整 RPC 消息格式和方法结果，不核对该响应是否属于某个实际挂起的请求；调用方仍必须匹配当前连接的请求 ID，包括合法 ID 0。通用错误格式继续允许无法识别请求时的 null ID，但不能据此把错误关联给任意挂起请求。结果状态、业务错误、审批/游标等载荷约束继续由原 Schema 执行。

**请求文本解析与错误层级**

`parseHarnessRequest` 返回 `{ success: true, data }`，或 `{ success: false, id, error }`；错误不会自动写入任何连接，也不执行请求。它复用 rpc/schema.ts 的 parseJsonRpcMessage，按以下顺序分类：

| 失败位置 | 错误码 | ID 与行为 |
| --- | --- | --- |
| JSON 文本语法错误 | `PARSE_ERROR` / -32700 | id 为 null |
| RPC 外层无效、batch 或消息不是请求 | `INVALID_REQUEST` / -32600 | 保留可识别的非 null ID，否则为 null |
| 外层合法，但请求名不属于已知请求表 | `METHOD_NOT_FOUND` / -32601 | 保留请求 ID |
| 已知方法，但参数缺失、不合类型或违反具体约束 | `INVALID_PARAMS` / -32602 | 保留请求 ID |

参数首先要满足 RPC 对象/数组容器要求，因此 params 为标量等外层错误在方法检查之前返回 INVALID_REQUEST；外层合法的错误对象/数组、无参方法携带参数、初始化协议版本不支持等返回 INVALID_PARAMS。此处不新增 Harness 业务错误码，也不把后续授权、服务可用性或执行失败归为参数校验失败。

这是**预期输入为请求**的解析器，不是完整 WebSocket 消息路由器。合法通知送入该函数仍被作为“不是请求”拒绝；收包方须先识别消息种类，对通知使用对应方向的通知入口，不能依据请求专用解析器的失败对通知自动发送错误响应。服务端是否响应、忽略或记录输入由后续 Dispatcher/传输实现决定。

以下为本地消息校验示例，不需要启动 Host：

```ts
import {
  HarnessRequestSchema,
  HarnessClientNotificationSchema,
  HarnessServerNotificationSchema,
  createHarnessResponseSchema,
  parseHarnessRequest,
} from '@browseros/harness-protocol/app/schema'

// 校验 unknown 消息后，通过 method 收窄到具体方法。
const request = HarnessRequestSchema.parse({
  jsonrpc: '2.0', id: 0, method: 'health/ping',
})
if (request.method !== 'health/ping') throw new Error('预期为活性探测请求')

// 等待表提供原方法，响应本身不添加 method。
const response = createHarnessResponseSchema(request.method).parse({
  jsonrpc: '2.0', id: 0,
  result: { status: 'ok', hostEpoch: 'host-1' },
})
if (response.id !== request.id) throw new Error('响应 ID 不匹配')
if (!('result' in response)) throw new Error('收到 RPC 错误响应')
const status = response.result.status

// Client 的初始化确认仅能通过对应方向的通知入口。
const initialized = HarnessClientNotificationSchema.parse({
  jsonrpc: '2.0', method: 'initialized',
})
const wrongDirection = HarnessServerNotificationSchema.safeParse(initialized)

// 已知方法缺少必填参数：返回 INVALID_PARAMS，仍保留 ID 0。
const invalid = parseHarnessRequest(JSON.stringify({
  jsonrpc: '2.0', id: 0, method: 'turn/start',
}))
```

源码附简短中文注释。测试见 [app/schema.test.ts](tests/app/schema.test.ts)，继承属性方法名及 20 类文本错误样例见 [app/schema.json](tests/app/fixtures/schema.json)；有效请求、结果和通知复用既有 fixtures。新增 125 项测试，覆盖 15 个方法的对象/文本校验与响应工厂、错误参数、表项完整性/冻结、原型名称拒绝、getter 防护、错误路径、通知方向/事件版本、泛型结果类型及四层解析错误。另有 5 个持久 @ts-expect-error 消费者样例，由包级 tsc 检查未知方法、聚合结果需收窄、响应串用和错误方向。当前测试不实现真实初始化状态机、权限、请求等待表、业务分发或传输联调。

### app 目录完整性复核（2026-11-02）

本次检查覆盖 app 的 12 个文件、方法表、具体/聚合 Schema 及与事件/历史的组合。首轮 15 个请求和 2 个通知的协议定义齐全；检查范围是源代码与协议数据，不能据此认定实际 Harness 已具备鉴权或副作用安全。本目录没有实现数据库事务、Host 连接状态机或网络收发。

| 文件 | 已核对的功能与边界 |
| --- | --- |
| `initialize.ts` | 版本、连接身份、能力数据及无参 initialized；真正握手状态/支持的事件版本仍由消费端检查 |
| `capabilities.ts` | Driver 描述、重复类别和订阅限额声明的一致性；声明不授予权限，也不实际执行限额 |
| `health.ts` | 无参探测及 hostEpoch，活性不等同所有驱动就绪 |
| `common.ts` | 正安全整数页大小、不透明 cursor、末页 null 与 JSON 转换检查；保留空扫描续页的通用语义 |
| `thread.ts` | 元数据、来源、快照、四种方法；本次补上零事件活跃引用、创建来源和列表页归属/身份冲突校验 |
| `turn.ts` | 九种状态、错误/时间组合、八类预算声明、四种方法、非 created 状态的快照进度校验及根会话状态白名单 |
| `approval.ts` | 一次性决定、实际 Thread/Turn/invocation 绑定、有效区间及提交凭据；实际到期/撤权/消费仍由服务判断 |
| `item.ts` | 七类载荷、工具未知结果、审批关联与投影序号；本次补上审批决定相对卡片创建的因果顺序 |
| `event-stream.ts` | 固定事件窗口、范围/顺序、订阅代际、精确取消与单条通知格式；跨通知状态及真实交接待实现 |
| `history.ts` | 固定 throughSeq 的公共 Item 分页、页内范围/排序/重复/越界限制；真实历史版本与 cursor 有效性待实现 |
| `methods.ts` | 全部方法/通知映射、完整联合、无参规则与方向，保持纯类型导出 |
| `schema.ts` | 全量校验表、未知/继承方法拒绝、方向选择、响应工厂及四层请求解析错误分类 |

修复前，以下 6 类自相矛盾的数据均能通过原 Schema；现已拒绝，并验证完整 RPC/历史/Item 事件入口继承相同约束：

| 缺口 | 修复后的约束 |
| --- | --- |
| throughSeq=0 却带非 null activeTurnId | 零事件 Thread 快照只能没有活跃执行 |
| Turn 已运行/等待/取消中/终结，却只应用到 acceptedSeq | 非 created 状态要求 throughSeq > acceptedSeq |
| 公共 thread/create 返回 delegation 来源 | 创建结果必须是 root；授权后的内部线程读取/恢复不受此限制 |
| 单页重复 threadId，包括携带冲突元数据的重复 | Thread 列表页身份唯一 |
| 同一列表页混合多个 Profile | 页内 Profile 一致，连接级授权仍须另外检查 |
| 审批决定序号早于或等于卡片创建序号 | createdSeq < decidedSeq <= lastSeq |

这些修改收紧异常数据的校验，不新增字段、方法、依赖或公共导出；不是数据库修复/历史迁移。审计样例与回归见 [audit.test.ts](tests/app/audit.test.ts)、[audit.json](tests/app/fixtures/audit.json)。新增 25 项测试，覆盖 6 类问题、八种非 created 状态、正常边界、响应工厂以及历史/事件组合；原有合法 fixtures 全部继续通过。

以下仍是后续实现必须满足的安全约束，当前 Schema 测试不能证明它们已经成立：

| 优先级 | 尚需实现的约束 | 主要归属 |
| --- | --- | --- |
| P1 | 宿主认证、Origin 校验、初始化前调用拒绝、重复握手与超时、当前 Profile/主体对每个 Thread/Turn/审批/引用的授权；消费事件前检查支持的 eventSchemaVersion | Host / App Server / Client |
| P1 | 单 Thread 活跃 Turn 互斥、clientRequestId 持久去重/冲突、审批有效性与一次性消费、执行点重新授权、预算求交与实际扣减、取消后禁止继续派发 | Core / Policy / Approval / Executor / Storage |
| P1 | 解析前限制实际 UTF-8 消息字节数、连接/请求/订阅数和有界队列；不能把 maxMessageBytes/maxSubscriptions 的声明或允许的安全整数上界当成已经执行的资源限制 | Transport / App Server |
| P1 | 事件先提交后广播、快照一致性与固定历史版本、cursor 授权/代际/过期、backlog/live 原子交接；重连去重、旧订阅丢弃和成功应用后推进游标 | Storage / App Server / Client |
| P1 | 对响应核对原请求 ID、当前连接 Profile、Thread/Turn/审批/订阅目标和读取边界；按实际等待请求的方法验证结果，不能只看某个 Schema 通过 | Client / Dispatcher |
| P2 | thread/create 仍未定义持久创建幂等键；响应丢失后不能无条件自动重试并承诺只创建一次 | 后续协议扩展 / ThreadService / Client |

P1 表示接入真实调用前的必要实现门槛，不表示当前只有 DTO 的代码已经存在可远程利用的服务漏洞。空列表扫描页继续以 nextCursor 表示是否结束，服务端仍须保证 cursor 取得进展；不把事件/历史窗口的非空续页限制强行套到通用分页。此次未验证真实 WebSocket、SQLite、浏览器或工具执行路径。

### events 目录一致性复核（2026-11-03）

本次覆盖 envelope.ts、lifecycle.ts 及 app 的事件读取、订阅通知、Thread/Turn 快照与历史 Item 组合。复核结论与修复如下：

| 检查项 | 结论 |
| --- | --- |
| DTO 一致性 | 事件复用 Thread、Turn、ThreadItem、审批 DTO；app 新增的审批因果约束能够传递到事件载荷。内部委派 Thread 的创建事实合法，公共 thread/create 的 root 限制不会误伤它 |
| 身份关联 | 已检查载荷与 envelope 的 Profile/Thread/Turn/Item 对应及父子身份分离；外键真实存在性、审批原记录和授权仍由服务核对 |
| 序号 | 修复其他事实及 Turn 接纳、Item 创建、文本前序引用占用 seq=1；子结算边界收紧为至少 3，父子序号仍各自独立 |
| 文本增量 | 修复 textOffset 与 delta.length 各自合法、相加却超出安全整数的问题；继续使用 UTF-16 长度 |
| 版本与未知类型 | 基础及具体事件仅接受 schemaVersion=1，app 读取/通知入口继承同一限制；基础格式允许陌生 type，业务联合封闭为 15 类。initialize 报告的 eventSchemaVersion 仍须由 Client 显式检查支持情况 |

回归见 [events/audit.test.ts](tests/events/audit.test.ts)、[events/audit.json](tests/events/fixtures/audit.json)。新增 67 项测试，覆盖全部 15 类事实的 app 组合、错误版本、序号保留、父子边界、UTF-16 溢出、未知事件、getter 防护及与快照/历史的 DTO 一致性。原生命周期测试中“子结算边界为 1”的样例改为合法边界 3，不再把无法覆盖子结算事实的游标当成有效输入。

本次仅收紧异常事件的校验，未新增字段、方法、依赖、公共导出或版本号。测试采用独立协议样例，不能证明整段历史迁移合法、外键真实存在、事件序号/身份全局唯一、事务提交先于广播或重放去重正确；这些行为需在后续 Core/Storage/Client 实现中验证。

### Job、Workflow 与领域事件

- [`domain/job.ts`](src/domain/job.ts) 定义可信 Host 的 Agent Job 和 Workflow Job 请求、凭据和快照。优先级为 0 至 100，默认 0。Agent Job 固定原 Turn 输入和预算，Workflow Job 固定单 Agent 或顺序双 Agent 定义。快照按 `kind` 分支，分别携带原 `turnId` 或 `workflowRunId`。
- [`domain/workflow.ts`](src/domain/workflow.ts) 定义版本化工作流及节点快照，支持单 Agent、单 ToolTask、顺序双 Agent 和两种混合顺序。第二节点声明前序输入来源，Agent → ToolTask 可声明助手文本精确匹配条件。运行快照保留节点状态、原 Job 或 Turn，以及已提交的输入检查点。
- [`events/domain.ts`](src/events/domain.ts) 定义 Job 领域事件，`aggregateType` 为 `job`，`seq` 按 Job 独立递增。事件必须与快照的 Job ID、Profile、序号和更新时间一致。Jobs 以独立事件页返回这些记录，Thread 事件继续使用 Thread 自己的水位。

请求与定义以 SQLite 可持久化的 JSON 表示进行幂等比较。优先级、预算和工具参数中的 `-0` 统一为 `0`，显式字段与省略规则由各自的 Schema 固定。具体授权、入队和原执行关联见 [Jobs](../jobs/README.md) 与 [Workflow](../workflow/README.md)。这三个入口供内部 Host 与仓储消费。

`domain/goal.ts` 定义可信 Host 的持久创建输入、原执行关联、revision、绝对期限、预算与文本判定证据。`GoalEventSchema` 采用独立 Goal 序号，当前序号等于该次快照的 revision。`AgentJobRequestSchema` 增加可选绝对期限，既有请求继续有效。公共 RPC 与 Thread 事件类型保持现有版本。 [Goal Schema](src/domain/goal.ts) · [领域事件](src/events/domain.ts)

`domain/plan.ts` 定义可信 Host 的单 Agent 草稿输入、内容 revision、确认凭据与运行快照。`PlanEventSchema` 使用独立的 seq，确认事件持久化被固定的内容版本。 [Plan Schema](src/domain/plan.ts) · [领域事件](src/events/domain.ts)

`domain/question.ts` 定义单选提问、稳定选项 ID、原 Turn 定位和答复凭据。`QuestionEventSchema` 以独立 seq 记录从待答到终态的快照，并核对聚合身份和 revision。 [问答契约](src/domain/question.ts) · [领域事件](src/events/domain.ts)

### 包配置与验证

包名为 `@browseros/harness-protocol`，当前 package 版本为 `0.1.0`；它与 Harness 协议版本 `1`、JSON-RPC 格式版本 `"2.0"`、事件格式版本 `1` 分别管理。五个 RPC 子入口为 `./rpc/types`、`./rpc/version`、`./rpc/errors`、`./rpc/messages` 和 `./rpc/schema`；另提供 `./app/initialize`、`./app/capabilities`、`./app/health`、`./app/common`、`./app/thread`、`./app/turn`、`./app/approval`、`./app/item`、`./app/event-stream`、`./app/history`、`./app/methods`、`./app/schema`、`./events/envelope` 及 `./events/lifecycle`。

根 workspace、依赖锁与本包配置已补齐。可在 `packages/browseros-agent` 根目录运行：

```powershell
bun run --filter @browseros/harness-protocol test
bun run --filter @browseros/harness-protocol typecheck
node node_modules/@biomejs/biome/bin/biome check packages/harness/protocol
```

测试包含 6 个有效消息和 18 个无效消息的持久 JSON fixtures，及解析错误分类、字段存在性、数字精度、九类业务错误、JSON 非法值、循环/共享引用、getter、特殊数据键和深层嵌套等场景。验证结果见文末本次变更记录。

当前通过本包 1605 项测试（2918 次断言），包含 82 项 RPC、49 项初始化、24 项能力查询、28 项活性探测、41 项分页、190 项线程、188 项执行、105 项审批、131 项 Item、88 项 envelope、198 项生命周期、143 项事件流、98 项历史、23 项方法映射、125 项应用校验、25 项 app 审计和 67 项 events 审计回归测试；包级 TypeScript、整个模块的 Biome、公开入口及消息组合验证均已通过。包级 tsc 同时验证了 methods 的 19 个和 app/schema 的 5 个持久无效消费者样例；全部 12 个 app 与 2 个 events README 使用示例经 TypeScript 编译和 Bun 执行通过，app/events 的 300 个公共导出和 82 处本地链接均已核对。此前已通过其他示例与离线 frozen lockfile 验证；本次未改动依赖。根 package.json 保留原有 CRLF 换行；差异空白检查使用 `git -c core.whitespace=cr-at-eol diff --check`。

## 源码参考与采纳方式

以下对应关系根据本地 Codex 和 DeepSeek Harness 源码确定，用于指导实现；GensideAI 定义自己的协议，不声明与任一项目 wire-compatible。

### Codex：执行控制协议

主要参考 `codex-rs/app-server-protocol` 中的客户端控制面定义。

| 本模块内容 | 源码参考 | 借鉴内容 |
| --- | --- | --- |
| JSON-RPC 版本常量 | [rpc.rs](../../../../../../codex/codex-rs/app-server-protocol/src/rpc.rs) | `JSONRPC_VERSION = "2.0"`；本模块导出 `JSON_RPC_VERSION` 并计划用于标准消息字段 |
| RPC 消息与错误 | [rpc.rs](../../../../../../codex/codex-rs/app-server-protocol/src/rpc.rs) | `RequestId`、`JSONRPCMessage`、请求/响应/通知分类，以及结构化错误的 code/message/data |
| 标准错误码 | [app-server/src/error_code.rs](../../../../../../codex/codex-rs/app-server/src/error_code.rs) | `-32600` 至 `-32603` 的分类；完整标准码以 JSON-RPC 规范为依据，Harness 业务标识依照本项目方案定义 |
| 初始化与能力协商 | [protocol/v1.rs](../../../../../../codex/codex-rs/app-server-protocol/src/protocol/v1.rs) | `InitializeParams`、`InitializeCapabilities`，初始化阶段明确客户端信息和能力 |
| 方法与参数/结果映射 | [protocol/common.rs](../../../../../../codex/codex-rs/app-server-protocol/src/protocol/common.rs) | 参考 client_request_definitions 将方法与 params/response 配对、ClientNotification/ServerNotification 的方向分类及 TryFrom 对具体载荷的转换校验；本项目使用封闭 TypeScript 映射、现有 Zod Schema、按方法选择及独立响应工厂，不照搬 Rust 宏、上游方法集合或初始化格式 |
| Thread 与 Turn 数据 | [protocol/v2/thread.rs](../../../../../../codex/codex-rs/app-server-protocol/src/protocol/v2/thread.rs)、[protocol/v2/turn.rs](../../../../../../codex/codex-rs/app-server-protocol/src/protocol/v2/turn.rs) | 会话创建、读取、恢复，以及 `TurnStartParams`、`TurnInterruptParams` 和 `TurnStatus` 等控制数据 |
| Thread 元数据与查询 | [protocol/v2/thread_data.rs](../../../../../../codex/codex-rs/app-server-protocol/src/protocol/v2/thread_data.rs)、[protocol/v2/thread.rs](../../../../../../codex/codex-rs/app-server-protocol/src/protocol/v2/thread.rs) | 参考 Thread 的元数据/父线程关联，以及 ThreadListParams 的不透明游标和过滤、ThreadReadParams、ThreadResumeParams 的具名方法结构；本项目采用 thread/create、Profile 绑定、Unix 毫秒和 throughSeq 快照，不开放上游 history/path 恢复覆盖 |
| Turn 数据与执行控制 | [protocol/v2/thread_data.rs](../../../../../../codex/codex-rs/app-server-protocol/src/protocol/v2/thread_data.rs)、[protocol/v2/turn.rs](../../../../../../codex/codex-rs/app-server-protocol/src/protocol/v2/turn.rs) | 参考 Turn 的状态/错误/时间字段、带 type 的 UserInput，以及中断明确 Thread/Turn 目标；本项目使用九种状态、Unix 毫秒、持久 clientRequestId、接纳凭据/快照和中断确认，不照搬上游状态集合、配置覆盖、完整 Item 或多模态输入 |
| 审批执行关联与决定 | [protocol/v2/item.rs](../../../../../../codex/codex-rs/app-server-protocol/src/protocol/v2/item.rs) | 参考审批与 Thread/Turn/调用展示单元的关联，以及明确的允许/拒绝决定；本项目绑定持久 approvalId/invocationId，采用独立 approval/respond 请求，不开放上游 AcceptForSession、策略修改或 Cancel 决定 |
| Item 与生命周期通知 | [protocol/v2/item.rs](../../../../../../codex/codex-rs/app-server-protocol/src/protocol/v2/item.rs)、[protocol/common.rs](../../../../../../codex/codex-rs/app-server-protocol/src/protocol/common.rs) | 参考 ThreadItem、带 type 的载荷与 started/completed/delta 分类；本项目使用独立 Thread seq、统一 invocationId、严格摘要/引用及持久批量文本事件，turn/settled 明确涵盖四种终态；不照搬原始工具参数、完整输出或上游所有通知名 |
| 连接订阅与取消结果 | [protocol/v2/thread.rs](../../../../../../codex/codex-rs/app-server-protocol/src/protocol/v2/thread.rs) | 参考 thread/unsubscribe 的具名参数及状态结果；本项目显式 thread/subscribe，使用数字回放边界、当前连接 subscriptionId 与替换代际，取消时要求精确身份；不照搬上游仅 threadId 的参数或状态集合 |
| 公共 Item 历史分页 | [protocol/v2/thread.rs](../../../../../../codex/codex-rs/app-server-protocol/src/protocol/v2/thread.rs) | 参考 ThreadItemsListParams/ThreadItemsListResponse 的独立历史读取、不透明 cursor、limit 和末页 null；本项目使用 history/read、统一 ThreadItem、固定 createdSeq 升序及 throughSeq 快照，不开放上游 Turn 过滤、Item anchor、倒序或 backwardsCursor |

### DeepSeek Harness：TypeScript 类型组织与持久事件

| 本模块内容 | 源码参考 | 借鉴内容 |
| --- | --- | --- |
| JSON 基础类型 | [core/session/src/json.ts](../../../../../../deepseek-harness/packages/core/session/src/json.ts) | 递归 `JsonValue` 定义；本模块拆出 `JsonPrimitive` 和 `JsonObject` 便于复用 |
| JSON 运行时边界 | [core/session/src/json.ts](../../../../../../deepseek-harness/packages/core/session/src/json.ts) | 参考普通容器、数据属性和无环遍历思路；本模块在 Zod 中使用独立的迭代 JSON 检查 |
| RPC 请求标识 | [sdk/protocol/src/transport.ts](../../../../../../deepseek-harness/packages/sdk/protocol/src/transport.ts) | `JsonRpcId = string \| number` |
| 方法类型映射 | [sdk/protocol/src/types.ts](../../../../../../deepseek-harness/packages/sdk/protocol/src/types.ts) | 参考 HarnessSdkRequestMap 的 params/result 配对、无参 undefined 标记和 HarnessSdkNotificationMap 的载荷关联；本项目显式列出 16 个请求、拆分两个通知方向，使用封闭 type 别名与完整消息辅助类型，不开放声明合并或照搬 session/prompt/shutdown |
| 初始化结果 | [sdk/protocol/src/types.ts](../../../../../../deepseek-harness/packages/sdk/protocol/src/types.ts) | 参考具名 InitializeParams/InitializeResult 和 serverInfo；本项目字段按方案第 8 节定义，Driver 能力按第 5.1 节定义 |
| 类型化持久事件 | [core/session/src/types.ts](../../../../../../deepseek-harness/packages/core/session/src/types.ts) | 参考 SessionEventMap/SessionEvent 的名称与载荷对应、type/seq/time/data 组织及 turn/start/end、assistant/chunk 与完整消息分离；本项目使用独立版本、封闭已知联合、UTC 时间、批量持久文本和原生 DTO，不照搬 Unix 毫秒、SDK chunk、可扩展映射或 ignorable 跳过规则 |
| 持久事实的通知封装 | [sdk/protocol/src/types.ts](../../../../../../deepseek-harness/packages/sdk/protocol/src/types.ts) | 参考 SessionEventNotification 在 session.event 中携带完整日志事实；本项目 thread/event 绑定当前连接订阅、声明上一投递边界，并提供独立 events/read，不照搬上游对运行时所有 Session 的事件通知范围 |
| Thread 身份与来源组织 | [core/session/src/types.ts](../../../../../../deepseek-harness/packages/core/session/src/types.ts) | 参考 SessionHeader 的独立持久身份、Unix 毫秒与 parentSession/origin 元数据；本项目使用普通字符串及显式 root/delegation 联合，不把 SessionId 等同 DriverSession，也不照搬会话加载行为 |
| Turn 与 Step 边界 | [core/session/src/types.ts](../../../../../../deepseek-harness/packages/core/session/src/types.ts) | 参考 turn/start、turn/end 与 step/start、step/end 的分离；本项目 Turn 使用持久字符串 ID，由 Core/Storage 同事务提交接纳凭据，不采用上游数字轮次、输入排队或日志 flush 语义 |
| 审批的独立 wire 类型 | [interaction/user-approval/src/types.ts](../../../../../../deepseek-harness/packages/interaction/user-approval/src/types.ts)、[host/apiproxy/src/api/approvals.schema.ts](../../../../../../deepseek-harness/packages/host/apiproxy/src/api/approvals.schema.ts) | 参考不依赖 Cordis 的审批标识/一次性结果，以及 sessionId/approvalId/决定载荷的校验；本项目使用普通字符串、approve_once/reject 和实际 Thread/Turn/invocation 绑定，不采用上游 pending client-response 路由或直接照搬其结果词汇 |
| 消息与工具配对 | [core/session/src/types.ts](../../../../../../deepseek-harness/packages/core/session/src/types.ts) | 参考 user/message、assistant/message 和 tool/call、tool/result 的 callId 配对；本项目使用 invocationId 更新公共 Item，不把上游原始模型消息、arguments 字符串或工具私有 meta 直接透传给 Client |
| 从事实派生历史 | [core/session/src/types.ts](../../../../../../deepseek-harness/packages/core/session/src/types.ts) | 参考历史从 SessionEventMap 的追加日志派生、完整消息与原始 chunk 分离；本项目读取固定 Thread 边界的公共 Item 投影，历史读取不触发执行，不把模型上下文、request/header 或私有工具 meta 作为公共 transcript |
| 传输适配参考 | [sdk/protocol/src/transport.ts](../../../../../../deepseek-harness/packages/sdk/protocol/src/transport.ts) | 参考按 id/method 区分请求/响应/通知、未知请求的方法错误、错误传播及关闭时清理 pending 请求；本项目先做严格 RPC/应用 Schema 校验，不将错误参数默认替换为空对象；具体传输与请求等待表留给后续 Host/Client 模块 |
| 错误信息保留 | [sdk/protocol/src/transport.ts](../../../../../../deepseek-harness/packages/sdk/protocol/src/transport.ts) | `JsonRpcResponseError` 保留 code/message/data；本模块定义可序列化载荷，data 使用 `JsonValue` 约束 |

DeepSeek SDK 的请求表当前包含 `initialize`、`session/prompt` 和 `shutdown`，因此其方法类型映射可以借鉴；GensideAI 的完整 Thread/Turn 控制面及领域 API 仍需按自身方案定义。

## GensideAI 需要明确的协议选择

### 标准 JSON-RPC 2.0 与传输分离

Codex 的 `rpc.rs` 明确说明省略 `jsonrpc` 字段。GensideAI 按实施方案保留 `"jsonrpc": "2.0"`，首期不支持 batch。协议定义与传输实现分离。

UI 主通道使用 JSON-RPC 2.0 over WebSocket，每个文本消息承载一个完整 RPC 消息。DeepSeek 的 SDK 使用按换行分帧的 stdio 传输，可为后续字节通道实现提供参考。Chromium 私有通道单独定义认证和方法白名单。

### 身份、幂等和游标

- 明确 Profile、Thread、Turn、Item、invocation 和 event 的身份及关联。
- Profile 由已认证的宿主连接绑定；参数中的标识不赋予调用者切换 Profile 或访问其他对象的权限。
- RPC request id 仅关联一次连接请求；持久执行 ID 和幂等键各自定义。
- Thread 事件使用 Thread 内的 seq；Job、Workflow、Goal 等非 Thread 聚合使用独立聚合游标。
- 协议版本、事件 Schema 版本、投影版本和能力目录 revision 分别表达，不共用一个计数器。
- `app/event-stream.ts` 已定义 afterSeq/throughSeq 读取窗口、订阅身份及通知接续边界；真实顺序、完整性、重复处理和重连由对应服务与 Client 实现。

### 审批、事件和执行生命周期

- 审批的待决数据与独立 `approval/respond` 请求类型/Schema 已定义；持久审批身份、决定记录及一次性消费由后续审批/存储服务实现。
- RPC 响应、实时通知与持久执行事实分别定义；请求得到响应不等于 Turn 已结束。
- 持久事件提交后再广播；模型历史和 Client 状态从已提交事实投影。
- Client 断线或视图卸载不自动取消执行；中断通过显式命令提交。
- 未知事件的可忽略性与版本兼容规则需要明确；影响执行或恢复的未知必需事件不能静默跳过。

上述内容在本模块中定义数据格式与可表达的语义；事务、授权、幂等接纳和执行互斥由对应服务实现并验证。

## 首轮建设范围

先建立 RPC、应用控制和持久事件所需的最小完整协议，作为 `core-api`、Core、存储和 Client 后续实现的共同输入。

### 目标目录

以下是首轮目标结构，不代表所有文件已经存在：

```text
protocol/
├── package.json
├── tsconfig.json
├── README.md
├── src/
│   ├── rpc/       # 消息格式、错误、协议版本与能力协商
│   │   ├── types.ts
│   │   ├── version.ts
│   │   ├── errors.ts
│   │   ├── messages.ts
│   │   └── schema.ts
│   ├── app/       # 初始化、Thread/Turn、审批、查询与订阅 DTO
│   │   ├── initialize.ts    # 已实现握手类型与校验
│   │   ├── model.ts         # 按认证 Caller 读取有界模型目录
│   │   ├── capabilities.ts  # 已实现共享能力描述和 capabilities/read
│   │   ├── health.ts        # 已实现 health/ping 活性探测协议
│   │   ├── common.ts        # 已实现公共分页参数和结果校验
│   │   ├── thread.ts        # 已实现线程元数据/快照及四种控制方法
│   │   ├── turn.ts          # 已实现执行状态/输入/预算及三种控制方法
│   │   ├── approval.ts      # 已实现待决审批和独立决定提交协议
│   │   ├── item.ts          # 已实现七类展示载荷及公共 ThreadItem 投影
│   │   ├── event-stream.ts  # 已实现固定窗口读取、连接订阅和事实通知
│   │   ├── history.ts       # 已实现固定边界的公共 Item 历史分页
│   │   ├── methods.ts       # 已实现请求/通知类型映射及完整消息联合
│   │   └── schema.ts        # 已实现运行时校验表、响应工厂及请求解析
│   └── events/    # Thread/Turn/Item 事件、公共 envelope 与领域事件边界
│       ├── envelope.ts     # 已实现公共字段、事件版本与 Schema 工厂
│       └── lifecycle.ts    # 已实现 15 类核心事实及已知事件联合
└── tests/
    ├── rpc/
    │   ├── schema.test.ts
    │   └── fixtures/messages.json
    ├── app/
    │   ├── initialize.test.ts
    │   ├── capabilities.test.ts
    │   ├── health.test.ts
    │   ├── common.test.ts
    │   ├── thread.test.ts
    │   ├── turn.test.ts
    │   ├── approval.test.ts
    │   ├── item.test.ts
    │   ├── event-stream.test.ts
    │   ├── history.test.ts
    │   ├── methods.test.ts
    │   ├── schema.test.ts
    │   ├── audit.test.ts
    │   └── fixtures/
    │       ├── initialize.json
    │       ├── capabilities.json
    │       ├── health.json
    │       ├── pagination.json
    │       ├── thread.json
    │       ├── turn.json
    │       ├── approval.json
    │       ├── item.json
    │       ├── event-stream.json
    │       ├── history.json
    │       ├── schema.json
    │       └── audit.json
    └── events/
        ├── envelope.test.ts
        ├── lifecycle.test.ts
        ├── audit.test.ts
        └── fixtures/
            ├── envelope.json
            ├── lifecycle.json
            └── audit.json
```

### 首轮交付内容

1. 配置有效的独立 workspace 包、TypeScript 配置和窄 exports，并验证根工作区发现结果。
2. 定义 JSON-RPC 请求/响应/通知/错误 Schema，以及初始化、版本和能力协商格式。
3. 定义 Thread/Turn/Item 的身份、状态、DTO 和首期控制方法的参数/结果。
4. 定义持久事件 envelope、基本生命周期和工具事件，以及事件读取/订阅数据。
5. 定义审批请求数据和 `approval/respond` 参数/结果。
6. 建立方法与通知的 TypeScript 类型映射，使运行时 Schema 与静态类型一致。
7. 为有效载荷、无效输入、序列化往返及版本处理建立 fixtures 和测试。

首期方法范围依据实施方案第 8.1 节，包括：

| 类别 | 方法 |
| --- | --- |
| 初始化与能力 | `initialize` / `initialized`、`health/ping`、`capabilities/read` |
| Thread | `thread/create`、`thread/read`、`thread/list`、`thread/list/watch`、`thread/list/changed`（Host 通知）、`thread/resume` |
| Turn | `turn/start`、`turn/read`、`thread/turn/read`、`thread/turn/locate`、`turn/interrupt` |
| 审批 | `approval/respond` |
| 事件 | `events/read`、`thread/subscribe`、`thread/unsubscribe` |
| 历史 | `history/read`、`history/watch`、`history/changed`（Host 通知） |

RPC 运行时校验已采用 Zod `4.5.2`；后续应用与事件 Schema 随对应协议建设补齐。

首轮计划中的 RPC、app 和核心 events 文件已补齐，包含 Item、公共事件 envelope、首批生命周期事实、事件流、历史读取、静态映射及统一运行时校验；事件与历史复用同一 ThreadItem。当前验证范围是公共协议及消息组合，真实 Core/Storage/App Server/Client 行为仍需后续实现。其他持久事件随相应服务新增明确 DTO、Schema 和兼容性测试。

## 后续扩展范围

以下目录随对应能力建设补齐，各自提供可验证的协议定义和 fixtures：

| 目录 | 内容 |
| --- | --- |
| `src/definitions/` | Workflow、Goal、Plan、Preset 等可序列化定义 |
| `src/contributions/` | 工具、Agent、UI 贡献描述，以及 catalog 与 renderer 版本 |
| `src/artifacts/` | ArtifactRef、访问范围、可用性和过期语义 |
| `src/native/` | Chromium 私有方法、grants 和原生资源引用 |

各领域新增方法和事件时，继续遵循明确的方法类型映射、独立聚合身份/游标和已认证访问范围。扩展进度与协议兼容性影响同步记录到本 README。

## 首轮完成标准

- 包可被 workspace 发现，并具备有效配置和明确导出。
- Server 与 Client 可以共用方法、结果、通知和事件定义。
- 跨进程输入有运行时校验；类型、Schema 和 fixtures 保持一致。
- RPC 请求、响应、错误和通知能够进行序列化往返验证。
- 测试覆盖非法输入、版本处理，以及 request id、执行 ID、幂等键和游标各自的数据约束。
- 模块验证无需启动模型、数据库、Chromium 或 Cordis。
- README 准确记录已实现内容、实际验证命令和未完成事项。

协议模块通过上述验证后进入 `core-api` 建设；运行互斥、事务、审批执行和恢复等行为在后续对应模块验收。

## 普通原生对话的模型与预设

[preset.ts](src/app/preset.ts) 的 `preset/list` 请求为 `{}`，只返回普通对话根预设、同一模型目录版本和精确组合。`chat/turn/start`、`chat/turn/admission` 可带 `selection`，省略沿用旧语义。核对时 `includeConfiguration: true` 才返回原快照的公开引用。未确认不推断配置，不改变旧响应。

## 原生技能查看与原文件授权

`skill/list` 首次传空对象，此后传同一 `catalogRevision + offset`。每页最多 3 项、总数至多 32。`skill/read` 精确绑定目录代和 `skillId + revision + digest`，正文 JSON 字符串至多 5600 字节。`service/catalog/watch` 空参数，提示只含 `changed` 或 `unavailable`。

## 出站 MCP 目录和显式发现

`mcp/list {}` 返回至多 8 个已授权服务、全域至多 32 个公开工具名。`mcp/discover` 仅接受 `serverId + serverRevision + expectedBatch`，回执另含新 `batch`。`state` 是当前发现状态，`published` 只表示仍有效的发布版本。复用服务提示，不在协议暴露远端路由、工具原始参数和凭据。

## Jobs 任务中心

[后台任务契约](src/app/jobs.ts) 限定 `jobs/list`、`jobs/read`、`jobs/events/read`、`jobs/admission/read`、`jobs/submit`、`jobs/cancel` 和 `jobs/watch`。`jobs/changed` 只发送 changed 或 unavailable。每页最多 6 项，每次补读最多 8 项进度。后台管理根不进入公共对话目录。

## 工作流执行与节点详情

[工作流契约](src/app/workflow.ts) 包含 `workflow/list`、`workflow/read`、`workflow/submit`、`workflow/admission/read` 和 `workflow/cancel`。直接回执含运行 ID，排队回执含父任务 ID。节点只返回依赖引用和独立水位，不提供运行序号、前序正文和工具参数。

## 执行诊断、上下文与签名下载

[检查接口](src/app/inspection.ts)新增 `diagnostics/access`、`context/read`、`artifact/read` 和 `artifact/release`。授权查询不能授予写入或执行。原 [diagnostics/read 和 export](src/app/diagnostics.ts)兼容可选 `execution`，由原 Turn ID 和接纳序号共同定位。签名 [rollout/export](src/app/rollout.ts)固定普通对话前缀，未知或禁用事件导致整包拒绝。产物类型、长度、偏移、末块校验和与释放目标都用封闭契约，消息不携带任意路径、下载 URL 或认证信息。

## 原执行驱动、配置和子委派

`agent/execution/read` 精确绑定根 Thread、Turn、原 `acceptedSeq` 和 `throughSeq` 下界。只返回同一接纳的公开身份、版本和驱动能力。ACP 必须具有 Preset 与 ACP 配置版本。结果不包含命令或内部会话。

## 变更记录

- 2026-12-22 PR-16 第五十五片 合计 102 请求、11 通知，保留所有全局版本。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-browser-page-outline)

- 2026-12-22 PR-16 第五十四片 新增两个请求，合计 101 请求、11 通知。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-client-plugins)

- 2026-12-22 PR-16 第五十三片 增加三个请求，合计 99 请求、11 通知。验证不兼容版本、越权字段、旧快照和消息表。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-host-plugins)

- 2026-12-21 PR-16 第五十二片 增加四个请求，合计 96 个请求、11 个通知。应用、私有 IPC、事件与投影版本均为 1。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-diagnostics)

- 2026-12-21 PR-16 第五十一片 增加五个请求，复用现有后台任务变化通知。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-workflow)

- 2026-12-21 PR-16 第五十片 新增七项请求与一项通知，未调整协议版本。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-jobs)

- 2026-12-21 PR-16 第四十九片 新增配置只读请求，严格拒绝私有字段和无效关联。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-agent-execution)

- 2026-12-21 PR-16 第四十八片 增加目录与发现两项请求，合计 79 个请求和 10 个通知。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-mcp-inventory)

- 2026-12-21 PR-16 第四十七片 增加三项请求与一个无数据提示。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-skill-directory)

- 2026-12-21 PR-16 第四十六片 新增 `preset/list`，74 个请求、9 个通知。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-chat-presets)

- 2026-12-21 PR-16 第四十二片 增加普通文本的三项签名方法及[严格边界测试](tests/app/chat-turn.test.ts)。应用协议 73 个请求、9 个通知，版本仍为 1。 [阶段 B 验收](../../../GensideAI_Native_Harness_PR16_Stage_B_Acceptance.md)

- 2026-12-21 PR-16 第四十一片 按原接纳定位历史专家任务，分别核验首次回执、最近的有效查询和取消结算，复用受信任的本地结果视图。验证静态与 Cordis、签名双面板、两个 Renderer、撤权与断线重挂。历史操作没有新增外发。
- 2026-12-21 PR-16 第四十片 在原生目录或历史执行行核对工作区原读取，受控预览和显式停止均借用本页连接。静态和 Cordis 验证历史与授予观察共存、原授予撤销和替换、跨连接退订隔离。Windows 双签名页验证原结算、空文件、取消防重和丢包恢复。
- 2026-12-20 PR-16 第三十九片 从原生会话显式定位已离槽执行并核对网页摘要，已加载的助手正文只展示一次。定位、执行状态和原摘要独立授权。验证了 SQLite 连续任务、固定窗口、两页签名读取和重挂。
- 2026-12-20 PR-16 第三十八片 在目录或历史观察之外，按需使用本面板第二个名额观察原委派，收起后精确归还。应用协议 66 个请求、8 个通知。验证了旧 Host、两种装配、双面板反复换绑和断线补读。
- 2026-12-20 PR-16 第三十四片增加 [原根执行状态查询](src/app/turn.ts)，含 65 个请求、8 个通知，协议版本仍为 1。已核对[九态、时间字段、原目标和完整消息](tests/app/turn.test.ts)、[类型映射](tests/app/methods.test.ts)与[双向校验表](tests/app/schema.test.ts)。
- 2026-12-20 PR-16 第三十三片增加签名目录观察和单向提示。协议版本仍为 1，现有 64 个请求、8 个通知。已核对[严格字段和夹具](tests/app/thread.test.ts)、[方法方向](tests/app/methods.test.ts)与[运行时映射](tests/app/schema.test.ts)。

- 2026-12-20 PR-16 第三十二片增加签名历史观察和单向提示。协议版本仍为 1，现有 63 个请求、7 个通知。[字段与边界](tests/app/history.test.ts) · [方向](tests/app/methods.test.ts) · [封闭方法表](tests/app/schema.test.ts)

- 2026-12-20 PR-16 第三十一片说明签名产品对既有历史方法的授权和显式边界要求，协议及报文不变。[签名历史授权测试](../../../apps/server/tests/harness/native-thread-history.test.ts)
- 2026-12-20 PR-16 第三十片共享[根会话判定与管理身份](src/app/thread.ts)，报文、版本和方法数不变。[列表与快照测试](tests/app/thread.test.ts)
- 2026-12-20 PR-16 第二十九片共享原任务目标比较，未新增方法或改变报文。[逐字段目标测试](tests/app/expert-task.test.ts)
- 2026-12-20 PR-16 第二十八片增加签名取消接纳和独立审批命令。应用协议版本 1，共 62 项请求、6 项通知。[请求与回执约束](tests/app/expert-task.test.ts)
- 2026-12-20 PR-16 第二十七片增加原任务只读快照与显式远端查询。应用协议仍为 1，共 60 项请求、6 项通知。[边界校验](tests/app/expert-task.test.ts) · [请求与成功响应](tests/app/schema.test.ts)
- 2026-12-20 PR-16 第二十六片增加 7 项专家单次执行方法及可选目录提示。应用协议保持版本 1，共 58 项请求、6 项通知。通过[原请求与状态校验](tests/app/expert-turn.test.ts)、[方法映射](tests/app/methods.test.ts)和[完整消息分派](tests/app/schema.test.ts)。

- 2026-12-20 PR-16 第二十五片增加原专家版本的只读技能明细。应用协议仍为 1，共 51 项请求、6 项通知。通过[请求及成功响应分派](tests/app/schema.test.ts)和[方法全集](tests/app/methods.test.ts)验证。

- 2026-12-20 PR-16 第二十四片增加可信后继查询、显式配置换版和原请求回读。应用协议仍为 1，共 50 项请求、6 项通知。通过[原注册与版本绑定](tests/app/agent.test.ts)、[方法类型](tests/app/methods.test.ts)和[消息校验](tests/app/schema.test.ts)。

- 2026-12-19 PR-16 第二十三片增加运行时注册列表、移除和历史核对，共 47 项请求和 6 项通知，应用协议仍为 1。覆盖[身份与批次拒绝项](tests/app/agent.test.ts)、[方法映射](tests/app/methods.test.ts)和[完整消息](tests/app/schema.test.ts)。

- 2026-12-19 PR-16 第二十二片增加签名候选读取、显式注册与原请求核对。应用协议仍为 1，共 44 项请求、6 项通知。通过[候选与回执拒绝项](tests/app/agent.test.ts)、[方法映射](tests/app/methods.test.ts)和[分发校验](tests/app/schema.test.ts)。

- 2026-12-19 PR-16 第二十一片增加两项签名专家管理请求，合计 41 项请求、6 项通知。[原配置与前驱回执](tests/app/fixtures/agent.json)、[方法映射](tests/app/methods.test.ts)和[消息校验](tests/app/schema.test.ts)已同步。私有 IPC、事件和投影版本不变。

- 2026-12-19 PR-16 第二十片新增签名显式重新发现、批次观察和结束提示。应用协议 1 共 39 项请求、6 项通知。原目录查询和观察保留原字段。[批次与回执测试](tests/app/agent.test.ts) · [方向和方法表](tests/app/methods.test.ts) · [运行时校验](tests/app/schema.test.ts)

- 2026-12-19 PR-16 第十九片增加 `agent/list/watch` 和 `agent/list/changed`。应用协议仍为 1，原 `agent/list` 不变，旧 Host 缺少观察能力时沿用单次读取。已验证[严格状态和版本](tests/app/agent.test.ts)、[37 项请求和 5 项通知映射](tests/app/methods.test.ts)与[通知方向及聚合解析](tests/app/schema.test.ts)。

- 2026-12-19 PR-16 第十七片增加 `agent/list`。应用协议 1 现有 36 项请求和 4 项通知。旧 Host 缺少方法时本地提示不可用，其他方法与版本不变。已验证[目录严格校验](tests/app/agent.test.ts)、[请求和响应映射](tests/app/methods.test.ts)、[聚合解析](tests/app/schema.test.ts)。
- 2026-12-18 PR-16 第十五片增加网页摘要原根委派的签名订阅和变化提示。应用协议 1 有 35 项请求。事件、投影及私有 IPC 版本不变。已验证[方法配对](tests/app/methods.test.ts)、[严格目标、最小通知和参数拒绝](tests/app/schema.test.ts)。
- 2026-12-18 PR-16 第十四片增加签名只读 `browser/turn/delegation/read`。应用协议 1 现有 34 项请求，既有方法、事件、私有 IPC 与投影版本不变。已验证[方法配对](tests/app/methods.test.ts)、[封闭字段、独立水位与状态约束](tests/app/schema.test.ts)和[签名调用](../storage/tests/acceptance/sidebar-browser-delegation.ts)。

- 2026-12-17 PR-16 第十三片在应用协议 1 增加 `browser/turn/interrupt`，复用原取消结果，方法表共 33 项请求。 [方法覆盖](tests/app/methods.test.ts) · [严格参数和响应测试](tests/app/schema.test.ts)

- 2026-12-17 在应用协议 1 增加 `browser/turn/admission`，既有提交、审批与结果报文保持兼容。方法表和 Schema 测试覆盖原接纳、显式空值、非法指纹、缺失及多余字段。 [协议测试](tests/app/schema.test.ts) · [类型映射](tests/app/methods.test.ts)

- 2026-12-08 在应用协议版本 1 中加入原 Browser 根 Turn 摘要查询。测试覆盖封闭请求、原 Item 水位、非空 UTF-8 正文和空摘要。 [协议测试](tests/app/schema.test.ts)
- 2026-12-08 增加按原审批身份只读核对 Browser 持久回执的方法。沿用应用协议版本 1，Schema 测试覆盖批准、拒绝、空回执和额外字段拒绝。 [协议测试](tests/app/schema.test.ts)

- 2026-12-08 增加固定 Browser Turn 待决审批查询。应用协议沿用版本 1，方法映射与严格请求和响应由协议测试覆盖。 [协议测试](tests/app/schema.test.ts)

- 2026-12-07 签名连接新增固定 Browser Thread 创建与 Turn 提交方法，沿用原成功响应 Schema。 [Schema 验证](tests/app/schema.test.ts)

- 2026-12-06 应用协议 1 增加无参授予监听和空载荷 Host 通知。原启动握手继续按 v1 校验。 [协议测试](tests/app/schema.test.ts)

- 2026-12-05 应用协议 1 增加 `workspace/read/admission`，复用原提交参数及接纳结果。Schema 测试覆盖原回执、空回执和额外字段拒绝。 [协议测试](tests/app/schema.test.ts)
- 2026-12-05 在应用协议 1 中加入 `workspace/read/result`。协议测试核对原 Turn 参数、UTF-8 容量、精确省略量和空正文。 [协议测试](tests/app/schema.test.ts)
- 2026-12-05 在应用协议 1 中加入 `workspace/read/grant/current`。验证无参请求、严格的 UUID 或空值结果，以及对路径、主体和代次等额外字段的拒绝。 [协议测试](tests/app/schema.test.ts)

- 2026-12-05 Windows 私有 IPC v1 增加可选的扩展连接票协商和一次性 WebSocket 凭据。 [取票契约](src/native/client-connection.ts)

- 2026-12-04 新增 `./native/profile-binding`，供 v1 私有握手和 Tab 授予共用。 [绑定联调](../storage/tests/integration/native-profile-binding-sqlite.test.ts)

- 2026-12-04 IPC v1 增加可选 `browser-snapshot-v1` 双向能力。继续使用既有 JSON-RPC envelope、JSONL 帧和 v1 健康探针。 [双向联调](../storage/tests/integration/native-browser-gateway-sqlite.test.ts)
- 2026-12-07 `browser-snapshot-v1` 在原通知之外增加带 ID 的授予请求。回执由原授予登记路径生成。 [授予联调](../storage/tests/integration/native-browser-gateway-sqlite.test.ts)

- 2026-12-04 新增 `./native/host-ipc` 与 `./rpc/jsonl-framing`，提供启动身份绑定、私有能力公告与有界 UTF-8 JSONL。IPC 版本为 1。 [双装配 SQLite 验收](../storage/tests/integration/native-ipc-sqlite.test.ts)

- 2026-12-03 增加 Plan 草稿、确认和独立领域事件契约。节点复用单 Agent Workflow 定义。 [Plan](../plan/README.md)

- 2026-12-03 新增内部 Goal 请求、快照与领域事件，Agent Job 的可选绝对期限随原请求持久化。 [Goal](../goal/README.md)

- 2026-12-03 同步 PR-12 的 Job、Workflow 与领域事件契约，统一有符号零的持久 JSON 表示。Agent Job 和直接提交的 Agent Workflow 在静态、Cordis 两种真实 SQLite 装配中通过同请求重试验证。 [Jobs 联调](../storage/tests/integration/jobs-sqlite.test.ts) · [Workflow 联调](../storage/tests/integration/workflow-sqlite.test.ts)

- 2026-11-25 `app/schema.ts` 显式检查动态方法索引。线程及执行级事件通过严格对象拒绝各自不允许的关联字段，供 App Server 在产品 Host 的 TypeScript 配置下直接消费。协议版本和 JSON 格式保持一致。 [事件 Schema](src/events/lifecycle.ts) · [App Server](../app-server/README.md)

| 日期 | 修改或新增内容 | 协议兼容性影响 | 验证 |
| --- | --- | --- | --- |
| 2026-11-01 | 初始化 README：记录模块定位、源码参考、GensideAI 协议选择、首轮范围、完成标准及每次变更同步维护 README 的约定 | 仅新增文档，尚未发布协议 | 核对本地源码参考；检查文档内容、相对链接和差异格式；未运行代码测试 |
| 2026-11-01 | 为 `types.ts` 的四个基础类型添加简短中文注释；补充已有类型、源码参考及当前状态，并规定后续新增或修改代码时同步维护中文注释 | 仅补充注释与文档，保留现有类型声明 | 检查中文注释、README 相对链接和差异格式；未运行代码测试 |
| 2026-11-01 | 完成 `version.ts`：新增 JSON-RPC `"2.0"`、Harness 协议首版 `1` 及对应字面量类型，附中文注释；更新当前状态、版本说明和源码参考 | 首次定义版本导出；Harness 首期仅支持版本 `1`，无已发布协议迁移 | `version.ts` 文件级 TypeScript 和 Biome 检查通过；15 个 README 相对链接及文件空白格式检查通过 |
| 2026-11-01 | 完成 `errors.ts`：新增五个标准错误码、通用错误载荷、业务错误数字码和九类业务标识；游标过期详情要求快照游标；附中文注释并同步文档 | 首次定义错误导出，尚无已发布协议迁移；Schema 与 fixtures 后续补齐 | `errors.ts` 文件级 TypeScript（含 exactOptionalPropertyTypes）和 Biome 检查通过；17 个 README 本地链接及文件空白格式检查通过 |
| 2026-11-01 | 完成 `messages.ts`：定义请求、通知、成功/错误响应和消息联合，复用版本、JSON 值、请求 ID 与错误类型；约束通知无 id、响应结果互斥和错误响应 null ID；附中文注释并同步文档 | 首次定义消息类型，尚无已发布协议迁移；运行时 Schema 后续实现 | 文件级 TypeScript 与 Biome 检查通过；临时消费者验证 7 个有效样例和 11 个无效组合；17 个 README 本地链接及文件空白格式检查通过 |
| 2026-11-01 | 完成 `schema.ts` 和解析入口，新增运行时测试及 JSON fixtures；配置 Zod、本包 scripts/exports/TypeScript、根 workspace 和依赖锁；按仓库格式整理 `types.ts` 分号，补充中文注释及文档 | 首次提供运行时校验；明确安全整数、严格字段和业务错误约束；尚无已发布协议迁移 | 82 项测试、155 次断言通过；包级 TypeScript、模块 Biome、包名子入口、离线 frozen lockfile、21 个 README 本地链接及空白格式检查通过 |
| 2026-11-01 | 补全 README 中 `messages.ts` 的字段、依赖、泛型和四类消息示例，以及 `schema.ts` 的逐项导出、内部辅助函数、校验/解析流程和公开入口使用示例 | 仅更新文档，协议定义与运行时行为保持现状 | 核对两节覆盖全部 21 个公共导出；两个使用示例经 TypeScript 编译及 Bun 执行通过；23 个本地链接与文档空白格式检查通过 |
| 2026-11-01 | 完成 `app/initialize.ts` 的握手 DTO/Schema；补齐 capabilities.ts 中初始化复用的驱动、传输和客户端能力描述；新增测试、fixtures、两个包子入口、中文注释和完整 README 说明 | 新增初始化协议；请求不能指定宿主身份；Host 认证和连接状态机后续实现，未改依赖 | 131 项测试、212 次断言、包级 TypeScript、全模块 Biome 和新增包名子入口冒烟通过；README 示例编译运行通过，30 个 app 导出、27 个本地链接及空白格式检查通过 |
| 2026-11-01 | 复核 capabilities.ts 与初始化衔接，补齐缺失的 capabilities/read 方法名、请求/结果/成功响应及 Schema；新增查询 fixtures、24 项测试、中文注释和完整用法说明 | 新增查询消息封装，复用已有能力快照；Host 查询处理后续实现，未改依赖 | 155 项测试、239 次断言及包级 TypeScript、全模块 Biome 通过；查询示例和公开子入口编译运行通过，37 个 app 导出、29 个本地链接及空白格式检查通过 |
| 2026-11-01 | 完成 health.ts 的 health/ping 方法名、请求/结果/成功响应和 Schema；新增包子入口、28 项测试、消息 fixtures、中文注释和用法说明 | 新增活性探测协议，结果含 status=ok 与 hostEpoch；Host 处理后续实现，未改依赖 | 183 项测试、270 次断言、包级 TypeScript、全模块 Biome 和 health 包入口冒烟通过；文档示例编译运行通过，44 个 app 导出、32 个本地链接与空白格式检查通过 |
| 2026-11-01 | 明确 HealthPingResult 从 Schema 单向推导，补充中文注释和循环 satisfies 错误的说明；核对磁盘源码已无该自引用 | 仅更新注释与文档，类型定义和 wire 格式保持现状 | 包级 TypeScript 与 health.ts 的 Biome 检查通过；未新增或重复运行行为测试 |
| 2026-11-01 | 完成 common.ts 的分页游标、页大小、参数、泛型结果和项目 Schema 工厂；新增包子入口、41 项测试、分页 fixtures、中文注释和完整用法说明 | 首次定义分页约定：请求字段可省略，结果 nextCursor 必填且末页为 null；页大小策略与游标真实性由服务端执行 | 224 项测试、319 次断言、包级 TypeScript、全模块 Biome 与 common 包入口冒烟通过；文档示例编译运行通过，52 个 app 导出、35 个本地链接与空白格式检查通过 |
| 2026-11-01 | 完成 thread.ts：线程来源/元数据/快照、四种方法及完整 RPC 类型和 Schema；新增公开子入口、190 项测试、四组消息 fixtures、中文注释及完整字段/用法/源码参考说明 | 首次定义线程协议，未改既有格式；时间为 Unix 毫秒，快照含 activeTurnId/throughSeq，列表复用分页且声明默认隐藏内部线程，resume 不自动重做旧 Turn；真实服务后续实现 | 414 项测试、570 次断言、包级 TypeScript、全模块 Biome、thread 公开入口冒烟通过；文档示例编译运行和消费者负向类型检查通过，94 个 app 导出、41 处本地链接及空白格式检查通过 |
| 2026-11-01 | 完成 turn.ts：九种状态/终态辅助、文本输入、八类预算限制、执行错误/数据/快照、启动/查询/中断协议；新增公开子入口、188 项测试、消息 fixtures、中文注释及完整 README 说明 | 首次定义执行协议，未改既有格式；启动返回持久接纳凭据，中断确认可为 cancelling；预算只收紧且等待计入墙钟时间，实际去重/互斥/取消由服务端后续实现 | 602 项测试、873 次断言、包级 TypeScript、全模块 Biome 与 turn 公开入口冒烟通过；文档示例编译运行及消费者负向类型检查通过，138 个 app 导出、47 处本地链接及空白格式检查通过 |
| 2026-11-01 | 完成 approval.ts：一次性决定、待决审批 DTO、approval/respond 参数/提交凭据与完整 RPC 校验；新增公开子入口、105 项测试、审批 fixtures、中文注释、源码参考和完整 README 说明 | 首次定义审批协议，未改既有格式；approve_once/reject 仅针对绑定调用，recorded 只确认决定提交，真实去重/有效性/一次性消费由服务端后续实现 | 707 项测试、1028 次断言、包级 TypeScript、全模块 Biome 与 approval 公开入口冒烟通过；文档示例编译运行及消费者负向类型检查通过，151 个 app 导出、53 处本地链接及空白格式检查通过 |
| 2026-11-01 | 新增 item.ts：七类载荷、助手/工具/审批展示状态、委派引用与 ThreadItem 投影；复用输入/审批/错误格式；新增公开入口、131 项测试、组合 fixtures、中文注释及完整 README | 首次定义展示 Item，未改既有协议；明确独立序号/时间、可空历史消息 Turn、工具未知结果、审批绑定与压缩区间；专家/artifact 为受控引用，事件和历史服务后续实现 | 838 项测试、1240 次断言、包级 TypeScript、全模块 Biome、item 公开入口及分页组合冒烟通过；文档示例编译运行与消费者负向类型检查通过，179 个 app 导出、57 处本地链接及空白格式检查通过 |
| 2026-11-01 | 完成 events/envelope.ts：事件版本、序号/读取边界、UTC 时间、公共元数据字段/Schema、独立泛型及具名事件工厂；新增公开入口、88 项测试、事件 fixtures、中文注释及完整 README | 首次定义 Thread 事件格式，版本固定 1、事实序号正整数而读取边界可为 0、时间为 UTC 三位毫秒文本；基础格式不代表已知具体事件，生命周期/存储/订阅后续实现 | 926 项测试、1382 次断言、包级 TypeScript、全模块 Biome 与公开入口冒烟通过；文档示例编译运行及消费者负向类型检查通过，193 个 app/events 导出、60 处本地链接及空白格式检查通过 |
| 2026-11-01 | 完成 events/lifecycle.ts：15 类 Thread/Turn/Item/审批/委派事实、强关联及状态/序号检查、UTF-16 文本增量与封闭事件联合；新增公开入口、198 项测试、事实 fixtures、中文注释及完整 README | 首次定义核心事件集合，未改既有格式；turn/settled 涵盖四种终态，工具未知结果保留，审批决定引用原序号，父子游标独立；真实历史状态机与事务后续实现 | 1124 项测试、1822 次断言、包级 TypeScript、全模块 Biome、公开入口及 15 类事件样例冒烟通过；文档示例编译运行及消费者负向类型检查通过，228 个 app/events 导出、63 处本地链接与空白格式检查通过 |
| 2026-11-02 | 完成 app/event-stream.ts：固定窗口 events/read、当前连接 subscribe/unsubscribe、thread/event 通知及 32 个导出；新增公开入口、143 项测试、事件页/消息 fixtures、中文注释、源码参考和完整 README | 首次定义事件流协议，未改既有格式；数字边界与列表 cursor 分离，每次成功订阅替换为新身份，取消精确绑定，通知携带上一投递边界；订阅确认水位不等于已应用游标，实际存储/交接/授权/队列后续实现 | 1267 项测试、2018 次断言、包级 TypeScript、全模块 Biome、公开入口及事件页/通知冒烟通过；文档示例编译运行及消费者负向类型检查通过，260 个 app/events 导出、68 处本地链接与空白格式检查通过 |
| 2026-11-02 | 完成 app/history.ts：history/read 参数、固定边界 Item 历史页、完整 RPC 类型与 Schema；新增公开入口、98 项测试、分页/新旧边界/文本接续 fixtures、中文注释、源码参考和完整 README；修正 event-stream.ts 首行多余缩进 | 首次定义历史协议，未改既有格式；cursor 绑定固定 throughSeq，按 createdSeq 升序，历史 Item 不得越过边界，完整应用后再订阅；真实查询/授权/游标签发/投影重建后续实现 | 1365 项测试、2151 次断言、包级 TypeScript、全模块 Biome、公开入口及历史页/通知冒烟通过；文档示例编译运行及消费者负向类型检查通过，269 个 app/events 导出、73 处本地链接与空白格式检查通过 |
| 2026-11-02 | 完成 app/methods.ts：15 个请求与 2 个通知的封闭类型映射、参数/结果索引、完整请求/响应/通知联合及方向类型，共 17 个类型导出；新增公开入口、23 项组合测试与 19 个编译期负向样例，复用已有 fixtures；附中文注释及完整 README | 新增纯类型 API，不新增或修改 wire 格式与运行时依赖；无参消息省略 params，联合保留方法/参数对应关系；运行时汇总、分发和请求等待表后续实现 | 1388 项测试、2225 次断言、包级 TypeScript、全模块 Biome 和公开类型入口验证通过；README 示例编译运行及消费者类型检查通过，286 个 app/events 导出、75 处本地链接与空白格式检查通过 |
| 2026-11-02 | 完成 app/schema.ts：15 个请求/成功响应的只读校验表、两个通知方向入口、方法名校验、泛型响应工厂及请求文本解析，共 14 个导出；新增公开入口、125 项测试、20 类文本错误 fixtures 与 5 个编译期负向样例；附中文注释、源码参考及完整 README | 新增统一校验 API，复用既有 DTO/Schema，不改 wire 或依赖；按自身键选择方法，响应依原请求选择，文本解析区分语法/外层/未知方法/参数错误；实际分发、鉴权和等待表后续实现 | 1513 项测试、2586 次断言、包级 TypeScript、全模块 Biome、公开入口及消息组合冒烟通过；README 示例编译运行及消费者检查通过，300 个 app/events 导出、78 处本地链接与空白格式检查通过 |
| 2026-11-02 | 完整复核 app 的 12 个文件，修复 Thread 零事件活跃引用、Turn 状态与快照进度、公共创建错误来源、列表重复 ID/混合 Profile、审批决定因果顺序共 6 类缺口；新增 25 项回归及审计 fixtures，补充中文注释、逐文件结论和运行时待办 | 收紧异常记录校验；字段、方法、导出与依赖保持现状；真实授权、资源限制、状态事务/幂等和订阅交接仍由后续服务实现 | 1538 项测试、2632 次断言、包级 TypeScript、全模块 Biome、公开入口/组合回归通过；12 个 app README 示例编译运行通过，300 个 app/events 导出、80 处本地链接与空白格式检查通过 |
| 2026-11-03 | 复核 events 与 app DTO、关联、序号及版本；修复 Thread 创建序号被其他事实/引用占用、子结算边界不足和 UTF-16 文本结束位置溢出，新增 67 项跨入口审计回归、fixtures 与中文注释，同步正文及目录 | 收紧异常事件校验；未新增 wire 字段、方法、依赖、公共导出或版本；父子事件流仍独立，真实状态机、事务与重放去重后续验证 | 1605 项测试、2918 次断言、包级 TypeScript、全模块 Biome、公开入口/组合回归通过；14 个 app/events README 示例编译运行通过，300 个公共导出、82 处本地链接与空白格式检查通过 |

- 2026-11-30 在协议版本 1 中新增 `model/list` 及 `./app/model` 子入口。正式 Client 使用泛型 `request('model/list', {})` 查询，既有 `turn/start` 沿用原参数。新增严格请求/响应、容量及双装配真实传输回归。 [目录协议测试](tests/app/model.test.ts)

- 2026-11-25 增加下行 WebSocket 消息分片和有界重组，保留完整事件身份、RPC 内容和持久游标。真实传输测试覆盖超限完成事件中途断线后的重放。

- 2026-12-01 在协议版本 1 中新增 `plugins/snapshot` 及 `./app/plugins`。请求传 `{}`。插件 API 版本为 1。返回按当前权限过滤的插件元数据与工具引用，`catalogRevision` 为 Host 内该 Profile 的发布版本，0 表示尚未发布。版本相同的读取仍根据当次授权过滤。重连重新查询完整快照。 [协议回归](tests/app/plugins.test.ts) · [公开样例](tests/app/fixtures/plugins.json)

- 2026-12-02 在协议版本 1 中新增 `diagnostics/read` 及 `./app/diagnostics`。完成握手后请求传 `{ threadId, limit? }`，默认 32 条、最多 64 条。Profile 和主体取自认证连接。成功结果包含 `threadId`、`coverage: 'retained-window'`、`omittedInWindow` 和按接纳时间从新到旧排列的 `entries`。省略数仅统计该主体当前窗口中超出本次条数限制的记录。条目使用固定字段和封闭状态值，按观察类型携带 Turn、事件位置、模型 attempt 或工具调用关联。Host 未启用本地窗口时返回 `CAPABILITY_UNSUPPORTED`。 [Schema](src/app/diagnostics.ts) · [协议测试](tests/app/diagnostics.test.ts) · [公开样例](tests/app/fixtures/diagnostics.json)

- 2026-12-02 新增 `diagnostics/export({ threadId, limit? })` 和 `./artifacts/reference`，沿用协议版本 1。结果的 `artifact` 只含不透明 UUID、`kind: 'thread-diagnostics'`、媒体类型、实际 UTF-8 字节数和到期时间。认证后向同一 Host 发起 `GET /harness/artifacts/:artifactId` 下载 JSON。正文由独立版本的 `manifest` 和原 `diagnostics/read` 投影组成，保留 `coverage` 与 `omittedInWindow`。Host 未启用导出时返回 `CAPABILITY_UNSUPPORTED`。授权拒绝使用 `PERMISSION_DENIED`，容量不足使用 `RESOURCE_EXHAUSTED`，仅暂时占满的容量可重试。 [导出 Schema](src/app/diagnostics.ts) · [ArtifactRef](src/artifacts/reference.ts) · [协议测试](tests/app/diagnostics-export.test.ts)

- 2026-12-02 新增 `rollout/export({ threadId, throughSeq? })` 与 `./app/rollout`。省略上界时使用同一 SQLite 读取事务内的当前 Thread 水位。成功返回固定 `throughSeq` 和 `kind: 'thread-rollout'` 的 ArtifactRef。JSONL 首行是版本 1 的 manifest，其后逐行写公共生命周期事件。配置版本只含 Turn ID、接纳序号、配置及 Agent revision。附件字段 `references-only` 表示只导出事件已公开的附件引用，可用性未经核验。下载复用现有 HTTP 路由，重新认证并核对当前导出授权。协议版本保持 1。 [RPC 和 manifest](src/app/rollout.ts) · [公开样例](tests/app/fixtures/rollout.json)

- 2026-12-05 增加 `workspace/read/thread/create`、`workspace/read/start` 和 `./app/workspace-read`。复用原 Thread 和 Turn 成功响应。测试覆盖严格字段校验、完整 envelope 和原结果类型，协议版本保持 1。 [方法验证](tests/app/methods.test.ts) · [Schema 验证](tests/app/schema.test.ts)
