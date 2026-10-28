# GensideAI 内嵌 Python 进程模块

模块位于 Chromium 的 `chrome/browser/browseros/python/`，与现有 `core`、`server` 等浏览器组件同级。安装器目录 `chrome/installer/python_runtime/` 继续负责资源打包；本模块负责由浏览器 C++ 调用方按需执行脚本。

目前接入 GensideAI Windows x64 构建。生产目标 `//chrome/browser/browseros/python` 只依赖 Chromium `base`，没有新进程框架、常驻 Python 服务或全局任务队列。

内置智能体通过 [`run_python`](gensideai-run-python.md) 使用本模块执行技能脚本；CDP 适配器位于 `chrome/browser/devtools/protocol/python_handler.*`。

| 文件 | 用途 |
| --- | --- |
| `python_process.h` | 路径定位、执行参数、完成结果及异步控制接口 |
| `python_process_win.cc` | `base::LaunchProcess()`、`base::Process`、管道和 Windows Job Object 实现 |
| `python_process_unittest.cc` | 使用内置 Python 的真实进程集成测试 |
| `BUILD.gn` | 生产组件及独立测试目标 |

源码通过 `packages/browseros/chromium_patches/` 保存为补丁；`python-process` 已登记在 `.features.yaml`，组件已加入 BrowserOS 主构建组。

## 调用接口

调用方 GN 目标添加：

```gn
deps += [ "//chrome/browser/browseros/python" ]
```

在具有默认任务执行器的所属序列上使用对象，通常是浏览器 UI 序列。对象需要存活至完成回调；可保存为调用方成员：

```cpp
#include "chrome/browser/browseros/python/python_process.h"

// 调用方成员；不要把 runner 作为立即销毁的局部变量。
std::unique_ptr<browseros::PythonProcess> python_process_;

// 开始一次调用。
python_process_ = std::make_unique<browseros::PythonProcess>();
browseros::PythonProcessOptions options;
options.script_path = script_path;  // 已存在脚本的绝对路径。
options.skill_directory = skill_directory;  // 必填，技能目录的绝对路径。
options.arguments = {"--input", "中文 文件.txt"};
options.timeout = base::Seconds(30);
bool accepted = python_process_->Start(
    std::move(options),
    base::BindOnce([](browseros::PythonProcessResult result) {
      // 业务成功条件：status == kExited && exit_code == 0。
      // stdout、stderr 和启动器错误分别位于 standard_output、
      // standard_error、error_message；超时/终止仍保留已捕获输出。
    }));

// 同一所属序列上请求取消；立即返回，随后收到完成结果。
python_process_->Terminate();
```

`Start()` 返回 `false` 表示对象仍有正在执行的调用、完成回调为空或后台任务无法投递；此时不调用回调。被接受的调用会异步完成，包含参数错误和启动失败。完成回调在原所属序列运行，回调内可以再次调用 `Start()` 或销毁对象。每个实例同时管理一次执行，需要并行时由调用方持有多个实例。

## 路径、参数和输出

- `GetBundledPythonExecutablePath()` 返回 `base::DIR_EXE/python_runtime/python.exe`。使用 EXE 所在目录，适用于安装后的版本化 DLL 布局和构建输出目录，不查询宿主机 PATH、注册表或用户 Python。存在性在后台启动任务中校验。
- 脚本路径必须绝对且指向存在的文件。参数为 UTF-8 字符串，逐项经 `base::CommandLine` 转义，支持中文、空格、引号和空参数；不调用 shell，不接受参数中的 NUL 或无效 UTF-8。
- `working_directory` 默认是脚本目录；显式设置时须为已存在目录的绝对路径。
- `skill_directory` 必填。浏览器再次解析规范路径，脚本和工作目录必须位于其中，并且不得与内置 Python 运行时目录重叠。Windows LPAC 在运行期间执行权限隔离：技能业务文件可读写，解释器/依赖及必要系统运行库只读；目录中的重解析点和硬链接会使启动失败。详见 [`run_python` 文件权限说明](gensideai-run-python.md)。
- 运行参数为 `-I -B -u -X utf8 -- <runtime>/browseros_python.py <request-handle> <response-handle> <script> <args...>`，启用隔离、禁止写入字节码缓存、使用无缓冲 UTF-8 文本输出。可信入口安装取数服务的 urllib 适配后，通过 `runpy` 执行技能脚本，保留脚本参数、`__file__`、工作目录和隔离导入路径。stdin 重定向至 NUL，读取立即得到 EOF。
- stdout、stderr 经独立管道持续排空，完成时一次性返回。每路默认保留前 4 MiB，可通过 `max_output_bytes_per_stream` 调整。超出部分丢弃并设置相应 `stdout_truncated` / `stderr_truncated`，避免脚本因管道写满而死锁或耗尽浏览器内存。输出保留原始字节，截断可能处于 UTF-8 字符中间。

