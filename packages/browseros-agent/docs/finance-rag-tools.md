# A2A 财务知识库问答

财务知识库通过设置页注册的 A2A 专家调用。主智能体先用 `list_expert_agents` 查询能力，再用 `call_expert_agent` 委派；异步 Task 通过 `get_expert_task` 查询。浏览器不再注册直接访问 RAG 的问答和原文工具，也不再打包或自动安装 `caiwu-rag` 技能。财务取数技能 `trigger-finance-audit` 暂停内置，仅保留源码供后续修改。

## 等待与性能

专家收到提交后可以先返回 `submitted/working`。`call_expert_agent` 取得任务编号后，由 Agent Server 在同一次工具调用内每隔约 1 秒查询状态，最多等待 30 秒；短任务会直接向模型返回最终结果和 artifacts。`get_expert_task` 跟踪已有任务时使用同样的有界等待。中间查询不经过主模型，不为每次状态读取新增一轮模型调用。

专家返回即时 Message、完成/失败/取消/拒绝状态，或要求补充信息/认证时，立即结束等待。等待超时会返回最新任务和 `wait: {status:"pending", taskId, reason:"timeout", retryAfterMs:5000}`；状态读取失败会返回 `reason:"status_unavailable"` 和错误码。任务已提交，不能重新调用发送工具创建重复任务。长任务应向用户说明进度和任务编号，需要继续等待时再查询。

本地停止会取消等待和正在进行的状态读取，但不会自动取消远端任务。每次查询继续检查专家启用状态和当前会话的任务归属。等待期间不重发原始任务，也不会为获取最终结果重复调用专家业务接口。A2A 1.0 和 0.3 使用相同处理。

这项优化减少主模型查询状态的轮次、上下文和推理开销，不代表专家自身检索或生成答案会变快。状态等待与专家后台执行可能重叠，不能直接将等待时长全部算作节省时间。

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

Agent Server 为每条切片补全 `download_url`：固定前缀 `http://25.75.5.105:30000/dwp-admin-file/download` 加上有效的 `download_url_suffix`。中文及空格按 URL 编码，已编码内容不重复编码。原始出处、分数、文件标识等字段保留；不根据 `file_id`、`row_id`、`file_key` 或文件名推测链接。缺失或无效的后缀不生成链接，也不影响正常回答。

即时返回的 Task、后续查询及取消返回的 Task 均执行同样处理，兼容 A2A 1.0 和 0.3；JSON text part 也支持。其他 Artifact 和专家回答正文保持原样。

主智能体在正文的“依据来源”中为每份引用文件附上 `[查看源文件](download_url)`。界面不再额外渲染“检索来源”及重复条款。没有链接时保留已有出处。源文件无需鉴权，下载仅由用户点击触发，程序不会预取文件。

## 验证

在 `apps/server` 下执行：

```powershell
bun test --preload ./tests/__helpers__/test-env.ts ./tests/a2a/experts.test.ts ./tests/a2a/expert-task-wait.test.ts ./tests/a2a/expert-source-links.test.ts ./tests/agent/expert-registration.test.ts ./tests/lib/skills.test.ts
bun run typecheck
```

测试使用本机模拟专家，不向实际知识库提交问题或下载源文件。
