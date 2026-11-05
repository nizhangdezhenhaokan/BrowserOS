# A2A 财务知识库问答

财务知识库通过设置页注册的 A2A 专家调用。主智能体先用 `list_expert_agents` 查询能力，再用 `call_expert_agent` 委派；异步 Task 通过 `get_expert_task` 查询。浏览器不再注册直接访问 RAG 的问答和原文工具，也不再打包或自动安装 `caiwu-rag` 技能。财务取数技能 `trigger-finance-audit` 内置并自动安装，临时凭据仅交给通过原生完整性校验的内置脚本。

## 等待与性能

专家收到提交后可以先返回 `submitted/working`。`call_expert_agent` 取得任务编号后，由 Agent Server 在同一次工具调用内每隔约 1 秒查询状态，最多等待 30 秒；短任务会直接向模型返回最终结果和 artifacts。`get_expert_task` 跟踪已有任务时使用同样的有界等待。中间查询不经过主模型，不为每次状态读取新增一轮模型调用。

专家返回即时 Message、完成/失败/取消/拒绝状态，或要求补充信息/认证时，立即结束等待。等待超时会返回最新任务和 `wait: {status:"pending", taskId, reason:"timeout", retryAfterMs:5000}`；状态读取失败会返回 `reason:"status_unavailable"` 和错误码。任务已提交，不能重新调用发送工具创建重复任务。长任务应向用户说明进度和任务编号，需要继续等待时再查询。

本地停止会取消等待和正在进行的状态读取，但不会自动取消远端任务。每次查询继续检查专家启用状态和当前会话的任务归属。等待期间不重发原始任务，也不会为获取最终结果重复调用专家业务接口。A2A 1.0 和 0.3 使用相同处理。

这项优化减少主模型查询状态的轮次、上下文和推理开销，不代表专家自身检索或生成答案会变快。状态等待与专家后台执行可能重叠，不能直接将等待时长全部算作节省时间。

## 主模型流式回答

专家结果返回后，主模型根据专家答案继续流式生成正文。工具不再提供 `responseMode`，也不会因收到专家 `answer` 提前结束主模型循环；需要比较、汇总或继续操作时保持正常流程。

A2A Task 通过 `toModelOutput` 精简模型输入：回答内容仅取 `name` 严格等于 `answer` 的 Artifact 中的文本 parts；不以 `artifactId` 代替 `name`。所有其他 Artifact、`sourceReferences`、history、元数据及下载字段均不进入模型上下文。保留任务标识、状态和等待信息供任务控制使用。原始工具结果仍保存在执行记录中供诊断，既不修改专家原始数据，也不作为模型的额外回答依据。

程序不再向正文追加来源段，主模型也不输出“依据来源”“检索来源”“参考来源”等来源段或文件清单。缺少、空白或非文本的 `answer` 不回退到其他 Artifact，主模型应如实说明缺少有效答案。没有 Artifact 的即时协议 Message 保持正常消息处理。

回复流会在显示前过滤来源段、移除“查看源文件”及源文件下载链接；只暂存可能构成来源标题或链接的片段，不缓存整条答案。处理后的回复进入聊天历史，HTML 执行日志以“最终回复”记录，原始模型回复仍独立保留。旧消息中的来源段与下载入口在界面渲染时同样隐藏，历史原始记录不修改；后续模型请求继续过滤旧的程序来源段。

## 专家回答与下载限制

专家的回答 Artifact 示例：

```json
{
  "name": "answer",
  "parts": [{ "text": "出差是指工作人员临时到常驻地以外地区执行公务。" }]
}
```

`retrieved_slices` 仅由程序提取用于界面展示，不参与模型回答；其他 Artifact 仍只保留在原始执行记录中。旧历史工具结果重放时也执行同样的 answer 筛选。

## 回复完成后的引用文件标签

