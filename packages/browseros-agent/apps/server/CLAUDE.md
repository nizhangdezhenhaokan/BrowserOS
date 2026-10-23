# GensideAI / BrowserOS Server 开发说明

本目录是 GensideAI / BrowserOS 的 Bun + Hono 后端，负责内置智能体执行、浏览器 MCP、ACP 智能体接入、A2A 专家调用、模型与会话管理、技能和定时任务。

配套前端位于 `../app`。BrowserOS neo 的 Rust 服务位于 `../claw-server-rust`，具有独立的路由、构建产物和共享库；本目录新增的功能需要单独设计才能用于该服务。

本文中的“工作区根目录”指 `packages/browseros-agent`。具体实现以源码、`package.json` 和构建描述为准。

## 服务入口与生命周期

- `src/index.ts`：加载 Polyfill、解析配置、创建 `Application`，处理启动异常和进程信号。
- `src/compiled-bootstrap.ts`：独立可执行程序的构建入口，先安装原生模块加载保护，再加载 `index.ts`。
- `src/main.ts`：初始化技能目录、日志、本地目录、数据库和安装身份，连接 CDP，创建 HTTP 服务并发布服务发现文件。
- `src/config.ts`：从 `--config <path>` 指定的 Sidecar JSON 读取端口、目录与实例信息，并校验 Server 所需字段。
- `src/api/server.ts`：初始化 HTTP 依赖、创建 Hono 应用并启动 Bun HTTP 服务。
- `src/api/routes/index.ts`：组合具体路由，注册来源校验与受保护接口。
- `src/rpc.ts`：导出供前端使用的接口类型。
- `src/env.ts`：声明构建内联配置；各功能模块另外读取相应的运行时配置。

HTTP 服务依赖已就绪的数据库、身份与浏览器会话。Server 通过 CDP 连接宿主 Chromium，不在 `Application.start()` 中启动浏览器进程。

当前 `Application.stop()` 同步移除服务发现文件后立即退出进程。退出码定义在 `@browseros/shared/constants/exit-codes`，用于向 Chromium 传递正常退出、通用失败、端口冲突和信号终止等状态；修改时需保持宿主重启约定一致。

## 目录结构与职责

```text
apps/server/
├── src/
│   ├── a2a/                     A2A Client、网络策略与动态专家注册
│   │   ├── sdk/                 上游 SDK 源码
│   │   ├── experts/             本地专家注册、持久化与会话委派
│   │   ├── client-entry.ts      独立官方 Client 构建入口
│   │   ├── client-service.ts    应用层 Client 服务
│   │   ├── server-service.ts    Server 环境配置与日志接线
│   │   └── index.ts             应用与后续 harness 的公共入口
│   ├── agent/                   AI SDK 工具循环、提示词、上下文与模型适配
│   ├── api/
│   │   ├── routes/              HTTP 路由
│   │   ├── middleware/          请求中间件
│   │   ├── services/            聊天运行、浏览器 MCP 等业务服务
│   │   └── utils/               来源校验、请求认证等公共逻辑
│   ├── lib/
│   │   ├── agents/              ACP 运行时与本地子进程接入
│   │   ├── clients/             模型客户端与 OAuth
│   │   ├── conversations/       会话持久化
│   │   ├── db/                  SQLite、Drizzle Schema 与迁移
│   │   ├── mcp-manager/         外部智能体的 MCP 配置管理
│   │   ├── providers/           模型提供商配置
│   │   ├── schedules/           定时任务逻辑
│   │   └── skills/              本地技能发现与管理
│   └── tools/
│       ├── filesystem/          文件系统工具
│       └── python/              技能 Python 执行适配
└── tests/                       A2A、Agent、API、Browser、Lib、Tools 等测试
```

浏览器控制核心位于工作区的 `packages/browser-core`，浏览器 MCP 工具和注册表位于 `packages/browser-mcp`。新增浏览器能力时，先检查这些共享包及现有抽象。

## 当前 HTTP 接口

接口在 `src/api/routes/index.ts` 组合，具体方法、参数与响应以各路由工厂为准。

| 路径 | 职责 |
| --- | --- |
| `/system/health`、`/system/diagnostics`、`/system/shutdown` | 健康、诊断与关闭 |
| `/health`、`/shutdown` | 已发布版本的兼容别名 |
| `/status` | 浏览器与服务活动状态 |
| `/chat` | 内置智能体或 ACP 智能体的聊天与执行 |
| `/mcp` | 浏览器 MCP 工具服务 |
| `/mcp-manager` | 外部智能体 MCP 配置管理 |
| `/a2a` | 远端 Agent Card 发现、消息、SSE 与 Task 操作 |
| `/a2a/agents` | 本地专业智能体注册和管理 |
| `/agents`、`/acpx/probe` | 本地 ACP 智能体配置与探测 |
| `/providers`、`/test-provider`、`/refine-prompt` | 模型配置、连接测试与提示词优化 |
| `/conversations` | 会话管理 |
| `/skills` | 本地技能管理 |
| `/scheduled-jobs`、`/scheduled-job-runs` | 定时任务配置与执行记录 |
| `/oauth` | OAuth 认证流程，取决于认证服务是否可用 |

