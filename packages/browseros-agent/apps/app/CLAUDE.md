**# BrowserOS App UI 贡献者基本规范**

App UI 是一个基于 WXT React 的扩展，包括：侧边栏聊天、应用/设置页面、新标签页、引导页、后台 Worker 和内容脚本。

**## 推送代码之前**

在 monorepo 根目录执行：

```
bun run lint
bun run typecheck
bun run build:agent
```

对于专门的 Agent UI 开发：

```
cd apps/app && bun run typecheck
cd apps/app && bun run test
cd apps/app && bun run codegen
```

**## 项目结构**

```
apps/app/
|- entrypoints/
|  |- sidepanel/     聊天 UI
|  |- app/           设置、AI 提供商、Agent、MCP、使用情况
|  |- newtab/        BrowserOS 新标签页 UI
|  |- onboarding/    首次运行引导流程
|  |- background/    扩展后台逻辑
|  `- *.content*     页面/内容集成
|- components/       共享 UI，包括生成的 shadcn 风格基础组件
|- generated/graphql GraphQL Codegen 生成的输出
|- lib/              认证、GraphQL、指标、Sentry、BrowserOS 客户端、状态
|- schema/           默认 GraphQL Schema 输入
`- wxt.config.ts     Manifest 和 WXT/Vite 配置
```

**## WXT 和入口点**

- `wxt.config.ts` 负责 Manifest 结构、权限、侧边栏/新标签页/选项页的连接配置、扩展 ID、允许外部连接的主机以及 Vite 插件。
- `entrypoints/sidepanel/main.tsx` 是侧边栏入口。
- `entrypoints/app/main.tsx` 是扩展应用/设置页面入口。
- `entrypoints/newtab/` 负责新标签页体验。
- `entrypoints/background/` 负责后台任务和扩展级事件监听器。
- Content 入口位于 `entrypoints/*.content*` 下；页面集成逻辑应放在这里，而不是放入共享 UI 组件中。

**## UI 规范**

- 文件夹使用 kebab-case。React 组件文件使用 PascalCase。Hook 使用 `use` 前缀。单个单词的工具/模型文件保持小写。
- 避免使用 `useCallback` 和 `useMemo`，除非它们解决了经过实际测量或明显存在的渲染性能问题。
- UI 应基于 `components/ui/` 中的 shadcn 风格基础组件以及 `components/ai-elements/` 中的 AI Elements 构建。两者都是自动生成的——fallow 会根据 `.fallowrc.json` 跳过它们的未使用/泄漏检查——因此应将其视为生成产物，不要为了功能开发而手动修改它们。
- 功能 UI 应放在 `components/<feature>/` 中，或者与其对应的 entrypoint 放在一起——`components/ui/` 和 `components/ai-elements/` 仅用于自动生成的基础组件。
- 使用 Sentry 捕获运行时错误，而不是 `console.error`：

```
import { sentry } from '@/lib/sentry/sentry'

sentry.captureException(error, {
  extra: { message: 'Failed to fetch graph data from the server' },
})
```

**## 服务端状态和数据获取**

所有服务端状态都必须通过 **TanStack Query**（`@tanstack/react-query`）管理——不要使用 `useEffect` + `useState` 进行数据请求，也不要直接在组件函数体中发起网络请求。数据访问分为两条路径：

- **GraphQL（BrowserOS API）** —— 应用数据的默认方式。使用就近放置的 `graphql()` 文档以及 `lib/graphql/` 中的辅助工具；详见下面的 *GraphQL 和 Codegen*。
- **本地 REST（Agent Harness、Credits）** —— 动态 Agent Server 上的接口，通过 `useQuery`/`useMutation` 包装一个简单的 `fetch`。参考：`entrypoints/app/agents/useAgents.ts`、`lib/credits/useCredits.ts`。

无论使用哪条路径：Query Key 都应统一管理——GraphQL Key 使用 `getQueryKeyFromDocument(Document)` 生成，REST Hook 使用模块级 Query Key 常量（例如 `AGENT_QUERY_KEYS`）——并通过这些 Key 进行失效处理，绝不要手写字符串字面量（`BrowserOsAiPane.tsx` 就是通过 `getQueryKeyFromDocument(...)` 执行失效处理的）。

为了让 Mutation 的交互体验更加即时，应通过 `onMutate` -> `cancelQueries` + `getQueryData` + `setQueryData` 实现乐观更新，并在 `onError` 中进行回滚——完整示例可参考 `entrypoints/app/agents/useAgents.ts` 中的 `useUpdateHarnessAgent`。

**## GraphQL 和 Codegen**

- Codegen 默认输入为 `schema/schema.graphql`；如果需要使用外部 Schema，请设置 `GRAPHQL_SCHEMA_PATH`。
- 生成的文件位于 `generated/graphql/`；不要手动修改这些文件。
- GraphQL 文档应放在使用它们的功能模块附近的本地 `graphql/` 文件夹中。
- 使用 `@/generated/graphql/gql` 中的 `graphql` 导入文档。
- 使用 `lib/graphql/` 中已有的辅助工具：`useGraphqlQuery`、`useGraphqlMutation`、`useGraphqlInfiniteQuery` 和 `getQueryKeyFromDocument`。
- 添加或修改 GraphQL 文档后，执行：

```
cd apps/app && bun run codegen
```

