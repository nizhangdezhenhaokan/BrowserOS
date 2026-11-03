# 正式版智能体执行日志

内置 GensideAI 智能体在普通本地历史会话中自动保存后台执行日志。生产编译产物同样支持，不依赖 AI SDK DevTools、开发模式或前端页面。现有聊天界面和聊天接口不会返回这些日志。

此记录覆盖内置智能体的模型调用和工具执行；外部 ACP 智能体仍使用各自的日志机制。

## 位置

```text
<BrowserOS 数据目录>/agent-execution-logs/
  conversation-<会话 ID>/
    <本轮 runId>.html
```

数据目录沿用 `getBrowserosDir()`：缺省正式版为 `%USERPROFILE%\.browseros`，开发版为 `%USERPROFILE%\.browseros-dev`；设置了 `BROWSEROS_DIR` 时以该目录为准。每次提问产生独立文件，同一会话的多轮提问放在同一目录。常规 Server 日志中的 `Agent execution log started` 会记录实际文件路径。

每轮只生成一份 UTF-8 HTML，不再生成 JSONL。双击即可离线查看，无需额外转换或安装工具。报告包含用户请求、对话结束状态、耗时、模型步骤与工具调用统计、执行流程，以及按步骤排列的完整事件；支持搜索、按事件类型或步骤筛选、展开/收起和复制完整 data。流式事件默认隐藏，可通过复选框或事件类型筛选查看。

事件在执行过程中持续追加到同一份 HTML；任务失败、中断或进程退出前已写入的完整记录仍然可读。运行中打开文件后，可刷新查看后续记录。HTML 的可选 body/html 结束标签省略，以便持续追加。文件内部保留完整结构化事件，按 `sequence` 排序；共同字段包含 `timestamp`（UTC）、`conversationId`、`runId`，模型和工具事件另含从 1 开始的 `step`。页面时间按打开文件的浏览器所在时区显示，内部时间仍为 UTC。

模型提示词、工具结果等详情按需展开，长内容不会在摘要中铺满页面。日志独立于 `LOG_LEVEL`，不会因摘要显示或控制台的文本截断而丢失原始数据。执行流程根据事件生成，不额外调用模型；“对话完成”不代表后台取数、登录或审核成功，业务状态以工具返回为准。

## 记录内容

| type | data |
| --- | --- |
| `run-start` | 用户原始问题和运行模式 |
| `model-request` | 模型实际收到的 `messages`（含完整 system、user、assistant、tool 消息）、工具定义、模型名和工具选择设置 |
| `model-stream` | 模型返回的 SDK 流事件，包括文本、reasoning、工具调用 JSON 及结束信息；工具入参碎片会先合并再脱敏保存 |
| `model-response` | 本步汇总的模型文字、reasoning、工具调用和完成/中断状态；非流式调用保存返回的 content、usage、finishReason |
| `assistant-response` | 专家问答的实际最终回复；主模型流式正文过滤来源段及源文件下载入口，不追加来源文字；`evidence` 保留程序用于文件标签的四个展示字段，可能与原始模型文字不同 |
| `tool-call` | 工具名、toolCallId、执行入参 |
| `tool-result` | 工具名、toolCallId、入参、执行结果或异常、耗时 |
| `model-error` / `run-error` | 请求或执行异常 |
| `run-end` | 本轮 completed、failed 或 aborted 状态 |

模型请求在消息规范化和上下文裁剪之后记录；它可能与前端保存的聊天历史不同。工具结果在工具执行结束时独立落盘，不依赖下一次模型调用。模型流事件边生成边追加，取消和失败前已经返回的部分也会保留。错误和日志写入失败不改变原有聊天行为。

仅保存模型接口实际返回的 reasoning；未返回的内部推理无法记录。传输用的认证请求头和 Provider 配置不写入此日志；可识别的密码、API Key 字段和密码命令行参数会在写入 HTML 前脱敏。普通消息文本仍保留原文，可能包含用户输入的业务数据。二进制值使用 base64 表示，不截断消息正文。日志中的 HTML、脚本或 Markdown 均作为文本展示；查看器不加载网络资源。

扩展专用表单输入的临时账号密码直接交给浏览器原生内存库，不进入 Server、模型提示词、聊天历史或此日志。这里仅可能记录 `request_credentials` 的状态和 `credential_ref`；脚本返回值已在浏览器内过滤凭据。详见 [浏览器内临时凭据](../../../docs/gensideai-temporary-credentials.md)。

## 查看

正式版 Windows PowerShell，先找最近的一次运行：

```powershell
$logRoot = Join-Path $env:USERPROFILE '.browseros\agent-execution-logs'
$latestLog = Get-ChildItem -LiteralPath $logRoot -Recurse -File -Filter '*.html' |
  Sort-Object LastWriteTime -Descending |
  Select-Object -First 1
$latestLog.FullName
```

直接在浏览器打开该文件：

```powershell
Invoke-Item -LiteralPath $latestLog.FullName
```

排查时，也可用项目附带脚本从 HTML 提取完整事件，输出格式化 JSON 到标准输出：

```powershell
bun scripts/inspect-agent-execution-log.ts --latest
bun scripts/inspect-agent-execution-log.ts --file 'C:\实际路径\本轮日志.html'
bun scripts/inspect-agent-execution-log.ts --latest --type model-request
```

新版本不会修改或删除已有的 JSONL。需要查看历史日志时，可使用同一脚本转换成 HTML；目标文件必须尚不存在，以免覆盖原文件：

```powershell
bun scripts/inspect-agent-execution-log.ts --file 'C:\实际路径\旧日志.jsonl' --html --output 'C:\实际路径\可读日志.html'
```

HTML 查看不依赖 Bun；上述脚本仅用于开发诊断及历史日志转换。页面模板与脚本通过文本导入嵌入正式 Server 编译产物，无需另行分发查看器资源。

## 验证

```powershell
cd apps/server
bun test --preload ./tests/__helpers__/test-env.ts ./tests/lib/agent-execution-log.test.ts ./tests/agent/execution-log.test.ts ./tests/api/services/chat-service.test.ts
bun run typecheck
cd ../..
bun scripts/test-agent-execution-log-browser.ts --browser 'C:\实际路径\chrome.exe'
```

浏览器测试使用隔离配置，验证概览、筛选、完整数据、脱敏、脚本注入防护、失败/未结束状态及窄屏布局，不提交业务请求。

无痕会话、云端历史及其他未启用本地历史的请求不落盘。设置运行时环境变量 `BROWSEROS_AGENT_EXECUTION_LOG=false` 并重启 Server 可关闭记录。既有问题不会补录；新问题从启用此版本后开始记录。日志文件独立保存，删除聊天历史不会自动删除诊断文件，可按会话目录手动清理。
