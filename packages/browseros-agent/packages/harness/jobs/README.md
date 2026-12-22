# Harness Jobs

`@browseros/harness-jobs` 为可信 Host 提供持久 Agent Job 和 Workflow Job 队列。Agent Job 向同 Profile 内已有的 Native Loop 根 Thread 提交一个 Core Turn。Workflow Job 接纳单 Agent 或顺序双 Agent Workflow，由各节点的 Agent Job 驱动 Core Turn。 [服务](src/service.ts) · [Agent handler](src/registry/agent-handler.ts) · [Workflow handler](src/registry/workflow-handler.ts)

## Jobs 任务中心

[JobsService](src/service.ts) 的可选受信守卫仅在新请求事务内准备专用根，再入队。重复请求复用原证据，提交前复核授权。原取消先核对任务归属，再按既有 handler 处理。队列认领、派发、恢复和实际退出仍由原 worker 负责。

## 工作流执行与节点详情

[工作流父任务](src/registry/workflow-handler.ts) 仍只受理单 Agent 和顺序双 Agent。原任务按持久 workflowRunId 关联运行，派生 Job 不进入后台根列表。取消父任务还要求工作流取消权。

## Host 接入

通过 `CoreBootstrapOptions.jobs` 启用服务。Host 就绪后，从 `HostLifecycle.jobs` 取得 API。静态和 Cordis 通过同一个工厂装配，调用者使用绑定当前 `hostEpoch` 和原主体的内部 `JobCaller`。 [Boot 装配](../boot/src/factories/jobs.ts) · [Host 生命周期](../boot/src/lifecycle/host-runtime.ts)

- `resolveScope` 按目标 Thread 和 `submit`、`read`、`cancel`、`maintain` 操作核对授权。读取使用读范围，其他操作使用写范围。`maintain` 供 Host 使用原主体认领和恢复任务，Core 在实际派发前独立复核执行授权。 [范围契约](src/api.ts)
- `maxQueuedPerProfile` 默认是 `32`，计入 `queued` 和 `claimed` 记录。`pollIntervalMs` 默认是 `100`，支持 `10` 至 `60000` 毫秒。任务提交后唤醒 worker，后续轮询负责派发和收尾。 [服务](src/service.ts) · [派发循环](src/queue/dispatch.ts)

| API | 用途 |
| --- | --- |
| `submit(caller, request)` | 提交 `threadId`、`jobRequestId` 和任务内容。优先级取 `0` 至 `100`，默认 `0`，同优先级按入队顺序派发。 |
| `read(caller, target)` | 通过 `{ threadId, jobId }` 读取当前状态、事件水位 `seq` 和关联。Agent Job 提供 `turnId`，Workflow Job 提供 `workflowRunId`。 |
| `readEvents(caller, target, afterSeq, limit)` | 分页读取同一 Job 在 `afterSeq` 之后的领域事件。首次读取可用 `0`，续读沿用最后一条事件的 `seq`。 |
| `cancel(caller, target)` | 取消原 Job，返回本次操作观察到的持久状态。 |

提交按 `(profileId, jobRequestId)` 去重，并核对授权和规范输入。相同请求返回原凭据，变更请求返回 `REQUEST_ID_CONFLICT`。队列满时返回 `RESOURCE_EXHAUSTED`。收到 `RESULT_INDETERMINATE` 时，使用原请求键和输入核对。 [API](src/api.ts) · [请求 Schema](../protocol/src/domain/job.ts) · [领域事件](../protocol/src/events/domain.ts)

## 持久化与恢复

SQLite 迁移 13 建立 Job 仓储和按 Job 独立编号的领域事件。入队与首条事件同事务提交。唯一派发槽由认领令牌持有，Agent Job 在 `claimed`、`running`、`cancelling` 期间持有令牌。目标 Thread 已有活跃 Turn 时，Job 等待槽位可用。Core 在 Turn 接纳事务内复核原认领，并一并提交 Job 与 Turn 的关联。 [迁移](../storage/src/migrations/0013-agent-jobs.sql) · [Job 仓储](../storage/src/sqlite/repositories/job-repository.ts) · [Turn 接纳](../core/src/runtime/turn-admission.ts)

取消先于 Turn 接纳提交时，Job 直接进入 `cancelled`。已经关联 Turn 的 Job 通过原 Turn 的中断流程停止，保持占槽直到实际退出及终态提交。Host 重启先恢复 Core，再核对旧认领和原 Turn。已关联任务按原终态收尾。确认尚无 Turn 接纳的认领可重新排队，未知的接纳或工具结果保留原执行证据。 [恢复](src/lifecycle/recovery.ts) · [Core 控制器](../core/src/runtime/turn-controller.ts)

