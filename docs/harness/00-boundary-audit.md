# GensideAI Native Harness：Chromium 与旧 Agent Server 边界审计

审计日期：2026-10-15（Asia/Shanghai）。代码基线：`ea5d2a8a95020a05a60f96e57bc76e8e15809ac4`。

范围：Windows、`browseros` 产品（显示名称 GensideAI）、`packages/browseros-agent/apps/server/src`。目标是为“进程通信 → Harness 内核 → Agent Loop → 浏览器能力 → Orchestrator Agent”的实施顺序提供当前代码依据。本次不替换 Server、不设计新的整体架构、不更改 UI 或运行配置。

方法：静态追踪仓库补丁、TypeScript 源码、构建配置，并核对本机 `D:/src/chromium/src` 中的上游实现文件是否存在。未启动安装器、未执行真实模型调用、未验证新 IPC 或进程故障恢复。以下“现状”指受版本控制的代码行为，不代表已安装二进制已经包含全部改动。

> 本仓库的 `packages/browseros/chromium_patches/` 是 unified diff 补丁库，虽然文件扩展名为 `.cc/.h/.gn`，文件本身不是可直接编译的源文件。变更必须保存在补丁库，再同步到 Chromium checkout；只修改 `D:/src/chromium/src` 不构成可重现的交付。

## 1. 审计结论

| 要确认的问题 | 已确认的边界 |
| --- | --- |
| 旧 Server 在哪里启动？ | `ChromeBrowserMainParts::PreMainMessageLoopRunImpl()` 调用进程级单例 `BrowserOSServerManager::Start()`；退出时调用 `Shutdown()`。不是扩展首次打开页面时才启动。 |
| 有无原生进程管理代码？ | 已有进程拉起、PID/创建时间记录、锁、孤儿进程处理、健康检查、重启、版本选择/回退和退出清理；Windows launcher 使用 `CreateProcessW`。 |
| UI 如何调用旧 Server？ | 扩展读取 `chrome.browserOS` 暴露的端口偏好，通过本地 HTTP 调用 `/chat` 等接口，聊天使用 AI SDK 流式响应；MCP/健康检查另有原生 TCP 代理。 |
| 哪些构建入口依赖旧 Server？ | Bun 生产编译、源码资源准备、发布资源下载、资源复制、GN 打包、Windows 安装器文件清单、签名和开发监视流程均存在依赖。 |
| Tab / WebContents / Profile 在哪里操作？ | 项目扩展的 CDP `BrowserHandler`、`BookmarksHandler`、`HistoryHandler` 和 `chrome.browserOS` 扩展 API 已接触这些对象；底层对象仍由 Chromium 管理。 |

关键判断：旧 Server **已经由浏览器原生管理生命周期，但 Agent Loop、HTTP API、MCP 工具编排和持久化仍在 Bun/TypeScript 侧**。“原生管理新 Harness”可以复用现有生命周期，不等于当前已有 Harness IPC，也不等于把 `apps/server/src` 删除后浏览器仍能工作。

## 2. 当前进程与通信关系

```mermaid
flowchart LR
    UI[扩展首页与侧边栏] -->|chrome.browserOS 读取偏好| API[Chromium 扩展 API]
    UI -->|HTTP /chat 与事件流| Server[旧 browseros_server.exe]
    MCP[MCP 客户端与健康检查] -->|HTTP 或 HTTPS| Proxy[Chromium TCP 代理]
    Proxy -->|原样转发 TCP| Server
    Manager[BrowserOSServerManager] -->|创建进程与配置文件| Server
    Manager -->|启动远程调试服务| CDP[Chromium CDP]
    Server -->|WebSocket CDP| CDP
    CDP --> Native[Tab / WebContents / Profile]
    Server --> Model[外部模型 API 与 MCP 服务]
    Server --> Store[SQLite / 会话 / 文件与子进程]
```

这不是“UI → 原生执行器”的单一路径。旧 Server 同时是 UI 后端、模型运行时、MCP 服务端/客户端和浏览器 CDP 客户端。替换时需要分别处理这些职责，不能把 TCP 代理误认为浏览器工具执行器。

