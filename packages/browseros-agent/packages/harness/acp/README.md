# Harness ACP 单轮驱动

可信 Host 为 Profile 发布根 ACP Preset，固定 `agentId` 与配置 `revision`。在 `bootstrap.acp.resolveCommand` 中把这两个字段映射到私有命令授予，并给当前主体和策略版本登记 `mode: 'stdio'`。服务使用固定的绝对 executable、argv、cwd 和显式环境。配置仅在启用 ACP 的 Host 发布描述，正式 Client 仍通过 `thread/create` 和 `turn/start` 使用。 [Boot 接线](../boot/src/factories/acp.ts) · [进程契约](../subprocess/src/api.ts)

一个已确认接纳的 Turn 启动受管子进程并建立私有 ACP v1 会话。驱动发送原顺序的文本输入，最多发送一次 `session/prompt`。ACP SDK 负责协议编解码，适配器先限制单帧字节、整轮 stdout、大量待处理更新和助手正文容量。在真实 stdin 写入点复核原授权。助手文本进入既有 Item 投影，stderr 由进程服务限量排空。可执行参数、私有 session ID 和诊断原文不进入公共事件。 [驱动](src/driver.ts) · [ACP 接线](src/client.ts) · [帧边界](src/stdio.ts)

中断向原会话发送一次尽力而为的 `session/cancel`，随后关闭 stdin 并等原进程和管道退出。Windows x64 可信 Host 可显式选择 Job stdio 后端。已撤权时，未完成的原写入先取消并收尾。空闲 stdin 可在宽限内发送原会话取消，写入后发送 EOF。超期后由原 owner 回收 Job 成员并等待全部 I/O 退出。已尝试发送 prompt 后遇到断管或错误更新进入本地中断结算，重放只返回原接纳结果。执行能力为 `trusted-local`，要求 OS 隔离时在启动前拒绝。 [进程所有权](../subprocess/README.md)

能力公开为 `interrupt: true`、`contextInspection: opaque`、`resume: false`、`steer: false`、`approvalBridge: false`。权限请求返回 `cancelled`，客户端不提供文件、终端或 MCP 能力。持久会话池、审批桥、ACP 工具观察和系统资源隔离分别留给后续交付。

## 原执行驱动、配置和子委派

原根已接纳的 ACP 驱动能力允许在原执行配置中只读核对。支持中断，不支持恢复、运行中修改输入或审批桥，内部上下文不可见。正式签名入口没有进程启动或中断授权。断线只查原记录。

## 变更记录

- 2026-12-21 PR-16 第四十九片 真实进程正常退出、断管与取消后交接给只读产品 Host，原调用数保持不变。 [实施与验证](../../../GensideAI_Native_Harness_Implementation_V1.md#pr-16-native-agent-execution)

- 2026-12-05 静态和 Cordis 的单轮 ACP 接入 Windows Job stdio。真实进程验证撤权、限时 shutdown、原会话取消通知、根与 Job 成员退出、崩溃零重派和后继 SQLite writer 接管。 [SQLite 联调](../storage/tests/integration/acp-driver-sqlite.test.ts) · [Windows C6](../storage/tests/acceptance/verify-host.ts) · [来源台账](../../../vendor/deepseek-harness/UPSTREAM.json)

- 2026-12-03 静态和 Cordis 接入同一 ACP 驱动。正式 Client、真实 SQLite 和实际 stdio 子进程覆盖握手、一次 prompt、原释放、隔离与撤权拒绝、断管零重发。Windows 独立 C6 产物从部署目录启动自己的 ACP 验收子进程，独立连接核对版本、助手文本和进程退出。直接复用 ACP SDK、现有进程与 ScopeRegistry，提取 DeepSeek 纯文本筛选和测试子进程骨架。Codex 的帧约束及进程退出用于行为参考。 [SQLite 联调](../storage/tests/integration/acp-driver-sqlite.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts) · [来源与哈希](../../../vendor/deepseek-harness/UPSTREAM.json)
