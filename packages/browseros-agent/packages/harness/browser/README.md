# Harness Browser

可信 Host 创建一个 `BrowserService`，与 Core 共用 `ScopeRegistry`。Host 通过 `grant()` 给指定 Profile 和主体发布限时只读 Tab 授予，再通过 `bootstrap.browser.selectTab` 为 Orchestrator 接纳选择一份授予。每代授予使用新的不透明资源引用。后端定位、活句柄和撤销信号留在 Host 内存。 [接线](../boot/src/factories/browser.ts) · [后端契约](src/api.ts)

只有经原 `delegate_agent` 授权并获确认的新子接纳能借用 Tab。Browser Native Loop 登记独立 AgentInstance 作用域后，在首个模型请求前打开一次租约。注册、模型描述和固定派发引用仍由 Boot、Preset 和 ToolExecutor 统一管理。首项 `snapshot` 读取固定 Tab，输入为严格空对象。ToolExecutor 核对原占用与实时策略，后端进入点报告真实派发。页面文本经既有 `wrapUntrusted()` 封装，原工具限制同时约束结构化输出和模型文本。 [租约](src/service.ts) · [快照](src/tools/snapshot.ts) · [策略](../boot/src/factories/browser-policy.ts)

撤权、期限和取消立即停止新 I/O，并通知原操作。后端的打开和读取 Promise 必须等真实 I/O 退出后才能兑现或拒绝。DriverRun 还要等待物理句柄释放，Core 随后才能提交子终态和父结算。释放失败保留未确认退出。Host 接管只恢复原持久化事实，旧 Tab 引用不能重新获得访问权。

## 变更记录

- 2026-12-02 实现懒实例、单 Tab 授予和只读快照闭环。直接复用已适配 DeepSeek `NamedEntries` 的 ScopeRegistry 和 BrowserOS 页面文本封装。DeepSeek 的子 Run 退出和 Codex 的权限交集、关闭等待用于行为及回归参考。静态与 Cordis 用正式 Client、真实 SQLite 和可控 Tab 后端验证。Chromium 原生后端、Profile 原生授权和文档代次检查随 Native Gateway 验收。 [源码与哈希](../../../vendor/deepseek-harness/UPSTREAM.json) · [租约回归](tests/service.test.ts) · [双装配联调](../storage/tests/integration/browser-delegation-sqlite.test.ts)
