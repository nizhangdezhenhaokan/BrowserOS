# BrowserOS Agent

BrowserOS Agent 是同时支撑 **BrowserOS neo** 和 **BrowserOS** 两个浏览器项目的智能体服务平台，负责提供 AI Agent 运行能力、浏览器控制、MCP 工具调用及相关服务接口。

## 1. 项目概述

### 1.1 项目组成

| 项目 | 前端应用 | 后端服务 | 技术路线 |
|---|---|---|---|
| [BrowserOS neo](../../README.md) | `claw-app` | `claw-server-rust` | Rust Server |
| [BrowserOS](../../README.BrowserOS.md) | `app` | `server` | Bun / TypeScript Server |

两个项目共享部分开发基础设施，但采用不同的应用和服务端实现。

### 1.2 开发文档

项目配置、开发流程、技术栈及代码位置请参考：

- [BrowserOS neo 贡献指南](CONTRIBUTING.md)
- [BrowserOS 贡献指南](CONTRIBUTING.BrowserOS.md)
- [根目录贡献指南](../../CONTRIBUTING.md)：浏览器构建、CLA 及 PR 规范

本文档重点说明环境配置、Server 启动机制、开发规范、构建发布与测试方法。

---

## 2. 环境配置

### 2.1 环境变量管理

项目统一使用 Monorepo 根目录的两个环境变量文件，均被 Git 忽略。

| 文件 | 用途 |
|---|---|
| `.env.development` | 本地开发、测试、应用与 Server 运行、代码生成 |
| `.env.production` | 生产构建、发布与上传 |

对应模板：

```text
.env.development.example
.env.production.example
```

模板由 `@browseros/shared/env/registry` 自动生成。

**更新配置模板：**

修改 `packages/shared/src/env/registry.ts` 后执行：

```bash
bun run env:examples
```

CI 会检查生成文件与 Registry 是否一致，未同步更新将导致检查失败。

**迁移旧配置：**

对于仍使用各应用独立 `.env` 文件的旧项目，可以执行：

```bash
bun run env:migrate
```

该命令用于将旧环境变量配置合并到根目录。

### 2.2 环境变量配置区段

| 区段 | 配置文件 | 主要用途 |
|---|---|---|
| `dev-tools` | `.env.development` | CDP 协议、浏览器二进制路径、代码生成工具 |
| `app` | `.env.development` | 扩展配置、开发端口、Vite、Source Map、GraphQL |
| `claw` | `.env.development` | BrowserOS neo API 地址、用户数据目录、CDP 端口 |
| `server` | 开发和生产环境文件 | Server 配置、遥测、Sentry、日志级别、测试 |
| `upload` | `.env.production` | Cloudflare R2 凭证及存储桶 |

主要配置示例：

```env
# dev-tools
CDP_PROTOCOL_JSON=...
BROWSEROS_BINARY=...

# claw
BROWSERCLAW_DIR=...

# server
NODE_ENV=production
```

以上仅展示变量名称及格式，具体有效值由实际运行环境决定。

### 2.3 配置加载规则

生产构建和上传脚本通过 `@browseros/shared/env/*` 加载配置。

配置优先级：

```text
进程显式导出的环境变量
          ↓ 优先级高
.env.production
          ↓
配置缺失时立即报错
```

当必需配置缺失时，错误信息会指出：

- 缺失的配置 Key
- 所属配置 Section
- 对应的环境变量文件

---

## 3. Server 启动配置

### 3.1 Sidecar JSON 配置机制

BrowserOS 和 BrowserOS neo 的 Server 均通过 Sidecar JSON 文件读取启动配置。

启动参数：

```bash
--config <path>
```

Server 不直接使用独立命令行 Flags 或环境变量来读取这些启动配置字段。

配置文件由以下启动方式自动生成：

- `tools/dev`
- Dogfood 开发运行环境
- Chromium 管理的 Server 启动流程

### 3.2 Sidecar 配置字段

