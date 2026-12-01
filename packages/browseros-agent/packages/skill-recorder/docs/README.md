<!-- 当前版本用于本地功能开发，并准备作为 AI 浏览器子模块接入。 -->
# 技能记录器

记录一次屏幕操作，将其分析为任务意图和有序步骤，再生成通用代理可以加载的 `SKILL.md`。

当前项目已移除独立桌面安装包、便携版、整机源码安装程序和快捷方式创建流程。AI 浏览器已接管窗口入口、模型配置和技能保存目录；开发阶段仍使用 Electron 采集外壳，录制数据路径和最终分发后续由宿主统一。

## 当前功能

1. **录制操作。** 保存屏幕视频、同步截图、窗口切换、浏览器网址、剪贴板线索，以及可选的本次录制专用终端。
2. **本地处理。** 整理时间线，执行截图处理和中英文 OCR 敏感信息检测。
3. **分析录制。** 使用配置的模型服务重建任务意图与步骤，支持用户修改和自然语言反馈。
4. **生成通用技能。** 将已确认分析泛化为可编辑计划，审阅最终文件并确认后，直接保存到浏览器的 `.skills` 技能库。

目前只输出 `SKILL.md`，不创建独立脚本文件，不自动执行生成的技能。技能中的工具和命令需要由最终加载它的代理提供。

<p align="center">
  <img src="images/recorder.png" alt="录制窗口示意图" width="420">
  &nbsp;&nbsp;
  <img src="images/library.png" alt="会话库示意图" width="520">
</p>

文档中的截图为界面示意，具体文案和功能以当前运行版本为准。

## 准备开发环境

需要 Node.js `>=24.19.0 <25`、npm `>=11.17.0`。在项目根目录执行：

```powershell
npm run check:lockfile
npm ci --ignore-scripts=false --dangerously-allow-all-scripts=false --strict-allow-scripts
npm run electron:install-reviewed
npm run compliance:licenses
npm run build
npm start
```

已经准备好环境时，直接执行 `npm start`；修改代码后先执行 `npm run build`。开发模式使用：

```powershell
npm run dev
```

`npm run build` 编译到 `dist/` 和 `dist-electron/`，不生成独立安装包。`electron:install-reviewed` 只准备开发用 Electron 运行时，当前启动器会校验它的版本与哈希。

首次准备、更新依赖和故障排查见 [INSTALL.md](INSTALL.md)。不再通过上游发布页面的安装命令准备本项目。

## 配置模型

模型配置统一由 AI 浏览器管理。请在浏览器中配置并选择模型，再从“技能录制”入口打开记录器。记录器通过私有父子进程通道读取浏览器当前模型，不再读取自身的 `ai-config.json`，也不复制或保存浏览器密钥。

使用 OpenAI 兼容 Chat Completions 接口，不限定模型服务商。模型需要支持工具调用，完整截图分析还需要图像理解能力；无需 GitHub 登录或 Copilot CLI。

界面显示配置来源、模型名称、服务主机和同步状态。浏览器切换或修改模型后，下一次分析或技能生成会读取新配置；窗口重新获得焦点或点击“同步浏览器模型”可刷新显示。同步成功不代表联网或模型能力已验证。已审阅技能的导出使用原始内容，不重新请求模型。

## 录制与技能生成

```text
开始录制 → 完成操作 → 停止录制
    → 分析 → 审阅并修改意图和步骤
    → 创建技能 → 修改技能计划
    → 审阅 SKILL.md → 保存到浏览器技能库
```

录制快捷键为 Windows 的 `Ctrl+Shift+R`、macOS 的 `⌘⇧R`。实际录制依赖系统权限、桌面环境和可用采集能力，Windows 说明见 [WINDOWS-VALIDATION.md](WINDOWS-VALIDATION.md)。

预览显示完整 YAML 文件头和 Markdown 正文，准备预览不写入技能文件。关闭弹窗会保留预览，修改计划会使旧预览失效。点击“保存到浏览器技能库”时，尚未生成预览则先打开审阅页，确认后才写入文件，不再弹出文件夹选择框。

保存目录由浏览器服务的技能注册表决定，安装版通常是 `<浏览器安装目录>/.skills/<技能名称>/SKILL.md`；开发环境以浏览器技能设置中显示的目录为准。同名技能会创建 `名称-2`、`名称-3` 等目录，不覆盖原技能。同一预览的通信重试复用保存结果。保存成功后显示实际路径，并可在文件夹中定位。

返回浏览器技能设置页时会刷新列表，同时保留原有自动轮询。新技能默认启用，下次任务开始时可用；已有任务不会中途切换技能上下文。旧的导出记录仍保留原路径，不自动搬移。

## 数据与模型请求

录制、存储、截图处理和 OCR 在本机执行。分析时会按需向配置的模型服务发送事件时间线、截图及长度受限的终端输出摘录。技能规划和生成同样使用该模型服务。

