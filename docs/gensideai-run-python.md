# 智能体运行技能中的 Python 脚本

Windows x64 的 GensideAI 内置智能体提供 `run_python`。无需选择文件系统工作区；先用 `load_skill` 加载已启用技能，再运行该技能中的脚本。

例如安装目录下有 `.skills/report/SKILL.md` 和 `.skills/report/scripts/main.py`，智能体依次调用：

```json
{"id":"report"}
```

```json
{
  "skill_id": "report",
  "script_path": "scripts/main.py",
  "arguments": ["--input", "中文 文件.csv"],
  "timeout_ms": 300000
}
```

第一个调用使用 `load_skill`，第二个使用 `run_python`。`script_path` 相对于技能目录；`arguments` 逐项传递，保留空字符串、空格和中文，无须添加 Shell 引号。`working_directory` 可指定技能目录中的相对子目录，默认是技能目录。脚本可通过内置解释器的 `Lib/site-packages` 使用已打包依赖。

财务取数技能 `trigger-finance-audit` 使用 [会话级临时凭据](gensideai-temporary-credentials.md)：先调用 `request_credentials` 展示扩展表单，再向 `run_python` 传 `credential_ref` 和 `input_json` 业务参数，不使用命令行传账号密码。浏览器原生执行器通过标准输入向可信脚本注入真实值。

返回字段为 `status`、`exitCode`、`standardOutput`、`standardError`、`errorMessage`、`stdoutTruncated`、`stderrTruncated` 和 `isError`。仅 `status == "exited"` 且 `exitCode == 0` 表示成功；Python 异常保留 traceback 和非零退出码。未启动进程时没有 `exitCode`。

默认执行超时 5 分钟，最长 10 分钟；每路输出保留前 64 KiB，其余部分继续排空并标记截断。任务取消、传输错误或查询失败时，工具请求终止对应执行；浏览器端同时清理派生进程。每个 CDP 会话最多保留 8 次正在运行或尚未读取结果的执行；读取最终结果会释放记录。

执行前会重新检查技能仍启用、已加载，且脚本是真实存在的 `.py` 文件。脚本及工作目录不得通过绝对路径或 `..` 逃出技能目录。浏览器端再次验证规范路径，并将 CDP 的技能根目录绑定至浏览器安装目录下的 `.skills/<技能名>`，核对 `SKILL.md` 和停用标记；直接调用 CDP 也不能将任意目录声明成技能目录。

脚本在独立 Windows Low Privilege AppContainer（LPAC）进程中运行；每次执行使用新的身份。业务文件的读写权限仅授予该技能目录；内置解释器和依赖目录只有读/执行权限，系统运行库保留 Windows 所需的读取权限。`open()`、`os.open()`、原生扩展、`ctypes` 及派生进程均受操作系统权限检查约束。仅注册临时身份，不创建或授权 AppContainer 默认私有存储，避免增加技能目录之外的数据目录。只读聊天模式不注册此工具。

配置权限前逐项检查技能目录，遇到符号链接、目录联接、其他重解析点或文件硬链接会拒绝启动；每个技能目录最多处理 10000 个文件和目录项。目录配置为低完整性工作目录，并为本次 AppContainer 临时授予访问权限；结束后撤销该身份的权限并删除其配置。配置失败时返回启动失败，不会降级为普通进程。安装器为 `python_runtime` 预设专用只读权限，以支持普通用户运行系统级安装。

取数技能访问 `http://127.0.0.1:27084` 时，Python 执行层通过本次执行专用的继承管道交给浏览器转发。现有 `trigger.py` 的标准库 urllib 调用无需修改；通道允许 `GET /health` 及以下六个 `POST` 路径：`/finance-agent/run`、`/finance-agent/single/run`、`/finance-agent/travel/run`、`/finance-agent/travel/single/run`、`/finance-agent/lastpay/run`、`/api/v1/projects/collect`。浏览器原生代码校验方法和完整路径，并固定目标为 IPv4 回环地址的 27084 端口；不接受自定义主机、端口、请求头、查询参数或 `/shutdown`。

