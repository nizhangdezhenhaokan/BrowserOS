# 会话级临时凭据

Windows x64 的 GensideAI 内置智能体支持通过扩展中的专用表单输入账号和密码。当前接入内置技能 `trigger-finance-audit` 的六种取数场景；Agent Server 首次启动时自动安装并启用，技能已启用后才提供对应的凭据工具。使用凭据执行任务必须使用未经修改、通过原生 SHA256 校验的内置脚本。普通聊天输入、历史消息、模型调用及后台执行日志均不接收表单中的明文值。

## 用户流程

执行需要登录的财务技能时，智能体先加载技能并调用 `request_credentials`。扩展在当前聊天输入框上方显示“需要账号和密码”卡片，主聊天页和侧栏共用此入口。卡片不显示全屏遮罩、不锁定其他内容，也不自动抢占焦点；用户仍可查看对话。提交后继续执行，点击“取消”或卡片右上角关闭按钮结束本次凭据请求。点击卡片外部不取消请求。等待输入最长十分钟。账号按输入去除首尾空格，密码原样传递。

同一浏览器配置、同一对话、同一技能可以复用已经提交的凭据。不同对话不会共享；切换聊天、关闭侧栏不会写入凭据。删除对话会清除对应凭据。关闭该配置的最后一个浏览器窗口会撤销全部引用，并请求终止尚在执行的凭据脚本；重新打开后需要重新输入。浏览器进程退出或崩溃后，凭据不会恢复。

要求更换账号或重新登录时，智能体以 `replace: true` 再次调用 `request_credentials`；旧凭据立即失效，重新显示空表单。已受理的财务任务仍遵守技能原有的“不自动重试”规则。

## 数据通道

```text
扩展账号密码表单
  → chrome.browserOS.submitTemporaryCredentials（原生 IPC）
  → 浏览器主进程 TemporaryCredentials 内存库

模型 request_credentials
  → 返回 credential_ref（不含账号密码）
模型 run_python（credential_ref + 业务参数）
  → Python.start（对话、上下文、凭据引用、业务 JSON）
  → 原生执行器校验绑定并合并账号密码
  → 匿名管道 stdin → scripts/trigger.py
```

表单使用非受控输入框，不把值加入 React 消息状态；提交、取消、切换对话或卸载时清空输入。关闭浏览器自动补全和表单状态恢复，不调用 Storage、IndexedDB、聊天接口或分析埋点。原生提交 API 跳过扩展 Activity Log 的参数记录。

表单位于扩展页面内。现有浏览器工具的页面管理器默认将 `chrome-extension://` 页面排除在工具页面列表之外。表单也标记为不参与自动采集和输入录制。

内存库按浏览器配置、对话 UUID 和技能绑定，只允许内置扩展提交，不提供明文读取 API。后台 Server 只接收本次浏览器的上下文标识、请求 ID 和凭据引用；这些引用不能在浏览器重启后重新取出凭据。

执行器仅向已绑定的财务入口注入凭据，验证安装目录、业务字段及脚本 SHA256。业务 JSON 仅允许 `scenario`、`cert_no`、`unit_name`，不能覆盖凭据。密码不进入命令行、环境变量或临时文件。脚本获得真实 JSON 参数，依旧受原有 LPAC 文件及网络限制。

标准输出、标准错误和启动错误在浏览器内过滤账号、密码及 JSON 转义形式，之后才返回后台和模型；含凭据的执行若输出截断，整路输出隐藏以防泄露部分值。浏览器托管取数服务在请求校验和入队前登记待过滤值，在内存中对本地日志、异常、远程日志及账号标识做过滤。服务由浏览器 Job Object 管理，退出时一并回收。业务请求的真实登录参数仍交给业务系统完成授权操作。

这些约束针对应用主动写入的会话、配置和日志，不改变操作系统对进程内存的管理方式。既有手动聊天文本和旧日志不会自动清理。

## 技能调用

先 `load_skill({"id":"trigger-finance-audit"})`，再请求凭据：

```json
{"skill_id":"trigger-finance-audit","replace":false}
```

得到 `credential_ref` 后调用 `run_python`，例如：

```json
{
  "skill_id":"trigger-finance-audit",
  "script_path":"scripts/trigger.py",
  "credential_ref":"<request_credentials 返回的 UUID>",
  "input_json":{"scenario":"finance_single","cert_no":"000123"}
}
```

不传 `arguments`，不索取或拼接账号密码。取消、过期或缺少新版原生接口时停止任务，不退回聊天输入明文。现有其他 Python 技能的参数方式保持原样。接入其他需要凭据的技能时，需要增加可信入口、业务参数校验及原生绑定，不能仅修改技能文案授权任意脚本读取凭据。

## 构建和验证

需要同时更新 Chromium、内置 Server、扩展和浏览器托管取数服务。更新 Server 或扩展单侧不能启用此功能。财务脚本被用户修改时，原生校验会拒绝注入，需要恢复与发布版本一致的可信脚本。

原生单元测试：

```powershell
autoninja -C out/Default_browseros_x64 python_process_unittests python_handler_unittests
out/Default_browseros_x64/python_process_unittests.exe --gtest_filter=TemporaryCredentialsTest.*:PythonProcessTest.* --test-launcher-jobs=1
out/Default_browseros_x64/python_handler_unittests.exe --test-launcher-jobs=1
```

智能体测试见 `apps/server/tests/tools/python/temporary-credentials.test.ts`。取数服务的过滤及打包测试：

```powershell
python -m unittest discover -s packages/browseros/resources/collection_service -p '*_test.py' -v
```

使用编译后的浏览器做卡片布局与原生接口集成测试（从 `packages/browseros-agent` 执行，先构建开发版扩展）：

```powershell
bun run --filter @browseros/app build:dev
bun scripts/test-temporary-credentials-browser.ts --browser D:/src/chromium/src/out/Default_browseros_x64/chrome.exe
```

测试使用新建的独立配置和虚构凭据，不调用真实取数接口。

本次验证：Chromium（含调试符号）、Windows Server 与扩展生产构建通过；原生测试 35 项、Server 相关测试 58 项、扩展相关测试 9 项、取数服务测试 8 项，共 110 项通过。另通过真实浏览器的表单、跨对话隔离、更换与取消、关闭最后窗口、重启失效及测试配置明文扫描检查；真实取数服务的离线启动、四队列就绪与退出检查通过。17 个 Chromium 补丁已验证可应用并重建出相同源码。

尚未生成新的浏览器安装包。分发时需要将浏览器原生代码、扩展、Server 和取数服务宿主脚本一并更新。
