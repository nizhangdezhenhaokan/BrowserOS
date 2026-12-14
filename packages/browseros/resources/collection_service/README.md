# 浏览器托管取数服务

Windows x64 的 BrowserOS/GensideAI 随安装包提供以下文件，位置均相对浏览器可执行文件：

```text
python_runtime/python.exe
CollectionService/launcher.py
```

传统模式下，浏览器主进程启动后异步执行 Python，传入 `--browser-executable-path` 和当前进程的可执行文件绝对路径。工作目录为 `<浏览器用户数据目录>/CollectionService`，不依赖启动浏览器时的当前目录。BrowserClaw 和其他平台不启动此服务。

Windows Native 模式在 Chromium 启动阶段跳过旧取数服务的管理器。Native Host 就绪或启动失败都不会启动服务、占用 `127.0.0.1:27084` 或创建取数服务日志目录。签名设置页读取旧状态偏好会收到偏好不可用，卡片显示“当前不可用”。 [启动门禁](../../chromium_patches/chrome/browser/chrome_browser_main.cc) · [状态偏好](../../chromium_patches/chrome/browser/extensions/api/browser_os/browser_os_api.cc)

服务正常就绪后，`GET /health` 每 10 分钟请求一次；启动及异常恢复阶段每次检查完成后间隔 2 秒再检查。管理器始终每 2 秒检查一次自己持有的进程句柄，进程退出检测和有限重启不受健康请求间隔影响。所有磁盘、HTTP 和进程操作均在独立工作序列执行。通过 `127.0.0.1:27084` 的监听 PID、`service=unified-data-service`、`protocol_version=1`、`port=27084`、`status=ok` 和四个指定队列的 `accepting_requests=true` 确认就绪。HTTP 使用直连、有限超时和 64 KiB 响应上限。

首次启动最多等待 120 秒；已经就绪的服务出现健康检查失败时，从发现异常开始给予 30 秒恢复窗口，期间仍不健康则停止并重试，恢复就绪后重新按 10 分钟间隔检查。进程退出或创建失败也使用同一重启预算：本次浏览器进程最多重启 3 次，分别等待 2、4、8 秒；成功就绪不会重置预算。缺少文件、身份不符、目录不可写或端口冲突会直接停止尝试。管理器只调用健康检查和关闭接口，不提交、恢复或重放业务任务。

启动前使用排他绑定检查固定端口，启动后核对监听 PID，发现其他进程占用时报告冲突，不接管、不关闭占用者，也不换端口。只有管理器创建的进程进入其私有 Windows Job Object，原子创建时绑定，设置 `KILL_ON_JOB_CLOSE`，句柄不继承给子进程。正常退出先对通过身份和 PID 校验的服务请求 `POST /shutdown?force=true`，短暂等待后关闭 Job 并等待子进程退出；后台清理任务在浏览器关闭期间完成。浏览器异常退出时，操作系统关闭 Job 句柄并回收其中的进程。

传统模式下，启动失败、持续失败或重启耗尽仅更新设置页状态，不阻塞浏览器启动，不弹窗。MCP 设置页“可用技能”下方的“取数服务”卡片每 2 秒读取一次原生管理器发布的内存状态，展示四个队列、PID、重启次数、最近错误和日志位置。这项状态只读，由内存发布，卡片无需请求 `/health`。

## 日志和数据

路径随 `--user-data-dir` 改变，默认位于当前用户的浏览器用户数据目录内：

```text
CollectionService/
  logs/
    collection.log              业务日志，10 MiB 滚动，保留 5 个备份
    bootstrap.log               Python 初始化前的 stdout/stderr
    bootstrap.previous.log      上次启动的初始化输出
    remote/                     原服务的远程日志缓冲
  data/                         业务临时数据及 artifacts
```

