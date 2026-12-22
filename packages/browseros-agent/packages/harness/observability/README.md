# Harness 本地诊断

Boot 创建并持有 `ObservabilityController`。Core、模型执行账本和工具执行器共用它的 `observability` 观察面。静态与 Cordis 装配均可在 `CoreBootstrapOptions.observability` 注入本地 `sink`，通过 Boot 的 `readStats()` 读取本次 Host 的累计缺口。[观察契约](../core-api/src/ports/observability.ts) · [Boot 工厂](../boot/src/core-bootstrap.ts)

## 执行诊断、上下文与签名下载

启用 [recent-records](src/diagnostics/recent-records.ts) 后先核对 Host、Profile、主体、Thread 和可选原 Turn，再截取最近 32 条，最多 64 条。签名路径在写出前按编码预算裁整条并计入省略数。启用有限淘汰标记及失败分类时也不保留任意错误码或消息。受管导出引用在[原存储](src/artifacts/export-store.ts)按对象身份释放，下载服务和底层观测 sink 仍独立排空。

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

## Thread 诊断读取

Host 配置 `observability.recentDiagnostics: {}` 后启用 `diagnostics/read`。窗口在原脱敏记录生成后独立保留，默认最多 256 条、256 KiB、15 分钟。使用 `maxRecords`、`maxBytes` 和 `retentionMs` 覆盖这些限制。超过条数或 UTF-8 字节上限时按整条淘汰最早接纳的记录，单条超限直接丢弃。写入或读取时处理过期记录，Host 停止诊断时清空窗口。

按 Host epoch、Profile、主体和 Thread 精确匹配。只收录可直接定位到该 Thread 的观察记录，返回毫秒时间、级别、操作、固定状态、失败标记及适用的 Turn、事件、模型 attempt、工具调用关联。Host／Profile 级记录和无 Thread 的外部 MCP 审计留在原观察边界。窗口可在无 sink、投递队列溢出或 sink 写入失败时继续使用。RPC 的省略计数只统计该主体当前窗口中超出本次 `limit` 的条数。 [窗口实现](src/diagnostics/recent-records.ts) · [脱敏与保留测试](tests/diagnostics-read.test.ts) · [公开契约](../protocol/src/app/diagnostics.ts)

## Thread 诊断导出

本地导出直接使用当前授权主体的 `diagnostics/read` 投影和既有条数预算。每个导出生成独立的 `manifest.version = 1` 与完整 JSON，按实际 UTF-8 字节（含 manifest）核算。Host 默认保留最多 16 件、总计 512 KiB、单件 64 KiB，下载期限为 5 分钟。总容量不足时保留已发布的包并拒绝新包，单包超限也整包拒绝。读取或发布时释放已到期的包，关闭时清空。导出数据的作用域独立于 sink 及投递统计。 [导出存储](src/diagnostics/export-store.ts) · [容量与过期测试](tests/diagnostic-export-store.test.ts)

## Thread 公开会话日志导出

Host 显式启用 `rolloutExport` 后，按一次授权读取的 SQLite 事件前缀生成完整 JSONL。首行 manifest 和每条事件都按实际 UTF-8 字节计入预算，缺页、取消和超量均无法发布。配置 `maxEvents`、`maxArtifactBytes`、`maxBytes`、`maxArtifacts` 和 `retentionMs`。默认 1,024 条事件、单包 512 KiB、总计 2 MiB、16 件、5 分钟。诊断 JSON 和公开 JSONL 使用同一个有界产物存储实现，各自拥有配额和授权。 [JSONL 编码](src/rollout/export-jsonl.ts) · [共享产物存储](src/artifacts/export-store.ts)

## 源码复用记录（§15.9）