旁白录音和本地语音转写已移除，应用不再申请麦克风权限或下载 Whisper 模型。旧录制中的音频、转写文件及已有模型缓存保留在原位置，后续分析不再读取这些旁白文件。旧分析结果仍可打开；若需按当前证据重新生成，请重新分析。

保护功能会扫描和遮蔽部分敏感内容，但不能保证覆盖全部情况。录制前应检查屏幕、剪贴板和终端中是否包含密码、密钥或其他不应发送的数据。

- 模型配置：由 AI 浏览器保存和管理，记录器只在内存中使用；旧 `ai-config.json` 不再参与运行。
- 运行、构建、测试和验证日志：项目 `log/`。
- Windows 默认录制目录：`%APPDATA%\skill-recorder\sessions/`，保护开关保存在用户数据目录。
- 中英文 OCR 模型：随项目保存在 `electron/assets/tessdata/`，构建时复制到 `dist-electron/assets/tessdata/`，运行时不联网下载。
- 技能保存：浏览器当前管理的 `.skills/<技能名称>/SKILL.md`，录制会话中的 `skill.json` 同时记录实际路径及浏览器保存标记。

应用启动后自动创建运行日志。录制专用终端只捕获本次打开的终端，不监视已有终端，也不修改 Shell 配置。

## 测试与验证

```powershell
npm test
npm run test:ai
npm run typecheck:evals
```

测试文件统一在 `tests/`，普通测试不请求真实模型。缺少浏览器配置通道的独立模型验证命令已移除；真实功能验收请从浏览器的“技能录制”入口打开记录器，完成分析、方案审阅和保存流程。

质量评估入口为 `npm run eval`、`npm run eval:terminal` 和 `npm run eval:skill`。这些评估使用真实模型，需要宿主提供配置 IPC 通道，当前独立终端启动器尚未接通。使用方式见 [评估说明](evals.md)。

## 目录与接入说明

- [项目目录结构说明.md](项目目录结构说明.md)：当前模块、测试、数据和日志的位置。
- [ai.md](ai.md)：模型协议、会话执行、工具调用和验证边界。
- [sensitive.md](sensitive.md)：中国隐私规则、敏感信息检测与遮蔽。
- [ocr-models.md](ocr-models.md)：离线 OCR 资源、校验和分发说明。
- [testing.md](testing.md)：测试分类和新增测试约定。
- [evals.md](evals.md)：评估场景、评分规则与运行限制。
- [RELEASING.md](RELEASING.md)：模块版本管理与 AI 浏览器宿主交付约定。
- [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)：第三方依赖及材料说明。

GensideAI 的 `apps/app` 已提供“首页 → 技能录制 → 设置”导航。进入“技能录制”页面后，通过本地服务的 `POST /skill-recorder/launch` 打开现有录制器窗口；再次打开会通过私有进程通道显示已有窗口。该入口只接受可信的本地应用请求，不接收启动命令或任意程序路径。

录制网页时，Alt+1 标记列表，Alt+2 标记详情。只标记列表时，回放输出列名和当前列表记录；只标记详情时，回放指定路径并输出会计处结构的详情 JSON；两个键都使用时，请在列表标记后打开一条示例记录，再标记详情，供回放逐条采集。普通网页表单会按会计处外层结构保存可见字段和表格。采集发生在回放时。

有标记的技能包包含 `SKILL.md`、`scripts/replay.py` 和 `scripts/replay.json`。录制期间没有标记的技能只保存 `SKILL.md`。智能体先调用 `load_skill`，再调用 `run_recorded_replay`。回放需要的输入值由用户保存在技能目录的 `inputs.json`，键名与技能说明里的 `input_1`、`input_2` 对应。也可以使用客户端自带 Python 手动运行 `scripts/replay.py`，结果和日志保存在技能目录的 `runs` 中。

开发时需先构建本包，再运行包含新路由的 `apps/server`，并重新加载 `apps/app/dist/chrome-mv3-dev` 扩展。窗口启动日志位于本包 `log/browser-launch-*.log`，接口等待录制页面加载成功后才返回。进入页面仅打开窗口，实际开始录制仍由用户在录制器中确认。

当前已接通原有窗口启动和浏览器模型配置读取，仍保留 Electron 主进程与采集实现。浏览器服务使用当前选择的模型；固定 vLLM 部署配置按浏览器聊天的相同优先级生效。未配置、服务断开或选择不受支持的协议时明确报错，不回退到本地文件或其他模型。宿主分发版需要将记录器运行资源放在服务资源目录的 `skill-recorder/` 下；源码开发环境会定位本包目录。

## 许可证与来源

项目采用 [MIT 许可证](../LICENSE)，基于 [microsoft/skill-recorder](https://github.com/microsoft/skill-recorder) 改造。当前本地功能、开发命令和交付范围以本仓库为准。
