# Harness Models

`@browseros/harness-models/service` 提供 `createDeepSeekModelService()`。宿主注入固定 Host、Profile、Provider/模型版本、端点及容量，并提供检查当前执行授权的 `resolveCredential`。服务在准备和发请求前分别核对凭据，凭据版本或值变化时结束原 attempt。Boot 还提供 `isCurrent()`，适配器在最后一次异步授权返回后、`fetch` 前同步复核。准备返回非秘密的配置，生成使用 Core 已提交的同一快照。一次句柄只接纳一次执行，尝试预算、SQLite 账本、工具执行及重试决策由原 Core 持有。 [服务实现](src/service.ts) · [凭据接线](../credentials/README.md) · [Core 监督](../core/src/loop/model-run-supervisor.ts)

适配器调用 DeepSeek Chat Completions 的 SSE 路由，支持文本、明文推理、函数工具与原调用 ID 配对。工具参数保持原始字符串，交给 Core 校验。思考模式使用工具时回传历史中的推理内容。明确结束原因和 `[DONE]` 都到达后才产出完成结果。输入、输出均保留总用量，缓存命中与推理用量分别是子集。HTTP 错误只映射本地错误类别及有界请求 ID、`Retry-After`，连接端点、凭据和错误正文留在传输边界。 [实现](src/adapters/deepseek/adapter.ts) · [Chat Completions 协议](https://api-docs.deepseek.com/api/create-chat-completion/) · [思考模式](https://api-docs.deepseek.com/guides/thinking_mode/)

每次调用有独立取消、请求/响应字节限制和空闲读取期限。流中途关闭、主动取消和 `[DONE]` 先于 HTTP EOF 均等待本地读取及管道退出。原任务真正退出后才确认 `finished`。 [适配器回归](tests/deepseek-adapter.test.ts)

## 按 Profile 发布模型目录

Host 以 `createModelCatalog({ hostEpoch, isAllowed, resolveCredential })` 创建目录。`publish(profileId, revision, providers, selected)` 同步发布整批 DeepSeek 配置。每个 Profile 的正整数目录版本递增，同内容重放幂等。重复 Provider 版本、重复模型、无效容量、悬空选择或同版本更换端点、能力、模型集都会拒绝整批。每个 Host 最多持有 128 个 Profile，每批最多 128 个模型，每个 Profile 最多留存 1,024 个历史模型版本用于校验重发。未发布的 Profile 读取版本为 0 的空目录。 [注册表](src/catalog/registry.ts) · [边界测试](tests/model-catalog.test.ts)

`selected` 是宿主为新 Native Loop Turn 指定的精确引用，可设为 `null` 停止新接纳。多个 Provider 版本可同时列入同一批次。宿主保留旧版时，旧 Turn 的下一步继续使用原版本；撤下旧版会封闭该服务的准备和 HTTP 派发。恢复相同定义后，之前已准备的句柄仍然失效。Driver 使用 `createCatalogModelService(catalog)`。读取、接纳和派发都按原主体调用当前的 `isAllowed`。凭据仅在原 DeepSeek 调用链内解析。 [模型路由](src/catalog/model-service.ts) · [双装配 SQLite 验收](../storage/tests/integration/model-catalog-sqlite.test.ts)

Preset 接纳可向 `select(principal, exact)` 提供精确模型引用，仍经同一 Profile 路由和当前主体策略。引用失效时明确拒绝，即使该 Profile 的默认模型仍可用。 [Boot 接线](../boot/src/factories/model-catalog.ts) · [SSE 验收](../storage/tests/integration/preset-sqlite.test.ts)

## 固定 DeepSeek 文本输入计量

可信 Host 可从 `@browseros/harness-models/deepseek-input-estimate` 引入 `createDeepSeekV41FlashInputEstimator`，把返回的函数交给 Context 的 `estimateTokens`。配置绑定精确 Provider 引用、模型 `DeepSeek-V4.1-Flash-1017`、适配器版本、请求字节上限和固定 `promptRevision`。选用该版本表示部署确认使用同版模板、词表及消息封装。仅识别托管别名或模型名时，上界依然未知。 [计量实现](src/adapters/deepseek/input-token-estimate.ts) · [固定模型资产](assets/deepseek-v41-flash-1017/LICENSE)

计量借用实际 Chat Completions 序列化，按固定文本非思考模板编码指令、对话、工具定义和原调用反馈，再用本地 WASM tokenizer 计数。资产随 Bun 产物嵌入，首次使用时核对 SHA-256。超出字节限制、版本不符、不受支持的数值 JSON、文本或模板失败时返回未知。已知结果进入原 Context 和 SQLite 输入预留，结算继续使用 Provider 报告的真实用量。 [请求编码](src/adapters/deepseek/serialize.ts) · [计量回归](tests/deepseek-input-token-estimate.test.ts)

Windows 正式入口使用同一个 DeepSeek 请求地址及 API key 格式校验，预先检查受信启动配置。发送前的原授权、凭据版本和值继续由模型服务复核。 [模型服务](src/service.ts) · [产品启动配置](../../../apps/server/src/harness/native-product-browser-config.ts)

## 源码复用

- DeepSeek Harness `47f943859b` 的 `resolveModels()` 与 `registerConfigurableProviders()` 提供模型去重、正容量、元数据复制和整批替换逻辑。这里按 Profile 分区，并为可执行 Provider 增加版本身份和新的接纳选择。Codex `67f0994b53` 的 Rust 实现用于核对刷新与原执行独立、热目录读取复核政策的语义。本地执行沿用 TypeScript 模型、作用域与凭据端口。 [源码提取及测试映射](../../../vendor/deepseek-harness/UPSTREAM.json) · [Codex 目录生命周期](../../../../../../codex/codex-rs/app-server/src/model_catalog.rs)

- DeepSeek Harness `47f943859bef60e4160492346772ded9b24f765a`。保留实际消费的 wire DTO，提取 SSE 分帧、消息编码、块跟踪、HTTP 传输和空闲 watchdog。接入本地 `ModelRequestSnapshot`、确定的工具身份、总量式 usage、严格结束条件及独立退出屏障。源码、SHA-256、运行依赖、差异和测试映射随仓库登记。 [来源记录](../../../vendor/deepseek-harness/UPSTREAM.json) · [MIT 许可](../../../vendor/deepseek-harness/LICENSE)
- Codex `67f0994b53`。查阅 Rust 的 `prepare_provider_request` 与 Responses SSE，参考凭据/主体变化及提前 EOF 的边界。其认证运行时、Tokio 和 Responses wire 与本模块的 TypeScript 和 Chat Completions 契约不同。 [凭据准备](../../../../../../codex/codex-rs/model-provider/src/request_preparation.rs#L14) · [流终止检查](../../../../../../codex/codex-rs/codex-api/src/sse/responses.rs#L614)

## 验收

本地适配器 10 项、静态/Cordis 的 SQLite 集成 8 项通过。集成对端使用实际 HTTP 和原 Driver/Executor，验证先提交再请求、工具增量及反馈回传、回滚零请求、撤权及截断零工具派发、取消和原流退出。 [SQLite 双装配](../storage/tests/integration/deepseek-provider-sqlite.test.ts)

真实冒烟入口接受已注入环境的 `HARNESS_DEEPSEEK_API_KEY`、`HARNESS_DEEPSEEK_MODEL`。作用对象为官方 HTTPS 端点。每次运行最多两笔生成请求和一次只读计数工具，输入使用固定合成数据。在 BrowserOS 的 `packages/browseros-agent` 执行以下命令。

```powershell
bun --no-env-file ./packages/harness/storage/tests/acceptance/deepseek-provider-smoke.ts static
bun --no-env-file ./packages/harness/storage/tests/acceptance/deepseek-provider-smoke.ts cordis
```

成功要求模型提出工具调用、Core 派发一次、第二笔持久请求带原工具反馈、最终文本与 `item/text_delta` 均存在。缺少配置时退出码为 2，并标记真实 Provider 待验。 [冒烟入口](../storage/tests/acceptance/deepseek-provider-smoke.ts)

2026-11-29 在 Windows x64 / Bun 1.4.2 用官方端点的 `deepseek-flash` 通过上述两种源码装配。每种装配各收到两个模型响应，执行一次只读计数工具并回传反馈，SQLite 保存文本增量与完成终态。两次运行均退出 0。

## 普通原生对话的模型与预设

`ModelCatalog.list` 的结果在产品 Boot 层按当前对话用途进一步过滤，`select` 最后精确授权。两种可选部署分别绑定实际凭据和计量模板，不能用 Browser 或专家路由替代。

## 变更记录

- 2026-12-21 PR-16 第四十六片 补充混合用途筛选及路由验收。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-chat-presets)

- 2026-12-07 启动配置与 DeepSeek 模型服务共用端点和凭据格式校验，独立 Windows Host 可启用已有的固定文本计量。 [来源台账](../../../vendor/deepseek-harness/UPSTREAM.json)

- 2026-12-07 接入固定 DeepSeek 文本输入计量，六组用例与独立 Python Jinja／Rust tokenizer 计数一致。Windows Native Browser Preset 双装配复用新计量器，验证一个 Turn 内各次模型请求先提交有效预算再派发。 [Browser 联调](../storage/tests/integration/native-workspace-browser-coexistence-sqlite.test.ts) · [来源台账](../../../vendor/deepseek-harness/UPSTREAM.json)

- 2026-12-02 原模型目录允许按已选 Preset 授权精确版本，保留 Profile 默认模型的既有接纳路径。

- 2026-11-30 增加按 Profile 原子发布、精确路由和派发前目录撤权复核。正式 Client 双装配验证换版、撤权及 HTTP 与持久 attempt 的引用一致。

- 2026-11-29 在现有静态/Cordis Provider 入口接入按主体和用途授权的解析器。新增 `fetch` 前同步校验，双装配验证撤权、同值重授和取消均产生零 HTTP 请求。 [凭据模块](../credentials/README.md)

- 2026-11-29 新增 DeepSeek Chat Completions 单次调用实现与源码复用登记。独立 Windows 冒烟入口编译通过，官方端点的静态与 Cordis 源码冒烟通过。