业务日志保留 14 天，使用原服务的清理线程；初始化日志每次启动轮换一次。`browseros_host.py` 在完整本地或远程配置加载之后、业务模块导入之前应用宿主路径，保证配置中的日志目录不会覆盖浏览器指定目录。业务日志关闭控制台输出，避免与初始化输出重复写入。安装目录不接收这些可变文件，Python 不写入字节码缓存。

浏览器托管版本在请求校验和入队前将账号密码登记到内存过滤器，本地及远程日志不记录明文账号、密码或作为客户端标识使用的账号，任务通过 `request_id` 关联。过滤值随服务进程退出清除，不写入配置和日志；不会清理既有历史日志。参见 [会话级临时凭据](../../../../docs/gensideai-temporary-credentials.md)。

## 更新服务快照

`service.zip` 是从 `D:\GensideAI\trigger-finance-audit\service` 固定的源码快照。`service.json` 记录 SHA256 和文件清单。只打包 Python 源码及 requirements，不复制本地 `.env`、INI 配置、日志、缓存、业务数据或账号文件；未部署完整的本地配置对时，继续使用服务原有的远程配置逻辑。依赖由现有 `resources/python_runtime` 提供。

更新快照后应重新运行测试，并检查服务的启动和健康协议：

```powershell
python prepare_service.py --source D:\GensideAI\trigger-finance-audit\service --manifest service.json
python -m unittest discover -s . -p '*_test.py' -v
```

GN 的 `chrome/installer/collection_service` 将快照展开到输出目录，并在 `launcher.py` 的业务导入前加入宿主路径钩子；安装器及其 ZIP 分发包均携带整个目录。

原生协议、端口冲突和重启预算测试：

```powershell
autoninja -C out/Default_browseros_x64 collection_service_tests
out/Default_browseros_x64/collection_service_tests.exe
```

## 验证真实 Python 环境

取数服务使用的依赖必须同时存在于内嵌 Python 的 `Lib/site-packages` 和仓库的 `resources/python_runtime/site-packages.zip` 中。只验证 Python 能运行或管理器能够启动假服务，无法发现业务模块导入时的缺包。

`bos_build.steps.resources.python_runtime_test` 现在检查服务 requirements 中所有 Windows 依赖是否进入快照，并用重新展开的内嵌解释器启动真实 `launcher.py`。测试通过本地配置端点提供隔离配置，确认四个队列全部就绪，再调用关闭接口并检查退出码；不调用业务入口、真实配置服务或账号系统。

安装后也可用指定解释器运行相同检查，路径示例：

```powershell
python smoke_test.py `
  --python "$env:LOCALAPPDATA\BrowserOS\Application\python_runtime\python.exe" `
  --service "$env:LOCALAPPDATA\BrowserOS\Application\CollectionService" `
  --browser "$env:LOCALAPPDATA\BrowserOS\Application\GensideAI.exe" `
  --state-dir "$env:LOCALAPPDATA\BrowserOS\User Data\CollectionService\diagnostics\smoke" `
  --offline
```

`--offline` 要求服务目录没有完整的本地配置对。省略该参数将使用服务现有部署配置，可用于区分依赖问题与配置服务连接问题。检查只使用固定端口 27084 的健康及关闭接口；若端口已被占用就退出，不操作占用进程。

## 变更记录

- 2026-12-09 Windows Native 模式停用取数服务自动启动。产品专项在 BrowserOS Agent 工作目录运行 `bun run verify:harness:native:windows <chrome.exe> <签名扩展ID> --collection-service`。专项使用带真实取数服务和内嵌 Python 的同一 Windows x64 构建，以隔离配置验证传统模式的 PID、端口归属与退出回收，以及 Native Host 就绪和启动失败时的零监听、零运行目录和签名状态拒绝。 [验收入口](../../../browseros-agent/packages/harness/storage/tests/acceptance/verify-native-host-product.ts)

Python 包与真实服务回归：

```powershell
uv run python -m unittest bos_build.steps.resources.python_runtime_test -v
```