## 3. 浏览器启动与旧进程生命周期

### 3.1 启动入口及调用顺序

入口补丁：[chrome_browser_main.cc](../../packages/browseros/chromium_patches/chrome/browser/chrome_browser_main.cc)。在 `PreMainMessageLoopRunImpl()`、Chromium 创建 DevTools 协议处理器之后调用 `Start()`；注释明确指出远程调试服务是全局单例，最后一次启动会影响实际使用的处理器。`PostMainMessageLoopRun()` 调用 `Shutdown()`。

主要实现：[browseros_server_manager.cc](../../packages/browseros/chromium_patches/chrome/browser/browseros/server/browseros_server_manager.cc)，关键方法：

1. `Start()`：读 Local State、注册偏好观察、应用命令行覆盖、解决端口占用并保存端口。
2. 如果没有显式 `--remote-debugging-port`，执行 `StartCDPServer()`。
3. 检查 `--disable-browseros-server`。该开关跳过托管 Server 和代理的后续启动；**它不会跳过前面已经发生的端口处理和托管 CDP 启动**。
4. 获取运行锁、处理孤儿进程，调用 `StartProxy()`。
5. 创建 `ServerVersionStore`，异步选择可运行的本地版本或内置版本。
6. `OnVersionsInitialized()` → `LaunchBrowserOSProcess()` → 后台线程调用 `ProcessController::Launch()`。
7. `OnProcessLaunched()` 保存进程、更新代理后端端口、记录进程状态，启动健康和进程监测。

单例不是 `ProfileKeyedService`。端口存在浏览器级 Local State，执行目录取 `chrome::DIR_USER_DATA/.browseros`；这里的 user-data root 不等同于 `Default`、`Profile 1` 等单个 Profile 目录。新 Harness 的实例边界不能直接假定为“一 Profile 一进程”。

### 3.2 Windows 拉起与启动配置

| 文件 | 已实现的职责 |
| --- | --- |
| [process_controller_impl.cc](../../packages/browseros/chromium_patches/chrome/browser/browseros/server/process_controller_impl.cc) | 校验可执行文件、选择内置回退、创建执行目录、写配置，然后启动 `<exe> --config <path>`。 |
| [server_process_launcher_win.cc](../../packages/browseros/chromium_patches/chrome/browser/browseros/server/server_process_launcher_win.cc) | `CreateProcessW`，使用 `SW_HIDE`、`CREATE_NO_WINDOW`，`bInheritHandles=FALSE`；返回 `base::Process`。 |
| [browseros_server_config.cc](../../packages/browseros/chromium_patches/chrome/browser/browseros/server/browseros_server_config.cc) | `ManagedServerDescriptor` 和统一 JSON 配置生成。BrowserOS 对应 `BrowserOSServer`、`browseros_server`、`config.json`、`/system/health`。 |
| [browseros_server_utils.cc](../../packages/browseros/chromium_patches/chrome/browser/browseros/server/browseros_server_utils.cc) | 端口、状态文件路径、进程身份与辅助函数。 |
| [server_state_store_impl.cc](../../packages/browseros/chromium_patches/chrome/browser/browseros/server/server_state_store_impl.cc) | 状态文件读写及平台辅助查询。其中辅助查询进程的标准句柄设置，不是托管 Server 的双向 IPC。 |

现有配置的数据形状如下；这是当前契约，不是新协议建议：

```json
{
  "ports": { "cdp": 9100, "server": 9200, "proxy": 9000 },
  "directories": { "resources": "<resources>", "execution": "<user-data>/.browseros" },
  "flags": { "allow_remote_in_mcp": false },
  "instance": { "install_id": "<id>", "browseros_version": "<version>", "chromium_version": "<version>" }
}
```

