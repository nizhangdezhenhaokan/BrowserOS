# BrowserOS Agent App 目录说明

`packages/browseros-agent/apps/app/` 是 BrowserOS 的浏览器扩展前端，包名为 `@browseros/app`，基于 WXT、React、TypeScript 和 Tailwind CSS 构建。当前扩展在 Manifest 中的名称是「智慧小财神」。

这里提供应用主页、侧边栏聊天、模型与智能体配置、MCP 连接、定时任务和技能录制入口。本地 [BrowserOS Server](../server/) 提供 Agent 执行和工具服务；扩展负责界面、浏览器事件、页面注入和与服务通信。

本文按当前源码说明各个子文件夹的用途，路径均相对于 `apps/app/`。

## 1. 整体结构

```text
app/
├── entrypoints/    # 扩展入口：应用页、侧边栏、后台和内容脚本
├── screens/        # 按功能组织的完整页面
├── modules/        # 业务数据请求、状态管理和 React Hooks
├── components/     # 页面之间复用的界面组件
├── lib/            # 浏览器适配、通信、存储和公共工具
├── hooks/          # 通用 React Hooks
├── assets/         # 通过代码导入、参与打包的图片与图标
├── public/         # 按原路径复制到扩展产物的静态资源
├── styles/         # 全局样式、主题和字体声明
├── schema/         # GraphQL Schema 源文件
├── generated/      # GraphQL 自动生成代码
├── .wxt/           # WXT 自动生成的类型与配置
├── dist/           # 扩展构建产物及 Source Map 归档
└── node_modules/   # 当前工作区依赖
```

阅读代码可以从 `entrypoints/` 开始，沿着页面引用找到 `screens/`，再查看 `modules/` 的业务逻辑以及 `lib/` 的通信、存储实现。页面复用的界面放在 `components/`。

## 2. entrypoints：扩展从哪里启动

WXT 根据这里的目录和文件识别扩展入口。页面入口通常由 `index.html`、`main.tsx` 和 `App.tsx` 组成，分别负责 HTML 容器、React 初始化和路由。

| 子目录 / 文件 | 用途 | 主要阅读位置 |
| --- | --- | --- |
| `entrypoints/app/` | 完整应用页，构建为 `app.html`。主页、设置、定时任务、引导等功能通过同一页面的 Hash 路由访问。 | `App.tsx` 查看路由；`main.tsx` 查看主题、查询缓存、分析等初始化。 |
| `entrypoints/sidepanel/` | 浏览器原生侧边栏页面，构建为 `sidepanel.html`，承载聊天界面。 | `App.tsx` 引入聊天页面；`sidepanel.css` 管理侧边栏专用样式。 |
| `entrypoints/background/` | 扩展后台 Service Worker。监听浏览器事件与消息，管理侧边栏、会话订阅、定时任务同步、旧数据迁移和诊断注册。 | `index.ts`；`scheduledJobRuns.ts` 处理定时任务运行。 |
| `entrypoints/glow.content/` | 注入网页的 Agent 执行反馈脚本，显示边缘发光效果、停止按钮及完成反馈。 | `index.ts`；`GlowMessage.ts` 定义消息类型。 |
| `entrypoints/content.ts` | 普通网页内容脚本，挂载「智慧小财神」悬浮入口和专业智能体证据浮层。 | 具体实现位于 `lib/browseros/`。 |
| `entrypoints/selection.content.ts` | 监听网页选中文字，按标签页保存文本、页面标题和 URL，供聊天上下文使用。 | 数据存储位于 `lib/selected-text/`。 |

当前没有独立的 `entrypoints/newtab/`、`entrypoints/options/` 或 `entrypoints/onboarding/`；相关页面集中在 `entrypoints/app/` 的路由中。

## 3. screens：每个功能页面在哪里

这里按用户看到的功能组织代码，包含页面及其专用子组件、辅助函数和 Hooks。下表中的应用路由均为 `app.html#` 后的路径。