运行期间，明确未提交的接纳异常会释放原认领，并给原 Job 设置重试间隔。接纳确认丢失时，Core 按原身份核对已提交的 Turn，确认原尝试仍处于未派发状态后将其结算为 `interrupted`。Jobs 观察到该终态后释放唯一派发槽。排队项的维护授权被拒时，当前轮次让位给排序靠后的候选，下一轮继续核对授权。已有认领仍优先核对。 [派发和收尾](src/service.ts) · [真实 SQLite 联调](../storage/tests/integration/jobs-sqlite.test.ts)

可信编排可以借用 `AgentJobComposition` 在自己的短事务中入队。单节点 Workflow 与 Goal 用它把执行关联和 Agent Job 一起持久化，提交后唤醒同一个 Jobs worker。Agent Job 可随原请求固定绝对期限。过期队列项取得维护机会时结算为失败，Core 接纳事务和派发继续遵守原期限。 [编排端口](src/api.ts) · [Workflow](../workflow/README.md)

## Workflow Job

提交 `kind: 'workflow'` 和已有的单 Agent 或顺序双 Agent `definition`。外层 `threadId` 同时是 Workflow 和节点 Agent Job 的根 Thread。父 Job 的 `priority` 控制交接顺序，节点的 `priority` 控制 Agent Job 的派发顺序。 [请求 Schema](../protocol/src/domain/job.ts) · [顺序定义](../workflow/README.md)

交接前重新核对原主体的提交权限。SQLite 20 在同一事务关联父 Job 的 `workflowRunId`、释放其认领、接纳 Workflow 并入队首节点 Job。顺序双 Agent 的第二 Job 取得执行槽前，由原推进器保存首节点的 `assistantText` 检查点。父 Job 按完整 Workflow 状态结算，父事件与引起状态变化的节点结算、取消标记或推进失败同事务提交。 [持久 Job 仓储](../storage/src/sqlite/repositories/job-repository.ts) · [推进](../workflow/src/continuations.ts)

两节点间取消会关闭第二节点的待接纳资格。第二 Job 已关联时，取消沿原关联传给该节点。重启后按原 Workflow 水位继续推进，已入队的第二 Job 沿用原身份及检查点。缺少原助手文本时记为失败，前序工具效果未知时记为中断。 [顺序双 Agent Workflow Job 联调](../storage/tests/integration/sequential-workflow-job-sqlite.test.ts) · [恢复](src/lifecycle/recovery.ts)

## 源码复用与变更记录

- 2026-12-21 PR-16 第五十一片 工作流入口共用原队列、回执与取消链。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-workflow)

- 2026-12-21 PR-16 第五十片 增加受信事务准备及原取消检查，测试接纳丢帧、硬退出和槽位释放。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-jobs)

- 2026-12-03 Goal 复用 Agent Job 接纳与取消交接。已绑定的 Job 事件在同一 SQLite 事务推进 Goal。 [Goal](../goal/README.md)

- DeepSeek Harness `ce7073d512` 的 `LocalJobRegistry` 提供取消占槽、终态投影及结算的行为参考。当前实现把认领、状态和事件写入 SQLite，按原 Core Turn 的退出与终态结算。 [来源与测试映射](../../../vendor/deepseek-harness/UPSTREAM.json)
- Codex `c9750d7f50` 的记忆作业提供事务内容量检查、条件认领和所有权核对的 SQL 模式。当前实现结合 Host 写入资格、原认领身份和 Core 恢复证据判断是否可重新排队。 [来源与 SHA-256](../../../vendor/deepseek-harness/UPSTREAM.json)
- 2026-12-03 接入 PR-12 Agent Job 首片。静态和 Cordis 通过 SQLite 联调，覆盖幂等、优先级、权限、取消、提交确认丢失和硬退出恢复。Windows 编译夹具验证原 Job 关联的 Turn 完成。 [联调测试](../storage/tests/integration/jobs-sqlite.test.ts) · [验收记录](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-12-agent-job-acceptance)
- 2026-12-03 修复在同一 Host 内的接纳异常和队首授权阻塞。复用现有认领退避、SQLite 排序及 Core 结算，覆盖准备异常、确认丢失、维护授权恢复和有符号零重试。 [联调测试](../storage/tests/integration/jobs-sqlite.test.ts)

在 `packages/browseros-agent` 目录运行专项测试。

```sh
bun test ./packages/harness/storage/tests/integration/jobs-sqlite.test.ts
bun test ./packages/harness/storage/tests/integration/workflow-job-sqlite.test.ts
bun test ./packages/harness/storage/tests/integration/sequential-workflow-job-sqlite.test.ts
```
