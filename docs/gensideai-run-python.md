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

返回字段为 `status`、`exitCode`、`standardOutput`、`standardError`、`errorMessage`、`stdoutTruncated`、`stderrTruncated` 和 `isError`。仅 `status == "exited"` 且 `exitCode == 0` 表示成功；Python 异常保留 traceback 和非零退出码。未启动进程时没有 `exitCode`。

默认执行超时 5 分钟，最长 10 分钟；每路输出保留前 64 KiB，其余部分继续排空并标记截断。任务取消、传输错误或查询失败时，工具请求终止对应执行；浏览器端同时清理派生进程。每个 CDP 会话最多保留 8 次正在运行或尚未读取结果的执行；读取最终结果会释放记录。

执行前会重新检查技能仍启用、已加载，且脚本是真实存在的 `.py` 文件。脚本及工作目录不得通过绝对路径或 `..` 逃出技能目录。浏览器端再次验证规范路径，并将 CDP 的技能根目录绑定至浏览器安装目录下的 `.skills/<技能名>`，核对 `SKILL.md` 和停用标记；直接调用 CDP 也不能将任意目录声明成技能目录。

脚本在独立 Windows Low Privilege AppContainer（LPAC）进程中运行；每次执行使用新的身份。业务文件的读写权限仅授予该技能目录；内置解释器和依赖目录只有读/执行权限，系统运行库保留 Windows 所需的读取权限。`open()`、`os.open()`、原生扩展、`ctypes` 及派生进程均受操作系统权限检查约束。仅注册临时身份，不创建或授权 AppContainer 默认私有存储，避免增加技能目录之外的数据目录。只读聊天模式不注册此工具。

配置权限前逐项检查技能目录，遇到符号链接、目录联接、其他重解析点或文件硬链接会拒绝启动；每个技能目录最多处理 10000 个文件和目录项。目录配置为低完整性工作目录，并为本次 AppContainer 临时授予访问权限；结束后撤销该身份的权限并删除其配置。配置失败时返回启动失败，不会降级为普通进程。安装器为 `python_runtime` 预设专用只读权限，以支持普通用户运行系统级安装。

Python 进程使用 LPAC 的网络限制，标准输入读取立即得到 EOF。

调用链为：

```text
内置智能体 run_python
  → 现有 CDP WebSocket
  → Python.start / Python.getResult / Python.terminate
  → browseros::PythonProcess
  → base::LaunchProcess()
  → <浏览器 EXE 目录>/python_runtime/python.exe
```

CDP 的 Python 域在 GensideAI Windows x64 传统模式下向可信、允许读取本地文件的浏览器级会话注册。断开该会话会销毁运行器并终止其进程。启动和查询均立即响应，脚本在后台线程执行，执行期限独立于 CDP 单次请求的 60 秒超时。

主要源码：

- `apps/server/src/tools/python/run-python.ts`：参数、技能路径校验、查询和取消。
- `apps/server/src/agent/skill-tools.ts`：`load_skill` 与 `run_python` 注册和加载状态。
- `chrome/browser/devtools/protocol/python_handler.*`：会话内执行及结果管理。
- `chrome/browser/browseros/python/python_protocol.pdl`：CDP 接口。
- `chrome/browser/browseros/python/python_process.*`：内置解释器定位和独立进程执行，见 [Python 进程模块](gensideai-python-process.md)。
- `chrome/browser/browseros/python/python_sandbox_win.*`：LPAC 身份、目录权限及清理。

前两个路径相对于 `packages/browseros-agent/`；Chromium 改动保存于 `packages/browseros/chromium_patches/`。

## 验证

服务端使用 `apps/server/tests/tools/python/run-python.test.ts` 校验脚本路径、参数、结果与取消。Chromium 的 `python_process_unittests` 使用随包解释器检查 LPAC 文件权限、Unicode 输出、进程超时和终止。`python_handler_unittests` 检查浏览器级 CDP 的执行、结果和终止。