默认端口见 [browseros_server_prefs.h](../../packages/browseros/chromium_patches/chrome/browser/browseros/server/browseros_server_prefs.h)：BrowserOS 的 CDP `9100`、HTTP 代理 `9000`、HTTPS 代理 `9001`、Server `9200`。这些只是默认值，端口可能因偏好、命令行和冲突处理而改变，不应写死在新 Harness 中。BrowserClaw 有独立默认值和产物描述，暂不迁移。

Windows 内置 Server 路径由 manager 计算为 `<exe-dir>/<Chromium-version>/BrowserOSServer/default/resources/bin/browseros_server.exe`；资源目录可由命令行覆盖。版本选择也可能使用下载目录，不能只按安装目录猜实际运行的 exe。

### 3.3 可复用的生命周期及缺口

已存在：`AcquireLock()`、`RecoverFromOrphan()`、启动任务所有权保护 `PendingServerLaunch`、健康检查、进程退出检测、启动超时、重启与异步终止、版本回退、停止后的锁释放。对应单元测试包括 `browseros_server_manager_unittest.cc`、`browseros_server_request_lifecycle_unittest.cc`、`server_process_launcher_unittest.cc`。

当前健康检查是 HTTP，不是 PID 存活即视为业务就绪。默认周期在 manager 内：健康检查 30 秒、进程检查 5 秒；启动阶段另有重试和期限。`Stop()` 会失效回调、停定时器、取消请求、停代理/更新流程，等待启动、终止和版本 I/O 收尾后释放锁。

更新器/版本存储代码存在，但当前描述中的 `kServerUpdatesEnabled=false`，不能把“有 OTA 类”写成“当前正在轮询 OTA”。

**未发现现有托管 Server 启动路径提供可直接复用的双向 stdio、Named Pipe 或专用 Harness Mojo 协议。** 当前 launcher 不设置标准输入输出通信句柄，也未创建 Windows Job Object。`ProcessControllerImpl::Terminate()` 处理的是主进程；不能据此承诺任意插件或命令启动的整个后代进程树都能被回收。

第一阶段可以复用 manager 的所有权/就绪/停止框架，但消息分帧、握手、请求 ID、取消、流式事件、断线处理和子进程树回收仍是新增工作。若最终选择 stdio，需要明确修改当前 `bInheritHandles=FALSE` 的启动契约；不能只在 Harness 侧实现 stdin 读取。

## 4. UI 调用旧 Server 的真实契约

### 4.1 地址发现

入口：[helpers.ts](../../packages/browseros-agent/apps/app/lib/browseros/helpers.ts)、[prefs.ts](../../packages/browseros-agent/apps/app/lib/browseros/prefs.ts)、[adapter.ts](../../packages/browseros-agent/apps/app/lib/browseros/adapter.ts)。

- `getAgentServerUrl()` 读取 `browseros.server.mcp_port`，生成 `http://127.0.0.1:<port>`。虽然偏好名含 `mcp`，manager 的 `SavePortsToPrefs()` 当前把它同步为 **Server 后端端口**。
- `getMcpServerUrl()` / `getHealthCheckUrl()` 读取 `browseros.server.proxy_port`，访问代理上的 `/mcp`、`/system/health`。
- `BrowserOSAdapter.getPref()` / `setPref()` 调用 `chrome.browserOS`。扩展没有通过这两个方法直接发送聊天消息或执行整个 Agent Loop。
- [agent-server-url.helpers.ts](../../packages/browseros-agent/apps/app/modules/browseros/agent-server-url.helpers.ts) 包含地址发现重试。普通 Chrome 缺少此项目的 API，不能用普通 Chrome 的加载结果证明原生集成已打通。

### 4.2 聊天、控制和恢复

实际调用：[chat-session.hooks.ts](../../packages/browseros-agent/apps/app/modules/chat/chat-session.hooks.ts)、[chat-session-request.ts](../../packages/browseros-agent/apps/app/modules/chat/chat-session-request.ts)、[chat.ts](../../packages/browseros-agent/apps/server/src/api/routes/chat.ts)。UI 使用 `DefaultChatTransport`、`useChat` 和 `fetch`，Server 返回 AI SDK UI-message stream；不能只替换成任意文本 SSE。