| 字段 | 作用 |
|---|---|
| `ports.server` | HTTP Server 端口，提供 MCP、聊天和健康检查接口 |
| `ports.cdp` | Chromium DevTools Protocol 端口 |
| `ports.proxy` | Chromium 提供的浏览器代理端口 |
| `directories.resources` | 打包资源根目录 |
| `directories.execution` | 运行时执行、日志及配置目录 |
| `instance.*` | 可选的浏览器和客户端实例元数据 |

### 3.3 默认端口

| 服务 | 默认端口 |
|---|---|
| HTTP Server | `9100` |
| Chromium CDP | `9000` |
| Extension | `9300` |

这些是本地默认端口。开发环境 Supervisor 可能动态分配其他端口，具体以启动配置和贡献指南为准。

---

## 4. 开发规范

### 4.1 Bun

项目使用 Bun 作为 JavaScript / TypeScript 的运行时及包管理工具。

常用命令：

```bash
# 安装依赖
bun install

# 执行脚本
bun run <script>

# 运行测试
bun test
```

### 4.2 TypeScript 类型检查

项目通过以下命令进行类型检查：

```bash
bun run typecheck
```

该命令使用基于 Go 实现的原生 TypeScript 7 编译器。

与编辑器中使用的经典 TypeScript 编译器不同，该编译器不会自动加载所有发现的 `@types/*` 包。

因此，每个 Package 的 `tsconfig` 都需要显式声明必要的环境类型。

例如：

```json
{
  "compilerOptions": {
    "types": ["node", "bun"]
  }
}
```

根目录默认配置：

```json
["node", "bun"]
```

如果新建 Package 时遗漏相关类型声明，可能出现：

```text
Cannot find name 'Bun'
Cannot find name 'process'
```

**解决方法：** 在对应 Package 的 `compilerOptions.types` 中增加所需类型包。

建议编辑器也使用相应的原生 TypeScript 7 支持，使本地诊断与 CI 保持一致。

---

## 5. 构建与发布

### 5.1 常用构建命令

| 命令 | 功能 |
|---|---|
| `bun run build` | 构建 Server 和 Agent |
| `bun run build:server` | 构建各目标平台的 Server 资源并上传 R2 |
| `bun run build:claw-server` | 构建 BrowserOS neo Rust Server 的五个平台版本并上传 R2 |
| `bun run build:agent` | 构建 Agent Extension |

### 5.2 BrowserOS Server 构建

**构建输出目录：**

```text
dist/prod/server/<target>/
```

生成的 ZIP 文件位于：

```text
dist/prod/server/
```

**构建命令：**

```bash
# 构建所有目标
bun scripts/build/server.ts --target=all

# 指定目标平台
bun scripts/build/server.ts --target=darwin-arm64,linux-x64

# 指定资源清单
bun scripts/build/server.ts \
  --target=all \
  --manifest=scripts/build/config/server-prod-resources.json

# 只进行本地构建，不上传
bun scripts/build/server.ts --target=all --no-upload
```

### 5.3 BrowserOS neo Rust Server 构建

Rust 构建器运行于 macOS，生成与 `release-claw-server.yml` 相同的五个平台资源包。

**支持平台：**

| 平台 | 架构 | 构建方式 |
|---|---|---|
| macOS | ARM64 | Cargo + Xcode |
| macOS | x64 | Cargo + Xcode |
| Linux | ARM64 | Zig，最低 glibc 2.17 |
| Linux | x64 | Zig，最低 glibc 2.17 |
| Windows | x64 | MSVC ABI + cargo-xwin |

#### 5.3.1 构建工具链安装

以下命令在 macOS 构建主机上执行，工具链通常只需安装一次。