| 子目录 | 用途 | 路由 / 使用位置 |
| --- | --- | --- |
| `screens/agent-command/` | 应用首页的任务输入和会话发起界面。 | `/home` |
| `screens/newtab/` | 主页与新标签页相关界面，包括聊天、最近访问、任务结果及个性化。 | `/home` 的布局与子页面 |
| `screens/sidepanel/` | 侧边栏聊天、消息展示、工具执行过程和会话历史。 | `sidepanel.html`，部分组件也被其他页面复用 |
| `screens/ai-settings/` | 模型提供商和聊天目标配置，包括 API Key、模型选择、OAuth、ACP 编程智能体及默认目标。 | `/settings/ai` |
| `screens/mcp-settings/` | MCP 服务与工具、集成、技能、A2A 专业智能体及采集服务配置。 | `/settings/mcp` |
| `screens/connect-mcp/` | 连接应用与 MCP 服务，包含自定义 MCP 添加对话框。 | `/connect-apps` |
| `screens/customization/` | 外观和工具栏设置。 | `/settings/customization` |
| `screens/scheduled-tasks/` | 定时任务列表、创建、技能选择和运行结果展示。 | `/scheduled` |
| `screens/skill-recorder/` | 浏览器自动化中心，本地管理任务、启动独立录制器和关联已保存技能。 | `/skill-recorder` |
| `screens/onboarding-ai/` | 首次配置 AI 的引导页。 | `/onboarding/ai` |
| `screens/features/` | 产品功能介绍与视频展示。 | `/features` |

进一步细分的目录：

| 子目录 | 用途 |
| --- | --- |
| `screens/newtab/index/` | 主页内容组件，如聊天、品牌展示、最近访问、导入提示和任务结果。 |
| `screens/newtab/layout/` | 主页布局、焦点区域及路由辅助逻辑。 |
| `screens/newtab/personalize/` | 个性化配置页面和模板，对应 `/home/personalize`。 |
| `screens/sidepanel/index/` | 聊天主界面及专用组件，如输入区、消息操作、工具批次、选中文字和历史浮层。 |
| `screens/sidepanel/history/` | 会话历史界面。 |
| `screens/sidepanel/history/components/` | 历史会话的分组、列表、条目及格式化工具。 |
| `screens/sidepanel/history/local/` | 本地会话历史视图。 |
| `screens/ai-settings/graphql/` | AI 设置相关 GraphQL 文档定义，供代码生成扫描。 |

诊断页路由为 `/settings/diagnostics`，组件来自共享包 `@browseros/diagnostics/view`，因此本目录没有对应的 `screens/diagnostics/`。

## 4. modules：业务数据和状态如何组织

这里封装功能领域的数据请求、状态协调和 React Hooks。常见命名中，`*.api.ts` 负责请求，`*.hooks.ts` 负责 React 集成，`*.helpers.ts` 负责辅助逻辑。

| 子目录 | 用途 |
| --- | --- |
| `modules/agents/` | ACP 智能体的查询、创建、更新和探测，以及 A2A 智能体请求与响应处理。 |
| `modules/browseros/` | 在 React 中获取本地 Agent Server 地址和浏览器能力信息。 |
| `modules/chat/` | 聊天核心逻辑：会话上下文、请求构造、消息流、恢复与持久化、聊天目标选择和执行历史跟踪。 |
| `modules/chat-actions/` | 输入框交互，包括模式切换、附加标签页、提交消息和停止执行。 |
| `modules/conversations/` | 会话列表查询、历史列表组织和当前会话上下文。 |
| `modules/llm-providers/` | 模型提供商的服务端读写、查询刷新、OAuth 流程和授权状态。 |
| `modules/local-first-migration/` | 将旧扩展存储中的模型配置、默认提供商、定时任务和运行记录迁移到本地服务，包含等待服务就绪及迁移标记管理。 |
| `modules/schedules/` | 定时任务及运行记录的 API 请求、React Hooks、辅助逻辑和变更通知。 |
| `modules/skill-recorder/` | 调用本地服务的 `/skill-recorder/launch`，校验启动结果并处理错误。 |
| `modules/skills/` | 技能相关 API 请求。 |
| `modules/workspace/` | 工作目录选择、最近目录和当前选中目录的状态管理。 |