| 契约 | 当前用途 |
| --- | --- |
| `POST /chat` | 同时承载模型服务商模式和 ACP 智能体模式；请求包括 conversationId、mode、browserContext、工作目录和附件等。 |
| `GET /chat/:conversationId/state` | 恢复会话运行快照。 |
| `GET /chat/:conversationId/stream?runId=...` | 重连事件流，包含旧 run 与新 run 变化时的处理；未必总返回 200，可能是 204/409。 |
| `POST /chat/:conversationId/stop` | 显式停止当前运行；不能将关闭页面等同于停止任务。 |
| `DELETE /chat/:conversationId` | 删除/关闭会话。 |
| `GET /chat/panels`、`DELETE /chat/panels/:tabId` | 标签页与侧边栏会话关联；后台 broker 也消费事件流。 |

[conversationPanelBroker.ts](../../packages/browseros-agent/apps/app/lib/browseros/conversationPanelBroker.ts) 是 UI 后台联动的另一处消费者。新 Harness 的事件语义需要区分 `conversationId`、单轮 `runId`、页面/标签页和连接生命周期。

### 4.3 不能随旧 Agent Loop 一起删除的服务

总路由清单以 [api/routes/index.ts](../../packages/browseros-agent/apps/server/src/api/routes/index.ts) 为准：健康、诊断、关闭、`/status`、`/mcp`、`/mcp-manager`、`/oauth`、`/agents`、`/conversations`、`/providers`、`/test-provider`、`/refine-prompt`、`/scheduled-jobs`、`/scheduled-job-runs`、`/acpx/probe`，以及 `/health`、`/shutdown` 兼容别名。

UI 对旧 Server 还有编译期依赖：`apps/server/package.json` 的 `exports` 指向 [rpc.ts](../../packages/browseros-agent/apps/server/src/rpc.ts) 等源文件，应用的 agents、conversations、providers、schedule hooks 使用 `import type ... from '@browseros/server'` 和 Hono `hc<...>`。这不是只修改运行地址就能解除的依赖；删除源码目录前需要独立接口类型或替代契约。

### 4.4 当前 HTTP 与代理的边界

[main.ts](../../packages/browseros-agent/apps/server/src/main.ts) 向 `createHttpServer()` 传入 `host: '0.0.0.0'`；UI 通常访问 loopback 并不意味着后端只监听 loopback。Server 路由依赖 [require-trusted-origin.ts](../../packages/browseros-agent/apps/server/src/api/middleware/require-trusted-origin.ts)、[request-auth.ts](../../packages/browseros-agent/apps/server/src/api/utils/request-auth.ts) 等中间件，部分受保护 API 要求本地请求与受信任 Origin。

[browseros_server_proxy.h](../../packages/browseros/chromium_patches/chrome/browser/browseros/server/browseros_server_proxy.h) 明确它原样转发流量，不解析/改写 HTTP 请求；代理在 IO 线程运行，HTTPS 使用每次启动生成的内存自签名证书，失败时可退回仅 HTTP。它不提供 Harness 消息调度、工具授权或跨 Profile 对象隔离。

因此，迁移时应明确 HTTP 是否暂时保留以及谁持有 Origin/调用者校验；Named Pipe/stdio 也必须单独定义对端身份和权限，不能直接沿用 HTTP Origin 的假设。

## 5. 旧 Server 内部职责与外部依赖