```bash
# Xcode 命令行工具
xcrun --find clang || xcode-select --install

# 安装工具链依赖
brew install rustup zig llvm cmake nasm

# 初始化 Rust
rustup-init

# 配置 LLVM
export PATH="$(brew --prefix llvm)/bin:$PATH"

# 安装跨平台构建工具
cargo install --locked cargo-zigbuild --version 0.23.0
cargo install --locked cargo-xwin --version 0.23.0

# 添加目标平台
rustup target add \
  aarch64-apple-darwin \
  x86_64-apple-darwin \
  aarch64-unknown-linux-gnu \
  x86_64-unknown-linux-gnu \
  x86_64-pc-windows-msvc
```

构建脚本会在正式编译前检查目标平台所需的工具和 Rust Target。

缺少依赖时，会输出对应的安装命令。

首次使用 `cargo-xwin` 时，还会下载并缓存：

- Microsoft CRT
- Windows SDK

#### 5.3.2 Rust Server 构建命令

**构建所有目标平台：**

```bash
bun scripts/build/claw-server-rust.ts --target=all --ci
```

构建全部五个平台，不需要 R2 凭证。

**构建指定平台：**

```bash
bun scripts/build/claw-server-rust.ts \
  --target=darwin-arm64 \
  --no-upload
```

仅构建 macOS ARM64，并将产物保存在本地。

### 5.4 构建产物上传规则

**Rust Server 构建默认启用 R2 上传。**

如果未提供以下任一参数：

```text
--ci
--no-upload
```

构建完成后会自动将 ZIP 上传到 Cloudflare R2。

| 参数 | 作用 |
|---|---|
| `--ci` | 构建时不执行 R2 上传 |
| `--no-upload` | 禁用上传，仅保留本地产物 |

本地开发和测试时，建议显式添加 `--no-upload`，避免意外触发上传流程。

生产上传所需凭证由 `.env.production` 或优先级更高的进程环境变量提供。

---

## 6. 测试与验证

### 6.1 完整测试

在项目根目录执行：

```bash
bun test
```

或者：

```bash
bun run test:main
```

### 6.2 BrowserOS Server 定向测试

进入 Server 目录：

```bash
cd apps/server
```

执行所需测试：

| 命令 | 测试范围 |
|---|---|
| `bun run test:tools` | MCP 工具接口 |
| `bun run test:cdp` | CDP 与浏览器控制 |
| `bun run test:integration` | 集成及端到端测试 |

根据修改范围选择合适的测试命令，避免每次都运行完整测试套件。

---

## 7. 许可证

项目采用 **AGPL-3.0** 开源许可证，与仓库中的其他项目保持一致。

完整许可证请查看：[LICENSE](../../LICENSE)。

---

## 附录：常用命令速查

| 操作 | 命令 |
|---|---|
| 安装依赖 | `bun install` |
| 生成环境变量模板 | `bun run env:examples` |
| 迁移旧环境变量 | `bun run env:migrate` |
| 类型检查 | `bun run typecheck` |
| 完整构建 | `bun run build` |
| 构建 Server | `bun run build:server` |
| 构建 Rust Server | `bun run build:claw-server` |
| 构建 Agent Extension | `bun run build:agent` |
| 运行测试 | `bun test` |
| 主测试套件 | `bun run test:main` |

**说明：** 具体构建平台、上传凭证及 Server 端口以实际构建配置和运行环境为准。

## 8. 项目目录架构

本项目采用 **Monorepo（单一代码仓库）** 管理多个应用、共享库、开发工具和构建流程。

仓库同时包含两套浏览器智能体实现：

- **GensideAI / BrowserOS**：以 `apps/app` 和 `apps/server` 为核心，采用 WXT、React、Bun 和 TypeScript 技术栈。
- **BrowserOS neo**：以 `apps/claw-app` 和 `apps/claw-server-rust` 为核心，采用 Rust Server 架构。

两套应用共享部分基础设施，但各自拥有独立的前端、后端和构建流程。

### 8.1 仓库整体结构