| 来源与版本 | 实际使用及必要差异 | 验证 |
| --- | --- | --- |
| 本仓库 `16e92170d` 的 `core-api/src/ports/observability.ts` 及执行、模型、工具契约 | K，直接使用原类型、事件版本、Driver Schema 和已有 Zod 依赖。在本包实现运行时物化与队列。 | [端口类型](../core-api/tests/observability.types.ts) · [控制器测试](tests/controller.test.ts) |
| 本工作区 Boot `lifecycle/shutdown-task.ts` 的 `createShutdownTask` | E+A，提取共享的真实任务、独立观察者、定时器与取消监听清理。Boot 原入口转出同一实现。插件关闭保留失败后重试，诊断关闭缓存失败结果以保证底层只关闭一次。 | [生命周期](../boot/tests/core-bootstrap.test.ts) · [重复关闭与迟到拒绝](tests/controller.test.ts) |
| DeepSeek Harness `47f943859b`，`SessionTelemetryCoordinator.contain`、`captureEvent`、`hintFlush` | R，保留逐条隔离和 Turn 结束时独立投递的行为。上游依赖 Cordis Session 和事件 waterfall，默认策略会复制事件正文。本项目改用已确认的 Core 身份及事件位置构造白名单。 | [上游协调器](../../../../../../deepseek-harness/packages/session/session-telemetry/src/coordinator.ts) · [上游原文测试](../../../../../../deepseek-harness/packages/session/session-telemetry/tests/redact.spec.ts) · [双装配](../storage/tests/integration/observability-composition.test.ts) |
| DeepSeek Harness `47f943859b`，`OpenTelemetrySessionBackend.shutdown` | R，沿用外层限制等待、清理计时器及持续观察底层 Promise 的做法。实际执行这些职责的代码来自 Boot 的共享任务，增加每次等待的 `AbortSignal`、`incomplete` 及缺口快照。 | [上游 OTel 后端](../../../../../../deepseek-harness/packages/session/session-telemetry-otel/src/index.ts) · [关闭测试](tests/controller.test.ts) |
| Codex `67f0994b53`，`BufferedMetrics::record`、`OtelProvider::shutdown_with_timeout`、`SessionTelemetry::user_prompt` | R，采用条数、元数据限制、整条丢弃、关闭限时及隐藏 prompt 的验收场景。Rust 的 worker、全局指标缓存和 Provider 使用不同生命周期。本包按 Host 配置限额，使用固定标签和脱敏后字节，省略 prompt 正文与长度。 | [缓冲](../../../../../../codex/codex-rs/otel/src/metrics/buffered.rs) · [Provider](../../../../../../codex/codex-rs/otel/src/provider.rs) · [prompt](../../../../../../codex/codex-rs/otel/src/events/session_telemetry.rs) · [控制器测试](tests/controller.test.ts) |
| 本仓库 `16e92170d` 的 Sentry `sanitize()` | R+N，该函数按键名处理敏感字段，普通字符串会原样返回。新增的记录构造使用字段白名单、固定消息和错误摘要，在 sink 边界直接检查序列化输出。 | [Sentry 处理函数](../../shared/src/sentry/sanitize.ts) · [假凭据验收](../storage/tests/integration/observability-composition.test.ts) |