## 5. components：哪些界面可以复用

| 子目录 | 用途 |
| --- | --- |
| `components/agents/` | 智能体品牌标识、适配器图标和页面提示。 |
| `components/ai-elements/` | AI 交互组件，如消息、Markdown、代码块、推理过程、工具调用、引用、输入框和工作流画布。 |
| `components/chat/` | 业务聊天组件，如模型/智能体选择、专业证据引用和临时凭据提示。 |
| `components/chat/__fixtures__/` | 聊天组件测试或预览所用的示例数据。 |
| `components/cloud-sync/` | 云同步功能退役后的提示组件。 |
| `components/elements/` | 应用级小组件，如标签页选择、工作目录选择、主题切换和应用选择。 |
| `components/layout/` | 应用侧栏、设置侧栏和聊天页面的整体布局。 |
| `components/mcp/` | MCP 服务图标、API Key 对话框等共享组件。 |
| `components/promo/` | Product Hunt 等推广展示组件及展示状态存储。 |
| `components/sidebar/` | 应用与设置导航侧栏，包含品牌、历史和用户区域。 |
| `components/ui/` | 基础 UI 控件，如按钮、输入框、对话框、菜单、标签页、滚动区和 Markdown 编辑器。 |
| `components/ui/svgs/` | 以 React 组件形式维护的品牌 SVG 图标。 |

根目录下的 `components/theme-provider.tsx` 提供主题上下文。

## 6. lib：浏览器、通信、存储和工具

这里提供接口与基础能力，`modules/` 则围绕具体业务组织数据和状态。`lib/` 也包含 Provider 和少量 Hooks，并非所有文件都是纯工具函数。

| 子目录 | 用途 |
| --- | --- |
| `lib/analytics/` | PostHog 初始化、分析上下文和身份处理。 |
| `lib/auth/` | 会话存储和兼容用的认证上下文；当前 `AuthProvider` 在挂载时清理旧云端身份。 |
| `lib/browseros/` | BrowserOS 原生 API 适配与类型、服务地址发现、能力检测、浏览器偏好、侧边栏开关、标签页与会话绑定、网页悬浮入口、证据浮层和临时凭据处理。 |
| `lib/build/` | 构建辅助逻辑，负责将 Source Map 从扩展产物移出并归档。 |
| `lib/chat-actions/` | 聊天操作的数据类型及浏览器操作上下文构造。 |
| `lib/cloud-sync/` | 云同步退役提示的关闭状态存储。 |
| `lib/constants/` | 产品地址、媒体地址、快捷键、埋点事件名和旧扩展 ID 等常量。 |
| `lib/conversations/` | 会话历史格式化和活动会话缓冲辅助逻辑。 |
| `lib/diagnostics/` | 诊断消息交互的测试；诊断实现主要由共享 diagnostics 包提供。 |
| `lib/execution-history/` | 执行历史的数据类型、规范化、变更标识和本地存储。 |
| `lib/graphql/` | 提供 React Query 上下文，并通过 IndexedDB 持久化查询缓存。 |
| `lib/llm-providers/` | 提供商类型、模板、图标、模型元数据、配置存储与备份、连接测试及 OAuth 辅助逻辑。 |
| `lib/mcp/` | MCP 客户端、工具查询和服务配置存储。 |
| `lib/messaging/` | 扩展各运行环境之间的消息协议与请求封装，具体分类见下表。 |
| `lib/metrics/` | 通过 BrowserOS 适配器上报事件，并附加扩展和浏览器版本。 |
| `lib/onboarding/` | 引导相关存储，如认证完成后的跳转路径。 |
| `lib/personalization/` | 主页个性化设置存储。 |
| `lib/rpc/` | 本地服务的类型化 Hono 客户端，以及 React 客户端上下文。 |
| `lib/schedules/` | 定时任务的闹钟、消息构造、运行响应、模型解析、存储和后台同步机制。 |
| `lib/search-actions/` | 保存从搜索入口交给侧边栏处理的请求。 |
| `lib/selected-text/` | 按标签页保存网页选中文字。 |
| `lib/sentry/` | 错误监控初始化、敏感信息清理和 React 根错误处理。 |
| `lib/shortcuts/` | 页面快捷键注册与处理。 |
| `lib/stop-agent/` | 停止 Agent 的跨上下文信号存储。 |
| `lib/theme/` | 主题偏好存储。 |
| `lib/workspace/` | 工作目录列表与当前目录存储。 |

