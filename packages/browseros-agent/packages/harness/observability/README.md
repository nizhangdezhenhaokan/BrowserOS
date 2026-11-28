# Harness 本地诊断

Boot 创建并持有 `ObservabilityController`。Core、模型执行账本和工具执行器共用它的 `observability` 观察面。静态与 Cordis 装配均可在 `CoreBootstrapOptions.observability` 注入本地 `sink`，通过 Boot 的 `readStats()` 读取本次 Host 的累计缺口。[观察契约](../core-api/src/ports/observability.ts) · [Boot 工厂](../boot/src/core-bootstrap.ts)

## 投递与关闭

| 入口 | 行为 |
| --- | --- |
| `diagnostics.emit` / `metrics.record` | 同步构造白名单快照，按序列化后的 UTF-8 字节和在途条数整条接纳。默认上限为 256 条和 256 KiB，可用 `maxRecords`、`maxBytes` 调整。返回 `queued` 后由独立 Promise 链串行调用 `sink.write`，挂起的写入继续占用容量。 |
| `readStats()` | 无 sink、无效输入、溢出、关闭后拒收以及逐条写入失败分别累计到 `droppedRecords`。后端覆盖不明、收尾超时或计数饱和时设置 `lossUnknown`。当前 `sampledOutRecords` 为零，细粒度 span 关闭，调用 `tracer.start` 返回 `null` 并累计缺口。 |
| `flush({signal, deadlineAt})` | 在当前写入之后插入屏障。同一边界共用一次 `sink.flush`，后续记录排在屏障之后。每次等待独立处理取消及绝对期限，后端内部未完成条数无法核实时返回 `null`。 |
| `shutdown({signal, deadlineAt})` | 立即停止接纳，排空后调用一次 `sink.shutdown`。到期或取消返回 `incomplete`，后台继续观察原任务。重复关闭可再次等待原结果。Boot 先完成 Core、插件和 SQLite 的收尾，在 `stopped.diagnostics` 返回诊断结果。 |

`sink.write` 接收 `DiagnosticRecord` 或 `MetricSample`，可返回 Promise。异步 I/O 应返回该 Promise，本地适配器自行控制同步 CPU 工作。`drained` 表示当前边界的本地处理结束，累计缺口另见 `stats`。外部 OTel Collector、文件轮转及二进制 stdio 隔离留给对应后续阶段。[控制器](src/controller.ts) · [关闭等待](src/shutdown-task.ts)

## 关联与脱敏

- Turn 接纳、开始、取消中及终态在事务确认后引用真实的 `eventId` 和 `seq`。模型观察按 `modelRequestId`、`attempt` 和 `purpose` 关联，确认结算后各投递一次已知的输入和输出 token 数。缓存及推理子集已经计入对应总量。[Core 接线](../core/src/runtime/observations.ts) · [模型账本](../core/src/persistence/model-execution-ledger.ts)
- 每次工具派发和结算保留真实 `invocationId`、`origin` 和所属执行。对于模型来源，Provider 提供的提议标识 `modelCallId` 在导出端仅以 SHA-256 摘要配对，Core 分配的模型请求和调用标识原样保留。[工具执行器](../core/src/tools/tool-executor.ts)
- 入队时按 `scope` 选取身份和有限状态，身份有字符和长度限制。自由文本消息降为操作名，错误降为固定摘要。prompt、DOM、参数、结果、推理、异常正文、堆栈及任意额外属性都在白名单之外。指标沿用契约的名称、单位和有限标签。[记录构造](src/diagnostic-record.ts)

## 源码复用记录（§15.9）

| 来源与版本 | 实际使用及必要差异 | 验证 |
| --- | --- | --- |
| 本仓库 `16e92170d` 的 `core-api/src/ports/observability.ts` 及执行、模型、工具契约 | K，直接使用原类型、事件版本、Driver Schema 和已有 Zod 依赖。在本包实现运行时物化与队列。 | [端口类型](../core-api/tests/observability.types.ts) · [控制器测试](tests/controller.test.ts) |
| 本工作区 Boot `lifecycle/shutdown-task.ts` 的 `createShutdownTask` | E+A，提取共享的真实任务、独立观察者、定时器与取消监听清理。Boot 原入口转出同一实现。插件关闭保留失败后重试，诊断关闭缓存失败结果以保证底层只关闭一次。 | [生命周期](../boot/tests/core-bootstrap.test.ts) · [重复关闭与迟到拒绝](tests/controller.test.ts) |
| DeepSeek Harness `47f943859b`，`SessionTelemetryCoordinator.contain`、`captureEvent`、`hintFlush` | R，保留逐条隔离和 Turn 结束时独立投递的行为。上游依赖 Cordis Session 和事件 waterfall，默认策略会复制事件正文。本项目改用已确认的 Core 身份及事件位置构造白名单。 | [上游协调器](../../../../../../deepseek-harness/packages/session/session-telemetry/src/coordinator.ts) · [上游原文测试](../../../../../../deepseek-harness/packages/session/session-telemetry/tests/redact.spec.ts) · [双装配](../storage/tests/integration/observability-composition.test.ts) |
| DeepSeek Harness `47f943859b`，`OpenTelemetrySessionBackend.shutdown` | R，沿用外层限制等待、清理计时器及持续观察底层 Promise 的做法。实际执行这些职责的代码来自 Boot 的共享任务，增加每次等待的 `AbortSignal`、`incomplete` 及缺口快照。 | [上游 OTel 后端](../../../../../../deepseek-harness/packages/session/session-telemetry-otel/src/index.ts) · [关闭测试](tests/controller.test.ts) |
| Codex `67f0994b53`，`BufferedMetrics::record`、`OtelProvider::shutdown_with_timeout`、`SessionTelemetry::user_prompt` | R，采用条数、元数据限制、整条丢弃、关闭限时及隐藏 prompt 的验收场景。Rust 的 worker、全局指标缓存和 Provider 使用不同生命周期。本包按 Host 配置限额，使用固定标签和脱敏后字节，省略 prompt 正文与长度。 | [缓冲](../../../../../../codex/codex-rs/otel/src/metrics/buffered.rs) · [Provider](../../../../../../codex/codex-rs/otel/src/provider.rs) · [prompt](../../../../../../codex/codex-rs/otel/src/events/session_telemetry.rs) · [控制器测试](tests/controller.test.ts) |
| 本仓库 `16e92170d` 的 Sentry `sanitize()` | R+N，该函数按键名处理敏感字段，普通字符串会原样返回。新增的记录构造使用字段白名单、固定消息和错误摘要，在 sink 边界直接检查序列化输出。 | [Sentry 处理函数](../../shared/src/sentry/sanitize.ts) · [假凭据验收](../storage/tests/integration/observability-composition.test.ts) |

## 验证与变更记录

2026-11-28 新增本地 controller、记录构造以及 Core/Boot 接线。Windows x64 / Bun 1.4.2 验证通过 8 项控制器测试、8 项双装配集成测试及 1 项 Core 直接注入回归。`bun run test:harness` 通过 11 个包类型检查、87 个测试文件和 3,426 项测试。Windows 编译 Host 的两种装配也通过启动和退出冒烟。下面的专项测试从 `packages/browseros-agent` 运行。双装配以同一 NativeLoop 脚本对照 Turn、SQLite 事件与历史、模型账本及两次实际工具调用。另以真实 SQLite 触发器中止 EventStore 写入，检查原错误、事务回滚与零派发。

```powershell
bun test packages/harness/observability/tests/controller.test.ts
bun test packages/harness/storage/tests/integration/observability-composition.test.ts
bun run test:harness
```