| 范围 | 代码证据 | 替换影响 |
| --- | --- | --- |
| Bun 运行时入口 | [index.ts](../../packages/browseros-agent/apps/server/src/index.ts)、[compiled-bootstrap.ts](../../packages/browseros-agent/apps/server/src/compiled-bootstrap.ts)、[config.ts](../../packages/browseros-agent/apps/server/src/config.ts) | 开发入口要求 Bun；生产入口先安装 native-addon guard，再启动 Application；配置通过 `--config` 下发。 |
| HTTP 服务与 CDP 连接 | [main.ts](../../packages/browseros-agent/apps/server/src/main.ts)、[api/server.ts](../../packages/browseros-agent/apps/server/src/api/server.ts) | 启动先初始化核心服务，再连接 CDP，之后启动 Hono/Bun HTTP 服务和本地发现文件。 |
| Agent Loop 与模型 | [ai-sdk-agent.ts](../../packages/browseros-agent/apps/server/src/agent/ai-sdk-agent.ts)、[provider-factory.ts](../../packages/browseros-agent/apps/server/src/agent/provider-factory.ts) | 当前使用 AI SDK `ToolLoopAgent`、轮数限制、compaction、工具集合及模型适配；不是已实现的 DeepSeek Harness 插件内核。 |
| 浏览器工具 | [browser-mcp-module.ts](../../packages/browseros-agent/apps/server/src/api/services/mcp/browser-mcp-module.ts)、[mcp-builder.ts](../../packages/browseros-agent/apps/server/src/agent/mcp-builder.ts) | chat 通过带 lease header 的 loopback `/mcp` 调用内部浏览器工具；模块维护租约、只读限制、上下文和执行。 |
| 文件/命令工具 | [build-toolset.ts](../../packages/browseros-agent/apps/server/src/tools/filesystem/build-toolset.ts)、[bash.ts](../../packages/browseros-agent/apps/server/src/tools/filesystem/bash.ts) | 文件读取、写入、编辑和命令执行也在旧 Server；这些不是 CDP 能力，必须由新 Harness 明确承接或暂时关闭。 |
| 外部智能体进程 | [acp-agent-runtime.ts](../../packages/browseros-agent/apps/server/src/lib/agents/acp/acp-agent-runtime.ts)、[launcher.ts](../../packages/browseros-agent/apps/server/src/lib/agents/host-acp/launcher.ts) | 独立于模型模式；可使用内置 Bun 启动适配器、主机 npx 回退或用户命令，需要保留退出/取消行为的核对范围。 |
| 数据存储 | [lib/db/client.ts](../../packages/browseros-agent/apps/server/src/lib/db/client.ts)、[browseros-dir.ts](../../packages/browseros-agent/apps/server/src/lib/browseros-dir.ts) | Bun SQLite、Drizzle migrations、会话/配置/输出目录；不能仅迁移消息而丢掉模型配置、会话与计划任务。 |
| 外部模型与服务 | provider factory、MCP builder、OAuth / MCP manager 路由 | 网络依赖由用户配置的模型 URL、MCP 服务和外部智能体决定；离线能启动浏览器不代表所有模型/工具能离线执行。 |

本审计没有验证外部 DeepSeek Harness 仓库、插件 ABI 或 Codex 内部运行机制；这些不能从当前源码推导。既定路线保持不变，具体包版本、语言、插件生命周期和模型 API 适配属于后续内核阶段的输入。

## 6. 构建、资源与安装链路

### 6.1 本地源码构建链路

`browseros build --resource-mode source` → `prepare_common_resources` / `prepare_server_resources` → Server 构建 → 产物验证和资源暂存 → Chromium `resources` → GN 资源复制 → 编译/安装器打包。

