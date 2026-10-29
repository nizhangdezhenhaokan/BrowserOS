# 财务 RAG 问答接口约定

依据用户提供的《财务RAG知识库智能问答 API》v4.4.2（2026-10-28）及用户确认的下载约定整理，仅保留本技能使用的三个接口和源文件链接。服务默认地址为 `http://10.208.211.248:28000`，接口无需管理员 Key。

## 问答：POST /api/query

请求体为 JSON：

```json
{"query":"火车票丢了怎么报销","return_debug":false}
```

`query` 为必填非空字符串；`session_id` 可选，不传为单轮。传入后，服务会读取本会话历史、补全问题指代，并自动保存本轮历史。默认沿用服务端的召回、改写、rerank、阈值和历史轮数设置；本客户端不覆盖这些参数。

问答响应示意：

```json
{
  "status": "answered",
  "answer": "服务生成的回答",
  "session_id": null,
  "retrieved": [{
    "row_id": "2103048839692328962_excel_13",
    "file_id": 2103048839692328962,
    "file_name": "差旅费.xlsx",
    "source_file": "差旅费.xlsx",
    "file_key": "test/dwpadmin/差旅费.xlsx",
    "download_url_suffix": "?fileKey=test/dwpadmin/差旅费.xlsx",
    "chapter": "第七章 报销管理",
    "clause": "实际命中的条款",
    "sheet_name": "问题答疑",
    "row_number": 13,
    "page": null,
    "answer": "命中的答案片段",
    "score": 0.9231,
    "rerank_score": 0.9502
  }]
}
```

- `answered`：给出回答；仍需查看引用是否支持结论。
- `clarify`：低于阈值，服务返回澄清问题。
- `no_match`：没有召回；不代表实际制度中没有规定。

文档总体约定用 `code == 0` 判断成功，但问答成功示例没有 `code` 和 `success`。客户端允许它们缺省，并校验 `status/answer/retrieved`；存在 `code` 时必须是整数 0，存在 `success` 时必须为布尔 true。未知业务状态不会被当成正常回答。

脚本的问答输出保留 `status/answer/session_id/retrieved`，另添加顶层 `success`。不返回调试召回和问题改写字段。

## 源文件查看

对每条 `retrieved`，完整下载地址 = `http://25.75.5.105:30000/dwp-admin-file/download` + `download_url_suffix`。客户端会校验后缀并添加 `download_url`；原来的 `file_key`、`download_url_suffix` 及出处字段保留。中文和空格按 URL 编码，已编码的值不再二次编码。

下载无需鉴权，不发送 `Authorization` 或管理员 Key。仅用户点击“查看源文件”后才 GET；查询、回答渲染和悬停提示均不下载源文件。支持的格式由浏览器预览，其他格式下载后打开。

每条来源分别显示文件名与查看链接。旧数据的后缀可能为空：保留出处，显示未提供下载链接，不从其他 ID 猜链接。上游提供的任意 `download_url` 不作为可信地址，客户端只使用固定 OBS 前缀及合法的单个 `fileKey` 查询后缀生成链接。

## 原文：GET /api/slice/{row_id}

只使用问答结果返回的 `row_id`，按路径段编码。响应含：

- `id`：原切片 ID。
- `metadata.raw_content`：原内容；表格通常包含带列名的整行。
- `metadata.source_file/chapter/clause/page/sheet_name/row_number`：出处及位置。
- `answer`：答案列或文档片段。
- `remark`：附加说明或适用条件。

脚本输出为 `{"success":true,"status":"source_found","source":{...}}`。原文接口依赖服务端的 JSONL 备份；备份清理后可能返回 404。不要把原文不可查误认为整库不存在对应制度。

## 检查：GET /health

文档响应包含 `status: "ok"`、`question_collection`、`answer_collection` 和服务端存储路径。客户端校验状态及两个集合名称字段，输出 `service_ready`；不回传服务端存储路径。该检查不能证明某条政策存在或某个回答正确。

## 客户端边界与错误

- Python 3.10+，仅标准库；无需安装 requests 或其他依赖。
- 地址可由 `CAIWU_RAG_BASE_URL` 或子命令的 `--base-url` 配置，必须是 HTTP(S) 服务根地址，不能带账号密码、查询、片段或额外路径。TLS 使用系统默认校验。
- 健康检查/原文/问答的默认网络等待超时分别为 5/20/120 秒，子命令 `--timeout` 可设为大于 0 且不超过 600 的秒数。它是网络等待超时，不是整个智能体任务的截止时间。
- 请求体最多 1 MiB，响应最多 2 MiB。禁止重定向，不读取系统代理设置，不自动重试。
- JSON 中所有 `file_id` 转为字符串，保留 Python 解析出的整数精度。JavaScript 在普通 `JSON.parse` 后再转 `BigInt` 无法恢复已丢失的精度；不要再把脚本返回的 ID 转为 Number。
- `clarify` 和 `no_match` 表示接口成功返回业务结果，脚本退出码为 0；调用或格式失败的退出码为 1，命令参数错误为 2。错误输出同样是 JSON，不输出 traceback 或整段上游响应。
- 常见失败状态：`invalid_input`、`service_unreachable`、`request_timeout`、`redirect_blocked`、`http_error`、`service_error`、`invalid_response`、`response_too_large`、`source_not_found`。

脚本不实现 `/api/chat/clear` 或知识库管理操作。检查和原文读取不修改知识库；带 `session_id` 的问答会按服务约定写入会话历史。
