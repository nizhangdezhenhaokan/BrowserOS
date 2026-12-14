# Harness Sandbox 执行租约

Host 使用 `createSandboxService({ hostEpoch, scopes })` 创建一个实例，共用原 Core `ScopeRegistry`。静态和 Cordis 通过相同的 Boot options 持有它，进程和文件服务使用同一 `acquire` 入口。现有 ToolExecutor 仍核对策略、SQLite 派发和最终授权。领域服务先核对原命令或工作区授予，再把固定的 intent 和该授予的信号传给 Sandbox。租约使用原登记的对象身份，绑定 Host、主体、Turn 及资源作用域。授权范围和策略版本来自领域授予。 [服务](src/service.ts) · [Boot](../boot/src/core-bootstrap.ts)

共享 Sandbox 的能力矩阵报告 `trusted-local`。`required` 需要同时满足文件读、文件写、网络和进程四项 OS 约束，当前在文件打开或进程启动前拒绝。工作区路径核对、有界 UTF-8 读取、固定 argv 和双管道输出限额由各自服务负责。 [能力判定](src/capabilities/resolve.ts) · [文件](../fs/README.md) · [进程](../subprocess/README.md)

Windows x64 单次命令可由可信 Host 显式装配 NTFS 工作区写入后端。该后端的受限令牌只提供部分写入约束，原范围、撤权和退出仍由共享 Sandbox 租约持有。服务继续按 `trusted-local` 接纳，完整隔离要求在启动前拒绝。 [后端契约](../subprocess/README.md#windows-x64-单次命令的-ntfs-写入约束)

Windows x64 的原生文件读取和命令 ACL 后端共用 `windows-no-reparse`。它只解析直接映射到本地卷的盘符，用 `NtCreateFile` 拒绝重解析点，并在原句柄上核对 NTFS。各领域持有取得的句柄并完成本次 I/O 和收尾。 [共用打开实现](src/backends/windows-no-reparse.ts) · [文件接线](../fs/README.md)

可信 Host 也可为固定单次命令显式装配 LPAC 后端。原进程租约仍覆盖从创建到 Job、管道、ACL 与包身份收尾的全过程。该后端验证了 Windows IPv4 回环 TCP 权限拒绝，整套 `required` 能力判定继续在 I/O 前拒绝。 [LPAC 边界](../subprocess/README.md#windows-x64-单次命令的低权限-appcontainer)

IPv6 回环 TCP 和 UDP 各自绑定 `[::1]` 进行验证。普通 Job 前后均收到本轮回执。LPAC 的 TCP 连接和 UDP 套接字创建均返回 Windows 权限拒绝。静态和 Cordis 各验证一次原工具派发、零 LPAC 监听命中和 SQLite writer 释放。能力继续按 `trusted-local` 接纳，`required` 在实际 I/O 前拒绝。 [回环专项](../subprocess/tests/windows-job-appcontainer.test.ts) · [双装配 SQLite](../storage/tests/integration/subprocess-sqlite.test.ts)

IPv4 回环 UDP 绑定 `127.0.0.1`。两种编译产物中，LPAC 进程均在创建 UDP 套接字时收到 `WSAEACCES`（10013），普通 Job 前后均取得原回执。各自回显端只收到两个普通 Job 数据报。证据覆盖固定命令的这条回环路径，`required` 在实际 I/O 前拒绝。 [回环专项](../subprocess/tests/windows-job-appcontainer.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)

IPv4 回环 TCP 监听专项验证普通 Job 可以绑定 `127.0.0.1` 的临时端口，父端在原进程退出后可独占复绑。LPAC 固定命令在创建监听套接字时收到 `WSAEACCES`（10013）。共享 Sandbox 继续按 `trusted-local` 接纳，`required` 在实际 I/O 前拒绝。 [Windows 专项](../subprocess/tests/windows-job-appcontainer.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)

IPv6 回环 TCP 监听专项使用 `[::1]` 和 `IPV6_V6ONLY`。普通 Job 可建立监听，退出后父端可独占复绑同一地址和端口。LPAC 在创建 IPv6 TCP 套接字时收到 `WSAEACCES`（10013）。共享 Sandbox 继续按 `trusted-local` 接纳，`required` 在实际 I/O 前拒绝。 [Windows 专项](../subprocess/tests/windows-job-appcontainer.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)

IPv4 回环 UDP 本地绑定专项测得 Windows 在创建 UDP 套接字时即拒绝 LPAC 固定命令。普通 Job 前后均成功绑定 `127.0.0.1`，退出后父端均能以 UDP 独占复绑原端口。能力按 `trusted-local` 接纳，`required` 在实际 I/O 前拒绝。 [Windows 专项](../subprocess/tests/windows-job-appcontainer.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)

IPv6 回环 UDP 本地绑定专项证实普通 Job 前后均可独占绑定 `[::1]`，退出后可按原 IPv6 地址和 UDP 端口复绑。LPAC 在创建 IPv6 UDP 套接字时收到 `WSAEACCES`（10013）。能力按 `trusted-local` 接纳，`required` 在实际 I/O 前拒绝。 [Windows 专项](../subprocess/tests/windows-job-appcontainer.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)

IPv4 ICMP Echo 专项验证固定 LPAC 命令在 `IcmpCreateFile` 收到 `ERROR_ACCESS_DENIED`（5）。前后普通 Job 均收到来自 `127.0.0.1` 的原 Echo 回执。此证据覆盖固定命令的 IPv4 回环 ICMP Echo 路径，能力按 `trusted-local` 接纳，`required` 在实际 I/O 前拒绝。 [Windows 专项](../subprocess/tests/windows-job-appcontainer.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)

IPv6 ICMP Echo 专项证实固定 LPAC 命令在 `Icmp6CreateFile` 收到 `ERROR_ACCESS_DENIED`（5）。前后普通 Job 各收到一条来自 `::1` 的成功回执并校验零作用域和原载荷。此证据覆盖固定命令的 IPv6 回环 ICMP Echo 路径，能力按 `trusted-local` 接纳，`required` 在实际 I/O 前拒绝。 [Windows 专项](../subprocess/tests/windows-job-appcontainer.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)

本机命名管道专项验证固定 LPAC 命令按名称打开未向其授权的管道时，`CreateFileW` 返回 `ERROR_ACCESS_DENIED`（5），父端观察到零连接。前后普通 Job 各收到父端的本次载荷。能力按 `trusted-local` 接纳，`required` 在实际 I/O 前拒绝。 [Windows 专项](../subprocess/tests/windows-job-appcontainer.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)

本机 `AF_UNIX` 专项验证固定 LPAC 命令连接部署目录中的流套接字时，`connect` 返回 `WSAEACCES`（10013）。监听端观察到零 LPAC 连接，前后普通 Job 各收到本次载荷。能力按 `trusted-local` 接纳，`required` 在实际 I/O 前拒绝。 [Windows 专项](../subprocess/tests/windows-job-appcontainer.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)

本机会话命名共享内存专项实测固定 LPAC 命令在 `OpenFileMappingW` 返回 `ERROR_ACCESS_DENIED`（5）。前后普通 Job 均从同一映射的只读视图收到本次载荷，父端关闭后同名打开返回 `ERROR_FILE_NOT_FOUND`（2）。能力按 `trusted-local` 接纳，`required` 在实际 I/O 前拒绝。 [Windows 专项](../subprocess/tests/windows-job-appcontainer.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)

固定 LPAC 命令分别为实际测试父进程请求 `PROCESS_VM_READ`（`0x0010`）、`PROCESS_DUP_HANDLE`（`0x0040`）、`PROCESS_VM_WRITE`（`0x0020`）、`PROCESS_VM_OPERATION`（`0x0008`）和 `PROCESS_TERMINATE`（`0x0001`），每种请求的 `OpenProcess` 均返回 `ERROR_ACCESS_DENIED`（5）。前后普通 Job 均取得并关闭同一父进程的对应句柄。能力按 `trusted-local` 接纳，`required` 在实际 I/O 前拒绝。 [Windows 专项](../subprocess/tests/windows-job-appcontainer.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)

固定 LPAC 命令的专用 Job 只容纳根进程。Windows 实测拒绝根进程直接创建第二个进程，能力继续按 `trusted-local` 接纳。 [LPAC 进程约束](../subprocess/README.md#windows-x64-单次命令的低权限-appcontainer)

LPAC 的可信装配可附带一个固定只读输入。输入文件句柄由原进程调用持有，ACL 收尾与释放先于原租约结束。文件验收覆盖一个明确授权的输入和同目录、目录外未获授对照。 [固定输入契约](../subprocess/README.md#windows-x64-单次命令的低权限-appcontainer)

同一个可信装配可绑定一个专用部署目录内的预置空输出。仅该文件获得本次包 SID 的写数据 ACE 和临时低完整性标签。原租约仍等 Job、ACL、完整性标签和句柄收尾。能力维持 `trusted-local`，附输出的 `required` 调用在启动后端前拒绝。 [固定输出契约](../subprocess/README.md#windows-x64-单次命令的低权限-appcontainer)

现有 LPAC 双文件授权在同一次固定执行中完成从原输入到原输出。联合验收观察同目录及目录外未授权文件、IPv4 回环 TCP 和根进程直接创建子进程的拒绝。能力继续按 `trusted-local` 接纳，`required` 在实际 I/O 前拒绝。 [联合验收](../subprocess/README.md#windows-x64-单次命令的低权限-appcontainer)

非回环专项使用独立 WSL2 来宾的 IPv4 监听地址。普通 Job 在 LPAC 尝试前后均收到同一对端的本轮回执，LPAC 返回 Windows 权限拒绝，对端仅接纳普通 Job 的连接。能力维持 `trusted-local`，`required` 在实际 I/O 前拒绝。 [专项复现](../subprocess/README.md#独立对端-ipv4-tcp-验收)

独立对端专项新增 IPv4 UDP 模式。普通 Job 实际发送数据报并收到同一对端回包。当前环境在创建 IPv4 UDP 套接字时就拒绝 LPAC，返回 `WSAEACCES`（10013），对端仅收到普通 Job 数据报。能力继续按 `trusted-local` 接纳。 [UDP 专项复现](../subprocess/README.md#独立对端-ipv4-udp-验收)

独立 WSL2 来宾用链路本地 IPv6 地址验证非回环 TCP。Windows 侧按原网卡作用域连接真正的来宾地址，前后普通 Job 均能读回随机回执，LPAC 返回 `EACCES`。对端仅接纳普通 Job，收到 EOF 后退出。能力继续按 `trusted-local` 接纳，`required` 在实际 I/O 前拒绝。 [IPv6 TCP 专项复现](../subprocess/README.md#独立对端-ipv6-tcp-验收)

同一 WSL2 路径已验证非回环 IPv6 UDP。普通 Job 在 LPAC 尝试前后均收到带作用域的随机回显。Windows 在创建 IPv6 UDP 套接字时拒绝 LPAC，返回 `WSAEACCES`（10013），来宾只收到四个普通 Job 报文。能力继续按 `trusted-local` 接纳，`required` 在实际 I/O 前拒绝。 [IPv6 UDP 专项复现](../subprocess/README.md#独立对端-ipv6-udp-验收)

原授予撤销、调用取消或 Host 停止会中断租约信号。同值重新授予使用新信号，同值重登记也产生新作用域对象。领域服务在进入 I/O 前复核原租约，文件读取在异步边界及关闭后复核，进程在原任务返回时复核。租约随真实操作作用域释放，进程等待原 `close` 与管道收尾，文件等待原 `FileHandle.close()`。Boot 的关闭等待可超时或取消，原资源排空继续进行，之后才能卸载插件和释放 SQLite 写入资格。 [租约契约](src/api.ts) · [进程验收](../storage/tests/integration/subprocess-sqlite.test.ts) · [文件验收](../storage/tests/integration/workspace-read-sqlite.test.ts)

## 上游来源与适配

- DeepSeek Harness `47f943859b` 的 `chainVerdict()` 和 `probeRunner()` 分开表达后端可用性与实际约束程度。Windows ACL 分支把约束标为 `partial`，其 restricted token 主要约束写入，并依赖 Cordis、`koffi` 和平台 runner。这里采用分项能力判定并复用本仓库现有本地后端，也复用已适配 DeepSeek `NamedEntries` 的 Core ScopeRegistry。上游 `writableRoots()` 会加入平台临时目录，当前工作区继续使用 Host 显式授予的原根目录。 [后端判定](../../../../../../deepseek-harness/packages/sandbox/sandbox-local/src/index.ts#L489) · [Windows ACL](../../../../../../deepseek-harness/packages/sandbox/sandbox-windows-acl/src/index.ts#L24) · [可写根](../../../../../../deepseek-harness/packages/sandbox/sandbox/src/roots.ts#L52) · [NamedEntries](../../../../../../deepseek-harness/packages/core/scope/src/store.ts#L30)
- Codex `67f0994b53` 的 `should_sandbox()` 区分执行要求与主机能力，`spawn_process()` 按已准备的后端派发。exec-server 的启动回执未交付时仍保留原进程清理责任。这些行为用作接线依据，运行时沿用本仓库 Bun 后端、原句柄及 Boot 排空。 [隔离判定](../../../../../../codex/codex-rs/sandboxing/src/manager.rs#L334) · [进程派发](../../../../../../codex/codex-rs/sandboxing/src/spawn.rs#L45) · [迟到启动的清理](../../../../../../codex/codex-rs/exec-server/src/client.rs#L1224)

## 验证与变更记录

- 2026-11-29 接入共享租约。4 项模块测试覆盖分项能力、主体隔离、同值重授、原 scope、取消和排空。静态和 Cordis 的真实 SQLite 回归覆盖 `trusted-local` 执行、`required` 零实际打开和启动，以及限时停机时插件和 SQLite owner 保留至原租约释放。 [模块测试](tests/service.test.ts)
- 2026-12-03 ACP Driver 的 `acquireTurn` 使用原执行登记取得 Sandbox 租约，与工具入口共用范围、撤销及收尾。 `required` 在实际 ACP 子进程启动前拒绝。 [服务](src/service.ts) · [ACP 联调](../storage/tests/integration/acp-driver-sqlite.test.ts)
- 2026-12-05 双装配验证 Windows 工作区写入后端在原派发和原租约内撤权，先等待 Job 和 ACL 收尾，再让后继 SQLite writer 接管。 [受管进程联调](../storage/tests/integration/subprocess-sqlite.test.ts)
- 2026-12-05 原生只读后端经同一租约等待根与文件句柄关闭。限时停机期间 SQLite writer 仍由原 Host 持有。 [原生读取联调](../storage/tests/integration/workspace-read-sqlite.test.ts)
- 2026-12-09 静态与 Cordis 实测 LPAC 原命令的接纳、确定退出与原 SQLite writer 交接。 `required` 场景未创建子进程。 [受管进程联调](../storage/tests/integration/subprocess-sqlite.test.ts)
- 2026-12-09 静态与 Cordis 实测同一 LPAC 调用的只读输入、单次派发和原输入句柄释放。附输入的 `required` 调用在进程后端之前被拒绝。 [受管进程联调](../storage/tests/integration/subprocess-sqlite.test.ts)
- 2026-12-09 静态与 Cordis 实测 LPAC 写入原输出、同目录和目录外的未授权写入拒绝、重复提交一次原派发，以及带双方文件授权的停机收尾和 writer 交接。 [受管进程联调](../storage/tests/integration/subprocess-sqlite.test.ts)
- 2026-12-09 静态与 Cordis 实测 LPAC 根进程正常执行，Windows 拒绝其直接创建子进程，原工具重复提交仍只有一次派发。 [受管进程联调](../storage/tests/integration/subprocess-sqlite.test.ts)
- 2026-12-09 静态与 Cordis 实测同一 LPAC 调用的原输入、派生输出及三类拒绝。SQLite 核对原工具唯一派发及原 writer 释放。 [受管进程联调](../storage/tests/integration/subprocess-sqlite.test.ts)
- 2026-12-09 静态与 Cordis 的固定 LPAC 命令均拒绝连接独立 WSL2 来宾的非回环 IPv4 TCP，对端计数与普通 Job 前后对照吻合。 [独立对端验收](../storage/tests/acceptance/verify-windows-lpac-outbound.ts)
- 2026-12-09 静态与 Cordis 实测 LPAC 的 IPv4 UDP 套接字创建均被 Windows 拒绝，非回环对端仅收到普通 Job 的前后对照报文。 [独立对端验收](../storage/tests/acceptance/verify-windows-lpac-outbound.ts)
- 2026-12-09 静态与 Cordis 实测固定 LPAC 命令连接 IPv6 回环 TCP 时被拒绝。 [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)
- 2026-12-09 固定 LPAC 命令向 IPv6 回环对端发送 UDP 的尝试在创建套接字时被拒绝。普通 Job 的前后对照均收到原回包，回显端只收到两次普通 Job 数据报。 [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)
- 2026-12-09 静态和 Cordis 实测 LPAC 固定命令连接独立 WSL2 来宾的非回环 IPv6 TCP 均被拒绝。来宾只观测到四次普通 Job 连接以及对应请求。 [独立对端验收](../storage/tests/acceptance/verify-windows-lpac-outbound.ts)
- 2026-12-09 静态和 Cordis 的固定 LPAC 命令在发送非回环 IPv6 UDP 前即被 Windows 拒绝创建套接字。独立 WSL2 来宾只记录四个普通 Job 对照数据报，并在 EOF 后退出。 [独立对端验收](../storage/tests/acceptance/verify-windows-lpac-outbound.ts)
- 2026-12-10 静态和 Cordis 实测固定 LPAC 命令的 IPv4 回环 UDP 套接字创建被拒绝。真实 SQLite 核对原工具一次派发、零 LPAC 报文及 writer 释放。 [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)
- 2026-12-10 静态和 Cordis 实测固定 LPAC 命令尝试建立 IPv4 回环 TCP 监听时收到权限拒绝。真实 SQLite 核对原接纳回执、一次派发和 writer 释放。 [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)
- 2026-12-10 静态和 Cordis 实测固定 LPAC 命令尝试建立 IPv6 回环 TCP 监听时收到权限拒绝。真实 SQLite 核对原接纳回执、一次派发及 writer 释放。 [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)
- 2026-12-10 静态和 Cordis 实测固定 LPAC 命令尝试绑定 IPv4 回环 UDP 端点时收到权限拒绝。真实 SQLite 核对原接纳回执、一次派发及 writer 释放。 [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)
- 2026-12-10 静态和 Cordis 实测固定 LPAC 命令尝试绑定 IPv6 回环 UDP 端点时收到权限拒绝。真实 SQLite 核对原接纳回执、一次派发及 writer 释放。 [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)
- 2026-12-10 静态和 Cordis 实测固定 LPAC 命令打开 IPv4 ICMP Echo 句柄时收到权限拒绝。真实 SQLite 核对原接纳回执、一次派发及 writer 释放。 [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)
- 2026-12-10 静态和 Cordis 实测固定 LPAC 命令打开 IPv6 ICMP Echo 句柄时收到权限拒绝。真实 SQLite 核对原接纳回执、一次派发及 writer 释放。 [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)
- 2026-12-10 静态和 Cordis 实测固定 LPAC 命令按名称打开未获授的本机命名管道时收到权限拒绝。真实 SQLite 核对零 LPAC 连接、原接纳回执、一次派发及 writer 释放。 [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)
- 2026-12-10 静态和 Cordis 实测固定 LPAC 命令连接本机 `AF_UNIX` 流套接字时收到权限拒绝。真实 SQLite 核对零 LPAC 连接、原接纳回执、一次派发及 writer 释放。 [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)
- 2026-12-10 静态和 Cordis 实测固定 LPAC 命令打开本机会话命名共享内存时收到权限拒绝。真实 SQLite 核对同一映射仍可由普通用户读取、原接纳回执、一次派发及 writer 释放。 [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)
- 2026-12-10 静态和 Cordis 实测固定 LPAC 命令申请测试父进程的 `PROCESS_VM_READ` 句柄时收到权限拒绝。真实 SQLite 核对原生父 PID、原接纳回执、一次派发及 writer 释放。 [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)
- 2026-12-10 静态和 Cordis 实测固定 LPAC 命令申请测试父进程的 `PROCESS_DUP_HANDLE` 句柄时收到权限拒绝。真实 SQLite 核对原生父 PID、独立掩码 `0x0040`、原接纳回执、一次派发及 writer 释放。 [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)
- 2026-12-11 静态和 Cordis 实测固定 LPAC 命令申请测试父进程的 `PROCESS_VM_WRITE` 句柄时收到权限拒绝。真实 SQLite 核对原生父 PID、独立掩码 `0x0020`、原接纳回执、一次派发及 writer 释放。 [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)
- 2026-12-14 静态和 Cordis 实测固定 LPAC 命令申请测试父进程的 `PROCESS_VM_OPERATION` 句柄时收到权限拒绝。真实 SQLite 核对原生父 PID、独立掩码 `0x0008`、原接纳回执、一次派发及 writer 释放。 [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)
- 2026-12-14 静态和 Cordis 实测固定 LPAC 命令申请测试父进程的 `PROCESS_TERMINATE` 句柄时收到权限拒绝。真实 SQLite 核对原生父 PID、独立掩码 `0x0001`、原接纳回执、一次派发及 writer 释放。 [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)