| 入口/文件 | 当前依赖 | Harness 迁移时需处理 |
| --- | --- | --- |
| [browseros-agent/package.json](../../packages/browseros-agent/package.json) | `build`、`build:server`、`start:server`、devtools 等脚本。 | 开发/发布命令以及仍引用旧源目录的入口。 |
| [scripts/build/server.ts](../../packages/browseros-agent/scripts/build/server.ts)、[server/descriptor.ts](../../packages/browseros-agent/scripts/build/server/descriptor.ts) | `apps/server/src/compiled-bootstrap.ts`；raw 名 `browseros-server`，暂存名 `browseros_server`。 | 新构建器、入口、产物名称及 metadata；不能只改 TypeScript 入口字符串。 |
| [server-prod-resources.json](../../packages/browseros-agent/scripts/build/config/server-prod-resources.json) | migrations 来自 `apps/server/src/lib/db/migrations`；Windows Bun 来自本地 `vendor/bun/bun.exe`，其他平台配置了 R2 vendor 对象。 | 决定新 Harness 是否还需 Bun/迁移文件；不要先删除外部智能体仍可能需要的运行时。 |
| [products/browseros/product.py](../../packages/browseros/bos_build/products/browseros/product.py)、[resource_sources.py](../../packages/browseros/bos_build/products/resource_sources.py) | `source_builder='bun'`、`source_component='server'`、`server_component='server'`、BrowserOSServer 目录及 exe 声明。 | 同时更新产品声明和资源来源；BrowserClaw 的 Rust Server 是另一条产品链。 |
| [steps/resources/source.py](../../packages/browseros/bos_build/steps/resources/source.py)、[release/server_resources.py](../../packages/browseros/bos_build/release/server_resources.py) | 调用 `bun scripts/build/server.ts --target=windows-x64 --no-upload`；校验产物/版本等。 | 新产物的准备、校验、缓存及来源记录。 |
| [release/components.py](../../packages/browseros/bos_build/release/components.py)、[core/resume.py](../../packages/browseros/bos_build/core/resume.py) | Server 组件版本读取和构建恢复契约。 | 避免新旧组件混用、旧检查点误复用。 |
| [tools/dev/cmd/watch.go](../../packages/browseros-agent/tools/dev/cmd/watch.go)、[tools/dev/browser/args.go](../../packages/browseros-agent/tools/dev/browser/args.go) | 开发模式可禁用托管 Server，由 watcher 在 `apps/server` 目录另行启动，并下发端口。 | 开发模式和安装后托管模式需要分别迁移。 |

### 6.2 资源下载、GN 与 EXE 包装

- 非源码资源模式仍由 [download_resources.yaml](../../packages/browseros/bos_build/config/download_resources.yaml) 和 [steps/storage/download.py](../../packages/browseros/bos_build/steps/storage/download.py) 下载 Server 发布产物。只改源码构建，不会自动改变这一条路径。
- [copy_resources.yaml](../../packages/browseros/bos_build/config/copy_resources.yaml) 把 Windows Server 资源复制到 `chrome/browser/browseros/server/resources`；产品/平台条件也属于替换边界。
- [server/BUILD.gn](../../packages/browseros/chromium_patches/chrome/browser/browseros/server/BUILD.gn) 定义 C++ `:server` 及 `browseros_server_resources`，非 macOS 产物复制到 `out/.../BrowserOSServer/default/resources`。主 [chrome/BUILD.gn](../../packages/browseros/chromium_patches/chrome/BUILD.gn) 挂接资源目标。
- [validate_resources.py](../../packages/browseros/chromium_patches/chrome/browser/browseros/server/validate_resources.py) 属于资源验证链，必须核对新资源形状是否满足其现有规则。
- [mini_installer/chrome.release](../../packages/browseros/chromium_patches/chrome/installer/mini_installer/chrome.release) 枚举 `BrowserOSServer/default/resources`、`bin`、`bin/third_party`、`db/migrations` 等目录。若新 Harness 引入新目录深度/文件布局，需要更新打包清单，不能假定递归通配会包含一切。
- [steps/sign/windows.py](../../packages/browseros/bos_build/steps/sign/windows.py) 与产品 Server bundle 声明关联，发布签名步骤也要迁移。`--no-sign` 只影响当前构建，不能据此省略发布路径的兼容工作。

结论：生产替换必须同时核对 **源码构建、预编译下载、资源 metadata、GN、安装器清单、签名和运行路径**。本阶段只记录依赖，不删除旧链路。

## 7. Tab、WebContents、Profile 的 C++ 接口位置

### 7.1 项目已有的可接入边界

