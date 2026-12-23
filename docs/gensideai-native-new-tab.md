# 智慧小财神原生新标签页

智慧小财神在 Chromium 原生 `chrome://newtab` / `chrome://new-tab-page` 上应用品牌布局。参考原型为 `gensideai-new-tab-v5.html`；不导入原型的脚本、自定义抽屉或 `localStorage` 设置。

## 实现范围

- 居中的智慧小财神字标、标语、搜索框尺寸、快捷方式卡片和窄窗口布局；品牌区不显示图标。标题和无障碍名称取自原生 `IDS_PRODUCT_NAME`，与产品配置保持一致。
- 智慧小财神页面不创建 One Google Bar iframe，移除右上角的“图片”和“Google 应用”入口。
- 搜索框采用原型的彩色 Google G、单行输入、分隔线和右侧搜索按钮，占位文字为“使用 Google 搜索，或者输入网址”。品牌页面的输入行不展示语音、Lens 或原生 Google AI 入口，仍使用原生 `ntp-searchbox` 的输入、网址识别、自动补全和导航逻辑。
- 搜索按钮使用原生选中的联想结果；结果尚未就绪时等待最新默认结果。修改输入、按 Esc 或离开搜索框会取消等待，不会拼接固定搜索网址或覆盖浏览器的默认搜索引擎设置。
- 原生 `cr-most-visited` 继续负责用户快捷方式、最常访问网站、增删改、排序及显示设置。不会用原型中的默认网站覆盖用户数据。
- 智慧小财神的“显示快捷方式”默认为关闭；新标签页和自定义面板共用原生 `ntp.shortcust_visible` 偏好设置。用户手动选择后保留其设置，恢复默认设置时重新采用产品默认值；BrowserOS neo 保持默认显示。
- 添加／修改快捷方式弹窗采用原型的窄版圆角布局、关闭按钮、说明文字、圆角输入框和青绿色“保存”按钮；原生输入校验、重复网址检查、只读策略与保存处理保持原有逻辑。相关样式仅在品牌页面启用，并适配深色主题。
- 原生自定义按钮、主题和背景服务保持不变，右下角按钮和自定义面板标题统一显示“自定义智慧小财神”。构建阶段根据产品配置的显示名称同步更新两条共用的品牌资源文案，原生面板外框和 WebUI 标题共用同一来源。页面不另存一套颜色、背景或快捷方式开关。
- 智慧小财神自定义面板关闭底部的“扩展程序”推荐卡片及其分隔线。原生开关为 `chrome://flags/#customize-chrome-side-panel-extensions-card`；智慧小财神在 WebUI 数据源中固定关闭该卡片，不受实验或 flags 覆盖影响。
- 品牌开关来自 `browseros::IsBrowserOSProduct()`，BrowserClaw 继续使用原来的原生页面展示。
- 标语和栏目标题提供中文及英文；其他界面文案沿用 Chromium 的本地化资源。

## 资源和补丁

默认主题使用双色手写字标和浅青渐变，并提供对应的深色配色。自定义主题和壁纸使用原生主题配色。手写字标素材位于 `packages/browseros/resources/browseros/new_tab_page/gensideai_wordmark.png`，标题文本仍来自 `IDS_PRODUCT_NAME`，其他产品名称直接显示文字标题。

原生代码保存在 `packages/browseros/chromium_patches/`，页面及自定义面板改动由 `.features.yaml` 的 `gensideai-new-tab` 分组管理，共用 `chrome/browser/ui/BUILD.gn` 依赖补丁仍由原分组管理。维护时同时更新仓库补丁和实际 Chromium checkout。

## 构建和验证

使用项目现有的资源复制、补丁和构建流程，见 [产品化维护手册](gensideai-productization.md#7-调试与增量打包)。源码资源复制完成后，可以先定向构建：

```powershell
cd D:\src\chromium\src
$env:PYTHONUTF8 = '1'
autoninja -C out\Default_browseros_x64 chrome/browser/resources/new_tab_page:resources
autoninja -C out\Default_browseros_x64 chrome/test/data/webui/new_tab_page:build_ts
autoninja -C out\Default_browseros_x64 chrome
```

新功能的 WebUI 用例位于 Chromium `chrome/test/data/webui/new_tab_page/app_test.ts` 的 `GensideAIBranding` 套件，覆盖品牌布局使用原生组件、自定义按钮调用原生面板、浅色和深色主题更新。`searchbox_ntp_test.ts` 的 `GensideAISearchboxTest` 套件覆盖搜索按钮打开原生网址结果、等待最新联想结果、空结果后继续等待和编辑输入时取消等待。原有套件显式关闭品牌开关，继续覆盖上游布局。

手工验证时使用重新编译后的浏览器：

1. 打开新标签页，确认品牌区只有居中的智慧小财神字标、没有图标，标语和搜索框布局正常；缩窄窗口或打开侧栏后检查排版。
2. 点击自定义按钮，确认标题为“自定义智慧小财神”，底部没有“扩展程序”推荐卡片或多余分隔线；切换浅色、深色、设备模式和主题颜色。将上述 flags 项设为 Enabled 后重启，确认推荐卡片仍不显示。
3. 设置背景图片后确认图片及原生归属说明正常显示；恢复默认主题。
4. 使用未设置过该选项的个人资料，确认“显示快捷方式”默认关闭，栏目标题与图标均隐藏。手动开启并刷新、重启，确认选择保留；切换开关时确认栏目标题与图标同步变化，恢复默认设置后确认再次关闭。
5. 切换“我的快捷方式”和“最常访问的网站”，验证增删改、排序、刷新及重启后的数据保存。
   打开添加／修改弹窗，检查参考图中的布局和“取消／保存”按钮，验证关闭按钮、Esc、空网址、非法网址、重复网址和只读企业快捷方式；缩窄窗口及切换深色主题检查可用性。
6. 验证搜索和网址输入、自动补全、按 Enter 及点击右侧搜索按钮；快速输入后立即点击按钮，确认等待最新结果，修改输入或按 Esc 后不会自动跳转。验证按钮的 Tab 焦点、Enter/空格操作及 Ctrl/⌘ 点击；验证原生工具栏设置。

此功能不修改用户已经保存的主页或启动行为。主页和启动页设置为“新标签页”时会自然显示品牌布局。

## 本轮命名修复验证记录

- 品牌字符串替换 Python 测试：11 项全部通过，覆盖旧名称迁移、自定义文案一致性、重复执行及其他产品隔离。
- 新标签页 HTML 模板、`app_test.ts` 和 `app.css` 的语法解析通过；C++ 改动与测试断言的格式检查通过。不生成构建输出。
- 本轮修改的 4 个 Chromium 补丁在干净的固定基线文件上验证，并逐文件确认与本机 checkout 一致；功能注册表检查通过。
- 本机资源文件中，新标签页自定义按钮的两种条件分支及原生面板标题均为“自定义智慧小财神”。WebUI 品牌断言已更新，尚未在浏览器中运行。

本轮不执行编译、完整浏览器链接或安装包生成。浏览器内的视觉效果与交互仍需使用更新后的浏览器验收，不能将静态检查通过视为已完成浏览器运行测试。
