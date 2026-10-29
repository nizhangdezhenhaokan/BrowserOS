# 正式版智能体执行日志

内置 GensideAI 智能体在普通本地历史会话中自动保存后台执行日志。生产编译产物同样支持，不依赖 AI SDK DevTools、开发模式或前端页面。现有聊天界面和聊天接口不会返回这些日志。

此记录覆盖内置智能体的模型调用和工具执行；外部 ACP 智能体仍使用各自的日志机制。

## 位置

```text
<BrowserOS 数据目录>/agent-execution-logs/
  conversation-<会话 ID>/
    <本轮 runId>.jsonl
```

数据目录沿用 `getBrowserosDir()`：缺省正式版为 `%USERPROFILE%\.browseros`，开发版为 `%USERPROFILE%\.browseros-dev`；设置了 `BROWSEROS_DIR` 时以该目录为准。每次提问产生独立文件，同一会话的多轮提问放在同一目录。常规 Server 日志中的 `Agent execution log started` 会记录实际文件路径。

日志为 UTF-8 JSONL，每行一个完整 JSON 事件，按 `sequence` 排序；共同字段包含 `timestamp`（UTC）、`conversationId`、`runId`，模型和工具事件另含从 1 开始的 `step`。日志独立于 `LOG_LEVEL`，不会因控制台的文本截断而丢失长提示词或工具结果。

## 记录内容

| type | data |
| --- | --- |
| `run-start` | 用户原始问题和运行模式 |
| `model-request` | 模型实际收到的 `messages`（含完整 system、user、assistant、tool 消息）、工具定义、模型名和工具选择设置 |
| `model-stream` | 模型返回的 SDK 流事件，包括文本、reasoning、工具调用 JSON 及结束信息；工具入参碎片会先合并再脱敏保存 |
| `model-response` | 本步汇总的模型文字、reasoning、工具调用和完成/中断状态；非流式调用保存返回的 content、usage、finishReason |
| `tool-call` | 工具名、toolCallId、执行入参 |
| `tool-result` | 工具名、toolCallId、入参、执行结果或异常、耗时 |
| `model-error` / `run-error` | 请求或执行异常 |
| `run-end` | 本轮 completed、failed 或 aborted 状态 |

模型请求在消息规范化和上下文裁剪之后记录；它可能与前端保存的聊天历史不同。工具结果在工具执行结束时独立落盘，不依赖下一次模型调用。模型流事件边生成边追加，取消和失败前已经返回的部分也会保留。错误和日志写入失败不改变原有聊天行为。

仅保存模型接口实际返回的 reasoning；未返回的内部推理无法记录。传输用的认证请求头和 Provider 配置不写入此日志；可识别的密码、API Key 字段和密码命令行参数会脱敏。普通消息文本仍保留原文，可能包含用户输入的业务数据。二进制值使用 base64 表示，不截断消息正文。

扩展专用表单输入的临时账号密码直接交给浏览器原生内存库，不进入 Server、模型提示词、聊天历史或此日志。这里仅可能记录 `request_credentials` 的状态和 `credential_ref`；脚本返回值已在浏览器内过滤凭据。详见 [会话级临时凭据](../../../docs/gensideai-temporary-credentials.md)。

## 查看

正式版 Windows PowerShell，先找最近的一次运行：

```powershell
$logRoot = Join-Path $env:USERPROFILE '.browseros\agent-execution-logs'
$latestLog = Get-ChildItem -LiteralPath $logRoot -Recurse -File -Filter '*.jsonl' |
  Sort-Object LastWriteTime -Descending |
  Select-Object -First 1
$latestLog.FullName
```

用文本编辑器打开该文件，或实时跟踪追加事件：

```powershell
Get-Content -LiteralPath $latestLog.FullName -Encoding UTF8 -Wait
```

也可用项目附带脚本将日志格式化为便于阅读的 JSON：

```powershell
bun scripts/inspect-agent-execution-log.ts --latest
bun scripts/inspect-agent-execution-log.ts --file 'C:\实际路径\本轮日志.jsonl'
bun scripts/inspect-agent-execution-log.ts --latest --type model-request
```

脚本从 `BROWSEROS_DIR` 或默认正式版数据目录寻找文件，输出到标准输出；重定向到文件即可保存格式化结果。安装版没有 Bun 命令时可直接使用 PowerShell：

```powershell
$events = @(Get-Content -LiteralPath $latestLog.FullName -Encoding UTF8 |
  Where-Object { $_.Trim() } |
  ForEach-Object { $_ | ConvertFrom-Json })
ConvertTo-Json -InputObject $events -Depth 100 |
  Set-Content -Encoding UTF8 .\execution-log.json
```

无痕会话、云端历史及其他未启用本地历史的请求不落盘。设置运行时环境变量 `BROWSEROS_AGENT_EXECUTION_LOG=false` 并重启 Server 可关闭记录。既有问题不会补录；新问题从启用此版本后开始记录。日志文件独立保存，删除聊天历史不会自动删除诊断文件，可按会话目录手动清理。
