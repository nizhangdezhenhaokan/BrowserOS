# Harness Sandbox 执行租约

Host 使用 `createSandboxService({ hostEpoch, scopes })` 创建一个实例，共用原 Core `ScopeRegistry`。静态和 Cordis 通过相同的 Boot options 持有它，进程和文件服务使用同一 `acquire` 入口。现有 ToolExecutor 仍核对策略、SQLite 派发和最终授权。领域服务先核对原命令或工作区授予，再把固定的 intent 和该授予的信号传给 Sandbox。租约使用原登记的对象身份，绑定 Host、主体、Turn 及资源作用域。授权范围和策略版本来自领域授予。 [服务](src/service.ts) · [Boot](../boot/src/core-bootstrap.ts)

当前 Bun 后端报告 `trusted-local` 可用，OS 文件读、文件写、网络和进程隔离均未提供。`required` 需要全部约束满足，当前在文件打开或进程启动前拒绝。工作区路径核对、有界 UTF-8 读取、固定 argv 和双管道输出限额仍由各自服务负责。Windows 原生隔离与进程树回收按 PR-15 验收。 [能力判定](src/capabilities/resolve.ts) · [文件](../fs/README.md) · [进程](../subprocess/README.md)

原授予撤销、调用取消或 Host 停止会中断租约信号。同值重新授予使用新信号，同值重登记也产生新作用域对象。领域服务在进入 I/O 前复核原租约，文件读取在异步边界及关闭后复核，进程在原任务返回时复核。租约随真实操作作用域释放，进程等待原 `close` 与管道收尾，文件等待原 `FileHandle.close()`。Boot 的关闭等待可超时或取消，原资源排空继续进行，之后才能卸载插件和释放 SQLite 写入资格。 [租约契约](src/api.ts) · [进程验收](../storage/tests/integration/subprocess-sqlite.test.ts) · [文件验收](../storage/tests/integration/workspace-read-sqlite.test.ts)

## 上游来源与适配

- DeepSeek Harness `47f943859b` 的 `chainVerdict()` 和 `probeRunner()` 分开表达后端可用性与实际约束程度。Windows ACL 分支把约束标为 `partial`，其 restricted token 主要约束写入，并依赖 Cordis、`koffi` 和平台 runner。这里采用分项能力判定并复用本仓库现有本地后端，也复用已适配 DeepSeek `NamedEntries` 的 Core ScopeRegistry。上游 `writableRoots()` 会加入平台临时目录，当前工作区继续使用 Host 显式授予的原根目录。 [后端判定](../../../../../../deepseek-harness/packages/sandbox/sandbox-local/src/index.ts#L489) · [Windows ACL](../../../../../../deepseek-harness/packages/sandbox/sandbox-windows-acl/src/index.ts#L24) · [可写根](../../../../../../deepseek-harness/packages/sandbox/sandbox/src/roots.ts#L52) · [NamedEntries](../../../../../../deepseek-harness/packages/core/scope/src/store.ts#L30)
- Codex `67f0994b53` 的 `should_sandbox()` 区分执行要求与主机能力，`spawn_process()` 按已准备的后端派发。exec-server 的启动回执未交付时仍保留原进程清理责任。这些行为用作接线依据，运行时沿用本仓库 Bun 后端、原句柄及 Boot 排空。 [隔离判定](../../../../../../codex/codex-rs/sandboxing/src/manager.rs#L334) · [进程派发](../../../../../../codex/codex-rs/sandboxing/src/spawn.rs#L45) · [迟到启动的清理](../../../../../../codex/codex-rs/exec-server/src/client.rs#L1224)

## 验证与变更记录

- 2026-11-29 接入共享租约。4 项模块测试覆盖分项能力、主体隔离、同值重授、原 scope、取消和排空。静态和 Cordis 的真实 SQLite 回归覆盖 `trusted-local` 执行、`required` 零实际打开和启动，以及限时停机时插件和 SQLite owner 保留至原租约释放。 [模块测试](tests/service.test.ts)
- 2026-12-03 ACP Driver 的 `acquireTurn` 使用原执行登记取得 Sandbox 租约，与工具入口共用范围、撤销及收尾。 `required` 在实际 ACP 子进程启动前拒绝。 [服务](src/service.ts) · [ACP 联调](../storage/tests/integration/acp-driver-sqlite.test.ts)
