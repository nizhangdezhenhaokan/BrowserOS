# Harness Provider 与 MCP 凭据

Host 为明确的 Profile、主体、授权范围与策略版本、用途以及 Provider/模型版本登记一个凭据引用。`createCredentialResolver()` 在读取来源前后核对同一登记和取消信号。撤销句柄只删除原登记，同值重授会产生新版本。来源异常按不可用处理。解析结果只交付给可信适配器一次网络操作使用。[解析服务](src/service.ts)

首个实际来源是 `createLaunchEnvCredentialSource()`。宿主显式提供允许的名称和启动环境输入，来源捕获对应值，空值视为缺失。Windows 变量名大小写等价，捕获时拒绝冲突。现有 Provider 冒烟入口接入该来源，源码运行使用 `--no-env-file`，独立冒烟编译使用 `--env=disable --no-compile-autoload-dotenv`。持久系统凭据库与 OAuth 使用后续的受保护来源。[启动环境来源](src/launch-env.ts) · [冒烟入口](../storage/tests/acceptance/deepseek-provider-smoke.ts)

Boot 将 `model-request` 用途固定于模型接线，复用与 TurnController 共享的 `ScopeRegistry`。同名执行定位重登记会使旧凭据版本失效。DeepSeek 准备时解析一次，Core 保存原 attempt 后派发时再解析一次，`fetch` 前在同一同步调用段复核原授权和当前授权。已派发的流继续由 Core 的取消和排空流程持有。[Boot 接线](../boot/src/factories/resolve-model-credential.ts) · [HTTP 派发边界](../models/src/adapters/deepseek/adapter.ts)

出站 MCP 使用独立的 Server 配置版本受众与 `mcp-request` 用途。Host 能保留原授予的即时有效性检查，实际 HTTP 交换逐次解析凭据。授予或材料版本变化会使原会话失效。 [出站凭据接线](../boot/src/factories/resolve-mcp-credential.ts) · [传输复核](../mcp/src/clients/streamable-http.ts)

A2A Card 发现使用 `a2a-card-discovery` 用途和专家配置版本受众。原凭据授予可在异步 DNS 和解析后复核，实际网络凭据只在发包边界借用。 [接线](../boot/src/factories/resolve-expert-credential.ts)

[Native Host 专家配置](../../../apps/server/README.md#native-product-experts)先比对启动 Profile 与主体，再捕获本次清单引用的 `HARNESS_NATIVE_EXPERT_TOKEN_` 环境值并预检格式。发现只向原专家和配置版本授予 Card 读取权限。网络校验后按用途解析，每批完成或失败时撤销本批授予。无认证项不能指定引用。此入口不授予专家任务或模型使用权。

## 来源与适配

- DeepSeek Harness `47f943859b` 提取 `credentialRef()` 的符号校验与启动环境的 `lookupKey()`。本地使用自己的类型品牌和固定错误信息，由 Host 限定只读来源；上游 local Provider 依赖 Cordis、YAML 文件、watcher 和多层 `.env` 回退。MIT 许可保留在提取文件中。[引用校验](../../../../../../deepseek-harness/packages/credentials/credentials/src/index.ts#L23) · [环境名称](../../../../../../deepseek-harness/packages/util/launch-environment/src/index.ts#L60) · [来源记录](../../../vendor/deepseek-harness/UPSTREAM.json)
- Codex `67f0994b53` 的 `prepare_provider_request()` 区分主体变更和凭据更新。其 Rust 版本依赖 `AuthManager`，可因更新重做准备；这里保留 Core 已提交的原 attempt，派发前发现授权版本变化即结束该 attempt。系统 keyring 与加密文件的 Rust 存储实现用于后续后端对照。[请求准备](../../../../../../codex/codex-rs/model-provider/src/request_preparation.rs#L14) · [系统存储](../../../../../../codex/codex-rs/secrets/src/local.rs#L267)

## 普通原生对话的模型与预设

普通对话主路由与备用路由沿用模型用途。每条授权各自核对主体、授权范围、Provider 和模型版本，另用独立的环境凭据引用。目录不解析或返回凭据材料。

## 验证与变更记录

- 2026-12-21 PR-16 第四十六片 补充模型切换的原凭据用途核对。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-chat-presets)

- 2026-12-19 PR-16 第十八片在 Native 产品中复用启动快照与发现受众。验证[引用约束和主体隔离](../../../apps/server/tests/harness/native-product-expert-config.test.ts)及[真实 HTTPS 认证和签名响应字段](../storage/tests/integration/native-product-experts-sqlite.test.ts)。

- 2026-11-29 接入主体及用途解析、撤权和派发前同步复核。服务测试覆盖跨 Profile、主体、用途、授权范围及模型拒绝。Boot 验证同名作用域替换，适配器验证异步检查结束后、`fetch` 之前的撤权。双装配使用本地真实 HTTP/SSE 和合成凭据，验证撤权、同值重授和查询中取消均为零 HTTP 请求，并检查事件、SQLite 请求/结果和诊断的秘密隔离。[服务测试](tests/credential-resolver.test.ts) · [作用域测试](../boot/tests/resolve-model-credential.test.ts) · [双装配验收](../storage/tests/integration/deepseek-provider-sqlite.test.ts)

- 2026-11-30 增加按 Profile、主体、授权范围和 Server 版本隔离的出站 MCP 凭据受众及派发前复核。 [真实 HTTP 与 SQLite](../storage/tests/integration/mcp-client-sqlite.test.ts)

- 2026-11-30 增加专家发现受众，静态与 Cordis 在凭据解析中撤权均验证零 HTTPS 发包。

### 远端专家任务用途

任务凭据按原 Profile、主体、授权范围、策略版本、专家配置版本及 `a2a-task-send`、`a2a-task-read` 或 `a2a-task-cancel` 精确匹配。发现保留独立的 `a2a-card-discovery` 授权。任务 HTTPS 派发前复查凭据的有效性，撤销后新派发需要新的授予。 [CredentialResolver](src/service.ts) · [Boot 适配](../boot/src/factories/resolve-expert-credential.ts)
