# Harness 受管单次子进程

`@browseros/harness-subprocess/service` 提供 Host 持有的单次执行服务。Host 按 Profile、主体、授权范围与策略版本登记固定命令，提供完整可执行文件路径、argv、cwd、环境映射及限额。工具把 Executor 形成的可信 intent 与命令引用交给服务。服务接受具有 `process` 效果的活跃 Turn，启动前复核同一命令授权和作用域登记。引入父环境值需要 Host 显式传入。[服务](src/service.ts)

默认本地后端声明 `trusted-local`，启动直接子进程并关闭 stdin。stdout 和 stderr 分开排空，每路按注册的原始字节数保留前缀，每路上限为 1 MiB。输出记录实际省略字节数。截止时间取工具、Turn 和命令期限的最早值。取消、撤销与 Host 停止通过原句柄请求直接子进程终止，原任务持续持有容量至 `close` 确认退出及管道收尾。要求隔离时服务拒绝启动。 [契约](src/api.ts) · [本地后端](src/backends/local.ts)

静态与 Cordis Boot 共用同一个服务。停止立即封闭接纳，Boot 在 Core 排空后等待原进程任务，随后释放插件与 SQLite。等待者的超时或取消由原 `createShutdownTask()` 处理。[Boot](../boot/src/core-bootstrap.ts) · [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts)

在固定命令授予通过后，进程服务经 Host 注入的 Sandbox 取得原调用租约。租约取消信号参与原进程终止，任务和双管道真正关闭后释放。隔离要求使用同一 Sandbox 能力判定。 [Sandbox 租约](../sandbox/README.md)

`openStdio` 从可信根 Driver 的实际执行身份取得同一 Sandbox 租约。对应命令需单独以 `mode: 'stdio'` 授予。活 stdin 和 stdout 供协议适配器借用，stderr 继续由进程服务限量排空。正常收尾先关闭 stdin，超过宽限期请求停止直接子进程，原 `close` 后释放容量与租约。 [ACP 使用方](../acp/README.md)

## Windows x64 单次命令的进程树回收

可信 Host 从 `@browseros/harness-subprocess/backends/windows-job` 导入 `runWindowsJobSubprocess`，经 `createSubprocessService({ run })` 显式装配。该后端为每次命令持有独立 Job Object，创建进程时用 `PROC_THREAD_ATTRIBUTE_JOB_LIST` 完成归属，只继承白名单中的 stdin、stdout 和 stderr 子端。挂起的根进程在归属后才恢复。创建或归属失败返回启动失败。 [后端](src/backends/windows-job.ts) · [Win32 属性列表](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-updateprocthreadattribute)

正常根退出也会收回还在运行的 Job 成员，即使成员从未继承父管道。期限、撤权、Turn 取消和 Host 停止都进入同一个收尾。成员先经原 Job 核对，再按句柄请求停止并观察退出。原根进程和成员已退出、两路读端收尾后才返回，保留根进程的 Windows 退出码。Host 硬退出时，最后一个 Job 句柄由系统关闭并触发整树终止。能力仍为 `trusted-local`，要求 `required` 时在 I/O 前拒绝。 [Win32 接线](src/backends/windows-job-ffi.ts) · [真实进程验收](tests/windows-job.test.ts)

## Windows x64 单轮 ACP stdio

可信 Host 从 `@browseros/harness-subprocess/backends/windows-job-stdio` 导入 `startWindowsJobStdio`，经 `createSubprocessService({ startStdio })` 选择后端。双向入口复用原 Job 的创建时归属和句柄白名单。父端保有一个异步 stdin 写入者，stdout 按实际消费速度交给 ACP，stderr 沿用限量收集。 [stdio 后端](src/backends/windows-job-stdio.ts)

