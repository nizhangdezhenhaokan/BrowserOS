# Harness A2A 专家只读目录

可信 Host 创建 `createExpertCatalog()`，分别提供目录发布、Card 发现和专家读取的当前授权。按 Profile 显式刷新整批配置，配置版本固定专家身份、Card 地址、服务端点和认证方式。每次刷新最多 16 名专家、每个 Card 256 KiB，整批共用 12 秒发现期限。单 Profile 只允许一个候选，在途刷新计入 Host 容量。失败、过时的授权或取消保留仍有效的上一版。撤下专家会中止该 Profile 的原候选，重新发布产生新专家版本。 [目录](src/registry/catalog.ts)

## Card 发现

首片使用 A2A v1.0 的 HTTPS Card，并选择宿主批准的 JSONRPC 或 HTTP+JSON 接口。宿主私网 allowlist 与 Card 地址和服务端点分开审核。解析 DNS 时校验所有地址，实际发包固定批准的 IP，保留原 HTTP Host、TLS SNI 和证书校验，并禁止重定向。Bearer 发现使用按原主体、授权范围、专家配置版本和 `a2a-card-discovery` 用途登记的凭据。DNS 结束后才读取凭据，发包前复核当前授予。关闭屏障等待原 DNS、请求和响应体退出。 [发现](src/a2a-client/discovery.ts) · [网络策略](src/a2a-client/network-policy.ts)

## Turn 与固定工具

`bindExpertCatalog()` 将非秘密的目录版本及专家 ID 和版本写入原 Turn 接纳。Native Loop 通过同一个注册引用向模型公布 `list_expert_agents`。工具参数是空对象，实际读取走原 Policy、SQLite 派发占用和 `ToolExecutor`，再次检查原接纳引用和当前专家读取许可。旧 Turn 忽略已换版或已撤下的条目。剩余条目返回有界 `agents` 及 `source: 'external-agent-data'`。结果只提供名称、简介、技能摘要和协议能力。Card URL、服务端点、凭据、安全声明和原始 Card 留在发现边界。 [Boot 接线](../boot/src/factories/expert-catalog.ts) · [固定工具](src/tools/list-expert-agents.ts)

现有 `turn/start`、协议与公共投影版本 1、SQLite 迁移 11 继续用于该切片。远端 Message/Task 生命周期、目录管理 API、旧库导入和 UI 属于后续切片。

## 源码提取与适配

本仓提取点为 `35e35638558c23ea36682b5aafb24416e3f08305`，哈希按原 Git blob 计算。

| 原文件 | SHA-256 | 提取与差异 |
| --- | --- | --- |
| `apps/server/src/a2a/network-policy.ts` | `8363ac623f419e74e4666ac43681dc31e007e46bbe762b39c5628b3b2d470ee8` | 共享原 URL、CIDR、全地址校验和固定 IP 发包。Harness 等待原 DNS，并在 DNS 和物理发包之间复核凭据。旧入口继续提供原错误和提前取消等待。 |
| `apps/server/src/a2a/agent-card.ts` | `899350b4a0bb381c769865ad777414837bbbf4d76636abb9de5f939b3b88ed19` | 共享 v1.0/v0.3 wire 校验和响应体限长读取，补上单次取消与读取器退出确认。旧 Server 继续用已内置的 A2A SDK 解码及显式 v0.3 兼容。 |
| `apps/server/src/a2a/experts/delegation.ts` | `f6b5077aa45247a9da2754cdcfa8fecf585098ee6735197ddd74499b9a99538e` | 沿用 `list()` 的字段白名单，增加限额、当前 Profile 授权和原版本检查。 |