```text
BrowserOS/
│
├── apps/                 # 应用程序
│   ├── app/              # GensideAI 浏览器扩展
│   ├── server/           # GensideAI Bun 后端
│   ├── app-onboard/      # GensideAI 首次使用引导
│   ├── claw-app/         # BrowserOS neo 扩展
│   ├── claw-server-rust/ # BrowserOS neo Rust 后端
│   ├── claw-onboard/     # BrowserOS neo 首次使用引导
│   └── cli/              # Go 命令行客户端
│
├── packages/             # TypeScript 共享库
├── crates/               # Rust 共享库
├── contracts/            # API 与 MCP 接口契约
│
├── scripts/              # 构建、代码生成和发布脚本
├── tools/                # 开发与测试辅助工具
├── ci/                   # CI 测试调度
│
├── resources/            # 程序运行及分发资源
├── docs/                 # 项目文档
├── third_party/          # 第三方辅助程序
├── vendor/               # 仓库内置工具
│
├── dist/                 # 生产构建产物
├── out/                  # 本地输出及日志
├── node_modules/         # JavaScript 依赖
│
└── 配置文件                # Bun、Rust、TypeScript、构建等配置
```

| 顶层目录 | 主要职责 |
|---|---|
| `apps/` | 可独立运行或构建的应用程序 |
| `packages/` | TypeScript 共享功能库 |
| `crates/` | Rust 共享功能库 |
| `contracts/` | API 和 MCP 接口契约及兼容性验证 |
| `scripts/` | 构建、生成、测试和发布脚本 |
| `tools/` | 开发环境和内部测试工具 |
| `ci/` | 持续集成与测试调度 |
| `resources/` | 随程序分发或运行时使用的资源 |
| `docs/` | 项目补充文档 |
| `third_party/` | 第三方辅助程序 |
| `vendor/` | 仓库内置的外部运行工具 |
| `dist/`、`out/` | 构建产物、执行输出和日志 |

---

### 8.2 应用层：`apps/`

`apps/` 存放可独立运行或构建的应用，是整个 Monorepo 的主要业务实现层。

#### 8.2.1 应用列表

| 目录 | 所属项目 | 主要职责 |
|---|---|---|
| `apps/app/` | GensideAI | 浏览器扩展，包括新标签页、聊天侧边栏、设置和专家智能体管理 |
| `apps/server/` | GensideAI | Bun 后端，负责模型调用、Agent 执行、会话、技能、定时任务、ACP、A2A |
| `apps/app-onboard/` | GensideAI | 独立的首次使用引导页面，使用 Vite 构建 |
| `apps/claw-app/` | BrowserOS neo | 扩展控制台，展示执行过程、连接、审计和回放 |
| `apps/claw-server-rust/` | BrowserOS neo | Rust 后端，提供 MCP、浏览器控制、执行会话和审计服务 |
| `apps/claw-onboard/` | BrowserOS neo | 独立首次使用引导页面 |
| `apps/cli/` | 命令行工具 | Go 客户端，支持标签页、快照、点击、输入、截图及安装更新 |

#### 8.2.2 GensideAI 前端：`apps/app/`

基于 WXT 和 React 构建，负责浏览器扩展的所有用户交互界面。

**主要目录结构：**

```text
apps/app/
├── entrypoints/          # 浏览器扩展入口
│   ├── app/              # 完整应用页面
│   ├── sidepanel/        # 聊天侧边栏入口
│   ├── background/       # 扩展后台逻辑
│   ├── content.ts        # 网页内容脚本
│   └── selection.content.ts
│
├── screens/              # 页面级 UI
│   ├── mcp-settings/     # MCP、技能、专家管理
│   └── sidepanel/        # 侧边栏聊天界面
│
├── modules/              # 业务功能模块
├── components/           # 可复用 UI 组件
├── hooks/                # React Hooks
├── lib/                  # 基础工具与通信
│
├── schema/               # GraphQL Schema
├── generated/            # 自动生成代码
├── assets/               # 构建资源
├── public/               # 静态资源
├── styles/               # 样式和主题
│
├── wxt.config.ts         # WXT 构建配置
├── web-ext.config.ts     # 浏览器开发配置
├── codegen.ts            # GraphQL 代码生成
└── components.json       # UI 组件生成配置
```

