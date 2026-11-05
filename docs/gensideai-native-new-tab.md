# GensideAI 原生新标签页

GensideAI 在 Chromium 原生 `chrome://newtab` / `chrome://new-tab-page` 上应用品牌布局。参考原型为 `gensideai-new-tab-v5.html`；不导入原型的脚本、自定义抽屉或 `localStorage` 设置。

## 实现范围

- 透明 Logo、GensideAI 字标、标语、搜索框尺寸、快捷方式卡片和窄窗口布局。
- 原生 `ntp-searchbox` 继续负责搜索、网址识别、自动补全和已有搜索操作。
- 原生 `cr-most-visited` 继续负责用户快捷方式、最常访问网站、增删改、排序及显示设置。不会用原型中的默认网站覆盖用户数据。
- 原生自定义按钮、主题和背景服务保持不变，右下角按钮继续打开 Customize Chrome。页面不另存一套颜色、背景或快捷方式开关。
- 品牌开关来自 `browseros::IsBrowserOSProduct()`，BrowserClaw 继续使用原来的原生页面展示。
- 标语和栏目标题提供中文及英文；其他界面文案沿用 Chromium 的本地化资源。

## 资源和补丁

源图为 `packages/browseros/resources/browseros/new_tab/gensideai_logo.png`，保留提供的 977×977 PNG 透明通道，不替换浏览器图标或智能体机器人。

`bos_build/config/copy_resources.yaml` 将图片复制到 Chromium 的 `chrome/browser/resources/new_tab_page/icons/gensideai_logo.png`。该资源随新标签页打包；复制同时适用于两种产品，以支持开发环境的产品切换，品牌展示仍由产品开关控制。

原生代码保存在 `packages/browseros/chromium_patches/`，由 `.features.yaml` 的 `gensideai-new-tab` 分组管理。图片目标路径属于 `build-resources`。维护时同时更新仓库补丁和实际 Chromium checkout。

## 构建和验证

使用项目现有的资源复制、补丁和构建流程，见 [产品化维护手册](gensideai-productization.md#7-调试与增量打包)。源码资源复制完成后，可以先定向构建：

```powershell
cd D:\src\chromium\src
$env:PYTHONUTF8 = '1'
autoninja -C out\Default_browseros_x64 chrome/browser/resources/new_tab_page:resources
autoninja -C out\Default_browseros_x64 chrome/test/data/webui/new_tab_page:build_ts
autoninja -C out\Default_browseros_x64 chrome
```

新功能的 WebUI 用例位于 Chromium `chrome/test/data/webui/new_tab_page/app_test.ts` 的 `GensideAIBranding` 套件，覆盖品牌布局使用原生组件、自定义按钮调用原生面板、浅色和深色主题更新。原有套件显式关闭品牌开关，继续覆盖上游布局。

手工验证时使用重新编译后的浏览器：

1. 打开新标签页，确认 Logo 无底框、标语和搜索框布局；缩窄窗口或打开侧栏后检查排版。
2. 点击自定义按钮，确认显示浏览器原来的面板；切换浅色、深色、设备模式和主题颜色。
3. 设置背景图片后确认图片及原生归属说明正常显示；恢复默认主题。
4. 切换快捷方式显示开关，确认栏目标题与图标同时隐藏或显示。
5. 切换“我的快捷方式”和“最常访问的网站”，验证增删改、排序、刷新及重启后的数据保存。
6. 验证搜索和网址输入、自动补全及原有语音/图片入口；验证原生工具栏设置。

此功能不修改用户已经保存的主页或启动行为。主页和启动页设置为“新标签页”时会自然显示品牌布局。

## 本次验证记录

- 资源复制测试：22 项通过。
- 9 个最终补丁已在干净的固定 Chromium 基线文件上应用，并逐文件确认与本机 checkout 一致；功能注册表检查通过。
- 原生页面资源构建、CSS/TypeScript 规范检查、WebUI 测试文件的 TypeScript 编译通过。
- `new_tab_page_ui.cc` 的原生 C++ 对象编译通过。
- 从生成的 `new_tab_page_resources.pak` 中读取 Logo，确认与提供的透明 PNG 字节完全一致。

本次完成源码和定向编译验证。完整浏览器链接、安装包生成和浏览器内交互验收尚未执行；当前机器的 Tabbit 注册不可用，不能将测试文件编译通过视为已完成浏览器运行测试。
