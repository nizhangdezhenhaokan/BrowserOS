# GensideAI A2A Client

## 源码位置与职责

当前仓库中的完整路径是 `packages/browseros-agent/apps/server/src/a2a`。
浏览器现有的智能体调用入口位于本地 Bun 服务，因此 A2A Client 也在这个
服务中执行，随服务一起打包。前端通过本地 HTTP/SSE 调用它。

```text
apps/server/src/
  a2a/
    sdk/                  上游 HTTP Client 与必要的共享、兼容源码
    client-entry.ts       官方 HTTP Client 的独立构建入口
    client-service.ts     六个业务操作、超时、错误、执行日志
    agent-card.ts         Card 校验与大小限制
    network-policy.ts     内网白名单、DNS 校验与 IP 固定
    errors.ts             标准化错误
    experts/              本地专家注册表、持久化与按会话隔离的委派服务
    server-service.ts     Bun Server 网络策略与日志接线
    index.ts              供应用代码、未来 harness 使用的公共入口
  api/routes/a2a.ts       浏览器 HTTP/SSE 适配器
  api/routes/a2a-experts.ts 专家注册管理 API
  agent/expert-tools.ts   GensideAI 模型工具适配
  api/services/a2a.ts     原有服务工厂的兼容导出
```

`sdk/` 来自开发机 `D:\GensideAI\a2a`，版本为 `@a2a-js/sdk@1.3.0`。
导入的是可编译的 TypeScript 源码，没有添加 `@a2a-js/sdk` npm/Bun 依赖。
共享的签名模块仍使用上游声明的 `jose` 依赖。

只引入 HTTP Client、共享类型/编解码器/错误/签名，以及 v0.3 转换层。
没有引入上游的 Agent Server、Express、数据库、CLI、示例或原生 gRPC 实现。
`compat/v0_3/server/error.ts` 是兼容 Client 转换器所依赖的共享错误门面。

不放入 `lib/agents/acp`，因为现有 ACP 模块管理本地子进程和会话，A2A 管理远端
协议与 Task。也不把协议实现放进 `api/services` 或前端组件：harness 应能直接
复用它，不依赖 Hono、React 或 AI SDK 的 UI 消息流。

## 独立 Bundle 与实际依赖

官方 Client 的实际依赖链由构建器的 metafile 检查，而不是按目录名猜测：

```text
client-entry.ts
  sdk/client/index.ts
    factory / card-resolver / multitransport-client
    transports/json_rpc_transport / rest_transport
      sdk/types / errors / constants / sse_utils / version_utils
      sdk/compat/v0_3/client 与转换器
  sdk/index.ts / signature.ts → jose

业务服务 index.ts
  client-service / network-policy / agent-card / errors
  官方 Client + zod + Bun 提供的 dns/promises、net
```

`core.ts` 等仅包含类型的模块可能被编译器擦除；源文件保留在 `sdk` 中。
v0.3 转换器依赖共享错误门面 `compat/v0_3/server/error.ts`，它不提供 Server 服务。
`compat/v0_3/push_notification.ts` 是上游共享入口的纯数据转换工具，不会启动
Push Notification 接收服务。

在 `packages/browseros-agent/apps/server` 执行：

```powershell
bun run build:a2a
bun run verify:a2a-bundle
```

产物位于 `packages/browseros-agent/dist/a2a-client`：

| 文件 | 内容 |
| --- | --- |
| `client.mjs` | 独立官方 HTTP Client、协议编解码器、SSE、签名/验签；包含 jose |
| `service.mjs` | GensideAI 六个服务方法与网络策略；包含实际使用的 SDK 模块和 zod |
| `*.dependencies.json` | 两个入口各自的实际模块依赖图 |
| `manifest.json` | SDK 与依赖版本、模块列表、导出、大小、SHA-256、实际外部导入 |
| `LICENSE.*` | SDK、应用代码及已打包依赖的许可证 |

每个 `.mjs` 都独立内置第三方运行时依赖，没有共享 chunk，也不需要发布时执行
install。执行环境为 Bun 1.4+，使用它提供的 fetch、WebCrypto、Buffer 和 Node
内置模块。SDK Bundle 可通过 `@browseros/server/a2a/client` 引用源码入口；业务
服务通过 `@browseros/server/a2a` 引用。

构建会拒绝未打包的第三方运行时导入及意外进入的 Server/gRPC/CLI/示例模块。
Bun metafile 可能将已擦除的 TypeScript 类型导入标记为 external，因此还会扫描
最终 JavaScript，区分真实运行时导入。服务 Bundle 会移除未使用的签名函数；
官方 Client Bundle 保留签名/验签，并在验证时实际执行 jose。

