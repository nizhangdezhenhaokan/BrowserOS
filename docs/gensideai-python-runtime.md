# GensideAI 内嵌 Python（Windows x64）

GensideAI 的构建资源包含完整的 Python 3.12.6 Embeddable Package，以及指定目录中已适配的第三方依赖。安装 EXE 时将运行时与依赖一并释放到本地，不需要用户安装 Python，也不需要联网下载或执行 pip。浏览器 C++ 按需执行脚本的接口见[Python 进程模块](gensideai-python-process.md)。

## 资源与构建

- 原始包：`packages/browseros/resources/python_runtime/python-3.12.6-embed-amd64.zip`，来自 `D:\GensideAI\python-3.12.6-embed-amd64.zip`。
- SHA256：`a86a2e28870967745d255cc597d1e4d19ae79e65e927cdc324baa0256202231c`。
- 第三方包来源：`D:\GensideAI\python-3.12.6-embed-amd64\Lib\site-packages`。已保存为 `resources/python_runtime/site-packages.zip`，文件清单、版本和 SHA256 记录在同目录的 `site-packages.json`。快照包含 31 个发行包、2674 个文件；不包含 `__pycache__`、`.pyc/.pyo` 和 `.lock` 等缓存或锁文件。
- `bos_build/config/copy_resources.yaml` 将压缩包和准备脚本复制到 Chromium checkout 的 `chrome/installer/python_runtime/resources/`。
- GN 目标 `//chrome/installer/python_runtime` 校验两个压缩包的 SHA256，解压到构建输出的 `python_runtime/`，配置导入路径，并将第三方包解压到 `Lib/site-packages/`。同时复制可信的技能执行入口 `browseros_python.py`；它为现有 urllib 调用提供取数服务的受控通道适配，浏览器在 LPAC 内执行该入口。浏览器与安装包目标都声明此资源依赖，解释器、入口和全部依赖文件均列入 GN outputs。
- `chrome.release` 将整个运行环境递归放入安装归档的 `Chrome-bin/python_runtime/`，保留包子目录、`.dist-info`、许可证、证书、DLL、`.pyd` 和 Playwright Node 驱动。归档 depfile 跟踪完整目录树；安装器通过支持回滚的工作项将整个目录放到浏览器 EXE 同级。安装、修复和更新均以安装包内的完整资源为准，不访问原始开发目录。
- 安装器从 `chrome.exe` 复制出 `智慧小财神.exe` 供直接启动，并在覆盖安装时尝试清理旧的 `GensideAI.exe`。快捷方式、默认浏览器注册和 Chromium 更新流程仍使用 `chrome.exe`，安装后需保留该文件。

按现有 Windows x64 GensideAI 构建流程执行即可。保留 `resources`、`patches`、`compile` 和安装打包步骤；不要只复制旧安装包。此资源仅由 `browseros` 产品的 Windows x64 GN 目标引用。

安装目录包含下列文件；Embeddable Package 内的其他 DLL、`.pyd`、许可证等也完整保留：

```text
BrowserOS/Application/
├── 智慧小财神.exe
├── chrome.exe
└── python_runtime/
    ├── python.exe
    ├── pythonw.exe
    ├── python312.dll
    ├── python312.zip
    ├── python312._pth
    ├── LICENSE.txt
    └── Lib/
        └── site-packages/
            ├── fastapi/
            ├── uvicorn/
            ├── openai/
            ├── playwright/
            ├── bs4/
            ├── markdownify/
            ├── lxml/
            ├── psycopg2/
            ├── psycopg2_binary.libs/
            └── 其他间接依赖及包元数据
```

`python312._pth` 使用解释器目录下的相对路径：

```text
python312.zip
.
Lib/site-packages
import site
```

运行时保留 `_pth` 隔离机制，不依赖宿主机 `PATH`、`PYTHONHOME`、`PYTHONPATH` 或用户的 site-packages。执行脚本时使用解释器的完整路径。命令行通过自带解释器执行，例如 `python_runtime\python.exe -m uvicorn`、`python_runtime\python.exe -m playwright`。

Playwright 包及其 Node 驱动均来自上述目录；该目录以外的浏览器缓存不在本次快照范围内。验证会启动自带驱动，不会启动或下载额外浏览器。

## 更新预置依赖

修改原始依赖目录后，从 `packages/browseros` 重新生成快照，再按现有构建流程生成安装包：

```powershell
.\.venv\Scripts\python.exe resources/python_runtime/bundle_site_packages.py `
  --source 'D:\GensideAI\python-3.12.6-embed-amd64\Lib\site-packages'
```

此命令同步更新离线 ZIP、文件清单和版本记录。后续构建使用仓库中的快照，不依赖本机原始目录继续存在。

## 验收

PowerShell 中将路径替换为真实安装路径：

```powershell
$gensideHome = 'C:\path\to\GensideAI'
& "$gensideHome\python_runtime\python.exe" --version
& "$gensideHome\python_runtime\python.exe" 'C:\path\to\script.py'
& "$gensideHome\python_runtime\python.exe" -c "import fastapi, uvicorn, openai, playwright, bs4, markdownify, lxml, psycopg2; print('OK')"
```

开发验证（从 `packages/browseros` 执行）：

```powershell
.\.venv\Scripts\python.exe -m unittest bos_build.steps.resources.python_runtime_test
```

测试覆盖两个压缩包的完整性、资源复制、GN 输出清单、重复构建清理、错误压缩包保留旧产物，以及将解释器迁移到含中文和空格的路径后，在空 `PATH` 和无效 Python 环境变量下执行脚本、导入内置扩展和第三方包。功能检查覆盖 FastAPI 本地请求、OpenAI 客户端初始化、HTML/XML 解析、psycopg2 本地扩展和 Playwright 驱动启动，不连接外部 API 或数据库。若存在本机 Chromium checkout，还使用真实安装归档函数验证全部子目录、数据文件和 depfile 输入；可通过 `CHROMIUM_SRC` 指定 checkout。

2026-10-20 本机验证：37 项相关测试通过，`setup` 和 `mini_installer` 构建成功。从新 `chrome.7z` 提取的 2710 个运行时文件与解释器原包及依赖快照逐一匹配，其中包含 2674 个第三方依赖文件、31 个发行包。使用归档中的 Python 3.12.6，在空 `PATH`、无效 Python 环境变量下通过了完整离线功能检查，包括 Playwright 自带 Node 驱动启动、lxml 和 psycopg2 本地扩展加载。最终 EXE 内嵌归档和 setup 资源已与本次构建产物逐字节核对。

新安装包：`D:\src\chromium\src\out\Default_browseros_x64\mini_installer.exe`，未签名。本次未执行覆盖安装；安装后可运行上述命令完成最终验收。