`PythonCollectionBroker` 为每次执行创建两条匿名管道，只显式继承子进程使用的两端；可信入口接收后立即关闭句柄的可继承属性。协议采用 4 字节小端长度和 JSON 帧，二进制正文使用 Base64。原生代码仅允许固定目标 `127.0.0.1:27084` 的健康检查和六个任务提交接口，详见[取数访问约束](gensideai-run-python.md)。Python 适配层不是权限边界；即使技能自行伪造帧，原生白名单和限额仍然生效。它不开放本地代理监听端口、不修改 Windows 全局回环豁免，也不授予技能其他文件权限。

管道读写和 HTTP socket 均在执行器现有后台轮询中推进，不阻塞进程退出、取消或截止时间检查。浏览器自行生成 HTTP 请求头并发送一次请求，以 `Connection: close` 定界响应；Python 标准库解析响应状态、Content-Length 和分块编码。目标服务失败只会使该请求失败，不会终止浏览器；任务不会由通道重放。

## 完成状态与生命周期

| `PythonProcessStatus` | 含义 |
| --- | --- |
| `kExited` | 进程已退出；`exit_code == 0` 才表示脚本成功，Python 异常通常为非零退出码并在 stderr 中保留 traceback |
| `kTimedOut` | 达到执行期限，终止脚本并保留已捕获输出 |
| `kTerminated` | 调用方请求终止；排队阶段取消时没有进程退出码 |
| `kInvalidOptions` | 脚本、参数、工作目录或超时无效 |
| `kInterpreterNotFound` | 安装目录缺少自带解释器 |
| `kLaunchFailed` | stdio、Job Object 或 `base::LaunchProcess()` 启动失败 |
| `kIoError` | 输出传输失败；若已观察到退出，仍保留退出码 |

默认执行期限为启动后 5 分钟，必须大于零且不超过 10 分钟；不允许关闭超时。等待和输出收集在 `base::ThreadPool` 的阻塞任务上进行，调用方序列保持响应。超时或终止后最多再等待 5 秒确认进程退出，最终输出排空额外限制为 1 秒，因此清理可能略晚于执行期限。

通过 `base::Process::Terminate()` 终止主 Python 进程，Windows Job Object 的 kill-on-close 语义负责清理派生进程。正常脚本结束时也会清理残留子进程，完成回调不会等待后代关闭所有输出句柄。销毁 `PythonProcess` 会请求终止，且取消完成回调；浏览器退出时操作系统也会关闭 Job Object 句柄并清理其中的进程。

## 验证

使用现有 Chromium checkout：

```powershell
$env:PYTHONUTF8 = '1'
autoninja -C out/Default_browseros_x64 -j 8 python_process_unittests
.\out\Default_browseros_x64\python_process_unittests.exe --test-launcher-jobs=1
```

测试目标显式依赖已有 `//chrome/installer/python_runtime`，直接执行 GensideAI 内置解释器和预置依赖。测试覆盖定位及宿主机隔离、Unicode 路径与输出、参数转义、工作目录、真实第三方包、Python 异常、启动失败、并发拒绝与复用、大量双路输出、输出限额、超时、持续输出时的超时、主动终止、进程树清理、对象销毁和启动前取消。

验证结果：使用 Chromium 工具链构建并运行 30 项进程/通道测试和 7 项协议测试，全部通过。原有沙箱检查覆盖原生崩溃、CPU 无限循环、运行时文件权限、原生文件 API、权限修改、默认私有存储、硬链接、目录联接及并发技能隔离。新增 8 项真实 LPAC 通道测试覆盖四队列健康状态、六个提交入口、伪造管道请求、原始回环 socket 隔离、分块响应、HTTPError、重定向/断连不重放、超大响应、服务卡住及技能不读取管道时的执行截止时间。6 个变更补丁在全新临时仓库中应用后，与编译源码一致；运行时 9 项打包测试通过。

另以现有取数技能的原始 `trigger.py` 在真实 LPAC 执行器中完成兼容验证：`--check` 返回 `service_ready`，向宿主机模拟服务提交一次请求，断连时返回 `submission_unconfirmed` 且不重试。测试仅使用模拟账号和 HTTP 服务；提交测试在技能脚本内部提供内存标准输入，不代表 `Python.start` 新增了 stdin 参数。完整浏览器及安装包尚未重建，需要同时分发新的原生执行器和 `python_runtime/browseros_python.py`。