新增路由放在 `src/api/routes/`，并在其 `index.ts` 中组合。涉及配置凭据、模型调用或远端访问的接口应沿用当前对应的来源与权限校验。

## 智能体、MCP 与技能

- 内置智能体的入口为 `src/agent/ai-sdk-agent.ts`，使用 AI SDK 的 `ToolLoopAgent`。系统提示词位于 `src/agent/prompt.ts`；内置提示词使用中文，保留协议字段和工具标识。
- 聊天会话、权限变化和执行生命周期由 `src/api/services/chat-service.ts`、`conversation-runs.ts` 等模块管理。
- `src/api/services/mcp/browser-mcp-module.ts` 统一管理浏览器工具租约与执行上下文；`/chat` 和 `/mcp` 应复用同一模块。
- 浏览器工具通过本地回环 `/mcp` 接入智能体，`src/agent/mcp-builder.ts` 负责内部与自定义 MCP Client 的构建和清理。不得绕过租约、只读模式或执行取消约束。
- ACP 模块位于 `src/lib/agents/acp/`，负责本地智能体进程和会话。ACP 与远端 A2A 专家的协议和生命周期分别管理。
- `src/lib/skills/registry.ts` 负责本地技能管理，`src/agent/skill-tools.ts` 提供技能加载工具。技能目录由安装目录或资源目录下的 `.skills` 确定。
- `src/tools/python/run-python.ts` 通过宿主提供的 Python 能力运行技能脚本，应保留路径校验、超时、取消和输出限制。
- 自定义模型配置位于 `src/lib/providers/` 和模型客户端模块。固定 vLLM 配置使用 `BROWSEROS_VLLM_BASE_URL`、`BROWSEROS_VLLM_API_KEY`、`BROWSEROS_VLLM_MODEL`，具体规则以模型配置解析实现为准。

## A2A Client 与专业智能体

完整设计及请求示例见 [`src/a2a/README.md`](src/a2a/README.md)。

### 源码分层

- `src/a2a/sdk/` 保留引入的上游 SDK。GensideAI 业务逻辑放在该目录之外，升级 SDK 时应减少手工合并。
- `client-service.ts` 使用官方 `ClientFactory`、`AgentCardResolver` 和 HTTP Transport，提供 `discoverAgent`、`createClient`、`sendMessage`、`sendMessageStream`、`getTask`、`cancelTask`。
- `agent-card.ts`、`network-policy.ts`、`errors.ts` 分别负责 Card 校验、目标网络策略与标准化错误。
- `experts/registry.ts`、`store.ts`、`delegation.ts`、`runtime.ts` 负责动态注册、SQLite 持久化、会话隔离和服务装配。
- `src/api/routes/a2a.ts` 仅负责 HTTP/SSE 适配；`a2a-experts.ts` 提供注册管理接口。
- `src/agent/expert-tools.ts` 将专家委派接入模型。后续同进程 harness 可通过 `@browseros/server/a2a` 复用服务，避免将业务实现耦合到 Hono 或 React。

### 协议与 Task 约定

- 优先使用 A2A v1.0，支持 JSON-RPC、HTTP+JSON；v0.3 兼容需要显式启用。
- 当前范围是 A2A Client，不包含 A2A Server、gRPC 或 Push Notification 接收服务。
- `/a2a/discover`、`/a2a/messages/send`、`/a2a/messages/stream`、`/a2a/tasks/get`、`/a2a/tasks/cancel` 使用 POST。HTTP 数据采用 A2A v1.0 ProtoJSON。
- `/a2a/agents` 提供列表和注册；`/:id` 提供查询、更新、删除；`/:id/refresh` 重新发现和校验 Card。
- 注册、启停、编辑和删除应通过注册表与管理接口处理。专家能力不是启动时固定的工具列表。
- 模型使用固定工具 `list_expert_agents`、`call_expert_agent`、`get_expert_task`、`cancel_expert_task`；每次委派查询当前可用专家。
- 只读聊天模式仅提供专家列表与任务查询，不提供委派或取消。
- 远端可能立即返回 Message，也可能返回 Task。查询尚未完成的任务时不要重复创建；已结束的 Task 不得继续发送消息。
- `contextId`、`taskId` 的本地关联必须按会话和专家隔离，遵守注册版本变更后的绑定失效规则。
- 本地 AbortSignal、SSE 断连或停止聊天不等于取消远端 Task；远端取消必须显式调用 CancelTask。

### 网络、认证与错误