程序遍历已完成专家任务的所有 `retrieved_slices` Artifact、parts 和 slices，支持 data part 与 JSON text part，仅提取 `file_name`、`source_file`、`chapter`、`clause` 四个字符串字段，并去除完全相同的切片。不读取下载字段，不请求文件服务。

主模型成功结束正文回复后，服务端通过流结束事件的消息元数据 `browseros.expertEvidence` 发布这些展示字段。未完成或失败的专家任务、缺少文本 answer、主模型报错、取消、输出截断或没有正文时不发布。元数据与聊天消息一起保存；后续模型请求会从请求副本中移除此元数据，不影响已经保存的界面记录。

界面在回复正文下方显示文件标签，标签文字取 `file_name`。同一文件的多个切片归入一个标签；点击后通过扩展消息向侧边栏所属标签页的顶层内容脚本发送这一个文件的展示字段，在业务网页右侧打开“引用依据原文”浮层，侧边栏宽度不变。浮层使用关闭的 Shadow DOM 隔离样式及原生 dialog 顶层显示，展示 `source_file`（引用文件）及所有切片的 `chapter`（对应章节）、`clause`（对应条例内容）。缺失字段显示“未提供…”；原文按纯文本显示，保留换行，支持长文本滚动、小窗口换行、Esc 和关闭按钮。切换对话会关闭该对话的浮层；关闭请求按打开时的标识匹配，避免旧对话关闭新浮层。页面导航时清理浮层。浏览器内部页面、没有内容脚本的旧页面等无法接收消息时，提示并回退到侧边栏内查看。没有源文件下载入口，也不显示“依据来源”标题。

网页浮层宽度取业务网页可视区域的约 25%，限制在 320–480px；窗口更窄时为两侧预留空间。高度随内容自动收缩，上限为宽度的 1.25 倍，并受可视区域高度限制，长原文在内容区滚动，短原文底部仅保留正常内边距。拖动标题栏可以移动浮层，标题栏获得焦点后也可用方向键移动；拖动和窗口缩放时保持浮层在可视区域内。引用文件、章节、条例三个图标与原型 SVG 一致，网页与侧边栏回退视图共用图标定义。

源文件不允许下载。程序不再拼接 OBS 前缀与 `download_url_suffix`，不使用 `download_url`，也不根据 `file_key`、文件名或 ID 推导地址。发送、查询和取消任务均不会新增下载地址。专家答案进入模型前移除下载入口，提示词禁止生成源文件链接、下载提示或调用工具下载源文件；界面也禁用旧回复里的来源下载链接，不影响普通网站链接。

## 验证

在 `apps/server` 下执行：

```powershell
bun test --preload ./tests/__helpers__/test-env.ts ./tests/a2a/experts.test.ts ./tests/a2a/expert-task-wait.test.ts ./tests/agent/expert-sources.test.ts ./tests/agent/expert-registration.test.ts ./tests/lib/skills.test.ts
bun run typecheck
```

测试使用本机模拟专家，不向实际知识库提交问题或下载源文件。

在项目根目录执行 `bun test packages/shared/src/finance-rag/evidence.test.ts` 验证切片解析；在 `apps/app` 下执行 `bun test components/chat/ExpertEvidenceCitations.test.tsx` 验证展示字段。开发版前端构建后，可在根目录执行 `bun scripts/test-expert-evidence-browser.ts`，使用隔离浏览器与模拟数据验证文件标签、弹窗、键盘与侧边栏布局。

执行 `bun scripts/test-expert-evidence-page.ts` 可通过临时扩展和隔离浏览器验证真实的扩展到内容脚本消息、所属标签页定位、多个文件与切片、网页样式隔离、窄窗口、关闭和对话清理、页面刷新后重开，以及内部页面回退。默认使用本机编译的 BrowserOS，也可用 `--browser <浏览器可执行文件>` 指定支持加载未打包扩展的 Chromium。测试只使用本机模拟网页与引用数据。
