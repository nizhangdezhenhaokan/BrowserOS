# GensideAI 产品化维护手册

适用范围：当前 BrowserOS/Chromium 仓库，重点为 Windows 产品化、扩展前端和增量打包。整理日期：2026-10-19。

所有路径均相对于仓库根目录。本文可直接作为后续开发任务的上下文：先确认要修改的界面，再按路径修改、验证和构建，不做全仓库名称或图标替换。

## 1. 品牌边界：先区分三个界面

| 对象 | 标题或名称 | 图标 |
| --- | --- | --- |
| 浏览器、安装器、首次安装引导、桌面快捷方式 | GensideAI | 绿色 GensideAI |
| AgentUI 整页应用：`app.html#/home`、整页聊天、`#/onboarding/ai` | GensideAI | 绿色 GensideAI |
| 智慧小财神侧边栏、原生工具栏入口 | 智慧小财神 | 机器人 |

AgentUI 和侧边栏属于同一个扩展，但品牌参数独立。扩展 ID 为 `jfpadlgdnohhlkcfimbeogeiajjcafkm`；不能为了更名随意更换扩展公钥或 ID。

页面标题、HTML favicon、扩展 manifest 图标、原生工具栏资源、书签 favicon、Windows EXE/DLL 图标是不同入口，必须分别检查。

## 2. 产品名称与公司信息

| 配置 | 路径 | 维护要点 |
| --- | --- | --- |
| 产品描述 | `packages/browseros/bos_build/products/browseros/product.py` | `display_name`、`artifact_prefix`、`company`、简介与历史名称 |
| 正式版品牌 | `packages/browseros/chromium_files/products/browseros/chrome/app/theme/chromium/BRANDING.release` | 公司全称、简称、产品名及安装器名 |
| 调试版品牌 | 同目录 `BRANDING.debug` | 单独配置，不能默认与正式版相同 |
| Windows 安装标识 | `packages/browseros/chromium_patches/chrome/install_static/chromium_install_modes.h` | 检查安装名称、应用标识等残留 |
| 品牌迁移和增量替换 | `packages/browseros/bos_build/steps/resources/string_replaces.py`、`packages/browseros/bos_build/core/products.py` | 验证旧名称向新名称迁移，不只处理原始 Chromium 名称 |

当前公司全称为“陕西思极科技有限公司”，产品名为 GensideAI。`previous_display_names` 应依据需要支持的真实旧名称维护，避免遗漏历史安装迁移。

Windows 权限弹窗中的“已验证的发布者”来自代码签名证书；修改 `company` 或 BRANDING 不会改变证书主体。`--no-sign` 构建不执行签名。

## 3. 图标源与各入口

### 浏览器产品图标

- 源图：`packages/browseros/bos_build/scripts/icon_generation/source/app_icon.png`。
- 当前视觉目标：主体最大边约占正方形画布的 90%，保持比例、居中及透明背景；90% 指边长占比，不是面积占比。不要每次对上一张成品继续放大，应基于有效主体边界调整。
- 生成脚本：`packages/browseros/bos_build/scripts/icon_generation/generate_icons.py`。
- 产物：`packages/browseros/resources/browseros/icons/`，含各尺寸 PNG、Windows ICO 及其他平台资源。
- 在 `packages/browseros` 目录运行：

```powershell
.\.venv\Scripts\python.exe bos_build/scripts/icon_generation/generate_icons.py --product browseros
```

生成前确认脚本依赖已安装。不要因为修改 BrowserOS 产品图标而顺带覆盖 BrowserClaw 的源图与资源。

### 扩展与页面图标

| 入口 | 文件或配置 |
| --- | --- |
| 扩展机器人图标 | `packages/browseros-agent/apps/app/public/icon/{16,32,48,96,128}.png` |
| manifest 工具栏图标与扩展名称 | `packages/browseros-agent/apps/app/wxt.config.ts`；构建后核对 `manifest.json` |
| AgentUI HTML 标题与 favicon | `packages/browseros-agent/apps/app/entrypoints/app/index.html` |
| AgentUI 绿色 favicon 文件 | `packages/browseros-agent/apps/app/public/gensideai-favicon.ico` |
| 首次安装引导图标 | `packages/browseros-agent/apps/app-onboard/public/icon/` |

`gensideai-favicon.ico` 是独立文件。重新生成产品图标后，需检查并更新它；不能假设生成脚本会同步所有前端副本。

### Chromium 原生入口

以下路径都位于 `packages/browseros/chromium_patches/`，文件内容为补丁：

- `chrome/browser/ui/browser_actions.cc`：智慧小财神入口使用 `IDR_BROWSEROS_AGENT_TOOLBAR`。不要改回 `IDR_PRODUCT_LOGO_16`，否则会随浏览器 Logo 变绿。
- `chrome/app/theme/theme_resources.grd`：注册独立机器人资源。
- 机器人资源源文件位于 `packages/browseros/resources/agent_toolbar/default_{100,200,300}_percent/common/browseros_agent_toolbar.png`，对应 16、32、48 像素。
- `chrome/browser/extensions/extension_url_overrides.cc`：为目标扩展的 `/app.html` 返回绿色产品 favicon。Chromium 原生书签取图会绕过 HTML favicon，不能仅靠修改 `<link rel="icon">` 修复。
- `chrome/app/BUILD.gn`：为 `chrome_dll_resources` 显式声明 `chromium.ico` 输入依赖，确保增量构建刷新原生窗口标题栏图标。