验证脚本将两个 Bundle 和测试脚本复制到没有祖先 `node_modules` 的系统临时目录，
以 `--no-install` 启动新 Bun 进程，实际执行签名/验签、篡改拒绝、发现、两种 HTTP
协议、消息、分片 SSE、GetTask、CancelTask 和六个业务方法；随后清理测试文件。

## 同进程 / harness 调用

```ts
import {
  A2AClientService, SendMessageRequest, GetTaskRequest, CancelTaskRequest,
} from '@browseros/server/a2a'

const abort = new AbortController()
const service = new A2AClientService({
  // 可信服务端配置。公网专家不需要内网白名单。
  // network: { allowedPrivateHosts: ['expert.internal', '10.20.0.0/16'] },
  discoveryTimeoutMs: 30_000,
  requestTimeoutMs: 60_000,
  streamTimeoutMs: 300_000,
  logger: (record) => console.log(JSON.stringify(record)),
})
const remote = {
  baseUrl: 'https://expert.example.com',
  // 按需提供，凭据只在这次连接中使用。
  headers: { Authorization: `Bearer ${token}` },
  // legacyCompat: true,
  // extensions: ['urn:example:expert-analysis'],
}
const card = await service.discoverAgent(remote)
const connection = await service.createClient(remote, { signal: abort.signal })

const request = SendMessageRequest.fromJSON({
  message: {
    messageId: crypto.randomUUID(),
    role: 'ROLE_USER',
    parts: [{ text: '请分析这个问题' }],
    // 继续远端任务时传回已有的 contextId / taskId。
  },
})

// 非流式发送：await service.sendMessage(connection, request)
for await (const event of service.sendMessageStream(connection, request)) {
  // event.payload.$case: task / message / statusUpdate / artifactUpdate
  // harness 在这里将远端事件转换为自己的事件。
  console.log(event)
}

await service.getTask(connection, GetTaskRequest.fromJSON({ id: taskId, historyLength: 10 }))
await service.cancelTask(connection, CancelTaskRequest.fromJSON({ id: taskId }))
```

`discoverAgent()` 独立发现并校验 Card，即使只有 gRPC 也能发现。
`createClient()` 返回 Card、选定协议与可复用官方 Client，`connect()` 保留为别名。
默认优先选择 A2A 1.0，再按 Card 的接口顺序或 `preferredTransports` 选择双方支持的
JSON-RPC / HTTP+JSON。显式开启 `legacyCompat` 后可以连接只有 v0.3 的专家；
只要有可用的 v1.0 HTTP 接口，就优先使用 v1.0。没有共同 HTTP 协议时创建 Client 失败。
远端不支持 streaming 时，SDK 将普通消息结果转换为一个流事件。

`sendMessage`、`sendMessageStream`、`getTask`、`cancelTask` 都可以接受远端配置或
已有连接。业务调用应使用这些服务方法，以获得完整超时、错误、日志和流状态处理；
返回的 `connection.client` 是官方 SDK 原始对象，供需要底层能力的调用者使用。

认证刷新使用 `createClient(remote, { authentication })` 的
`AuthenticationHandler`，拦截器使用 `interceptors`。这些钩子在服务端执行，
不会从 HTTP 请求反序列化可执行代码。固定凭据可由 `remote.headers` 传入。

默认发现超时 30 秒、普通操作 60 秒、流操作总超时 5 分钟，覆盖 DNS、认证、
响应头、响应体和 SSE 等待。服务方法支持 `{ signal, timeoutMs }`，超时范围为
1 ms 至 1 小时。发现操作结束不会使返回的连接失效。
停止消费 SSE / 中断 HTTP 连接会释放流连接；取消远端执行必须显式调用
`cancelTask`，两者语义不同。

流式专家在发送最终 Message、Task 终态或 input-required/auth-required 状态前关闭
连接，将产生 `A2A_STREAM_INTERRUPTED`。不支持 streaming 的专家仍允许返回一个
未完成 Task，调用方通过 `getTask` 继续查询。

## URL 与内网访问策略

默认拒绝回环、内网、链路本地、保留/组播地址和本地域名，检查 DNS 返回的全部
地址，覆盖 IPv4、IPv6、IPv4-mapped IPv6 和 URL 标准化后的数字 IP。每次请求重新
检查 DNS，并将连接固定到已通过检查的地址，保留原始 HTTP Host 与 TLS serverName，
启用证书校验。HTTP 重定向和环境变量中的代理不会绕过这一策略。

内网专家必须由 Bun Server 的可信运行环境显式授权，例如启动服务前设置：

