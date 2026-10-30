# A2A 财务知识库问答

财务知识库通过设置页注册的 A2A 专家调用。主智能体先用 `list_expert_agents` 查询能力，再用 `call_expert_agent` 委派；异步 Task 通过 `get_expert_task` 查询。浏览器不再注册直接访问 RAG 的问答和原文工具，也不再打包或自动安装 `caiwu-rag` 技能。财务取数技能 `trigger-finance-audit` 内置并自动安装，临时凭据仅交给通过原生完整性校验的内置脚本。

## 等待与性能

专家收到提交后可以先返回 `submitted/working`。`call_expert_agent` 取得任务编号后，由 Agent Server 在同一次工具调用内每隔约 1 秒查询状态，最多等待 30 秒；短任务会直接向模型返回最终结果和 artifacts。`get_expert_task` 跟踪已有任务时使用同样的有界等待。中间查询不经过主模型，不为每次状态读取新增一轮模型调用。

专家返回即时 Message、完成/失败/取消/拒绝状态，或要求补充信息/认证时，立即结束等待。等待超时会返回最新任务和 `wait: {status:"pending", taskId, reason:"timeout", retryAfterMs:5000}`；状态读取失败会返回 `reason:"status_unavailable"` 和错误码。任务已提交，不能重新调用发送工具创建重复任务。长任务应向用户说明进度和任务编号，需要继续等待时再查询。

本地停止会取消等待和正在进行的状态读取，但不会自动取消远端任务。每次查询继续检查专家启用状态和当前会话的任务归属。等待期间不重发原始任务，也不会为获取最终结果重复调用专家业务接口。A2A 1.0 和 0.3 使用相同处理。

这项优化减少主模型查询状态的轮次、上下文和推理开销，不代表专家自身检索或生成答案会变快。状态等待与专家后台执行可能重叠，不能直接将等待时长全部算作节省时间。

## 主模型流式回答，程序补充来源

专家结果返回后，主模型根据专家答案继续流式生成正文。工具不再提供 `responseMode`，也不会因收到专家 `answer` 提前结束主模型循环；需要比较、汇总或继续操作时保持正常流程。

知识库工具通过 `toModelOutput` 精简模型输入：保留任务标识、状态、专家文本答案和 `sourceReferences`，移除原始 `retrieved_slices`、重复 history、分数、文件键、下载后缀及完整下载 URL。来源摘要保留每条切片的 `row_id`、`file_name`、`source_file`、`chapter`、`clause`；完整工具结果仍保存在执行记录中，供诊断及程序生成链接。其他非知识库专家的结果保持原有结构。

主模型只回答正文，不输出来源段。程序在主模型正常结束后统一追加来源；流式识别并去除模型重复输出的来源标题或独立文件列表，保留正文及其后续解释。不会缓存整条答案后再一次性显示。多个已完成的知识库专家可合并来源。失败、未完成、缺少答案、生成报错或中断时不追加完成态来源。

来源段进入正常消息流和聊天历史，显示内容与持久化内容一致；后续模型请求会移除程序来源段，工具历史继续经过精简，避免再次带入长 URL。HTML 执行日志以“最终回复（程序附来源）”记录处理后的完整回复，原始模型回复仍独立保留。

## 来源链接

专家在名为 `retrieved_slices` 的 Artifact 中返回 JSON data part：

```json
{
  "slices": [
    {
      "row_id": "2103048839692328962_excel_13",
      "file_name": "差旅费.xlsx",
      "source_file": "差旅费.xlsx",
      "chapter": "第七章 报销管理",
      "clause": "第X条 票据遗失需提供证明。",
      "file_key": "test/dwpadmin/xxx/差旅费.xlsx",
      "download_url_suffix": "?fileKey=test/dwpadmin/xxx/差旅费.xlsx"
    }
  ]
}
```

Agent Server 遍历所有 `retrieved_slices` Artifact、所有 parts 及每个 `slices` 数组的全部元素。下载地址只由程序按以下规则生成：

```text
http://25.75.5.105:30000/dwp-admin-file/download + download_url_suffix
```

不读取专家提供的 `download_url`，也不根据 `file_key`、文件名或 ID 猜测地址。后缀必须为非空的 `?fileKey=...` 单参数查询，拒绝控制字符、额外查询参数及片段；中文和空格由程序编码，已编码内容不会重复编码。无有效后缀的文件只显示名称和章节，继续处理后面的文件。

即时返回的 Task、后续查询及取消返回的 Task 均执行同样处理，兼容 A2A 1.0 和 0.3；JSON text part 也支持。程序生成的地址仅用于最终来源段，不发送给主模型。相同文件的多个切片在模型摘要中分别保留，展示时按文件合并章节和链接。

最终来源统一为 `- 文件名 · 章节 [查看源文件](完整地址)`。文件名保持普通文本，只有“查看源文件”作为超链接，不再由主模型决定链接文案。文件名与章节作为 Markdown 文本转义；界面不额外渲染“检索来源”或重复摘录条款。下载仅由用户点击触发，程序不会预取文件。

## 验证

在 `apps/server` 下执行：

```powershell
bun test --preload ./tests/__helpers__/test-env.ts ./tests/a2a/experts.test.ts ./tests/a2a/expert-task-wait.test.ts ./tests/a2a/expert-source-links.test.ts ./tests/agent/expert-sources.test.ts ./tests/agent/expert-registration.test.ts ./tests/lib/skills.test.ts
bun run typecheck
```

测试使用本机模拟专家，不向实际知识库提交问题或下载源文件。