| DeepSeek Harness `47f943859b`，`ItemRetainer` 与 head 策略测试 | E+A，直接提取无运行时依赖的 TypeScript 实现及必要类型，保留计数与整条接纳算法。调用方先按当前主体过滤，再从新到旧扫描。Host 的保留期和总字节配额在独立窗口中实现。 | [上游源码](../../../../../../deepseek-harness/packages/util/output-retention/src/index.ts#L146) · [上游测试](../../../../../../deepseek-harness/packages/util/output-retention/tests/output-retention.spec.ts#L14) · [提交与文件哈希](../../../vendor/deepseek-harness/UPSTREAM.json) |
| Codex `67f0994b53`，`read_server_diagnostics()` 和 `server/diagnostics` 端到端测试 | R，核对固定字段快照和真实连接门禁。其 Rust 服务读取进程级指标及线程 Gauge。本项目用已有 Caller 授权与 SQLite Thread 归属再投影本地记录。 | [上游查询](../../../../../../codex/codex-rs/app-server/src/request_processors/diagnostics.rs#L5) · [上游测试](../../../../../../codex/codex-rs/app-server/tests/suite/v2/server_diagnostics.rs#L25) · [本地联调](../storage/tests/integration/diagnostics-read-sqlite.test.ts) |

| DeepSeek Harness `47f943859b`，`ItemRetainer`、`toFetchHandler()` 与 `sessionLog()` | K+R，继续直接使用已提取的 `ItemRetainer`。下载采用原请求信号、准备完成后才交付正文及固定错误的行为。上游 ZIP 依赖 Cordis Session、持久化原始日志、血缘、附件和 fflate。本包输入为已物化的脱敏 JSON。 | [上游下载入口](../../../../../../deepseek-harness/packages/host/apiproxy/src/fetch/handler.ts#L243) · [上游取消测试](../../../../../../deepseek-harness/packages/host/apiproxy/tests/session-export.spec.ts#L491) · [复用记录](../../../vendor/deepseek-harness/UPSTREAM.json) |
| Codex `67f0994b53`，`BudgetWriter` 和 `archive::save()` | R，采用字节预算覆盖 manifest、容量失败无残留、完整后发布的行为和回归。其 Rust 临时文件和 ZIP 与本次内存产物的生命周期不同。 | [上游归档](../../../../../../codex/codex-rs/feedback/src/archive.rs#L34) · [上游容量用例](../../../../../../codex/codex-rs/feedback/src/save_rollout_tests.rs#L10) |

| DeepSeek Harness `47f943859b`，`eventLines()` 的非打包分支 | E+A，提取逐事件 JSON 序列化与 LF 行界，改接已校验的 Harness lifecycle events。按整行累计实际字节，把版本化 manifest 纳入同一预算。上游 Session 打包、原始文件、ZIP 和附件遍历仅作边界参考。 | [上游编码](../../../../../../deepseek-harness/packages/session/session-persistence-jsonl/src/format.ts#L221) · [上游字节回归](../../../../../../deepseek-harness/packages/session/session-persistence-jsonl/tests/jsonl.spec.ts#L1160) · [本地字节测试](tests/rollout-jsonl.test.ts) |
| Codex `67f0994b53`，`read_rollout_prefix()`、`history_base_attachments()` 和 `BudgetWriter` | R，采用固定前缀、完整核对与整包发布的行为。Codex 的原始偏移、文件和 zstd 由本仓库的 SQLite 事务、公开事件 `seq` 和有界 Blob 承担。 | [上游前缀](../../../../../../codex/codex-rs/rollout/src/seekable_reader.rs#L48) · [上游前缀绑定](../../../../../../codex/codex-rs/app-server/src/request_processors/feedback_rollout_history.rs#L95) |

## 验证与变更记录

- 2026-12-21 PR-16 第五十二片 区分过期、未保留与暂无记录，回收已交付或放弃的受管文件。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-diagnostics)

2026-12-02 实现公开日志 `rollout/export`。专项覆盖多字节正文和 manifest 的整行预算、固定水位、读取期间的新提交、旧水位、撤权、过期、取消和缺页失败。 [双装配联调](../storage/tests/integration/rollout-export-sqlite.test.ts)

2026-12-02 增加诊断包原子接纳及限时下载。正式 Client 通过 SQLite 真实授权导出，使用同一 Host 的 HTTP 端口收取相同字节。覆盖跨主体、撤权、到期、客户端中止、待处理授权和 Host 关闭。 [双装配联调](../storage/tests/integration/diagnostics-export-sqlite.test.ts)

2026-12-02 新增 Thread 保留窗口，复用原脱敏与投递故障隔离。专项回归覆盖无 sink、投递队列已满、sink 写入失败、整条字节与条数限制、到期、快照副本和关闭清理。 [窗口测试](tests/diagnostics-read.test.ts)

2026-11-28 新增本地 controller、记录构造以及 Core/Boot 接线。Windows x64 / Bun 1.4.2 验证通过 8 项控制器测试、8 项双装配集成测试及 1 项 Core 直接注入回归。`bun run test:harness` 通过 11 个包类型检查、87 个测试文件和 3,426 项测试。Windows 编译 Host 的两种装配也通过启动和退出冒烟。下面的专项测试从 `packages/browseros-agent` 运行。双装配以同一 NativeLoop 脚本对照 Turn、SQLite 事件与历史、模型账本及两次实际工具调用。另以真实 SQLite 触发器中止 EventStore 写入，检查原错误、事务回滚与零派发。

```powershell
bun test packages/harness/observability/tests/controller.test.ts
bun test packages/harness/storage/tests/integration/observability-composition.test.ts
bun run test:harness
```
