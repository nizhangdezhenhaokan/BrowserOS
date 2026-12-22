# Harness Workflow

`@browseros/harness-workflow` 支持单 Agent、单 ToolTask、顺序双 Agent、`Agent → ToolTask` 和 `ToolTask → Agent`。Agent 节点通过 Jobs 在 Native Loop 根 Thread 上运行。ToolTask 节点直接关联同 Profile 的 `tool-task` 根 Thread 上的一个只读 Core Turn。 [服务](src/service.ts) · [Jobs](../jobs/README.md)

## 工作流执行与节点详情

受信 Host 在 [服务](src/service.ts) 的原事务内准备根并在提交前核对权限。取消沿 `stageCancellation` 进入节点任务或工具中断。直接运行允许五种既有形态，排队父任务仅允许单 Agent 和顺序双 Agent。原推进器负责条件、检查点、取消及重开，不接受 UI 推进命令。

## Host 接入

可信 Host 也可通过 `Jobs.submit` 提交 `kind: 'workflow'` 的单 Agent 或顺序双 Agent 定义。父 Job 的 `workflowRunId` 可用于这里的读取和取消入口，节点通过关联的 Agent Job 执行。 [Workflow Job](../jobs/README.md#workflow-job)

在 `CoreBootstrapOptions.jobs` 配置 Jobs。使用 ToolTask 节点时，另启用 `tools.toolTaskLimits`，并为目标根 Thread 配置 `tool-task` 绑定。Host 就绪后，从 `HostLifecycle.workflows` 取得 API。`submit`、`read` 和 `cancel` 都按原主体及目标 Thread 核对权限。Agent 节点共用 Jobs 队列额度。ToolTask 节点由 Core 控制活跃 Turn 槽位及工具预算。 [API](src/api.ts) · [双装配](../boot/src/factories/jobs.ts) · [Host 生命周期](../boot/src/lifecycle/host-runtime.ts)

| API | 用途 |
| --- | --- |
| `submit(caller, request)` | 提交 `requestId`、`threadId` 和工作流定义，返回 `workflowRunId`、定义版本及第一节点的 `nodeId`。Agent 节点返回 `jobId`，ToolTask 节点的 `jobId` 为 `null`。 |
| `read(caller, target)` | 通过 `{ workflowRunId, threadId }` 读取运行和节点状态。单节点使用 `node`，顺序运行还返回按序排列的 `nodes`。 |
| `cancel(caller, target)` | 取消已关联的 Agent Job 或 ToolTask Turn。未接纳节点的取消由 SQLite 事务与接纳竞争裁决。 |

定义包括 `workflowId`、`revision` 和节点。单节点定义使用 `node`，顺序定义使用长度为二的 `nodes`。Agent 节点包含 `nodeId`、`kind: 'agent'`、有序文本输入，以及可选的 `budget` 和 `priority`。版本在 Profile 和主体内固定，定义变化使用新的 `revision`。以下用 `workflow` 表示就绪 Host 的服务，`caller` 和 `threadId` 由可信 Host 提供。 [定义与请求 Schema](../protocol/src/domain/workflow.ts)

```ts
const result = await workflow.submit(caller, {
  requestId: 'report-run-1',
  threadId,
  definition: {
    workflowId: 'report',
    revision: 'r1',
    nodes: [
      {
        nodeId: 'summarize',
        kind: 'agent',
        input: [{ type: 'text', text: '生成报告' }],
      },
      {
        nodeId: 'review',
        kind: 'agent',
        input: [{ type: 'text', text: '审阅报告' }],
        inputFrom: { nodeId: 'summarize', field: 'assistantText' },
      },
    ],
  },
})

if (result.ok) {
  const { workflowRunId, threadId } = result.value
  const snapshot = await workflow.read(caller, { workflowRunId, threadId })
}
```

Plan 通过内部 `WorkflowComposition` 在确认事务中创建运行和首节点，读取和取消仍沿用同一授权视图与原 Workflow。 [编排端口](src/api.ts) · [Plan](../plan/README.md)

## 持久化与恢复

同一 Profile 下，相同请求键和内容返回原凭据。请求键或定义版本冲突时事务回滚。以 Agent 开始的工作流在提交事务写入定义、运行、节点、第一节点的 Job 及其首条事件。仓储核对同事务入队的 Job 输入和归属。SQLite 迁移 18 保留原 Turn 绑定及检查点，并为混合节点保存条件结果。 [迁移 18](../storage/src/migrations/0018-workflow-conditions.sql) · [Workflow 仓储](../storage/src/sqlite/repositories/workflow-repository.ts)

Workflow 定义和节点 Job 按同一份持久 JSON 比较。优先级、预算和工具参数中的 `-0` 保存及核对时统一为 `0`。 [定义 Schema](../protocol/src/domain/workflow.ts)

顺序双 Agent 的第一节点成功结算后，推进器按原主体重新核对第二节点的提交权限。只有返回 `PERMISSION_DENIED` 才进入拒绝处理，容量暂满时返回 `undefined`，保留后续推进机会。它读取第一节点原 Turn 最后一条已完成的公开助手文本，并将 `{ sourceNodeId, assistantText }` 的 JSON 文本追加到第二节点输入。原 Job 序号、Turn ID 和助手 Item 水位构成 `inputCheckpoint`，与第二节点的 Job 入队同事务提交。没有可绑定文本时，第二节点记录 `WORKFLOW_INPUT_MISSING`。 [顺序推进](src/continuations.ts) · [状态投影](src/run-snapshot.ts)

第二节点等候依赖时显示 `waiting`，第一节点失败、取消或以未知结果中断时显示 `skipped`。已关联节点读取原 Job 检查点，`claimed` 显示为 `running`。两个 Agent Job 共用 Jobs 的唯一派发槽。已开始的节点通过原 Turn 中断，实际退出与结算后显示终态。 [Jobs 生命周期](../jobs/README.md#持久化与恢复)

启动先恢复 Core 和 Jobs，再开放 Workflow 推进。第一节点已完成时可从原检查点继续接纳第二节点。第二节点的提交确认丢失时保留同事务关联，恢复后继续读取原 Job。 [硬退出测试夹具](../storage/tests/fixtures/sqlite-sequential-workflow-crash-child.ts)

### ToolTask 节点

使用 `definition.node`，提供 `nodeId`、`kind: 'tool-task'`、精确注册引用 `tool`、JSON `arguments` 和可选 `budget`。提交先保存待执行节点，推进前按原主体重新授权。接纳错误可重试或可恢复时，推进器返回 `undefined`，不会据此写入节点失败。Core 接纳事务核对原定义与取消状态，并同时写入 Turn 接纳和节点的 `turnId`。运行状态取自原 Turn，工具结果保存在统一工具账本。 [推进](src/tool-node.ts) · [Core 接纳](../core/src/runtime/turn-admission.ts)

接纳前取消会关闭节点的接纳资格。接纳后的取消会沿原 Turn 传播，并等待原工具退出。硬退出后，已绑定节点继续读取原 Turn 和工具账本中保留的派发证据。若节点尚未接纳，恢复会按保存的精确注册引用继续推进。原注册失效时，节点以 `tool-unavailable` 失败，同名新注册不会取得派发权。 [联调测试](../storage/tests/integration/tool-workflow-sqlite.test.ts)

原 Host 仍运行且接纳确认丢失时，Core 核对原 Turn、接纳凭据和工具任务摘要。确认后将未派发的原 Turn 中断，节点沿用该终态。结算确认也丢失时，Core 读取原结算事件批次确认。 [同一 Host 联调](../storage/tests/integration/tool-workflow-sqlite.test.ts)

### 顺序 Agent → ToolTask

请求的 `threadId` 是首 Agent 的 Native Loop 根 Thread。第二节点使用 `kind: 'tool-task'`，并显式设置另一个同 Profile 根 Thread 的 `threadId`、精确 `tool` 引用及 `inputFrom: { nodeId: '首节点 ID', field: 'assistantText' }`。`arguments` 是版本化定义中的 JSON 对象，推进时 Core 将原助手文本填入保留字段 `assistantText`。 [定义与请求 Schema](../protocol/src/domain/workflow.ts)

提交、读取和取消分别核对两个 Thread 的对应权限。推进前重新核对源 Thread 的读取权限和目标 Thread 的提交权限，Storage 的事务范围须覆盖两个 Thread。接纳第二节点的事务重新读取源 Job、Turn 和已完成的助手 Item，并同时保存 `inputCheckpoint` 与目标 `turnId`。首节点失败、取消或工具效果未知时，第二节点保持未接纳。 [推进](src/tool-node.ts) · [Core 接纳](../core/src/runtime/turn-admission.ts)

需要冷启动后继续派发的工具，可信 Host 可通过 `registry.register(definition, implementation, stableKey)` 固定注册键。重启时保留同一键、命名空间、owner、作用域、工具名称和版本。实现或资源契约变化时升级 `revision`。已接纳的第二节点在硬退出后沿用原 Turn，结果未知的工具调用保留原账本证据。 [工具注册表](../core/src/tools/tool-registry.ts) · [混合节点联调](../storage/tests/integration/mixed-workflow-sqlite.test.ts)

### 顺序 ToolTask → Agent

请求的 `threadId` 是首 ToolTask 的 `tool-task` 根 Thread，提交回执的 `jobId` 为 `null`。第二节点设置 `kind: 'agent'`、同 Profile 的另一个 Native Loop 根 Thread `threadId`、有序文本输入和 `inputFrom: { nodeId: '首节点 ID', field: 'toolModelContent' }`。后续 Job 使用该节点的 Thread，读取和取消 Workflow 仍使用回执中的首节点 Thread。 [定义与请求 Schema](../protocol/src/domain/workflow.ts)

工具成功后，推进器复核源读取权和目标提交权。SQLite 事务覆盖两个 Thread，核对首 Turn、精确注册和已结算的工具调用，再追加 `{ sourceNodeId, toolModelContent }` 的 JSON 文本作为 Agent 输入。工具的原始 `value` 保留在私有账本。事务同时入队 Agent Job，并保存 `toolOutputCheckpoint` 的 `turnId`、`invocationId` 与 `invocationRevision`。 [Workflow 仓储](../storage/src/sqlite/repositories/workflow-repository.ts) · [迁移 19](../storage/src/migrations/0019-tool-agent-workflows.sql)

工具失败、取消或结果未知时，第二节点跳过。工具已成功但没有可用模型文本时，第二节点记录 `WORKFLOW_INPUT_MISSING`。冷启动从已提交的源账本推进，第二节点入队回执丢失时沿用原 Job。Agent 已绑定后，取消操作发往其实际目标 Thread。 [联调测试](../storage/tests/integration/tool-agent-workflow-sqlite.test.ts)

### ToolTask 条件推进

顺序 `Agent → ToolTask` 的第二节点可声明 `when: { field: 'assistantText', operator: 'equals', value: 'READY' }`。求值使用第一节点已完成的助手 Item，按原文精确比较，保留大小写和空白。前序缺少有效文本或工具效果未知时，保留原失败或中断状态。 [定义与请求 Schema](../protocol/src/domain/workflow.ts)

匹配时，接纳事务同时保存 `conditionResult: 'matched'`、输入检查点和目标 `turnId`。不匹配时，事务重新核对检查点与取消状态，保存 `conditionResult: 'not_matched'` 及检查点。此时第二节点为 `skipped`，Workflow 为 `completed`，目标 Thread 不创建 Turn。重复提交和恢复沿用已提交的判定。 [条件联调](../storage/tests/integration/workflow-conditions-sqlite.test.ts)

## 源码复用与变更记录

- 2026-12-21 PR-16 第五十一片 支持同事务准备原根和提交前复权，沿用原定义及恢复语义。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-workflow)

- 2026-12-19 明确推进器何时返回失败码，保留原重试与恢复行为。见[顺序节点](../storage/tests/integration/sequential-workflow-sqlite.test.ts)和[工具节点](../storage/tests/integration/tool-workflow-sqlite.test.ts)的 SQLite 测试。

- 2026-12-03 Plan 复用事务内接纳、快照读取与取消交接。 [Plan SQLite 联调](../storage/tests/integration/plan-sqlite.test.ts)

- 2026-12-03 原 Turn 的助手 Item 查询和未知工具效果判断与 Goal 共用。Workflow 继续按各自原节点和父 Job 约束消费证据。 [Goal](../goal/README.md)

- DeepSeek Harness `ce7073d512` 的 WorkflowRun 和 PTC 子运行提供执行身份、子结果和取消等待的行为参考。当前实现以声明式定义、SQLite 节点关联和原 Job 检查点表达单节点运行。 [来源与测试映射](../../../vendor/deepseek-harness/UPSTREAM.json)
- Codex `c9750d7f50` 的 Thread Goal 提供在同一事务维护主记录及后续执行定位、更新前核对身份和版本的参考。当前实现共用 Jobs 的事务接纳，并用固定定义版本和复合外键绑定节点。 [来源与 SHA-256](../../../vendor/deepseek-harness/UPSTREAM.json)
- 2026-12-03 接入 PR-12 单 Agent 节点闭环。静态和 Cordis 的 SQLite 联调覆盖唯一槽、版本升级、幂等、回滚、容量、取消和三个硬退出边界。Windows 编译夹具验证单个持久节点关联一个完成的 Job 和 Turn。 [联调测试](../storage/tests/integration/workflow-sqlite.test.ts) · [验收记录](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-12-agent-workflow-acceptance)
- 2026-12-03 接入顺序双节点，复用 Jobs 唤醒循环及 Core 的终态与 Item 投影。上游 DeepSeek Pipeline 提供结果传递和失败停止的行为参考，Codex 队列事务提供同一写事务复核原记录的参考。 [顺序联调](../storage/tests/integration/sequential-workflow-sqlite.test.ts) · [来源与 SHA-256](../../../vendor/deepseek-harness/UPSTREAM.json)
- 2026-12-03 修复定义中的有符号零和 ToolTask 提交确认丢失后的结算。真实 SQLite 双装配验证直接 Workflow 首次提交与重试，以及工具零派发和 Host 正常关闭。 [Workflow 联调](../storage/tests/integration/workflow-sqlite.test.ts) · [ToolTask 联调](../storage/tests/integration/tool-workflow-sqlite.test.ts)

在 `packages/browseros-agent` 目录运行专项测试。

```sh
bun test ./packages/harness/storage/tests/integration/workflow-sqlite.test.ts
bun test ./packages/harness/storage/tests/integration/sequential-workflow-sqlite.test.ts
bun test ./packages/harness/storage/tests/integration/tool-workflow-sqlite.test.ts
bun test ./packages/harness/storage/tests/integration/mixed-workflow-sqlite.test.ts
bun test ./packages/harness/storage/tests/integration/workflow-conditions-sqlite.test.ts
bun test ./packages/harness/storage/tests/integration/tool-agent-workflow-sqlite.test.ts
```