资源复制规则在 `packages/browseros/bos_build/config/copy_resources.yaml`。其中还包含 Windows `setup.ico`、`mini_installer.ico` 的复制规则，安装器图标必须一起检查。

## 4. AgentUI 与侧边栏独立配置

主要前端目录：`packages/browseros-agent/apps/app/`。

| 界面 | 路径与参数 |
| --- | --- |
| AgentUI 首页文案 | `screens/agent-command/AgentCommandHome.tsx` |
| AgentUI 整页聊天 | `screens/newtab/index/NewTabChat.tsx`：传入 GensideAI 名称、绿色图标和输入提示品牌 |
| 智能体初始化页 | `screens/onboarding-ai/OnboardingAiPage.tsx`：标题 GensideAI |
| 侧边栏布局 | `components/layout/ChatLayout.tsx`：保留智慧小财神 |
| 侧边栏入口与主题样式 | `entrypoints/sidepanel/`，重点 `sidepanel.css` |
| 聊天组件与欢迎页 | `screens/sidepanel/index/` |

共享组件通过参数区分品牌，避免把默认机器人直接替换为绿色图标：

- `ChatHeader.tsx`：`fixedBrandName`、`brandIcon`。
- `ChatMessages.tsx`：`assistantName`、`assistantAvatar`。
- `ChatFooter.tsx` → `ChatInput.tsx`：`brandName`。

AgentUI 显式传入 GensideAI 参数，侧边栏沿用智慧小财神默认值。修改后同时检查页面顶部、助手消息头像、欢迎区、输入提示、浏览器标签页和右侧侧边栏。

## 5. 内网化与功能收敛

- 模型配置新增和编辑均只显示 **OpenAI Compatible**。
- `screens/ai-settings/BrowserOsAiPane.tsx` 给两个入口传入 `allowedProviderTypes={['openai-compatible']}`。
- `screens/ai-settings/NewProviderDialog.tsx` 必须对新增和编辑应用同一筛选；不要使用“已有 ID 就显示全部类型”的例外。
- 收窄前端选项不等于后端已删除所有提供商实现，也不要为了界面收敛擅自转换已有配置的类型。
- 云账号与同步、相关遥测、公网更新、Agent Server OTA、外部推广入口已进行移除或禁用；新增功能时检查是否重新引入这些依赖。
- 修改 Agent 自我介绍与能力文案时检查 `packages/browseros-agent/apps/server/src/agent/prompt.ts`，不要宣传未部署的外部服务集成。
- 旧橙色 Chat 是原生侧栏功能，不是另一个普通扩展。其代码已删除；不要通过前端页面加载后临时隐藏按钮来替代原生移除。

内网化必须结合实际网络请求验证，不能仅凭删除入口认定完全离线。Native Harness 目前完成边界审计，参见 [审计文档](harness/00-boundary-audit.md)；旧 Server 仍承担智能体运行职责。

## 6. 源码与补丁的交付规则

1. `packages/browseros/chromium_patches/` 中的 `.cc/.h/.gn/.grd` 是 unified diff，不是可直接编译的源文件。
2. 原生改动要保存为补丁、登记到 `.features.yaml`，再应用至实际 Chromium checkout。只修改本机 `D:\src\chromium\src` 不构成可复现交付。
3. 新增图片还要配置资源复制及资源路径归属，避免被当作未分类修改。
4. 用临时目录验证补丁时，将完整相对路径放在临时目录中，并在仓库外运行 `git apply --no-index`。仓库内的子目录可能导致 Git 跳过路径而仍返回成功。
5. 校验不仅看退出码，还要确认应用后的源码包含实际功能逻辑；例如 favicon 修复必须包含图标返回分支，不能只有头文件引用。
6. Windows 编辑文件时明确使用 UTF-8，避免中文经 PowerShell 管道变成问号，并保留合理的换行格式。

## 7. 调试与增量打包

### 仅修改扩展前端

无需编译 Chromium 或制作安装包。在 `packages/browseros-agent/apps/app` 执行：

```powershell
bun run build:dev
```

在 GensideAI 的 `chrome://extensions` 开启开发者模式，加载 `packages/browseros-agent/apps/app/dist/chrome-mv3-dev`；已加载则重新加载该扩展，刷新 AgentUI 并重新打开侧边栏。

确认调试的是本地目录对应的扩展，而不是旧安装包副本。仅刷新旧扩展页面不会读取工作区源码。需要持续开发时可用 `bun run dev`；Windows 配置关闭自动浏览器启动，需要手动加载开发产物。

### 包含 Chromium 或完整产品资源修改

先提交本次源码改动，并在已配置构建环境的 PowerShell 中执行：