| 对象/能力 | 主要文件与方法 | 约束 |
| --- | --- | --- |
| 窗口、标签页、target 映射 | [devtools/protocol/browser_handler.cc](../../packages/browseros/chromium_patches/chrome/browser/devtools/protocol/browser_handler.cc)：`GetTabForTarget`、`GetTargetForTab`、`GetWindows`、`GetTabs`、`CreateTab`、`CloseTab`、`ActivateTab` 等。 | 已用 BrowserWindowInterface、TabStripModel、SessionTabHelper 和 DevTools target；可复用语义，但不应把对象指针跨进程传出。 |
| Profile 解析 | 同上，使用窗口的 `GetProfile()` 或 `Profile::FromBrowserContext(web_contents->GetBrowserContext())`。 | 有默认活动窗口选择逻辑；不能假定所有请求天然绑定 UI 发起方 Profile。 |
| 书签 | [bookmarks_handler.cc](../../packages/browseros/chromium_patches/chrome/browser/devtools/protocol/bookmarks_handler.cc)：`GetProfile()`、`GetBookmarkModel()`、CRUD。 | 目标无 BrowserContext 时会回退到活动窗口 Profile；多 Profile Harness 必须显式审查这种回退。 |
| 历史 | [history_handler.cc](../../packages/browseros/chromium_patches/chrome/browser/devtools/protocol/history_handler.cc)。 | 绑定 Profile 相关历史服务，不应作为全局共享历史使用。 |
| CDP 注册与协议 | [chrome_devtools_session.cc](../../packages/browseros/chromium_patches/chrome/browser/devtools/chrome_devtools_session.cc)、[inspector_protocol_config.json](../../packages/browseros/chromium_patches/chrome/browser/devtools/inspector_protocol_config.json)、[domains/Browser.pdl](../../packages/browseros/chromium_patches/third_party/blink/public/devtools_protocol/domains/Browser.pdl)、`Bookmarks.pdl`、`History.pdl`、`Target.pdl`。 | 自定义 Browser 命令及新增域与生成类型是同一契约，新增执行能力需同步协议/注册/客户端。 |
| 扩展原生 API | [browser_os_api.cc](../../packages/browseros/chromium_patches/chrome/browser/extensions/api/browser_os/browser_os_api.cc)、[browser_os_api_helpers.cc](../../packages/browseros/chromium_patches/chrome/browser/extensions/api/browser_os/browser_os_api_helpers.cc)、[browser_os_api_utils.cc](../../packages/browseros/chromium_patches/chrome/browser/extensions/api/browser_os/browser_os_api_utils.cc)。 | 现有 getPref/setPref、版本、路径选择、toast/infobar 等功能；这是扩展 API 入口，不是现成的通用 Harness RPC。 |
| 首次启动移交 | [startup_browser_creator.cc](../../packages/browseros/chromium_patches/chrome/browser/ui/startup/startup_browser_creator.cc)、[first_run_flow_controller.cc](../../packages/browseros/chromium_patches/chrome/browser/ui/views/profiles/first_run_flow_controller.cc)、[browseros_onboarding.cc](../../packages/browseros/chromium_patches/chrome/browser/browseros/onboarding/browseros_onboarding.cc)。 | 完成引导时等待目标 Profile 的主扩展 ready，再移交 `/app.html#/onboarding/ai`。替换 Server 不应破坏现有扩展就绪契约。 |

当前工具实际走 [browser-core/backends/cdp.ts](../../packages/browseros-agent/packages/browser-core/src/backends/cdp.ts)：通过 `/json/version` 发现 WebSocket，再调用 CDP。[core/pages.ts](../../packages/browseros-agent/packages/browser-core/src/core/pages.ts) 负责 Tab/target 映射、attach 等，[core/session.ts](../../packages/browseros-agent/packages/browser-core/src/core/session.ts) 管理会话；页面操作还依赖标准 `Page`、`Runtime`、`Input`、`Accessibility` 域。**TS browser-core 中的快照、引用和输出转换不会因为底层 C++ 存在就自动获得替代实现。**

### 7.2 本机 Chromium checkout 已确认存在的上游实现

下列路径相对 `D:/src/chromium/src`，不在本仓库补丁目录中；需要变更时应形成相应持久化补丁：