**## 表单**

所有表单都使用 `react-hook-form` 管理状态和提交，并使用单一的 `zod` Schema 进行验证，通过 `@hookform/resolvers/zod` 进行桥接——不要为每个字段单独使用 `useState`。

UI 使用 `@/components/ui/form` 中的 shadcn `Form` 组件集（`Form`、`FormField`、`FormItem`、`FormLabel`、`FormControl`、`FormMessage`）。

Schema 是唯一事实来源：使用 `z.infer` 推导 `FormValues`，将 `zodResolver(schema)` 传递给 `useForm`，并通过 `<FormMessage />` 显示各字段错误，而不是自行维护错误状态。

- 从 `zod/v3` 导入 `z`，不要从 `zod` 导入。项目使用的是 zod 4，它提供了一个 `zod/v3` 兼容入口；现有所有表单都统一使用这种方式，因此新增代码也应保持一致。
- 参考：`entrypoints/app/connect-mcp/AddCustomMCPDialog.tsx`（另可参考 `ai-settings/NewProviderDialog.tsx`、`scheduled-tasks/NewScheduledTaskDialog.tsx`）。

**## 路由**

每个页面 entrypoint 都拥有自己的 `react-router` v7 `HashRouter`，并使用一个集中式路由表——应用/设置页面使用 `entrypoints/app/App.tsx`，侧边栏使用 `entrypoints/sidepanel/App.tsx`。

添加页面时，应在对应位置注册 `<Route>`，并将页面放在 `entrypoints/<area>/<feature>/` 下；重定向和向后兼容路径使用 `<Navigate replace>`，并放在同一个路由表中。

**## 日期和时间**

`dayjs` 是项目唯一使用的日期库（已经作为依赖存在）——使用它进行日期解析、比较和格式化；优先使用它，而不是自行通过 `Date`/`Intl` 编写日期计算逻辑，也不要再引入第二个日期库。

项目没有统一的日期模块：可复用的格式化函数应放在所属功能模块的辅助文件中（例如 `entrypoints/sidepanel/history/components/utils.ts`），不要在不同位置重复编写相同的日期分组逻辑。

**## 模块边界和格式化**

- 从 monorepo 根目录执行 `bun run fallow` 后再推送代码。它会检查未使用的文件/导出、循环依赖以及私有类型泄漏（配置位于 `.fallowrc.json`）；`generated/**` 会被忽略，同时 fallow 会跳过对 `components/ui/**` 和 `components/ai-elements/**` 的未使用/泄漏检查。
- 功能相关代码应与负责它的 entrypoint 放在一起——包括它的 `graphql/` 文档、`*.helpers.ts` 和 `*.test.ts`。只有真正需要共享的代码才放入 `lib/` 或 `components/`，并通过 `@/` 别名导入。
- Biome 负责格式化和 import 顺序——运行 `bun run lint:fix`，不要手动格式化。
- 注释：默认不写注释；需要注释时解释 **为什么这样做**，而不是解释 **代码做了什么**；完整规则参见 `packages/browseros-agent/CLAUDE.md`。

**## Analytics**

- Event 常量放在 `lib/constants/analyticsEvents.ts` 中。
- Event 常量使用以 `_EVENT` 结尾的 `SCREAMING_SNAKE_CASE` 命名方式。
- 每个导出的 Event 常量上方都添加 `/** @public */`。
- Event 值遵循 `<area>.<entity>.<action>` 格式，例如 `ui.message.like` 或 `settings.managed_mcp.added`。
- 调用 `track()` 时始终传入 Event 常量；绝不要直接传入原始 Event 字符串。

**## UI 修改的自测**

修改扩展 UI 时使用 CDP Inspector。它能够检查 Agent 工具无法访问的扩展页面。

启动开发环境并读取随机生成的 CDP 端口：

```
bun run dev:watch -- --new
export BROWSEROS_CDP_PORT=<port from output>
```

常用 Inspector 命令：

```
bun scripts/dev/inspect-ui.ts targets
bun scripts/dev/inspect-ui.ts open-sidepanel
bun scripts/dev/inspect-ui.ts snapshot sidepanel
bun scripts/dev/inspect-ui.ts screenshot sidepanel /tmp/panel.png
bun scripts/dev/inspect-ui.ts click sidepanel <backendDOMNodeId>
bun scripts/dev/inspect-ui.ts fill sidepanel <backendDOMNodeId> "search query"
bun scripts/dev/inspect-ui.ts press_key sidepanel Enter
bun scripts/dev/inspect-ui.ts eval sidepanel "document.title"
```

通常的操作循环为 `snapshot -> click/fill/press_key -> screenshot`。元素 ID 就是 snapshot 输出中的 `[number]` 数值。

**## 不确定时，参考同类功能**

大多数功能都可以看作一个可以直接参考的垂直功能切片。

AI Settings 是完整的 GraphQL 模板：

`entrypoints/app/ai-settings/graphql/aiSettingsDocument.ts`（GraphQL 文档） -> 在 `ai-settings/BrowserOsAiPane.tsx` 中通过 `lib/graphql` Hook 使用 -> `ai-settings/NewProviderDialog.tsx`（`zod` + shadcn `Form` 对话框）。

对于 REST 路径以及乐观 Mutation，可以参考 `entrypoints/app/agents/useAgents.ts` 中的完整实现。