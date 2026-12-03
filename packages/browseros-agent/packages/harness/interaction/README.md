# Interaction

PR-13 首片在原 Native Loop Turn 内持久化一道单选题。模型通过 `ask_user_question` 提供问题与两到三个选项，每个选项使用稳定的 `optionId`。可信 Host 可以从原 Turn 查询问题并提交选项，工具读取已提交的答复后，把选项 ID 和标签作为通常的工具结果交回同一 Turn。

## 装配与调用

Host 设置 `bootstrap.interaction`，显式提供与 Core 共用的 `ScopeRegistry`、决定当前根 Native Loop 是否允许提问的 `canAsk`、按主体与 Thread/Turn 核对读写范围的 `resolveScope`。`timeoutMs` 缺省为 120 秒，实际等待期限受原工具派发凭据及 Turn 期限约束。Tool Policy 仍需允许发布问题所用的 `write` 效果。静态和 Cordis 在就绪时通过 `HostLifecycle.interaction` 发布内部入口。 [Boot 装配](../boot/src/factories/interaction.ts)

| 入口 | 契约 |
| --- | --- |
| `pending(caller, { threadId, turnId })` | 查询原 Turn 当前仍在期限内的待答问题，供同一 Host 上重新连接的可信调用方读取 |
| `read(caller, { threadId, turnId, questionId })` | 读取原问题与已持久化的状态或答复 |
| `answer(caller, { threadId, turnId, questionId, expectedRevision, requestId, optionId })` | 用原问题和预期 revision 比较更新，返回原答复凭据。相同请求重试取原凭据，使用同一请求键修改选项或版本返回 `REQUEST_ID_CONFLICT` |

[内部 API](src/api.ts) · [问答协议](../protocol/src/domain/question.ts)

## 持久化与退出

- 发布问题时核对 SQLite 中原模型工具的派发占用、原执行实例、领域主体、Turn 和 Item。问题和首事件在同一事务提交。每次工具调用最多创建一个问题，同一个 Turn 同时最多有一个待答问题。
- 答复事务核对原问题、版本、有效选项、期限、仍活跃的原调用和当前授权。问题与第二条领域事件一起提交。唤醒只提示原工具从 SQLite 取答案，同时覆盖提交回执丢失的路径。
- 等待期间释放 SQLite 连接。取消和超时沿用 Tool Executor 的原信号，Turn 终态事务会关闭遗留的待答记录。硬退出后，启动恢复先核对旧 Host，再持久化原 Turn 的中断和原问题的关闭。已提交答复保持原凭据，后续模型派发仍受原 Turn 的取消、预算及期限约束。
- 首片的调用面为 Host 内部接口，后续切片负责公开 RPC、客户端订阅和交互界面。

[SQLite 仓储](../storage/src/sqlite/repositories/question-repository.ts) · [共用结算与恢复事务](../core/src/persistence/projection-transaction.ts)

## 上游复用

| 本地来源 | 适配和差异 |
| --- | --- |
| DeepSeek Harness `47f943859bef60e4160492346772ded9b24f765a` 的 `matchesQuestions`、`claimQuestion`、`UserQuestionService.ask` 和提问工具 | 提取原选项集合的匹配规则，以稳定 ID 校验一道单选题。工具信号与结果回交沿用本地 Tool Executor。待答查询与一次性答复由本地 SQLite、可信主体和 CAS 实现，复用该进程内等待与同 Host 重新查询行为。 [ApiProxy](../../../../../../deepseek-harness/packages/host/apiproxy/src/api-proxy.ts#L716) · [提问服务](../../../../../../deepseek-harness/packages/interaction/user-questions/src/index.ts) · [模型工具](../../../../../../deepseek-harness/packages/interaction/tool-ask-user/src/index.ts) |
| Codex `67f0994b532b8740f14b5b738af7b7b2a915b1d6` 的 `RequestUserInputHandler` 与 Session 等待 | 参考原 Turn 关联和一次性移交。Rust oneshot 与 App Server 消息通过本地 Tool Executor 与可信 Host 接口对应。 [工具处理](../../../../../../codex/codex-rs/core/src/tools/handlers/request_user_input.rs) · [Turn 等待](../../../../../../codex/codex-rs/core/src/session/mod.rs#L3458) · [App Server 映射](../../../../../../codex/codex-rs/app-server/src/bespoke_event_handling.rs#L847) |

来源文件的 SHA-256、适配差异与测试映射随模块记录，DeepSeek 源码继续使用上游 MIT 许可。 [UPSTREAM.json](../../../vendor/deepseek-harness/UPSTREAM.json) · [DeepSeek MIT 许可证](../../../vendor/deepseek-harness/LICENSE)

## 验证

文件 SQLite 双装配联调覆盖原派发与模型反馈、重新查询、跨主体与撤权、旧 revision、未知选项、并发及冲突、待答取消和超时、提问及答复提交确认丢失，以及硬退出后的待答关闭与答复保留。迁移 23 覆盖来自 22 的原 Plan 及 Workflow 记录。Windows 两种编译 Host 各自产生真实问答，退出后起独立 SQLite 连接验证问题事件、工具占用、原 Item、两个模型步骤及 SQLite owner 释放。 [双装配联调](../storage/tests/integration/interaction-sqlite.test.ts) · [迁移测试](../storage/tests/migrations.test.ts) · [编译入口](../storage/tests/acceptance/compiled-interaction.ts)
