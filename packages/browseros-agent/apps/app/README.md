# BrowserOS Agent Extension

BrowserOS Agent Extension 是 BrowserOS 内置的浏览器扩展，负责提供 AI 交互界面，包括新标签页、侧边栏聊天、首次使用引导和设置管理等功能。

项目基于 [WXT](https://wxt.dev) 和 React 构建，通过与本地 BrowserOS Server 通信，实现 AI 对话、浏览器自动化、MCP 工具调用及多模型提供商管理。

用户文档：[BrowserOS Documentation](https://docs.browseros.com)

---

## 1. 系统架构

### 1.1 架构定位

BrowserOS Agent Extension 主要负责用户交互与界面展示，AI Agent 的实际执行逻辑由本地 [BrowserOS Server](../../apps/server/) 提供。

| 组件 | 主要职责 |
|---|---|
| BrowserOS Agent Extension | 新标签页、侧边栏聊天、设置管理、用户交互 |
| BrowserOS Server | Agent Loop、MCP 工具、CDP 浏览器控制 |
| LLM Provider | 提供大模型推理能力 |
| MCP Server | 提供外部工具与服务能力 |

### 1.2 交互流程

```text
用户
 │
 ▼
BrowserOS Agent Extension
 │
 ├── New Tab（新标签页）
 ├── Side Panel（聊天界面）
 ├── Onboarding（首次使用引导）
 └── Options（设置页面）
 │
 ▼
BrowserOS Server
 │
 ├── Agent Loop
 ├── MCP Tools
 └── CDP Connections
 │
 ▼
LLM / Browser / External Tools
```

扩展负责接收用户请求、展示 AI 响应及执行状态；Server 负责模型调用、工具执行和浏览器操作。

---

## 2. 核心功能模块

### 2.1 功能总览

| 模块 | 入口目录 | 主要功能 |
|---|---|---|
| Background | `entrypoints/background.ts` | 扩展后台事件与服务管理 |
| New Tab | `entrypoints/newtab/` | 统一搜索、AI 提问、标签页上下文 |
| Side Panel | `entrypoints/sidepanel/` | AI 聊天、Agent 任务、工具调用展示 |
| Onboarding | `entrypoints/onboarding/` | 首次使用引导、模型配置 |
| Options | `entrypoints/options/` | LLM Provider、MCP、应用设置 |
| Glow Content | `entrypoints/glow.content/` | AI 操作网页时的可视化反馈 |

### 2.2 Background：扩展后台服务

`background.ts` 是浏览器扩展的 Service Worker，负责处理扩展级后台事件与服务通信。

主要职责：

- 控制 Side Panel 的打开与关闭。
- 检查 BrowserOS Core 健康状态。
- 获取 MCP Tools。
- 备份 LLM Provider 配置。
- 处理扩展首次安装事件，自动打开 Onboarding 页面。

### 2.3 New Tab：AI 新标签页

替换浏览器默认的新标签页，提供统一搜索入口和快捷操作能力。

| 功能 | 说明 |
|---|---|
| Unified Search | 支持 Google 搜索或直接向 AI 提问 |
| Tab Context | 将已打开的标签页作为 AI 上下文 |
| Search Suggestions | 实时获取 Google 搜索建议 |
| AI Suggestions | 根据上下文推荐可执行的 AI 操作 |
| Top Sites | 快速访问常用网站 |
| Theme Toggle | 支持 Light / Dark Mode |

标签页上下文处理流程：

```text
当前打开的标签页
       ↓
提取标签页内容
       ↓
构建 AI Context
       ↓
发送给 AI
```

### 2.4 Side Panel：AI 聊天与 Agent 交互

Side Panel 是 BrowserOS 的主要 AI 交互界面。

**对话模式**

- Chat Mode：普通 AI 对话。
- Agent Mode：执行浏览器自动化任务。

**主要功能**

| 功能 | 说明 |
|---|---|
| Provider Selector | 选择已配置的 LLM Provider |
| Tab Attachment | 添加浏览器标签页作为上下文 |
| Tool Calls | 可视化展示 MCP Tool 调用过程 |
| Message Actions | Like、Dislike、Copy |
| Conversation Management | 创建对话、查看历史会话 |

MCP 工具调用示例：

```text
用户输入任务
    ↓
AI Agent
    ↓
调用 MCP Tool
    ├── read_page
    ├── click
    └── navigate
    ↓
返回执行结果
    ↓
Side Panel 展示
```

### 2.5 Onboarding：首次使用引导

为首次使用 BrowserOS 的用户提供多步骤配置流程，包括：

- 欢迎页面与产品功能介绍。
- 动画功能展示卡片。
- 分步骤 Setup Wizard。
- LLM Provider 配置指南。

### 2.6 Options：应用设置

负责管理扩展配置及外部服务连接。

| 设置模块 | 功能 |
|---|---|
| AI Settings | 配置 API Key、Model、Base URL |
| LLM Hub | 管理 Chat 场景使用的模型提供商 |
| MCP Settings | 查看、管理已连接的 MCP Server |
| Connect MCP | 添加 Managed MCP Server 或 Custom MCP Server |

支持的模型提供商包括 OpenAI、Anthropic、Azure、Bedrock 等。

### 2.7 Glow Content：Agent 操作反馈

`glow.content/` 是一个 Content Script。

当 AI Agent 正在操作某个浏览器标签页时，页面视口周围会显示橙色脉冲发光效果，用于提示用户当前页面正在被 AI Agent 操作。

---

## 3. 项目目录结构

项目路径：`apps/app/`

| 目录或文件 | 作用 |
|---|---|
| `entrypoints/` | 浏览器扩展各运行入口 |
| `entrypoints/app/` | 完整应用页面入口，对应 `app.html` |
| `entrypoints/sidepanel/` | 侧边栏入口与专用样式；之前修复偏移的 `sidepanel.css` 在这里 |
| `entrypoints/background/` | 扩展后台逻辑，负责事件监听、消息通信、侧边栏操作等 |
| `entrypoints/content.ts` | 注入网页的内容脚本 |
| `entrypoints/selection.content.ts` | 网页选中文本相关功能 |
| `screens/` | 按页面组织的界面，例如侧边栏、设置、新标签页、定时任务 |
| `screens/mcp-settings/` | MCP、技能、专业智能体管理界面 |
| `screens/sidepanel/` | 侧边栏聊天界面及组件 |
| `modules/` | 按业务领域组织的数据请求、状态和 Hooks，例如聊天、模型、会话、工作区 |
| `components/` | 可复用组件，包括布局、基础 UI、聊天组件 |
| `lib/` | 浏览器接口、消息通信、存储及辅助函数 |
| `hooks/` | 通用 React Hooks |
| `assets/` | 参与构建的图片、字体等资源 |
| `public/` | 构建时直接复制的静态资源 |
| `styles/` | 全局样式和主题 |
| `schema/` | GraphQL Schema 等声明 |
| `generated/` | 自动生成的代码 |
| `wxt.config.ts` | 扩展构建配置、Manifest、Vite 配置等 |
| `web-ext.config.ts` | 开发时浏览器启动配置 |
| `codegen.ts` | GraphQL 代码生成配置 |
| `components.json` | UI 组件生成工具配置 |
| `.wxt/`、`dist/` | WXT 生成内容和扩展构建产物 |

各目录职责：

- `entrypoints/`：定义浏览器扩展的运行入口。
- `screens/`：组织完整的页面。
- `modules/`：封装业务功能与状态逻辑。
- `components/`：提供通用 UI 组件。
- `hooks/`：封装可复用 React Hooks。
- `lib/`：存放公共工具和基础逻辑。
- `schema/`、`generated/`：管理 GraphQL Schema 及生成代码。

---

## 4. 本地开发

### 4.1 环境要求

- [Bun](https://bun.sh)：JavaScript Runtime 与 Package Manager。
- Chrome 或 Chromium 系浏览器。
- 本地 BrowserOS Server：完整 Agent 功能所需。

### 4.2 初始化与启动

在 `apps/app/` 目录下执行：

```bash
# 创建 Monorepo 共享开发环境变量文件
(cd ../.. && cp .env.development.example .env.development)

# 安装依赖
bun install

# 启动开发环境
bun run dev

# 生产构建
bun run build

# 创建可分发 ZIP
bun run zip
```

### 4.3 加载浏览器扩展

**第一步：启动开发环境**

```bash
bun run dev
```

**第二步：打开浏览器扩展管理页面**

```text
chrome://extensions
```

**第三步：加载扩展**

1. 开启 Developer Mode（开发者模式）。
2. 点击 Load unpacked（加载已解压的扩展程序）。
3. 选择 WXT 生成的扩展构建目录，通常位于 `dist/` 下。
4. 确认 BrowserOS Agent Extension 加载成功。

### 4.4 环境变量

扩展开发配置统一存放在 Monorepo 根目录：

```text
.env.development
```

示例：

```env
SENTRY_ORG=your-org
SENTRY_PROJECT=your-project
SENTRY_AUTH_TOKEN=your-token
```

上述变量主要用于 Sentry 相关功能。

### 4.5 GraphQL Schema

默认使用项目内置 Schema：

```text
schema/schema.graphql
```

通常不需要额外配置。

如果需要使用其他 API 项目的 GraphQL Schema，可设置：

```env
GRAPHQL_SCHEMA_PATH=/path/to/api-repo/.../schema.graphql
```

随后执行：

```bash
bun run codegen
```

生成对应的 GraphQL 类型代码。

---

## 5. 工程规范与开发工具

### 5.1 Bun

项目统一使用 Bun 作为 Runtime 和 Package Manager。

安装依赖：

```bash
bun install
```

执行项目脚本：

```bash
bun run <script>
```

Bun 版本限制通过 `package.json` 中的 `engines` 字段管理。

### 5.2 Biome

项目使用 `biome.json` 统一管理代码检查和格式化。

主要规范：

| 类型 | 规范 |
|---|---|
| 缩进 | 2 个空格 |
| 字符串 | 单引号 |
| 分号 | 不使用 |
| Lint | Biome 推荐规则及自定义检查 |
| 未使用代码 | 检测 Unused Imports / Variables |
| CSS | 支持 Tailwind CSS Directive 解析 |
| Import | 通过 Assist Action 自动整理导入顺序 |

### 5.3 常用开发命令

| 命令 | 功能 |
|---|---|
| `bun run dev` | 启动开发环境，支持 Hot Reload |
| `bun run build` | 构建生产环境扩展 |
| `bun run zip` | 创建可分发 ZIP |
| `bun run lint` | 执行 Biome Lint |
| `bun run lint:fix` | 自动修复可修复的 Lint 问题 |
| `bun run typecheck` | TypeScript 类型检查 |
| `bun run codegen` | 生成 GraphQL 类型代码 |
| `bun run clean:cache` | 清理构建缓存 |

---

## 6. 发布与更新流程

### 6.1 发布机制

BrowserOS Agent Extension 正式发布时会被构建为签名后的 CRX 文件。

主要 GitHub Actions Workflow：

| Workflow | 职责 |
|---|---|
| `release-browseros.yml` | BrowserOS 产品整体发布 |
| `release-extensions.yml` | 构建和发布扩展 CRX |
| `release-extension-feeds.yml` | 生成和发布扩展更新 Feed |

当产品发布配置满足以下条件时，会触发扩展发布：

```text
extensions = alpha
或
extensions = prod
```

同时需要设置：

```text
extensions_version
```

### 6.2 独立发布 Agent Extension

如果仅发布 Agent Extension，可以通过 GitHub CLI 手动触发 Workflow：

```bash
gh workflow run release-extensions.yml \
  -f version=0.0.119 \
  -f extension=agent
```

参数说明：

- `version`：指定扩展版本，例如 `0.0.119`。
- `extension`：指定扩展类型，此处为 `agent`。

### 6.3 发布更新 Feed

更新 Feed 使用独立 Workflow，默认以 `dry-run` 模式执行，不会直接正式发布。

**第一步：生成并检查 Feed**

```bash
gh workflow run release-extension-feeds.yml \
  -f channel=alpha \
  -f pins=agent=0.0.119
```

**第二步：确认 CRX 与 Diff**

检查扩展版本、CRX 文件和生成的更新 Feed 差异。

**第三步：正式发布 Feed**

```bash
gh workflow run release-extension-feeds.yml \
  -f channel=alpha \
  -f pins=agent=0.0.119 \
  -f publish=true
```

### 6.4 完整发布流程

```text
Agent Extension 代码更新
            ↓
运行测试与生产构建
            ↓
release-extensions.yml
            ↓
生成签名 CRX
            ↓
release-extension-feeds.yml
            ↓
Feed Dry-run
            ↓
检查 CRX / Diff
            ↓
publish=true
            ↓
正式发布更新 Feed
```

### 6.5 历史发布方式

以下方式属于历史方案，不再是当前正常发布路径：

- GitHub Release ZIP 分发。
- Extension Component Tag Trigger。

当前发布流程以 **签名 CRX + Extension Feed** 为主。

---

## 7. 总结

BrowserOS Agent Extension 是 BrowserOS 的 AI 用户交互层，其主要特点包括：

- **功能模块化**：新标签页、侧边栏、首次引导和设置页面职责清晰。
- **前后端分离**：扩展主要负责 UI，BrowserOS Server 负责 Agent Loop、MCP 和 CDP。
- **多模型支持**：通过统一配置管理不同的 LLM Provider。
- **浏览器上下文集成**：支持将标签页信息提供给 AI Agent。
- **可视化执行反馈**：展示工具调用过程和 Agent 页面操作状态。
- **统一开发工具链**：基于 WXT、React、Bun 和 Biome。
- **自动化发布**：通过 GitHub Actions 管理 CRX 构建及更新 Feed 发布。

整体上，该扩展为 BrowserOS 提供 AI 交互界面，并通过本地 Server 连接模型推理、浏览器控制和外部工具能力。