消息目录进一步分为：

| 子目录 | 用途 |
| --- | --- |
| `lib/messaging/runtime/` | 扩展运行时消息类型、发送与监听，如获取标签页 ID、切换侧边栏和停止 Agent。 |
| `lib/messaging/server/` | 与后台服务请求相关的消息封装，以及聊天请求体构造。 |
| `lib/messaging/sidepanel/` | 携带搜索内容打开侧边栏的消息。 |
| `lib/messaging/schedules/` | 定时任务相关消息。 |

`lib/` 根目录还包含附件处理（`attachments.ts`）、环境变量读取（`env.ts`）、样式工具（`utils.ts`）、平台判断（`useIsMac.ts`）和年份工具（`getCurrentYear.ts`）。

## 7. 资源、样式和自动生成目录

| 目录 | 用途 | 修改方式 |
| --- | --- | --- |
| `hooks/` | 通用 React Hooks，目前包含判断移动端视口的 `use-mobile.ts`。 | 手动维护。 |
| `assets/` | 代码通过 import 引用的品牌图片、头像、背景和图标，由构建工具处理。 | 修改源资源及其引用。 |
| `assets/mcp-icons/` | MCP 服务与第三方集成图标。 | 按对应服务维护图标。 |
| `public/` | 静态文件直接复制到扩展产物，包含 favicon 等。 | 修改源文件，注意资源路径。 |
| `public/icon/` | Manifest 使用的不同尺寸扩展图标。 | 替换对应尺寸图片。 |
| `public/geist/` | Geist 字体。 | 与 `styles/global.css` 的字体声明配套维护。 |
| `public/geist-mono/` | Geist Mono 等宽字体。 | 与字体声明配套维护。 |
| `styles/` | 全局样式、Tailwind 声明、主题变量和字体定义，主要文件是 `global.css`。 | 手动维护；侧边栏专用样式另见 `entrypoints/sidepanel/sidepanel.css`。 |
| `schema/` | GraphQL Schema 源文件，默认使用 `schema.graphql`。 | Schema 变化后重新运行代码生成。 |
| `generated/`、`generated/graphql/` | GraphQL 类型、文档封装、fragment 辅助代码及 Schema 副本。 | 由 `bun run codegen` 生成，不直接编辑。 |
| `.wxt/` | WXT 生成的 TypeScript 配置、声明和自动导入信息，`types/` 是生成的类型目录。 | 由 WXT 生成，不直接编辑。 |
| `dist/` | 扩展构建输出。开发版通常在 `chrome-mv3-dev/`，生产版通常在 `chrome-mv3/`；`sourcemaps/` 保存构建归档的 Source Map。 | 从源码重新构建；其他本地验证产物可能随工作环境出现。 |
| `node_modules/` | 安装的依赖。 | 使用 Bun 管理。 |

`generated/`、`.wxt/`、`dist/` 和 `node_modules/` 均由工具生成，并被当前 `.gitignore` 排除。

## 8. 要改某项功能，先找哪里