DeepSeek Harness `47f943859b` 的 `catalogDescription()` 从 Skill 移到两个实际消费者共用的 Context 数据模块，继续使用原规范化和限长逻辑。`registerConfigurableProviders()` 的候选整批通过后切换及冲突保留旧版用于回归设计。其 Cordis 目录 owner 和 ACP 子进程不接入 A2A HTTP。 [实际复用记录](../../../vendor/deepseek-harness/UPSTREAM.json) · [候选发布源码](../../../../../../deepseek-harness/packages/llm/llm/src/index.ts#L431)

Codex `67f0994b53` 提供当前策略复查和迟到刷新发布资格的行为参考。其 Rust/Tokio MCP 目录及 Cloud Tasks 客户端的传输、存储和身份契约独立。 [当前策略](../../../../../../codex/codex-rs/app-server/src/model_catalog.rs#L119) · [刷新发布](../../../../../../codex/codex-rs/codex-mcp/src/connection_manager/tool_catalog.rs#L728)

## 验证与变更

- 2026-11-30 接入 Profile 专家目录、Card 发现、Turn 固定版本和只读列表。源码双装配以真实经过认证的 HTTPS 对端和独立 SQLite 连接核对原接纳、政策及公开结果。独立静态和 Cordis exe 在同一 Turn 保留原审批和 MCP 回归，并完成专家目录读取。 [目录单测](tests/expert-catalog.test.ts) · [Card 单测](tests/agent-card.test.ts) · [双装配](../storage/tests/integration/expert-catalog-sqlite.test.ts) · [独立 Host](../storage/tests/acceptance/verify-host.ts)

## A2A 远端任务

Native Loop 的固定工具通过受信 Host 启用。 `call_expert_agent` 仅接收专家 ID 和最多 4 KiB 的首次消息正文，使用原 Turn 的专家版本及获准的 A2A 1.0 JSON-RPC 接口。`get_expert_task` 与 `cancel_expert_task` 接收已发布的本地任务句柄，沿用原专家版本、端点和租户。旧版本由 Host 当次策略决定能否继续访问。首次提交与显式取消使用 `external` 效果，查询使用 `read`。审批与派发共用 Core 的 Policy 和 ToolExecutor。 [固定工具](src/tools/expert-tasks.ts) · [装配](../boot/src/factories/expert-tasks.ts)

第一次发送前，SQLite 12 提交本地任务 ID、源 Tool 调用占用版本、Profile、主体、Thread、Agent 定义及绑定的远端路由。已知的远端 Task ID、Context ID 和状态在发回本地句柄前提交。即时 Message 记录私有回执并只提供限长文本。结果只投影状态、可用的本地句柄、有界外部文本和来源标签。端点、租户、凭据、远端标识和原始协议响应保留在私有边界。 [持久化](../storage/src/sqlite/repositories/expert-task-repository.ts) · [HTTPS 适配](src/a2a-client/task.ts)

透传 DNS 固定、TLS 主机校验与拒绝重定向。每次实际派发前核对原 owner、Policy、路由许可及按操作授权的凭据。远端结果的 ID 和 Context 必须匹配原绑定。提交确认丢失时只读核对同一记录和版本。HTTP 401、连接中断或无法确认结果时保留已有事实，单次调用最多派发一笔。Turn 中断或关闭取消本地等候和读取。远端取消由显式工具发起。 [正式 Client 联调](../storage/tests/integration/expert-task-sqlite.test.ts)

本切片支持单次 `SendMessage`、`GetTask` 和 `CancelTask`。后续工作包括继续输入、SSE、轮询、附件和管理入口。专家目录仍可展示获准的只读 HTTP+JSON 接口。

### 任务源码来源

直接复用仓库内 `@a2a-js/sdk` 1.3.0 的 v1 ProtoJSON 编解码文件和生成的协议类型。两个文件按原字节移到共享包，原 Server 入口重导出，供应脚本同时维护共享源和来源哈希。请求复用三个操作的编码器，Task 状态复用 SDK 枚举。新增 Harness 适配负责原占用、单次 HTTPS 请求、严格回执核对、有界文本与主体隔离。 [共享包](../../a2a-wire/package.json) · [原始文件哈希](../../../apps/server/src/a2a/sdk/UPSTREAM.json) · [供应脚本](../../../scripts/a2a/vendor-sdk.ts)

DeepSeek Harness `47f943859b` 的 `runTurn()` 固定单个文本 Turn 及原 Thread/Turn 引用，`interrupt()` 单独调用远端取消。`run-settlement.ts` 将本地中断映射为其子 Agent 的 `killed`。这些行为用于划分本地中断与 A2A 远端结果。Codex `67f0994b53` 分开处理 Cloud Task 创建与查询，其落盘测试区分提交前取消与提交后确认丢失。本地沿用现有 TS ToolExecutor 与 SQLite 仓库契约实现两条回归。 [DeepSeek HTTP 以外的子 Agent 协议](../../../../../../deepseek-harness/packages/subagent/subagent-codex/src/wire.ts#L172) · [DeepSeek 结算](../../../../../../deepseek-harness/packages/subagent/subagent/src/run-settlement.ts#L26) · [Codex Task 客户端](../../../../../../codex/codex-rs/backend-client/src/client.rs#L511) · [Codex 提交故障测试](../../../../../../codex/codex-rs/core/src/agent/control/spawn_publication_tests.rs#L195)
