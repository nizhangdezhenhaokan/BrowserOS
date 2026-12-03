# Harness Plan

启用 `CoreBootstrapOptions.jobs` 后，静态和 Cordis Host 在就绪期通过 `HostLifecycle.plans` 提供 Plan。首片在同 Profile 的 Native Loop 根 Thread 上编辑一个单 Agent 草稿，并由可信 Host 确认指定内容版本。 [API](src/api.ts) · [Boot 装配](../boot/src/factories/plan.ts)

## 草稿、确认与进度

- `create` 固定目标 Thread、创建请求键和单 Agent 节点。草稿 revision 从 1 开始。相同创建请求返回原创建凭据，即使草稿后来已经编辑。草稿创建和编辑都只写 Plan 与领域事件。
- `edit` 要求 `{ threadId, planId, expectedRevision, node }`。成功编辑递增内容 revision 和 Plan 事件 seq。旧 revision 或已经提交的草稿返回 `STALE_RESOURCE`。
- `confirm` 要求 `{ threadId, planId, expectedRevision, requestId }`。确认事件、Plan 与 Workflow 的关联、Workflow 定义和运行、首节点 Agent Job 与其入队事件在同一 SQLite 事务提交。Workflow 定义版本取自确认的 Plan revision，原节点输入、预算和优先级复用 Workflow Schema。Core 继续在接纳与派发环节核对授权及预算。
- 同确认键、目标和 revision 返回原凭据，包括 `workflowRunId` 和 `jobId`。同键变更目标或 revision 返回 `REQUEST_ID_CONFLICT`。提交确认丢失时按原键核对冻结版本和持久 Workflow 关联。读取返回 Plan 状态与原 Workflow 快照，节点进度来自原 Job 水位和 Turn。
- `cancel` 核对当前 revision。草稿取消后关闭确认入口。已确认的计划沿原 Workflow 将取消传到原 Job 和 Turn，实际退出及持久结算后反映终态。单 Agent 取消确认丢失时按本次 Job 事件水位核对。Plan 事件 seq 随自身变更推进，确认和草稿取消保留原内容 revision。

当前确认入口由可信 Host 调用。Interaction 和模型提案可以在下一片接入此命令。 [运行服务](src/service.ts) · [SQLite 仓储](../storage/src/sqlite/repositories/plan-repository.ts) · [迁移 22](../storage/src/migrations/0022-plans.sql)

## 来源与适配

DeepSeek Harness `47f943859bef60e4160492346772ded9b24f765a` 的 `PlanModeController` 在 `exit_plan_mode` 中把完整计划交给 `userQuestions.ask()`，仅接受明确的单项批准，并在下一次已接纳的 pre-step 记录模式变化。`types.ts` 的 `PlanProjection` 表达 `active` 和 `pending` 会话模式。本片采用显式确认和准确绑定计划内容的规则，以可信 Host 的 revision 命令及 SQLite 事务承接，运行时复用本项目的根 Thread 鉴权和 Workflow/Agent Job。 [DeepSeek 计划审阅](../../../../../../deepseek-harness/packages/plan/plan-mode/src/index.ts:319)

Codex `67f0994b532b8740f14b5b738af7b7b2a915b1d6` 的 `PlanHandler` 发出 Turn 清单更新，`maybe_complete_plan_item_from_message()` 从最终助手讯息形成计划展示，`GoalStore::update_thread_goal` 提供原身份条件更新的行为参考。本片由 SQLite 复合键及预期 revision 固定确认版本，执行状态沿用 Workflow 与 Job 事实。 [Codex 清单更新](../../../../../../codex/codex-rs/core/src/tools/handlers/plan.rs:65) · [文件哈希与测试映射](../../../vendor/deepseek-harness/UPSTREAM.json)

## 验证与变更记录

- 2026-12-03 接入持久 Plan 草稿、版本确认、Workflow 原子提交与原执行的进度读取和取消。双装配使用文件 SQLite 核对提交证据、权限隔离、并发编辑/确认、回执丢失和硬退出恢复。 [SQLite 联调](../storage/tests/integration/plan-sqlite.test.ts) · [编译探针](../storage/tests/acceptance/compiled-plan.ts) · [实测记录](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-13-plan-acceptance)