**目录职责：**

| 目录或文件 | 主要职责 |
|---|---|
| `entrypoints/` | 浏览器扩展各运行入口 |
| `entrypoints/app/` | 完整应用页面，对应 `app.html` |
| `entrypoints/sidepanel/` | 侧边栏入口与专用样式，包括 `sidepanel.css` |
| `entrypoints/background/` | 事件监听、消息通信及侧边栏控制 |
| `entrypoints/content.ts` | 注入网页的内容脚本 |
| `entrypoints/selection.content.ts` | 网页选中文本处理 |
| `screens/` | 按页面组织侧边栏、设置、新标签页、定时任务等 |
| `screens/mcp-settings/` | MCP、技能和专家智能体管理 UI |
| `screens/sidepanel/` | AI 聊天侧边栏页面及组件 |
| `modules/` | 聊天、模型、会话、工作区等业务逻辑及状态 |
| `components/` | 通用 UI、布局和聊天组件 |
| `hooks/` | 通用 React Hooks |
| `lib/` | 浏览器接口、消息通信、存储和辅助函数 |
| `assets/`、`public/`、`styles/` | 图片字体、静态资源和全局样式 |
| `schema/`、`generated/` | GraphQL 声明及生成代码 |
| `wxt.config.ts` | 扩展构建、Manifest 和 Vite 配置 |
| `web-ext.config.ts` | 开发时浏览器启动配置 |
| `codegen.ts` | GraphQL 代码生成配置 |
| `components.json` | UI 组件生成工具配置 |

#### 8.2.3 GensideAI 后端：`apps/server/`

使用 Bun 和 TypeScript 实现，提供 AI 模型调用、Agent 执行、工具管理、浏览器控制和通信服务。

内部按**服务入口、业务能力、基础设施、工具执行**组织。

**启动与配置：**

| 文件 | 职责 |
|---|---|
| `src/index.ts` | Server 启动入口 |
| `src/main.ts` | 应用生命周期，包括数据库初始化、CDP 连接、HTTP 服务启动及关闭清理 |
| `src/config.ts` | 启动配置读取和校验 |
| `src/env.ts` | 构建时内联环境配置 |
| `src/compiled-bootstrap.ts` | 独立可执行程序启动入口 |
| `src/rpc.ts` | 向前端导出强类型接口定义 |
| `src/version.ts` | Server 版本信息 |

**核心业务模块：**

| 目录 | 职责 |
|---|---|
| `src/agent/` | 内置智能体、系统 Prompt、工具循环和上下文管理 |
| `src/api/` | HTTP 路由、中间件和业务服务 |
| `src/a2a/` | A2A Client、专家注册、任务委派和网络策略 |
| `src/a2a/sdk/` | 引入的上游 A2A SDK 源码 |
| `src/a2a/experts/` | GensideAI 自有专家注册、持久化和委派逻辑 |
| `src/lib/agents/` | ACP 智能体运行及宿主进程接入 |
| `src/lib/clients/` | 模型提供商、OAuth 及相关客户端 |
| `src/lib/providers/` | 模型提供商配置管理 |
| `src/lib/conversations/` | 会话持久化 |
| `src/lib/db/` | 数据库、表结构和迁移 |
| `src/lib/skills/` | 技能发现、加载及运行支持 |
| `src/lib/schedules/` | 定时任务逻辑 |

**工具与测试：**

| 目录 | 职责 |
|---|---|
| `src/tools/filesystem/` | 文件系统操作工具 |
| `src/tools/python/` | Python 执行能力 |
| `tests/` | 单元测试、接口测试、浏览器测试及测试资源 |

---

### 8.3 共享能力层：`packages/`、`crates/`、`contracts/`