```powershell
$env:BROWSEROS_A2A_PRIVATE_HOSTS = 'expert.internal,127.0.0.1,10.20.0.0/16'
```

支持精确主机名、IP 和 CIDR，不支持域名通配符。精确主机名授权代表信任该域名
解析出的目标；CIDR 授权仅允许该网段。也可以在嵌入式调用时通过
`network.allowedPrivateHosts` 注入可信配置。

### 打包时预设白名单

在 `packages/browseros-agent/.env.production` 中配置：

```dotenv
BROWSEROS_A2A_DEFAULT_PRIVATE_HOSTS=127.0.0.1,localhost
```

其他内网专家可按需加入，例如 `127.0.0.1,localhost,192.168.1.100,10.20.0.0/16`。
填写主机名、IP 或 CIDR，不填写协议、端口、路径或通配符。

重新构建 Bun Server 并将新 Server 资源打入安装包。此值会内联到发布 Server，用户
安装后无需设置 PowerShell 环境变量。只重新构建扩展界面不会更新内置 Server。
安装后的运行不依赖源码目录或 `.env.production` 文件。

优先级为：运行时 `BROWSEROS_A2A_PRIVATE_HOSTS` > 打包时
`BROWSEROS_A2A_DEFAULT_PRIVATE_HOSTS` > 空白名单（拒绝内网）。运行时变量覆盖整份
白名单，不与打包值合并；显式设为空字符串可禁用预设授权。注册请求不能修改白名单。

### Windows 安装版访问本机专家

已按上一节打包预设白名单的安装版可直接注册 `http://127.0.0.1:9999`。
对于未预设白名单的旧安装包，或需要临时覆盖白名单时，可为启动浏览器的进程设置
环境变量。先通过浏览器菜单“退出”完整关闭 GensideAI，再在 PowerShell 执行：

```powershell
$env:BROWSEROS_A2A_PRIVATE_HOSTS = '127.0.0.1'
Start-Process -FilePath "$env:LOCALAPPDATA\BrowserOS\Application\chrome.exe"
```

若希望持久保存为当前用户配置，还可以执行：

```powershell
[Environment]::SetEnvironmentVariable('BROWSEROS_A2A_PRIVATE_HOSTS', '127.0.0.1', 'User')
```

持久设置不会更新已经运行的浏览器、Server、PowerShell 或启动器的环境。当前测试优先
使用上面的 `$env:` 命令启动；后续登录 Windows 后，新进程会继承用户配置。只关窗口
可能仍保留后台进程，已有浏览器进程也会复用旧环境。这种情况下无须重新打包，需完整
退出后重新启动。该授权仅包含 `127.0.0.1`；使用 `localhost`、IPv6 或其他内网地址时，
需要在可信启动配置中另外明确加入对应主机或 IP。

请求里的 `allowedOrigins` 只授权 Card 访问不同的 origin，不能覆盖服务端内网
白名单。白名单不接受 HTTP 请求传值。凭据只传给已通过这些检查的目的地。

Card 先做结构校验，再交给官方编解码器，避免把错误类型的字段静默转换。发现
响应限制为 1 MiB；官方 SSE 解析器保留其事件大小上限。

## 浏览器 HTTP API

