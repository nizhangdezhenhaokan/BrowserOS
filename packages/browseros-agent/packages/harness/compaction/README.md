# Harness Compaction

`@browseros/harness-compaction` 消费可信 Core 提供的内部历史快照及 Context 的压缩候选，返回待提交检查点和替换后的有效历史。

## 执行诊断、上下文与签名下载

公开 `context_compaction` 的范围和摘要受原历史读取权限约束。私有压缩检查点仅在会话级别给出来源水位与投影版本，不公开内部摘要。诊断查看不启动压缩，不以历史记录影响活动执行。

## 服务入口

从 `@browseros/harness-compaction/service` 导入 [`createCompactionService()`](src/service.ts)。`compact(request)` 先检查取消，再验证计划、历史和检查点身份。通过后，服务用 `model-summary` 策略版本 `1` 组装冻结的摘要输入，调用一次 Core 提供的 `runModel(input, signal)`。正常结束并通过摘要校验后，返回冻结的检查点和有效历史。

服务将 Core 提供的合并信号原样传给回调。取消后等待原回调收尾，再以固定 `AbortError` 拒绝，晚到的结果不会生成候选。未取消时，回调错误和摘要校验失败直接拒绝。Core 已接入受监督回调、事务提交与重新计量。 [Core 压缩入口](../core/README.md#core-上下文压缩)

## 计划校验

[`validateCompactionPlan(plan, history)`](src/validation/validate-plan.ts) 捕获独立冻结的历史，核对 Profile、Thread、事件水位、历史投影版本和 revision。即使事件水位相同，revision 不一致也会拒绝。覆盖单元必须非空，在原历史中唯一、连续、按原顺序排列，且全部标记为 `compactable`。目标 token 数必须为正安全整数。

每个历史单元内校验原模型提议和实际反馈，按原 Turn、模型 call ID 和实际 invocationId 核对关联。两侧切点只能落在这些完整单元之间。当前输入、活跃 Turn 的已有模型步骤及结果未知的工具单元必须保留，错误的保留标记会使历史校验失败。

校验成功后返回冻结的计划、历史、左闭右开区间及覆盖单元，供摘要阶段使用。校验只读取已物化的数据。提交时由 Core 在写事务中再次核对原历史边界。

## 摘要策略

[`buildSummarizationInput()`](src/strategies/summarize.ts) 只读取已验证的覆盖单元，按单元和消息的原顺序编码为一条 JSON 用户数据消息。原角色、工具提议参数、模型 call ID 和实际反馈状态保留在数据中。已提交检查点按真实来源标记为 `prior-summary`，供模型合并仍有效的事实。实际 invocationId、私有账本关联和推理原文留在历史账本中。固定摘要指令将历史视作待总结资料，请求的工具列表为空且 `toolChoice` 为 `none`。

[`validateSummaryResult()`](src/strategies/summarize.ts) 复用规范结果校验。它要求 `completed` 且 `finishReason` 为 `stop`，并至少含一段非空白文本。失败、取消、截断、过滤和工具提议都使摘要失效。通过后返回冻结的 user 文本，保留文本块原文及顺序，供检查点构造。

策略分别组装 `ModelInput` 和校验 `ModelResult`。Core 绑定已准备的 `compaction` attempt，对完整请求计量并监督派发、取消和结算。`targetInputTokens` 用于提交前试算实际替换后的完整输入，以及提交后对持久历史的复测。 [Core 压缩入口](../core/README.md#core-上下文压缩)

策略返回共享的 `CompactionModelInput`，检查点构造返回 `CompactionResult`。这两种数据通过共用端口交接。Core 回调只接收无工具的输入和本次取消信号。 [Compaction 协作端口](../core-api/README.md#portscompactionts)

## 检查点与有效历史

[`buildCompactionCheckpoint()`](src/checkpoints/checkpoint.ts) 使用已验证的计划和摘要，以及调用方提供的 `compactionId`、策略 ID 和策略版本。检查点保存原完整边界和按原顺序直接覆盖的单元 ID。再次压缩既有摘要时记录该摘要单元的 ID，供后续沿持久记录追溯。构造时拒绝与当前历史及可见覆盖记录冲突的身份。

原摘要文本前增加一块固定历史来源提示。完整摘要以 user 消息保存，`digest` 使用 Context 的紧凑 JSON SHA-256。检查点 revision 对其身份、原边界、覆盖单元、策略版本及 `digest` 求摘要。有效历史 revision 由原历史 revision 与检查点 revision 共同派生，因此相同输入会得到同一版本。

替换在原区间起点插入 `compaction:<compactionId>` 单元，来源指向完整检查点。区间外单元、当前输入、Profile、Thread、投影版本和公共事件水位保持原值。返回的检查点和有效历史均为冻结的待提交数据。候选构造与 Core 持久重放共用区间和替换规则。 [共享规则](../core-api/src/ports/context-data.ts) · [SQLite 检查点仓储](../storage/README.md#私有上下文压缩检查点)

## 源码复用

- 直接复用 core-api 的 `ContextCompactionPlan`、`ContextHistorySnapshot`、历史投影版本和 `modelCount()`，以及 Context 的 `captureHistory()`、来源解析和单元工具配对。Context 组装仍提供当前执行及步骤上界。Compaction 使用快照自身的活跃输入和保留规则，并用原计划核对全部边界字段。模型账本继续作为可信快照的生产来源。 [契约](../core-api/src/ports/context.ts) · [Context 历史](../context/src/history.ts) · [Core 模型账本](../core/src/persistence/model-execution-ledger.ts)
- DeepSeek Harness `47f943859b` 的 `validateSurfaceRegion()` 在当前 surface 中定位区间并检查两侧切点，`tool-pairing.ts` 用 Session 事件、surface generation 缓存和提议/结果计数计算平衡。本项目沿用当前位置和双侧切点的判据，实际配对直接消费已物化历史的单元校验，逐个核对真实关联。 [区间](../../../../../../deepseek-harness/packages/compaction/compaction-basic/src/region.ts#L315) · [切点](../../../../../../deepseek-harness/packages/compaction/compaction/src/tool-pairing.ts#L117)
- Codex `67f0994b53` 的 `history.rs` 删除首项时按调用身份同步移除对应项，归一化时补缺失输出及移除孤立输出。相关实现依赖 Rust `ResponseItemEnvelope`。本项目保持提议和对应反馈的完整性，遇到真实反馈缺失或孤立时拒绝这份历史。 [历史](../../../../../../codex/codex-rs/core/src/context_manager/history.rs#L726) · [对应项处理](../../../../../../codex/codex-rs/core/src/context_manager/normalize.rs#L243)
- 摘要策略直接复用 `ModelInput`、`ModelResult`、检查点的 user 摘要类型、`parseModelResult()` 以及 Context 的 JSON 捕获与冻结。提取 DeepSeek `47f943859b` 按原顺序读取覆盖区间、筛选文本块并拒绝空白摘要的逻辑。其请求头回放、Provider fallback 和流组装依赖 Session、Cordis 和 `ctx.llm`。本项目以固定指令和单条有序数据消息构造无工具输入，调用归 Core 监督。 [DeepSeek 区间投影](../../../../../../deepseek-harness/packages/compaction/compaction-basic/src/region.ts#L498) · [文本提取](../../../../../../deepseek-harness/packages/compaction/compaction-basic/src/summarizer.ts#L217) · [规范结果校验](../core-api/src/ports/model-data.ts#L259)
- Codex `67f0994b53` 的 `compact.rs` 在流收到完成信号后使用输出，`turn.rs` 为压缩和替换选择运行上下文。这里沿用完整输出才能形成摘要的条件，通过规范 `ModelResult` 接口读取；Rust Session、重试、历史裁剪和替换流程留在各自实现。 [Codex 完成条件](../../../../../../codex/codex-rs/core/src/compact.rs#L825) · [Turn 调度](../../../../../../codex/codex-rs/core/src/session/turn.rs#L1592)
- 检查点直接复用 `ContextCompactionCheckpoint`、`ContextHistorySnapshot`、Context 的 `contextDigest()` 和 JSON 捕获冻结、模型消息解析校验。适配 DeepSeek `47f943859b` 的来源身份、user 摘要包装和单节点切片替换。原来源叶子依赖 DeepSeek 的 `MessageSource` 和品牌 ID，区间提交依赖 Session 日志。本项目用现有 `compaction` 来源联合和历史单元位置表达同一关系。 [DeepSeek 检查点来源](../../../../../../deepseek-harness/packages/compaction/compaction/src/checkpoint.ts#L33) · [摘要包装](../../../../../../deepseek-harness/packages/compaction/compaction-basic/src/summarizer.ts#L189) · [区间替换](../../../../../../deepseek-harness/packages/compaction/compaction-basic/src/region.ts#L427)
- Codex `67f0994b53` 的 `build_compacted_history()` 生成带摘要的替换历史，`replace_compacted_history()` 核对前缀版本并保留后缀。这里保留明确覆盖区间之外的前后单元，将原边界交给后续 Core 写事务复核。Codex 的 Rust 历史封装、用户消息裁剪和 Session 安装使用其自身的投影契约。 [Codex 构造](../../../../../../codex/codex-rs/core/src/compact.rs#L701) · [安装复核](../../../../../../codex/codex-rs/core/src/session/mod.rs#L4496)
- 服务直接调用本包的计划与历史校验、摘要组装和校验、检查点构造，调用前与构造时共用身份校验。DeepSeek `47f943859b` 的区间编排先验证区间，再等待注入的摘要回调，之后才处理替换。其 Session 写日志与预估缩减量留在上游实现。Codex `67f0994b53` 在压缩调用完成后构造替换历史，并由 Session 安装、重新计量。这里衔接一次 Core 回调并返回待提交候选，采用 Context 的取消后等待原任务收尾语义。 [DeepSeek 编排](../../../../../../deepseek-harness/packages/compaction/compaction-basic/src/region.ts#L151) · [Codex 替换](../../../../../../codex/codex-rs/core/src/compact.rs#L409) · [Context 取消](../context/src/service.ts#L449)

## 验证与变更记录

- 2026-12-21 PR-16 第五十二片 说明公开摘要与内部检查点的投影差异。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-diagnostics)

在 browseros-agent 根目录执行 `bun run --filter @browseros/harness-compaction test`。本模块测试接入现有 Harness Storage 和 Context 的 CI 套件。`*.types.ts` 只参与 TypeScript 编译。

- 2026-11-23 实现计划边界、连续覆盖、必保留单元及工具切点校验。18 项单测覆盖过期 revision、错配的工具身份、结果未知和冻结隔离。19 项 Context 测试与 142 项 Storage 测试通过，包含真实 SQLite 模型账本与 Context 组装回归。Harness 类型检查及 CI 套件路由测试通过。
- 2026-11-23 实现有序摘要输入和结果校验。新增 5 项策略测试，覆盖原文与配对反馈、既有摘要识别、冻结隔离及异常结果。23 项 Compaction、19 项 Context、7 项真实 SQLite 模型账本回归通过，Harness 类型检查和 Biome 检查通过。
- 2026-11-23 实现检查点构造、版本派生和有效历史替换。新增 6 项测试，覆盖 Context 历史回读、再次压缩、身份冲突和冻结隔离。29 项 Compaction、19 项 Context、7 项真实 SQLite 模型账本回归通过，Harness 类型检查、Biome 和差异检查通过。
- 2026-11-23 摘要输入和检查点构造接入 core-api 的共享压缩类型，服务编排留待 `service.ts` 接线。 [共享端口](../core-api/src/ports/compaction.ts)
- 2026-11-23 实现服务入口与一次摘要编排，新增 7 项服务测试，覆盖原快照捕获、失败零派发、回调一次、取消等待及模型拒绝。36 项 Compaction、19 项 Context 和 7 项真实 SQLite 模型账本回归通过，Harness 类型检查、Biome 和差异检查通过。
- 2026-11-23 检查点构造与 SQLite 仓储共用原 revision 编码。真实 SQLite 集成验证服务生成的检查点可按原身份重开读取。 [集成测试](../storage/tests/integration/context-compaction-sqlite.test.ts)
- 2026-11-24 候选构造与 Core 持久重放共用区间和替换规则。36 项 Compaction 测试通过。 [Core 压缩入口](../core/README.md#core-上下文压缩)
- 2026-11-24 Core 复用 Context 组装试算候选。无法释放容量的摘要保留辅助模型用量，检查点不提交。 [Core 压缩入口](../core/README.md#core-上下文压缩)
