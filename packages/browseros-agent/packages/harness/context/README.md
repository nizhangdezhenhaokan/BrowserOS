# Harness Context

`@browseros/harness-context` 从可信 Core 提供的固定历史和贡献构建单次模型请求。依赖 `core-api` 和 `protocol`。Core 从 SQLite 读取历史，再把已物化的快照交给本包。

| 文件 | 职责 |
| --- | --- |
| [service.ts](src/service.ts) | 组装请求、来源映射、完整计量和压缩候选，协调取消 |
| [history.ts](src/history.ts) | 核对活跃输入、历史版本、模型及真实工具关联、压缩检查点 |
| [data.ts](src/data.ts) | 捕获冻结 JSON，验证来源字段和内容摘要 |
| [service.test.ts](tests/service.test.ts) | 核对固定输入、容量边界、历史配对与取消 |

## 执行诊断、上下文与签名下载

`ContextSnapshot.provenance` 产生于本次组装。Core 在接纳模型尝试时另外保存类别、次数、组装水位、投影版本和计量。原文、指令和资源标识不进入该统计。查看历史不会调用本包重组或重新计量。

## 组装入口

从 `@browseros/harness-context/service` 导入 `createContextService()`、`CONTEXT_ASSEMBLY_REVISION` 和 `contextDigest()`。构造时注入 `estimateTokens(request, signal)`、毫秒时钟 `now()` 和绝对期限调度 `scheduleDeadline(at, onDue)`。估算器按冻结请求中的精确模型、适配器和封装规则返回带版本的估计与可保证上界。上界未知以 `null` 表达。

调用 `assemble()` 前，Core 先准备模型并读取内部历史。历史的 `activeInput` 锁定当前 Turn 和原用户输入单元。组装核对 Profile、Thread、Turn、历史投影版本和已接纳模型，保留历史原序。助手工具提议必须在同一单元找到对应模型 call ID、原 Turn 和实际 invocationId 的终态反馈。未知工具结果与活跃 Turn 的输入和步骤必须保留。已压缩摘要以带原检查点的用户消息入模，摘要覆盖单元不可在同一份有效历史重复出现。