| 要修改的内容 | 优先查看 |
| --- | --- |
| 应用路由或新增页面 | `entrypoints/app/App.tsx`、对应 `screens/` 目录。 |
| 主页任务输入 | `screens/agent-command/`。 |
| 侧边栏聊天布局、消息样式 | `screens/sidepanel/index/`、`components/chat/`、`components/ai-elements/`。 |
| 侧边栏宽度、滚动或定位 | `entrypoints/sidepanel/sidepanel.css`、`components/layout/ChatLayout.tsx`。 |
| 聊天请求、恢复或消息流 | `modules/chat/`，并结合 `modules/conversations/`、`lib/rpc/` 查看。 |
| 模型或智能体配置 | `screens/ai-settings/`、`modules/llm-providers/`、`modules/agents/`。 |
| MCP、技能或专业智能体管理 | `screens/mcp-settings/`、`screens/connect-mcp/`、`modules/skills/`、`lib/mcp/`。 |
| 定时任务 | `screens/scheduled-tasks/`、`modules/schedules/`、`lib/schedules/`、`entrypoints/background/scheduledJobRuns.ts`。 |
| 网页悬浮入口或证据浮层 | `entrypoints/content.ts` 和 `lib/browseros/` 中对应实现。 |
| 主题、配色和产品图片 | `styles/global.css`、`components/theme-provider.tsx`、`assets/`、`public/`。 |
| 扩展名称、权限或构建行为 | `wxt.config.ts`。 |

测试主要与被测代码放在一起，使用 `*.test.ts` / `*.test.tsx` 命名；当前没有统一的顶层 `tests/` 目录。

## 9. 根目录配置与常用命令

| 文件 | 用途 |
| --- | --- |
| `package.json` | 工作区依赖和开发、构建、检查脚本。 |
| `wxt.config.ts` | WXT、Manifest、Vite、Tailwind、Sentry 和 Source Map 归档配置。 |
| `web-ext.config.ts` | 开发浏览器路径、独立用户目录、启动参数和端口配置。 |
| `web-ext.config.test.ts` | 开发浏览器配置测试。 |
| `tsconfig.json` | TypeScript 配置。 |
| `biome.json` | 代码格式化和静态检查配置。 |
| `codegen.ts` | GraphQL Schema 来源、文档扫描和生成输出配置。 |
| `components.json` | UI 组件工具配置。 |
| `.gitignore` | 构建产物、依赖、环境变量和生成代码的忽略规则。 |
| `CHANGELOG.md` | 版本变更记录。 |
| `CLAUDE.md` | 面向代码助手的项目说明。 |

开发环境使用 Bun；版本要求见 [工作区根 package.json](../../package.json)。从 `packages/browseros-agent/` 安装工作区依赖，再进入本目录：

```powershell
# 在 packages/browseros-agent/ 下执行
bun install

# 首次配置时，从示例创建共享开发环境文件；已有文件则保留
if (!(Test-Path .env.development)) {
  Copy-Item .env.development.example .env.development
}

Set-Location apps/app
bun run dev
```

`dev` 等脚本显式加载的共享环境文件是 `packages/browseros-agent/.env.development`。GraphQL 默认读取本目录的 `schema/schema.graphql`；需要替换时可通过 `GRAPHQL_SCHEMA_PATH` 指定。

当前 Windows 配置关闭了 WXT 自动启动浏览器。运行 `bun run dev` 后，在 BrowserOS 的 `chrome://extensions` 中开启开发者模式，加载 `dist/chrome-mv3-dev/`。完整功能还需要启动本地 Server，并使用具备 `browserOS` 原生 API 的浏览器。

| 命令（在 `apps/app/` 下执行） | 用途 |
| --- | --- |
| `bun run dev` | 先生成 GraphQL 代码，再启动 WXT 开发模式。 |
| `bun run build` | 先生成 GraphQL 代码，再构建生产扩展。 |
| `bun run build:dev` | 使用共享开发环境变量进行开发模式构建。 |
| `bun run zip` | 通过 WXT 打包扩展 ZIP。 |
| `bun run typecheck` | 准备 WXT 类型后执行 TypeScript 检查。 |
| `bun run lint` | 运行 Biome 检查。 |
| `bun run test` | 准备 WXT 后，通过工作区测试脚本运行本应用测试。 |
| `bun run codegen` | 重新生成 GraphQL 代码。 |
| `bun run dev:web` | 在 5175 端口静态预览开发产物；浏览器原生 API 相关功能仍依赖扩展运行环境。 |
