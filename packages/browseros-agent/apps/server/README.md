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
