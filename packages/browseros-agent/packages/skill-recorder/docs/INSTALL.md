<!-- 当前只说明开发环境准备，不再提供独立应用安装、快捷方式或卸载脚本。 -->
# 开发环境与本地启动

当前项目准备作为 AI 浏览器子模块接入。独立桌面安装包、便携版、整机源码安装脚本、自动更新入口和快捷方式创建流程均已移除；现阶段保留 Electron 外壳用于开发和功能验证。

## 环境要求

- Node.js：`>=24.19.0 <25`。
- npm：`>=11.17.0`，用于执行项目声明的依赖生命周期脚本策略。
- 使用与本机运行环境架构匹配的 Node 和 Electron。Windows x64、ARM64 及其他平台的验证范围见 [WINDOWS-VALIDATION.md](WINDOWS-VALIDATION.md)。
- 本地启动前需要准备已校验的 Electron 运行时；模型分析需要可访问的 OpenAI 兼容 Chat Completions 服务。

在终端执行 `node --version`、`npm --version` 检查版本。在项目根目录（包含 `package.json` 的目录）执行以下命令。

## 首次准备环境

```powershell
# 检查锁文件来源和依赖安装脚本策略
npm run check:lockfile

# 按锁文件安装依赖，保留项目的脚本审查策略
npm ci --ignore-scripts=false --dangerously-allow-all-scripts=false --strict-allow-scripts

# 下载或准备开发用 Electron，并校验版本和哈希
npm run electron:install-reviewed

# 生成当前依赖的许可证清单
npm run compliance:licenses

# 类型检查并编译代码
npm run build

# 启动已经构建好的开发应用
npm start
```

这组命令同样适用于 macOS 和 Ubuntu 的终端，但本机依赖和系统权限可能不同。macOS 的屏幕录制权限由系统提示；Linux 的采集范围需要在实际桌面环境中验证。

`npm ci` 会重新安装依赖。执行后如果 Electron 校验元数据缺失，请重新执行 `npm run electron:install-reviewed`。该脚本用于准备开发运行时，与独立应用安装程序不同。

## Windows 浏览器发行构建

Windows x64 的 `bun scripts/build/server.ts --target=windows-x64 --no-upload`
现在会一并构建记录器。构建机需安装上述 Node.js 和 npm，并放到 `PATH`。
构建工具与目标运行依赖分开安装，兼容 Linux 上生成 Windows 资源包的发布流程。

构建工具在独立临时目录中使用记录器的 `package-lock.json` 和安装脚本策略，
准备并校验 Electron，生成 `dist`、`dist-electron`，再将生产依赖、离线 OCR
模型和运行时复制到服务器产物的 `resources/skill-recorder`。
该目录随浏览器 Windows 安装包递归分发；用户机器无需 Node.js、npm 或源码。
从浏览器启动时，日志写入浏览器执行目录的 `skill-recorder/log`，不写入安装目录。

## 日常开发与启动

依赖和运行时已准备好时：

```powershell
# 修改代码后重新构建，再启动
npm run build
npm start
```

需要边修改边查看效果时：

```powershell
npm run dev
```

`npm run build` 输出 `dist/` 和 `dist-electron/`，不生成 EXE 或其他独立安装包。`npm start` 使用已经构建的代码，`npm run dev` 启动 Vite 和 Electron 开发窗口。

## 模型配置

请在 AI 浏览器的模型设置中配置并选择模型，然后从“技能录制”入口打开记录器。分析、反馈、技能规划和生成统一读取浏览器当前模型，不再读取记录器项目下的 `ai-config.json`。

配置在浏览器服务端管理，通过私有父子进程通信按需提供给记录器，仅保存在进程内存中。浏览器切换模型、修改地址、认证头或密钥后，下一次 AI 操作会使用新配置。窗口重新获得焦点或点击“同步浏览器模型”可刷新显示。

当前支持 OpenAI 兼容 Chat Completions 协议，不限定模型品牌。模型需要支持工具调用；完整截图分析还需要图像理解能力。浏览器配置的自定义请求头、温度和推理等级会一同传递，兼容服务可以不使用 API Key。浏览器启用固定 vLLM 部署时，与浏览器聊天使用相同的优先级。

浏览器未配置、服务断开、选择智能体或不受支持的原生协议时，记录器会明确报错，不读取旧文件、不静默切换模型。配置同步成功只说明读取和格式校验成功，不代表网络、权限或模型能力已验证。

详细说明见 [AI 接入说明](ai.md)。

## 测试与验证

```powershell
npm test
npm run test:ai
npm run typecheck:evals
```

以上命令不请求真实模型。缺少浏览器配置通道的独立模型验证入口已移除。真实功能验收请从浏览器的“技能录制”入口打开记录器，完成分析、反馈、技能预览和保存；这些操作会使用浏览器选用的模型服务。

测试文件统一在 `tests/`，详见 [测试说明](testing.md)。质量评估工具见 [评估说明](evals.md)。

## 网络和依赖问题

依赖安装不再执行企业账号探测、自动注册表切换或安装恢复。需要镜像时，使用开发环境已批准的 npm 配置，并保留锁文件的版本、完整性信息和脚本策略。遇到下载故障时先检查 npm 日志、代理和可用的包源，不要通过关闭 TLS 校验解决。

Electron 准备工具默认读取固定版本和校验策略。它也支持导入预先取得的官方运行时归档；参数和约束见 `scripts/install-reviewed-electron.mjs`。

## 数据与日志

- 模型 API 配置：由 AI 浏览器统一保存；记录器不再读取自身的 `ai-config.json`。
- 运行、构建、测试和验证日志：项目 `log/`。
- 当前 Windows 环境的录制：默认 `%APPDATA%\skill-recorder\sessions\`。
- 离线 OCR 模型：项目内置在 `electron/assets/tessdata/`，构建后位于 `dist-electron/assets/tessdata/`，包含英语、简体中文及许可证，首次运行无需下载。
- 高级保护开关：仍保存到 `%APPDATA%\skill-recorder\models\advanced-protection.json`；历史 `models/tessdata/` 缓存不再使用，也不会自动删除。
- 宿主自定义资源位置：可向 `SensitiveModelManager` 传入 `modelDirectory`，或通过 `SKILL_RECORDER_OCR_DATA_DIR` 指定语言文件所在的绝对目录。

旁白录音和 Whisper 转写已移除，无需准备语音模型。已有录音、转写和语音模型缓存不会自动删除。
- 技能保存：审阅确认后，由浏览器保存到当前 `.skills/<技能名称>/SKILL.md`；同名时创建新目录，不再选择导出目录。

应用启动时会自动创建带日期和进程 ID 的运行日志。手动保存命令输出也应写入 `log/`，例如 `npm test *> .\log\tests.log`。

## 浏览器集成与依赖材料

当前 AI 浏览器已接管窗口入口和模型配置，数据路径及最终分发仍待宿主统一。当前不应直接删除 `electron/main.ts`、通信桥接或采集实现，需等宿主提供对应能力后替换。

保留 `LICENSE`、[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) 和 `third_party/`。材料工具可生成依赖许可证、Tesseract WebAssembly 组件通知及其他固定材料；最终宿主需要按实际包含的依赖完成自己的分发检查。版本与交付约定见 [RELEASING.md](RELEASING.md)。
