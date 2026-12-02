# Harness 受管单次子进程

`@browseros/harness-subprocess/service` 提供 Host 持有的单次执行服务。Host 按 Profile、主体、授权范围与策略版本登记固定命令，提供完整可执行文件路径、argv、cwd、环境映射及限额。工具把 Executor 形成的可信 intent 与命令引用交给服务。服务接受具有 `process` 效果的活跃 Turn，启动前复核同一命令授权和作用域登记。引入父环境值需要 Host 显式传入。[服务](src/service.ts)

本地后端声明 `trusted-local`，启动直接子进程并关闭 stdin。stdout 和 stderr 分开排空，每路按注册的原始字节数保留前缀，每路上限为 1 MiB。输出记录实际省略字节数。截止时间取工具、Turn 和命令期限的最早值。取消、撤销与 Host 停止通过原句柄请求直接子进程终止，原任务持续持有容量至 `close` 确认退出及管道收尾。要求隔离时服务拒绝启动。进程树、父进程硬退出、PTY 及 OS 隔离按后续阶段验收。[契约](src/api.ts) · [本地后端](src/backends/local.ts)

静态与 Cordis Boot 共用同一个服务。停止立即封闭接纳，Boot 在 Core 排空后等待原进程任务，随后释放插件与 SQLite。等待者的超时或取消由原 `createShutdownTask()` 处理。[Boot](../boot/src/core-bootstrap.ts) · [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts)

在固定命令授予通过后，进程服务经 Host 注入的 Sandbox 取得原调用租约。租约取消信号参与原进程终止，任务和双管道真正关闭后释放。隔离要求使用同一 Sandbox 能力判定。 [Sandbox 租约](../sandbox/README.md)

`openStdio` 从可信根 Driver 的实际执行身份取得同一 Sandbox 租约。对应命令需单独以 `mode: 'stdio'` 授予。活 stdin 和 stdout 供协议适配器借用，stderr 继续由进程服务限量排空。正常收尾先关闭 stdin，超过宽限期请求停止直接子进程，原 `close` 后释放容量与租约。 [ACP 使用方](../acp/README.md)

## 上游来源与适配

- DeepSeek Harness `47f943859b` 的 `spawnSubprocess()` 提供显式 argv、双管道数据监听、取消监听清理和 `close` 收尾。此处提取对应路径，适配为固定环境、无 spill 的直接子进程和脱敏失败结果。上游 Windows 路径以直接进程状态作为可观测边界，完整包另依赖 Cordis、node-pty 和平台 helper。[spawn.ts](../../../../../../deepseek-harness/packages/subprocess/subprocess-local/src/spawn.ts#L326)
- DeepSeek 的 `TextRetainer` 提供 UTF-8 截断边界及精确省略计数。此处提取前缀模式，使用定长缓冲复制保留片段，避免 `subarray` 持有输入块的背衬存储。保留 MIT 许可并记录文件哈希。[TextRetainer](../../../../../../deepseek-harness/packages/util/output-retention/src/index.ts#L247) · [复用记录](../../../vendor/deepseek-harness/UPSTREAM.json)
- Codex `67f0994b53` 在取消单次执行时终止已登记的原句柄并等待原执行收尾。Windows 的 Rust/Win32 管道后端使用 Job Object，也记录了启动到分配 Job 的竞态。这里采用相同的生命周期边界，通过当前 Bun 子进程句柄和 Boot 所有权实现。[单次执行](../../../../../../codex/codex-rs/core/src/unified_exec/oneshot.rs#L41) · [Windows 管道](../../../../../../codex/codex-rs/utils/pty/src/pipe.rs#L170)

## 验证与变更记录

- 2026-11-29 接入受管固定命令和单次退出观察。本地后端用真实进程验证两路大输出、UTF-8、argv、环境、非零退出、启动失败、超时、运行中撤销和容量回收。静态与 Cordis 使用真实 Executor 和 SQLite，验证核销先于派发、越权和隔离拒绝、Turn 取消与限时 shutdown 重试。[本地测试](tests/local.test.ts) · [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts)
- 2026-11-29 接入共享 Sandbox 租约。双装配验收确认 `required` 零启动，原进程完成后在途租约仍可独立阻止 Boot 释放插件和 SQLite。 [验收用例](../storage/tests/integration/subprocess-sqlite.test.ts)
- 2026-12-03 支持单轮 ACP 的双向受管管道。实际子进程证明取消通知、stdin EOF、进程退出和 Turn 结算的独立边界。 [ACP 双装配](../storage/tests/integration/acp-driver-sqlite.test.ts)