通道不使用代理、不跟随重定向、不重试请求；单次请求最长 20 秒，请求体最多 1 MiB，包含响应头的原始响应最多 2 MiB。HTTP 状态码及正文保留 urllib 的读取和 `HTTPError` 语义。超时、断连或响应超限均返回失败，业务是否已受理不确定时仍须遵守技能的“不自动重试”规则。脚本退出、取消、执行超时或浏览器退出都会回收管道及连接。原始 socket、requests 等其他客户端不会获得回环访问权限，LPAC 的文件隔离及网络限制保持生效；兼容适配只针对上述 URL 的 urllib 请求。

调用链为：

```text
内置智能体 run_python
  → 现有 CDP WebSocket
  → Python.start / Python.getResult / Python.terminate
  → browseros::PythonProcess
  → base::LaunchProcess()
  → <浏览器 EXE 目录>/python_runtime/python.exe
```

CDP 的 Python 域仅在 GensideAI Windows x64 上向可信、允许读取本地文件的浏览器级会话注册；断开该会话时会销毁运行器并终止其进程。网页或页面级调试会话不会获得该域。启动和查询均立即响应，脚本执行使用后台线程，不占用浏览器 UI 序列，也不受现有 CDP 单次请求 60 秒超时限制。

主要源码：

- `apps/server/src/tools/python/run-python.ts`：参数、技能路径校验、查询和取消。
- `apps/server/src/agent/skill-tools.ts`：`load_skill` 与 `run_python` 注册和加载状态。
- `chrome/browser/devtools/protocol/python_handler.*`：会话内执行及结果管理。
- `chrome/browser/browseros/python/python_protocol.pdl`：CDP 接口。
- `chrome/browser/browseros/python/python_process.*`：内置解释器定位和独立进程执行，见 [Python 进程模块](gensideai-python-process.md)。
- `chrome/browser/browseros/python/python_sandbox_win.*`：LPAC 身份、目录权限及清理。
- `chrome/browser/browseros/python/python_collection_broker_win.*`：原生通道、接口白名单、请求限额与连接清理。
- `packages/browseros/resources/python_runtime/browseros_python.py`：随解释器打包的可信入口和 urllib 适配；位于技能只读的运行时目录。

前两个路径相对于 `packages/browseros-agent/`；Chromium 改动保存于 `packages/browseros/chromium_patches/`。

## 验证结果

- 智能体侧 24 项测试通过，包含新增的 14 项 `run_python` 测试，以及技能管理、文件系统工具模式测试。
- 7 项 MCP 注册回归测试、8 项补丁和构建配置测试通过；服务端 TypeScript 类型检查和变更文件的 Biome 检查通过。
- 使用 Chromium 工具链构建并运行 `python_process_unittests` 和 `python_handler_unittests`，共 37 项原生测试通过：30 项进程/通道测试、7 项协议测试。覆盖真实原生崩溃、无限循环、目录外 `open`/`os.open`/`CreateFileW`、修改目录外文件权限、运行时只读、默认私有存储、硬链接、目录联接、并发技能隔离、取数服务的受控访问及原始 socket 仍被隔离，以及输出/终止测试。
- 浏览器会话接入和安装器权限配置源码通过 Chromium 编译检查；18 个新增或更新的 Chromium 补丁在独立目录中验证可应用，生成源码与当前 Chromium checkout 一致。

额外运行旧提示词和会话重建测试时，有 20 项提示词测试、4 项会话重建测试失败；使用当前提交中的原始源码分别重跑后，同样失败，属于已有基线问题。

本次完成源码接入和上述验证，尚未重新生成 Chromium 安装包。分发时需要同时重建 Chromium 和内置智能体服务。
