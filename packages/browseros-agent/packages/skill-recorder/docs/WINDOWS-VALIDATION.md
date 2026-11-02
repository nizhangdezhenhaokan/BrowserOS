<a id="windows-validation"></a>
# Windows 验证

Skill Recorder 的 Windows 验证目标包括 x64 和 ARM64。记录器原有的独立 GitHub 工作流已移除，架构与运行检查由 AI 浏览器宿主统一组织；本文保留组件要求和人工验证清单。

<a id="architecture-sensitive-components"></a>
## 架构敏感组件

|成分|Windows x64|视窗ARM64|笔记|
|---|---:|---:|---|
|电子43|是的|是的|官方电子档案|
|Koffi / 前台窗口 FFI|是的|是的|预构建的 N-API 包；没有编译器|
|夏普/libvips|是的|是的|`@img/sharp-win32-*` 封装|
|TypeScript、Rolldown、Lightning CSS|是的|是的|两者都存在本机开发包|
|独立 FFmpeg / `ffmpeg-static`|No|No|Chromium 取代了当前所有媒体用途|
|Electron `ffmpeg.dll` 编解码器库|是的|是的|LGPL-2.1+；标准电子元件和注意事项|

`get-windows` 仍然是 macOS/Linux 的可选依赖项。 Windows 使用 Koffi 直接调用 `user32`、`dwmapi` 和 `kernel32`，因此缺少 Windows `get-windows` 预构建不会中断安装或运行时捕获。

<a id="why-native-arm64-installation-now-works"></a>
## 为什么原生 ARM64 安装现在可以工作

之前的安装阻止程序是 `ffmpeg-static`，其安装后脚本没有 Windows ARM64 二进制文件。它已从依赖和构建流程中移除。当前仅保留项目依赖准备、开发调试和模块构建，不再提供整机安装或独立安装包。

屏幕录制仍然使用Chromium的VP8/VP9 `MediaRecorder`。同时，捕获渲染器读取桌面轨道，删除重复的 1 fps 快照，并至少每五秒写入一次心跳。后处理会选择、裁剪这些 JPEG 并删除重复数据，而无需对 WebM 进行解码。

旁白录音和转写已移除，不再依赖 Whisper 或 ONNX Runtime。

<a id="automated-gate"></a>
## 自动门

对于每个 Windows 架构，CI：

1. 安装本机 Node 24 并运行 `npm ci`。
2. 加载 Sharp 和 Koffi。
3. 运行单元测试和生产构建。
4. 生成依赖许可证清单，验证本机依赖可以正常加载。

独立安装包制作与产物架构检查已移除。未来集成 AI 浏览器时，宿主需要按其运行时版本和 CPU 架构处理原生依赖及 [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md) 所列材料。

本地等效项：

```powershell
npm ci
npm test
npm run build
```

请使用与开发运行环境架构匹配的 Node 和 Electron。`npm run build` 只生成可运行代码；它不会生成独立 EXE 安装包。

<a id="manual-windows-arm64-smoke-test"></a>
## 手动Windows ARM64冒烟测试

自动测试无法验证桌面权限或真实的前台应用程序。开发验证或接入浏览器宿主时，请在物理 Windows 11 ARM64 计算机上运行此清单：

1. 确认 `node -p "process.arch"` 和正在运行的 Electron 进程均报告 `arm64`。
2. 开始两分钟的录制，让屏幕静态至少 15 秒，然后在 Win32 应用、设置、浏览器和提升的应用之间切换。
3. 确认 `app.activate` 记录拥有进程（不是设置的 `ApplicationFrameHost.exe`）并且不会在提升的应用程序上崩溃。
4. 确认`video.webm`、`video-frames.json`、`video-frames/`下的周期文件，以及`frames/`下保留的JPEG。
5. 从会话分析中请求裁剪后的帧，并验证精确的裁剪尺寸和可读文本。
6. 检查录制界面不再显示旁白和麦克风控件，启动和分析不触发语音模型下载。
7. 打开旧录制，确认仍可读取事件和分析。无同步截图的旧会话仅根据已有证据分析，不会使用旧旁白。

<a id="known-limitations"></a>
## 已知的限制

- 浏览器 URL 捕获仍使用现有的 Windows PowerShell UI Automation sidecar。核心应用程序/窗口跟踪不依赖于 PowerShell。
- 快照信息受到 1 fps 桌面捕捉速率的限制。要求更高的采样密度无法创建额外的视觉细节。
- 独立系统 FFmpeg 是可选的且仅限遗留；它永远不会被下载、捆绑或用于新录制。 Electron 的标准 LGPL 编解码器 DLL 仍然是 Chromium 运行时的一部分。
