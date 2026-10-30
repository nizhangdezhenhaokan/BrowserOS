# A2A 财务知识库问答

财务知识库通过设置页注册的 A2A 专家调用。主智能体先用 `list_expert_agents` 查询能力，再用 `call_expert_agent` 委派；异步 Task 通过 `get_expert_task` 查询。浏览器不再注册直接访问 RAG 的问答和原文工具，也不再打包或自动安装 `caiwu-rag` 技能。财务取数技能 `trigger-finance-audit` 内置并自动安装，临时凭据仅交给通过原生完整性校验的内置脚本。

## 等待与性能

专家收到提交后可以先返回 `submitted/working`。`call_expert_agent` 取得任务编号后，由 Agent Server 在同一次工具调用内每隔约 1 秒查询状态，最多等待 30 秒；短任务会直接向模型返回最终结果和 artifacts。`get_expert_task` 跟踪已有任务时使用同样的有界等待。中间查询不经过主模型，不为每次状态读取新增一轮模型调用。

专家返回即时 Message、完成/失败/取消/拒绝状态，或要求补充信息/认证时，立即结束等待。等待超时会返回最新任务和 `wait: {status:"pending", taskId, reason:"timeout", retryAfterMs:5000}`；状态读取失败会返回 `reason:"status_unavailable"` 和错误码。任务已提交，不能重新调用发送工具创建重复任务。长任务应向用户说明进度和任务编号，需要继续等待时再查询。

本地停止会取消等待和正在进行的状态读取，但不会自动取消远端任务。每次查询继续检查专家启用状态和当前会话的任务归属。等待期间不重发原始任务，也不会为获取最终结果重复调用专家业务接口。A2A 1.0 和 0.3 使用相同处理。

这项优化减少主模型查询状态的轮次、上下文和推理开销，不代表专家自身检索或生成答案会变快。状态等待与专家后台执行可能重叠，不能直接将等待时长全部算作节省时间。

## 直接复用专家答案

单个知识库专家的答案足以完成用户请求时，主模型在 `call_expert_agent` 或 `get_expert_task` 中设置 `responseMode: "direct"`，并把用户的完整提问、语言和格式要求交给专家。工具返回已完成的 Task，且包含非空的纯文本 `answer` Artifact 及 `retrieved_slices` 时，程序直接输出专家答案，由程序追加来源，结束本轮工具循环。不会再请求主模型重新改写答案或逐字生成完整编码 URL。

直接回复只适用于该模型步骤仅调用一个专家工具的情况。需要比较多个专家、汇总改写答案或继续执行操作时，使用默认的 `responseMode: "synthesize"`。等待超时、失败、要求补充信息/认证、即时 Message、缺少答案或包含非文本答案时，继续交由主模型处理，不冒充已完成。

程序输出进入正常的消息流和聊天历史，显示内容与持久化内容一致。HTML 执行日志以“专家答案（程序附来源）”单独记录最终回复，不伪装成一次模型生成。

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
      "download_url_suffix": "?fileKey=test/dwpadmin/xxx/差旅费.xlsx",
      "download_url": "https://files.example.com/download?fileKey=test/dwpadmin/xxx/%E5%B7%AE%E6%97%85%E8%B4%B9.xlsx"
    }
  ]
}
```

Agent Server 遍历所有 `retrieved_slices` Artifact、所有 parts 及每个 `slices` 数组的全部元素。直接保留专家返回的有效 HTTP(S) `download_url`，不重新编码、修改参数或拼接固定 OBS 前缀；`download_url_suffix`、`file_key`、文件名和 ID 均不用于生成链接。缺失或无效链接时保留该切片的其他字段，并继续处理后续切片。原始出处、分数和文件标识等数据保留。

即时返回的 Task、后续查询及取消返回的 Task 均执行同样处理，兼容 A2A 1.0 和 0.3；JSON text part 也支持。其他 Artifact 和专家回答正文保持原样。发送和查询工具在等待结束后，还会将每条切片的文件名、row_id、章节、条款及已有链接整理为顶层 `sourceReferences` 数组，方便主模型完整读取，避免只使用首条。相同文件的多个切片仍分别保留，界面引用时再按文件去重。

直接回复时，由程序在正文的“依据来源”中列出所有不同文件及章节，有链接时附上“查看源文件”。同一文件的多个切片合并展示，源数据仍完整保留；专家正文已有的相同链接不重复追加。文件名和章节作为 Markdown 文本转义，URL 原值保留。界面不额外渲染“检索来源”及重复条款。首条或其他切片没有链接时，保留其文件名及已有出处，不省略后面的有链接文件。下载仅由用户点击触发，程序不会预取文件。

## 验证

在 `apps/server` 下执行：

```powershell
bun test --preload ./tests/__helpers__/test-env.ts ./tests/a2a/experts.test.ts ./tests/a2a/expert-task-wait.test.ts ./tests/a2a/expert-source-links.test.ts ./tests/agent/expert-answer.test.ts ./tests/agent/expert-registration.test.ts ./tests/lib/skills.test.ts
bun run typecheck
```

测试使用本机模拟专家，不向实际知识库提交问题或下载源文件。
