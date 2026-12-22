# Harness A2A 专家只读目录

可信 Host 创建 `createExpertCatalog()`，分别提供目录发布、Card 发现和专家读取的当前授权。按 Profile 显式刷新整批配置，配置版本固定专家身份、Card 地址、服务端点和认证方式。每次刷新最多 16 名专家、每个 Card 256 KiB，整批共用 12 秒发现期限。单 Profile 只允许一个在途批次，在途刷新计入 Host 容量。失败、过时的授权或取消保留仍有效的上一版。撤下专家会中止该 Profile 的原候选，重新发布产生新专家版本。 [目录](src/registry/catalog.ts)

## 侧栏的只读摘要

正式 Windows 产品可[按启动主体启用](../../../apps/server/README.md#native-product-experts)。[装配器](../../../apps/server/src/harness/native-product-experts.ts)仅在私有握手回执写完并已协商签名连接后，按原 Host 代次自动启动首批发现。配置、网络策略、凭据引用和当前 Profile 由受信启动方确定。未启用、主体不符或仅健康握手时不触发发现。侧栏可在发现期间读取内置入口，发布后自动核对原批次。

发布范围为 `native-expert-discovery`，签名 `agent/list` 的读取范围为 `native-expert-directory`。[显式重新发现](../../../apps/server/src/harness/native-expert-refresh.ts)还要求 `native-expert-refresh`。三者分别核对原 Profile、主体和策略版本。网页摘要根任务、Browser 子任务与工作区仍使用各自原有授权，不能据此捕获专家资源。下文的固定工具和远端任务适用于另行授权的装配。

每次重试只使用本代启动时捕获的配置。Host 先按前驱合并并发请求，再调用现有 [ExpertCatalog.refresh](src/registry/catalog.ts)。每批重新核准网络目标与发现凭据，完成或失败后撤销临时授权。整批成功且内容变化才推进 `catalogRevision`，只为变化的条目生成新 `expertRevision`。任一候选失败，仍按当前权限读取上一版。批次 ID 仅标识发现尝试，不能替代原 Turn 固定的专家引用。

[运行时注册](../../../apps/server/src/harness/native-product-expert-registration.ts)只将用户确认的一个候选与已启用的原专家一起送入 `refresh`。其他未注册候选不会取得发现凭据或发起网络访问。全部 Card 通过后才进入可选的 `beforePublish` 回调。Host 在写入及提交前调用回调提供的资格检查，目录在交接结束后复核发布许可、原快照、每项发现资格与截止时间，再一次替换快照。校验失败不会进入写入。已提交的注册由 Host 按原键恢复，可用性仍取决于当前版本是否已发布。目录读取、模型工具与既有任务绑定不变。

[移除注册](../../../apps/server/src/harness/native-product-expert-unregistration.ts)按原注册和配置版本提交后复用 [ExpertCatalog.withdraw](src/registry/catalog.ts)，中止在途发现并撤下对应条目，保留其他可见版本。已禁用的条目可以只推进发现批次。迟到的 Card 不能重新发布原注册。重新注册仍经完整授权和 Card 校验，建立新的专家版本。旧 Turn 持有的引用、审批和终态归原执行方。

[可信换版](../../../apps/server/src/harness/native-product-expert-config-change.ts)沿用 [ExpertCatalog.refresh](src/registry/catalog.ts)。Host 仅在完整启用集合中替换原注册的配置，按既有网络策略、用途受限的发现凭据和 Agent Card 接口白名单逐项验证。`beforePublish` 先持久化原请求证明，随后再次核验发布资格。指纹包括配置版本，即使专家同名也会得到新的 `expertRevision`。旧引用不能解析到新端点，未变化项保持原引用。已有任务的授权、审批和终态不随换版迁移。

[运行时启停](../../../apps/server/src/harness/native-product-expert-settings.ts)仅作用于当前可信配置。禁用持久化后，Host 调用 [withdraw](src/registry/catalog.ts) 撤下条目并中止在途候选，其他已校验版本仍可读取。首次发布前全部禁用可用 `refresh([])` 发布空目录。重新启用时只发现仍启用的配置，等待原候选实际退出后再校验。重新发布的同一 Card 也使用新专家引用，原 Turn 不能借此引用新版本。

[readDirectory](src/registry/catalog.ts) 对当前 Profile 的已发布条目逐项检查主体和授权。只投影[协议](../protocol/src/app/agent.ts)允许的引用、说明、技能名、协议与流式标志。访问不触发 Card 发现、凭据解析或远端任务。未发布时目录版本为 0，撤空后保留已发布版本。每次读取都按现有权限过滤，不能仅凭目录版本缓存可见性。

[Boot 的技能读取](../boot/src/factories/expert-catalog.ts) 复用 `readDirectory`、`describe` 和 `canRead`，从[已校验的 Agent Card](src/a2a-client/agent-card.ts)中按原版本取出公开技能。名称、说明和标签保留原有顺序及截断结果。签名读取不再次请求专家，不交出技能 ID、Card 扩展字段或执行端点。

发送首帧前通过 `canDeliver` 再检查原快照对象、原条目的读取许可和目录生命周期。若已换版、撤权、撤回或关闭，旧响应无法发出。客户端再次显式读取时获得新投影。

[ExpertCatalog.watchPublication](src/registry/catalog.ts) 在指定 Profile 发布后唤醒本地核权。回调只发出变更信号，不携带端点或卡片，不发起远端读取。取消监听或关闭目录均释放回调。原版本失效后，已打开的历史视图清除旧结果。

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

- 2026-12-21 PR-16 第四十一片 按原接纳定位历史专家任务，分别核验首次回执、最近的有效查询和取消结算，复用受信任的本地结果视图。验证静态与 Cordis、签名双面板、两个 Renderer、撤权与断线重挂。历史操作没有新增外发。
- 2026-12-20 PR-16 第二十八片复用原路由、用途隔离和 CancelTask 校验。[双装配原请求与撤权验证](../storage/tests/integration/native-expert-cancel-sqlite.test.ts)
- 2026-12-20 PR-16 第二十七片复用受控 GetTask 路径，覆盖[签名双装配与真实 HTTPS](../storage/tests/integration/native-expert-task-sqlite.test.ts)。
- 2026-12-20 PR-16 第二十五片复用已发布的技能摘要。[静态与 Cordis 双签名连接测试](../storage/tests/integration/native-expert-skills-sqlite.test.ts)核对换版、禁用、迟到交付和零任务派发。

- 2026-12-20 PR-16 第二十四片验证完整候选的原子换版。通过[双装配 HTTPS 与版本绑定](../storage/tests/integration/native-expert-config-change-sqlite.test.ts)和[提交不明隔离](../storage/tests/integration/expert-config-change-commit-sqlite.test.ts)。

- 2026-12-19 PR-16 第二十三片验证 `withdraw` 在启用、禁用和发现途中撤下原注册。[双装配联调](../storage/tests/integration/native-expert-unregistration-sqlite.test.ts)核对同名重注册、原版本失效及历史回执。

- 2026-12-19 PR-16 第二十二片增加整批校验和目录发布之间的可选提交步骤。通过[提交前后撤权、旧批中断和并发防重测试](tests/expert-catalog.test.ts)以及[签名注册与原目录验证](../storage/tests/integration/native-expert-registration-sqlite.test.ts)。

- 2026-12-19 PR-16 第二十一片沿用原目录撤下与整批发布。已验证[重新启用、旧版本隔离及其他条目保留](../storage/tests/integration/native-product-experts-sqlite.test.ts)。

- 2026-12-19 PR-16 第二十片复用原目录的校验、发布和版本规则。通过[双专家末项失败、同版与单项换版](../../../apps/server/tests/harness/native-product-experts.test.ts)和[真实 HTTPS 并发重试](../storage/tests/integration/native-product-experts-sqlite.test.ts)。

- 2026-12-19 PR-16 第十八片复用整批发布、逐项读取和停止屏障。通过[正式产品 HTTPS 发现](../storage/tests/integration/native-product-experts-sqlite.test.ts)、[工作区与网页摘要权限分离](../storage/tests/integration/native-workspace-browser-coexistence-sqlite.test.ts)及[签名侧栏验收](../storage/README.md#native-product-experts)。

- 2026-12-19 PR-16 第十七片增加 `agent/list` 的只读投影，不改变原 Turn 绑定和四个专家工具。通过[满目录单项撤权与换版测试](tests/expert-catalog.test.ts)、[真实 HTTPS、SQLite 双装配验收](../storage/tests/integration/native-control-plane-sqlite.test.ts)。
- 2026-11-30 接入 Profile 专家目录、Card 发现、Turn 固定版本和只读列表。源码双装配以真实经过认证的 HTTPS 对端和独立 SQLite 连接核对原接纳、政策及公开结果。独立静态和 Cordis exe 在同一 Turn 保留原审批和 MCP 回归，并完成专家目录读取。 [目录单测](tests/expert-catalog.test.ts) · [Card 单测](tests/agent-card.test.ts) · [双装配](../storage/tests/integration/expert-catalog-sqlite.test.ts) · [独立 Host](../storage/tests/acceptance/verify-host.ts)

## A2A 远端任务

Native Loop 的固定工具通过受信 Host 启用。 `call_expert_agent` 仅接收专家 ID 和最多 4 KiB 的首次消息正文，使用原 Turn 的专家版本及获准的 A2A 1.0 JSON-RPC 接口。`get_expert_task` 与 `cancel_expert_task` 接收已发布的本地任务句柄，沿用原专家版本、端点和租户。旧版本由 Host 当次策略决定能否继续访问。首次提交与显式取消使用 `external` 效果，查询使用 `read`。审批与派发共用 Core 的 Policy 和 ToolExecutor。 [固定工具](src/tools/expert-tasks.ts) · [装配](../boot/src/factories/expert-tasks.ts)

第一次发送前，SQLite 12 提交本地任务 ID、源 Tool 调用占用版本、Profile、主体、Thread、Agent 定义及绑定的远端路由。已知的远端 Task ID、Context ID 和状态在发回本地句柄前提交。即时 Message 记录私有回执并只提供限长文本。结果只投影状态、可用的本地句柄、有界外部文本和来源标签。端点、租户、凭据、远端标识和原始协议响应保留在私有边界。 [持久化](../storage/src/sqlite/repositories/expert-task-repository.ts) · [HTTPS 适配](src/a2a-client/task.ts)

透传 DNS 固定、TLS 主机校验与拒绝重定向。每次实际派发前核对原 owner、Policy、路由许可及按操作授权的凭据。远端结果的 ID 和 Context 必须匹配原绑定。提交确认丢失时只读核对同一记录和版本。HTTP 401、连接中断或无法确认结果时保留已有事实，单次调用最多派发一笔。Turn 中断或关闭取消本地等候和读取。远端取消由显式工具发起。 [正式 Client 联调](../storage/tests/integration/expert-task-sqlite.test.ts)

本切片支持单次 `SendMessage`、`GetTask` 和 `CancelTask`。后续工作包括继续输入、SSE、轮询和附件。专家目录仍可展示获准的只读 HTTP+JSON 接口。

[签名取消](../../../apps/server/README.md#native-expert-task-cancel)须有独立 `taskCancelGrants`，仅向 Host 固定管理执行提供 `cancel_expert_task`。风险确认后由 ToolExecutor 对原调用审批，凭据只按 `a2a-task-cancel` 解析。沿用专家原版本和已核准网络策略，发包使用私有绑定中的 Task 和租户，回包核对原 Task 与 Context。已发出但回包失联或身份不符时保留未确认状态。远端可能仍在处理或已完成，有查询权时可显式核实。

正式 Native Host 的[签名任务查询](../boot/src/factories/expert-task-control.ts)复用同一 `exchangeExpertTask`。查询另需 `taskReadGrants`，只认原专家版本和首次 Task 的远端标识、Context 与租户，按 `a2a-task-read` 取凭据。模型工具集仍只有发送工具。签名侧栏只能由用户显式刷新触发 GetTask，断线、展开或重挂只读 Host 快照。执行权限与[启动配置](../../../apps/server/README.md#native-expert-task-read)对应。

### 任务源码来源

直接复用仓库内 `@a2a-js/sdk` 1.3.0 的 v1 ProtoJSON 编解码文件和生成的协议类型。两个文件按原字节移到共享包，原 Server 入口重导出，供应脚本同时维护共享源和来源哈希。请求复用三个操作的编码器，Task 状态复用 SDK 枚举。新增 Harness 适配负责原占用、单次 HTTPS 请求、严格回执核对、有界文本与主体隔离。 [共享包](../../a2a-wire/package.json) · [原始文件哈希](../../../apps/server/src/a2a/sdk/UPSTREAM.json) · [供应脚本](../../../scripts/a2a/vendor-sdk.ts)

DeepSeek Harness `47f943859b` 的 `runTurn()` 固定单个文本 Turn 及原 Thread/Turn 引用，`interrupt()` 单独调用远端取消。`run-settlement.ts` 将本地中断映射为其子 Agent 的 `killed`。这些行为用于划分本地中断与 A2A 远端结果。Codex `67f0994b53` 分开处理 Cloud Task 创建与查询，其落盘测试区分提交前取消与提交后确认丢失。本地沿用现有 TS ToolExecutor 与 SQLite 仓库契约实现两条回归。 [DeepSeek HTTP 以外的子 Agent 协议](../../../../../../deepseek-harness/packages/subagent/subagent-codex/src/wire.ts#L172) · [DeepSeek 结算](../../../../../../deepseek-harness/packages/subagent/subagent/src/run-settlement.ts#L26) · [Codex Task 客户端](../../../../../../codex/codex-rs/backend-client/src/client.rs#L511) · [Codex 提交故障测试](../../../../../../codex/codex-rs/core/src/agent/control/spawn_publication_tests.rs#L195)