共享能力层用于封装跨应用复用的基础设施，减少各应用重复实现。

#### 8.3.1 TypeScript 共享库：`packages/`

| 目录 | 功能 |
|---|---|
| `acpx-ai-provider/` | 将 ACP Agent Runtime 适配为 Vercel AI SDK 模型接口，支持消息转换和流式输出 |
| `agent-mcp-manager/` | 为不同 AI 编程工具添加、关联和移除 MCP 服务配置 |
| `browser-core/` | 浏览器控制核心，提供 CDP、页面、会话、导航和内容读取能力 |
| `browser-mcp/` | 将浏览器能力封装为 MCP 工具，并处理参数、结果及不可信内容边界 |
| `build-server-tools/` | Server 编译、资源整理、压缩、打包和上传的共享工具 |
| `cdp-protocol/` | CDP 协议类型及生成代码 |
| `claw-api/` | 根据 API 契约生成的 TypeScript DTO、枚举等类型 |
| `claw-api-client/` | BrowserOS neo 强类型 HTTP 客户端 |
| `diagnostics/` | 诊断数据、通信结构及诊断界面 |
| `onboarding-video/` | 基于 Remotion 的首次使用演示动画组件 |
| `shared/` | 公共常量、TypeScript 类型、Zod Schema、环境变量定义 |

#### 8.3.2 Rust 共享库：`crates/`

| 目录 | 功能 |
|---|---|
| `browseros-cdp/` | Rust CDP 通信和协议绑定 |
| `browseros-core/` | Rust 浏览器控制核心，包括页面、窗口、输入、快照、截图和导航 |
| `browseros-mcp/` | Rust MCP 服务及浏览器工具 |
| `claw-api/` | Rust API 通信类型 |
| `harness-integrations/` | 外部智能体工具连接管理，包括 MCP 配置及技能关联 |

#### 8.3.3 接口契约：`contracts/`

| 目录 | 功能 |
|---|---|
| `contracts/claw-api/` | BrowserOS neo HTTP API 定义，包括 OpenAPI、路径、Schema、响应及测试样例 |
| `contracts/claw-mcp/` | MCP 行为契约测试，使用测试页面、真实浏览器和 Rust Server 验证工具行为 |

**架构区别：**

- `packages/` 主要服务 TypeScript 生态及相关应用。
- `crates/` 主要服务 Rust 生态及 BrowserOS neo。
- `contracts/` 定义跨模块通信规则，并用于验证接口兼容性。

---

### 8.4 工程工具层：`scripts/`、`tools/`、`ci/`

负责构建、代码生成、自动化测试、开发环境管理及发布。

#### 8.4.1 工程脚本：`scripts/`

| 目录或文件 | 主要职责 |
|---|---|
| `scripts/a2a/` | 构建独立 A2A Client Bundle，并校验打包依赖 |
| `scripts/build/` | 应用生产构建、资源打包与上传 |
| `scripts/build/server/` | Bun Server 构建描述和策略 |
| `scripts/build/claw-server-rust/` | Rust Server 编译、目标平台与产物处理 |
| `scripts/build/config/` | 构建资源清单 |
| `scripts/codegen/` | CDP、Claw API 等代码生成 |
| `scripts/dev/` | 界面快照、截图、页面检查等开发辅助工具 |
| `scripts/env/` | 环境变量模板生成及旧配置迁移 |
| `scripts/release/` | 发布流程、更新快照、发布 PR 及验证 |
| `scripts/generate-models.ts` | 生成模型相关数据 |
| `scripts/patch-windows-exe.ts` | Windows 可执行文件资源处理 |
| `scripts/run-bun-test.ts` | Bun 测试执行封装 |
| `scripts/run-cargo-test.ts` | Rust 测试执行封装 |
| `scripts/run-test-suite.ts` | 统一测试套件入口 |
| `scripts/ignored/` | 当前本机存在的构建缓存，如 TypeScript 增量缓存 |

