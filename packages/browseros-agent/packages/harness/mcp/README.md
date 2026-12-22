# Harness 出站 MCP

Host 通过 `createOutboundMcpTools()` 配置 Streamable HTTP 连接。每个登记绑定 Profile、主体、授权范围、策略版本、Server 配置版本和原始工具名白名单。连接只使用固定的宿主批准端点。Host 的出站 `fetch` 负责实际目的地址的许可和连接策略，适配器禁止重定向。HTTPS 用于非回环地址，数字回环 HTTP 由测试 Host 显式开启。同一受众的已登记配置版本保留原地址与白名单。每个 Host 最多登记 32 个 Server，最多同时持有 64 个连接代次，关闭中的代次继续计入容量。 [Boot 装配](../boot/README.md#出站-mcp-工具与接纳)

## 发现、接纳与派发

宿主显式调用 `refresh(signal)`。初始化和分页共用一次期限。上限是 16 页、256 个远端工具、1 KiB 游标、每次 HTTP 响应 1 MiB，以及每个 Turn 32 个可用工具。只发布宿主批准的只读工具，按 Core 支持的 JSON Schema 子集验证参数。远端工具的名称提示、只读注解和任务声明不授予权限。发现期间将候选注册到独立作用域，完整通过后切换，仍有效的旧版本在候选失败时保留。收到 `notifications/tools/list_changed`、已开通知流断开或远端会话失效时，同步撤下原代次。 [连接](src/clients/connection.ts) · [目录](src/tool-adapter/catalog.ts)

Turn 接纳在 SQLite JSON 中保存 Server/连接/目录版本和注册引用。Native Loop 只公布精确匹配且当前可用的引用。已公布的原注册若失效，后续请求明确失败。ToolExecutor 捕获参数和目标资源，按现有权威策略及账本占用流程执行。SDK 发包前解析原 MCP 授予的凭据，复核原调用当前策略，再同步核对活跃作用域、代次与凭据。只有 HTTP 调用进入传输后才报告派发进展。 [启动与注册](../boot/src/factories/mcp-tools.ts) · [派发证明](../core/src/tools/tool-dispatch.ts)

输出只保留工具结果的有界文本，不传递远端错误正文或附带资源。协议明确返回 `isError` 时记录失败。已发包后本地无法确认结果时记录未知，调用不会自动重发。断开、取消、刷新和 Host 停止会关闭本地 HTTP 并排空原读取器。仍获授权且存在会话时向原地址发送一次会话终止。远端取消、远端结果及本地 I/O 退出分别处理。 [协议适配](src/tool-adapter/execute.ts) · [HTTP 所有权](src/clients/streamable-http.ts)

首批启用有界文本输出、显式刷新和只读白名单。自动重连、stdio、OAuth、resources/prompts、配置界面和通用出站网络策略属于另外的装配或切片。

## 上游源码

- DeepSeek Harness `47f943859bef60e4160492346772ded9b24f765a`。保留 `publicToolName()` 的实现、`StreamableHTTPClientTransport` 构造和以原始工具名提交无缓存请求的形状。候选目录借鉴 `syncTools()` 的先收集阶段，替换其中先撤旧注册再发布的步骤。连接代次与失效通知参考 `connection.ts`，由本仓库的注册表、派发证明、凭据及 I/O owner 承担执行和收尾。文件哈希及用例映射登记在上游清单，保留 MIT 许可证。 [上游清单](../../../vendor/deepseek-harness/UPSTREAM.json) · [许可证](LICENSE.deepseek)
- Codex `67f0994b532b8740f14b5b738af7b7b2a915b1d6`。按 `pagination.rs` 的页数、条目数、游标和总时限边界约束分页。参考 `tool_list_changes.rs` 的同步失效与 `tool_catalog.rs` 的调用前过滤。其调用准备可从当前目录重取 Schema，本模块只使用已接纳的原引用。Rust/Tokio 仅作行为参考。 [分页](../../../../../../codex/codex-rs/codex-mcp/src/pagination.rs#L27) · [变更通知](../../../../../../codex/codex-rs/rmcp-client/src/tool_list_changes.rs#L57) · [调用准备](../../../../../../codex/codex-rs/codex-mcp/src/connection_manager/tool_catalog.rs#L567)

## 出站 MCP 目录和显式发现

原生设置目录只读 Boot 出站 owner 的公开投影。发现按原服务及批次显式建立候选，调用 `initialize` 和分页 `tools/list`。成功后才原子替换，失败时保留仍有效的旧注册。`notifications/tools/list_changed`、会话失效或观察流关闭会撤下相应连接代。签名目录没有 `tools/call` 入口。

## 验证与变更

- 2026-12-21 PR-16 第四十八片 新增目录消费路径和 HTTPS 失效覆盖。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-mcp-inventory)

- 2026-11-30 接入出站 Streamable HTTP、版本绑定和统一派发。测试覆盖无效分页、非法 Schema、旧连接失效、撤权及断流、请求与账本一致、真实响应读取器收尾。独立 Windows Host 在关闭时核对通知流退出、会话终止和 SQLite owner 交接。 [连接用例](tests/connector.test.ts) · [SQLite 双装配](../storage/tests/integration/mcp-client-sqlite.test.ts) · [独立 Host](../storage/tests/acceptance/verify-host.ts)
