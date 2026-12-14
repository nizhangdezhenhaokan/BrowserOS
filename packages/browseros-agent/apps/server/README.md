# BrowserOS Server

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
bun run test:tools          # 工具级测试

bun run test:integration    # 完整集成测试（需要正在运行的 BrowserOS）
```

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

### Windows x64 单 Profile 产品入口

在仓库根目录运行 `bun run build:harness:native:windows`，生成 `dist/harness-native/harness-native-host.exe` 和构建元数据。可信 Chromium 调用方使用 `StartNativeHostForProfile(exe, profile, principal, true)`。manager 从选中 Profile 派生 `.browseros/harness-native.sqlite`，并在私有启动描述中传入本构建指定的内置扩展 ID。Host 启动参数为 `--native-stdio <database> <browserEpoch> <launchId> <profileId> <subjectId> --client-extension-id <id>`。 [入口](src/harness/native-product-entry.ts) · [启动描述](src/harness/native-launch-config.ts)

独立产物通过 `runNativeHost()` 启动静态 Boot。应用侧开放 `initialize`、`health/ping`、`thread/list` 和 `thread/read`。扩展经 Chromium 取得一次性票后，Core 及 SQLite 使用同一启动主体核对读取范围。启动前检查投影版本、旧 writer 和非终态 Turn。私有管道 EOF 后，Host 依次关闭 Client 入口并释放 SQLite writer。产品安装与默认切换沿用 PR-18 的交付边界。 [产品装配](src/harness/native-product-bootstrap.ts)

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

成功兑换一次性签名票的连接可调用 `browser/turn/thread/create` 和 `browser/turn/start`。Native Host 在 Boot 就绪后绑定该入口，使用启动绑定的 Profile 和主体转交原接纳事务。已接纳的请求可在原授予撤回后显式重送以取得原回执。 [签名连接接线](src/harness/native-control-plane.ts) · [WebSocket 升级](src/harness/websocket.ts)

签名 Browser 入口以 `approval/respond` 记录对原委派的批准或拒绝。首次决定沿用原 Tab 授予复核，同决定返回原 SQLite 回执。原页面可换票只读核对决定与记录序号。 [可信入口](src/harness/native-browser-turn.ts) · [审批答复工厂](../../packages/harness/boot/src/factories/browser-turn-approval-response.ts)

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
- 2026-12-08 Windows Native 模式按启动开关跳过旧 `Python` 域注册。浏览器级 CDP 的执行、结果、终止和临时凭据方法返回 `MethodNotFound`，Host 启动失败时门禁同样适用。传统模式保留原受信浏览器级注册条件。使用含 Python 的 Windows x64 BrowserOS 构建运行 `bun run verify:harness:native:windows <chrome.exe> <签名扩展ID> --python-domain`，同一构建的传统模式作为阳性对照。 [DevTools 补丁](../../../browseros/chromium_patches/chrome/browser/devtools/chrome_devtools_session.cc) · [产品验收](../../packages/harness/storage/tests/acceptance/verify-native-host-product.ts)
- 2026-12-09 Windows Native 模式在 Chromium 扩展 API 层关闭六个旧临时凭据方法。Host 就绪和启动失败时，签名扩展均收到 `chrome.runtime.lastError`。传统模式沿用原 Profile 凭据生命周期。使用包含旧凭据绑定和 Python 域的 Windows x64 产物运行 `bun run verify:harness:native:windows <chrome.exe> <签名扩展ID> --temporary-credentials`。 [发行补丁](../../../browseros/chromium_patches/chrome/browser/extensions/api/browser_os/browser_os_api.cc) · [产品验收](../../packages/harness/storage/tests/acceptance/verify-native-host-product.ts)
