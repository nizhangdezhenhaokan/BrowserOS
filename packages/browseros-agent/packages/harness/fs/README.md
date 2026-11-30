# Harness 工作区只读文本

`@browseros/harness-fs/service` 由 Host 持有。Host 显式登记工作区引用、本地根目录和字节上限，按 Profile、主体、授权范围和策略版本绑定，取得幂等撤销句柄。使用时须提供原 Turn 的工具 intent，且其实际效果为 `read`，目标为接纳时固定的工作区。服务复核原 grant、ScopeRegistry 登记、取消信号和有效期限。撤销后可以重新登记，已经开始的读取仍绑定原 grant 和 scope。 [契约](src/api.ts) · [服务](src/service.ts)

`createWorkspaceReadTool(service, toolBoundaryRejection)` 接入现有 ToolRegistry、Policy 和 Executor。装配将模型的相对路径与可信上下文中的固定工作区引用配对。Policy 先检查工作区的资源授予，SQLite 核销和派发复核后才进入本地工具。已确认的拒绝和取消在原调用上结算，错误仅包含稳定类别。工具成功时返回有界正文和实际字节数，仍受 Executor 的输出与模型反馈预算约束。 [工具适配](src/tools/read-text.ts) · [Core Executor](../core/src/tools/tool-executor.ts)

本地后端声明 `trusted-local`。它核对实际根目录和目标文件，拒绝绝对路径、根外目标、Windows 设备名、备用数据流与根外 junction。通过同一只读句柄核对普通文件、身份与版本，至多读取文件大小加一字节。Host 可登记 0 至 1 MiB 的上限，解码采用严格 UTF-8，拒绝含 NUL 的内容，保留 BOM 和原换行。原读取退出且句柄关闭后才能交付内容。撤权、取消或文件变化时丢弃读取结果。需要 OS 隔离的 grant 直接拒绝，原生目录句柄遍历及对恶意并发目录修改的防护在 PR-15 验收。 [路径规则](src/scope/workspace-root.ts) · [文件句柄](src/backends/local-read.ts)

工作区授予通过后，文件服务从 Host 注入的 Sandbox 取得原调用租约。读取边界的授权复核使用同一租约，关闭句柄后释放。原授予撤销发出信号，同值重授使用新授予。 [Sandbox 租约](../sandbox/README.md)

可信 Skill 加载器通过窄入口借用根捕获和有界只读后端。后端可在打开前按原真实路径、文件身份和版本核对，向调用方返回私有版本标记。Workspace 服务继续交付正文和字节数。 [只读后端](src/backends/local-read.ts) · [调用方](../skill/src/loaders/local.ts)

## 上游来源与适配

- DeepSeek Harness `47f943859b` 的 `readTextForDiff` 和 `decodeUtf8` 提供同一描述符上的有界读取、额外一字节增长探测、NUL 检查和严格解码。本模块保留这些步骤及 `finally` 关句柄，加入同一工作区授权与文件版本复核，保留文件的 BOM 与换行。 [fsio.ts](../../../../../../deepseek-harness/packages/fs/fs-local/src/fsio.ts#L695)
- DeepSeek 的 `sameIdentity` 和 `isPathUnder` 提供设备号、文件号及沿祖先核对的依据。本实现核对已登记根目录的身份，拒绝缺失文件号的对象。词法包含关系直接抽取原 BrowserOS Server 实现，原入口与 Harness 各自复用。 [containment.ts](../../../../../../deepseek-harness/packages/fs/fs-sandbox/src/containment.ts#L42) · [共享函数](src/scope/path-boundary.ts) · [MIT 来源与哈希](../../../vendor/deepseek-harness/UPSTREAM.json)
- Codex `67f0994b53` 的普通文件后端和 Windows junction 回归用于核对读前验证及实际路径逃逸。它的原生 Rust 后端在 Unix 使用按目录句柄的 `openat`，在 Windows 使用 `NtCreateFile` 与 `OBJ_DONT_REPARSE`。当前 Node/Bun 只读句柄后端采用独立的 `trusted-local` 契约。 [普通文件](../../../../../../codex/codex-rs/exec-server/src/regular_file.rs#L18) · [Unix](../../../../../../codex/codex-rs/exec-server/src/no_follow/unix.rs#L72) · [Windows](../../../../../../codex/codex-rs/exec-server/src/no_follow/windows.rs#L126) · [junction 回归](../../../../../../codex/codex-rs/exec-server/tests/file_system_windows.rs#L93)

## 验证与变更记录

- 2026-11-30 为 Skill 加载开放窄后端入口，双装配验证同一文件的版本复核、拒绝零打开及在途取消后原句柄关闭。

- 2026-11-29 接入共享 Sandbox 租约。静态与 Cordis 均验证 `required` 零打开、读取期间同值重授仍丢弃原正文。 [双装配用例](../storage/tests/integration/workspace-read-sqlite.test.ts)

- 2026-11-29 增加 Host 授予、只读工具适配和本地后端。11 项真实文件测试覆盖跨 Profile 与主体、越界、隔离要求、文件边界和在途撤权。静态与 Cordis 各运行 6 项真实 SQLite 与文件句柄测试，检查核销顺序、拒绝零打开、取消后关句柄和原工具账本结果。可用 `bun test packages/harness/fs/tests/local-read.test.ts packages/harness/storage/tests/integration/workspace-read-sqlite.test.ts` 复现。 [本地文件](tests/local-read.test.ts) · [SQLite 双装配](../storage/tests/integration/workspace-read-sqlite.test.ts)