| 原生职责 | 上游文件 |
| --- | --- |
| 标签页集合、插入、移除、激活 | `chrome/browser/ui/tabs/tab_strip_model.cc` |
| 窗口与 Profile 接口 | `chrome/browser/ui/browser_window/public/browser_window_interface.h` |
| Profile 对象与生命周期管理 | `chrome/browser/profiles/profile.cc`、`chrome/browser/profiles/profile_manager.cc` |
| WebContents 公共接口与实现 | `content/public/browser/web_contents.h`、`content/browser/web_contents/web_contents_impl.cc` |
| BrowserContext 公共边界 | `content/public/browser/browser_context.h` |
| CDP target、页面、输入处理 | `content/browser/devtools/protocol/target_handler.cc`、`page_handler.cc`、`input_handler.cc` |

实施约束：浏览器对象的访问应回到其所属浏览器线程（通常 UI 线程），不能在 IPC I/O 线程或 ThreadPool 阻塞任务中直接读写。跨进程只传可验证的标识和序列化结果；Tab 关闭、Profile 销毁、target detach、导航更换文档时必须失效引用，并检查普通/隐身 Profile 边界。这些是新原生执行入口的要求，不是对现有所有 handler 已逐项验证的结论。

## 8. 下一阶段的最小改动边界与验收清单

以下为基于审计的实施建议，不宣称当前已实现。遵循既定推进顺序，先完成进程通信，不提前重写 Agent Loop 或引入 Orchestrator。

第一阶段需要触及的文件范围：manager/config/ProcessController/Windows launcher 及其测试；新 Harness 可执行文件入口和最小消息编解码；如需随安装器分发，再增加产品资源与构建声明。UI 若暂时继续走现有 HTTP，应明确保留的适配入口；若改走 IPC，必须先定义扩展到原生的桥接点。现有扩展不能直接持有 C++ 管道或 Chromium 对象。

完成标准：

1. 浏览器能拉起明确选定版本的新可执行文件，传递启动配置；协议握手版本不匹配时给出可诊断失败。
2. 请求有 ID、结果/错误有对应关系；验证多请求、分帧、超时、取消和流式事件，不把日志混入协议通道。
3. 进程存在与业务 ready 分离；浏览器正常退出、启动中退出、Harness 崩溃、通信断开均可收尾，无锁/句柄和本轮请求遗留。
4. Windows 插件或工具可能再启动子进程，明确进程树归属与回收策略；现有单 PID 终止不能直接充当验收证据。
5. 执行一个无副作用的 echo/ping 即可证明通信，不以真实模型、网页写操作或 Orchestrator 成功为本阶段前提。
6. 记录原有 HTTP/SSE、MCP、UI 类型导出、Profile 和数据存储的承接责任；未完成迁移的功能不能被静默删除。
7. 在实际 Windows 安装目录、带空格路径、干净 user-data 与现有 user-data 下验证；构建时确认新资源已进入安装包，而不只存在于开发输出目录。

后续阶段：Harness 内核承接插件/状态/权限/事件；Agent Loop 承接模型调用、工具轮次和取消；浏览器能力阶段把上述 C++ 对象入口与任务上下文绑定；最后 Orchestrator 才建立在可独立验证的执行和运行控制之上。

## 9. 仍需实测或后续明确的事项

- 新 Harness 的语言、可执行文件布局、IPC 传输、消息模型和 DeepSeek 插件接口版本尚未由本审计确定，不应杜撰已有 ABI。
- 需要用真实 Windows 安装包核验进程树、退出回收、端口绑定、代理远程访问开关和多 Profile 行为；本次静态代码结论不替代这些测试。
- 旧 SQLite、密钥/服务商配置、会话、计划任务与外部 ACP 智能体是否迁移，需在删除 `apps/server/src` 前形成逐项责任表。
- 旧扩展的 AI SDK stream、Hono 类型导出和兼容路由是否保留，需在 UI 接入前固定版本化契约。
- 新旧实现的回退开关和迁移期间可运行组合需要明确。当前 `--disable-browseros-server` 仍会影响代理启动，且不会关闭前置 CDP，不能直接充当完整的新旧模式切换方案。

本审计交付仅为边界文档；未改动旧 Server、原生进程管理、构建链或安装产物。