Compaction 从 `@browseros/harness-context/history` 直接复用 `captureHistory()`，根据快照核对历史单元、来源、保留标记和工具配对。Context 组装调用时还提供执行目标和步骤上界，核对当前 Profile、Thread、Turn 及允许使用的历史步骤。 [Compaction 计划校验](../compaction/README.md#计划校验)

摘要策略从 `@browseros/harness-context/data` 复用纯 JSON 捕获和冻结。 [Compaction 摘要策略](../compaction/README.md#摘要策略)

检查点构造与 SQLite 私有仓储通过同一数据子入口复用 `contextCheckpointRevision()`。仓储用现有 `parseContextCompactionCheckpoint()` 校验摘要 digest，并按共享编码复核检查点 revision。 [私有检查点仓储](../storage/README.md#私有上下文压缩检查点)

组装规则 `context-v1` 保留调用方提供的可信指令与工具顺序。动态资源与运行事实在历史前成为独立 user 数据消息，来源标签与原文一同计量。v1 使用原紧凑 JSON 的 UTF-8 SHA-256 摘要，保留字段与数组顺序。指令和动态事实的摘要覆盖文本数组，工具摘要覆盖完整描述，摘要检查点覆盖完整 user 摘要消息。当前注册及数据读取权限由可信贡献方提供。

每个最终指令块、消息和工具位置都有来源。估算器读取独立冻结的请求，包含 Schema、来源包装和全部历史。组装使用完整紧凑 JSON 计量输入及来源元数据，并分别限制消息、工具、指令数量。token 限额取请求有效上限、Turn 输入预算与已知模型窗口扣除输出预留后的最小值。

普通 Native Loop 步骤将 `context/assemble` 的文本作为现有 `runtime-fact` 数据贡献传入。Core 绑定注册来源，组装器复用同一个内容摘要、数据标签和容量计算。压缩试算及提交后的重组读取该步骤已固定的贡献。上游核对覆盖 Codex 附加上下文的原用户输入分离，以及 DeepSeek 的顺序组装和最终请求冻结。 [Core Hook 接线与差异](../core/README.md#上下文组装-hook)

启用 Skill 的 Native Loop 从已接纳的目录引用组装有界 `runtime-fact` 摘要。组装器沿用现有来源、摘要和计量规则，并校验 Driver 中可选的 `skills` 绑定。通过 `load_skill` 得到的正文沿真实工具反馈进入后续模型请求。 [技能摘要](../skill/src/prompts/catalog.ts) · [SQLite 联调](../storage/tests/integration/skill-catalog-sqlite.test.ts)

Native Loop 可在请求中携带接纳时固定的出站 MCP 注册引用。Context 使用共享配置校验并接收 Boot 准备的已授权工具描述。当前流水的工具描述仍受原工具容量和固定来源约束。 [快照校验](../core-api/src/configuration-data.ts) · [工具装配](../boot/src/factories/mcp-tools.ts)

Skill 与 A2A 专家共用 `catalogDescription()` 的摘要规范化和限长。专家工具反馈继续按原模型输出界限处理，Native Loop 的专家绑定由共有配置解析器校验。 [数据校验](src/data.ts)

Preset Turn 需要一条与已接纳 Agent 定义身份和版本一致的指令贡献。Boot 按原指令顺序以换行连接原文并提供现有摘要，Context 校验来源、内容和完整请求的计量。 [贡献装配](../boot/src/factories/preset.ts)

## 结果与退出

- `ready` 提供冻结的 `ContextSnapshot` 和可验证 token 上界，交给 Core 记录并派发。
- `compaction-required` 提供原历史边界、连续可压缩单元、目标 token 限额和原计量。需要分段压缩时，容量下限为每段独立区间至少预留一条摘要消息。Core 在提交前试算实际摘要，提交后重新组装和计量。
- `blocked` 表示历史或配置无效、可信上界缺失，或当前容量无法由安全候选释放。

任一执行信号取消或期限到达时，组装通知原估算任务并等它退出，再以 `AbortError` 结束。Context 负责组装及压缩候选。摘要生成、检查点提交、实际预算消费与模型派发由对应服务接线。

## 源码复用

直接复用 `core-api/ports/model-data` 的模型引用、配置、消息和内容块校验，以及 protocol 的 JSON 和 Driver 描述 Schema。Core 与本包共用内部历史投影版本。Codex `turn.rs` 在采样前捕获上下文，`history.rs` 汇总基础指令及历史 token 并保持工具配对。其实现使用 Rust Session 和专用 ResponseItem。DeepSeek Harness 的 `Agent.buildRequest()` 固定请求，`tool-pairing.ts` 检查 Session 表面切点，`estimate.ts` 提供字符密度估计。这里沿用固定请求与安全切点的做法，按实际调用身份校验已物化单元，并让适配器注入可保证的 token 上界。v1 摘要沿用对原文做内容寻址的做法，使用 SHA-256 及完整规范 JSON。 [Codex 请求上下文](../../../../../../codex/codex-rs/core/src/session/turn.rs#L529) · [Codex 历史计量](../../../../../../codex/codex-rs/core/src/context_manager/history.rs#L702) · [DeepSeek 请求固定](../../../../../../deepseek-harness/packages/core/agent-loop/src/agent.ts#L486) · [DeepSeek 配对](../../../../../../deepseek-harness/packages/compaction/compaction/src/tool-pairing.ts) · [估算](../../../../../../deepseek-harness/packages/llm/token-meter/src/estimate.ts) · [摘要](../../../../../../deepseek-harness/packages/context/agent-instructions/src/digest.ts)

## 验证与变更

- 2026-12-21 PR-16 第五十二片 注明原尝试统计的采集时点及旧记录缺失语义。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-diagnostics)

- 2026-12-02 接受可选 Preset 引用并验证固定 Agent 指令贡献。真实 SSE 核对模型系统消息、工具列表及其 SQLite 原请求。 [联调](../storage/tests/integration/preset-sqlite.test.ts)

- 2026-11-30 接受已接纳的可选 Skill 绑定，双装配核对首步目录摘要和后续工具正文反馈。

- 2026-11-29 验证固定 Hook 贡献参与普通请求计量，实际派发请求与 SQLite 原快照逐字节一致，压缩重组复用同批数据。 [双装配](../storage/tests/integration/context-hooks-sqlite.test.ts) · [压缩](../storage/tests/integration/context-compaction-sqlite.test.ts)


在 browseros-agent 根目录执行 `bun run --filter @browseros/harness-context test`。20 项 Context 单测和真实 SQLite 组合验证已通过，二者共用现有 CI 套件。

- 2026-11-23 实现固定历史、贡献和来源核对、冻结请求、容量计量、压缩候选及取消收尾。真实 SQLite 集成读回原接纳、模型提议和已结算工具反馈，再通过 Context、单次模型监督和 FakeModel 验证同一输入落盘与派发。 [SQLite 组合测试](../storage/tests/integration/model-attempt-sqlite.test.ts)
- 2026-11-23 将现有历史校验开放给 Compaction。共享入口接受 `activeInput: null` 的可信快照，Context 组装继续按原执行目标和步骤检查。19 项 Context 单测通过。
- 2026-11-23 导出现有 JSON 数据辅助函数，供 Compaction 冻结摘要输入和捕获模型结果。
- 2026-11-23 共用检查点解析和 revision 编码，支持 SQLite 仓储校验原摘要与来源关联。
- 2026-11-24 修复多区间压缩的容量下限。回归覆盖未知工具反馈隔开两个区间时，消息上限为 4 则阻断，为 5 则允许提出候选。 [Context 测试](tests/service.test.ts)

- 2026-11-30 接入可选 MCP 固定版本配置的共享校验。

- 2026-11-30 将提取自 DeepSeek 的目录摘要函数共享给 Skill 和 A2A 领域。
