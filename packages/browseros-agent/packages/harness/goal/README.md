# Harness Goal

启用 `CoreBootstrapOptions.jobs` 后，可信 Host 可从 `HostLifecycle.goals` 创建、读取和取消一个持久 Goal。静态和 Cordis 使用同一装配。每个 Goal 关联同 Profile 中现有 Native Loop 根 Thread 上唯一的 Agent Job，由 Core 接纳一个 Turn。 [API](src/api.ts) · [装配](../boot/src/factories/goal.ts)

## 请求与证据

- `create` 固定 `requestId`、Thread、Turn 输入、预算上限、Unix 毫秒绝对期限和成功条件。SQLite 同一事务写入 Goal、原 Job 与各自首条事件。授权范围内的同键同输入返回原 `goalId`、`jobId` 和创建凭据，输入变更返回 `REQUEST_ID_CONFLICT`。提交确认丢失时按原请求键读取并核对关联 Job、原输入及水位。
- `read` 按 `{ threadId, goalId }` 定位当前快照。每次原 Job 推进，Goal 在同一事务比较更新 revision 并追加独立领域事件。证据保存原 Job 水位、状态及实际 Turn ID。创建凭据的 revision 固定为 1，当前 revision 从快照读取。
- `assistant-text-equals` 对原完成 Turn 中按创建序排列的最后一条已完成助手文本做原值比较。判定保存 Item ID 和 Item 水位。文本不匹配或缺少助手证据产生失败。Job 自身失败、取消或中断保留原状态和可用的失败原因。仍有未知工具效果时判为中断。
- `cancel` 要求当前 `{ threadId, goalId, revision }`。取消经过原 Job 向原 Turn 传递。进入 `cancelling` 后保留槽位，直到实际退出和持久结算。旧 revision 返回 `STALE_RESOURCE`。取消确认丢失后，按原 Goal 的已提交事件确认本次写入。重启沿用原 Job 的认领恢复和 Turn 结算。
- Core 对请求预算和现有授权预算取较小上限。有效期限也受绝对期限约束，排队和准备时间计入。过期队列项在获得维护机会时结算为失败。模型用量和工具核销继续记在原 Turn 的持久账本。

首片边界为一个 Goal、一个 Agent Job、一个 Turn。Plan、Interaction、多轮目标推进、公开 RPC、Schedule 和 UI 由后续切片承接。

## 来源与适配

DeepSeek Harness `47f943859bef60e4160492346772ded9b24f765a` 的 `domain.ts` 提供全量状态变化事件契约，`fold.ts` 的 `requireNextRevision` 与 `applyGoalChange` 提供原身份、严格递增版本和状态迁移守卫。当前 SQLite 仓储适配这些守卫，以授权范围内的原 Job、Turn 和 Item 事实推进版本。上游 Agent、Cordis 及 SessionEvent 依赖使用本地 Boot 和 SQLite 事务替代。

Codex `67f0994b532b8740f14b5b738af7b7b2a915b1d6` 的 `update_thread_goal` 提供原 `goal_id` 条件更新的行为参考。预算与用量核对参考 `account_thread_goal_usage`，运行时复用本仓库的 Turn 预算求交与持久模型账本。来源的 SHA-256、文件与用例映射见清单。 [上游记录](../../../vendor/deepseek-harness/UPSTREAM.json)

## 验证与变更记录

- 2026-12-03 新增 Goal 独立快照和领域事件，以 SQLite 21 建立原 Agent Job 唯一关联。从原 Turn 的助手 Item 判定终态，并在静态与 Cordis 装配验证幂等、预算、期限、授权、取消、回执丢失和硬退出恢复。 [SQLite 联调](../storage/tests/integration/goal-sqlite.test.ts) · [Windows exe 探针](../storage/tests/acceptance/compiled-goal.ts) · [实测记录](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-13-goal-acceptance)