#### 8.4.2 开发与 CI 工具

| 目录 | 主要职责 |
|---|---|
| `tools/dev/` | Go 开发环境管理工具，负责浏览器、Server 和开发进程 |
| `tools/dogfood/` | 内部体验测试，使用独立配置和浏览器用户数据验证开发版本 |
| `ci/` | 根据代码变更计算并调度需要运行的测试套件 |
| `docs/` | 项目补充文档，包括本地技能说明 |

---

### 8.5 运行资源与构建产物

将程序需要的资源与本地生成的缓存、产物分开管理。

#### 8.5.1 运行和分发资源

| 目录 | 功能 |
|---|---|
| `resources/` | 随程序分发或运行时使用的资源 |
| `resources/skills/` | 打包分发的技能，目前包含 `browserclaw/SKILL.md` |
| `resources/.skills/` | 当前本地技能目录 |
| `third_party/bin/` | 第三方辅助程序，目前包括 `rcedit-x64.exe` |
| `vendor/bun/` | 仓库内置 Bun 可执行文件，目前为 `bun.exe` |

#### 8.5.2 构建产物和缓存

| 目录 | 功能 |
|---|---|
| `node_modules/` | Bun 安装的 JavaScript/TypeScript 依赖 |
| `.bun-cache/` | Bun 本地缓存 |
| `.fallow/` | Fallow 静态分析缓存 |
| `dist/` | 生产构建产物 |
| `dist/a2a-client/` | 独立 A2A Client Bundle |
| `dist/prod/` | 各产品服务和资源包的生产产物 |
| `out/` | 本地运行输出、日志、临时配置及验证截图 |
| 各应用的 `.wxt/` | WXT 自动生成的配置和类型 |
| 各应用的 `dist/` | 对应应用的构建产物 |

---

### 8.6 根目录配置与开发辅助文件

根目录主要用于统一管理 Monorepo 工作区、工具链、环境变量、运行配置及开发规范。

#### 8.6.1 工作区与编译配置

| 文件 | 用途 |
|---|---|
| `package.json` | Bun 工作区、统一命令、开发依赖和工具版本 |
| `bun.lock` | JavaScript/TypeScript 依赖锁定 |
| `bunfig.toml` | Bun 安装、依赖链接和测试配置 |
| `Cargo.toml` | Rust 工作区、共享依赖与编译配置 |
| `Cargo.lock` | Rust 依赖锁定 |
| `tsconfig.json` | TypeScript 公共编译选项和项目引用 |
| `turbo.json` | 工作区任务依赖、缓存和环境变量传递 |

#### 8.6.2 代码质量与 Git 规范

| 文件 | 用途 |
|---|---|
| `biome.json` | TypeScript、JavaScript、JSON 等格式化和代码检查 |
| `.fallowrc.json` | 未使用文件、导出和依赖的静态分析规则 |
| `lefthook.yml` | Git 提交钩子、格式检查和提交信息规则 |
| `.gitignore` | Git 忽略规则 |
| `.gitattributes` | Git 文件属性及第三方二进制 LFS 配置 |
| `.npmrc` | 包管理器规则，包括严格运行环境检查 |

#### 8.6.3 环境变量与服务配置

| 文件 | 用途 |
|---|---|
| `.env.development` | 本机开发配置，Git 忽略 |
| `.env.production` | 本机生产构建配置，Git 忽略；包含 A2A 打包白名单配置 |
| `.env.development.example` | 自动生成的开发环境配置模板 |
| `.env.production.example` | 自动生成的生产环境配置模板 |
| `config.dev.json` | 本地 Server 启动配置，包括端口、资源和执行目录 |
| `config.sample.json` | Server 启动配置示例 |
| `process-compose.yaml` | 开发进程编排，包括依赖安装、Server 和代码生成 |
| `server.json` | MCP 服务发布元数据，包括名称、版本、包和传输声明 |
| `skills-lock.json` | 开发技能来源和版本摘要锁定信息 |