A2A 网络固定、Card wire 校验和有界响应读取与 Harness 专家目录共享。旧入口继续使用既有 API 错误、取消等待语义和 SDK v0.3 显式兼容。 [提取记录](../../../../packages/harness/experts/README.md#源码提取与适配)

以下接口均为 POST，挂在已有本地服务的 `/a2a` 下，并沿用可信本地应用请求校验。
开发前端使用已有的本地服务 URL，不新增固定端口。
请求体均可附带顶层 `timeoutMs`。

| 接口 | 请求体 | 响应 |
| --- | --- | --- |
| `/a2a/discover` | `{ remote }` | `{ card, protocol }` |
| `/a2a/messages/send` | `{ remote, params: { message, configuration?, metadata?, tenant? } }` | `{ result }`，结果为 Message 或 Task |
| `/a2a/messages/stream` | 同 send | SSE：task / message / statusUpdate / artifactUpdate；结束为 done，失败为 error |
| `/a2a/tasks/get` | `{ remote, params: { id, tenant?, historyLength? } }` | `{ task }` |
| `/a2a/tasks/cancel` | `{ remote, params: { id, tenant?, metadata? } }` | `{ task }` |

输入和输出使用 A2A 1.0 ProtoJSON，即使远端使用 v0.3 也由 SDK 统一转换。
HTTP 消息允许省略 `messageId` 和 `role`，分别默认生成 UUID 和 `ROLE_USER`。
消息 Part 支持 text、raw、url、data，每个 Part 只能有一种内容。

浏览器调用流接口的最小请求：

```ts
const response = await fetch(`${serverUrl}/a2a/messages/stream`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    remote: { baseUrl: 'https://expert.example.com' },
    params: { message: { parts: [{ text: '请分析这个问题' }] } },
  }),
  signal: abort.signal,
})
// 从 response.body 增量解析 SSE。此接口使用 POST，不能直接用原生 EventSource。
```

上述底层 HTTP 接口不会缓存凭据或写入数据库，Task 状态仍由远端管理。每次 HTTP 调用会重新
发现 Card；harness 同进程调用可以复用一次 `connect()` 得到的 Client。
默认只允许 baseUrl 的 origin。Card 指向其他服务域名时，需要在 `allowedOrigins`
中显式配置；HTTP 重定向会被拒绝。

## 动态注册与 GensideAI 委派

在 `#/settings/mcp` 页的“专业智能体”区域，点击“注册”添加专家 URL，可以管理多个专家、
编辑、连接/断开、健康检测及删除。智能体中心按钮已预留，中心地址开放后再接入跳转。
注册弹窗支持服务地址或完整的 JSON Agent Card 地址，认证与高级配置可按需展开。
健康检测仅重新发现并验证 Agent Card 和共同协议，不发送任务，也不改变连接开关。
断开的专家重新连接时会先验证服务，失败则保持断开。
保存时发现并校验 Agent Card，再使用官方 ClientFactory 选择共同支持的 HTTP 协议；
默认优先 v1.0，v0.3 需显式开启。支持 Bearer Token；其他认证头和协议偏好可通过 API 配置。
本机测试需通过打包预设或运行时 `BROWSEROS_A2A_PRIVATE_HOSTS` 授权 `127.0.0.1`，
注册请求不能扩大白名单。

开发扩展使用 `.env.development` 中 `BROWSEROS_SERVER_PORT` 指定的源码 Bun Server；
正式扩展仍读取浏览器发布的内置服务端口。修改端口配置后需重启 WXT。
只启动专家服务还不够：提供 `/a2a/agents` 注册接口的 GensideAI Bun Server 也必须启动，
并且扩展需要连接到这个版本。旧内置服务返回 `404 Not Found` 时，界面会明确提示服务尚未提供 A2A 接口。

注册表是 GensideAI 应用状态；A2A 标准定义的是发现、通信与任务生命周期，并不定义本地注册 CRUD。
参考 [A2A v1.0 规范](https://a2a-protocol.org/v1.0.0/specification/) 和
[Task 生命周期](https://a2a-protocol.org/latest/topics/life-of-a-task/)。

以下管理接口与底层接口共用可信本地应用校验：

| 方法 | 路径 | 行为 |
| --- | --- | --- |
| GET | `/a2a/agents` | 列出已注册专家 |
| POST | `/a2a/agents` | 发现、验证并注册；请求为 `{baseUrl,name?,headers?,...remoteOptions}` |
| GET / PUT / DELETE | `/a2a/agents/:id` | 获取、更新、删除注册信息 |
| POST | `/a2a/agents/:id/refresh` | 重新发现并刷新 Agent Card |

记录保存在本机 SQLite，服务重启后仍可使用。认证头值仅由服务端保存和使用，列表与编辑响应
只返回头名称，模型工具不返回认证信息。UI 编辑 Token 留空保留原凭据，也可显式清除。
当前凭据与现有本地 Provider 配置一样依赖本机数据库访问权限，未增加独立密钥保险库。

GensideAI 的 AiSdkAgent 挂载固定工具，每次执行查询当前注册表，因此添加、禁用或删除后，
已有会话的下一次调用就会生效，无需重建工具或重新启动聊天：

| 工具 | 用途 |
| --- | --- |
| `list_expert_agents` | 获取启用的专家及 Agent Card skills，供模型选择 |
| `call_expert_agent` | 发送文本 Message，返回即时 Message 或异步 Task |
| `get_expert_task` | 查询当前会话创建的 Task 状态、消息与 artifacts |
| `cancel_expert_task` | 显式取消当前会话创建的远端 Task |

调用使用 `SendMessage.configuration.returnImmediately=true`，长期任务通过 GetTask 跟进，
避免模型工具长时间占用连接。原有 SendStreamingMessage/SSE API 仍可供前端或 harness 使用。
`skills` 用于发现和选择专家，并不直接转换为远端函数名。
`contextId` 按本地 conversationId 和专家隔离保存；需要补充输入时沿用 taskId，终态 Task
不可续写，新任务可以复用同一 contextId。远端地址或认证配置变更后，旧任务绑定失效，避免串用。
仅保存 Task 路由与状态，不在注册表重复保存 artifacts、消息正文或 metadata。
删除注册会级联清理关联，但不会自动取消远端执行；本地 AbortSignal 也不等于 CancelTask。
聊天只读模式只提供列表和查询。远端能力描述与结果始终作为外部数据交给模型，不拼入系统指令。

快速验证：启动一个 A2A 专家服务，在设置页添加其地址；进入 GensideAI 的智能体执行模式，
发送“查询已注册专家，调用其中的某某专家分析……”。工具轨迹应依次出现列表、委派和需要时的任务查询。
自动化测试启动本机 HTTP 专家，通过真实 SDK 验证注册、认证、动态启停、会话隔离、取消、
并发发送、队列中止、持久化、数据库升级，以及 AI SDK 模型工具循环；模型部分使用脚本桩，
不替代真实模型的选择质量与实际专家业务验收。

## 错误与执行日志

服务抛出 `A2AClientError`，字段包含 `code`、`message`、`status`。
HTTP 错误与 SSE error 事件统一使用：

```json
{ "error": { "code": "A2A_TIMEOUT", "message": "The A2A operation timed out", "retryable": true } }
```

常见代码包括 `A2A_INVALID_REQUEST`、`A2A_INVALID_URL`、
`A2A_PRIVATE_NETWORK_BLOCKED`、`A2A_INVALID_CARD`、`A2A_NO_COMPATIBLE_PROTOCOL`、
`A2A_AUTHENTICATION_FAILED`、`A2A_TIMEOUT`、`A2A_ABORTED`、
`A2A_STREAM_INTERRUPTED`，以及官方错误的 `TASK_NOT_FOUND` / `TASK_NOT_CANCELABLE`。
发现或连接失败时返回 HTTP 错误；已经开始流式传输时发送 SSE error，不再发送 done。
错误不会触发自动重发消息或自动取消远端 Task。

现有 Bun Server 的 Pino 日志接收结构化记录，包含 requestId、operation、phase、
timestamp、durationMs、错误 code 或 SSE eventType。事件级日志使用 debug；执行
完成与开始使用 info；失败使用 warn。记录不包含消息正文、认证头、URL 查询参数
或远端错误响应正文。调用方也可以向独立服务注入自己的 logger。

## 后续 harness 接入边界

同进程 TypeScript harness 可直接使用 `@browseros/server/a2a`，并自己维护任务关联；
也可组合应用层的 `experts/registry.ts` 与 `experts/delegation.ts`，复用注册与会话隔离。
这些业务模块独立于 `sdk/`，不会进入无数据库依赖的 Client Bundle。
协议 SDK 不保存应用会话，也不负责工具权限、预算、审批或调度。

本仓库现有 `crates/harness-integrations` 和 `apps/claw-server-rust` 中的 harness
管理代码属于独立 Rust/MCP 路径，不能直接 import TypeScript。接入这些外部 harness
时，应增加受控的 MCP/RPC 工具适配器，仍由此 Client 服务完成 A2A 通信。
当前已接入 GensideAI 的 AI SDK 工具循环和专家配置界面，尚未接入这些外部 harness 的 MCP/RPC 工具。

如果以后出现多个独立 TypeScript 服务需要直接复用协议实现，再将
`sdk` 和 Client 服务提取到 workspace package；现在保留 `src/a2a` 的模块边界即可。

## 上游维护与验证

`sdk/LICENSE` 保留 Apache-2.0 许可证，`package.upstream.json` 和
`README.upstream.md` 保留来源信息。`UPSTREAM.json` 记录原始 SHA-256，及本项目
TypeScript/Bun 类型兼容补丁后的哈希和原因。四处最小补丁只增加类型断言、
override 标记或显式 undefined 返回；上游源码不参与项目格式化和未使用代码扫描。

在 `packages/browseros-agent` 执行：

```powershell
bun scripts/a2a/vendor-sdk.ts D:/GensideAI/a2a
```

同步脚本遇到补丁锚点变化会停止并提示人工审核。升级时需检查上游依赖与删除的
文件，再同步源码，并运行：

```powershell
cd apps/server
bun run typecheck
bun run test:a2a
bun run build:a2a
bun run verify:a2a-bundle
```

A2A v1 ProtoJSON 编解码与生成的协议类型由 `@browseros/a2a-wire` 共享。旧 SDK 的两个入口继续重导出同一份文件。供应脚本同步记录共享源路径和 SHA-256，独立 A2A Bundle 也会编入这份共享实现。 [来源](sdk/UPSTREAM.json)