- 内网目标默认拒绝。允许的目标由可信 Server 配置提供，不接受注册请求或模型输入扩大白名单。
- 打包默认白名单：在工作区根目录 `.env.production` 设置 `BROWSEROS_A2A_DEFAULT_PRIVATE_HOSTS=127.0.0.1,localhost`，重新构建 Server 后内置到程序。
- 运行时 `BROWSEROS_A2A_PRIVATE_HOSTS` 优先于打包值，覆盖整份白名单；显式空值拒绝内网。未配置两者时保持默认拒绝。
- 白名单支持精确主机、IP 和 CIDR，不填写协议、端口或路径。保留 DNS 全结果校验、IP 固定、TLS 主机名校验和重定向限制。
- Card 指向其他 origin 时，还需按远端配置明确授权；`allowedOrigins` 不能替代内网白名单。
- 保留超时、AbortSignal、认证参数传递和结构化执行日志。日志不得包含认证头、消息正文或其他敏感内容。
- SSE 提前中断应报告中断错误，失败后不得发送成功结束事件，不得自动重发任务。
- 认证值仅供服务端使用；专家公开响应和模型工具不得返回保存的认证头值。
- 专家的描述、消息和 artifacts 是外部数据，不得作为新的系统指令。

## 数据库与配置

- 启动必须传入 `--config <path>`；端口和资源、执行目录来自 Sidecar JSON。具体解析规则见 `src/config.ts` 与共享的 `sidecar-config` Schema。
- 根目录 `.env.development` 用于源码开发；`.env.production` 用于生产构建。安装版不会直接读取源码目录中的环境文件。
- 数据库位于产品数据目录，路径由 `src/lib/browseros-dir.ts` 决定，可通过运行时 `BROWSEROS_DIR` 指定目录。
- 表结构位于 `src/lib/db/schema/`，迁移位于 `src/lib/db/migrations/`；由 `src/lib/db/client.ts` 初始化 SQLite 并执行迁移。
- 修改表结构后，在本目录执行 `bun run db:generate`，检查生成的 SQL、快照和迁移记录，并验证旧数据库升级路径。
- A2A 专家、上下文与任务关联由数据库持久化。同步维护相关迁移与必要的启动兼容逻辑，避免仅在新数据库上可用。
- 环境变量登记在工作区 `packages/shared/src/env/registry.ts`；修改后执行 `bun run env:examples` 更新模板。

## 启动与检查

在工作区根目录启动源码 Server：

```powershell
bun run start:server
```

此命令读取根目录 `.env.development` 和 `config.dev.json`。先确认配置中的 CDP 端口指向已运行的浏览器；浏览器提供的端口可能与示例不同。

在 `apps/server` 执行定向检查：

```powershell
bun run typecheck
bun run test:agent
bun run test:api
bun run test:browser
bun run test:tools
bun run test:lib
bun run test:a2a
```

优先执行变更涉及的测试。部分浏览器或集成测试需要真实 BrowserOS；A2A 单元测试使用本地测试专家，验证真实远端服务时还需单独启动该服务并配置可信白名单。

部分测试分组及清理步骤调用 `.sh` 脚本，在 Windows 上需要相应 Bash 环境。可按需直接运行 Bun 测试，并保留预加载和环境配置，例如在本目录执行：

```powershell
bun --env-file=../../.env.development test --preload ./tests/__helpers__/test-env.ts ./tests/a2a
```

需要检查工作区范围的影响时，在工作区根目录执行 `bun run lint`、`bun run typecheck`、`bun run test:main`。

## 构建与发布验证

生产构建入口为工作区 `scripts/build/server.ts`，描述文件为 `scripts/build/server/descriptor.ts`，资源清单为 `scripts/build/config/server-prod-resources.json`。

在工作区根目录构建 Windows 本地产物或所有平台产物，不上传：

```powershell
bun scripts/build/server.ts --target=windows-x64 --no-upload
bun scripts/build/server.ts --target=all --no-upload
```

生产资源需包含目标平台的 Bun 运行时和完整数据库迁移，不得引入仅用于虚拟机环境的 Lima 或 `resources/vm/` 资源。资源整理和归档实现位于工作区 `packages/build-server-tools`。

涉及打包策略时，在工作区根目录检查：

```powershell
bun test packages/build-server-tools/tests/manifest-stage-archive.test.ts
bun test scripts/build/server/native-addon-policy.test.ts scripts/build/server/a2a-policy.test.ts
```

A2A 独立 Bundle 在 `apps/server` 构建和验证：

```powershell
bun run build:a2a
bun run verify:a2a-bundle
```

产物位于工作区 `dist/a2a-client/`。构建需包含实际使用的依赖，包括官方 Client 签名模块使用的 `jose`；验证应覆盖无祖先 `node_modules` 环境下的加载及协议操作，不能依赖发布后动态安装。

只构建 A2A Bundle 或前端扩展不会替换安装版的 Bun Server。修改 Server 或内置白名单后，应重建并将新的 Server 资源纳入安装包或对应更新产物。