```powershell
cd D:\src\BrowserOS\packages\browseros
$env:WINSPARKLE_ARCHIVE = 'D:\software\WinSparkle-0.9.3.zip'
$sourceSha = (git rev-parse HEAD).Trim()

uv run browseros build `
  --preset release `
  --product browseros `
  --arch x64 `
  --chromium-src 'D:\src\chromium\src' `
  --resource-mode source `
  --source-sha $sourceSha `
  --provision none `
  --no-clean `
  --no-sign `
  --no-upload `
  --skip winsparkle_setup,series_patches
```

这是当前本机增量场景的命令，使用前确认：

- 当前终端已配置 Bun、uv、编译工具链及 `BROWSEROS_AGENT_V2_KEY`；密钥从现有安全配置读取，不写入文档或 Git。
- WinSparkle 已在 checkout 配置好，才可跳过 `winsparkle_setup`。设置压缩包路径本身不会执行安装步骤。
- 上述命令保留 `patches` 步骤，用于同步仓库中的原生功能补丁（包括技能安装目录配置）。应用器会记录补丁内容、Chromium 基线及应用前后的文件校验值；补丁变化且本机文件仍与上次结果一致时自动升级，未变化的文件不重写。首次接管没有记录的 checkout 时，会从本地 Git 历史重建旧补丁结果，完整匹配后才升级；只有补丁上下文匹配、但文件还有额外修改时会停止并提示文件路径。`series_patches` 仍要求此前已完成对应基线补丁同步。
- source 模式可能复用已验证的 prepared resources；确认资源对应最新提交。更新提交后重新获取 `$sourceSha`，不要沿用旧值。
- Windows 技能录制器单独缓存到 `packages/browseros-agent/.cache/skill-recorder/`。首次构建显示 `Skill recorder cache miss`；源码、锁文件、构建脚本、Node/npm 版本及宿主/目标架构不变时显示 `Skill recorder cache hit`，跳过 npm 依赖安装、录制器编译和 Electron 解压，只校验并复制运行资源。其他模块的源码提交不影响这层缓存。
- 录制器缓存会检查完整文件清单及 SHA-256，并继续验证 Electron 运行环境；缓存缺失或损坏时自动重建。失败的构建不会发布缓存。需要强制重建时，可删除该目录后重新运行构建命令。
- `--no-clean` 保留增量产物；此命令会准备源码资源和编译打包，并不是只压缩旧文件。先关闭正在使用构建产物的浏览器进程。

补丁状态存放在 Chromium checkout 旁的 `.browseros-patch-state/<checkout标识>/`，不写入 `out` 或 Git 索引。应用器先验证整批文件再写入；任一文件无法确认时整批保持不变。写入失败会恢复原文件及时间戳；进程中断后下次执行会通过 `pending.json` 恢复，若中断后文件又被修改则保留文件和恢复记录并停止。已记录的补丁从仓库移除时，也会在确认文件未被额外修改后撤销。不要通过删除状态目录来绕过冲突，应先检查报错文件；本地历史不足时无法自动识别未记录的旧版本。

如果一次 source 构建已经完成资源准备和复制，仅在 `patches` 阶段失败，可在修复补丁问题后运行以下命令继续编译打包。此命令复用前次准备的智能体服务、扩展和 Python 资源，适用于源码资源未再改动的当前 checkout；显式模块列表不包含签名或上传。

```powershell
cd D:\src\BrowserOS\packages\browseros
uv run browseros build `
  --modules patches,configure,compile,mini_installer,package_windows `
  --product browseros `
  --arch x64 `
  --chromium-src 'D:\src\chromium\src' `
  --build-type release
```

## 8. 交付前检查

| 检查项 | 期望 |
| --- | --- |
| 首次安装引导、窗口标题栏、桌面及安装器 | GensideAI 名称与绿色图标 |
| AgentUI 首页、聊天和初始化页 | GensideAI 名称与绿色图标 |
| AgentUI 书签 | 绿色图标；需使用包含原生 favicon 补丁的浏览器 |
| 侧边栏、扩展 action 与原生入口 | 智慧小财神与机器人 |
| 模型新增、编辑 | 提供商列表都仅显示 OpenAI Compatible |
| 安装旧版本后的增量升级 | 无旧品牌残留；历史配置与书签可正常使用 |

按修改范围执行类型检查、资源复制测试、图标生成测试或补丁应用校验。可从仓库根目录执行：

```powershell
& packages/browseros-agent/vendor/bun/bun.exe packages/browseros-agent/node_modules/typescript/bin/tsc --noEmit -p packages/browseros-agent/apps/app/tsconfig.json
```

在 `packages/browseros` 目录执行资源测试：

```powershell
.\.venv\Scripts\python.exe -m unittest bos_build.steps.resources.resources_test bos_build.steps.resources.chromium_replace_test bos_build.patchkit.features_io_test
```

提交前执行 `git diff --check`，核对暂存区和提交后的工作区状态。报告时区分“代码修改”“静态检查”“原生编译”“安装后实测”，不要把补丁校验通过表述为安装包已经验证。