待写入被撤权时，后端取消该原写入，确认 I/O 完成后才释放缓冲和父写端。空闲写端可在宽限内发送原会话的取消通知，随后关闭 stdin。关闭期限独立推进，包括取消通知的写入被阻塞时。超期时回收原进程树，并排空协议消费者退出后剩余的输出。只有原树和管道退出才完成 `finished`、释放容量与租约。 [异步写入](src/backends/windows-job-stdin.ts) · [Win32 I/O 完成约束](https://learn.microsoft.com/en-us/windows/win32/api/ioapiset/nf-ioapiset-cancelioex)

## Windows x64 单次命令的 NTFS 写入约束

可信 Host 经 `createSubprocessService({ run })` 显式装配 `startWindowsJobWriteRestricted(command, signal).finished`。固定命令的 `cwd` 是 Host 在可信父目录下为本次调用准备的空 NTFS 目录。后端拒绝非本地盘、路径中的重解析点和非空工作区，经原目录句柄施加本次唯一 SID 的可继承写入 ACE。`CreateProcessAsUserW` 携受限令牌在创建时分配原 Job，仅继承原白名单中的三个管道子端。目录准备、令牌或创建失败令本次启动失败。 [写入后端](src/backends/windows-job-write-restricted.ts) · [令牌](src/backends/windows-restricted-token.ts)

原 Job 成员实际退出且两路输出排空后，后端按原目录句柄撤回本次 SID，再完成任务。撤回出错时，执行服务把该次任务结算为控制失败。硬退出由 Windows 回收 Job，可能留下本次目录 ACE。新调用使用不同 SID，Host 为每次调用登记新的空目录。`WRITE_RESTRICTED` 提供部分写入约束，仍受 Everyone 和登录 SID 的现有 ACE、NTFS 硬链接及外部卷文件系统影响。执行能力为 `trusted-local`，`required` 在启动前拒绝。 [Sandbox 能力](../sandbox/README.md) · [上游约束](../../../../../../deepseek-harness/packages/sandbox/sandbox-windows-acl/README.md#verified-boundaries-inherent-to-restricted-tokens-not-this-port)

## Windows x64 单次命令的低权限 AppContainer

可信 Host 可经 `createSubprocessService({ run })` 显式使用 `startWindowsJobAppContainer(command, signal).finished`。固定 exe 由 Host 置于本次专用的本地 NTFS 目录，`cwd` 指向该目录，exe 为直属的单链接文件。后端用禁重解析的原句柄给本次唯一 AppContainer SID 添加目录及 exe 的读执行权限。Host 在命令环境里显式传入 Windows 创建 AppContainer 所需的 `LOCALAPPDATA`。 [LPAC 后端](src/backends/windows-job-appcontainer.ts) · [Win32 目录句柄](../sandbox/src/backends/windows-no-reparse.ts)

原挂起创建同时绑定 Job、三个管道子端的白名单和 LPAC 启动属性。令牌只附加 Winsock 初始化所需的 `registryRead`。恢复根进程之前核对实际包 SID、能力列表和 LPAC 的访问检查结果。失配或创建失败走原启动失败处理。根与 Job 成员及两路输出收尾后，从原句柄撤回本次 ACE 并注销身份。Host 硬退出可由 Job 回收子进程，系统中可能保留该次身份和 ACE，后继调用使用独立 SID。 [Win32 启动](src/backends/windows-job-ffi.ts) · [真实 Windows 测试](tests/windows-job-appcontainer.test.ts)

LPAC Job 在根进程创建前通过 `JOB_OBJECT_LIMIT_ACTIVE_PROCESS` 将活动进程上限设为 1。恢复前按原句柄核对上限、回收标志和根进程归属。普通 Job 下，同一固定命令能直接创建同一镜像的子进程并取得预期退出码。LPAC 根进程正常运行，其 `CreateProcessW` 由 Windows 拒绝并返回 `ERROR_NOT_ENOUGH_QUOTA`（1816）。适用边界是该 LPAC 根进程直接发起的创建。 [Win32 启动](src/backends/windows-job-ffi.ts) · [真实 Windows 测试](tests/windows-job-appcontainer.test.ts)

同一固定命令在普通 Job 中连通回环监听器，在 LPAC 中收到了 Windows TCP 权限拒绝。共享 Sandbox 继续按 `trusted-local` 接纳，`required` 在 I/O 前拒绝。已验证 IPv4 回环 TCP、底层身份和生命周期。 [双装配 SQLite 验收](../storage/tests/integration/subprocess-sqlite.test.ts) · [能力判定](../sandbox/src/capabilities/resolve.ts)

IPv6 回环验收绑定字面地址 `[::1]`。普通 Job 在 LPAC 尝试前后都收到专用随机回执，监听器记录到两次来自 `::1` 的普通 Job 请求。LPAC 固定命令返回 Windows 权限拒绝。静态和 Cordis 的真实 SQLite 用例分别核对原工具唯一派发及退出后的 writer 释放。Windows C6 两种编译产物运行同一组前后对照。 [Windows LPAC 专项](tests/windows-job-appcontainer.test.ts) · [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)

IPv6 回环 UDP 专项使用独立绑定到 `[::1]` 的回显端。相同镜像在普通 Job 前后都调用 Winsock `sendto`，并从原 IPv6 地址和端口收到随机回执。LPAC 在 `socket(AF_INET6, SOCK_DGRAM, IPPROTO_UDP)` 返回 `WSAEACCES`（10013），回显端只记录两个普通 Job 报文。探针区分 `socket` 和 `sendto` 的权限错误，超时按验收失败处理。 [Winsock 探针](tests/fixtures/windows-lpac-probe.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)

IPv4 回环 UDP 复用同一 UDP 回显夹具，单独绑定 `127.0.0.1` 的临时端口。普通 Job 在 LPAC 尝试前后均从原 IPv4 地址和端口收到随机回执。LPAC 在 `socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP)` 返回 `WSAEACCES`（10013），回显端只收到两个普通 Job 报文。静态与 Cordis 的真实 SQLite 联调核对重复提交、一次原派发和 writer 释放。运行 `bun run test:harness:composition:windows` 可复验两种编译产物。 [Windows 专项](tests/windows-job-appcontainer.test.ts) · [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)

IPv4 回环 TCP 监听专项由同一固定命令在普通 Job 前后执行 `socket`、`bind` 和 `listen`，用 `getsockname` 核对 `127.0.0.1` 和内核分配的端口。普通 Job 退出后，父端可独占复绑该端口。LPAC 在 `socket(AF_INET, SOCK_STREAM, IPPROTO_TCP)` 返回 `WSAEACCES`（10013），在 `bind` 前即被拒绝。验证范围是固定命令尝试建立 IPv4 回环 TCP 监听。 [Winsock 探针](tests/fixtures/windows-lpac-probe.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)

IPv6 回环 TCP 监听复用同一探针，使用 `IPV6_V6ONLY` 独占绑定 `[::1]`。`getsockname` 核对 IPv6 地址、零作用域和内核分配的端口，父端在每次普通 Job 退出后独占复绑原端口。LPAC 在 `socket(AF_INET6, SOCK_STREAM, IPPROTO_TCP)` 返回 `WSAEACCES`（10013），在 `bind` 前即被拒绝。 [Windows 专项](tests/windows-job-appcontainer.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)

IPv4 回环 UDP 本地绑定专项复用同一 Winsock 端点探针。普通 Job 执行 `bind`，由 `getsockname` 核对 `127.0.0.1` 和内核分配的端口，退出后父端用 UDP 在原端口独占复绑。LPAC 在 `socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP)` 返回 `WSAEACCES`（10013），拒绝发生在 `bind` 前。验收仅接受 `socket` 或 `bind` 的权限错误。 [Windows 专项](tests/windows-job-appcontainer.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)

IPv6 回环 UDP 本地绑定沿用同一探针，使用 `IPV6_V6ONLY` 独占绑定 `[::1]`，并核对 `getsockname` 返回的 IPv6 地址、零作用域和内核分配的端口。普通 Job 退出后由父端以 IPv6 UDP 独占复绑原端口。LPAC 在 `socket(AF_INET6, SOCK_DGRAM, IPPROTO_UDP)` 返回 `WSAEACCES`（10013），在 `bind` 前即被拒绝。 [Windows 专项](tests/windows-job-appcontainer.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)

IPv4 ICMP Echo 专项在固定进程内调用 Windows IP Helper。普通 Job 前后均从 `127.0.0.1` 收到一条成功回执并核对本次随机载荷，随后关闭原句柄。LPAC 在 `IcmpCreateFile` 返回 `ERROR_ACCESS_DENIED`（5），请求在发送前即被拒绝。验收将超时、其他错误码和回执失配判为失败。 [ICMP 探针](tests/fixtures/windows-lpac-probe.ts) · [Windows 专项](tests/windows-job-appcontainer.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)

IPv6 ICMP Echo 专项沿用同一固定命令和句柄收尾。普通 Job 用 `Icmp6SendEcho2` 向 `::1` 发送请求，校验回执地址、零作用域和本次随机载荷。LPAC 在 `Icmp6CreateFile` 返回 `ERROR_ACCESS_DENIED`（5），请求在发送前即被拒绝。 [ICMP 探针](tests/fixtures/windows-lpac-probe.ts) · [Windows 专项](tests/windows-job-appcontainer.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)

本机命名管道专项由父端独占创建管道，DACL 仅授予当前普通用户 SID，管道句柄不可继承。固定命令按名称调用 `CreateFileW`。普通 Job 前后均读取父端生成的随机载荷，父端核对客户端 PID。LPAC 在打开时收到 `ERROR_ACCESS_DENIED`（5），父端观察到零连接。关闭后可独占重建同名管道。 [父端夹具](tests/fixtures/windows-lpac-named-pipe.ts) · [Windows 专项](tests/windows-job-appcontainer.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)

本机 `AF_UNIX` 流套接字专项在固定命令部署目录创建监听路径。普通 Job 前后连接同一监听端，各核对父端生成的随机载荷。LPAC 创建套接字后在 `connect` 收到 `WSAEACCES`（10013），监听端观察到零连接。测试释放套接字并清理本次绑定生成的路径。 [Winsock 探针](tests/fixtures/windows-lpac-probe.ts) · [Windows 专项](tests/windows-job-appcontainer.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)

本机会话命名共享内存专项由父端创建同一 `Local\` 映射，DACL 仅授予当前普通用户 SID，句柄不可继承。前后普通 Job 通过只读视图取得各自的父端随机载荷。LPAC 在 `OpenFileMappingW` 收到 `ERROR_ACCESS_DENIED`（5）。父端释放最后的视图和句柄后，同名打开返回 `ERROR_FILE_NOT_FOUND`（2）。 [映射夹具](tests/fixtures/windows-lpac-named-mapping.ts) · [Windows 专项](tests/windows-job-appcontainer.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)

父进程句柄专项由固定命令从 `process.ppid` 取得目标 PID。验收逐项请求 `PROCESS_VM_READ`（`0x0010`）、`PROCESS_DUP_HANDLE`（`0x0040`）、`PROCESS_VM_WRITE`（`0x0020`）、`PROCESS_VM_OPERATION`（`0x0008`）和 `PROCESS_TERMINATE`（`0x0001`）的不可继承句柄。父端逐次核对原生父 PID 和实际请求掩码。每种权限的前后普通 Job 均取得并立即关闭句柄，中间的 LPAC 在 `OpenProcess` 收到 `ERROR_ACCESS_DENIED`（5）。专项验证权限申请与句柄关闭。 [进程探针](tests/fixtures/windows-lpac-probe.ts) · [Windows 专项](tests/windows-job-appcontainer.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)

可信 Host 可在该命令的专用部署目录内预置一个输入文件，并在 LPAC 后端选项中显式绑定 `readOnlyInput`。选项只接受直属文件名，独立于子进程的参数。后端按原目录句柄禁重解析打开，核对输入为和 exe 不同的单链接普通文件，然后为本次包 SID 在该对象上授予 `FILE_GENERIC_READ`。输入句柄以数据读取权和只读共享打开，执行期间保持打开，Job 与管道收尾后按原句柄撤回 ACE 再释放。 [输入授权](src/backends/windows-job-appcontainer.ts)

真实 Win32 对照验证普通 Job 能读三个样本。LPAC 获授输入后可读回原内容，同目录和目录外的两个未获授样本均返回 `ERROR_ACCESS_DENIED`。验证范围是这一固定输入及两组对照文件。 [Windows 专项](tests/windows-job-appcontainer.test.ts)

可信 Host 也可在本次专用部署目录预置一个空的直属输出文件，并显式绑定 `writableOutput`。Host 需具备读取原安全描述符、修改 DACL 和设置完整性标签的权限。后端拒绝重解析、多重链接及与输入或 exe 相同的文件对象。原句柄允许共享数据写入并拒绝删除共享。仅对该原文件暂设低完整性标签，并向本次包 SID 授予不继承的 `FILE_WRITE_DATA | SYNCHRONIZE`。固定命令用 `OPEN_EXISTING` 打开并写入该文件。 [输出授权](src/backends/windows-job-appcontainer.ts) · [句柄标签](src/backends/windows-restricted-token.ts)

Job 与管道收尾后，按原句柄先撤回本次 ACE，再恢复原完整性标签和释放句柄。启动失败也执行恢复。写出的字节留在原文件。实测 LPAC 能写授权输出，同目录和目录外未授权文件均返回 `ERROR_ACCESS_DENIED` 且内容保留。部署目录由可信 Host 每次调用独立创建。Host 硬退出可能留下该次标签与 ACE，后继调用使用独立目录和 SID。 [Windows 专项](tests/windows-job-appcontainer.test.ts)

联合验收在同一个 LPAC 根进程内读取本次独立生成的 UTF-8 输入，将派生内容写入授权空输出，并观察未授权文件、IPv4 回环 TCP 和直接创建子进程的拒绝。父端独立比对六个文件的磁盘字节、普通 Job 阳性对照及本地监听命中次数。专项同时核对根进程 PID、原 DACL 和完整性标签恢复。 [联合探针](tests/fixtures/windows-lpac-probe.ts) · [Windows 专项](tests/windows-job-appcontainer.test.ts)

#### 独立对端 IPv4 TCP 验收

从 BrowserOS Agent 目录运行 Windows x64 专项。对端由现有 WSL2 来宾中的 `python3` 和 `ip` 提供，默认发行版为 `Ubuntu-24.04`。可以在两个 exe 路径后指定发行版名称。验收沿用来宾的默认路由，核对监听地址与 Windows 本机地址不同。常规 C6 继续使用本机回环夹具。

```powershell
bun run build:harness:c6
bun run build:harness:c6:cordis
bun ./packages/harness/storage/tests/acceptance/verify-windows-lpac-outbound.ts ./dist/harness-c6/harness-host.exe ./dist/harness-c6/harness-host-cordis.exe
```

两种编译产物各用普通 Job 在 LPAC 尝试前后取得对端随机回执。LPAC 实测返回 `EACCES`，对端只接纳四次普通 Job 连接，Windows 父进程通过 EOF 收回监听器。证据覆盖这条非回环 IPv4 TCP 路径。 [独立对端验收](../storage/tests/acceptance/verify-windows-lpac-outbound.ts)

#### 独立对端 IPv4 UDP 验收

复用上述两个 C6 产物和 WSL2 来宾，指定发行版参数后选择 `udp`。

```powershell
bun ./packages/harness/storage/tests/acceptance/verify-windows-lpac-outbound.ts ./dist/harness-c6/harness-host.exe ./dist/harness-c6/harness-host-cordis.exe Ubuntu-24.04 udp
```

两种普通 Job 在 LPAC 尝试前后都直接调用 Winsock `sendto`，并从原 IPv4 地址和端口收到本轮数据。两种 LPAC 固定命令在 Winsock 创建 IPv4 UDP 套接字时返回 `WSAEACCES`（10013）。对端只收到四个普通 Job 报文。专项分别记录套接字创建与发送的拒绝，超时按验收失败处理。 [独立对端验收](../storage/tests/acceptance/verify-windows-lpac-outbound.ts)

#### 独立对端 IPv6 TCP 验收

复用上述两个 C6 产物和采用默认 NAT 的 WSL2 来宾。来宾在默认路由网卡的链路本地 IPv6 地址上监听。Windows 侧用来宾报告的 IPv4 网关定位相应网卡，读取该网卡自己的 IPv6 作用域 ID，再通过 HTTP 请求选项连接来宾地址。

```powershell
bun ./packages/harness/storage/tests/acceptance/verify-windows-lpac-outbound.ts ./dist/harness-c6/harness-host.exe ./dist/harness-c6/harness-host-cordis.exe Ubuntu-24.04 tcp6
```

普通 Job 在每次 LPAC 尝试前后都收到随机回执。两种 LPAC 固定命令均返回 `EACCES`。来宾只接纳四次普通 Job 连接，核对来源地址与回执后在 EOF 退出。接受的拒绝证据限于权限错误，超时或不可达按验收失败处理。本次证据覆盖这条链路本地 IPv6 TCP 路径。 [独立对端验收](../storage/tests/acceptance/verify-windows-lpac-outbound.ts)

#### 独立对端 IPv6 UDP 验收

复用同一 WSL2 链路本地地址和 Windows 侧网卡作用域。Winsock 将作用域写入 `SOCKADDR_IN6`，普通 Job 在回包中核对地址族、地址、端口、作用域与随机载荷。

```powershell
bun ./packages/harness/storage/tests/acceptance/verify-windows-lpac-outbound.ts ./dist/harness-c6/harness-host.exe ./dist/harness-c6/harness-host-cordis.exe Ubuntu-24.04 udp6
```

静态和 Cordis 的 LPAC 固定命令均在 `socket(AF_INET6, SOCK_DGRAM, IPPROTO_UDP)` 返回 `WSAEACCES`（10013），请求在 `sendto` 前被拒绝。来宾只收到并回显四个普通 Job 前后对照报文，收到 EOF 后退出。超时、不可达和回显失配均按验收失败处理。证据覆盖这条非回环链路本地 IPv6 UDP 路径。 [Winsock 探针](tests/fixtures/windows-lpac-probe.ts) · [独立对端验收](../storage/tests/acceptance/verify-windows-lpac-outbound.ts)

## 上游来源与适配

输出前缀使用与工作区预览共用的 UTF-8 边界函数，省略量按截断后实际保留的字节数计算。 [共享函数](../core-api/src/text/utf8-prefix.ts)

- DeepSeek Harness `47f943859b` 的 `spawnSubprocess()` 提供显式 argv、双管道数据监听、取消监听清理和 `close` 收尾。此处提取对应路径，适配为固定环境、无 spill 的直接子进程和脱敏失败结果。上游 Windows 路径以直接进程状态作为可观测边界，完整包另依赖 Cordis、node-pty 和平台 helper。[spawn.ts](../../../../../../deepseek-harness/packages/subprocess/subprocess-local/src/spawn.ts#L326)
- DeepSeek 的 `TextRetainer` 提供 UTF-8 截断边界及精确省略计数。此处提取前缀模式，使用定长缓冲复制保留片段，避免 `subarray` 持有输入块的背衬存储。保留 MIT 许可并记录文件哈希。[TextRetainer](../../../../../../deepseek-harness/packages/util/output-retention/src/index.ts#L247) · [复用记录](../../../vendor/deepseek-harness/UPSTREAM.json)
- Codex `67f0994b53` 在取消单次执行时终止已登记的原句柄并等待原执行收尾。Windows 的 Rust/Win32 管道后端使用 Job Object，也记录了启动到分配 Job 的竞态。这里采用相同的生命周期边界，通过当前 Bun 子进程句柄和 Boot 所有权实现。[单次执行](../../../../../../codex/codex-rs/core/src/unified_exec/oneshot.rs#L41) · [Windows 管道](../../../../../../codex/codex-rs/utils/pty/src/pipe.rs#L170)
- Windows Job 后端原样提取 DeepSeek `sandbox-windows-acl/src/spawn.ts` 的命令行转义，沿用其 Windows x64 Job 布局、前置归属和关闭句柄设计。将 `koffi` 和受限令牌启动适配为 Bun FFI 与带白名单和 Job 属性的 `CreateProcessW`，继续使用本包的输出限额。Codex 的成员归属和句柄等待作为行为参考。 [DeepSeek spawn](../../../../../../deepseek-harness/packages/sandbox/sandbox-windows-acl/src/spawn.ts#L26) · [Codex Job](../../../../../../codex/codex-rs/utils/pty/src/win/job.rs#L281) · [复用台账](../../../vendor/deepseek-harness/UPSTREAM.json)
- Windows 写入约束原样提取 DeepSeek `tempWriteSid()`，适配其受限 SID、ACL 合并和撤回。Codex 的 `CreateProcessAsUserW` 与创建时 Job 属性、`NtCreateFile` 目录句柄用作行为参考。 [复用台账](../../../vendor/deepseek-harness/UPSTREAM.json)
- LPAC 沿用已提取的 DeepSeek 命令行转义及现有 Job、句柄 DACL 和 NTFS 打开。将 Chromium 的临时包注册、LPAC 属性、`registryRead` SID 派生和访问检查适配到 Bun FFI。Codex 的 Rust 进程属性生命周期与按账户配置 WFP、DeepSeek 的 `WRITE_RESTRICTED` 边界用于行为参考。 [复用台账](../../../vendor/deepseek-harness/UPSTREAM.json)

## 验证与变更记录

- 2026-12-05 进程输出与工作区预览借用同一份已提取的 DeepSeek UTF-8 前缀函数。进程保留定长缓冲和实际省略字节计数。 [复用函数](../core-api/src/text/utf8-prefix.ts)

- 2026-11-29 接入受管固定命令和单次退出观察。本地后端用真实进程验证两路大输出、UTF-8、argv、环境、非零退出、启动失败、超时、运行中撤销和容量回收。静态与 Cordis 使用真实 Executor 和 SQLite，验证核销先于派发、越权和隔离拒绝、Turn 取消与限时 shutdown 重试。[本地测试](tests/local.test.ts) · [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts)
- 2026-11-29 接入共享 Sandbox 租约。双装配验收确认 `required` 零启动，原进程完成后在途租约仍可独立阻止 Boot 释放插件和 SQLite。 [验收用例](../storage/tests/integration/subprocess-sqlite.test.ts)
- 2026-12-03 支持单轮 ACP 的双向受管管道。实际子进程证明取消通知、stdin EOF、进程退出和 Turn 结算的独立边界。 [ACP 双装配](../storage/tests/integration/acp-driver-sqlite.test.ts)
- 2026-12-05 新增 Windows x64 单次命令 Job 后端。实测三代进程、根先退出、取消、Host 硬退出、Job 归属失败零启动及独立 Bun exe。静态和 Cordis 验证真实撤权、`required` 零启动、限时 shutdown 与 SQLite owner 交接。 [Windows 专项](tests/windows-job.test.ts) · [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts)
- 2026-12-05 Windows 单轮 ACP 可通过原 Job 使用双向 stdio。真实进程验证阻塞写入取消、输出背压和同一退出证据。 [Job stdio 专项](tests/windows-job-stdio.test.ts) · [ACP 双装配](../storage/tests/integration/acp-driver-sqlite.test.ts)
- 2026-12-05 单次命令可使用 NTFS 工作区写入约束。真实进程对照同一固定命令在普通及受限令牌下的写入结果，并覆盖关闭、失败回收与重解析路径拒绝。 [Windows 专项](tests/windows-job-write-restricted.test.ts) · [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts)
- 2026-12-05 NTFS 工作区的盘符解析、目录句柄打开和 NTFS 核验移入 Sandbox 的共用 Win32 实现，由命令写入和原生文件读取共同使用。 [共用打开实现](../sandbox/src/backends/windows-no-reparse.ts)
- 2026-12-09 新增可信 Host 可显式选择的 Windows x64 LPAC 固定命令后端。5 项真实 Windows 测试覆盖回环 TCP 拒绝、恢复前校验失败的句柄清理、撤权后注销身份和还原 ACL、硬链接拒绝和创建失败清理。6 项真实 SQLite 双装配测试覆盖一次原派发、限时停机和 writer 交接，以及 `required` 零启动。 [Windows LPAC 专项](tests/windows-job-appcontainer.test.ts) · [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts)
- 2026-12-09 LPAC 增加单个固定只读输入。Windows 专项验证输入未获授时也会被拒绝，并覆盖读取对照、链接和别名拒绝、执行中重命名受限、撤权与创建失败后的原 ACL 和句柄收尾。静态与 Cordis 继续验证单次派发、`required` 零启动和 writer 交接。 [Windows LPAC 专项](tests/windows-job-appcontainer.test.ts) · [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts)
- 2026-12-09 LPAC 支持一个固定可写输出。实际 `CreateFileW` 与 `WriteFile` 验证普通 Job 的阳性对照、空输出的实际字节和未授予文件的写入拒绝。另核对原 DACL 与完整性标签恢复。静态和 Cordis 都通过真实 SQLite 与编译产物验收。 [Windows LPAC 专项](tests/windows-job-appcontainer.test.ts) · [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)
- 2026-12-09 LPAC 通过原 Job 单进程上限禁止根进程直接创建子进程。专项验证普通 Job 的阳性对照、Windows 原生配额拒绝，以及上限失配时挂起根进程收尾。静态与 Cordis 核对原派发及资源释放。 [Windows LPAC 专项](tests/windows-job-appcontainer.test.ts) · [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts)
- 2026-12-09 LPAC 联合探针在一次执行中完成授权文件读写及三类拒绝。静态和 Cordis 核对原工具唯一派发与 SQLite writer 释放，编译产物复跑普通 Job 和 LPAC 对照。 [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)
- 2026-12-09 用独立 WSL2 TCP 对端实测非回环 IPv4 出站拒绝。静态和 Cordis 的 LPAC 均返回 `EACCES`，对端只收到前后普通 Job 对照，并在 EOF 后退出。 [独立对端验收](../storage/tests/acceptance/verify-windows-lpac-outbound.ts)
- 2026-12-09 用同一 WSL2 专项实测非回环 IPv4 UDP。两种 LPAC 在创建 UDP 套接字时返回 `WSAEACCES`（10013），来宾只记录四个普通 Job 报文。 [UDP 探针](tests/fixtures/windows-lpac-probe.ts) · [独立对端验收](../storage/tests/acceptance/verify-windows-lpac-outbound.ts)
- 2026-12-09 实测 IPv6 回环 TCP 权限拒绝。固定命令在普通 Job 下前后收到 `[::1]` 回执，监听器只记录两次 `::1` 请求。 [Windows LPAC 专项](tests/windows-job-appcontainer.test.ts) · [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts)
- 2026-12-09 实测 IPv6 回环 UDP 套接字创建被拒绝。静态和 Cordis 验证原命令派发一次、零 LPAC 报文及 SQLite writer 释放。 [Windows LPAC 专项](tests/windows-job-appcontainer.test.ts) · [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts)
- 2026-12-09 静态和 Cordis 固定 LPAC 命令连接独立 WSL2 来宾的非回环 IPv6 TCP 时均返回 `EACCES`。对端只接纳四次普通 Job 连接，并在 EOF 后退出。 [独立对端验收](../storage/tests/acceptance/verify-windows-lpac-outbound.ts)
- 2026-12-09 实测固定 LPAC 命令尝试向独立 WSL2 来宾发送非回环 IPv6 UDP 时，套接字创建返回 `WSAEACCES`。静态和 Cordis 的普通 Job 各完成两次带作用域回显。 [独立对端验收](../storage/tests/acceptance/verify-windows-lpac-outbound.ts)
- 2026-12-10 实测 `127.0.0.1` 的 LPAC 固定命令 UDP 套接字创建被拒绝。两种 C6 编译产物各通过普通 Job 前后对照，真实 SQLite 双装配通过一次派发与 writer 释放核对。 [Windows 专项](tests/windows-job-appcontainer.test.ts) · [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts)
- 2026-12-10 实测固定 LPAC 命令尝试建立 IPv4 回环 TCP 监听时，Windows 拒绝创建套接字。静态与 Cordis 经原工具账本核对唯一派发及 writer 释放，编译验收核对普通 Job 的端口复绑。 [Windows 专项](tests/windows-job-appcontainer.test.ts) · [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts)
- 2026-12-10 实测固定 LPAC 命令尝试建立 IPv6 回环 TCP 监听时，Windows 拒绝创建套接字。静态与 Cordis 复验原工具一次派发、writer 释放及普通 Job 前后可复绑 `[::1]` 的原端口。 [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)
- 2026-12-10 实测固定 LPAC 命令尝试绑定 IPv4 回环 UDP 端点时，Windows 拒绝创建套接字。两种装配核对普通 Job 的绑定及端口复绑、原工具一次派发和 SQLite writer 释放。 [Windows 专项](tests/windows-job-appcontainer.test.ts) · [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)
- 2026-12-10 实测固定 LPAC 命令尝试绑定 `[::1]` 的 UDP 端点时，Windows 拒绝创建套接字。两种编译产物核对普通 Job 的 IPv6 UDP 端口复绑，真实 SQLite 双装配核对原工具一次派发及 writer 释放。 [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)
- 2026-12-10 实测 Windows 拒绝固定 LPAC 命令打开 IPv4 ICMP Echo 句柄。静态和 Cordis 各核对前后普通 Job 的回环载荷，以及原接纳回执、一次派发和 SQLite writer 释放。 [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)
- 2026-12-10 实测 Windows 拒绝固定 LPAC 命令打开 IPv6 ICMP Echo 句柄。两种编译产物各核对 `::1` 前后回执，真实 SQLite 双装配核对原接纳回执、一次派发和 writer 释放。 [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)
- 2026-12-10 实测 Windows 拒绝固定 LPAC 命令按名称打开未获授的本机命名管道。普通 Job 对照核对原 PID 和载荷，真实 SQLite 双装配核对零 LPAC 连接、原接纳回执、一次派发和 writer 释放。 [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)
- 2026-12-10 实测 Windows 拒绝固定 LPAC 命令连接本机 `AF_UNIX` 流套接字。普通 Job 对照核对前后随机载荷，真实 SQLite 双装配核对零 LPAC 连接、原接纳回执、一次派发和 writer 释放。 [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)
- 2026-12-10 实测 Windows 拒绝固定 LPAC 命令打开未授权的本机会话命名共享内存。普通 Job 核对同一映射中的前后载荷和最终对象释放，真实 SQLite 双装配核对原接纳回执、一次派发和 writer 释放。 [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)
- 2026-12-10 实测 Windows 拒绝固定 LPAC 命令取得实际测试父进程的 `PROCESS_VM_READ` 句柄。普通 Job 对照核对同一父 PID 和句柄关闭，真实 SQLite 双装配核对原接纳回执、一次派发和 writer 释放。 [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)
- 2026-12-10 将测试父进程的 `PROCESS_DUP_HANDLE` 单权限请求接入同一探针。普通 Job 前后均可取得并关闭句柄，LPAC 收到错误 5。静态与 Cordis 核对实际父 PID、`0x0040`、原接纳回执、一次派发和 SQLite writer 释放。 [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)
- 2026-12-11 将测试父进程的 `PROCESS_VM_WRITE` 单权限请求接入同一探针。普通 Job 前后均可取得并关闭句柄，LPAC 收到错误 5。静态与 Cordis 核对实际父 PID、`0x0020`、原接纳回执、一次派发和 SQLite writer 释放。 [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)
- 2026-12-14 将测试父进程的 `PROCESS_VM_OPERATION`（`0x0008`）接入同一探针。普通 Job 前后均取得并关闭句柄，LPAC 收到错误 5。静态与 Cordis 核对实际父 PID、单项掩码、原接纳回执、一次派发和 SQLite writer 释放。 [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)
- 2026-12-14 将测试父进程的 `PROCESS_TERMINATE`（`0x0001`）接入同一探针。前后普通 Job 取得并立即关闭句柄，LPAC 收到错误 5。静态与 Cordis 核对实际父 PID、单项掩码、原接纳回执、一次派发和 SQLite writer 释放。 [SQLite 双装配](../storage/tests/integration/subprocess-sqlite.test.ts) · [编译验收](../storage/tests/acceptance/verify-host.ts)
