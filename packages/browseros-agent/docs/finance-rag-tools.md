# Agent Server 财务 RAG 查询工具

内置 AI SDK 智能体提供 `finance_rag_ask` 和 `finance_rag_get_source`，普通模式及只读聊天均可用。HTTP 请求由 Agent Server 发出，不依赖 Python、技能安装或文件工作区；不经过网页 fetch、CORS 或 Python 回环通道。现有浏览器 MCP 和外部 ACP 工具目录不增加这两个工具。

## 配置与部署

默认服务根地址是 `http://10.208.211.248:28000`。可在 Agent Server 的运行环境配置 `CAIWU_RAG_BASE_URL`，例如：

```powershell
$env:CAIWU_RAG_BASE_URL = 'http://10.208.211.248:28000'
```

地址只接受 HTTP(S) 根地址，不带认证信息、额外路径、查询或片段。配置在调用时检查；工具构建阶段不进行健康探测或网络连接。服务未部署、地址配置错误或内网不通会返回工具错误，不影响智能体创建和后续聊天。打包程序在缺省配置下使用上述内网地址；运行环境覆盖不改变原有 Python 技能的配置文件。

需要重建并分发 Agent Server 后生效，无需修改 Chromium 原生执行器。本次没有将财务问答技能安装或打包进浏览器；独立技能仍保存在用户指定的 `D:\GensideAI\skills\caiwu-rag`。

## 工具接口

`finance_rag_ask` 输入：

```json
{"query":"需要查询的明确问题","use_history":false}
```

`use_history` 可省略，默认单轮。程序调用 `POST /api/query`，发送 `query`、`return_debug:false`，启用多轮时再加程序生成的 `session_id`。不向模型开放地址、路径、管理员 Key、阈值或其他调优参数。

成功结果保留 `status`、`answer`、`retrieved` 和 `session_id`，并附 `success:true`、`isError:false`、`origin:"finance-rag"`。`answered`、`clarify`、`no_match` 都是正常业务结果。客户端接受问答接口缺省的顶层 `code/success`，但存在时必须分别为整数 0 和布尔 true。

`finance_rag_get_source` 输入：

```json
{"row_id":"从 retrieved 返回的切片 ID"}
```

调用 `GET /api/slice/{row_id}`，结果的 `source` 对象保留原文、metadata、位置及备注。404 返回 `source_not_found`，不解释成知识库无匹配。引用中的整数 `file_id` 在 JSON 解析前转为字符串，避免 int64 经 JavaScript Number 丢失精度。

## 生命周期与隔离

- 问答和原文请求的总期限分别为 120 秒、20 秒，覆盖连接、响应头和响应体。用户取消通过 AI SDK `abortSignal` 中止请求；返回部分正文时也受相同期限约束。
- 请求体最多 1 MiB，解码后的响应体最多 2 MiB。超限或格式错误不返回部分答案。
- 使用独立的 Node HTTP(S) 请求直连，禁用连接池和 HTTP 重定向，不读取或修改代理环境变量；连接中断、超时或 HTTP 错误不自动重试。该实现兼容项目现用的 Bun 1.4.2，避免依赖较新版本 fetch 的代理关闭选项。工具描述也要求智能体不要切换通道自动重发。
- 默认不写入 RAG 会话历史。普通模式的 `use_history:true` 使用进程级随机密钥和当前 conversationId 生成不透明标识，同一服务进程中重建智能体仍能复用，同名用户问题不会共享历史。Agent Server 重启后生成新的标识；远端历史保留策略由 RAG 服务管理。
- 只读聊天在输入 schema 和执行器两处拒绝 `use_history:true`，不会通过查询工具写入服务端历史。
- 查询结果以结构化对象交给聊天界面；提供给模型时使用现有随机 nonce 的不可信内容标记。源文档、回答和错误响应不能变成新的执行指令。
- 自定义 MCP 不可覆盖这两个内置工具名。日志只记录工具名、会话 ID、耗时和结果状态，不记录问题、正文、引用或 RAG 会话标识。

## 验证

在 `packages/browseros-agent/apps/server` 下：

```powershell
bun test --preload ./tests/__helpers__/test-env.ts ./tests/tools/finance-rag
bun run typecheck
```

测试使用本机模拟 HTTP 服务和模拟语言模型，不向实际知识库提交问题。覆盖查询和原文的模型调用链、只读模式、会话隔离、引用保留、整数精度、错误格式、重定向、实际连接断开不重放、响应限额、取消和总期限。
