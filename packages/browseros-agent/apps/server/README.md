# BrowserOS Server

## 签名入口的验收边界

正式 Host 对原生会话、专家注册、结果读取、展示管理和工具执行分别核权。普通文本路径没有通用 `turn/start` 或专家工具授权。验证 Orchestrator 能发现新专家时，[双装配集成测试](../../packages/harness/storage/tests/integration/native-orchestrator-directory-sqlite.test.ts)在同一 Host 内向测试执行提供独立授权，核对模型工具清单、实际 `list_expert_agents` 派发和原版本账本。签名连接对同一请求仍须拒绝。

[原生产品验证](../../packages/harness/storage/tests/acceptance/verify-native-host-product.ts)分别记录直接启动成功、预期拒绝及 Chromium 托管进程的交接。标识来自验收进程，私有 stdio 仍只承载协议帧。正式 Host、专用夹具与旧端交叉的证据口径见[工程复验](../../GensideAI_Native_Harness_PR16_Stage_F_Acceptance.md#engineering)。

## 可信 Browser 只读提纲

可信配置中 `outline.enabled` 是初始期望值，`manage` 控制修改，`discover` 与 `execute` 共同限制新提取，`readResult` 独立限制原结果。默认均关。原 [Browser 模型装配](src/harness/native-product-browser.ts)仅在配置插件时增加允许选择的只读名称。[签名控制器](src/harness/native-browser-turn.ts)把精确选择与原文档、接纳及委派绑定。子执行每次只见一种工具，仍限两步、一次工具调用。停用会阻止新接纳和新派发，已经进入 Chromium 的操作按原物理退出结算。重启后的终态原提纲仅在现行原主体有读权时可回看。

## Client 插件与原专家展示绑定

[插件策略](src/harness/native-product-plugin-config.ts)可只设 `client` 或与 `outline` 共用。`client.enabled` 控制初始期望开关，`manage` 和 `bind` 分别授权修改 Client 开关和绑定，三者默认关闭。`observe: true` 允许持续核对。未设置 Client 策略的既有部署沿用原展示。受管握手只在原 `serverInfo.version` 版本串增加 `+ui.1` 提示，授权和具体版本以本连接 `ui/contributions/read` 为准。失效后不绕回未受管模式。只发原专家版本及不透明注册摘要，不公开路由。

启动未指定 `HARNESS_NATIVE_PLUGINS_CONFIG` 或有效清单只声明 `outline` 时，已有专家展示仍按原逻辑工作。指定的文件缺失、内容无效、主体或 Profile 不匹配时，`resolveNativePluginPolicy` 将该策略标为不可核验。握手仍要求受管展示，插件读取及写入均拒绝，其他服务继续按各自授权处理。更正受信清单后须重启 Host。

## 可信插件目录与 Host 启停

正式入口从 `HARNESS_NATIVE_PLUGINS_CONFIG` 指向的绝对路径读取[受信清单](src/harness/native-product-plugin-config.ts)。文件包含 `profileId`、`subjectId`、`revision`、可选 `observe` 和 `outline`。后者限定布尔量 `enabled`、`manage`、`discover`、`execute`、`readResult`，省略权限默认关闭。仅提供该项即可列出插件。文件替换使本代授权单向失效，变更上限需由受信管理方重新启动。设置哈希变化后从新基线恢复，不能从客户端指定代码或模块路径。

用于驱动 BrowserOS 浏览器自动化的 MCP 服务器和 AI 智能体循环。它是核心后端 —— 通过 CDP 连接 Chromium，提供 53+ 个 MCP 工具，并运行 AI 智能体，将自然语言解释为浏览器操作。

> **运行时：** [Bun](https://bun.sh) · **框架：** [Hono](https://hono.dev) · **AI：** [Vercel AI SDK](https://sdk.vercel.ai) · **许可证：** [AGPL-3.0](../../../../LICENSE)

## Harness WebSocket

`@browseros/server/harness/websocket` 导出 `createHarnessWebSocket()`。将它作为 `createHostLifecycle()` 的 `controlPlane`，并在同一装配中提供 Core Bootstrap、精确 Origin 白名单和可信认证函数。入口在 `127.0.0.1` 的独立端口监听 `/harness/ws`，支持显式设置连接、消息、普通待处理请求和订阅容量。每条连接为取消和审批各保留一个请求名额，发送队列计入这两个名额。关闭时先停止接纳并释放套接字和订阅，再由 Boot 排空 Core 与 SQLite。

2026-11-25 接入独立 WebSocket Host，使用测试身份和真实 SQLite 验证启动、关闭和断线接续。生产凭据与 Profile 认证待实际扩展握手验收。Driver 能力从 Boot 的注册结果派生。 [App Server](../../packages/harness/app-server/README.md) · [真实传输测试](../../packages/harness/storage/tests/integration/native-loop-sqlite.test.ts)

下行短消息保持单条 JSON 文本。长消息按实际 UTF-8 字节拆分，收到完整消息后才应用原事件游标。客户端接入方式见 [Harness WebSocket 编解码](../../packages/harness/protocol/src/rpc/websocket-framing.ts)。

启用 `diagnosticsExport` 或 `rolloutExport` 后，同一 loopback 端口提供 `GET /harness/artifacts/:artifactId`。按可信产物类型返回 JSON 诊断包或 JSONL 公开日志。每次下载复用 Host 认证和该产物对应的 Thread 导出权限。请求携带 Origin 时须匹配白名单。HTTP 响应使用附件和 `no-store`，引用失效或归属不匹配返回 404。请求退出或 Host 停止时中止准备，控制面仍等待已进入的授权查询退出。 [下载入口](src/harness/artifact-download.ts)

2026-11-25 下行分片共用每连接的有序写入和 drain 背压，覆盖长回答的完成事件、历史响应及中途断线回补。

2026-11-30 接入 Boot 可选的 `model/list` 只读服务。静态与 Cordis 共用认证连接和请求取消信号。 [双装配目录验收](../../packages/harness/storage/tests/integration/model-catalog-sqlite.test.ts)

## Harness 私有 stdio

`@browseros/server/harness/native-host` 由可信入口传入启动身份、Boot 装配与独占管道。Host 就绪后处理 `native/handshake` 和 `health/ping`。响应逐帧等待异步写完，写入期限为 2 秒。Windows 的 stdout fd 使用异步文件写入，管道阻塞期间 Boot 仍可排空并关闭 SQLite。stdout 专用于协议，启动和失败诊断进入 stderr。 [协议](../../packages/harness/protocol/src/native/host-ipc.ts) · [启动与关闭](src/harness/native-host.ts)

可信入口可传入 `clientControl`，为已绑定启动主体的 Native Host 启用 `/harness/ws`。配置沿用 `createHarnessWebSocket()` 的端口、Origin 白名单、认证器和容量限制。`hostEpoch` 取自同一个 Boot。WebSocket 升级和附件下载都要求认证器返回与启动绑定相同的 `profileId`、`subjectId`。可用 `onListening(url)` 在 Host 就绪后向可信调用方发布监听地址。 [双入口接线](src/harness/native-control-plane.ts)

Client 断线会回收该连接的 RPC 和订阅，已接纳的 Turn 由原 Host 持有。Chromium 私有管道 EOF 触发两个入口和 SQLite 的有序关闭。WebSocket 绑定失败时，Boot 回滚已挂载的入口和 SQLite owner。Tab 快照仍经私有管道取得 Chromium 的实时授予和退出证据。

2026-12-05 Windows 可信装配可在 `clientControl` 中配置单一扩展 ID 与对应 Origin。Chromium 通过私有握手协商的接口发现实绑端口并取票。Host 在内存中保留至多 16 份未消费票的摘要，单次升级后即消费。扩展重连重新取票。附件下载沿用独立认证器。 [Host 票务](src/harness/native-client-ticket.ts) · [扩展连接入口](../app/lib/browseros/harness-connection.ts)

验收时将 `HARNESS_C6_NATIVE_EXTENSION_ID` 设为该 Chromium 构建实际配套安装的签名扩展 ID。现有实进程脚本会额外运行扩展取票场景，`HARNESS_C6_NATIVE_EXTENSION_ONLY=1` 可单独运行该场景。

2026-12-05 静态和 Cordis 编译 Host 都通过真实 Chromium 与正式 Harness Client 的提交、断线重连、审批及单 Tab 快照验证。该执行场景的验收认证器使用父进程提供的单次运行凭据。 [双装配 SQLite 测试](../../packages/harness/storage/tests/integration/native-control-plane-sqlite.test.ts) · [Chromium 实进程验收](../../packages/harness/storage/tests/acceptance/verify-chromium-native-ipc.ts)

2026-12-04 静态与 Cordis C6 exe 增加 `--native-stdio <SQLite 路径> <browserEpoch> <launchId>`。在 Windows 上运行 `bun run test:harness:composition:windows` 可验证同一对私有管道上的握手、健康查询、干净 EOF、写入阻塞和后继 SQLite owner 接管。

Chromium 的 `--harness-native-host=<独立 exe 绝对路径>` 显式选择私有 Host。用新用户数据目录启动会在该目录的 `.browseros/harness-native.sqlite` 保存验收库。在本包目录运行以下命令，由 Chromium manager 启动两个 exe，核对原进程退出和资源回收。

```powershell
bun packages/harness/storage/tests/acceptance/verify-chromium-native-ipc.ts <chrome.exe> dist/harness-c6/harness-host.exe dist/harness-c6/harness-host-cordis.exe
```

Chromium 可单独构建和运行 `browseros_server_launcher_tests`。用 `--harness-native-host=<独立 exe 绝对路径>` 启用实际 Host 测试，验证无关可继承管道未进入子进程。 [启动器测试补丁](../../../browseros/chromium_patches/chrome/browser/browseros/server/server_process_launcher_unittest.cc)

## C6 Windows 编译验收

在 `packages/browseros-agent` 运行 `bun run test:harness:c6`，验收目标为 `bun-windows-x64` 的独立静态产物。仅构建使用 `bun run build:harness:c6`，生成 `dist/harness-c6/harness-host.exe` 和同名的 `.meta.json` 附件。验证器检查实际进入 exe 的源码与外部运行依赖，将 exe 复制到临时目录，为本次运行生成独立凭据和 SQLite 库。入口复用 FakeModel、只读计数工具和测试主体。 [静态入口](../../packages/harness/storage/tests/acceptance/host.ts) · [共享装配](../../packages/harness/storage/tests/acceptance/host-fixture.ts)

正式 Client 完成两阶段握手和健康、能力查询，创建 Thread 并读回投影与事件。验证器同时核对实际 Driver、协议版本、事件版本与 SQLite 迁移版本。保持 WebSocket 连接并关闭子进程标准输入后，Host 有序退出。验证器要求退出码 0，并核对端口重新绑定及 SQLite 写入资格由后继 owner 取得。 [验收断言](../../packages/harness/storage/tests/acceptance/verify-host.ts)

2026-11-29 起，`bun run test:harness:composition:windows` 分别编译并运行静态产物与 `dist/harness-c6/harness-host-cordis.exe`，再比较两个进程的审批、工具派发、持久事件、投影和观察回执。Cordis exe 从可信 Base 装配 Core，使用实际 Fiber 注册只读验收工具与终态观察者。验证器从同名的 `.meta.json` 确认入口与插件代码。只复验已编译的 Cordis 产物可运行 `bun packages/harness/storage/tests/acceptance/verify-host.ts dist/harness-c6/harness-host-cordis.exe cordis`。 [双装配实现与行为对比](../../packages/harness/boot/README.md#验证)

## 架构

```text
┌──────────────────────────────────────────────────────────────────────┐
│                         MCP 客户端                                  │
│            (Agent UI, Claude Code, Gemini CLI, browseros-cli)        │
└──────────────────────────────────────────────────────────────────────┘
                                │
                                │ HTTP / SSE / StreamableHTTP
                                ▼
┌──────────────────────────────────────────────────────────────────────┐
│                    BrowserOS Server (Bun)                            │
│                                                                      │
│   /mcp ─────── MCP 工具端点（53+ 个工具）                            │
│   /chat ────── 智能体流式输出（AI SDK）                              │
│   /system/health ─ 健康检查                                          │
│                                                                      │
│   ┌─────────────────────────────────────────────────────────────┐    │
│   │  智能体循环                                                 │    │
│   │  ├── 多提供商 AI SDK（OpenAI、Anthropic、Google 等）       │    │
│   │  ├── 会话与对话管理                                        │    │
│   │  ├── 上下文溢出处理 + 压缩                                 │    │
│   │  └── 用于外部工具服务器的 MCP 客户端                       │    │
│   └─────────────────────────────────────────────────────────────┘    │
│                                                                      │
│   ┌─────────────────────────────────────────────────────────────┐    │
│   │  基于 CDP 的浏览器工具                                      │    │
│   │  （标签页、书签、历史记录、导航、标签页分组、               │    │
│   │   截图、DOM、网络、控制台、输入）                            │    │
│   └─────────────────────────────────────────────────────────────┘    │
└──────────────────────────────────────────────────────────────────────┘
                                │
                                │ Chrome DevTools Protocol
                                ▼
                     ┌─────────────────────┐
                     │    Chromium CDP     │
                     │   （端口 9000）     │
                     │                     │
                     │   DOM、网络、       │
                     │   输入、截图        │
                     └─────────────────────┘
```

## MCP 工具

工具按类别组织：

| 类别        | 工具                                                                                                                                    |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| **导航**    | `new_page`, `navigate`, `go_back`, `go_forward`, `reload`                                                                             |
| **输入**    | `click`, `type`, `press_key`, `hover`, `scroll`, `drag`, `fill`, `clear`, `focus`, `check`, `uncheck`, `select_option`, `upload_file` |
| **页面观察**  | `take_snapshot`, `take_enhanced_snapshot`, `extract_text`, `extract_links`                                                            |
| **截图**    | `take_screenshot`, `save_screenshot`                                                                                                  |
| **脚本执行**  | `evaluate_script`                                                                                                                     |
| **页面**    | `list_pages`, `active_page`, `close_page`, `new_hidden_page`                                                                          |
| **窗口**    | `window_list`, `window_create`, `window_close`, `window_activate`                                                                     |
| **书签**    | `bookmark_list`, `bookmark_create`, `bookmark_remove`, `bookmark_update`, `bookmark_move`, `bookmark_search`                          |
| **历史记录**  | `history_search`, `history_recent`, `history_delete`, `history_delete_range`                                                          |
| **标签页分组** | `group_list`, `group_create`, `group_update`, `group_ungroup`, `group_close`                                                          |
| **文件系统**  | `ls`, `read`, `write`, `edit`, `find`, `grep`, `bash`                                                                                 |
| **DOM**   | `dom`, `dom_search`                                                                                                                   |
| **控制台**   | `get_console_messages`                                                                                                                |
| **其他**    | `browseros_info`, `handle_dialog`, `wait_for`, `download`, `export_pdf`, `output_file`, `nudges`                                      |

## 智能体循环

智能体循环使用 [Vercel AI SDK](https://sdk.vercel.ai) 来编排多步骤浏览器自动化：

* **多提供商支持** —— OpenAI、Anthropic、Google、Azure、Bedrock、OpenRouter、Ollama、LM Studio，以及任何兼容 OpenAI 接口的服务

* **会话管理** —— 对话持久化保存在本地 SQLite 数据库中

* **上下文溢出处理** —— 当上下文窗口被填满时，自动进行消息压缩

* **MCP 客户端** —— BrowserOS 工具使用同一个本地回环 `/mcp` 运行时，同时也可以连接外部 MCP 服务器，以增加更多集成能力

* **服务端托管执行** —— 浏览器权限、输出授权、指标以及标签页存在状态相关的副作用，都由 `BrowserToolRuntime` 统一管理

### Provider Factory

Provider Factory（`src/agent/provider-factory.ts`）根据运行时配置创建 AI SDK Provider，并支持在无需重启的情况下热切换不同 Provider。

### 内置默认 vLLM 模型

未配置或未选择用户模型时，`/chat` 默认使用内置的 OpenAI-compatible 模型
`gemma-4-31B-it`。用户可添加自己的提供商并切换使用，也可在聊天模型选择器中
切回内置模型。内置提供商名称始终与模型名一致，不出现在 AI 设置页的“已配置
提供商”列表中，也不写入用户提供商数据库；地址和 API Key 仅由服务端持有。

下面的 Server 环境变量可覆盖内置值（生产构建也会嵌入这些覆盖值）：

```env
BROWSEROS_VLLM_BASE_URL=http://10.208.211.245:28070/v1
BROWSEROS_VLLM_API_KEY=xixian-sjailab@245
BROWSEROS_VLLM_MODEL=gemma-4-31B-it
```

`BROWSEROS_VLLM_BASE_URL` 必须包含 `/v1`。智能体通过 OpenAI-compatible
Chat Completions 调用模型；模型需要支持 vLLM 的 `/v1/chat/completions`，并在
智能体模式下支持工具调用。未设置的变量使用内置值；API Key 可显式设为空
（取决于 vLLM 启动参数）。配置无效的地址或空模型名会报错。用户选择的模型
优先于内置默认值，模型请求失败时不会自动切换服务。

## 目录结构

| 目录或文件 | 作用 |
|---|---|
| `src/index.ts` | 服务启动入口 |
| `src/main.ts` | 应用生命周期：初始化数据库、连接 CDP、启动 HTTP 服务和关闭清理 |
| `src/config.ts` | 读取和校验启动配置 |
| `src/env.ts` | 构建时内联的环境配置 |
| `src/compiled-bootstrap.ts` | 编译成独立可执行程序时的入口 |
| `src/rpc.ts` | 向前端导出强类型接口定义 |
| `src/version.ts` | 服务版本信息 |
| `src/agent/` | 内置智能体、系统提示词、工具循环、上下文管理 |
| `src/api/` | HTTP 路由、中间件和业务服务 |
| `src/a2a/` | A2A Client、专业智能体注册、任务委派、网络策略 |
| `src/a2a/sdk/` | 引入的上游 A2A SDK 源码 |
| `src/a2a/experts/` | GensideAI 自己的专家注册、持久化和委派逻辑 |
| `src/lib/clients/` | 模型提供商、OAuth 和相关客户端 |
| `src/lib/agents/` | ACP 智能体运行与宿主进程接入 |
| `src/lib/db/` | 数据库、表结构和迁移 |
| `src/lib/conversations/` | 会话持久化 |
| `src/lib/providers/` | 模型提供商配置管理 |
| `src/lib/schedules/` | 定时任务相关逻辑 |
| `src/lib/skills/` | 技能发现、加载和运行支持 |
| `src/tools/filesystem/` | 文件系统工具 |
| `src/tools/python/` | Python 执行能力 |
| `tests/` | 单元测试、接口测试、浏览器测试和测试资源 |


## 开发

### 前置条件

* [Bun](https://bun.sh) 运行时

* 一个正在运行的 BrowserOS 实例（用于 CDP 连接）

### 配置

```bash
# 从当前应用目录创建共享的根目录开发环境变量文件
(cd ../.. && cp .env.development.example .env.development)

# 直接启动服务器（dev:watch 会自动生成该配置）
bun --env-file=../../.env.development src/index.ts --config ../../config.dev.json
```

完整的环境变量说明以及 `dev:watch` 配置，请参阅 [agent monorepo README](../../README.md)。

### 测试

```bash
bun run typecheck           # 包括 Native Host 使用的 Harness 源码和导出声明检查

bun run test:tools          # 工具级测试

bun run test:integration    # 完整集成测试（需要正在运行的 BrowserOS）
```

[Browser 工厂](src/harness/native-product-browser.ts)在返回类型中引用 Boot 的驱动接口，[专家工厂](src/harness/native-product-experts.ts)返回 Host 的 `NativeExpertDiscovery`。生成声明时只引用装配使用的契约，避免展开驱动和目录内部类型。

### 构建

```bash
# 构建跨平台服务器二进制文件
bun run build

# 针对指定目标平台构建
bun scripts/build/server.ts --target=darwin-arm64,linux-x64

# 构建所有目标，但不上传到 R2
bun scripts/build/server.ts --target=all --no-upload
```

## 发布流程

服务器发布版本使用带注释组件标签的 GitHub Releases。发布流程不会构建或上传服务器二进制文件；GitHub 会为对应标签提供源码 zip 和 tarball。

在 PR 中更新 `packages/browseros-agent/apps/server/package.json` 以及对应的 `bun.lock` 条目，合并后，为合并后的提交创建标签：

```bash
git tag -a agent-server/v0.0.123 -m "BrowserOS Server - v0.0.123"

git push origin agent-server/v0.0.123
```

工作流会校验标签与硬编码的软件包路径。如果被打标签提交中的软件包版本与标签版本不一致，标签推送将失败。

手动触发工作流时，可以在默认分支上设置软件包版本、更新对应的锁文件条目、创建带注释的标签，并发布 GitHub Release。

## Sidecar 配置

`--config <path>` 是服务器启动时唯一的配置输入。

该 JSON Sidecar 配置文件包含：

* `ports.server`
* `ports.cdp`
* `ports.proxy`
* `directories.resources`
* `directories.execution`
* 可选的 `instance.*` 元数据

开发环境、dogfood 环境以及由 Chromium 管理的启动流程，都会在启动二进制文件之前生成该配置文件。

## Harness 私有 Native Host

Windows 专用 `runNativeHost` 支持 v1 健康探针。可信装配启用 `browserGateway` 后，可与 Chromium 协商 `browser-snapshot-v1`，借用现有 ScopeRegistry 和 Browser 委派链路。出站快照、精确取消和回执走同一有界 stdout 写入者。运行时从私有管道取得 Chromium 授予。 [Host 接线](src/harness/native-host.ts) · [私有契约](../../packages/harness/protocol/src/native/browser-gateway.ts)

- 2026-12-04 接入 Windows 单 Tab 的主文档 AX 快照与原调用结算。
- 2026-12-04 Windows Gateway 从可信启动描述捕获主体。握手声明、授予和 SQLite 访问都核对该主体，合法范围继续交给 Boot 的原授权。 [启动处理](src/harness/native-host.ts)

### 普通原生对话的模型与预设

沿用 `HARNESS_NATIVE_CHAT_PRESET=1` 与精确 Profile、主体校验。可为同一主体设置 `HARNESS_NATIVE_CHAT_ALTERNATE_PRESET=1`，并独立提供同前缀的 `BASE_URL`、`PROMPT_REVISION`、`API_KEY`。主路由关闭时无备用入口。两者均用已支持的模型模板，分别绑定 Provider、凭据引用和计量器。`native-chat-directory` 仅允许读，不授予创建或执行。端点、指令和密钥不出 Host。

### 原生技能查看与原文件授权

可选 `HARNESS_NATIVE_SKILL_CONFIG` 指向 Host 可信绝对路径 JSON，最多 32 KiB。字段为 `profileId`、`subjectId`、`roots` 和 `grants`。每个根给出绝对 `path` 及 `source`（`user` 或 `bundled`），每项授权给出 `skillId` 与 `read` 布尔值。最多 8 根、32 项。当前主体只能看清单内条目，`read` 为真方可请求正文。替换或撤销授权文件会关闭该来源，重启才可接受新清单。仅替换获准根下的技能文件可在本代刷新。

### 出站 MCP 目录和显式发现

可选 `HARNESS_NATIVE_MCP_CONFIG` 是启动时受信绝对路径 JSON，最多 32 KiB。`profileId` 与 `subjectId` 必须匹配，`servers` 最多 8 项。每项声明唯一 `serverId`、`serverRevision`、公开 `name`、唯一 HTTPS `url`、`credentialRef` 和 `readOnlyTools`。凭据只引用 `HARNESS_NATIVE_MCP_KEY_` 前缀的专用环境项。`canDiscover` 和 `allowPrivateEndpoint` 默认关闭，后者仅适用于该固定目标。清单变化使本代失效，重启后按新授权重新发现。端点、白名单或凭据变更时更新配置版本。不得把秘密作为公开名称或版本号。

两种服务同时配置时，设置面板共享一条签名连接和一个目录订阅。各自的授权文件独立，撤销 MCP 不会授予或撤销技能权限。最后一个来源失效时发送无数据的失效提示并结束观察。验证方法见[联合验收](../../GensideAI_Native_Harness_PR16_Stage_C_Acceptance.md#stage-c-matrix)。

### Jobs 任务中心

[可信配置](src/harness/native-product-jobs-config.ts) 只接收 `HARNESS_NATIVE_JOBS_CONFIG` 指向的绝对路径。JSON 包含签名 `profileId`、`subjectId`、部署方的 `revision` 和逐项 RPC 名 `grants`。列表、观察、详情、进度、原接纳、提交和取消分别核权。观察依赖列表，取消和进度依赖详情。提交另需列表、详情、接纳核对和独立 `HARNESS_NATIVE_JOBS_PRESET=1`、`HARNESS_NATIVE_JOBS_API_KEY`、`HARNESS_NATIVE_JOBS_PROMPT_REVISION` 和受控 `HARNESS_NATIVE_JOBS_BASE_URL`。模板版本必须与 [DEEPSEEK_V41_FLASH_PROMPT_REVISION](../../packages/harness/models/src/adapters/deepseek/input-token-estimate.ts) 一致。模型配置缺失或无效时，保留已获授权的读取与无模型统计。凭据只交给对应模型用途。替换清单使旧授权失效，重新启动才发布新配置。签名会话不持有维护授权。

### 工作流执行与节点详情

`HARNESS_NATIVE_JOBS_CONFIG` 可选 `workflows` 只接受 `summary`、`review`、`measure`、`summary-measure`、`measure-report`、`conditional`、`queued-summary`、`queued-review` 的受信子集。空清单不发布可执行定义。单独启用 `workflow/list`、`workflow/read`、`workflow/admission/read`、`workflow/submit`、`workflow/cancel`，观察沿用 `jobs/watch`。排队定义还要求父任务读写及核对权，取消父任务同时核对两个取消授权。单项统计可无模型运行。其余定义使用后台专用零工具模型。`measure_text` 只接受 Host 生成的原参数，在专用 ToolTask 内统计 Unicode 字符，无网络、文件和凭据。

### 执行诊断、上下文与签名下载

通过 `HARNESS_NATIVE_DIAGNOSTICS_CONFIG` 指定 Host 可读的绝对 JSON 路径。[可信清单](src/harness/native-product-diagnostics.ts)含 `profileId`、`subjectId`、`revision` 和非空 `grants`。`diagnostics/read`、`context/read`、`diagnostics/export`、`rollout/export`、`artifact/read` 分别授予。保留时间 `retentionMs` 为 100～900000 毫秒，`artifactRetentionMs` 为 100～300000 毫秒，默认均为上限。不配置不开启。换版作废本代授权。签名下载在原 WebSocket 上完成，`artifact/release` 只回收原引用。正式 Host 的 HTTP 下载仍关闭。普通对话可按固定水位导出，后台任务与工作流节点还需其原读取授权。

### 原执行驱动、配置和子委派

正式 Host 只授予精确根执行的 `agent/execution/read`，不要求重新注册原 ACP 驱动。记录仍受当前签名身份和原接纳主体约束。命令、参数、环境、内部会话和 stderr 不出 Host，独立进程只能由原获准执行启动。

### 普通原生文本对话的独立授权

Windows Native Host 的[普通对话配置](src/harness/native-product-chat-config.ts)默认关闭。仅由可信启动进程提供下列环境变量。启用值无效、配置不全、启动身份不匹配或密钥不可用时，不装配普通文本能力。已有 Browser、工作区和专家配置不能替代它。不要将真实密钥放进扩展、日志、仓库或命令行。

| 启动变量 | 用途 |
| --- | --- |
| `HARNESS_NATIVE_CHAT_PRESET` | 只在值为 `1` 时请求启用，缺省或 `0` 关闭 |
| `HARNESS_NATIVE_CHAT_PROFILE_ID` | 精确匹配本次可信握手的 Profile |
| `HARNESS_NATIVE_CHAT_SUBJECT_ID` | 精确匹配原启动主体 |
| `HARNESS_NATIVE_CHAT_BASE_URL` | 供[固定模型路由](src/harness/native-product-browser-config.ts)校验的兼容部署地址 |
| `HARNESS_NATIVE_CHAT_PROMPT_REVISION` | DeepSeek V4.1 Flash 模板 `08c8657f02291e11b6f6b63e0e16014f8e748518` |
| `HARNESS_NATIVE_CHAT_API_KEY` | 单独提供的模型调用凭据，仅由 Host 凭据源读取 |

[产品装配](src/harness/native-product-bootstrap.ts)将 `chat/turn/thread/create` 和 `chat/turn/start` 作为写操作，将 `chat/turn/admission` 作为只读核对。签名连接独立取得 `native-chat-text` 许可。普通根会话的当前文本和同主体历史进入 `native-chat-deepseek` 路由。与业务模型混合装配时拒绝共享同一个路由对象、Provider ID 或凭据引用。每轮只允许一次模型尝试，最多 1024 个输出 token。Agent 无工具和委派权限，模型提出工具调用时拒绝执行。发送不携带网页或工作区资源。

[真实双装配](../../packages/harness/storage/tests/integration/native-chat-turn-sqlite.test.ts)与[签名双面板验收](../../packages/harness/storage/tests/acceptance/sidebar-chat-submit.ts)使用回环模型和合成凭据。可给 `verify:harness:native:windows` 的浏览器及签名扩展参数追加 `--thread-chat` 单独运行。

### Windows x64 单 Profile 产品入口

在仓库根目录运行 `bun run build:harness:native:windows`，生成 `dist/harness-native/harness-native-host.exe` 和构建元数据。可信 Chromium 调用方使用 `StartNativeHostForProfile(exe, profile, principal, true)`。manager 从选中 Profile 派生 `.browseros/harness-native.sqlite`，并在私有启动描述中传入本构建指定的内置扩展 ID。Host 启动参数为 `--native-stdio <database> <browserEpoch> <launchId> <profileId> <subjectId> --client-extension-id <id>`。 [入口](src/harness/native-product-entry.ts) · [启动描述](src/harness/native-launch-config.ts)

独立产物通过 `runNativeHost()` 启动静态 Boot。应用侧开放 `initialize`、`health/ping`、`agent/list`、按专家装配提供的 `agent/expert/skills/read`、`agent/list/watch`、按配置提供的 `agent/discovery/watch`、`agent/discovery/refresh`、`agent/expert/settings/read` 与 `agent/expert/enabled/set`、根会话元数据 `thread/list`、`thread/read` 和独立授权的 `thread/list/watch`、`history/read`、`history/watch` 与 `thread/turn/read`。扩展经 Chromium 取得一次性票后，Core 及 SQLite 使用同一启动主体核对读取范围。启动前检查投影版本、旧 writer 和非终态 Turn。私有管道 EOF 后，Host 依次关闭 Client 入口并释放 SQLite writer。产品安装与默认切换沿用 PR-18 的交付边界。 [产品装配](src/harness/native-product-bootstrap.ts)

签名扩展经 [调用方授权](../../packages/harness/core/src/access/caller-access.ts)取得 `native-root-metadata` 只读许可。存储每次核对 Host 代、Profile、主体和策略版本，只向 [Thread 仓储](../../packages/harness/storage/src/sqlite/repositories/thread-repository.ts)开放用户根会话元数据。列表允许最近或归档分页，拒绝搜索历史与内部线程。直接点查其他 Profile、委派或专家管理线程均返回 `STALE_RESOURCE`。目录许可不包括正文、原始事件、创建或恢复。工作区和审批等原有能力仍需各自授权。

[签名连接](src/harness/websocket.ts)分别注入 `thread/turn/locate` 和 `thread/turn/read`。作用域 `native-root-turn:` 后使用 JSON 编码原 Thread、Turn 与引用水位，防止分隔符混淆。Host 按当前启动主体、Profile 与策略版本解析 `root-turn` 只读许可，在同一读事务核对原接纳、活动槽与持久水位，交付前再次核对授权。只返回执行定位、状态、序号和时间。目录、历史正文及工作区读取均不能代替此许可。现有 `turn/read` 继续使用工作区专用授权，不能据此查询 Browser 或专家执行。

[正式 Host](src/harness/native-product-bootstrap.ts)只为兑换扩展票的连接注入 `thread/list/watch`。观察许可 `native-root-metadata-watch` 不能打开 SQLite 读写视图。挂接、提交核对分别检查观察许可和 `native-root-metadata` 目录许可。仅可见根会话变化会触发无身份、无序号的 `thread/list/changed` 重查提示。失效后归还订阅容量，正文授权和其他业务权限保持独立。可用 `--thread-list-watch` 运行[签名目录双面板验收](../../packages/harness/storage/tests/acceptance/sidebar-thread-list-watch.ts)。

[签名控制入口](src/harness/native-host.ts)只向已兑换扩展票的连接借出 `history/watch`。就绪 Host 以 `native-root-history-watch:<threadId>` 观察原 Thread，同时复核正文许可。该范围只允许点查原快照。变更只发送 `history/changed` 状态，正文和最新水位仍经各自的只读请求核对。普通凭据即使主体相同也不能观察。每个面板复用一条连接，产品仍限 2 条连接，每连接 2 项订阅、4 个普通在途请求。

正式 Native Host 的 `history/read` 另经 [WebSocket](src/harness/websocket.ts) 核对当前连接已兑换一次性票。同主体的普通凭据不具备该通道权限。[产品策略](src/harness/native-product-bootstrap.ts)要求启动主体、只读操作及显式正 `throughSeq`，签发只指向本次原 Thread 的 `native-root-history:<threadId>`。每页由 [HistoryService](../../packages/harness/core/src/history/history-service.ts) 核对快照上界，SQLite 在同一事务检查根来源、Profile、接纳主体及原游标，只返回公开 Item。原始事件、内部委派、专家查询和取消管理线程、正文检索、通用订阅及执行入口继续关闭。连接容量沿用原限制。

[agent/list](src/harness/native-agent-list.ts) 只在扩展一次性票据兑换成功后提供。Host 启动就绪后，根据实际装配列出工作区读取和可选的 Orchestrator 网页摘要。已绑定的专家目录只投影当前 Profile 和主体有权查看的条目。默认关闭[专家发现](#native-product-experts)，不读取旧设置。查询不会分配任务、获取工作区或页面授权，也不增加连接或订阅上限。

[agent/expert/skills/read](src/harness/native-expert-skills.ts) 仅在本代签名入口装配专家时可用。先核对目录权限，再按原专家 ID 和版本核权，要求两次授权的 `scopeId` 与 `policyRevision` 一致。通过 [Boot](../../packages/harness/boot/src/factories/expert-catalog.ts) 读取当前可见的已校验 Card。不可见与旧版统一按过期处理，写出前复核目录和原条目。只返回版本、目录修订号、技能名称、说明和标签，不发送新 HTTP 请求，不解析任务端点或凭据，不扩展模型工具授权。

- 2026-12-05 新增独立产品入口和验收命令 `bun run verify:harness:native:windows <chrome.exe> <签名扩展ID>`。脚本核对编译依赖、真实扩展取票、Profile 读取范围、禁止写入和退出交接。 [验收脚本](../../packages/harness/storage/tests/acceptance/verify-native-host-product.ts)

该产品入口启用一份当前只读工作区授予。受信扩展在绑定的常规 Profile 下，凭用户手势调用 `chrome.browserOS.chooseHarnessWorkspace` 打开系统文件夹选择器，成功回调返回 `workspaceId`。取消保留原授予。扩展可凭用户手势调用 `revokeHarnessWorkspace` 撤回当前授予。Host 用真实 NTFS 根句柄核对目录身份，按启动主体与原授权范围登记到文件服务，替换或断开私有管道即撤回旧授予。产品 WebSocket 继续提供原 Profile 的线程读取。 [Host 授予](src/harness/native-workspace.ts) · [文件后端](../../packages/harness/fs/src/backends/windows-read.ts)

编译管道验收使用 `browseros_server_launcher_tests.exe --gtest_filter=ServerProcessLauncherTest.NativeProductWorkspaceReceipts --harness-native-workspace-host=<harness-native-host.exe>`，检查真实目录身份、错误身份拒绝、显式撤权和 EOF 退出。

#### 单次工作区只读 ToolTask

已兑换签名扩展票的连接可用 `workspace/read/result` 查询完成的原 Turn。产品 Boot 从 SQLite 读取原结算，复核原工作区授予，由 WebSocket 写入者在发布第一帧前再核对。成功响应包含最多 8 KiB 文本及原文件和省略字节数。 [定向查询](../../packages/harness/boot/src/factories/workspace-read-result.ts) · [发送门禁](src/harness/websocket.ts)

同一签名连接可用 `workspace/read/grant/current` 从本代 Host 查询当前授予 UUID 或空值。等待写出期间发生授予替换、撤销或 Host 关闭时，首帧门禁以原 RPC ID 返回 `STALE_RESOURCE`。新代 Host 初始为空，须从当前 Chromium 重新获得有效授予。 [原授予所有者](src/harness/native-workspace.ts) · [签名扩展验收](../../packages/harness/storage/tests/acceptance/verify-chromium-native-ipc.ts)

2026-12-06 签名连接可启用授予提示。Native Host 在安装、替换或撤销实际生效后通知订阅者。提示通过现有连接写入队列交付，独立于发起页的原生回执。 [原生授予接线](src/harness/native-host.ts) · [编译产物验收](../../packages/harness/storage/tests/acceptance/verify-native-host-product.ts)

同一条签名连接有两个订阅名额，可同时监听授予变更，并通过 `thread/subscribe` 按游标读取一条当前 Profile 的专用工作区只读根 Thread。两类订阅可以任意顺序启用。普通 Thread 返回 `PERMISSION_DENIED`，跨 Profile Thread 返回 `STALE_RESOURCE`，订阅第二条专用 Thread 返回 `HOST_UNAVAILABLE`。撤权后仍可读取原执行状态，文件正文继续通过带原授予校验的 `workspace/read/result` 交付。 [专用入口](src/harness/native-workspace-task.ts) · [产品装配](src/harness/native-product-bootstrap.ts)

签名扩展由用户点击发起 `chrome.browserOS.revokeHarnessWorkspace(workspaceId)`，Chromium 将撤销绑定到原 Profile、Host 代和授予 ID。已撤销的授予无法提交新任务或读取旧结果，已接纳的原 Turn 和幂等回执仍可查询。正在退出的文件读继续由原 Host 持有。 [原 Host 授予管理](src/harness/native-workspace.ts) · [签名扩展探针](../../packages/harness/storage/tests/acceptance/native-extension-page.ts)

- 2026-12-05 真实 Chromium 签名扩展重载后换票恢复当前授予，并通过正式卡片撤权。原预览随后返回失效，原接纳回执仍可查询。 [页面验收](../../packages/harness/storage/tests/acceptance/verify-chromium-native-ipc.ts)

- 2026-12-05 编译产品验收验证跨 Profile 拒绝、有效授予下的原预览和撤权拒绝。随附签名扩展在真实 Windows 目录选择器下提交读取、查看预览并换票重复查询。 [编译与签名扩展验收](../../packages/harness/storage/tests/acceptance/verify-native-host-product.ts)

可信进程内装配使用 `@browseros/server/harness/native-product` 的 `createNativeProductOptions()`，将结果交给 `runNativeHost()`。通过 `onWorkspaceTaskReady` 取得本次 Host 的固定读取入口。调用方用 `createThread()` 创建专用根 Thread，再以 `start({ threadId, clientRequestId, workspaceId, path })` 启动一次 `workspace_read_text`。路径是所授予工作区内的相对路径。用 `readTurn()` 查看原 Turn 状态，或用 `interruptTurn()` 中断该次执行。工具正文保存在原 SQLite 工具账本。产品 WebSocket 继续提供已授权的线程读取。 [可信入口](src/harness/native-workspace-task.ts) · [产品装配](src/harness/native-product-bootstrap.ts)

产品选项在 Boot 保留 `native-workspace-read` 作为固定根 ToolTask。可信装配可以显式添加 Profile 的 Preset、模型目录、委派策略和私有 Browser Gateway，沿用同一 ScopeRegistry、Executor 和 SQLite owner。产品入口默认提供工作区 ToolTask，Browser 路径需要独立配置与当前 Tab 授予。 [产品装配](src/harness/native-product-bootstrap.ts) · [Boot Preset](../../packages/harness/boot/README.md#preset-与-agent-定义)

可信进程内调用方可用 `createNativeProductOptions(launch, browserOptions)` 为启动绑定的 Profile 装配一个精确 Provider 和模型版本。选项接收私有凭据引用、凭据来源和可信 token 计量器。Context 在上界未知时于网络派发前停止。工厂返回原私有 Browser Gateway 选项，调用方可在当前 Tab 授予生效后借用已就绪服务。Orchestrator 提交的委派仍须经原审批，Browser 子 Turn 使用原父预算账户和自己的只读 Tab 作用域。产品签名连接沿用原工作区入口。 [Browser 装配](src/harness/native-product-browser.ts) · [产品工厂](src/harness/native-product-bootstrap.ts)

对确认使用指定词表和模板的 `DeepSeek-V4.1-Flash-1017` 文本部署，使用 `createDeepSeekV41FlashInputEstimator` 作为 `browserOptions.estimateTokens`，传入与该 Provider 配置一致的模型和适配器版本。 [Models 计量契约](../../packages/harness/models/README.md#固定-deepseek-文本输入计量)

<a id="native-product-experts"></a>

#### 在指定 Profile 的侧栏展示 A2A 专家

受信启动方在 Chromium 启动前配置进程环境。正式 exe 关闭了本地 `.env` 和 `bunfig.toml` 自动加载。单次配置只对应一个普通 Profile。首次启动后，用原 Profile 的 `Preferences` 中 `browseros.harness_native_profile_id` 作为 `profileId`，本地 `subjectId` 为 `local:` 加同一 ID。下面的示例需要替换两处 ID、Card 和服务地址。不要修改浏览器的身份记录。

| 环境变量 | 取值 |
| --- | --- |
| `HARNESS_NATIVE_EXPERTS` | `1` 显式启用。缺省或 `0` 关闭，跳过配置、凭据和发现。 |
| `HARNESS_NATIVE_EXPERT_CONFIG` | 下方 JSON，以 UTF-8 计最多 32 KiB。`experts` 与 `candidates` 合计 1 至 16 名专家，跨两组 ID 唯一。可另列最多 16 项 `successors`，仅限候选的后继配置。每名专家允许 1 至 8 个精确 HTTPS 接口。修改配置时更新 `configRevision`。 |
| `HARNESS_NATIVE_EXPERT_PRIVATE_HOSTS` | 可选 JSON 数组，最多 128 项精确主机、IP 或 CIDR。默认不授权私网。Card 和接口 URL 都不能扩大这一范围。 |
| `HARNESS_NATIVE_EXPERT_TOKEN_<名称>` | 仅 Bearer 发现需要。用受信环境注入令牌，名称后缀为 1 至 64 位大写字母、数字或下划线。JSON 只填引用名。 |

```json
{
  "profileBinding": {
    "profileId": "00000000-0000-4000-8000-000000000001",
    "subjectId": "local:00000000-0000-4000-8000-000000000001"
  },
  "experts": [
    {
      "expertId": "reports",
      "configRevision": "v1",
      "cardUrl": "https://reports.example/.well-known/agent-card.json",
      "endpoints": ["https://reports.example/tasks"],
      "authentication": "bearer",
      "credentialRef": "HARNESS_NATIVE_EXPERT_TOKEN_REPORTS"
    }
  ],
  "candidates": [
    {
      "expertId": "support",
      "configRevision": "v2",
      "cardUrl": "https://support.example/.well-known/agent-card.json",
      "endpoints": ["https://support.example/tasks"],
      "authentication": "none"
    }
  ],
  "successors": [
    {
      "expertId": "support",
      "fromConfigRevision": "v2",
      "configRevision": "v3",
      "cardUrl": "https://support-v3.example/.well-known/agent-card.json",
      "endpoints": ["https://support-v3.example/tasks"],
      "authentication": "bearer",
      "credentialRef": "HARNESS_NATIVE_EXPERT_TOKEN_SUPPORT_V3"
    }
  ]
}
```

无需认证时设置 `"authentication": "none"` 并删除 `credentialRef`。`expertId` 允许 1 至 64 位 ASCII 字母、数字、下划线或连字符。`configRevision` 最多 128 位，另允许点号。地址不得含用户信息、查询或片段。Card 必须声明至少一个与批准端点匹配的 A2A 1.0 接口，支持 `JSONRPC` 和 `HTTP+JSON`。每张 Card 最多 256 KiB，整批发现期限为 12 秒。

私网目标单独批准，不导入旧设置、任意请求头或模型密钥。配置错误仅停用本次专家发现，身份不符时跳过发现。更改可信启动清单后重新启动对应的 Chromium 和 Host。

[配置读取](src/harness/native-product-expert-config.ts)在 Boot 前捕获允许的环境值。[私有管道](src/harness/native-stdio.ts)核对身份、协商签名连接能力并写完握手回执后，[专家装配](src/harness/native-product-experts.ts)在后台自动发现一次。整批通过后才发布。发现期间或失败时仍可用内置入口。展开「智能体与专家」或点击「刷新」读取已发布快照，不会重试发现。选择专家可查看说明和技能。只有以下额外授权通过后才显示任务输入框。

<a id="native-expert-text"></a>

#### 允许某个版本接收单次文本任务

默认不发送。先按上节配置 `HARNESS_NATIVE_EXPERTS=1` 和同一 Profile 的目录。要允许示例中的 `reports` 接收任务，向 `HARNESS_NATIVE_EXPERT_CONFIG` 的顶层添加下列字段，保留原有 `profileBinding` 和专家清单。

```json
{
  "taskGrants": [
    {
      "expertId": "reports",
      "configRevision": "v1",
      "authentication": "bearer",
      "credentialRef": "HARNESS_NATIVE_EXPERT_TASK_TOKEN_REPORTS"
    }
  ]
}
```

- 受信启动方单独注入 `HARNESS_NATIVE_EXPERT_TASK_TOKEN_REPORTS`。发送凭据名只接受 `HARNESS_NATIVE_EXPERT_TASK_TOKEN_` 加 1 至 64 位大写字母、数字或下划线。免认证路由使用 `"authentication": "none"` 并省略 `credentialRef`。发现和发送的凭据按用途解析，不能互相替代。
- [启动校验](src/harness/native-product-expert-config.ts)要求每项精确匹配预置、候选或可信后继的 ID、配置版本和认证方式。重复、未知或缺凭据使本次专家配置不可用。换版不继承旧授权。实际发送还必须已注册、启用且已发布可用的 A2A 1.0 JSONRPC 路由。私网、DNS、端点和凭据检查沿用原策略。
- 已启用 Browser Preset 时共用受信模型部署。仅启用专家任务时设置 `HARNESS_NATIVE_EXPERT_MODEL_PRESET=1`，并注入 `HARNESS_NATIVE_EXPERT_MODEL_BASE_URL`、`HARNESS_NATIVE_EXPERT_MODEL_PROMPT_REVISION`、`HARNESS_NATIVE_EXPERT_MODEL_API_KEY`。地址、固定模板版本和密钥要求与下文 Browser Preset 相同。独立模型未配置或无效时仍可浏览目录，不会启用页面授权。

[启动装配](src/harness/native-product-bootstrap.ts)只向兑换一次性票据的连接提供 `expert/turn/*`，按 `native-expert-send` 独立核权。`agent/list` 的 `expertTextTasks` 只提示入口可用。未启用任务时保持旧的目录响应。启用任务前应部署本片的签名扩展，旧客户端的严格目录校验会拒绝新增字段。[专用根任务](src/harness/native-product-expert-turn.ts)限一次模型尝试和一次 `call_expert_agent`，根任务期限 120 秒，工具期限 90 秒。模型先读取原文，审批一次通过后才能把同一原文交给所选专家。拒绝、参数改写、多条提议、失效版本均不能外发。Browser 和工作区工具权限不变。

[首次回执](../../packages/harness/boot/src/factories/expert-turn-evidence.ts)只公开有界的外部文本或本地任务句柄和首次状态。断开后只核对原请求，外部是否收到仍不确定时不得自动补发。停止只针对本地 Turn。 [签名验收](../../packages/harness/storage/tests/acceptance/sidebar-expert-turn.ts)

<a id="native-expert-task-read"></a>

#### 允许按原任务显式查询进度

查询默认关闭。需要让用户在侧栏刷新上例任务时，在同一个 `HARNESS_NATIVE_EXPERT_CONFIG` 顶层保留 `taskGrants` 并增加以下字段。

```json
{
  "taskReadGrants": [
    {
      "expertId": "reports",
      "configRevision": "v1",
      "authentication": "bearer",
      "credentialRef": "HARNESS_NATIVE_EXPERT_READ_TOKEN_REPORTS"
    }
  ]
}
```

启动方另行注入 `HARNESS_NATIVE_EXPERT_READ_TOKEN_REPORTS`。Bearer 引用名以 `HARNESS_NATIVE_EXPERT_READ_TOKEN_` 开头，后缀限 1 至 64 位大写字母、数字或下划线。免认证专家使用 `"authentication": "none"` 并省略 `credentialRef`。每条查询授权都要唯一匹配发送授权的专家、配置版本和认证方式。缺少查询授权时仍可查看首次回执。重复、跨版本或缺凭据的配置无法启用。修改受信配置后重启对应的 Chromium 和 Host，旧代会话不复用。

[查询策略](src/harness/native-product-expert-task.ts)只把 `native-expert-task-read` 授给原 Profile 的签名连接和已绑定的只读执行。`expert/task/read` 只取本地快照。`expert/task/refresh` 核对原版本、批准一次、首次 Task 和上次接纳序号，接纳一个限时 10 秒、无模型、至多调用一次 `get_expert_task` 的 ToolTask。沿用原 JSONRPC 路由、租户、网络策略及 `a2a-task-read` 专用凭据。该权限不提供远端取消。首次回执、最新观察、查询执行状态分别核实。可用 `bun run verify:harness:native:windows "<chrome.exe>" "<签名扩展 ID>" --expert-turn` 验证两页同步与重挂。

<a id="native-expert-task-cancel"></a>

#### 允许用户显式取消原远端任务

取消默认关闭。先部署支持取消快照的签名扩展，再在同一个 `HARNESS_NATIVE_EXPERT_CONFIG` 顶层保留原 `taskGrants` 并按需加入以下字段。修改后重启对应 Chromium 和 Host，权限只对当前 Host 代有效。

```json
{
  "taskCancelGrants": [
    {
      "expertId": "reports",
      "configRevision": "v1",
      "authentication": "bearer",
      "credentialRef": "HARNESS_NATIVE_EXPERT_CANCEL_TOKEN_REPORTS"
    }
  ]
}
```

启动方单独注入 `HARNESS_NATIVE_EXPERT_CANCEL_TOKEN_REPORTS`。Bearer 引用前缀为 `HARNESS_NATIVE_EXPERT_CANCEL_TOKEN_`，后缀为 1 至 64 位大写字母、数字或下划线。免认证专家使用 `"authentication": "none"`，省略凭据。每项必须唯一匹配原发送授权的专家、配置版本和认证方式。发现、发送和查询都不授予取消。可单独启用取消，若需 GetTask 核实远端终态还要配置 `taskReadGrants`。旧客户端严格校验开启后的新增快照字段会失败。

[取消策略](src/harness/native-product-expert-task.ts)只允许签名控制器经 `native-expert-task-cancel` 申请一次管理执行，权限范围为原 Profile、主体和已批准原任务。风险确认后仍需原工具审批。只有 `cancel_expert_task` 可按 `a2a-task-cancel` 取凭据，沿用原专家版本、网络策略、JSONRPC 路由、租户及 Task 与 Context 绑定。管理执行最长 120 秒，取消工具最长 90 秒，无模型、工作区或委派，查询工具仍限 10 秒。原模型工具集仅含 `call_expert_agent`。接纳、决定、取消调用结算与远端终态各自核验。丢失回执或断线只读本地快照。 [双页验收](../../packages/harness/storage/tests/acceptance/sidebar-expert-turn.ts)

[签名目录观察](src/harness/native-agent-list.ts)复用 `authorizeAgentList`，核对 Host 代次、启动 Profile 和主体。读取状态与登记回调在同一个同步步骤完成。启用发现时只有整批 `catalog.refresh` 返回才可报告成功，首批失败保留版本 0，后续失败保留上一次成功的版本。未启用的 Profile 收到 `inactive`。若可信装配已直接发布目录，则返回其实际版本。观察不触发发现，也不向客户端提供远端错误、凭据或 Card。关闭侧栏仅释放本次观察，私有管道 EOF 才中止本代发现。产品仍允许两条连接，每条最多两项订阅。

[显式重新发现](src/harness/native-expert-refresh.ts)只接受签名连接提供的 `afterDiscoveryId`。目录读取、请求新批次、实际发布分别使用 `native-expert-directory`、`native-expert-refresh`、`native-expert-discovery`。Core 单独解析写授权。Host 在发起实际 I/O 前核对同一启动身份与策略版本，只使用启动时捕获的专家、网络策略和凭据来源。无法用此操作新增专家、修改配置、注册模型工具或发起任务。

[批次管理](src/harness/native-product-experts.ts)在异步发现前同步占用当前前驱。并发请求和直接前驱的迟到重发返回同一回执，发现中不能再次请求刷新，更旧的前驱返回 `STALE_RESOURCE`。`agent/discovery/watch` 只读本代当前批次，发现中返回一次结束提示。每批独立授予、解析并撤销发现凭据。整批校验通过后原子发布，内容未变时版本不变。批次结束或失败后才能显式发起下一批。显式重新发现只在内存保留当前批次和直接前驱。注册回执单独持久化，目录内容在每代重新验证。

#### 注册候选专家

[启动清单](src/harness/native-product-expert-config.ts)中 `experts` 为预置专家，`candidates` 为受信启动方允许用户选择的专家。两组可单独提供。旧清单继续生效。首次启动会预检全部路由与所需的凭据引用，实际发现只对已启用的预置和已注册条目发包。只有候选时，首次启动可发布空目录。

在「设置 → 工具与技能 → 专业智能体 → 注册」中选择候选，核对 ID 与版本，点击「验证并注册」。[签名入口](src/harness/native-expert-registration.ts)分别核验目录、候选和原回执读取权限，写入还要注册及发现授权。客户端没有传入 URL、密钥、Card、Profile 或模型工具权限的字段。[注册管理](src/harness/native-product-expert-registration.ts)在异步读取之前占用批次，合并同一原请求，拒绝同键不同目标和过期前驱。与启停、显式重新发现互斥。

[目录装配](src/harness/native-product-experts.ts)将所选候选加入当前启用集合，通过既有网络策略、按用途授予的发现凭据和 A2A Card 校验，再提交[注册记录](../../packages/harness/storage/src/migrations/0025-expert-registrations.sql)并原子换版。验证失败保留旧版，不写入注册记录。客户端断线不取消已接纳的请求。提交状态不明时只查原键，仍无法确定时在本代隔离该候选。回执说明已提交，最新可用状态由 `agent/list` 确认。

Host 重启先恢复注册再恢复启停。注册须同时匹配 Profile、主体、专家 ID、配置版本、可信路由与认证引用的摘要。密钥轮换可沿用原引用。需更换端点或引用时，在可信清单中声明新版本，并由用户确认切换。撤去启动授权的条目不参与发现，原记录不授予访问权。

#### 移除运行时注册

[签名移除入口](src/harness/native-expert-unregistration.ts)核验已授权目录、启停设置、运行时列表、原回执和移除写入范围。仅启动清单授权且已经注册的候选可移除，不允许用预置配置或其他 Profile 的回执替代。[Host 控制器](src/harness/native-product-expert-unregistration.ts)在首次异步操作前占用原批次，复核原注册 ID、配置版本及摘要、启停版本、请求和批次。同键同参共享结果，冲突拒绝。与注册、启停及重新发现共用互斥检查。

[SQLite 迁移 26](../../packages/harness/storage/src/migrations/0026-expert-unregistrations.sql)归档原注册及移除证明，同事务清除活动行和相应设置。提交后调用 `ExpertCatalog.withdraw`，用回执的新批次撤下条目并阻止在途发现回填。移除没有远端调用。提交结果未知时只按原键回读，不能核实则隔离该代直至重启。重新注册按新请求校验 Card，启停从默认版本开始。原审批、任务、诊断和历史回执保持原归属。

#### 切换已注册专家的配置

[可信启动清单](src/harness/native-product-expert-config.ts)的可选 `successors` 数组声明后继配置。上例允许 `support` 注册 v2 后经确认切换到 v3。部署时先将新路由和凭据引用加入可信启动环境，再重启 Chromium 和 Host 加载清单。已加载的直接后继可在运行时切换，无需重启。未声明后继时保留原有操作。

- 每项提供与候选一致的完整路由和认证声明，另给出 `fromConfigRevision`。最多 16 项后继，按专家 ID 从 `candidates` 的初始版本起连接。声明可乱序，拒绝预置项、重复版本、分支、环和不可达节点。原配置和中间版本须保留，以便重启时逐项核验。所有地址、私网许可、凭据引用及配置大小仍按原启动约束校验。
- [签名服务](src/harness/native-expert-config-change.ts)分别授权后继查询、原请求回读和写入。写入还需重新发现权限。客户端只提交原注册 ID、专家 ID、原版本、目标版本、启停修订、前驱批次和请求键。只有已启用的原注册可换版。禁用项必须先显式启用，不会为换版自动联网。
- [Host 控制器](src/harness/native-product-expert-config-change.ts)与注册、移除、启停及重新发现互斥。相同请求共享结果。以目标配置替换完整启用集合中的原行，经原网络策略、按用途取凭据和 Agent Card 验证后才提交[回执](../../packages/harness/storage/src/migrations/0027-expert-config-changes.sql)。注册身份和启停修订保留。失败不发布部分结果。提交不明时只查原请求，双端摘要或后继批次无法核实时隔离该项直至重启。
- 重启时从原注册按顺序验证所有已提交版本，只对启用的有效末端发起发现。缺失或更改链上任一受信配置时隔离该项，禁止回退旧地址。移除后重新注册从可信初始版本开始。历史回执不能让旧请求改投新端点。

#### 管理当前 Profile 的专家

在「智能体与专家 → 管理专家」中可以禁用或重新启用预置和已注册的条目。只有当前签名主体才能[读取或更改启停设置](src/harness/native-expert-settings.ts)。目录读取之外，读写分别要求 `native-expert-settings-read` 和 `native-expert-settings-write`，重新启用另需重新发现许可。启停操作不能修改地址、认证方式、私网许可或注册候选。更换原始配置时应为该专家指定新的 `configRevision`。

[Host 设置](src/harness/native-product-expert-settings.ts)从本代持有的 [SQLite](../../packages/harness/storage/src/migrations/0024-expert-settings.sql) 恢复精确匹配的 Profile、主体、专家 ID 和配置版本。未设置时默认启用。启动预检仍校验完整可信清单和所需凭据。实际发现跳过已禁用条目，不为其发放发现凭据或进行网络访问。换版采用新键，切回原键会恢复该键最后的设置。

命令绑定原配置、行版本、前驱批次和目标状态。相同在途请求合并，仍在直接后继批次时相同重发可核对原回执。冲突返回 `STALE_RESOURCE`。事务只做比较写入，提交结果未知时只读原行。若无法核对，停用本代目录以阻断旧授权，下一代从数据库恢复。面板断开不撤销 Host 已接纳的设置。

禁用可中断在途发现，提交后撤下原条目并保留其他已验证版本，原任务的审批、取消和结算仍按原执行处理。重新启用先持久化意图，再按当前全部启用项重新校验。整批通过后原子发布，重新加入的条目获得新版本。发现失败时显示已启用但暂不可用，可使用「重试发现」。

按[正式产品验收](../../packages/harness/storage/README.md#native-product-experts)运行 `--expert-directory` 和 `--startup-profile`，分别检查正式产物、签名侧栏和 Chromium 实际生成的 Profile 身份。

#### 显式启用固定模型 Browser Preset

独立产品入口默认启用工作区模式。受信启动方可在 Chromium 进程环境中设置以下变量，由 Chromium 启动的单 Profile Host 读取。

| 变量 | 值 |
| --- | --- |
| `HARNESS_NATIVE_BROWSER_PRESET` | `1` 启用。缺省或 `0` 使用工作区模式。 |
| `HARNESS_NATIVE_BROWSER_BASE_URL` | 受信固定部署的 Chat Completions 基础地址，例如 `https://provider.example/v1`。适配器追加 `/chat/completions`，支持 HTTPS 及本机环回 HTTP。 |
| `HARNESS_NATIVE_BROWSER_PROMPT_REVISION` | `08c8657f02291e11b6f6b63e0e16014f8e748518`。设置此值表示已核对服务端使用同一模板、词表和消息封装。 |
| `HARNESS_NATIVE_BROWSER_API_KEY` | 从受信启动环境注入部署凭据。Host 通过原凭据来源按引用捕获。 |

启动方需在 Chromium 启动前注入环境。编译产物关闭 `.env` 和 `bunfig.toml` 自动加载。启用后配置缺失或无效时，Host 在获取 SQLite writer 前退出，启动错误写入 stderr。Provider 版本随规范化端点变化。Gateway 仍需同一 Profile 的当前 Tab 授予，并与工作区共用一个 SQLite owner。授予仅建立快照能力，当前签名设置页仍提供工作区入口。 [固定启动配置](src/harness/native-product-browser-config.ts) · [正式产物验收](../../packages/harness/storage/tests/acceptance/verify-native-host-product.ts)

内置签名扩展可凭用户手势调用 `chrome.browserOS.grantHarnessBrowserSnapshot(tabId, callback)`。Chromium 按启动绑定的普通 Profile 定位实际窗口中的 HTTP(S) Tab，固定当前主文档和 30 秒期限。Host 通过同一私有管道确认登记。扩展只取得不透明授予 UUID 和到期时间。回执前原文档失效、超时或 Host 退出时，原授予撤回。签发授予只建立快照能力。 [Host 回执接线](src/harness/native-stdio.ts) · [Chromium API 补丁](../../../browseros/chromium_patches/chrome/browser/extensions/api/browser_os/browser_os_api.cc)

固定模型 Browser Preset 启用后，Native Host 可在就绪时向可信调用方交付 `NativeBrowserTurn`。调用方创建专用 Orchestrator 根 Thread，再提交 `threadId`、`clientRequestId`、文本和原 `grantId`。参数中的原授予绑定当前 Profile 的原 Tab 与主文档，模型、预算和审批使用启动时的可信装配。相同请求重试返回 SQLite 中原 `created` 凭据。入口由 Host 内部持有。 [可信入口](src/harness/native-browser-turn.ts) · [双装配联调](../../packages/harness/storage/tests/integration/native-browser-turn-admission-sqlite.test.ts)

成功兑换一次性签名票的连接可调用 `browser/turn/thread/create` 和 `browser/turn/start`。Native Host 在 Boot 就绪后绑定该入口，使用启动绑定的 Profile 和主体转交原接纳事务。同键重送仍按原请求幂等处理。 [签名连接接线](src/harness/native-control-plane.ts) · [WebSocket 升级](src/harness/websocket.ts)

网页摘要结果未确认时，扩展换票后只调用 `browser/turn/admission` 核对原接纳。当前 Host 按已认证的 Profile、主体与原请求查证。撤销原授予后可读原回执，查空不会创建新 Turn。未绑定 Browser 能力或未换票的连接没有此入口。 [签名控制](src/harness/native-browser-turn.ts) · [产品装配](src/harness/native-product-bootstrap.ts)

同一签名入口支持 `browser/turn/interrupt`。连接只可提交原根 `threadId`、`turnId` 和 `acceptedSeq`。就绪的 Host 复查原网页任务归属，再由 Core 核验写权限并沿原委派关系停止子任务。导航撤销文档授予后仍可停止原任务。取消成功响应可能仅为 `cancelling`，最终状态通过原任务查询取得。 [签名入口](src/harness/native-browser-turn.ts) · [归属校验](../../packages/harness/boot/src/factories/browser-turn-interrupt.ts)

签名 Browser 入口以 `approval/respond` 记录对原委派的批准或拒绝。首次决定沿用原 Tab 授予复核，同决定返回原 SQLite 回执。原页面可换票只读核对决定与记录序号。 [可信入口](src/harness/native-browser-turn.ts) · [审批答复工厂](../../packages/harness/boot/src/factories/browser-turn-approval-response.ts)

[签名 Browser 控制器](src/harness/native-browser-turn.ts)提供 `browser/turn/delegation/read`。仅在[产品装配](src/harness/native-product-bootstrap.ts)启用 Browser 且原 Host 就绪时，以固定内部主体申请原根只读权限。普通连接没有这项权限。原文档撤权后仍可在同一 Host 代查已提交的历史状态。读取不调用 Chromium、不签发授予，也不批准、取消或重派子任务。

[根执行详情](../../packages/harness/storage/tests/acceptance/sidebar-thread-delegation.ts)借用原面板连接上的 `browser/turn/delegation/read`。历史根状态和委派证据分别核验，只有专用读返回的白名单字段进入详情。无需授予子会话或 AX 正文读取权限。

原生会话允许原根委派观察显式申请可释放实例。`browser/turn/delegation/unwatch` 只能在原签名连接精确归还该实例，不进入 Core 执行业务，也不开放子线程。仍限制两条连接、每连接两个订阅。

签名页按 Thread 与水位申请 `thread/turn/locate`。`native-root-locator:` 只授权该根和该上界的一条原接纳引用。执行状态、Browser 归属及摘要仍各自授权。摘要来自原根已持久化的助手 Item，未重新读取网页。

原生历史工作区读取继续使用正式 Host 的 `turn/read`、`workspace/read/result` 和 `turn/interrupt`。运行归属与结果授权分开核对。结果由原派发账本和同代 NTFS 授予校验，写出前仍检查授予。`workspace/read/grant/watch` 支持获取单次观察标识，`workspace/read/grant/unwatch` 在本连接按实例归还第二名额。没有增加连接、文件或停止权限。

[正式产品入口](src/harness/native-product-bootstrap.ts) 对 `expert/turn/watch` 只授权签名连接的本地读取。Boot 同时检查 `thread/turn/read`、原专家接纳和 `expert/turn/read`。管理结果按原 `expert/task/read` 权限读取。`expert/turn/unwatch` 在连接内核对原目标和实例。历史面板不获得发送、查询、取消或审批的额外权限，模型工具表不变。

同一签名控制器为 `browser/turn/delegation/watch` 单独申请原根读权限，复用[委派证据与提交监听](../../packages/harness/boot/src/factories/browser-turn-delegation.ts)。连接最多两条，每条两个订阅名额。原生会话面板使用一个名额观察目录或历史，另一个按展开的执行借给 Browser 委派、工作区授予或原专家任务。不同业务共用同一个容量计数。观察只发变化提示，不暴露子线程、审批和 AX 输出。重新连接须经 Chromium 再次取票。原生私有 IPC、任务执行及结算路径保持不变。[连接分派与释放](../../packages/harness/app-server/src/server.ts)

签名 Browser 入口以 `browser/turn/result/read` 读取原根 Turn 已提交的网页摘要。产品装配的独立正文权限绑定原 Profile、主体和 Host 代，原 Tab 授予用于快照执行。该读入口由就绪 Host 借出。 [可信入口](src/harness/native-browser-turn.ts) · [产品授权](src/harness/native-product-bootstrap.ts)

- 2026-12-05 Windows 产品装配启用单次工作区只读 ToolTask。原授权、文件句柄和 SQLite 写入资格由同一 Host 管理。已有非终态 Turn 时沿用产品启动拒绝和原记录保留。可使用 `bun run verify:harness:native:windows --stdio-only <签名扩展ID>` 验证编译入口、私有握手和 writer 交接。 [双装配联调](../../packages/harness/storage/tests/integration/native-workspace-tool-task-sqlite.test.ts)

成功兑换 Chromium 一次性连接票的产品 WebSocket 才取得固定 ToolTask 入口。用 `workspace/read/thread/create` 创建专用 Thread，用 `workspace/read/start` 提交相对路径，沿用 `turn/read` 和 `turn/interrupt` 查询和取消原 Turn。连接断开只释放 RPC 等待。新连接可凭原 Thread、请求键、授予和路径调用 `workspace/read/admission`，只读取已提交的接纳凭据。工具正文仍保存在原 SQLite 工具账本。 [WebSocket 门禁](src/harness/websocket.ts) · [固定工具入口](src/harness/native-workspace-task.ts)

同一代签名扩展重开设置页后，用已确认的原 Thread 与 Turn 通过 `turn/read` 接续状态。查询沿用专用工作区 Thread 的归属校验，原授予撤回后仍可查看任务结算。显式 `turn/interrupt` 继续绑定原 Turn。 [固定任务入口](src/harness/native-workspace-task.ts) · [SQLite 联调](../../packages/harness/storage/tests/integration/native-workspace-tool-task-sqlite.test.ts)

- 2026-12-05 编译产品验收通过私有授予、正式 Client 换票与接纳回执重查、跨 Profile 和非工作区 Thread 拒绝，以及 EOF 后端口和 SQLite writer 接管。重链 Chromium 与随附签名扩展已通过真实目录选择、读取、重连与退出。使用 `bun run verify:harness:native:windows <chrome.exe> <签名扩展ID> --workspace` 可复跑交互选择器。 [编译产品验收](../../packages/harness/storage/tests/acceptance/verify-native-host-product.ts)
- 2026-12-05 增加签名扩展原接纳回执核对入口。该入口借用就绪 Boot 的只读查询，授权限于原主体和专用 Thread，工作区撤权后仍可核对已提交回执。 [产品绑定](src/harness/native-product-bootstrap.ts) · [查询工厂](../../packages/harness/boot/src/factories/workspace-read-admission.ts)

- 2026-12-07 双装配联调在一次 Native Host 生命周期内，以原产品工作区入口读取 NTFS 文件，再经可信 Harness 入口审批 Browser 委派。Gateway 测试对端按原 `invocationId` 回送进入及退出证据。 [混合联调](../../packages/harness/storage/tests/integration/native-workspace-browser-coexistence-sqlite.test.ts)

- 2026-12-07 Windows 单 Profile 产品工厂支持可选 Browser Preset 装配，沿用原 Native Loop 和 DeepSeek 适配器。同一可信装配通过真实 Chromium 与本地 Provider SSE 验收，独立产品入口默认使用工作区模式。 [编译探针](../../packages/harness/storage/tests/acceptance/compiled-native-ipc.ts)
- 2026-12-07 Windows 独立产品入口支持按可信启动环境显式启用固定模型 Browser Preset。正式 exe 与 Chromium 协商 Gateway 的同时保留签名连接与工作区能力，EOF 后原 writer 可交接。 [正式入口](src/harness/native-product-entry.ts) · [真实 Chromium 验收](../../packages/harness/storage/tests/acceptance/verify-native-host-product.ts)
- 2026-12-07 签名扩展发起的单 Tab 只读授予使用原私有 Gateway 的登记回执。 [授予接线](src/harness/native-stdio.ts)
- 2026-12-07 可信 Native Host 可按原 Tab 授予接纳固定 Browser Turn，沿用原 Core 接纳及同键回执。 [可信入口](src/harness/native-browser-turn.ts)
- 2026-12-07 Windows 签名 Harness 连接可提交固定 Browser Turn 并取得原接纳回执。 [双装配联调](../../packages/harness/storage/tests/integration/native-browser-turn-control-sqlite.test.ts)
- 2026-12-08 签名连接可按原 Browser Turn 查询当前待决委派。Native Host 用原 Profile、主体和 Host 代访问同一 Boot 读服务，普通连接无该入口。 [可信入口](src/harness/native-browser-turn.ts)
- 2026-12-08 签名 Browser 连接可对原委派提交一次性批准，返回 SQLite 中的原审批回执。Host 只将其绑定的主体和当前产品审批入口交给签名连接。 [可信入口](src/harness/native-browser-turn.ts)
- 2026-12-08 签名 Browser 连接可只读核对原审批回执。就绪 Host 按当前 Profile、主体、Host 代和原审批身份借出读取范围。 [可信入口](src/harness/native-browser-turn.ts)
- 2026-12-08 签名 Browser 连接可显式拒绝原委派。编译产品验收覆盖真实设置页直接取得回执，以及丢回执并导航后只读核对。 [产品验收](../../packages/harness/storage/tests/acceptance/verify-native-host-product.ts)
- 2026-12-08 签名 Browser 连接可读取原网页摘要。产品验收核对原根 Item，重复查回及导航后读取。 [产品验收](../../packages/harness/storage/tests/acceptance/verify-native-host-product.ts)
- 2026-12-08 Windows Chromium 使用 `--harness-native-host=<绝对路径>` 与 `--harness-native-browser-gateway` 显式启用产品入口。从 Chromium 启动结果取得一个普通 Profile，并在本地偏好保存其主体 UUID。该 Profile 的数据库位于 `.browseros/harness-native.sqlite`。签名设置页沿用原取票、Tab 授予和摘要入口。访客、无痕或尚未选定 Profile 的启动不会启动此 Host。 [Chromium 启动补丁](../../../browseros/chromium_patches/chrome/browser/chrome_browser_main.cc) · [产品验收](../../packages/harness/storage/tests/acceptance/verify-native-host-product.ts)
- 2026-12-08 Chromium 将 `browseros.harness_native_profile_id` 保留给原生主体初始化。通用扩展 `getPref` 和 `setPref` 对这个键返回偏好不可用，签名 Harness Client 仍通过原 `initialize` 获得本次绑定的主体。 [扩展 API 补丁](../../../browseros/chromium_patches/chrome/browser/extensions/api/browser_os/browser_os_api.cc) · [启动 Profile 验收](../../packages/harness/storage/tests/acceptance/verify-chromium-native-ipc.ts)
- 2026-12-08 Windows Native 启动模式按启动开关关闭旧 BrowserOS 服务的扩展端口发现与控制。旧 CDP、MCP、代理、HTTPS 代理、sidecar 端口及旧重启和远程 MCP 设置保存在 Local State，传统模式仍可使用。Native Host 启动失败或退出后仍适用相同门禁，Native 端点由原签名票发现。设置页发现失败时清空旧地址并关闭复制、编辑端口和重启。 [扩展 API 补丁](../../../browseros/chromium_patches/chrome/browser/extensions/api/browser_os/browser_os_api.cc) · [启动 Profile 验收](../../packages/harness/storage/tests/acceptance/verify-chromium-native-ipc.ts)
- 2026-12-08 Windows Native 模式在 Chromium 分派前关闭 BrowserOS 增加的 26 个 `Browser.*` 命令，覆盖 Tab、窗口、分组和两种目标映射。门禁沿用启动模式并对原请求返回 CDP 错误。传统模式继续处理这组命令，标准 DevTools 保留独立的调试边界。签名网页摘要继续使用私有 Gateway。 [DevTools 补丁](../../../browseros/chromium_patches/chrome/browser/devtools/chrome_devtools_session.cc) · [产品验收](../../packages/harness/storage/tests/acceptance/verify-chromium-native-ipc.ts)
- 2026-12-08 Windows Native 模式按启动开关跳过旧 `Bookmarks.*` 和 `History.*` 域的注册。浏览器根连接和 Tab 会话对这 10 个方法返回 CDP `MethodNotFound`，Host 启动失败时同样适用。传统模式继续使用原书签和历史处理器。 [DevTools 补丁](../../../browseros/chromium_patches/chrome/browser/devtools/chrome_devtools_session.cc) · [产品验收](../../packages/harness/storage/tests/acceptance/verify-chromium-native-ipc.ts)
- 2026-12-08 Windows Native 模式按启动开关省略 `TargetInfo` 中 BrowserOS 增加的 `tabId` 和 `windowId`。目标查询与通知共用这一映射门禁，Host 启动失败时同样适用。标准 DevTools 目标字段及操作继续可用，传统模式保留原 Tab 和窗口 ID。 [DevTools 补丁](../../../browseros/chromium_patches/chrome/browser/devtools/chrome_devtools_manager_delegate.cc) · [产品验收](../../packages/harness/storage/tests/acceptance/verify-chromium-native-ipc.ts)
- 2026-12-08 Windows Native 模式按启动开关跳过旧 `Python` 域注册。浏览器级 CDP 的执行、结果和终止方法返回 `MethodNotFound`，Host 启动失败时门禁同样适用。传统模式保留原受信浏览器级注册条件。使用含 Python 的 Windows x64 BrowserOS 构建运行 `bun run verify:harness:native:windows <chrome.exe> <签名扩展ID> --python-domain`，同一构建的传统模式作为阳性对照。 [DevTools 补丁](../../../browseros/chromium_patches/chrome/browser/devtools/chrome_devtools_session.cc) · [产品验收](../../packages/harness/storage/tests/acceptance/verify-native-host-product.ts)
- 2026-12-14 移除浏览器内置的取数服务、专用凭据和内置取数技能。传统模式的 `run_python` 继续使用 LPAC 执行用户安装的技能。旧取数技能文件保留在原处，其 ID 停止注册与执行。 [本机技能](../../docs/local-skills.md) · [Python 执行](../../../../docs/gensideai-run-python.md)
- 2026-12-17 为已兑换签名票的 Browser 连接接入原接纳只读查询，沿用固定主体和原请求约束。 [签名联调](../../packages/harness/storage/tests/integration/native-browser-turn-control-sqlite.test.ts)

- 2026-12-17 PR-16 第十三片接入签名网页摘要取消。验证普通连接、错误接纳和子任务目标被拒绝，原审批回执独立保留。 [Windows 签名验收](../../packages/harness/storage/README.md#browser-sidebar-cancel)

- 2026-12-19 PR-16 第十七片增加签名连接专用的 `agent/list`，沿用 Core 的只读范围和原目录授权。已验证[入口装配与身份校验](tests/harness/native-agent-list.test.ts)、[普通连接拒绝、撤权和换版](../../packages/harness/storage/tests/integration/native-control-plane-sqlite.test.ts)与[Windows 编译产物及原表单提交](../../packages/harness/storage/README.md#sidebar-agent-list)。

- 2026-12-19 PR-16 第十八片为正式 Host 增加[单 Profile 可选专家发现](#native-product-experts)。通过[可信配置](tests/harness/native-product-expert-config.test.ts)、[发现与权限隔离](tests/harness/native-product-experts.test.ts)、[双装配与退出交接](../../packages/harness/storage/tests/integration/native-product-experts-sqlite.test.ts)和真实签名侧栏验证。
- 2026-12-19 PR-16 第十九片增加 `agent/list/watch`。已验证[身份与未启用状态](tests/harness/native-agent-list.test.ts)、[整批发布、失败脱敏、回调隔离与 EOF 清除](tests/harness/native-product-experts.test.ts)和[签名扩展自动补读](../../packages/harness/storage/README.md#native-product-experts)。
- 2026-12-19 修复 Harness 的 7 处隐式返回及两处工厂声明导出问题。服务端类型检查、独立声明生成及 [Harness 测试](tests/harness) 30 项通过。
- 2026-12-21 PR-16 第四十六片 增加可选的第二条受信聊天路由，签名双面板运行参数为 `--chat-presets`。 [实施与验证](../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-chat-presets)

- 2026-12-21 PR-16 第四十七片 接入可信授权文件、签名目录与失效提示。 [实施与验证](../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-skill-directory)

- 2026-12-21 PR-16 第四十八片 复用固定 HTTPS 校验和 DNS 结果绑定，登记独立 MCP 发现授权。 [实施与验证](../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-mcp-inventory)

- 2026-12-21 PR-16 阶段 C 以 `--service-catalog` 复核混合授权、分别撤销与单页容量。

- 2026-12-21 PR-16 第五十片 接入编译 Host 的 `--jobs` 双页面和 SQLite 释放验收。 [实施与验证](../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-jobs)

- 2026-12-21 PR-16 第五十一片 增加工作流白名单、本地只读统计和执行时复权。 [实施与验证](../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-workflow)

- 2026-12-22 PR-16 阶段 F 补充同目录授权发现及宿主进程交接的复验说明。产品白名单和容量不变。

- 2026-12-22 PR-16 阶段 E 联合 区分未配置与指定清单无效，阻止受管展示绕回静态模式。 [验收记录](../../GensideAI_Native_Harness_PR16_Stage_E_Acceptance.md)

- 2026-12-22 PR-16 第五十五片 接入原生 `page_outline`，区分发现、执行与结果读取。 [实施与验证](../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-browser-page-outline)

- 2026-12-22 PR-16 第五十四片 为原生专家目录接入受管 Client 展示，绑定与专家执行分权。 [实施与验证](../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-client-plugins)

- 2026-12-22 PR-16 第五十三片 正式静态 Host 在原服务通道组装 Profile 插件清单。 [实施与验证](../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-host-plugins)

- 2026-12-21 PR-16 第五十二片 配置独立投影与导出范围，阻断 HTTP 旁路，沿用两连接上限。 [实施与验证](../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-diagnostics)

- 2026-12-21 PR-16 第四十九片 增加原执行配置查询并通过签名双面板与真实进程退出验收。 [实施与验证](../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-agent-execution)

- 2026-12-21 PR-16 第四十二片 [阶段 B](../../GensideAI_Native_Harness_PR16_Stage_B_Acceptance.md) 增加默认关闭的普通对话配置和签名专用控制，隔离独立模型凭据和零工具预算。
- 2026-12-21 PR-16 [阶段 A 联合验收](../../GensideAI_Native_Harness_PR16_Stage_A_Acceptance.md)分别标出正式编译 Host、受控工作区装配和解压 WXT 的验收范围。沿用签名票据、原策略、私有 IPC 版本及连接上限。
- 2026-12-20 PR-16 第三十七片 在原执行行核验父子执行、AX 调用与委派结算。双装配 SQLite 和签名双面板专项通过。
- 2026-12-20 PR-16 第三十八片 在目录或历史观察之外，按需使用本面板第二个名额观察原委派，收起后精确归还。应用协议 66 个请求、8 个通知。验证了旧 Host、两种装配、双面板反复换绑和断线补读。
- 2026-12-20 PR-16 第三十九片 从原生会话显式定位已离槽执行并核对网页摘要，已加载的助手正文只展示一次。定位、执行状态和原摘要独立授权。验证了 SQLite 连续任务、固定窗口、两页签名读取和重挂。
- 2026-12-21 PR-16 第四十片 在原生目录或历史执行行核对工作区原读取，受控预览和显式停止均借用本页连接。静态和 Cordis 验证历史与授予观察共存、原授予撤销和替换、跨连接退订隔离。Windows 双签名页验证原结算、空文件、取消防重和丢包恢复。
- 2026-12-21 PR-16 第四十一片 按原接纳定位历史专家任务，分别核验首次回执、最近的有效查询和取消结算，复用受信任的本地结果视图。验证静态与 Cordis、签名双面板、两个 Renderer、撤权与断线重挂。历史操作没有新增外发。
- 2026-12-20 PR-16 第三十四片向已兑换票据的连接提供原根执行状态。已验证[权限分离、目标和策略](tests/harness/native-thread-history.test.ts)及[双面板断线与结算恢复](../../packages/harness/storage/tests/acceptance/sidebar-thread-turn.ts)。
- 2026-12-20 PR-16 第三十三片仅向签名入口装配根会话目录观察。[独立授权和存储许可](tests/harness/native-thread-history.test.ts) · [双装配撤权](../../packages/harness/storage/tests/integration/native-workspace-tool-task-sqlite.test.ts)

- 2026-12-20 PR-16 第三十二片接入独立签名历史观察。[只读范围](tests/harness/native-thread-history.test.ts) · [双装配与普通凭据隔离](../../packages/harness/storage/tests/integration/native-workspace-tool-task-sqlite.test.ts)
- 2026-12-20 PR-16 第三十一片单独授权签名历史读取。[目标和范围](tests/harness/native-thread-history.test.ts) · [双窗口签名验收](../../packages/harness/storage/tests/acceptance/sidebar-thread-transcript.ts)
- 2026-12-20 PR-16 第三十片限定正式签名根会话目录。[双层核权](tests/harness/native-thread-list.test.ts) · [编译 Host 与双面板](../../packages/harness/storage/tests/acceptance/sidebar-thread-history.ts)
- 2026-12-20 PR-16 第二十八片增加[独立取消许可](#native-expert-task-cancel)与单次工具审批。[配置验证](tests/harness/native-product-expert-config.test.ts) · [双装配与撤权](../../packages/harness/storage/tests/integration/native-expert-cancel-sqlite.test.ts)
- 2026-12-20 PR-16 第二十七片增加[独立查询授权](#native-expert-task-read)，复用[已批准原任务与 SQLite 账本](../../packages/harness/storage/tests/integration/native-expert-task-sqlite.test.ts)。[启动校验](tests/harness/native-product-expert-config.test.ts)
- 2026-12-20 PR-16 第二十六片接入[独立执行授权](#native-expert-text)。通过[可信清单](tests/harness/native-product-expert-config.test.ts)、[模型选择](tests/harness/native-product-browser-config.test.ts)和[编译 Host 签名联调](../../packages/harness/storage/tests/acceptance/verify-native-host-product.ts)。
- 2026-12-20 PR-16 第二十五片增加签名技能明细。通过[双重授权、跨 Profile 与原主体检查](tests/harness/native-agent-list.test.ts)和[真实目录换版及撤下测试](../../packages/harness/storage/tests/integration/native-expert-skills-sqlite.test.ts)。
- 2026-12-20 PR-16 第二十四片增加可信后继及签名换版与重启恢复。通过[受信清单](tests/harness/native-product-expert-config.test.ts)、[授权](tests/harness/native-agent-list.test.ts)和[真实双装配](../../packages/harness/storage/tests/integration/native-expert-config-change-sqlite.test.ts)检查。

- 2026-12-19 PR-16 第二十三片增加[移除注册与归档](src/harness/native-product-expert-unregistration.ts)。通过[签名授权测试](tests/harness/native-agent-list.test.ts)、[回执故障注入](../../packages/harness/storage/tests/integration/expert-unregistration-commit-sqlite.test.ts)和真实 Chromium 重启验收。

- 2026-12-19 PR-16 第二十二片增加受信候选配置、签名注册、持久化与重启恢复。通过[配置拒绝项](tests/harness/native-product-expert-config.test.ts)、[独立授权](tests/harness/native-agent-list.test.ts)、[双装配与断线](../../packages/harness/storage/tests/integration/native-expert-registration-sqlite.test.ts)和[Windows 产品验收](../../packages/harness/storage/README.md#native-product-experts)。

- 2026-12-19 PR-16 第二十一片增加签名专家设置、按版本持久化与重启恢复。核对[独立授权](tests/harness/native-agent-list.test.ts)、[提交异常](../../packages/harness/storage/tests/integration/native-expert-settings-sqlite.test.ts)和[真实重启与双面板同步](../../packages/harness/storage/README.md#native-product-experts)。
- 2026-12-19 PR-16 第二十片在正式 Native Host 接入已授权专家的重新发现和批次核对。[授权与原子换版测试](tests/harness/native-product-experts.test.ts)覆盖双范围校验、相同前驱、部分失败和关闭。[真实签名验收](../../packages/harness/storage/README.md#native-product-experts)覆盖重试与恢复。
- 2026-12-18 PR-16 第十五片绑定原根委派签名只读观察。已核对[两条连接占满时的显式停止](../../packages/harness/storage/tests/acceptance/sidebar-browser-interrupt.ts)、审批和重连期间的原请求与资源释放。
- 2026-12-18 PR-16 第十四片增加签名委派详情查询，沿用已认证主体与现有 SQLite 读面。Browser 配置测试、[双装配联调](../../packages/harness/storage/tests/integration/native-browser-turn-control-sqlite.test.ts)和[签名侧栏验收](../../packages/harness/storage/README.md#browser-sidebar-delegation)覆盖原根归属、AX 状态及连接释放。
