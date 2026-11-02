<!-- 说明 Windows 采集机制与验证方法，保留代码标识，并与当前模型接入和开发流程保持一致。 -->
# Windows 事件采集

技能记录器包含 macOS 和 Windows 的平台实现。录制控制器、事件总线、会话存储、采集器管理、采集配置、录制分析和技能构建等公共流程与具体操作系统的差异分开管理。本文介绍 Windows 专用的采集机制、环境要求，以及用于验证真实采集效果的冒烟测试。

## Windows 上各类数据如何采集

| 数据来源 | Windows 采集机制 | 与 macOS 相比 | 所需权限 |
| --- | --- | --- | --- |
| 应用切换 | 通过 Koffi 调用 Win32 的 `user32`、`kernel32` | 功能对应 | 无额外系统授权 |
| 窗口标题 | 通过 Koffi 调用 Win32 的 `user32` | 功能对应，且无需单独授权 | 无额外系统授权 |
| 浏览器网址 | 使用 `powershell.exe` 承载 UI Automation，读取地址栏 | 可用于分析，但不保证与标签页真实网址逐字符一致 | 无额外系统授权 |
| 剪贴板 | Electron 剪贴板接口 | 功能对应 | 无额外系统授权 |
| 屏幕视频与截图 | `desktopCapturer`、Chromium 截图及 Sharp | 功能对应 | 屏幕采集权限 |

补充说明：

- **浏览器网址**由 `electron/collectors/windows-url-provider.ts` 通过 UI Automation 读取地址栏显示值，与 macOS 的 AppleScript 采集器直接获取活动标签页网址的方式不同。显示值足以支持按网站主机划分操作步骤，Windows 实现也支持读取 Firefox。看起来像搜索词的值，例如包含空白或不含点号的文本，会被过滤，避免产生无效事件。
- **窗口标题**在 Windows 上不需要单独申请系统权限，macOS 则需要辅助功能授权。

## 环境要求

1. **本机窗口访问接口。** Koffi 为 `win32-x64` 和 `win32-arm64` 提供预构建的 N-API 包，无需本机编译器。
2. **Windows PowerShell。** 浏览器网址读取器通过系统的 `powershell.exe` 承载 UI Automation。Windows 10、Windows 11 自带 Windows PowerShell 5.1，通常无需另外安装。
3. **模型配置。** 录制分析读取 AI 浏览器当前选择的模型，不读取记录器自身的配置文件，不需要 Copilot CLI 或 GitHub 登录。模型需要支持 OpenAI 兼容 Chat Completions 和工具调用；完整截图分析还需要图像理解能力。配置方式见 [开发环境说明](INSTALL.md#模型配置)。
4. **媒体处理。** 新录制使用 Chromium 录屏、同步截图，不需要单独安装系统媒体处理包。

## 环境检查结果

可以通过 IPC 调用 `doctor()` 获取当前环境报告；录制主界面展示模型配置及相关保护功能的就绪情况。检查 Windows 采集能力时，关注报告中的这些字段：

- **窗口跟踪**：`activeWindow.provider` 应为 `koffi`，且 `activeWindow.ok` 为 `true`，不能是 `missing`。
- **浏览器网址**：`browserUrl.kind` 应为 `uia`，且 `browserUrl.supported` 为 `true`；对应采集来源还需要处于启用状态。
- **模型配置**：`aiModel` 返回本地配置校验结果。校验通过只说明格式有效，不代表网络、密钥权限和模型能力均已验证。

## 真实录制冒烟测试

在 Windows 上执行一次真实录制，核对各类数据是否写入会话的 `events.jsonl` 或对应媒体文件。测试前确认所需采集来源已启用；当前环境检查使用完整采集配置 `FULL_CAPTURE`。

1. **开始录制。** 点击录制窗口的开始按钮，或按 `Ctrl+Shift+R`。
2. **应用切换与窗口标题。** 使用 Alt-Tab 在两个应用之间切换，例如 Edge 和记事本。应产生带有正确 `owner.name` 的 `app.activate` 事件；标题变化时应产生 `app.title-change` 事件。
3. **浏览器网址。** 在 Edge 或 Chrome 中访问两个不同网站，确认产生包含地址栏网址和 `host` 的 `browser.url` 事件，也应测试 Firefox。输入未完成的网址或搜索词时，不应产生虚假的网址事件。
4. **剪贴板。** 复制一段文本，确认产生包含文本预览和哈希值的 `clipboard.change` 事件。
5. **视频与截图。** 确认生成 `video.webm`、`video-frames.json`、`video-frames/` 下的同步截图，以及 `frames/` 下保留的关键帧。
6. **录制控制条。** 确认悬浮条保持在活动应用上方，放弃录制的确认区域在固定控制条上方展开；拖动后按钮仍可点击。在 Windows 支持窗口采集保护的情况下，控制条不应出现在录制画面中。取消放弃操作应继续同一次录制，确认放弃后不应保留该次会话。
8. **停止与分析。** 停止后，录制应出现在会话库中，并显示已录制状态，对应状态值为 `recorded`。分析后应得到连贯的任务意图和有序步骤。

某类数据没有产生时，先检查 `doctor()` 对应的采集能力和来源状态，再查看主进程日志中有关网址采集不可用、采集能力降低等诊断信息。运行日志统一位于项目 `log/`。

## 浏览器宿主接入与原生依赖

本项目已移除独立桌面打包和整机源码安装流程。当前 Windows CI 在 x64、ARM64 环境准备项目依赖和已校验的 Electron，验证原生依赖加载、测试及模块构建。

接入 AI 浏览器时，宿主需要处理 Koffi、Sharp/libvips 等依赖，并包含仍在使用的隐藏采集页面、预加载文件和 OCR 运行资源。原生依赖应与宿主实际运行时及 CPU 架构匹配。

OCR 中英文语言数据已内置在 `electron/assets/tessdata/`，构建时复制到 `dist-electron/assets/tessdata/`，运行时不下载。整合到浏览器时，应随子模块分发该目录及 Tesseract 本地依赖；资源位置也可通过 `modelDirectory` 或 `SKILL_RECORDER_OCR_DATA_DIR` 显式指定。旁白录音及 Whisper 转写已移除，旧音频文件保留但不参与分析。

## 已知限制

- 浏览器网址是尽力读取的地址栏显示文本，不保证等于活动标签页的精确网址。
- 录制终端只捕获从技能记录器悬浮控制条打开的专用终端会话。Windows 使用 ConPTY，不监听已有的 PowerShell、Windows Terminal 或 `cmd.exe` 窗口。原设计讨论见上游问题 #5。
- 两个平台目前都没有实现通过 UI Automation 获取焦点、调用和数值变化等语义化界面事件的完整采集能力。
- 当前截图提取器读取录制时同步保存的图片，不调用独立 FFmpeg。旧录制如果没有同步截图数据，不能依赖安装系统 FFmpeg 自动补回截图；应根据已有证据进行分析。Electron 运行时自身仍包含标准的 `ffmpeg.dll` 编解码组件。
- Windows 相关逻辑可通过类型检查、对应回归测试及 `evals/scenarios/windows-deploy.ts` 中的 Windows 分析评估场景验证；这些检查不能替代真实桌面录制测试。