#### 8.6.4 项目文档及许可证

| 文件 | 用途 |
|---|---|
| `README.md` | 工作区总说明 |
| `CONTRIBUTING.BrowserOS.md` | GensideAI / BrowserOS 开发指南 |
| `CONTRIBUTING.md` | BrowserOS neo 开发指南 |
| `LICENSE` | 项目许可证 |
| `CLA.md` | 贡献者许可协议 |
| `CLAUDE.md` | AI 编程助手的项目开发说明 |

#### 8.6.5 隐藏的开发配置目录

| 目录 | 用途 |
|---|---|
| `.agents/skills/` | AI 编程助手使用的开发技能，目前包括 `ai-sdk` |
| `.claude/commands/` | Claude 开发命令，例如代码审查 |
| `.claude/skills/` | Claude 开发技能，例如界面测试 |
| `.config/` | Worktrunk 工作树管理配置 |
| `.vscode/` | VS Code 调试配置，包括 Bun Server 启动调试项 |

---

### 8.7 关键模块关系

从整体职责来看，当前仓库主要分为两条应用技术路线。

**GensideAI / BrowserOS：**

```text
apps/app/
    │
    │ 用户交互与 API 请求
    ▼
apps/server/
    │
    ├── src/agent/              Agent 执行
    ├── src/a2a/                远端专家智能体
    ├── src/lib/agents/         ACP 智能体接入
    ├── src/lib/skills/         技能管理
    ├── src/lib/conversations/  会话持久化
    └── src/tools/              工具执行
    │
    ▼
packages/
    ├── acpx-ai-provider/       ACP → AI SDK
    ├── browser-core/           浏览器控制
    ├── browser-mcp/            MCP 工具
    └── shared/                 公共类型与配置
```

**BrowserOS neo：**

```text
apps/claw-app/
    │
    │ API 通信
    ▼
apps/claw-server-rust/
    │
    ▼
crates/
    ├── browseros-cdp/          CDP 协议
    ├── browseros-core/         浏览器控制
    ├── browseros-mcp/          MCP 服务
    ├── claw-api/               API 类型
    └── harness-integrations/   外部智能体集成
    │
    ▼
contracts/
    ├── claw-api/               HTTP API 契约
    └── claw-mcp/               MCP 行为契约
```

以上为按模块职责整理的逻辑关系，便于理解系统结构，不代表已经逐项验证实际代码依赖。

### 8.8 目录定位总结

| 开发任务 | 优先查看的位置 |
|---|---|
| 修改 GensideAI UI | `apps/app/` |
| 修改 GensideAI Agent 执行逻辑 | `apps/server/src/agent/` |
| 修改 A2A 专家注册与调用 | `apps/server/src/a2a/` |
| 修改 ACP 智能体接入 | `apps/server/src/lib/agents/`、`packages/acpx-ai-provider/` |
| 修改模型提供商 | `apps/server/src/lib/providers/`、`src/lib/clients/` |
| 修改 MCP 工具 | `packages/browser-mcp/`、`apps/server/src/tools/` |
| 修改浏览器控制 | `packages/browser-core/` |
| 修改会话及数据库 | `apps/server/src/lib/conversations/`、`src/lib/db/` |
| 修改技能系统 | `apps/server/src/lib/skills/` |
| 修改 BrowserOS neo 后端 | `apps/claw-server-rust/`、`crates/` |
| 修改构建或发布流程 | `scripts/build/`、`scripts/release/` |
| 修改环境变量定义 | `packages/shared/src/env/registry.ts` |
| 查找应用打包资源 | `resources/` |
| 查看生产构建产物 | `dist/` |

本章描述的是当前 BrowserOS/GensideAI Monorepo 的目录职责。后续如果进行原生 Harness 重构，可以继续以这些模块为基础梳理迁移边界，而不必将当前目录结构视为最终 Harness 架构。